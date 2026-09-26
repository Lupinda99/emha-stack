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
const crypto = require("crypto");
const policyStore = require("./policy-store");
const commandQueue = require("./command-queue");
const meshControl = require("./lib/mesh-control");
const meshUsersLib = require("./lib/mesh-users");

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
// Rückfrage: ohne angemeldeten Benutzer gibt es niemanden, der gefragt werden könnte, und
// MeshCentral lässt die Verbindung dann zu.
function groupFor(consent) {
  return consent === "unattended" ? "unattended" : "consent";
}

// Pfad der Anfrage an MeshCentral, die Caddy gerade prüfen lässt (forward_auth setzt
// X-Forwarded-Uri) — ohne Query, denn dort stünde das Login-Token.
function forwardedPath(req) {
  return String(req.header("X-Forwarded-Uri") || "").split("?")[0] || "/";
}

function register(app, {
  pool, requirePermission, hasPermission, logAudit, currentUser, headerUtf8 = null, isAdminReq = () => false,
  mesh = meshControl.createClient(), meshUsers = meshUsersLib,
}) {
  // Schranke vor der MeshCentral-Oberfläche (Caddy: forward_auth nach Authentik, dann hierher).
  // 204 = durchlassen, sonst antwortet Caddy dem Browser mit genau dieser Antwort. Kein
  // requirePermission: die Oberfläche lädt Dutzende Dateien, ein Verlaufseintrag je Datei wäre
  // Lärm. Protokolliert wird die Ablehnung nur für den Seitenaufruf selbst ("/").
  app.get("/api/remote/gate", (req, res) => {
    res.set("Cache-Control", "no-store");
    const user = req.header("X-Authentik-Username") || "";
    if (user && hasPermission(req, "rmm.remote.desktop")) return res.status(204).end();
    if (user && forwardedPath(req) === "/") {
      logAudit(pool, {
        entityType: "request", entityName: "Fernsteuerung (remote)", action: "denied",
        detail: "Recht rmm.remote.desktop fehlt", actor: currentUser(req), result: "denied",
      }).catch((e) => console.error("audit:", e.message));
    }
    res.status(user ? 403 : 401).type("text/plain; charset=utf-8")
      .send(user ? "Für die Fernsteuerung fehlt dir das Recht „Fernsteuerung (Remote Desktop)“." : "Nicht angemeldet.");
  });

  const agentFor = async (req, res) => {
    const id = Number(req.params.id);
    const a = Number.isInteger(id) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null;
    if (!a) res.status(404).json({ error: "Agent nicht gefunden." });
    return a || null;
  };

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
    res.json({
      configured: configured(), installed: Boolean(agent.mesh_node_id), group: agent.mesh_group,
      consent: eff.values.remoteConsent, consentSource: eff.sources.remoteConsent?.label || "Standard",
      wantedGroup: groupFor(eff.values.remoteConsent), lastCommand: pending, sessions: last,
    });
  });

  app.post("/api/agents/:id/remote/install", async (req, res) => {
    if (!requirePermission(req, res, "rmm.remote.desktop")) return;
    if (!configured()) return res.status(503).json({ error: "Die Fernsteuerung ist auf diesem Server nicht eingerichtet (scripts/remote-setup.sh)." });
    const agent = await agentFor(req, res);
    if (!agent) return;
    const eff = await policyStore.effectiveForAgent(pool, agent);
    if (eff.values.remoteConsent === "disabled") return res.status(403).json({ error: `Fernsteuerung ist für dieses Gerät gesperrt (Richtlinie, ${eff.sources.remoteConsent?.label}).` });
    const group = groupFor(eff.values.remoteConsent);
    // Die IDs liegen URL-kodiert in .env (remote-setup.sh: $ und @ wären dort sonst Variablen).
    const url = `https://${HOST}/meshagents?id=4&meshid=${MESH[group]}&installflags=0`;
    const out = await commandQueue.enqueue(pool, {
      agent, type: "REMOTE_INSTALL", params: { url, group }, createdBy: currentUser(req), logAudit,
      auditDetail: `Fernsteuerung einrichten (${group === "consent" ? "mit Zustimmung" : "ohne Rückfrage"})`,
    });
    if (out.error) return res.status(409).json({ error: out.error });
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
      detail: `Fernsteuerungs-Rechte entzogen: ${r.revoked} von ${r.requested} von MeshCentral bestätigt${r.errors.length ? ` — ${r.errors[0].slice(0, 200)}` : ""}`,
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
    if (!agent.mesh_node_id) return res.status(409).json({ error: "Auf diesem Gerät ist die Fernsteuerung noch nicht eingerichtet." });
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const consent = eff.values.remoteConsent;
    if (consent === "disabled") return res.status(403).json({ error: `Fernsteuerung ist für dieses Gerät gesperrt (Richtlinie, ${eff.sources.remoteConsent?.label}).` });
    // Richtlinie verschärft, Agent steckt noch in der Gruppe ohne Rückfrage → erst neu einrichten.
    if (agent.mesh_group === "unattended" && groupFor(consent) === "consent") {
      return res.status(409).json({ error: "Die Richtlinie verlangt jetzt eine Zustimmung — die Fernsteuerung auf diesem Gerät bitte neu einrichten." });
    }
    const mode = ["desktop", "terminal", "files"].includes(req.body?.mode) ? req.body.mode : "desktop";
    const viewmode = { desktop: 11, terminal: 12, files: 13 }[mode];
    const identity = meshUsers.identityOf(req, headerUtf8);
    const meshUser = meshControl.meshUserFor(identity.uid);
    if (!meshUser) return res.status(403).json({ error: "Keine Authentik-Kennung in der Anfrage — die Fernsteuerung braucht eine SSO-Anmeldung." });
    const actor = currentUser(req);
    const sessionId = (await pool.query(
      `INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, consent, mesh_user) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [agent.id, agent.customer_id, actor, mode, consent, meshUser])).rows[0]?.id;
    res.set("Cache-Control", "no-store");
    let grant;
    try {
      grant = await meshUsers.openGrant(pool, mesh, { identity, agent, mode, sessionId, actor });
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
      detail: `Fernsteuerung (${mode}), Einwilligung: ${consent}, MeshCentral-Benutzer ${grant.meshUser}, Recht bis ${new Date(grant.expiresAt).toISOString()}`,
      actor,
    });
    // hide=31: Kopf-, Tab- und Seitenleisten von MeshCentral aus — der Techniker sieht nur das Gerät.
    // Das Token gilt TOKEN_MINUTES und nur einmal; Caddy schreibt ?login= nicht ins Zugriffsprotokoll.
    const url = `https://${HOST}/?login=${encodeURIComponent(loginToken(grant.meshUser))}&gotonode=${encodeURIComponent(agent.mesh_node_id)}&viewmode=${viewmode}&hide=31`;
    res.json({ url, expiresInMinutes: TOKEN_MINUTES, meshUser: grant.meshUser, grantMinutes: meshUsers.GRANT_MINUTES });
  });
}

// Ergebnis von REMOTE_INSTALL/REMOTE_UNINSTALL übernehmen (Aufruf aus agent-api.js).
async function ingestResult(pool, agent, command, status, data) {
  if (command.type === "REMOTE_INSTALL" && status === "success") {
    const nodeId = typeof data?.nodeId === "string" && /^[A-Za-z0-9@$+/=_-]{10,120}$/.test(data.nodeId) ? data.nodeId : "";
    if (nodeId) await pool.query(`UPDATE rmm_agents SET mesh_node_id = $2, mesh_group = $3 WHERE id = $1`, [agent.id, nodeId, command.params?.group || ""]);
  }
  if (command.type === "REMOTE_UNINSTALL" && status === "success") {
    await pool.query(`UPDATE rmm_agents SET mesh_node_id = '', mesh_group = '' WHERE id = $1`, [agent.id]);
  }
}

module.exports = { register, ingestResult, loginToken, groupFor, configured, forwardedPath, TOKEN_MINUTES };
