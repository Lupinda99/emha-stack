// Befehle einreihen — die gemeinsame Stelle für alles, was NICHT ein Techniker über die allgemeine
// Befehlsroute anlegt: Skriptläufe, Jobs, Automatik, Skript-Checks (Masterplan Kap. 71, 87, 89).
//
// Dieselben Regeln wie in server.js (POST /api/agents/:id/commands), in einer Funktion:
//   - nur an aktive Agenten im Dienstmodus, die den Typ schon kennen (minAgent)
//   - Geräterichtlinie (capability) muss zustimmen — sonst kein Befehl, sondern ein Grund
//   - Feature Flag des Typs (flag) muss an sein
//   - geheime Parameter verschlüsselt in secret_params, nie in params
//   - jeder Befehl im Audit, der wartende Long-Poll wird geweckt
//
// Das NUTZERRECHT prüft diese Funktion nicht — sie kennt keinen Request. Das tun die Aufrufer
// (Route: requirePermission; Job: beim Anlegen des Jobs; Automatik: das Recht, den Check zu
// bearbeiten, trägt die Behebung).
const commandState = require("./command-state");
const featureFlags = require("../feature-flags");
const policyStore = require("./policy-store");
const policies = require("./policies");
const commandBus = require("../lib/command-bus");
const commandGuard = require("../lib/command-guard");
const incidents = require("../lib/incidents");
const { encryptField, decryptField, fieldAad } = require("../crypto-fields");
const rmmHold = require("../lib/rmm-hold");
// Signierte Befehle (Paket H2): Tor in refusal(), awaiting_signature in enqueue(), Zustellform.
const signing = require("../lib/signing");

function secretAad(customerId) {
  return fieldAad("rmm_commands", "secret_params", customerId);
}

// Prüft, ob ein Befehl an diesen Agenten gehen darf. Liefert null oder einen deutschen Grund.
//   source         Herkunft (manual|job|check|automation|patch|onboarding|reboot|incident|…) — die
//                  Notaus-Stufe „Skripte und Automatik" lehnt Automatik schon hier ab (P1-2); ein
//                  offener Vorfall am Gerät hält die Automatik für dieses Gerät an (P1-1).
//   powerOverride  Massen-Neustart mit rmm.mass.unlimited und eingetippter Anzahl: die
//                  Neustart-Bremse gilt dann nicht (jobs-routes.js, Migration 042).
//   params/brake   PATCH_INSTALL mit Neustart zählt als Neustart (Review M1); brake: false, wenn
//                  der Aufrufer die Bremse selbst unter dem Lock prüft (enqueue).
async function refusal(db, agent, type, opts = {}) {
  return (await check(db, agent, type, opts)).why;
}

// refusal() mit dem, was enqueue() danach braucht: das Ergebnis des Signatur-Tors (lib/signing.js gate:
// Pflicht, Modus, Signatur der Skriptversion). Signierte Befehle (Paket H2), zuletzt geprüft:
//   enforce + signaturpflichtig + Agent < 2.8 → abgelehnt (Versionsmatrix, Format §5)
//   enforce + RUN_SCRIPT mit unsignierter Version → abgelehnt; Automatik landet im Sperrprotokoll
//                                                   (Attention „n Skripte unsigniert – Automatik ausgesetzt")
async function check(db, agent, type, { source = "manual", powerOverride = false, params = {}, brake = true } = {}) {
  const why = await baseRefusal(db, agent, type, { source, powerOverride, params, brake });
  if (why.why) return { why: why.why, gate: null };
  const gate = await signing.gate(db, { agent, type, params, effOf: why.effOf });
  if (gate.refuse) {
    if (source !== "manual" && gate.kind === "script" && !gate.refuse.startsWith("Agent zu alt")) {
      await signing.recordBlock(db, {
        customerId: agent.customer_id, kind: "script", ref: String(params && params.versionId ? params.versionId : ""),
        scriptVersionId: Number(params && params.versionId) || null, source, reason: gate.refuse,
      });
    }
    return { why: gate.refuse, gate };
  }
  return { why: null, gate };
}

