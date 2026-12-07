// Skriptbibliothek und Skriptläufe (Masterplan Kap. 20, 86–88). Rechte, Audit und Nutzer kommen
// aus server.js herein.
//
//   rmm.view          Liste der Skripte (Name, Sprache, Version) — nicht der Text
//   rmm.script.run    Text lesen, an ein Gerät schicken, Läufe und Ausgaben sehen
//   rmm.scripts.edit  anlegen, neue Version veröffentlichen, archivieren
const scripts = require("./scripts");
const commandQueue = require("./command-queue");
const commandBus = require("../lib/command-bus");
// Signierte Befehle (Paket H2): Signatur je Version, Nutzlast nach dem Veröffentlichen.
const signing = require("../lib/signing");
const signatureVerify = require("../lib/webauthn-verify");
const { scopeOf, allows, unrestricted } = require("../lib/rmm-scope");

// commandSource(req): 'api' für Aufrufe der öffentlichen API (lib/rmm-api.js), sonst 'manual'.
function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, express, commandSource = () => "manual" }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  // Skripte bis 256 KB — der globale Parser von doku ist enger gefasst.
  const bigBody = express.json({ limit: "600kb" });

  // Signaturstand je Version für die Anzeige: signiert von, Schlüsselname, gilt (Schlüssel aktiv in der
  // Liste und hier nicht widerrufen). Die Prüfung selbst lief beim Annehmen (lib/signing.js).
  async function signatureInfo(rows) {
    const kids = [...new Set(rows.map((r) => r.signature_kid).filter(Boolean))];
    if (!kids.length) return new Map();
    const trust = await signing.serverTrust(pool);
    const names = new Map((await pool.query(`SELECT kid, name FROM rmm_signing_keys WHERE kid = ANY($1::text[])`, [kids])).rows.map((k) => [k.kid, k.name]));
    return new Map(kids.map((kid) => {
      const k = trust ? signatureVerify.trustFind(trust, kid) : null;
      return [kid, { keyName: names.get(kid) || null, valid: Boolean(k && k.active) }];
    }));
  }
  const signatureOf = (row, info) => (row.signature_kid
    ? { signed: true, signedBy: row.signed_by || null, signedAt: row.signed_at || null, keyName: (info.get(row.signature_kid) || {}).keyName || null, valid: Boolean((info.get(row.signature_kid) || {}).valid) }
    : { signed: false });

  // sc: Kundenkreis — kundeneigenes Skript eines fremden Kunden ist „nicht gefunden", globale lesbar.
  async function scriptWithVersions(id, withBody, sc) {
    const s = (await pool.query(
      `SELECT s.*, c.name AS customer_name FROM rmm_scripts s LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.id = $1 AND ${sc.sqlOrGlobal("s.customer_id")}`, [id])).rows[0];
    if (!s) return null;
    const v = await pool.query(
      `SELECT id, version, ${withBody ? "body," : ""} sha256, parameters, timeout_seconds, note, published_by, published_at,
              signature_kid, signed_by, signed_at
         FROM rmm_script_versions WHERE script_id = $1 ORDER BY version DESC`, [id]);
    const info = await signatureInfo(v.rows);
    const versions = v.rows.map(({ signature_kid: kid, signed_by: by, signed_at: at, ...rest }) => ({
      ...rest, signature: signatureOf({ signature_kid: kid, signed_by: by, signed_at: at }, info),
    }));
    return { ...s, versions, signatureMode: await signing.libraryMode(pool, s.customer_id || null) };
  }

  // Vor dem Veröffentlichen (Format §6): in „erzwingen" ohne eigenen Schlüssel in der Liste abbrechen —
  // die Version liefe nirgends. Liefert eine Fehlermeldung oder null.
  async function publishRefusal(req, customerId) {
    const mode = await signing.libraryMode(pool, customerId || null);
    if (mode !== "enforce") return { mode };
    if ((await signing.usableKeys(pool, currentUser(req))).length) return { mode };
    return { mode, error: "Signatur nötig: in einer Richtlinie gilt „Signierte Befehle: erzwingen“, und du hast keinen Signierschlüssel in der Vertrauensliste. Unter RMM › RMM-Einstellungen › Erweitert › Signierschlüssel einen registrieren und die Liste neu signieren lassen." };
  }
  // Nach dem Veröffentlichen: Nutzlast zum Signieren (wenn der Benutzer einen Schlüssel hat), sonst in
  // „warnen" ein Hinweis.
  async function signingAfterPublish(req, scriptId, version, mode) {
    if (mode === "off") return {};
    const sig = await signing.versionSigning(pool, { scriptId, version, user: currentUser(req) });
    if (sig && sig.payload) return { signing: sig };
    return { signatureNotice: "Version unsigniert veröffentlicht: du hast keinen Signierschlüssel in der Vertrauensliste. Im Modus „erzwingen“ läuft sie nicht." };
  }

  app.get("/api/rmm/scripts", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = intId(req.query.customerId);
    const { rows } = await pool.query(
      `SELECT s.id, s.name, s.description, s.language, s.category, s.customer_id, s.archived_at, s.created_by,
              c.name AS customer_name, v.id AS version_id, v.version, v.sha256, v.parameters, v.published_at, v.published_by,
              v.signature_kid, v.signed_by, v.signed_at
         FROM rmm_scripts s
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN LATERAL (SELECT * FROM rmm_script_versions WHERE script_id = s.id ORDER BY version DESC LIMIT 1) v ON true
        WHERE ($1::int IS NULL OR s.customer_id IS NULL OR s.customer_id = $1)
          AND ($2::boolean OR s.archived_at IS NULL) AND ${scopeOf(req).sqlOrGlobal("s.customer_id")}
        ORDER BY s.category, lower(s.name)`,
      [customerId, req.query.archived === "1"]);
    const info = await signatureInfo(rows);
    const items = rows.map(({ signature_kid: kid, signed_by: by, signed_at: at, ...rest }) => ({
      ...rest, signature: signatureOf({ signature_kid: kid, signed_by: by, signed_at: at }, info),
    }));
    res.json({ items, languages: scripts.LANGUAGES, paramTypes: scripts.PARAM_TYPES, signatureMode: await signing.libraryMode(pool, customerId) });
  });

  app.get("/api/rmm/scripts/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    if (!id) return res.status(404).json({ error: "Skript nicht gefunden." });
    // Den Text sieht nur, wer Skripte ausführen oder bearbeiten darf.
    const mayRead = hasPermission(req, "rmm.script.run") || hasPermission(req, "rmm.scripts.edit");
    const s = await scriptWithVersions(id, mayRead, scopeOf(req));
    if (!s) return res.status(404).json({ error: "Skript nicht gefunden." });
    res.json({ ...s, bodyVisible: mayRead, languages: scripts.LANGUAGES, paramTypes: scripts.PARAM_TYPES });
  });

  app.post("/api/rmm/scripts", bigBody, async (req, res) => {
    if (!requirePermission(req, res, "rmm.scripts.edit")) return;
    const b = req.body || {};
    const name = String(b.name || "").trim().slice(0, 120);
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const v = scripts.validateVersionInput({ language: b.language, body: b.body, parameters: b.parameters, timeoutSeconds: b.timeoutSeconds });
    if (v.error) return res.status(400).json({ error: v.error });
    const customerId = intId(b.customerId);
    // Kundenkreis: fremder Kunde wie unbekannt; Skript für alle Kunden nur Unbeschränkte.
    if (!allows(scopeOf(req), customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    if (customerId) {
      const c = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
      if (!c.rowCount) return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    const gate = await publishRefusal(req, customerId);
    if (gate.error) return res.status(409).json({ error: gate.error });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const s = (await client.query(
        `INSERT INTO rmm_scripts (customer_id, name, description, language, category, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [customerId, name, String(b.description || "").slice(0, 2000), b.language, String(b.category || "").trim().slice(0, 60), currentUser(req)])).rows[0];
      const ver = (await client.query(
        `INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters, timeout_seconds, note, published_by)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7) RETURNING id, version, sha256`,
        [s.id, v.body, v.sha256, JSON.stringify(v.parameters), v.timeoutSeconds, String(b.note || "").slice(0, 500), currentUser(req)])).rows[0];
      await client.query("COMMIT");
      await logAudit(pool, {
        customerId: customerId || undefined, entityType: "rmm_scripts", entityName: name, action: "created",
        detail: `Version 1 (${v.sha256.slice(0, 12)}…), ${scripts.LANGUAGES[b.language]}`, actor: currentUser(req),
      });
      res.json({ id: s.id, version: ver, ...(await signingAfterPublish(req, s.id, ver.version, gate.mode)) });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });

  // Neue Version veröffentlichen. Die alten bleiben unverändert (Trigger in Migration 023) —
  // ein Lauf von gestern zeigt weiter auf genau den Text, der gestern lief.
  app.post("/api/rmm/scripts/:id/versions", bigBody, async (req, res) => {
    if (!requirePermission(req, res, "rmm.scripts.edit")) return;
    const id = intId(req.params.id);
    const s = id ? (await pool.query(`SELECT * FROM rmm_scripts WHERE id = $1 AND ${scopeOf(req).sqlOrGlobal("customer_id")}`, [id])).rows[0] : null;
    if (!s) return res.status(404).json({ error: "Skript nicht gefunden." });
    if (!s.customer_id && !unrestricted(scopeOf(req), "global-aendern")) return res.status(403).json({ error: "Ein Skript für alle Kunden ändert nur ein Konto ohne Kundenbeschränkung." });
    const b = req.body || {};
    const v = scripts.validateVersionInput({ language: s.language, body: b.body, parameters: b.parameters, timeoutSeconds: b.timeoutSeconds });
    if (v.error) return res.status(400).json({ error: v.error });
    const last = (await pool.query(`SELECT sha256, parameters, timeout_seconds FROM rmm_script_versions WHERE script_id = $1 ORDER BY version DESC LIMIT 1`, [id])).rows[0];
    if (last && last.sha256 === v.sha256 && JSON.stringify(last.parameters) === JSON.stringify(v.parameters) && last.timeout_seconds === v.timeoutSeconds) {
      return res.status(409).json({ error: "Nichts geändert — die neueste Version ist identisch." });
    }
    const gate = await publishRefusal(req, s.customer_id);
    if (gate.error) return res.status(409).json({ error: gate.error });
    // Die nächste Nummer unter einer Zeilensperre auf dem Skript vergeben: zwei gleichzeitige
    // Veröffentlichungen liefen sonst in die UNIQUE-Bedingung und einer bekäme einen 500 (Review,
    // Befund 11).
    const client = await pool.connect();
    let ver;
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM rmm_scripts WHERE id = $1 FOR UPDATE`, [id]);
      ver = (await client.query(
        `INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters, timeout_seconds, note, published_by)
         VALUES ($1, (SELECT COALESCE(max(version), 0) + 1 FROM rmm_script_versions WHERE script_id = $1), $2, $3, $4, $5, $6, $7)
         RETURNING id, version, sha256`,
        [id, v.body, v.sha256, JSON.stringify(v.parameters), v.timeoutSeconds, String(b.note || "").slice(0, 500), currentUser(req)])).rows[0];
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await logAudit(pool, {
      customerId: s.customer_id || undefined, entityType: "rmm_scripts", entityName: s.name, action: "version-published",
      detail: `Version ${ver.version} (${ver.sha256.slice(0, 12)}…)${b.note ? `: ${String(b.note).slice(0, 200)}` : ""}`, actor: currentUser(req),
    });
    res.json({ ...ver, ...(await signingAfterPublish(req, id, ver.version, gate.mode)) });
  });

  app.patch("/api/rmm/scripts/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.scripts.edit")) return;
    const id = intId(req.params.id);
    const b = req.body || {};
    const cur = id ? (await pool.query(`SELECT * FROM rmm_scripts WHERE id = $1 AND ${scopeOf(req).sqlOrGlobal("customer_id")}`, [id])).rows[0] : null;
    if (!cur) return res.status(404).json({ error: "Skript nicht gefunden." });
    if (!cur.customer_id && !unrestricted(scopeOf(req), "global-aendern")) return res.status(403).json({ error: "Ein Skript für alle Kunden ändert nur ein Konto ohne Kundenbeschränkung." });
    const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) : cur.name;
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const { rows } = await pool.query(
      `UPDATE rmm_scripts SET name = $2, description = $3, category = $4,
              archived_at = CASE WHEN $5::boolean IS NULL THEN archived_at WHEN $5 THEN COALESCE(archived_at, now()) ELSE NULL END
        WHERE id = $1 RETURNING *`,
      [id, name, b.description !== undefined ? String(b.description).slice(0, 2000) : cur.description,
       b.category !== undefined ? String(b.category).trim().slice(0, 60) : cur.category,
       typeof b.archived === "boolean" ? b.archived : null]);
    await logAudit(pool, {
      customerId: cur.customer_id || undefined, entityType: "rmm_scripts", entityName: name, action: "updated",
      detail: typeof b.archived === "boolean" ? (b.archived ? "archiviert" : "wiederhergestellt") : "Angaben geändert", actor: currentUser(req),
    });
    res.json(rows[0]);
  });

  // Ein Skript auf einem Gerät ausführen. Geheime Parameter gehen verschlüsselt in den Befehl,
  // nie in params oder das Audit.
  app.post("/api/agents/:id/scripts/run", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run")) return;
    const agentId = intId(req.params.id);
    const agent = agentId ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1 AND ${scopeOf(req).sql("customer_id")}`, [agentId])).rows[0] : null;
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const versionId = intId(req.body?.versionId);
    const v = versionId ? (await pool.query(
      `SELECT v.*, s.name, s.customer_id AS script_customer_id, s.archived_at FROM rmm_script_versions v
         JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1 AND ${scopeOf(req).sqlOrGlobal("s.customer_id")}`, [versionId])).rows[0] : null;
    if (!v) return res.status(404).json({ error: "Skriptversion nicht gefunden." });
    if (v.archived_at) return res.status(409).json({ error: "Das Skript ist archiviert." });
    // Ein kundeneigenes Skript läuft nur bei diesem Kunden.
    if (v.script_customer_id && v.script_customer_id !== agent.customer_id) {
      return res.status(403).json({ error: "Dieses Skript gehört zu einem anderen Kunden." });
    }
    const a = scripts.validateArgs(v.parameters || [], req.body?.args);
    if (a.error) return res.status(400).json({ error: a.error });
    // Agent 2.9: runAs "user" = in der Sitzung des angemeldeten Benutzers (command-queue.js prüft
    // Agent-Version und dass keine geheimen Parameter dabei sind). Fehlt es, läuft es wie immer als SYSTEM.
    const runAs = req.body?.runAs;
    if (runAs !== undefined && runAs !== "system" && runAs !== "user") return res.status(400).json({ error: "runAs muss system oder user sein." });
    const params = { versionId: v.id, sha256: v.sha256, ...(Object.keys(a.values).length ? { args: a.values } : {}), ...(runAs === "user" ? { runAs } : {}) };
    const out = await commandQueue.enqueue(pool, {
      agent, type: "RUN_SCRIPT", params, secrets: a.secrets, createdBy: currentUser(req),
      scriptVersionId: v.id, logAudit, source: commandSource(req),
      auditDetail: `RUN_SCRIPT „${v.name}" v${v.version}${Object.keys(a.values).length ? " " + JSON.stringify(a.values) : ""}`,
    });
    if (out.error) return res.status(409).json({ error: out.error });
    // Bedenkzeit (lib/rmm-hold.js): nicht warten, der Befehl geht frühestens nach Ablauf raus.
    if (out.held) {
      const { notice, ...held } = out;
      return res.status(202).json({ ...held, status: "held", done: false });
    }
    const wait = Math.min(30, Math.max(0, parseInt(req.body?.wait, 10) || 0));
    if (wait > 0) await commandBus.waitForCommand(out.id, wait * 1000);
    const c = (await pool.query(`SELECT id, type, status, exit_code, output, created_at, finished_at FROM rmm_commands WHERE id = $1`, [out.id])).rows[0];
    res.json({ ...c, done: ["success", "failed", "warning", "expired", "cancelled"].includes(c.status), ...(out.signatureNotice ? { signatureNotice: out.signatureNotice } : {}) });
  });

  // Letzte Skript- und Befehlsläufe eines Geräts, mit Ausgabe.
  app.get("/api/agents/:id/script-runs", async (req, res) => {
    const agentId = intId(req.params.id);
    if (!agentId) return res.status(404).json({ error: "Agent nicht gefunden." });
    const types = ["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD"].filter((t) =>
      hasPermission(req, t === "RUN_SCRIPT" ? "rmm.script.run" : t === "RUN_POWERSHELL" ? "rmm.terminal.powershell" : "rmm.terminal.cmd"));
    if (types.length === 0 && !requirePermission(req, res, "rmm.script.run")) return;
    const { rows } = await pool.query(
      `SELECT c.id, c.type, c.params, c.status, c.exit_code, c.output, c.created_by, c.created_at, c.finished_at, c.source,
              c.signature_required, c.signature_mode, c.signature_state, c.signature_kid, c.signed_by,
              s.name AS script_name, v.version AS script_version
         FROM rmm_commands c
         LEFT JOIN rmm_script_versions v ON v.id = c.script_version_id
         LEFT JOIN rmm_scripts s ON s.id = v.script_id
        WHERE c.agent_id = $1 AND c.type = ANY($2::text[])
        ORDER BY c.created_at DESC LIMIT 30`,
      [agentId, types]);
    // Signatur (Paket H2): signiert von/Schlüssel und das Ergebnis des Geräts als Wort (ab „warnen").
    await signing.decorate(pool, rows);
    res.json({ items: rows.map(({ signature_required: _r, signature_mode: _m, signature_state: _s, signature_kid: _k, signed_by: _b, ...r }) => r) });
  });
}

module.exports = { register };
