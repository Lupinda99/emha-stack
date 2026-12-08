// Fernsteuerung über MeshCentral (Masterplan Kap. 26, 74–78, 137; Nutzerentscheidung 2026-09-23).
//
// Die Sitzung selbst läuft direkt zwischen Browser und MeshCentral (remote.<DOMAIN>, Remote Plane,
// Kap. 74) — nie durch doku oder die Befehlswarteschlange (Kap. 75). doku entscheidet nur, OB:
//   - Recht rmm.remote.desktop (Kap. 78)
//   - Richtlinie remoteConsent des Geräts nicht "disabled" (Kap. 77)
// und stellt dann ein kurzlebiges Login-Token aus. Jede Sitzung steht in rmm_remote_sessions und im
// Audit.
//
// Eigener MeshCentral-Benutzer je Techniker (Paket rmm-p1-offboarding, Tiefe-Audit A8 P1-4): das
// Login-Token nennt nicht mehr das Dienstkonto, sondern user//t-<UID-Präfix>. doku legt ihn beim
// Sitzungsstart über den Steuerkanal an (lib/mesh-control.js) und gibt ihm Rechte nur auf dieses
// eine Gerät, nur für den Modus und nur für begrenzte Zeit (lib/mesh-users.js). Scheitert das,
// gibt es keine Sitzung — nie ein Rückfall auf das Dienstkonto.
//
// Zweite Schranke (Paket remote-sicher, 2026-09-26): die MeshCentral-Oberfläche selbst liegt hinter
// SSO (Caddy forward_auth, Anwendung "remote" in Authentik) und danach hinter GET /api/remote/gate
// hier in doku, das dasselbe Recht rmm.remote.desktop aus dem Rollen-Katalog prüft. Öffentlich
// bleiben nur die Agent-Pfade (agent.ashx, meshrelay.ashx, meshagents?id=…, …, siehe Caddyfile).
// Wer kein Recht auf Fernsteuerung hat, sieht also weder das Login-Formular noch die Oberfläche,
// selbst mit einem abgefangenen Token.
//
// Kopplung an Notaus, Agent-Status und Richtlinie (Re-Audit R1, N12 / Paket S5): vorher zählten nur
// das Recht rmm.remote.desktop und remoteConsent — ein MeshCentral-Terminal (SYSTEM-Shell) ging
// auch bei Notaus, bei scriptsEnabled=false und auf Agenten in Quarantäne. Jetzt (sessionRefusal):
//   - Agent außer Betrieb (widerrufen, deaktiviert, …) oder wartet auf Freigabe: nichts;
//   - gesperrt (Quarantäne, Notaus „alles") oder offener Vorfall: nur mit rmm.incident; gesperrt
//     heißt dazu nur Desktop, kein Terminal und keine Dateien;
//   - Terminal: zusätzlich Recht rmm.terminal.powershell, Richtlinie scriptsEnabled UND
//     terminalEnabled, kein Notaus „Skripte und Automatik";
//   - Dateien: zusätzlich Recht rmm.files.write, Richtlinie filesAccess „full", kein Notaus
//     „Skripte und Automatik" (die MeshCentral-Dateiansicht kann schreiben und löschen).
// Beim Umlegen des Notaus und beim Setzen der Quarantäne entzieht server.js laufende Rechte
// (lib/mesh-users.js revokeForLock).
const crypto = require("crypto");
const policyStore = require("./policy-store");
const policies = require("./policies");
const commandQueue = require("./command-queue");
const commandState = require("./command-state");
const commandGuard = require("../lib/command-guard");
const meshControl = require("../lib/mesh-control");
const meshUsersLib = require("../lib/mesh-users");
const { unrestricted } = require("../lib/rmm-scope");
const remoteScope = require("../lib/remote-scope");

const MODES = ["desktop", "terminal", "files"];
const MODE_LABELS = { desktop: "Bildschirm", terminal: "Konsole", files: "Dateien" };

// Rein: darf eine Sitzung in diesem Modus starten? Liefert null oder { status, error }.
//   agent        rmm_agents-Zeile
//   halt         { all, scripts } aus lib/command-guard.js haltState
//   values       wirksame Richtlinie (policyStore.effectiveForAgent().values)
//   incidentOpen offener Vorfall am Gerät
//   may(perm)    Recht des anfragenden Nutzers
function sessionRefusal({ agent, mode, halt = {}, values = {}, incidentOpen = false, may = () => false }) {
  if (!["active", "quarantined"].includes(agent.status)) {
    return { status: 409, error: `Der Agent ist außer Betrieb (${agent.status}) — keine Fernsteuerung.` };
  }
  if (agent.status === "quarantined" && agent.approval_pending_at) {
    return { status: 409, error: "Der Agent wartet auf Freigabe — ein nie freigegebenes Gerät wird nicht ferngesteuert." };
  }
  const locked = agent.status === "quarantined" ? "Agent in Quarantäne" : halt.all ? "Notaus „alles anhalten“" : "";
  if ((locked || incidentOpen) && !may("rmm.incident")) {
    return { status: 403, error: `${locked || "Offener Vorfall an diesem Gerät"}: Fernsteuerung nur mit dem Recht „Vorfall-Modus“ (rmm.incident).` };
  }
  if (locked && mode !== "desktop") {
    return { status: 409, error: `${locked}: nur der Bildschirm, keine Konsole und keine Dateien.` };
  }
  if (mode === "terminal") {
    if (!may("rmm.terminal.powershell")) return { status: 403, error: "Die Konsole ist eine SYSTEM-Shell: dafür fehlt das Recht „PowerShell-Konsole“ (rmm.terminal.powershell)." };
    if (halt.scripts) return { status: 409, error: "Notaus „Skripte und Automatik“: keine Konsole." };
    if (!policies.allows(values, "scriptsEnabled") || !policies.allows(values, "terminalEnabled")) {
      return { status: 403, error: "Die Richtlinie des Geräts erlaubt keine Konsole (Skripte und Live-Terminal müssen beide erlaubt sein)." };
    }
  }
  if (mode === "files") {
    if (!may("rmm.files.write")) return { status: 403, error: "Die Dateiansicht kann schreiben und löschen: dafür fehlt das Recht „Dateien hochladen und ändern“ (rmm.files.write)." };
    if (halt.scripts) return { status: 409, error: "Notaus „Skripte und Automatik“: keine Dateiübertragung." };
    if (!policies.allows(values, "filesAccess", "full")) return { status: 403, error: "Die Richtlinie des Geräts erlaubt keinen vollen Dateizugriff (filesAccess)." };
  }
  return null;
}