async function baseRefusal(db, agent, type, { source = "manual", powerOverride = false, params = {}, brake = true } = {}) {
  const out = (why) => ({ why, effOf });
  let effCache = null;
  const effOf = async () => effCache || (effCache = await policyStore.effectiveForAgent(db, agent));
  const def = commandState.commandDef(type);
  if (!def) return out("Unbekannter Befehlstyp.");
  if (!agent) return out("Agent nicht gefunden.");
  // Vorfall-Befehle auch an Agenten in Sicherheits-Quarantäne (Re-Audit R1, N13) — nie an einen,
  // der auf Freigabe wartet. Zugestellt wird dort nur source 'incident' (agent-api.js) und die
  // Notfall-Typen (def.emergency: Fernsteuerung trennen, lib/command-guard.js EMERGENCY_TYPES).
  const incidentOk = (source === commandGuard.INCIDENT_SOURCE || def.emergency) && commandGuard.incidentReachable(agent);
  if (agent.status !== "active" && !incidentOk) {
    return out(agentStatusSentence(agent));
  }
  if (!agent.service_mode && type !== "RUN_INVENTORY" && type !== "RUN_METRICS") return out("Agent läuft nicht als Dienst.");
  if (def.minAgent && commandState.compareVersions(agent.agent_version || "0.0.0", def.minAgent) < 0) {
    return out(`Agent ${agent.agent_version || "?"} ist zu alt (nötig ${def.minAgent}).`);
  }
  // Agent 2.9: Parameter, die ein älterer Agent still überginge (runAs "user" liefe dort als SYSTEM).
  const paramMin = commandState.paramsMinAgent(type, params);
  if (paramMin && commandState.compareVersions(agent.agent_version || "0.0.0", paramMin) < 0) {
    return out(`Agent ${agent.agent_version || "?"} kann nicht als angemeldeter Benutzer ausführen (nötig ${paramMin}).`);
  }
  const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
  if (def.flag && !(await featureFlags.isEnabled(db, def.flag, ctx))) {
    return out(featureFlags.offSentence(def.flag));
  }
  if (source !== "manual") {
    const halted = commandGuard.creationRefusal(await commandGuard.haltState(db, agent), { source });
    if (halted) return out(halted);
  }
  if (commandGuard.AUTOMATION_SOURCES.includes(source) && (await incidents.automationPausedFor(db, agent.general_device_id))) {
    return out("Gerät im Vorfall-Modus: Automatik angehalten.");
  }
  // Massenschaden-Bremse (Kap. 162, Tiefen-Audit A8 P1-2), dieselbe wie in server.js: je Kunde
  // und global, offene UND in den letzten 30 min angelegte Neustarts — gerade ein Job über eine
  // große Gruppe soll daran hängen.
  if (brake && commandGuard.brakeApplies(type, params, source) && !powerOverride) {
    const why = await commandGuard.powerBrake(db, agent.customer_id);
    if (why) return out(why);
  }
  if (def.capability) {
    const eff = await effOf();
    if (!policies.allows(eff.values, def.capability, def.capabilityLevel)) {
      return out(`Die Richtlinie erlaubt das nicht (${policies.SETTINGS[def.capability]?.label || def.capability}; gesetzt durch: ${eff.sources[def.capability]?.label || policies.DEFAULT_LABEL}).`);
    }
  }
  return out(null);
}

// Typen mit signedAlways (LOCALUSER_* außer LIST, Review Agent-Paket B Nr. 4): nur signiert. Der Agent lehnt
// sie unsigniert unabhängig von der Richtlinie ab (SignaturePolicy.AlwaysEnforced) — der Server stellt sie
// deshalb bei „Signierte Befehle: aus" gar nicht erst aus und behandelt „warnen" wie „erzwingen" (kein
// unsignierter Versand mit Hinweis). → { mode } (wirksamer Modus) oder { error }. Rein.
const ALWAYS_SIGNED_OFF = "Lokale Konten ändern geht nur mit signierten Befehlen — die Richtlinie „Signierte Befehle“ steht für dieses Gerät auf „aus“. Unter RMM › Richtlinien auf „warnen“ oder „erzwingen“ stellen und einen Signierschlüssel registrieren.";
function alwaysSignedMode(type, gate) {
  const mode = (gate && gate.mode) || "off";
  if (!commandState.commandDef(type) || commandState.commandDef(type).signedAlways !== true) return { mode };
  if (!gate || !gate.required || gate.kind !== "command" || (mode !== "warn" && mode !== "enforce")) return { error: ALWAYS_SIGNED_OFF };
  return { mode: "enforce" };
}

