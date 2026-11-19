// BitLocker-Wiederherstellungsschlüssel und LAPS-Kennwörter ansehen (Masterplan Kap. 100; Agent 2.6).
//
// Liste ohne Geheimnis für alle mit rmm.view; das Geheimnis selbst nur mit doku.secrets (dasselbe
// Recht wie für Kennwörter in der Doku) — jeder Abruf mit Zeitpunkt und Person im Verlauf.
const { decryptField } = require("./crypto-fields");
const { secretAad } = require("./rmm/agent-extras");
const rateLimit = require("./rate-limit");
const { REVEAL_PER_MINUTE } = require("./secret-routes");

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  app.get("/api/agents/:id/secrets", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT id, kind, label, key_id, state, created_at, confirmed_at FROM rmm_device_secrets
        WHERE agent_id = $1 ORDER BY kind, state = 'current' DESC, created_at DESC`, [Number(req.params.id)]);
    res.json({ items: rows });
  });

  // Festplattenzustand und Hyper-V-VMs aus dem letzten Messwertpaket (Werkzeug "Hardware").
  app.get("/api/agents/:id/health", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const row = (await pool.query(
      `SELECT m.disk_health, m.vms, m.collected_at, a.agent_version FROM rmm_agents a
         LEFT JOIN LATERAL (SELECT disk_health, vms, collected_at FROM rmm_device_metrics
                             WHERE general_device_id = a.general_device_id ORDER BY collected_at DESC LIMIT 1) m ON true
        WHERE a.id = $1`, [Number(req.params.id)])).rows[0];
    if (!row) return res.status(404).json({ error: "Agent nicht gefunden." });
    res.json({ disks: row.disk_health, vms: row.vms, collectedAt: row.collected_at, agentVersion: row.agent_version });
  });

  // Derselbe Zähler wie der Passwort-Einzelabruf (secret-routes.js, Topf "secret-reveal") und
  // no-store für jede Antwort (Sicherheits-Review doku-passwort). Kunde im Papierkorb → 404 über
  // lib/trashed-customer-guard.js (LOOKUPS "device-secrets").
  const limiter = rateLimit.perUser(REVEAL_PER_MINUTE, "secret-reveal", currentUser);
  app.post("/api/device-secrets/:id/reveal", limiter, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!requirePermission(req, res, "doku.secrets")) return;
    const row = (await pool.query(
      `SELECT s.*, a.hostname, a.general_device_id FROM rmm_device_secrets s JOIN rmm_agents a ON a.id = s.agent_id WHERE s.id = $1`,
      [Number(req.params.id)])).rows[0];
    if (!row) return res.status(404).json({ error: "Nicht gefunden." });
    let secret;
    try {
      secret = decryptField(row.secret_enc, secretAad(row.customer_id));
    } catch {
      return res.status(500).json({ error: "Nicht entschlüsselbar — der hinterlegte Schlüssel passt nicht." });
    }
    await logAudit(pool, {
      customerId: row.customer_id, entityType: "rmm_device_secrets", entityName: row.hostname, action: "secret-revealed",
      agentId: row.agent_id, deviceId: row.general_device_id || undefined,
      detail: `${row.kind === "bitlocker" ? "BitLocker-Schlüssel" : "LAPS-Kennwort"} ${row.label}${row.key_id ? ` (${row.key_id})` : ""} angezeigt`,
      actor: currentUser(req),
      recordTable: "rmm_device_secrets", recordId: row.id,
    });
    res.json({ secret });
  });
}

module.exports = { register };
