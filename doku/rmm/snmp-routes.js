// SNMP-Überwachung dokumentierter Geräte (Masterplan Kap. 106–108; Agent 2.6).
//
// Ein SNMP-Ziel hängt an genau einem Gerät der Doku (Drucker, USV, Switch …) und wird von einem
// Agenten am Standort abgefragt (Poller). Die Community ist ein Geheimnis: verschlüsselt, AAD an
// den Kunden gebunden, geht nur im Heartbeat an genau diesen Poller und nie zurück an die Oberfläche.
const { encryptField, decryptField } = require("../crypto-fields");
const { snmpAad } = require("./agent-extras");

const PROFILES = ["generic", "printer", "ups", "switch"];
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  // Ziel und letzter Stand eines Geräts.
  app.get("/api/devices/:id/snmp", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const deviceId = Number(req.params.id);
    const device = (await pool.query(`SELECT id, customer_id, location_id, ip_adresse FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const target = (await pool.query(
      `SELECT t.id, t.host, t.profile, t.enabled, t.poller_agent_id, a.hostname AS poller_hostname, s.ok, s.error, s.collected_at, s.data
         FROM rmm_snmp_targets t LEFT JOIN rmm_agents a ON a.id = t.poller_agent_id LEFT JOIN rmm_snmp_status s ON s.target_id = t.id
        WHERE t.general_device_id = $1`, [deviceId])).rows[0] || null;
    // Mögliche Poller: aktive Agenten ab 2.6 beim selben Kunden, die vom selben Standort zuerst.
    const pollers = (await pool.query(
      `SELECT id, hostname, location_id FROM rmm_agents WHERE customer_id = $1 AND status = 'active' AND service_mode
        ORDER BY (location_id IS NOT DISTINCT FROM $2) DESC, lower(hostname)`, [device.customer_id, device.location_id])).rows;
    res.json({ target, pollers, defaultHost: String(device.ip_adresse || "").split(/[\s,;]+/)[0] || "" });
  });

  app.put("/api/devices/:id/snmp", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const deviceId = Number(req.params.id);
    const device = (await pool.query(`SELECT id, customer_id, name FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const b = req.body || {};
    const host = String(b.host || "").trim();
    const profile = String(b.profile || "generic");
    const pollerId = Number(b.pollerAgentId);
    const community = String(b.community || "");
    if (!HOST.test(host)) return res.status(400).json({ error: "Adresse ungültig." });
    if (!PROFILES.includes(profile)) return res.status(400).json({ error: "Unbekanntes Profil." });
    if (community && !/^[\x21-\x7e]{1,64}$/.test(community)) return res.status(400).json({ error: "Community: 1 bis 64 druckbare Zeichen." });
    const poller = (await pool.query(`SELECT id FROM rmm_agents WHERE id = $1 AND customer_id = $2`, [pollerId, device.customer_id])).rows[0];
    if (!poller) return res.status(400).json({ error: "Abfragender Agent muss zum selben Kunden gehören." });
    const existing = (await pool.query(`SELECT id FROM rmm_snmp_targets WHERE general_device_id = $1`, [deviceId])).rows[0];
    if (!existing && !community) return res.status(400).json({ error: "Community fehlt (bei Druckern und Switches oft „public“)." });
    if (existing) {
      await pool.query(
        `UPDATE rmm_snmp_targets SET host = $2, profile = $3, poller_agent_id = $4, enabled = $5${community ? ", community_enc = $6" : ""} WHERE id = $1`,
        [existing.id, host, profile, poller.id, b.enabled !== false, ...(community ? [encryptField(community, snmpAad(device.customer_id))] : [])]);
    } else {
      await pool.query(
        `INSERT INTO rmm_snmp_targets (customer_id, general_device_id, poller_agent_id, host, community_enc, profile, enabled, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [device.customer_id, deviceId, poller.id, host, encryptField(community, snmpAad(device.customer_id)), profile, b.enabled !== false, currentUser(req)]);
    }
    await logAudit(pool, { customerId: device.customer_id, entityType: "rmm_snmp_targets", entityName: device.name, action: existing ? "update" : "create",
      deviceId, detail: `${host}, ${profile}${community ? ", Community gesetzt" : ""}`, actor: currentUser(req) });
    res.json({ ok: true });
  });

  app.delete("/api/devices/:id/snmp", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const r = (await pool.query(`DELETE FROM rmm_snmp_targets WHERE general_device_id = $1 RETURNING customer_id, host`, [Number(req.params.id)])).rows[0];
    if (!r) return res.status(404).json({ error: "Keine SNMP-Überwachung eingerichtet." });
    await logAudit(pool, { customerId: r.customer_id, entityType: "rmm_snmp_targets", entityName: r.host, action: "delete", deviceId: Number(req.params.id), actor: currentUser(req) });
    res.json({ ok: true });
  });
}

// Für Tests/Selbsttest: Community eines Ziels lesen (nie über eine Route).
function openCommunity(row) {
  return decryptField(row.community_enc, snmpAad(row.customer_id));
}

module.exports = { register, openCommunity, PROFILES };
