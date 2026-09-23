// Fernsteuerung über MeshCentral (Masterplan Kap. 26, 74–78, 137; Nutzerentscheidung 2026-09-23).
//
// Die Sitzung selbst läuft direkt zwischen Browser und MeshCentral (remote.<DOMAIN>, Remote Plane,
// Kap. 74) — nie durch doku oder die Befehlswarteschlange (Kap. 75). doku entscheidet nur, OB:
//   - Recht rmm.remote.desktop (Kap. 78)
//   - Richtlinie remoteConsent des Geräts nicht "disabled" (Kap. 77)
// und stellt dann ein kurzlebiges Login-Token aus. MeshCentral hat keine offenen Konten; ohne dieses
// Token kommt niemand hinein. Jede Sitzung steht in rmm_remote_sessions und im Audit.
const crypto = require("crypto");
const policyStore = require("./policy-store");
const commandQueue = require("./command-queue");

const HOST = process.env.REMOTE_HOST || "";
const KEY = /^[0-9a-f]{160}$/i.test(process.env.REMOTE_LOGIN_KEY || "") ? Buffer.from(process.env.REMOTE_LOGIN_KEY, "hex") : null;
const MESH = { unattended: process.env.REMOTE_MESH_UNATTENDED || "", consent: process.env.REMOTE_MESH_CONSENT || "" };

// Dasselbe Format wie MeshCentrals encodeCookie (AES-256-GCM, erste 32 Byte des Schlüssels, IV 12,
// Tag 16, Base64 mit + → @ und / → $). MeshCentral nimmt es als ?login=… an, prüft Alter (60 min)
// und legt eine Sitzung für den genannten Benutzer an.
function loginToken(userid = "user//emha") {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY.subarray(0, 32), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ u: userid, a: 3, time: Math.floor(Date.now() / 1000) }), "utf8"), cipher.final()]);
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

function register(app, { pool, requirePermission, logAudit, currentUser }) {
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
      `SELECT opened_by, mode, opened_at FROM rmm_remote_sessions WHERE agent_id = $1 ORDER BY opened_at DESC LIMIT 5`, [agent.id])).rows;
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
    await pool.query(`INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, consent) VALUES ($1, $2, $3, $4, $5)`,
      [agent.id, agent.customer_id, currentUser(req), mode, consent]);
    await logAudit(pool, {
      customerId: agent.customer_id, entityType: "rmm_remote_sessions", entityName: agent.hostname, action: "remote-session",
      agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `Fernsteuerung (${mode}), Einwilligung: ${consent}`, actor: currentUser(req),
    });
    // hide=31: Kopf-, Tab- und Seitenleisten von MeshCentral aus — der Techniker sieht nur das Gerät.
    const url = `https://${HOST}/?login=${encodeURIComponent(loginToken())}&gotonode=${encodeURIComponent(agent.mesh_node_id)}&viewmode=${viewmode}&hide=31`;
    res.json({ url });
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

module.exports = { register, ingestResult, loginToken, groupFor, configured };
