// Dateiübertragung zwischen Browser und Gerät (Masterplan Kap. 80, 81).
//
// Immer über den Server, in Blöcken, mit SHA-256 am Ende — nie durch die Befehlswarteschlange.
//
//   Gerät → Browser (Herunterladen)
//     POST /api/agents/:id/files/pull {path}      legt die Übertragung an und reiht FILE_PULL ein
//     PUT  /api/agent/v1/transfers/:id/chunk      der Agent schickt Blöcke (offset im Query)
//     POST /api/agent/v1/transfers/:id/complete   {size, sha256} — der Server prüft nach
//     GET  /api/transfers/:id/file                der Browser holt die fertige Datei
//   Browser → Gerät (Hochladen)
//     POST /api/agents/:id/files/push?path=…      Rohdaten im Body; reiht FILE_PUSH ein
//     GET  /api/agent/v1/transfers/:id/content    der Agent holt die Datei
//
// Jede Übertragung ist an Agent, Benutzer und Pfad gebunden und läuft nach einer Stunde ab
// (Kap. 81). Die Dateien liegen im Upload-Volume und werden mit dem Eintrag entfernt.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const commandQueue = require("./rmm/command-queue");
const commandGuard = require("./lib/command-guard");

const MAX_BYTES = 512 * 1024 * 1024;       // 512 MB je Übertragung
const CHUNK_MAX = 16 * 1024 * 1024;
const TTL_MINUTES = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WIN_PATH = /^(?:[A-Za-z]:\\|\\\\[^\\/:*?"<>|]+\\)[^*?"<>|\u0000-\u001f]*$/;
const commandState = require("./rmm/command-state");
// Registry-Export (REG_EXPORT, Agent 2.9): Übertragung mit Pfad „registry:HKLM\…", höchstens 4 MB.
const REGISTRY_PREFIX = "registry:";
const REGISTRY_MAX_BYTES = 4 * 1024 * 1024;
const isRegistryTransfer = (t) => String(t.path || "").startsWith(REGISTRY_PREFIX);

function register(app, { pool, express, requirePermission, hasPermission, logAudit, currentUser, requireAgent, uploadDir }) {
  const dir = path.join(uploadDir, "transfers");
  fs.mkdirSync(dir, { recursive: true });
  const fileOf = (id) => path.join(dir, id);
  // Agent-Blöcke: erst anmelden, DANN lesen (Audit F4) — und nie entpacken (der Agent schickt kein
  // gzip; mit inflate wuchsen 16 KB auf der Leitung zu 16 MB im Speicher). gzip → 415.
  const raw = express.raw({ type: () => true, limit: CHUNK_MAX, inflate: false });
  const rawUpload = express.raw({ type: () => true, limit: MAX_BYTES });

  async function agentFor(req, res) {
    const id = Number(req.params.id);
    const agent = Number.isInteger(id) ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null;
    if (!agent) res.status(404).json({ error: "Agent nicht gefunden." });
    return agent || null;
  }

  // --- Gerät → Browser -------------------------------------------------------------------------

  app.post("/api/agents/:id/files/pull", async (req, res) => {
    if (!requirePermission(req, res, "rmm.files.read")) return;
    const agent = await agentFor(req, res);
    if (!agent) return;
    const p = String(req.body?.path || "");
    if (!WIN_PATH.test(p) || p.length > 1024) return res.status(400).json({ error: "Ungültiger Pfad." });
    const t = (await pool.query(
      `INSERT INTO rmm_file_transfers (agent_id, customer_id, direction, path, file_name, created_by, expires_at)
       VALUES ($1, $2, 'from_device', $3, $4, $5, now() + ($6 || ' minutes')::interval) RETURNING id`,
      [agent.id, agent.customer_id, p, p.split("\\").pop().slice(0, 255), currentUser(req), String(TTL_MINUTES)])).rows[0];
    const out = await commandQueue.enqueue(pool, {
      agent, type: "FILE_PULL", params: { transferId: t.id, path: p }, createdBy: currentUser(req), logAudit,
      auditDetail: `Datei vom Gerät holen: ${p}`,
    });
    if (out.error) {
      await pool.query(`UPDATE rmm_file_transfers SET status = 'failed', detail = $2 WHERE id = $1`, [t.id, out.error]);
      return res.status(409).json({ error: out.error });
    }
    await pool.query(`UPDATE rmm_file_transfers SET command_id = $2 WHERE id = $1`, [t.id, out.id]);
    res.json({ transferId: t.id, commandId: out.id });
  });

  // Registry als .reg exportieren (Agent 2.9, Abgleich Nr. 30): derselbe Kanal wie FILE_PULL, aber mit
  // dem Registry-Recht und höchstens 4 MB. Der Pfad der Übertragung beginnt mit „registry:" — daran
  // erkennen Download und Blockannahme die Art.
  app.post("/api/agents/:id/registry/export", async (req, res) => {
    if (!requirePermission(req, res, "rmm.registry.read")) return;
    const agent = await agentFor(req, res);
    if (!agent) return;
    const hive = String(req.body?.hive || "");
    const keyPath = String(req.body?.path || "").replace(/^\\+|\\+$/g, "");
    const bad = commandState.validateParams("REG_EXPORT", { transferId: "00000000-0000-4000-8000-000000000000", hive, path: keyPath });
    if (bad || !keyPath) return res.status(400).json({ error: bad || "Schlüssel fehlt — ganze Zweige exportiert der Agent nicht." });
    const fileName = `${hive}-${keyPath.split("\\").pop()}`.replace(/[^A-Za-z0-9ÄÖÜäöüß._-]+/g, "_").slice(0, 120) + ".reg";
    const t = (await pool.query(
      `INSERT INTO rmm_file_transfers (agent_id, customer_id, direction, path, file_name, created_by, expires_at)
       VALUES ($1, $2, 'from_device', $3, $4, $5, now() + ($6 || ' minutes')::interval) RETURNING id`,
      [agent.id, agent.customer_id, `${REGISTRY_PREFIX}${hive}\\${keyPath}`, fileName, currentUser(req), String(TTL_MINUTES)])).rows[0];
    const out = await commandQueue.enqueue(pool, {
      agent, type: "REG_EXPORT", params: { transferId: t.id, hive, path: keyPath }, createdBy: currentUser(req), logAudit,
      auditDetail: `Registry exportieren: ${hive}\\${keyPath}`,
    });
    if (out.error) {
      await pool.query(`UPDATE rmm_file_transfers SET status = 'failed', detail = $2 WHERE id = $1`, [t.id, out.error]);
      return res.status(409).json({ error: out.error });
    }
    await pool.query(`UPDATE rmm_file_transfers SET command_id = $2 WHERE id = $1`, [t.id, out.id]);
    res.json({ transferId: t.id, commandId: out.id });
  });

  app.get("/api/transfers/:id", async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Nicht gefunden." });
    const t = (await pool.query(`SELECT id, direction, path, file_name, size, received, sha256, status, detail, created_by, created_at, expires_at
                                   FROM rmm_file_transfers WHERE id = $1`, [req.params.id])).rows[0];
    if (!t || t.created_by !== currentUser(req)) return res.status(404).json({ error: "Nicht gefunden." });
    res.json(t);
  });

  app.get("/api/transfers/:id/file", async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Nicht gefunden." });
    const t = (await pool.query(`SELECT * FROM rmm_file_transfers WHERE id = $1`, [req.params.id])).rows[0];
    // Nur wer die Übertragung angestoßen hat (Kap. 81: "an Benutzer gebunden").
    if (!t || t.created_by !== currentUser(req) || t.direction !== "from_device") return res.status(404).json({ error: "Nicht gefunden." });
    // Registry-Export: Registry-Recht statt Datei-Recht (dieselbe Prüfung wie beim Anlegen).
    if (!requirePermission(req, res, isRegistryTransfer(t) ? "rmm.registry.read" : "rmm.files.read")) return;
    if (t.status !== "ready" && t.status !== "done") return res.status(409).json({ error: "Die Datei ist noch nicht vollständig." });
    if (new Date(t.expires_at) < new Date() || !fs.existsSync(fileOf(t.id))) return res.status(410).json({ error: "Die Übertragung ist abgelaufen." });
    await pool.query(`UPDATE rmm_file_transfers SET status = 'done' WHERE id = $1`, [t.id]);
    await logAudit(pool, { customerId: t.customer_id, entityType: "rmm_file_transfers", entityName: t.file_name, action: "downloaded",
      agentId: t.agent_id, detail: `${t.path} (${t.size} Bytes, SHA-256 ${t.sha256.slice(0, 16)}…)`, actor: currentUser(req) });
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(t.size));
    // RFC 5987: Umlaute im Dateinamen, ohne dass ein Anführungszeichen die Kopfzeile bricht.
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(t.file_name || "datei")}`);
    fs.createReadStream(fileOf(t.id)).pipe(res);
  });

  // --- Browser → Gerät -------------------------------------------------------------------------

  app.post("/api/agents/:id/files/push", rawUpload, async (req, res) => {
    if (!requirePermission(req, res, "rmm.files.write")) return;
    const agent = await agentFor(req, res);
    if (!agent) return;
    const p = String(req.query.path || "");
    if (!WIN_PATH.test(p) || p.length > 1024 || p.endsWith("\\")) return res.status(400).json({ error: "Ungültiger Zielpfad (vollständiger Dateipfad nötig)." });
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (body.length === 0) return res.status(400).json({ error: "Leere Datei." });
    const sha = crypto.createHash("sha256").update(body).digest("hex");
    const t = (await pool.query(
      `INSERT INTO rmm_file_transfers (agent_id, customer_id, direction, path, file_name, size, received, sha256, status, created_by, expires_at)
       VALUES ($1, $2, 'to_device', $3, $4, $5, $5, $6, 'ready', $7, now() + ($8 || ' minutes')::interval) RETURNING id`,
      [agent.id, agent.customer_id, p, p.split("\\").pop().slice(0, 255), body.length, sha, currentUser(req), String(TTL_MINUTES)])).rows[0];
    fs.writeFileSync(fileOf(t.id), body);
    // Signierte Befehle (Paket H2): Dateien aufs Gerät schreiben ist signaturpflichtig. Die Nutzlast bindet
    // params samt sha256 der Datei — eine andere Datei passte nicht mehr zur Signatur.
    const out = await commandQueue.enqueue(pool, {
      agent, type: "FILE_PUSH", params: { transferId: t.id, path: p, sha256: sha, overwrite: req.query.overwrite === "1" },
      createdBy: currentUser(req), logAudit, auditDetail: `Datei aufs Gerät: ${p} (${body.length} Bytes)`,
      signing: require("./lib/signing").contextFrom(req, currentUser),
    });
    if (out.error) {
      fs.rmSync(fileOf(t.id), { force: true });
      await pool.query(`UPDATE rmm_file_transfers SET status = 'failed', detail = $2 WHERE id = $1`, [t.id, out.error]);
      return res.status(409).json({ error: out.error });
    }
    await pool.query(`UPDATE rmm_file_transfers SET command_id = $2 WHERE id = $1`, [t.id, out.id]);
    if (out.awaitingSignature) {
      return res.status(202).json(require("./lib/signing").awaitingResponse(out, { transferId: t.id, commandId: out.id, sha256: sha }));
    }
    res.json({ transferId: t.id, commandId: out.id, sha256: sha, ...(out.signatureNotice ? { signatureNotice: out.signatureNotice } : {}) });
  });

  // --- Agentenseite ----------------------------------------------------------------------------

  async function transferFor(req, res, agent, direction) {
    if (!UUID.test(req.params.id)) { res.status(404).json({ error: "Unbekannte Übertragung." }); return null; }
    const t = (await pool.query(`SELECT * FROM rmm_file_transfers WHERE id = $1 AND agent_id = $2 AND direction = $3`,
      [req.params.id, agent.id, direction])).rows[0];
    if (!t) { res.status(404).json({ error: "Unbekannte Übertragung." }); return null; }
    if (new Date(t.expires_at) < new Date()) { res.status(410).json({ error: "Übertragung abgelaufen." }); return null; }
    // Review M2: Notaus „alles" und Quarantäne brechen laufende Übertragungen ab.
    const stop = await commandGuard.channelStop(pool, agent);
    if (stop) {
      await pool.query(`UPDATE rmm_file_transfers SET status = 'failed', detail = $2 WHERE id = $1 AND status NOT IN ('done', 'failed', 'expired')`, [t.id, stop]);
      res.status(423).json({ error: `Übertragung abgebrochen: ${stop}.` });
      return null;
    }
    return t;
  }

  // requireAgent als vorgeschaltete Prüfung: Credential, Takt und Content-Length (maxBytes) vor dem Lesen.
  const chunkGate = (req, res, next) => requireAgent(async (rq, _rs, agent) => { rq.agent = agent; next(); },
    { bucket: "transfer", limit: 600, maxBytes: CHUNK_MAX })(req, res).catch(next);
  app.put("/api/agent/v1/transfers/:id/chunk", chunkGate, raw, async (req, res) => {
    const agent = req.agent;
    const t = await transferFor(req, res, agent, "from_device");
    if (!t) return;
    if (!["pending", "transferring"].includes(t.status)) return res.status(409).json({ error: "Übertragung ist abgeschlossen." });
    const offset = Number(req.query.offset);
    const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    // Nur lückenlos anhängen: ein Block an falscher Stelle ist ein Fehler, keine Datei.
    if (!Number.isInteger(offset) || offset !== Number(t.received)) return res.status(409).json({ error: "Falscher Versatz.", expected: Number(t.received) });
    if (offset + chunk.length > MAX_BYTES) return res.status(413).json({ error: "Datei zu groß (höchstens 512 MB)." });
    if (isRegistryTransfer(t) && offset + chunk.length > REGISTRY_MAX_BYTES) return res.status(413).json({ error: "Registry-Export zu groß (höchstens 4 MB)." });
    fs.appendFileSync(fileOf(t.id), chunk);
    await pool.query(`UPDATE rmm_file_transfers SET received = received + $2, status = 'transferring' WHERE id = $1`, [t.id, chunk.length]);
    res.json({ received: offset + chunk.length });
  });

  app.post("/api/agent/v1/transfers/:id/complete", express.json({ limit: "4kb" }), requireAgent(async (req, res, agent) => {
    const t = await transferFor(req, res, agent, "from_device");
    if (!t) return;
    const f = fileOf(t.id);
    const size = fs.existsSync(f) ? fs.statSync(f).size : 0;
    const sha = size ? crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") : crypto.createHash("sha256").update("").digest("hex");
    const claimed = String(req.body?.sha256 || "").toLowerCase();
    if (claimed !== sha || Number(req.body?.size) !== size) {
      fs.rmSync(f, { force: true });
      await pool.query(`UPDATE rmm_file_transfers SET status = 'failed', detail = 'Prüfsumme stimmt nicht' WHERE id = $1`, [t.id]);
      return res.status(422).json({ error: "Prüfsumme oder Größe stimmt nicht." });
    }
    await pool.query(`UPDATE rmm_file_transfers SET status = 'ready', size = $2, sha256 = $3 WHERE id = $1`, [t.id, size, sha]);
    res.json({ ok: true });
  }, { bucket: "transfer", limit: 600 }));

  app.get("/api/agent/v1/transfers/:id/content", requireAgent(async (req, res, agent) => {
    const t = await transferFor(req, res, agent, "to_device");
    if (!t) return;
    if (!fs.existsSync(fileOf(t.id))) return res.status(410).json({ error: "Datei nicht mehr vorhanden." });
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(t.size));
    res.setHeader("X-Content-SHA256", t.sha256);
    fs.createReadStream(fileOf(t.id)).pipe(res);
  }, { bucket: "transfer", limit: 600 }));

  // Stündlich (server.js): abgelaufene Übertragungen samt Datei entfernen.
  return {
    async purgeExpired() {
      const { rows } = await pool.query(
        `UPDATE rmm_file_transfers SET status = CASE WHEN status IN ('done', 'failed') THEN status ELSE 'expired' END
          WHERE expires_at < now() AND status <> 'expired' RETURNING id`);
      for (const r of rows) fs.rmSync(fileOf(r.id), { force: true });
      await pool.query(`DELETE FROM rmm_file_transfers WHERE expires_at < now() - interval '30 days'`);
      return rows.length;
    },
  };
}

module.exports = { register, WIN_PATH, REGISTRY_PREFIX, REGISTRY_MAX_BYTES, isRegistryTransfer };