const HOST = process.env.REMOTE_HOST || "";
const KEY = /^[0-9a-f]{160}$/i.test(process.env.REMOTE_LOGIN_KEY || "") ? Buffer.from(process.env.REMOTE_LOGIN_KEY, "hex") : null;
const MESH = { unattended: process.env.REMOTE_MESH_UNATTENDED || "", consent: process.env.REMOTE_MESH_CONSENT || "" };

// Laufzeit des Login-Tokens in Minuten. MeshCentral (1.2.5, meshcentral.js decodeCookieAESGCM)
// nimmt ein `expire` im Token vor seiner festen 60-Minuten-Grenze; `once` trägt es beim ersten
// Einlösen in seine Einmal-Tabelle ein, ein zweiter Aufruf derselben Adresse (Browser-Verlauf,
// Protokoll, weitergereichter Link) meldet dann niemanden mehr an.
const TOKEN_MINUTES = 5;

// Dasselbe Format wie MeshCentrals encodeCookie (AES-256-GCM, erste 32 Byte des Schlüssels, IV 12,
// Tag 16, Base64 mit + → @ und / → $). MeshCentral nimmt es als ?login=… an und legt eine Sitzung
// für den genannten Benutzer an. Der Benutzer ist Pflicht und nie das Dienstkonto: ein Token für
// user//emha wäre eine Site-Admin-Sitzung.
function loginToken(userid, key = KEY) {
  if (!/^user\/\/t-[0-9a-f]{12}$/.test(String(userid || ""))) throw new Error("loginToken: nur Technikerkonten (user//t-…)");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key.subarray(0, 32), iv);
  const payload = {
    u: userid, a: 3, time: Math.floor(Date.now() / 1000),
    expire: TOKEN_MINUTES, once: crypto.randomBytes(12).toString("hex"),
  };
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64").replace(/\+/g, "@").replace(/\//g, "$");
}

function configured() {
  return Boolean(HOST && KEY && MESH.unattended && MESH.consent);
}

// Richtlinie → Gerätegruppe. "Zustimmung nur, wenn jemand angemeldet ist" landet in der Gruppe mit
// Rückfrage; ist niemand angemeldet, nimmt MeshCentral die Verbindung ohne Rückfrage an
// (consentMessages.autoAcceptIfNoUser in remote/emha-init.sh — vorher lief die Rückfrage dann ins
// Leere).
//
// Server mit der VORGABE (nirgends ausdrücklich gesetzt) kommen in die Gruppe ohne Rückfrage
// (Nutzerwunsch 2026-09-28: „am Server sitzt ja normalerweise niemand"). Wer für einen Server
// ausdrücklich eine Zustimmung will, setzt die Richtlinie — die gilt dann.
function groupFor(consent, agent = null, fromDefault = false) {
  if (consent === "unattended") return "unattended";
  if (fromDefault && agent && commandGuard.isServerAgent(agent)) return "unattended";
  return "consent";
}

function wantedGroup(eff, agent) {
  // sources.remoteConsent ist immer gesetzt ({scope: "default"} ohne Ebene) — der Vergleich mit
  // !sources traf deshalb nie zu, Server mit Vorgabe landeten doch in der Gruppe mit Rückfrage.
  const src = eff.sources && eff.sources.remoteConsent;
  return groupFor(eff.values.remoteConsent, agent, !src || src.scope === "default");
}

// Die IDs liegen URL-kodiert in .env (remote-setup.sh: $ und @ wären dort sonst Variablen).
function installUrl(group) {
  return `https://${HOST}/meshagents?id=4&meshid=${MESH[group]}&installflags=0`;
}

const GROUP_LABELS = { unattended: "ohne Rückfrage", consent: "mit Zustimmung" };

// Ob MeshCentral beim Aufschalten fragt, hängt allein an der Gerätegruppe (mesh.consent, in
// meshdesktopmultiplex.js/meshrelay.js beim Sitzungsaufbau gelesen). Ändert sich die Richtlinie
// nach dem Einrichten, verschiebt doku den Knoten über den Steuerkanal in die passende Gruppe —
// ohne Neueinrichten; MeshCentral behält die Gruppe auch, wenn der Agent sich neu verbindet
// (meshagent.js: die Gruppe des Servers gilt, nicht die des Agenten). Live-Befund 2026-10-01:
// Richtlinie „ohne Rückfrage“, Gerät noch in „mit Zustimmung“ eingerichtet → MeshCentral fragte.
// Liefert true, wenn MeshCentral den Knoten wirklich verschoben hat.
async function moveToGroup(pool, client, agent, group) {
  const r = await client.moveDevice(agent.mesh_node_id, decodeURIComponent(MESH[group]));
  if (agent.mesh_group !== group) await pool.query(`UPDATE rmm_agents SET mesh_group = $2 WHERE id = $1`, [agent.id, group]);
  return r === "moved";
}

