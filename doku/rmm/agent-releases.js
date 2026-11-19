// Agent-Selbstupdate, Serverseite (Masterplan Kap. 24, 25, 96–98).
//
//   offerFor()   die Heartbeat-Antwort bekommt ein Angebot: neuestes Release des Kanals der
//                Richtlinie (updateChannel), dessen Rollout den Ring des Geräts (updateRing) erreicht
//   register()   Hochladen/Freigeben (SSO, rmm.agent.update) und Paket/Ergebnis (Agent-Credential)
//
// Vertrauen: der Server ist hier nur Bote. Die Signatur über das Manifest entsteht auf dem
// Arbeitsplatz des Betreibers; der Agent prüft sie mit seinem eingebauten öffentlichen Schlüssel,
// dann SHA-256 und Größe der MSI, dann deren Authenticode-Signatur. Ein übernommener Server kann
// also kein Paket einschleusen — er kann höchstens ein echtes, signiertes Release zurückhalten.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const commandState = require("./command-state");
const commandGuard = require("../lib/command-guard");

const PUBLIC_KEY = crypto.createPublicKey(fs.readFileSync(path.join(__dirname, "..", "agent-update-public.pem")));
const VERSION = /^\d+\.\d+\.\d+$/;

function verifyManifest(text, signatureB64) {
  try {
    return crypto.verify("sha256", Buffer.from(text, "utf8"), { key: PUBLIC_KEY, dsaEncoding: "ieee-p1363" }, Buffer.from(signatureB64, "base64"));
  } catch {
    return false;
  }
}

// Erkennt, ob eine Datei überhaupt eine Authenticode-Signatur trägt (PE: Security-Directory, MSI:
// Stream "\x05DigitalSignature"). Nur ein Hinweis für die Oberfläche — geprüft wird auf dem Gerät.
function hasAuthenticodeMarker(buf) {
  return buf.indexOf(Buffer.from("\u0005DigitalSignature", "utf16le")) >= 0;
}

async function offerFor(pool, agent, values) {
  const ring = Number.isInteger(values.updateRing) ? values.updateRing : 3;
  const { rows } = await pool.query(
    `SELECT id, version, manifest, signature FROM rmm_agent_releases
      WHERE channel = $1 AND withdrawn_at IS NULL AND rollout_ring >= $2`,
    [values.updateChannel || "stable", ring]);
  const newer = rows
    .filter((r) => commandState.compareVersions(r.version, agent.agent_version || "0.0.0") > 0)
    .sort((a, b) => commandState.compareVersions(b.version, a.version));
  const r = newer[0];
  if (!r) return null;
  return { id: r.id, version: r.version, manifest: r.manifest, signature: r.signature, url: `/api/agent/v1/update/package/${r.id}` };
}

