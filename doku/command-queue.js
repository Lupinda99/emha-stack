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
const featureFlags = require("./feature-flags");
const policyStore = require("./policy-store");
const policies = require("./policies");
const commandBus = require("./lib/command-bus");
const commandGuard = require("./lib/command-guard");
const incidents = require("./lib/incidents");
const { encryptField, decryptField, fieldAad } = require("./crypto-fields");
const rmmHold = require("./lib/rmm-hold");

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
async function refusal(db, agent, type, { source = "manual", powerOverride = false, params = {}, brake = true } = {}) {
  const def = commandState.commandDef(type);
  if (!def) return "Unbekannter Befehlstyp.";
  if (!agent) return "Agent nicht gefunden.";
  // Vorfall-Befehle auch an Agenten in Sicherheits-Quarantäne (Re-Audit R1, N13) — nie an einen,
  // der auf Freigabe wartet. Zugestellt wird dort nur source 'incident' (agent-api.js).
  const incidentOk = source === commandGuard.INCIDENT_SOURCE && commandGuard.incidentReachable(agent);
  if (agent.status !== "active" && !incidentOk) {
    return agent.status === "quarantined" && agent.approval_pending_at ? "Agent wartet auf Freigabe." : `Agent ist ${agent.status}.`;
  }
  if (!agent.service_mode && type !== "RUN_INVENTORY" && type !== "RUN_METRICS") return "Agent läuft nicht als Dienst.";
  if (def.minAgent && commandState.compareVersions(agent.agent_version || "0.0.0", def.minAgent) < 0) {
    return `Agent ${agent.agent_version || "?"} ist zu alt (nötig ${def.minAgent}).`;
  }
  const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
  if (def.flag && !(await featureFlags.isEnabled(db, def.flag, ctx))) {
    return featureFlags.FLAGS[def.flag]?.offText || `Funktion ${def.flag} ist für dieses Gerät nicht freigeschaltet.`;
  }
  if (source !== "manual") {
    const halted = commandGuard.creationRefusal(await commandGuard.haltState(db, agent), { source });
    if (halted) return halted;
  }
  if (commandGuard.AUTOMATION_SOURCES.includes(source) && (await incidents.automationPausedFor(db, agent.general_device_id))) {
    return "Gerät im Vorfall-Modus: Automatik angehalten.";
  }
  // Massenschaden-Bremse (Kap. 162, Tiefen-Audit A8 P1-2), dieselbe wie in server.js: je Kunde
  // und global, offene UND in den letzten 30 min angelegte Neustarts — gerade ein Job über eine
  // große Gruppe soll daran hängen.
  if (brake && commandGuard.brakeApplies(type, params, source) && !powerOverride) {
    const why = await commandGuard.powerBrake(db, agent.customer_id);
    if (why) return why;
  }
  if (def.capability) {
    const eff = await policyStore.effectiveForAgent(db, agent);
    if (!policies.allows(eff.values, def.capability, def.capabilityLevel)) return `Richtlinie erlaubt das nicht (${def.capability}, ${eff.sources[def.capability]?.label || "Standard"}).`;
  }
  return null;
}

// Legt den Befehl an. Liefert {id, expiresAt} oder {error}. Prüft refusal() selbst.
async function enqueue(db, {
  agent, type, params = {}, secrets = null, createdBy, source = "manual",
  expiresAt = null, scriptVersionId = null, jobRunId = null, logAudit = null, auditDetail = "",
  notBefore = null, powerOverride = false,
}) {
  const why = await refusal(db, agent, type, { source, powerOverride, params, brake: false });
  if (why) return { error: why };
  const def = commandState.commandDef(type);
  const paramError = commandState.validateParams(type, params);
  if (paramError) return { error: paramError };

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
  const risk = await rmmHold.decideCommand(db, { agent, type, params, source, scriptVersionId });
  const holdMinutes = risk ? rmmHold.holdMinutes() : 0;
  if (risk) {
    const base = expiresAt ? new Date(expiresAt) : new Date(Date.now() + def.expiresMinutes * 60000);
    expiresAt = new Date(base.getTime() + holdMinutes * 60000);
  }

  const secretText = secrets && Object.keys(secrets).length
    ? encryptField(JSON.stringify(secrets), secretAad(agent.customer_id))
    : "";
  const insert = (conn) => conn.query(
    `INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at, source,
                               script_version_id, job_run_id, secret_params, run_limit_seconds, not_before, status)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now() + ($7 || ' minutes')::interval), $8, $9, $10, $11, $12, $13, $14)
     RETURNING id, expires_at`,
    [agent.customer_id, agent.id, type, JSON.stringify(params), createdBy || "", expiresAt,
     String(def.expiresMinutes), source, scriptVersionId, jobRunId, secretText, runLimit, notBefore, risk ? "held" : "queued"]
  );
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
      detail: (auditDetail || `${type}${Object.keys(params).length ? " " + JSON.stringify(params) : ""}`) + secretNote + (source !== "manual" ? ` [${source}]` : ""),
      actor: createdBy || "system",
    });
  }
  if (risk) {
    let created;
    try {
      created = await rmmHold.createHold(db, {
        kind: "command", customerId: agent.customer_id, commandId: rows[0].id, agentId: agent.id,
        riskClass: risk.riskClass, requestedBy: createdBy || "unbekannt",
        summary: `${def.label || type} auf ${agent.hostname}`, detail: { type, hostname: agent.hostname },
      }, { logAudit, minutes: holdMinutes });
    } catch (err) {
      // Ohne Antrag gäbe es niemanden, der den Befehl je freigibt — dann lieber gar nicht.
      await db.query(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now(), output = $2 WHERE id = $1 AND status = 'held'`,
        [rows[0].id, "Bedenkzeit konnte nicht angelegt werden"]).catch(() => {});
      return { error: "Die Bedenkzeit konnte nicht angelegt werden; der Befehl wurde nicht eingereiht." };
    }
    return { id: rows[0].id, expiresAt: rows[0].expires_at, ...rmmHold.heldResponse(created.hold), notice: created.notice };
  }
  commandBus.notifyAgent(agent.id);
  return { id: rows[0].id, expiresAt: rows[0].expires_at };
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

module.exports = { enqueue, refusal, openSecrets, secretAad };