// Nach dem Wechsel in die Gruppe mit Zustimmung: laufende Rechte entziehen und offene Sitzungen
// trennen — eine Sitzung, die ohne Rückfrage aufgebaut wurde, liefe sonst einfach weiter.
// Scheitert das Entziehen in MeshCentral, wirft es. Rückgabe wie revokeGrants (reset = angelegte
// REMOTE_RESET-Befehle).
async function endUnattendedSessions(pool, mesh, meshUsers, agent, actor) {
  const r = await meshUsers.revokeGrants(pool, mesh, { filter: { nodeId: agent.mesh_node_id }, reason: "richtlinie", actor, endSessions: true });
  if (r.errors.length) throw new Error(`laufende Sitzungen ließen sich nicht trennen (${r.errors[0]})`);
  return r;
}

// --- Offene Sitzungen trennen (Nutzerentscheidung 2026-10-01) ------------------------------------
// MeshCentral beendet eine offene Sitzung nur mit seinem Desktop-Multiplexer, und der schließt die
// direkte Verbindung (WebRTC) aus. Deshalb trennt der EMHA-Agent: REMOTE_RESET startet den
// Mesh-Agent-Dienst neu (Agent ab 2.7.4) und beendet damit JEDE Sitzung auf dem Gerät. Aufruf über
// den Haken in lib/mesh-users.js (revokeGrants mit endSessions), verdrahtet in server.js.
// Auch bei Notaus und in der Quarantäne (command-state.js emergency, lib/command-guard.js).
const RESET_REASONS = {
  entzogen: "Rechte von Hand entzogen", richtlinie: "Richtlinie geändert", notaus: "Notaus", gesperrt: "Agent gesperrt",
  vorfall: "Vorfall geöffnet", abgemeldet: "Agent abgemeldet", kundenkreis: "Kundenkreis geändert", profil: "Registrierungsprofil widerrufen",
  "authentik-deaktiviert": "Konto deaktiviert", "authentik-geloescht": "Konto gelöscht", offboarding: "Offboarding",
  "schalter-aus": "Fernsteuerung für Konten mit Kundenbeschränkung abgeschaltet",
  "kundenkreis-beschraenkt": "Konto mit Kundenbeschränkung: Technikerbenutzer entfernt",
  "kreis-unpruefbar": "Kundenkreis nicht prüfbar",
};