// Legt den Befehl an. Liefert {id, expiresAt} oder {error}. Prüft refusal() selbst.
//
// signing (Paket H2): { user, capable } der anlegenden Route (lib/signing.js contextFrom) — fehlt es,
// kann niemand signieren (Automatik, Assistent, API). Braucht der Befehl eine Signatur des Technikers
// (signaturpflichtiger Typ, Richtlinie warnen/erzwingen, Agent ab 2.8, Schlüssel in der Vertrauensliste),
// entsteht er als 'awaiting_signature' mit Nutzlast — Antwort { awaitingSignature, signing } statt
// { id, expiresAt }; erst die geprüfte Signatur (POST /api/commands/:id/signature) gibt ihn frei, mit
// Bedenkzeit erst dann. Ohne Signiermöglichkeit: „warnen" legt unsigniert an (signatureNotice), „erzwingen"
// lehnt ab. RUN_SCRIPT trägt die Signatur an der Version: das Tor in check() hat sie schon geprüft.
async function enqueue(db, {
  agent, type, params = {}, secrets = null, createdBy, source = "manual",
  expiresAt = null, scriptVersionId = null, jobRunId = null, logAudit = null, auditDetail = "",
  notBefore = null, powerOverride = false, holdId = null, batchHoldMinutes = 0, signing: signCtx = null,
  // Automatik-Regel (Migration 075): ihr Ende schaltet den Lauf weiter (lib/automation-engine.js).
  // automationStep (Migration 078): Schlüssel des Schritts — mit automationRunId eindeutig, damit ein
  // Absturz zwischen Einreihen und Speichern des Schritts keinen zweiten Befehl erzeugt.
  automationRunId = null, automationStep = null,
}) {
  const checked = await check(db, agent, type, { source, powerOverride, params, brake: false });
  if (checked.why) return { error: checked.why };
  const gate = checked.gate;
  const def = commandState.commandDef(type);
  const paramError = commandState.validateParams(type, params);
  if (paramError) return { error: paramError };
  // Geheime Parameter nie in einen Benutzerprozess: der angemeldete Benutzer kann die Umgebung seiner
  // eigenen Prozesse lesen (Agent 2.9 lehnt dasselbe ab, Tools/UserRun.cs).
  if (commandState.runsAsUser(type, params) && secrets && Object.keys(secrets).length) {
    return { error: "Skripte mit geheimen Parametern laufen nur als SYSTEM — der angemeldete Benutzer könnte die Werte sonst lesen." };
  }

  // Signatur (Paket H2): Pflicht und Modus halten wir am Befehl fest (Anzeige, Attention).
  let awaiting = false;
  let allow = [];
  let signatureNotice = "";
  const always = alwaysSignedMode(type, gate);
  if (always.error) return { error: always.error };
  const signMode = always.mode;
  if (gate.required && gate.kind === "command" && signMode !== "off") {
    const human = source === "manual" && Boolean(signCtx && signCtx.user);
    const capable = human && signCtx.capable === true;
    const usable = capable ? await signing.usableKeys(db, signCtx.user) : [];
    const d = signing.decideCommand({ mode: signMode, agentVersion: agent.agent_version, machineGuid: agent.machine_guid, human, capable, usableKeys: usable });
    if (d.action === "refuse") {
      if (d.block) await signing.recordBlock(db, { customerId: agent.customer_id, kind: "command", ref: type, source, reason: d.reason });
      return { error: d.reason };
    }
    awaiting = d.action === "await";
    allow = d.allow || [];
    signatureNotice = d.notice || "";
  } else if (gate.required && gate.kind === "script" && gate.mode === "warn" && !gate.versionKid && source === "manual") {
    signatureNotice = "Skriptversion unsigniert — sie läuft (Richtlinie „Signierte Befehle: warnen“), das Gerät meldet die Signatur als fehlend.";
  } else if (gate.required && gate.kind === "script" && gate.mode === "enforce") {
    // CMD-Skripte (Review Welle H): ungebundene Argumente/Geheimnisse mit Zeichen, die cmd.exe als Befehl
    // liest, lehnt der Agent in „erzwingen" ab — hier schon beim Anlegen, mit Grund (lib/signing.js).
    const why = await signing.cmdArgumentRefusal(db, { scriptVersionId: scriptVersionId || params.versionId, args: params.args, secrets });
    if (why) return { error: why };
  }

  // Skripte und Befehle dürfen so lange laufen, wie ihr Zeitlimit sagt — der Ablauf des Befehls
  // darf sie nicht vorher abschneiden (Review 2026-09-23, Befund 9). Serverseitig verfiele ein
  // laufender Befehl sonst nach expires_at + Karenz, obwohl das Skript planmäßig noch arbeitet.
  let runSeconds = 0;
  if (type === "RUN_SCRIPT" && (scriptVersionId || params.versionId)) {
    const v = (await db.query(
      `SELECT v.timeout_seconds, s.customer_id FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
      [Number(scriptVersionId || params.versionId)])).rows[0];
    // Letzte Sperre (Tiefe-Runde R2): ein kundeneigenes Skript nie auf dem Gerät eines anderen
    // Kunden — egal, welcher Weg (Job, Behebung, Prüfskript) den Befehl hierher gebracht hat.
    if (v && v.customer_id && v.customer_id !== agent.customer_id) return { error: "Kundeneigenes Skript passt nicht zum Kunden des Geräts." };
    runSeconds = v ? v.timeout_seconds : 0;
  } else if (type === "WINGET_INSTALL" && params.packageId) {
    // Dasselbe für kundeneigene Katalogpakete: steht das Paket nur in Einträgen anderer Kunden im
    // Katalog, geht es nicht auf dieses Gerät (Review 2026-09-26).
    const entries = (await db.query(
      `SELECT customer_id FROM rmm_software_catalog WHERE winget_id = $1 AND archived_at IS NULL`, [String(params.packageId)])).rows;
    if (entries.length && !entries.some((e) => e.customer_id === null || e.customer_id === agent.customer_id)) {
      return { error: "Kundeneigenes Katalogpaket passt nicht zum Kunden des Geräts." };
    }
  } else if (type === "RUN_POWERSHELL" || type === "RUN_CMD") {
    runSeconds = Number(params.timeoutSeconds) || 300;
  }
  // Vorlauf (Massen-Neustart, P1-2): vor not_before wird nicht zugestellt — das Startfenster
  // beginnt erst dort.
  if (notBefore) {
    const floor = new Date(new Date(notBefore).getTime() + def.expiresMinutes * 60000);
    if (!expiresAt || new Date(expiresAt) < floor) expiresAt = floor;
  }
  if (runSeconds > 0) {
    const floor = new Date(Date.now() + (runSeconds + 600) * 1000);
    if (!expiresAt || new Date(expiresAt) < floor) expiresAt = floor;
  }
  // Laufzeitgrenze getrennt vom Startfenster (Migration 024): ab Zustellung so lange, wie der Typ
  // bzw. das Skript braucht.
  const runLimit = Math.max(def.runLimitSeconds || 0, runSeconds ? runSeconds + 600 : 0);

  // Bedenkzeit (lib/rmm-hold.js): riskante Befehle von Menschen entstehen als 'held' und gehen erst
  // nach Ablauf in die Warteschlange. Das Startfenster verschiebt sich um die Wartezeit.
  //   holdId  Sammelantrag des Aufrufers (kind 'command_batch'): der Befehl ist ohne eigene Prüfung
  //           gehalten und trägt die Nummer des Antrags (rmm_commands.hold_id).
  // Wartet der Befehl auf eine Signatur, entsteht der Antrag erst nach der Signatur (lib/signing.js
  // acceptCommandSignature) — das Startfenster deckt Signierfenster und eine spätere Bedenkzeit schon ab.
  const risk = holdId ? null : await rmmHold.decideCommand(db, { agent, type, params, source, scriptVersionId });
  const holdNow = awaiting ? null : risk;
  const held = Boolean(holdNow || holdId);
  const holdMinutes = held || (awaiting && risk) ? (holdId ? batchHoldMinutes || rmmHold.holdMinutes() : rmmHold.holdMinutes()) : 0;
  if (held || awaiting) {
    const base = expiresAt ? new Date(expiresAt) : new Date(Date.now() + def.expiresMinutes * 60000);
    expiresAt = new Date(base.getTime() + (holdMinutes + (awaiting ? signing.SIGN_WINDOW_MINUTES : 0)) * 60000);
  }

  const secretText = secrets && Object.keys(secrets).length
    ? encryptField(JSON.stringify(secrets), secretAad(agent.customer_id))
    : "";
  const status = awaiting ? "awaiting_signature" : held ? "held" : "queued";
  const createdAt = new Date();
  const values = [agent.customer_id, agent.id, type, JSON.stringify(params), createdBy || "", expiresAt,
    String(def.expiresMinutes), source, scriptVersionId, jobRunId, secretText, runLimit, notBefore, status, holdId, automationRunId,
    Boolean(gate.required), signMode || "off", gate.versionKid || null, gate.versionKid ? gate.versionSignedBy || null : null,
    automationRunId && automationStep ? String(automationStep).slice(0, 32) : null];
  const insertSql = `INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at, source,
                               script_version_id, job_run_id, secret_params, run_limit_seconds, not_before, status, hold_id, automation_run_id,
                               signature_required, signature_mode, signature_kid, signed_by, automation_step)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now() + ($7 || ' minutes')::interval), $8, $9, $10, $11, $12, $13, $14, $15, $16,
             $17, $18, $19, $20, $21)
     RETURNING id, expires_at, customer_id, agent_id`;
  // Eigener Antrag: Befehl und Antrag in EINER Anweisung — es gibt nie einen gehaltenen Befehl ohne
  // Antrag (den niemand freigäbe) und nie einen Antrag ohne Befehl.
  const insert = (conn) => (holdNow
    ? conn.query(
      `WITH c AS (${insertSql}),
            h AS (INSERT INTO rmm_holds (customer_id, kind, command_id, agent_id, risk_class, summary, detail, requested_by, hold_until)
                  SELECT customer_id, 'command', id, agent_id, $22, $23, $24, $25, now() + ($26 || ' minutes')::interval FROM c
                  RETURNING *)
       SELECT c.id, c.expires_at, row_to_json(h.*) AS hold FROM c, h`,
      [...values, holdNow.riskClass, `${def.label || type} auf ${agent.hostname}`.slice(0, 500),
       JSON.stringify({ type, hostname: agent.hostname }), createdBy || "unbekannt", String(holdMinutes)])
    : conn.query(insertSql, values));
  // Neustart-Bremse atomar (Review): Zählen und Einfügen unter einem Advisory-Lock, sonst kämen
  // zwei gleichzeitige Läufe beide mit „19 von 20" durch.
  let rows;
  if (commandGuard.brakeApplies(type, params, source) && !powerOverride) {
    const out = await commandGuard.withPowerLock(db, async (conn) => {
      const brake = await commandGuard.powerBrake(conn, agent.customer_id);
      return brake ? { error: brake } : { rows: (await insert(conn)).rows };
    });
    if (out.error) return { error: out.error };
    rows = out.rows;
  } else {
    rows = (await insert(db)).rows;
  }
  if (logAudit) {
    const secretNote = secrets && Object.keys(secrets).length ? ` + geheim: ${Object.keys(secrets).join(", ")}` : "";
    await logAudit(db, {
      customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
      action: "command-created", agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: (auditDetail || `${type}${Object.keys(params).length ? " " + JSON.stringify(params) : ""}`) + secretNote
        + commandState.runContextText(type, params) + (source !== "manual" ? ` [${source}]` : "")
        + (awaiting ? " [wartet auf Signatur]" : signatureNotice ? " [unsigniert]" : ""),
      actor: createdBy || "system",
    });
  }
  if (awaiting) {
    const payload = await signing.prepareAwaiting(db, { id: rows[0].id, agent, notBefore: createdAt });
    return {
      id: rows[0].id, expiresAt: rows[0].expires_at, awaitingSignature: true,
      signing: {
        kind: "command", commandId: rows[0].id, payload, rpId: signing.rpId(), allowCredentials: allow, mode: signMode,
        type, label: def.label || type, hostname: agent.hostname, windowMinutes: signing.SIGN_WINDOW_MINUTES,
      },
    };
  }
  if (holdNow) {
    const { hold, notice } = await rmmHold.announce(db, rows[0].hold, { logAudit, minutes: holdMinutes });
    return { id: rows[0].id, expiresAt: rows[0].expires_at, ...rmmHold.heldResponse(hold), notice };
  }
  if (holdId) return { id: rows[0].id, expiresAt: rows[0].expires_at, held: true, holdId };
  commandBus.notifyAgent(agent.id);
  return { id: rows[0].id, expiresAt: rows[0].expires_at, ...(signatureNotice ? { signatureNotice } : {}) };
}

// Zustellform eines Befehls (agent-api.js GET /api/agent/v1/commands) — dieselbe Form rechnet
// lib/signing.js für Nutzlast und Prüfung nach, damit Server und Agent über dasselbe Objekt hashen.
// RUN_SCRIPT bekommt den Skripttext der referenzierten Version und die entschlüsselten geheimen
// Parameter dazu — beides steht NICHT in params (das sieht jeder mit rmm.view) und nur in dieser einen
// Antwort an genau diesen Agenten. Der Agent prüft den SHA-256 des Texts gegen params.sha256, bevor er
// startet (Kap. 87). Seit Agent 2.8 (Festlegung §7.3): `signature` (Befehlssignatur), für RUN_SCRIPT
// `script_signature` (Signatur der Version) und im Skript `scriptId` + `version` für Format §4.6.
async function deliveryForm(db, c) {
  const out = { id: c.id, type: c.type, params: c.params, expiresAt: c.expires_at };
  if (c.type === "RUN_SCRIPT" && c.script_version_id) {
    const v = (await db.query(
      `SELECT v.body, v.sha256, v.timeout_seconds, v.parameters, v.version, v.script_id, v.signature, s.language
         FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`,
      [c.script_version_id])).rows[0];
    if (v) {
      out.script = {
        language: v.language, body: v.body, sha256: v.sha256, timeoutSeconds: v.timeout_seconds,
        // Welche Namen als Zahl/Wahrheitswert gemeint sind — PowerShell bekommt sie typisiert.
        parameters: (v.parameters || []).map((p) => ({ name: p.name, type: p.type })),
        scriptId: v.script_id, version: v.version,
      };
      if (v.signature) out.script_signature = v.signature;
    }
    const secrets = openSecrets(c);
    if (Object.keys(secrets).length) out.secrets = secrets;
  }
  // SNMP-Community der Netzwerksuche: ebenso ein Geheimnis, das nicht in params gehört.
  // Kennwort eines lokalen Kontos (LOCALUSER_CREATE/PASSWORD): nur einmal — agent-api.js leert
  // secret_params gleich nach dieser Zustellung (commandState.secretsDiscardedOnDelivery).
  if (c.type === "NETWORK_SCAN" || commandState.secretsDiscardedOnDelivery(c.type)) {
    const secrets = openSecrets(c);
    if (Object.keys(secrets).length) out.secrets = secrets;
  }
  if (c.signature) out.signature = c.signature;
  return out;
}


// Für die Zustellung (agent-api.js): die geheimen Parameter eines Befehls entschlüsseln.
function openSecrets(row) {
  if (!row.secret_params) return {};
  try {
    const plain = decryptField(row.secret_params, secretAad(row.customer_id));
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Satz für die Oberfläche statt des rohen Status („Agent ist quarantined.", Browser-Prüfung 09-28).
const AGENT_STATUS_WORDS = {
  quarantined: "in Quarantäne", disabled: "abgemeldet (deinstalliert)", revoked: "gesperrt", retired: "außer Betrieb",
};
function agentStatusSentence(agent) {
  if (agent.status === "quarantined" && agent.approval_pending_at) return "Agent wartet auf Freigabe (Freigeben unter RMM › RMM-Einstellungen › Agent-Freigaben oder am Hinweis auf der Geräteseite).";
  return `Agent ist ${AGENT_STATUS_WORDS[agent.status] || agent.status}.`;
}

module.exports = { enqueue, refusal, check, alwaysSignedMode, openSecrets, secretAad, agentStatusSentence, deliveryForm };