function register(app, { pool, express, requirePermission, logAudit, currentUser, requireAgent, uploadDir, multer }) {
  const dir = path.join(uploadDir, "agent-releases");
  fs.mkdirSync(dir, { recursive: true });
  const fileOf = (id) => path.join(dir, `${id}.msi`);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

  app.get("/api/rmm/agent-releases", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT r.id, r.version, r.channel, r.sha256, r.size, r.authenticode, r.rollout_ring, r.published_by, r.published_at, r.withdrawn_at,
              (SELECT json_object_agg(update_state, n) FROM (SELECT update_state, count(*)::int AS n FROM rmm_agents
                 WHERE update_version = r.version AND update_state <> '' GROUP BY update_state) x) AS states
         FROM rmm_agent_releases r ORDER BY r.published_at DESC LIMIT 50`);
    const agents = (await pool.query(
      `SELECT agent_version, count(*)::int AS n FROM rmm_agents WHERE status IN ('active', 'quarantined') GROUP BY agent_version ORDER BY agent_version DESC`)).rows;
    res.json({ items: rows, fleet: agents });
  });

  app.post("/api/rmm/agent-releases", upload.single("msi"), async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.update")) return;
    const file = req.file;
    const manifestText = String(req.body?.manifest || "").trim();
    const signature = String(req.body?.signature || "").trim();
    if (!file || !manifestText || !signature) return res.status(400).json({ error: "MSI, Manifest und Signatur sind nötig." });
    if (!verifyManifest(manifestText, signature)) return res.status(400).json({ error: "Die Signatur passt nicht zum Manifest (oder zu einem anderen Schlüssel)." });
    let m;
    try { m = JSON.parse(manifestText); } catch { return res.status(400).json({ error: "Manifest ist kein JSON." }); }
    if (m.product !== "EmhaCollector" || !VERSION.test(m.version || "") || !["stable", "beta", "dev"].includes(m.channel)) {
      return res.status(400).json({ error: "Manifest unvollständig (Produkt, Version, Kanal)." });
    }
    const sha = crypto.createHash("sha256").update(file.buffer).digest("hex");
    if (sha !== m.sha256 || file.size !== m.size) return res.status(400).json({ error: "Die MSI passt nicht zum Manifest (Prüfsumme oder Größe)." });
    if (m.notAfter && new Date(m.notAfter) < new Date()) return res.status(400).json({ error: "Das Manifest ist abgelaufen — neu signieren." });
    const ring = Math.min(3, Math.max(0, parseInt(req.body?.rolloutRing, 10) || 0));
    const authenticode = hasAuthenticodeMarker(file.buffer);
    let id;
    try {
      id = (await pool.query(
        `INSERT INTO rmm_agent_releases (version, channel, sha256, size, manifest, signature, authenticode, rollout_ring, published_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [m.version, m.channel, sha, file.size, manifestText, signature, authenticode, ring, currentUser(req)])).rows[0].id;
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: `Version ${m.version} im Kanal ${m.channel} gibt es schon.` });
      throw err;
    }
    fs.writeFileSync(fileOf(id), file.buffer);
    await logAudit(pool, {
      entityType: "rmm_agent_releases", entityName: `${m.version} (${m.channel})`, action: "published",
      detail: `SHA-256 ${sha.slice(0, 16)}…, Ring ${ring}${authenticode ? "" : " — OHNE Authenticode-Signatur: Agenten werden die Installation ablehnen"}`,
      actor: currentUser(req),
    });
    res.json({ id, authenticode });
  });

  app.patch("/api/rmm/agent-releases/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.agent.update")) return;
    const id = Number(req.params.id);
    const cur = Number.isInteger(id) ? (await pool.query(`SELECT * FROM rmm_agent_releases WHERE id = $1`, [id])).rows[0] : null;
    if (!cur) return res.status(404).json({ error: "Release nicht gefunden." });
    const ring = req.body?.rolloutRing === undefined ? cur.rollout_ring : Math.min(3, Math.max(0, parseInt(req.body.rolloutRing, 10) || 0));
    const withdraw = req.body?.withdrawn === true ? true : req.body?.withdrawn === false ? false : null;
    await pool.query(
      `UPDATE rmm_agent_releases SET rollout_ring = $2,
              withdrawn_at = CASE WHEN $3::boolean IS NULL THEN withdrawn_at WHEN $3 THEN COALESCE(withdrawn_at, now()) ELSE NULL END
        WHERE id = $1`, [id, ring, withdraw]);
    await logAudit(pool, {
      entityType: "rmm_agent_releases", entityName: `${cur.version} (${cur.channel})`, action: "updated",
      detail: `Ring ${ring}${withdraw === true ? ", zurückgezogen" : withdraw === false ? ", wieder angeboten" : ""}`, actor: currentUser(req),
    });
    res.json({ ok: true });
  });

  // --- Agentenseite ----------------------------------------------------------------------------

  app.get("/api/agent/v1/update/package/:id", requireAgent(async (req, res, agent) => {
    // Review M2: im Notaus und in Quarantäne kein Selbstupdate.
    const stop = await commandGuard.channelStop(pool, agent);
    if (stop) return res.status(423).json({ error: `Kein Update: ${stop}.` });
    const id = Number(req.params.id);
    const r = Number.isInteger(id) ? (await pool.query(`SELECT * FROM rmm_agent_releases WHERE id = $1 AND withdrawn_at IS NULL`, [id])).rows[0] : null;
    if (!r || !fs.existsSync(fileOf(r.id))) return res.status(404).json({ error: "Release nicht verfügbar." });
    await pool.query(`UPDATE rmm_agents SET update_state = 'downloaded', update_version = $2, update_at = now(), update_detail = '' WHERE id = $1`, [agent.id, r.version]);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(r.size));
    fs.createReadStream(fileOf(r.id)).pipe(res);
  }, { bucket: "transfer", limit: 600 }));

  // Die MSI der Version, die gerade läuft — als Rückfallpaket für ein späteres Update (Kap. 98).
  app.get("/api/agent/v1/update/current-package", requireAgent(async (req, res, agent) => {
    const r = (await pool.query(
      `SELECT * FROM rmm_agent_releases WHERE version = $1 AND withdrawn_at IS NULL ORDER BY published_at DESC LIMIT 1`,
      [agent.agent_version || ""])).rows[0];
    if (!r || !fs.existsSync(fileOf(r.id))) return res.status(404).json({ error: "Kein Paket für diese Version." });
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("X-Content-SHA256", r.sha256);
    fs.createReadStream(fileOf(r.id)).pipe(res);
  }, { bucket: "transfer", limit: 600 }));

  const STATES = ["blocked", "installing", "installed", "rolled_back", "failed"];
  app.post("/api/agent/v1/update/result", express.json({ limit: "8kb" }), requireAgent(async (req, res, agent) => {
    const state = STATES.includes(req.body?.status) ? req.body.status : null;
    const version = VERSION.test(req.body?.version || "") ? req.body.version : "";
    if (!state || !version) return res.status(400).json({ error: "status und version sind Pflicht." });
    const detail = String(req.body?.detail || "").slice(0, 1000);
    const prev = (await pool.query(`SELECT update_state, update_version FROM rmm_agents WHERE id = $1`, [agent.id])).rows[0];
    await pool.query(`UPDATE rmm_agents SET update_state = $2, update_version = $3, update_detail = $4, update_at = now() WHERE id = $1`,
      [agent.id, state, version, detail]);
    // Ins Audit nur Zustandswechsel — "blocked" käme sonst mit jedem Heartbeat.
    if (!prev || prev.update_state !== state || prev.update_version !== version) {
      await logAudit(pool, {
        customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname, action: `update-${state}`,
        agentId: agent.id, deviceId: agent.general_device_id || undefined, detail: `${version}: ${detail}`.slice(0, 500),
        actor: "agent", result: ["failed", "rolled_back", "blocked"].includes(state) ? "error" : "ok",
      });
    }
    res.json({ ok: true });
  }));
}

module.exports = { offerFor, register, verifyManifest, hasAuthenticodeMarker };