async function resetSessions(pool, agentIds, { actor = "", reason = "", logAudit = null } = {}) {
  const ids = [...new Set((agentIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = { queued: 0, commandIds: [], refused: [] };
  if (!ids.length) return out;
  const { rows } = await pool.query(`SELECT * FROM rmm_agents WHERE id = ANY($1::int[]) AND mesh_node_id <> ''`, [ids]);
  const why = RESET_REASONS[reason] || reason || "Rechte entzogen";
  // Der Aufräumlauf versucht das Löschen eines deaktivierten Kontos alle fünf Minuten erneut, solange
  // MeshCentral es nicht bestätigt — dann nicht jedes Mal wieder trennen (Review 2026-10-01). Die
  // Person kommt per SSO ohnehin nicht mehr hinein.
  // Ebenso beim Löschen des Technikerbenutzers eines beschränkten Kontos (Review kke-fern3, Befund 2; dort
  // trennt ohnehin nur der erste Versuch).
  const cleanupRetry = actor === "Aufräumlauf" && (String(reason).startsWith("authentik-") || reason === "kundenkreis-beschraenkt");
  const reuse = cleanupRetry ? "('queued', 'delivered', 'running', 'success')" : "('queued', 'delivered', 'running')";
  for (const agent of rows) {
    let r;
    try {
      // Läuft für dieses Gerät gerade schon ein Trennen (Notaus und Quarantäne kurz nacheinander),
      // reicht das eine.
      const running = (await pool.query(
        `SELECT id FROM rmm_commands WHERE agent_id = $1 AND type = 'REMOTE_RESET' AND status IN ${reuse}
            AND created_at > now() - make_interval(mins => $2) ORDER BY created_at DESC LIMIT 1`,
        [agent.id, cleanupRetry ? 60 : 2])).rows[0];
      if (running) { out.commandIds.push(running.id); continue; }
      r = await commandQueue.enqueue(pool, {
        agent, type: "REMOTE_RESET", params: {}, createdBy: actor || "system", source: "revoke", logAudit,
        auditDetail: `Fernsteuerung trennen (${why})`,
      });
    } catch (err) {
      // Ein Gerät darf beim globalen Notaus nicht die übrigen aufhalten.
      r = { error: `Fehler beim Anlegen: ${err.message}` };
    }
    if (r.error) {
      // Zu alter Agent, kein Dienst, wartet auf Freigabe …: dort bleibt eine offene Sitzung offen,
      // bis der Techniker sie schließt — das muss im Verlauf stehen.
      out.refused.push({ agentId: agent.id, error: r.error });
      if (logAudit) {
        await logAudit(pool, {
          customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-revoke",
          agentId: agent.id, deviceId: agent.general_device_id || undefined, result: "error", actor: actor || "system",
          detail: `Offene Fernsteuerungs-Sitzungen nicht getrennt (${why}): ${r.error}`,
        }).catch(() => {});
      }
      continue;
    }
    out.queued++;
    out.commandIds.push(r.id);
  }
  return out;
}

// Auf das Trennen warten (Sitzungsstart nach verschärfter Richtlinie): sonst startet der Agent den
// Mesh-Agent-Dienst neu, während der Techniker gerade verbindet. Liefert den letzten Zustand oder
// "timeout"; danach geht es in jedem Fall weiter.
async function waitForReset(pool, agentId, timeoutMs) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const row = (await pool.query(
      `SELECT status FROM rmm_commands WHERE agent_id = $1 AND type = 'REMOTE_RESET' AND created_at > now() - interval '5 minutes'
        ORDER BY created_at DESC LIMIT 1`, [agentId])).rows[0];
    if (!row || commandState.FINAL_STATUSES.includes(row.status)) return row ? row.status : "none";
    if (Date.now() >= until) return "timeout";
    await new Promise((r) => setTimeout(r, 500));
  }
}

function groupAudit(agent, group, detail, actor) {
  return {
    customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "updated",
    agentId: agent.id, deviceId: agent.general_device_id || undefined,
    detail: `Fernsteuerung: Gerätegruppe auf „${GROUP_LABELS[group]}“ umgestellt (${detail})`, actor,
  };
}

// Fernsteuerung gleich mit einrichten (Nutzerwunsch 2026-09-28): beim ersten Heartbeat im
// Dienstmodus eines aktiven, freigegebenen Agenten ohne MeshAgent reiht der Server REMOTE_INSTALL
// selbst ein — nicht erst, wenn jemand „Fernsteuerung einrichten" drückt und dann zwei Minuten
// wartet. Höchstens ein Versuch je 6 Stunden; Richtlinie „gesperrt", Notaus und offene Vorfälle
// halten ihn auf (source 'automation'). REMOTE_AUTO_INSTALL=0 schaltet das ab.
async function autoInstall(pool, agent, { logAudit = null, serviceMode = false } = {}) {
  if (process.env.REMOTE_AUTO_INSTALL === "0" || !configured() || !serviceMode) return null;
  if (!agent || agent.mesh_node_id || agent.status !== "active" || agent.approval_pending_at) return null;
  const recent = await pool.query(
    `SELECT 1 FROM rmm_commands WHERE agent_id = $1 AND type = 'REMOTE_INSTALL' AND created_at > now() - interval '6 hours' LIMIT 1`,
    [agent.id]);
  if (recent.rowCount > 0) return null;
  const eff = await policyStore.effectiveForAgent(pool, agent);
  if (eff.values.remoteConsent === "disabled") return null;
  // Signierte Befehle „erzwingen" (Paket H2): REMOTE_INSTALL braucht die Signatur eines Technikers, die
  // Automatik hat keine — dann gar nicht erst versuchen (sonst je Heartbeat eine Ablehnung). Einrichten
  // geht dort über den Knopf „Fernsteuerung einrichten" mit Signatur.
  if ((await require("../lib/signing").effectiveMode(pool, eff)) === "enforce") return null;
  const group = wantedGroup(eff, agent);
  return commandQueue.enqueue(pool, {
    agent, type: "REMOTE_INSTALL", params: { url: installUrl(group), group }, createdBy: "system", source: "automation", logAudit,
    auditDetail: `Fernsteuerung automatisch eingerichtet (${group === "consent" ? "mit Zustimmung" : "ohne Rückfrage"})`,
  });
}

// Warum ein Konto mit Kundenbeschränkung hier gar nicht fernsteuern darf (SCOPE_REMOTE nicht „on“),
// sonst null. Für Übersicht und Schnellaktionen: der Knopf erscheint nur, wo der Server ihn erlaubt.
function scopeRefusal(req) {
  if (!remoteScope.restricted(req, "fernsteuerung-knopf") || remoteScope.enabled()) return null;
  return remoteScope.LOCKED_TEXT;
}

// Pfad der Anfrage an MeshCentral, die Caddy gerade prüfen lässt (forward_auth setzt
// X-Forwarded-Uri) — ohne Query, denn dort stünde das Login-Token.
function forwardedPath(req) {
  return String(req.header("X-Forwarded-Uri") || "").split("?")[0] || "/";
}

function register(app, {
  pool, requirePermission, hasPermission, logAudit, currentUser, headerUtf8 = null, isAdminReq = () => false,
  mesh = meshControl.createClient(), meshUsers = meshUsersLib, resetWaitMs = 25000,
}) {
  // Schranke vor der MeshCentral-Oberfläche (Caddy: forward_auth nach Authentik, dann hierher).
  // 204 = durchlassen, sonst antwortet Caddy dem Browser mit genau dieser Antwort. Kein
  // requirePermission: die Oberfläche lädt Dutzende Dateien, ein Verlaufseintrag je Datei wäre
  // Lärm. Protokolliert wird die Ablehnung nur für den Seitenaufruf selbst ("/").
  app.get("/api/remote/gate", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const user = req.header("X-Authentik-Username") || "";
    // Kundenkreis: hinter dieser Schranke spricht der Browser direkt mit MeshCentral. Für beschränkte
    // Konten bei SCOPE_REMOTE=off zu. Bei on nur die Gerätefreigabe, die doku für genau dieses Konto
    // angelegt hat, und die Dateien ihrer Seite — nie die Oberfläche oder der Steuerkanal
    // (lib/remote-scope.js shareGateRefusal; im Zweifel zu). Ohne Riegel (kein req.scope) wie bisher.
    const restricted = remoteScope.restricted(req, "fernsteuerung-gate");
    const open = restricted && remoteScope.enabled();
    const may = Boolean(user) && hasPermission(req, "rmm.remote.desktop");
    let why = null;
    // Review kke-fern3, Befund 4: Entscheidung je Konto merken (der Hintergrund folgt ihr, lib/remote-scope.js).
    if (may && !restricted) remoteScope.noteGateVerdict(pool, meshControl.meshUserFor(req.header("X-Authentik-Uid")), "unbeschraenkt");
    else if (restricted) remoteScope.noteGateVerdict(pool, meshControl.meshUserFor(req.header("X-Authentik-Uid")), "beschraenkt");
    if (may && !restricted) return res.status(204).end();
    if (may && open) {
      why = await remoteScope.shareGateRefusal({
        pool, mesh, scope: req.scope, shareUser: meshControl.shareUserFor(req.header("X-Authentik-Uid")), uri: req.header("X-Forwarded-Uri"),
      });
      if (!why) return res.status(204).end();
    }
    if (user && (forwardedPath(req) === "/" || (restricted && forwardedPath(req) === "/sharing"))) {
      logAudit(pool, {
        entityType: "request", entityName: "Fernsteuerung (remote)", action: "denied",
        detail: why ? `Konto mit Kundenbeschränkung: ${why}` : restricted && !open ? "Konto mit Kundenbeschränkung" : "Recht rmm.remote.desktop fehlt",
        actor: currentUser(req), result: "denied",
      }).catch((e) => console.error("audit:", e.message));
    }
    res.status(user ? 403 : 401).type("text/plain; charset=utf-8")
      .send(!user ? "Nicht angemeldet." : why
        ? `Die Fernsteuerung ist für dein Konto gerade nicht offen: ${why}.`
        : restricted && !open
          ? "Die Fernsteuerungsoberfläche zeigt alle Kunden und ist für Konten mit Kundenbeschränkung gesperrt."
          : "Für die Fernsteuerung fehlt dir das Recht „Fernsteuerung (Remote Desktop)“.");
  });

  const agentFor = async (req, res) => {
    const id = Number(req.params.id);
    const a = Number.isInteger(id) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null;
    if (!a) res.status(404).json({ error: "Agent nicht gefunden." });
    return a || null;
  };

  // Notaus-Stand und offener Vorfall für sessionRefusal.
  async function lockContext(agent) {
    const halt = await commandGuard.haltState(pool, agent);
    const incidentOpen = agent.general_device_id
      ? (await pool.query(`SELECT 1 FROM rmm_incidents WHERE general_device_id = $1 AND status = 'open' LIMIT 1`, [agent.general_device_id])).rows.length > 0
      : false;
    return { halt, incidentOpen };
  }

  app.get("/api/agents/:id/remote", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agent = await agentFor(req, res);
    if (!agent) return;
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const last = (await pool.query(
      `SELECT opened_by, mode, opened_at, closed_at FROM rmm_remote_sessions WHERE agent_id = $1 ORDER BY opened_at DESC LIMIT 5`, [agent.id])).rows;
    const pending = (await pool.query(
      `SELECT id, type, status, output, created_at FROM rmm_commands WHERE agent_id = $1 AND type IN ('REMOTE_INSTALL', 'REMOTE_UNINSTALL')
        ORDER BY created_at DESC LIMIT 1`, [agent.id])).rows[0] || null;
    // Je Modus der Grund, warum er für DIESEN Nutzer gerade nicht geht (Knopf aus, Hinweis dazu).
    const lock = await lockContext(agent);
    const scopeWhy = scopeRefusal(req);
    const blocked = Object.fromEntries(MODES.map((mode) => {
      if (scopeWhy) return [mode, scopeWhy];
      const r = sessionRefusal({ agent, mode, halt: lock.halt, values: eff.values, incidentOpen: lock.incidentOpen, may: (p) => hasPermission(req, p) });
      return [mode, r ? r.error : null];
    }));
    res.json({
      configured: configured(), installed: Boolean(agent.mesh_node_id), group: agent.mesh_group,
      consent: eff.values.remoteConsent, consentSource: eff.sources.remoteConsent?.label || policies.DEFAULT_LABEL,
      wantedGroup: wantedGroup(eff, agent), lastCommand: pending, sessions: last, blocked,
    });
  });

  app.post("/api/agents/:id/remote/install", async (req, res) => {
    if (!requirePermission(req, res, "rmm.remote.desktop")) return;
    if (!configured()) return res.status(503).json({ error: "Die Fernsteuerung ist auf diesem Server nicht eingerichtet (scripts/remote-setup.sh)." });
    const agent = await agentFor(req, res);
    if (!agent) return;
    const eff = await policyStore.effectiveForAgent(pool, agent);
    if (eff.values.remoteConsent === "disabled") return res.status(403).json({ error: `Fernsteuerung ist für dieses Gerät gesperrt (Richtlinie, ${eff.sources.remoteConsent?.label}).` });
    const group = wantedGroup(eff, agent);
    const url = installUrl(group);
    // Signierte Befehle (Paket H2): REMOTE_INSTALL startet eine EXE als SYSTEM — signaturpflichtig.
    const out = await commandQueue.enqueue(pool, {
      agent, type: "REMOTE_INSTALL", params: { url, group }, createdBy: currentUser(req), logAudit,
      auditDetail: `Fernsteuerung einrichten (${group === "consent" ? "mit Zustimmung" : "ohne Rückfrage"})`,
      signing: require("../lib/signing").contextFrom(req, currentUser),
    });
    if (out.error) return res.status(409).json({ error: out.error });
    if (out.awaitingSignature) return res.status(202).json(require("../lib/signing").awaitingResponse(out, { id: out.id, expiresAt: out.expiresAt }));
    res.json(out);
  });

  app.post("/api/agents/:id/remote/uninstall", async (req, res) => {
    if (!requirePermission(req, res, "rmm.remote.desktop")) return;
    const agent = await agentFor(req, res);
    if (!agent) return;
    const out = await commandQueue.enqueue(pool, { agent, type: "REMOTE_UNINSTALL", params: {}, createdBy: currentUser(req), logAudit });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json(out);
  });

  // Rechte jetzt entziehen (nur Admins): alle Techniker-Rechte auf diesem Gerät zurücknehmen und
  // offene Desktop-Sitzungen trennen. Als entzogen zählt nur, was MeshCentral bestätigt; der Rest
  // bleibt „ausstehend" und der Aufräumlauf zieht nach.
  app.post("/api/agents/:id/remote/revoke", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Nur Admins." });
    const agent = await agentFor(req, res);
    if (!agent) return;
    if (!agent.mesh_node_id) return res.json({ revoked: 0, requested: 0, errors: [] });
    const r = await meshUsers.revokeGrants(pool, mesh, { filter: { nodeId: agent.mesh_node_id }, reason: "entzogen", actor: currentUser(req), endSessions: true });
    await logAudit(pool, {
      customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-revoke",
      agentId: agent.id, deviceId: agent.general_device_id || undefined, result: r.errors.length ? "error" : "ok",
      detail: `Fernsteuerungs-Rechte entzogen: ${r.revoked} von ${r.requested} von MeshCentral bestätigt${r.reset ? "; offene Sitzungen werden getrennt" : ""}${r.errors.length ? ` — ${r.errors[0].slice(0, 200)}` : ""}`,
      actor: currentUser(req),
    });
    res.json(r);
  });

  // Sitzung öffnen: prüft Recht und Richtlinie, protokolliert, liefert die Adresse zum Öffnen.
  app.post("/api/agents/:id/remote/session", async (req, res) => {
    if (!requirePermission(req, res, "rmm.remote.desktop")) return;
    if (!configured()) return res.status(503).json({ error: "Die Fernsteuerung ist auf diesem Server nicht eingerichtet." });
    const agent = await agentFor(req, res);
    if (!agent) return;
    // Review W1 Nr. 9 (geklärt im Caddyfile, remote.{$DOMAIN}): die Sitzungsadresse (?login=…&gotonode=…)
    // läuft durch dieselbe Schranke /api/remote/gate wie die ganze Oberfläche. Bei SCOPE_REMOTE=off für
    // Konten mit Kundenbeschränkung zu — dann gar kein Recht und kein Login-Token. Bei on (Auftrag
    // kke-fern, zweite Runde Weg S): Gerät im Kreis (der Riegel prüft den Pfad schon; hier dieselbe 404
    // noch einmal), dann KEIN Login-Token, sondern eine Gerätefreigabe des Freigabe-Benutzers `user//s-…`
    // (openGrant share, mit Nachprüfung bei MeshCentral vor und nach dem Setzen des Links).
    const restricted = Boolean(req.scope && !unrestricted(req.scope, "fernsteuerung-sitzung"));
    if (restricted && !remoteScope.enabled()) {
      return res.status(403).json({ error: "Die Fernsteuerung läuft über eine Oberfläche, die für Konten mit Kundenbeschränkung gesperrt ist." });
    }
    if (restricted && !req.scope.has(agent.customer_id)) return res.status(404).json({ error: "Nicht gefunden" });
    if (!agent.mesh_node_id) return res.status(409).json({ error: "Auf diesem Gerät ist die Fernsteuerung noch nicht eingerichtet." });
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const consent = eff.values.remoteConsent;
    if (consent === "disabled") return res.status(403).json({ error: `Fernsteuerung ist für dieses Gerät gesperrt (Richtlinie, ${eff.sources.remoteConsent?.label}).` });
    const mode = MODES.includes(req.body?.mode) ? req.body.mode : "desktop";
    const viewmode = { desktop: 11, terminal: 12, files: 13 }[mode];
    const lock = await lockContext(agent);
    const refused = sessionRefusal({ agent, mode, halt: lock.halt, values: eff.values, incidentOpen: lock.incidentOpen, may: (p) => hasPermission(req, p) });
    if (refused) {
      await logAudit(pool, {
        customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-session",
        agentId: agent.id, deviceId: agent.general_device_id || undefined, result: "denied",
        detail: `Fernsteuerung (${MODE_LABELS[mode]}) abgelehnt: ${refused.error}`, actor: currentUser(req),
      }).catch(() => {});
      return res.status(refused.status).json({ error: refused.error });
    }
    const identity = meshUsers.identityOf(req, headerUtf8);
    const meshUser = (restricted ? meshControl.shareUserFor : meshControl.meshUserFor)(identity.uid);
    if (!meshUser) return res.status(403).json({ error: "Keine Authentik-Kennung in der Anfrage — die Fernsteuerung braucht eine SSO-Anmeldung." });
    const actor = currentUser(req);
    // Gerät in die Gruppe, die die Richtlinie verlangt — in beide Richtungen und immer bei
    // MeshCentral nachgefragt, nicht nur, wenn die Spalte mesh_group abweicht: MeshCentral ist
    // maßgeblich (Daten zurückgespielt, Knoten neu angelegt, von Hand verschoben). „Schon dort“
    // kostet einen Roundtrip. Scheitert es, gibt es keine Sitzung: sonst fragte MeshCentral trotz
    // „ohne Rückfrage“ bzw. schaltete trotz verlangter Zustimmung ohne Rückfrage auf.
    const group = wantedGroup(eff, agent);
    try {
      const moved = await mesh.withSession((c) => moveToGroup(pool, c, agent, group));
      if (moved) {
        await logAudit(pool, groupAudit(agent, group, `Richtlinie: ${consent}`, actor)).catch(() => {});
        if (group === "consent") {
          const r = await endUnattendedSessions(pool, mesh, meshUsers, agent, actor);
          // Erst trennen lassen, dann verbinden — sonst träfe der Neustart die neue Sitzung.
          if (r.reset) await waitForReset(pool, agent.id, resetWaitMs);
        }
      }
    } catch (err) {
      await logAudit(pool, {
        customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-session",
        agentId: agent.id, deviceId: agent.general_device_id || undefined, result: "error",
        detail: `Fernsteuerung (${mode}) nicht gestartet: Gerätegruppe „${GROUP_LABELS[group]}“ ließ sich nicht setzen — ${String(err.message || err).slice(0, 300)}`, actor,
      }).catch(() => {});
      return res.status(502).json({ error: `Die Richtlinie verlangt die Fernsteuerung ${GROUP_LABELS[group]}, das Gerät ließ sich in MeshCentral aber nicht umstellen: ${err.message}` });
    }
    const sessionId = (await pool.query(
      `INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, consent, mesh_user) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [agent.id, agent.customer_id, actor, mode, consent, meshUser])).rows[0]?.id;
    res.set("Cache-Control", "no-store");
    let grant;
    try {
      grant = await meshUsers.openGrant(pool, mesh, {
        identity, agent, mode, sessionId, actor, ...(restricted ? { verify: remoteScope.verifier(pool, req.scope), share: true } : {}),
      });
      // Die Schranke soll den neuen Stand bei MeshCentral sehen, nicht den zwischengespeicherten.
      if (restricted) remoteScope.clearCache(grant.meshUser);
    } catch (err) {
      if (sessionId) await pool.query(`UPDATE rmm_remote_sessions SET closed_at = now() WHERE id = $1`, [sessionId]).catch(() => {});
      await logAudit(pool, {
        customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-session",
        agentId: agent.id, deviceId: agent.general_device_id || undefined, result: "error",
        detail: `Fernsteuerung (${mode}) nicht gestartet: ${String(err.message || err).slice(0, 300)}`, actor,
      }).catch(() => {});
      return res.status(err.status || 502).json({ error: err.status ? err.message : `Fernsteuerung gerade nicht verfügbar: ${err.message}` });
    }
    await logAudit(pool, {
      customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-session",
      agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `Fernsteuerung (${mode}), Einwilligung: ${consent}, MeshCentral-Benutzer ${grant.meshUser}${restricted ? " (Gerätefreigabe)" : ""}, Recht bis ${new Date(grant.expiresAt).toISOString()}`,
      actor,
    });
    // Kundenkreis: die Freigabeseite statt der Oberfläche. Sie gilt bis zum Ende des Rechts (dann trennt
    // MeshCentral selbst) und öffnet sich nur hinter SSO und der Schranke für genau dieses Konto.
    if (restricted) {
      const url = `https://${HOST}/sharing?c=${encodeURIComponent(grant.shareCookie)}`;
      return res.json({ url, expiresInMinutes: meshUsers.GRANT_MINUTES, meshUser: grant.meshUser, grantMinutes: meshUsers.GRANT_MINUTES, share: true });
    }
    // hide=31: Kopf-, Tab- und Seitenleisten von MeshCentral aus — der Techniker sieht nur das Gerät.
    // Das Token gilt TOKEN_MINUTES und nur einmal; Caddy schreibt ?login= nicht ins Zugriffsprotokoll.
    const url = `https://${HOST}/?login=${encodeURIComponent(loginToken(grant.meshUser))}&gotonode=${encodeURIComponent(agent.mesh_node_id)}&viewmode=${viewmode}&hide=31`;
    res.json({ url, expiresInMinutes: TOKEN_MINUTES, meshUser: grant.meshUser, grantMinutes: meshUsers.GRANT_MINUTES });
  });
}

