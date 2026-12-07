// Softwarekatalog und Softwareverteilung über WinGet (Masterplan Kap. 21, 95).
//
// Zwei Ebenen, wie beim Rest der Fernwartung (Kap. 109):
//   - Nutzerrecht: rmm.software.read (ansehen), rmm.software.install (verteilen),
//     rmm.software.catalog (Katalog pflegen)
//   - Geräterichtlinie: softwareEnabled muss für das Gerät an sein (command-queue prüft das, der
//     Agent ein zweites Mal)
// Installiert wird nur, was im Katalog steht — global oder für den Kunden des Geräts. Aktualisieren
// und Entfernen nehmen die Paket-ID, die WinGet auf dem Gerät selbst gemeldet hat.
const commandQueue = require("./command-queue");

const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$/;
const VERSION = /^(?:[A-Za-z0-9][A-Za-z0-9._+-]{0,59})?$/;

function cleanEntry(body) {
  const b = body || {};
  const name = String(b.name || "").trim().slice(0, 120);
  const wingetId = String(b.wingetId || "").trim();
  const version = String(b.version || "").trim();
  const description = String(b.description || "").trim().slice(0, 500);
  if (!name) return { error: "Name fehlt." };
  if (!WINGET_ID.test(wingetId)) return { error: "WinGet-ID ungültig (Form Herausgeber.Paket, z. B. Mozilla.Firefox)." };
  if (!VERSION.test(version)) return { error: "Version ungültig." };
  let customerId = null;
  if (b.customerId !== undefined && b.customerId !== null && b.customerId !== "") {
    customerId = Number(b.customerId);
    if (!Number.isInteger(customerId) || customerId < 1) return { error: "Kunde ungültig." };
  }
  return { name, wingetId, version, description, customerId };
}

const { scopeOf, allows } = require("../lib/rmm-scope");