// Laufende Rechte gegen den heutigen Stand prüfen (Review, S5-Lücken): verschärfte Richtlinie
// (Fernsteuerung gesperrt, keine Skripte/kein Live-Terminal, kein voller Dateizugriff) und Agenten
// außer Betrieb oder in Wartestellung. Was nicht mehr erlaubt wäre, wird entzogen. Aufruf nach jeder
// Richtlinienänderung (policy-routes.js) und im Aufräumlauf (server.js, alle 5 Minuten). Quarantäne,
// Notaus und Vorfall prüft dieser Lauf NICHT — dort darf jemand mit rmm.incident weiterarbeiten;
// die entziehen server.js/incident-routes.js beim Umlegen.
// Rein: welche Modi wären für diesen Agenten mit dieser Richtlinie nicht mehr erlaubt?
function disallowedModes(agent, values) {
  if (!["active", "quarantined"].includes(agent.status) || (agent.status === "quarantined" && agent.approval_pending_at)) return [...MODES];
  if (values.remoteConsent === "disabled") return [...MODES];
  const out = [];
  if (!policies.allows(values, "scriptsEnabled") || !policies.allows(values, "terminalEnabled")) out.push("terminal");
  if (!policies.allows(values, "filesAccess", "full")) out.push("files");
  return out;
}

async function revokeByPolicy(pool, mesh, meshUsers, { actor = "Richtlinie" } = {}) {
  const { rows } = await pool.query(
    `SELECT DISTINCT a.* FROM rmm_agents a JOIN rmm_remote_grants g ON g.agent_id = a.id
      WHERE g.revoked_at IS NULL AND g.expires_at > now()`);
  const out = { requested: 0, revoked: 0, errors: [] };
  for (const agent of rows) {
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const modes = disallowedModes(agent, eff.values);
    if (!modes.length) continue;
    // Nur wenn in einem nicht mehr erlaubten Modus wirklich ein Recht läuft — sonst trennte der
    // Aufräumlauf alle fünf Minuten einen Bildschirm, nur weil die Vorgabe keine Konsole erlaubt
    // (Review 2026-10-01).
    const live = await pool.query(
      `SELECT 1 FROM rmm_remote_grants WHERE agent_id = $1 AND revoked_at IS NULL AND expires_at > now() AND mode = ANY($2::text[]) LIMIT 1`,
      [agent.id, modes]);
    if (!live.rows.length) continue;
    const r = await meshUsers.revokeGrants(pool, mesh, {
      filter: { agentIds: [agent.id], modes }, reason: "richtlinie", actor, endSessions: true,
    });
    out.requested += r.requested;
    out.revoked += r.revoked;
    out.errors.push(...r.errors);
  }
  return out;
}