// Kundenkreis: Katalogeintrag eines sichtbaren Kunden oder (nur Unbeschränkte) ein globaler Eintrag.
// Unbeschränkt ohne Abfrage; im Probebetrieb läuft die Prüfung mit und meldet über allows().
async function catalogEntryAllowed(pool, sc, id) {
  if (sc.all && sc.strict === sc) return true;
  const row = (await pool.query(`SELECT customer_id FROM rmm_software_catalog WHERE id = $1`, [id])).rows[0];
  return !row || allows(sc, row.customer_id);
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  app.get("/api/rmm/software-catalog", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.read")) return;
    const customerId = Number(req.query.customer);
    const params = [];
    // Kundenkreis: globale Einträge und Einträge sichtbarer Kunden (lesen).
    let where = `k.archived_at IS NULL AND ${scopeOf(req).sqlOrGlobal("k.customer_id")}`;
    if (Number.isInteger(customerId) && customerId > 0) {
      params.push(customerId);
      where += ` AND (k.customer_id IS NULL OR k.customer_id = $1)`;
    }
    const { rows } = await pool.query(
      `SELECT k.id, k.customer_id, c.name AS customer_name, k.name, k.winget_id, k.version, k.description, k.created_by, k.created_at
         FROM rmm_software_catalog k LEFT JOIN customers c ON c.id = k.customer_id
        WHERE ${where} ORDER BY lower(k.name)`, params);
    res.json({ items: rows });
  });

  app.post("/api/rmm/software-catalog", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.catalog")) return;
    const e = cleanEntry(req.body);
    if (e.error) return res.status(400).json({ error: e.error });
    // Fremder Kunde wie ein unbekannter (23503-Antwort unten); globaler Eintrag nur Unbeschränkte.
    if (!allows(scopeOf(req), e.customerId)) return res.status(400).json({ error: "Kunde nicht gefunden." });
    try {
      const { rows } = await pool.query(
        `INSERT INTO rmm_software_catalog (customer_id, name, winget_id, version, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [e.customerId, e.name, e.wingetId, e.version, e.description, currentUser(req)]);
      await logAudit(pool, {
        customerId: e.customerId || undefined, entityType: "rmm_software_catalog", entityName: e.name, action: "create",
        detail: `${e.wingetId}${e.version ? " " + e.version : ""}`, actor: currentUser(req),
      });
      res.status(201).json({ id: rows[0].id });
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: "Dieses Paket steht schon im Katalog." });
      if (err.code === "23503") return res.status(400).json({ error: "Kunde nicht gefunden." });
      throw err;
    }
  });

  app.put("/api/rmm/software-catalog/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.catalog")) return;
    const e = cleanEntry(req.body);
    if (e.error) return res.status(400).json({ error: e.error });
    const sc = scopeOf(req);
    if (!(await catalogEntryAllowed(pool, sc, Number(req.params.id)))) return res.status(404).json({ error: "Eintrag nicht gefunden." });
    if (!allows(sc, e.customerId)) return res.status(400).json({ error: "Kunde nicht gefunden." });
    // Wird der Eintrag einem Kunden zugeordnet (oder einem anderen), dürfen gespeicherte Jobs und
    // Check-Behebungen anderer Kunden bzw. für alle Kunden ihn nicht weiter nutzen (Review
    // 2026-09-26). Ablehnen statt still ändern — die Verwendungen muss jemand bewusst anpassen.
    if (e.customerId) {
      const id = String(Number(req.params.id));
      const used = (await pool.query(
        `SELECT (SELECT count(*)::int FROM rmm_jobs j
                  WHERE (j.customer_id IS NULL OR j.customer_id <> $2)
                    AND EXISTS (SELECT 1 FROM jsonb_array_elements(j.steps) s WHERE s->>'catalogId' = $1)) AS jobs,
                (SELECT count(*)::int FROM rmm_checks ck
                  WHERE (ck.customer_id IS NULL OR ck.customer_id <> $2) AND ck.remediation->>'catalogId' = $1) AS checks`,
        [id, e.customerId])).rows[0];
      if (used.jobs || used.checks) {
        return res.status(409).json({ error: `Das Paket wird noch von ${used.jobs} Job(s) und ${used.checks} Check-Behebung(en) anderer Kunden oder für alle Kunden genutzt. Passe diese zuerst an.` });
      }
    }
    try {
      const r = await pool.query(
        `UPDATE rmm_software_catalog SET customer_id = $2, name = $3, winget_id = $4, version = $5, description = $6
          WHERE id = $1 AND archived_at IS NULL`,
        [Number(req.params.id), e.customerId, e.name, e.wingetId, e.version, e.description]);
      if (!r.rowCount) return res.status(404).json({ error: "Eintrag nicht gefunden." });
      await logAudit(pool, {
        customerId: e.customerId || undefined, entityType: "rmm_software_catalog", entityName: e.name, action: "update",
        detail: `${e.wingetId}${e.version ? " " + e.version : ""}`, actor: currentUser(req),
      });
      res.json({ ok: true });
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: "Dieses Paket steht schon im Katalog." });
      if (err.code === "23503") return res.status(400).json({ error: "Kunde nicht gefunden." });
      throw err;
    }
  });

  // Entfernen = archivieren: installierte Pakete und das Audit verweisen weiter auf den Eintrag.
  app.delete("/api/rmm/software-catalog/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.catalog")) return;
    if (!(await catalogEntryAllowed(pool, scopeOf(req), Number(req.params.id)))) return res.status(404).json({ error: "Eintrag nicht gefunden." });
    const { rows } = await pool.query(
      `UPDATE rmm_software_catalog SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING name, customer_id`,
      [Number(req.params.id)]);
    if (!rows[0]) return res.status(404).json({ error: "Eintrag nicht gefunden." });
    await logAudit(pool, {
      customerId: rows[0].customer_id || undefined, entityType: "rmm_software_catalog", entityName: rows[0].name,
      action: "archive", actor: currentUser(req),
    });
    res.json({ ok: true });
  });

  // Aus dem Katalog auf ein Gerät installieren.
  app.post("/api/agents/:id/software/install", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.install")) return;
    const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [Number(req.params.id)])).rows[0];
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const entry = (await pool.query(
      `SELECT * FROM rmm_software_catalog WHERE id = $1 AND archived_at IS NULL AND (customer_id IS NULL OR customer_id = $2)`,
      [Number(req.body?.catalogId), agent.customer_id])).rows[0];
    if (!entry) return res.status(404).json({ error: "Dieses Paket steht für diesen Kunden nicht im Softwarekatalog." });
    const params = { packageId: entry.winget_id };
    if (entry.version) params.version = entry.version;
    const out = await commandQueue.enqueue(pool, {
      agent, type: "WINGET_INSTALL", params, createdBy: currentUser(req), logAudit,
      auditDetail: `Software installieren: ${entry.name} (${entry.winget_id}${entry.version ? " " + entry.version : ""})`,
    });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json(out);
  });
}

module.exports = { register, cleanEntry };