// Alle eingerichteten Geräte in die Gruppe, die ihre Richtlinie heute verlangt — nach jeder
// Richtlinienänderung und im Aufräumlauf (server.js). Sonst wirkte eine verschärfte Richtlinie erst
// beim nächsten Aufschalten über doku; Rechte, die noch laufen, könnten MeshCentral bis dahin direkt
// ohne Rückfrage nutzen. Der Aufräumlauf holt außerdem nach, was beim Speichern scheiterte, und
// Änderungen der wirksamen Richtlinie ohne Speichern (anderer Kunde/Standort, als Server erkannt).
// Verglichen wird mit dem Stand in MeshCentral, nicht mit der Spalte mesh_group. Knoten, die
// MeshCentral nicht kennt (Demo-Agenten), werden übersprungen — ohne Knoten keine Sitzung.
// Gesperrte Geräte bleiben, wo sie sind: dort entzieht revokeByPolicy die Rechte.
// Läufe nacheinander: jeder liest die Richtlinie neu, der letzte Stand gewinnt.
let syncChain = Promise.resolve();
function syncGroups(pool, mesh, meshUsers, opts = {}) {
  const run = syncChain.then(() => syncGroupsNow(pool, mesh, meshUsers, opts));
  syncChain = run.catch(() => {});
  return run;
}

async function syncGroupsNow(pool, mesh, meshUsers, { logAudit = null, actor = "Richtlinie" } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM rmm_agents WHERE mesh_node_id <> '' AND status IN ('active', 'quarantined')`);
  const out = { requested: 0, moved: 0, missing: 0, errors: [] };
  if (!rows.length) return out;
  const wanted = [];
  for (const agent of rows) {
    const eff = await policyStore.effectiveForAgent(pool, agent);
    if (eff.values.remoteConsent !== "disabled") wanted.push({ agent, group: wantedGroup(eff, agent), consent: eff.values.remoteConsent });
  }
  const tightened = [];
  await mesh.withSession(async (c) => {
    const current = await c.nodeGroups();
    for (const { agent, group, consent } of wanted) {
      const at = current.get(meshControl.meshNodeId(agent.mesh_node_id));
      if (!at) { out.missing++; continue; }
      if (at === `mesh//${decodeURIComponent(MESH[group])}`) {
        if (agent.mesh_group !== group) await pool.query(`UPDATE rmm_agents SET mesh_group = $2 WHERE id = $1`, [agent.id, group]);
        continue;
      }
      out.requested++;
      try {
        await moveToGroup(pool, c, agent, group);
        out.moved++;
        if (group === "consent") tightened.push(agent);
        if (logAudit) await logAudit(pool, groupAudit(agent, group, `Richtlinie: ${consent}`, actor)).catch(() => {});
      } catch (err) {
        out.errors.push(`${agent.hostname}: ${err.message}`);
      }
    }
  });
  // Erst nach dem Steuerkanal oben: revokeGrants öffnet einen eigenen.
  for (const agent of tightened) {
    await endUnattendedSessions(pool, mesh, meshUsers, agent, actor).catch((err) => out.errors.push(`${agent.hostname}: ${err.message}`));
  }
  return out;
}

// Ergebnis von REMOTE_INSTALL/REMOTE_UNINSTALL übernehmen (Aufruf aus agent-api.js).
async function ingestResult(pool, agent, command, status, data) {
  if (command.type === "REMOTE_INSTALL" && status === "success") {
    const nodeId = typeof data?.nodeId === "string" && /^[A-Za-z0-9@$+/=_-]{10,120}$/.test(data.nodeId) ? data.nodeId : "";
    // Audit K4: eine Node-ID, die schon ein anderer aktiver Agent trägt, wird nicht übernommen —
    // sonst öffnete die Fernsteuerung für dieses Gerät ein fremdes, und dessen Gruppe/Einwilligung
    // würde verschoben. Ausgemusterte Agenten (Neuinstallation) geben ihre Node-ID frei.
    if (nodeId) {
      const r = await pool.query(
        `UPDATE rmm_agents SET mesh_node_id = $2, mesh_group = $3 WHERE id = $1
            AND NOT EXISTS (SELECT 1 FROM rmm_agents o WHERE o.id <> $1 AND o.mesh_node_id = $2 AND o.status IN ('active', 'quarantined'))`,
        [agent.id, nodeId, command.params?.group || ""]);
      if (!r.rowCount) console.warn(`Fernsteuerung: Agent ${agent.id} meldet eine Node-ID, die ein anderer Agent trägt — nicht übernommen.`);
    }
  }
  if (command.type === "REMOTE_UNINSTALL" && status === "success") {
    await pool.query(`UPDATE rmm_agents SET mesh_node_id = '', mesh_group = '' WHERE id = $1`, [agent.id]);
  }
}

module.exports = { register, ingestResult, loginToken, groupFor, wantedGroup, autoInstall, configured, forwardedPath, sessionRefusal, scopeRefusal, disallowedModes, revokeByPolicy, syncGroups, resetSessions, waitForReset, TOKEN_MINUTES, MODES };
