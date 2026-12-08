// SNMP-Überwachung dokumentierter Geräte (Masterplan Kap. 106–108; Agent 2.6) und eigene OID-Profile
// (Agent 2.9, Abgleich Nr. 16; rmm/snmp-oids.js).
//
// Ein SNMP-Ziel hängt an genau einem Gerät der Doku (Drucker, USV, Switch …) und wird von einem
// Agenten am Standort abgefragt (Poller). Die Community ist ein Geheimnis: verschlüsselt, AAD an
// den Kunden gebunden, geht nur im Heartbeat an genau diesen Poller und nie zurück an die Oberfläche.
// OID-Profile sind global (Kundenkreis: lesen alle mit rmm.view, ändern nur Unbeschränkte, lib/scope-map.js);
// die Zuordnung Profil → Ziel und die Messwerte gehören zum Kunden des Geräts.
const { encryptField, decryptField } = require("../crypto-fields");
const { snmpAad } = require("./agent-extras");
const snmpOids = require("./snmp-oids");

const PROFILES = ["generic", "printer", "ups", "switch"];
const intId = (v) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  // --- OID-Profile (global) -----------------------------------------------------------------------
  app.get("/api/rmm/snmp-profiles", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT id, name, kind, description, builtin_key, oids, updated_by, updated_at FROM rmm_snmp_profiles
        ORDER BY builtin_key IS NULL, lower(name)`);
    res.json({ items: rows.map((r) => ({ ...r, builtin: !!r.builtin_key })), kinds: snmpOids.PROFILE_KINDS, valueKinds: snmpOids.KINDS, aggs: snmpOids.AGGS, limits: snmpOids.LIMITS });
  });

  const conflict = (res, err) => {
    if (err && err.code === "23505") { res.status(409).json({ error: "Ein Profil mit diesem Namen gibt es schon." }); return true; }
    return false;
  };

  app.post("/api/rmm/snmp-profiles", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const v = snmpOids.validateProfile(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    let id;
    try {
      id = (await pool.query(
        `INSERT INTO rmm_snmp_profiles (name, kind, description, oids, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
        [p.name, p.kind, p.description, JSON.stringify(p.oids), currentUser(req)])).rows[0].id;
    } catch (err) {
      if (conflict(res, err)) return;
      throw err;
    }
    await logAudit(pool, { customerId: null, entityType: "rmm_snmp_profiles", entityName: p.name, action: "create", detail: `${p.oids.length} OIDs`, actor: currentUser(req) });
    res.json({ ok: true, id });
  });

  // Vorhandenes, eigenes (nicht mitgeliefertes) Profil oder Antwort 404/400.
  async function ownProfile(req, res) {
    const id = intId(req.params.id);
    const row = id ? (await pool.query(`SELECT id, builtin_key FROM rmm_snmp_profiles WHERE id = $1`, [id])).rows[0] : null;
    if (!row) { res.status(404).json({ error: "Profil nicht gefunden." }); return null; }
    if (row.builtin_key) { res.status(400).json({ error: "Mitgelieferte Profile lassen sich nicht ändern – lege eine Kopie an." }); return null; }
    return row;
  }

  app.put("/api/rmm/snmp-profiles/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const v = snmpOids.validateProfile(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const row = await ownProfile(req, res);
    if (!row) return;
    const p = v.value;
    try {
      await pool.query(
        `UPDATE rmm_snmp_profiles SET name = $2, kind = $3, description = $4, oids = $5, updated_by = $6, updated_at = now() WHERE id = $1`,
        [row.id, p.name, p.kind, p.description, JSON.stringify(p.oids), currentUser(req)]);
    } catch (err) {
      if (conflict(res, err)) return;
      throw err;
    }
    await logAudit(pool, { customerId: null, entityType: "rmm_snmp_profiles", entityName: p.name, action: "update", detail: `${p.oids.length} OIDs`, actor: currentUser(req) });
    res.json({ ok: true });
  });

  app.delete("/api/rmm/snmp-profiles/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.checks.edit")) return;
    const row = await ownProfile(req, res);
    if (!row) return;
    const n = (await pool.query(`SELECT count(*)::int AS n FROM rmm_snmp_targets WHERE oid_profile_id = $1`, [row.id])).rows[0].n;
    if (n > 0) return res.status(409).json({ error: `Profil wird von ${n} SNMP-Zielen benutzt – dort erst ein anderes wählen.` });
    const r = (await pool.query(`DELETE FROM rmm_snmp_profiles WHERE id = $1 AND builtin_key IS NULL RETURNING name`, [row.id])).rows[0];
    if (!r) return res.status(404).json({ error: "Profil nicht gefunden." });
    await logAudit(pool, { customerId: null, entityType: "rmm_snmp_profiles", entityName: r.name, action: "delete", actor: currentUser(req) });
    res.json({ ok: true });
  });

  // --- Ziel eines Geräts ----------------------------------------------------------------------------
  // Ziel und letzter Stand eines Geräts.
  app.get("/api/devices/:id/snmp", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const deviceId = Number(req.params.id);
    const device = (await pool.query(`SELECT id, customer_id, location_id, ip_adresse FROM general_devices WHERE id = $1`, [deviceId])).rows[0];
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const target = (await pool.query(
      `SELECT t.id, t.host, t.profile, t.enabled, t.poller_agent_id, a.hostname AS poller_hostname, a.agent_version AS poller_version,
              t.oid_profile_id, p.name AS oid_profile_name, s.ok, s.error, s.collected_at, s.data
         FROM rmm_snmp_targets t LEFT JOIN rmm_agents a ON a.id = t.poller_agent_id LEFT JOIN rmm_snmp_status s ON s.target_id = t.id
         LEFT JOIN rmm_snmp_profiles p ON p.id = t.oid_profile_id
        WHERE t.general_device_id = $1`, [deviceId])).rows[0] || null;
    // Zählerstände sind interne Rechengrundlage, keine Anzeige.
    if (target && target.data && typeof target.data === "object") delete target.data.counters;
    // Mögliche Poller: aktive Agenten ab 2.6 beim selben Kunden, die vom selben Standort zuerst.
    const pollers = (await pool.query(
      `SELECT id, hostname, location_id, agent_version FROM rmm_agents WHERE customer_id = $1 AND status = 'active' AND service_mode
        ORDER BY (location_id IS NOT DISTINCT FROM $2) DESC, lower(hostname)`, [device.customer_id, device.location_id])).rows;
    const oidProfiles = (await pool.query(`SELECT id, name, kind FROM rmm_snmp_profiles ORDER BY builtin_key IS NULL, lower(name)`)).rows;
    res.json({ target, pollers, oidProfiles, oidMinAgent: snmpOids.MIN_AGENT, defaultHost: String(device.ip_adresse || "").split(/[\s,;]+/)[0] || "" });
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
    // Prüfen, bevor irgendetwas gespeichert wird (ablehnender Schritt).
    const hostError = snmpOids.hostProblem(host);
    if (hostError) return res.status(400).json({ error: hostError });
    if (!PROFILES.includes(profile)) return res.status(400).json({ error: "Unbekanntes Profil." });
    if (community && !/^[\x21-\x7e]{1,64}$/.test(community)) return res.status(400).json({ error: "Community: 1 bis 64 druckbare Zeichen." });
    const noOidProfile = b.oidProfileId === undefined || b.oidProfileId === null || b.oidProfileId === "";
    const oidProfileId = noOidProfile ? null : intId(b.oidProfileId);
    if (!noOidProfile && !oidProfileId) return res.status(400).json({ error: "OID-Profil ungültig." });
    const poller = (await pool.query(`SELECT id, agent_version FROM rmm_agents WHERE id = $1 AND customer_id = $2`, [pollerId, device.customer_id])).rows[0];
    if (!poller) return res.status(400).json({ error: "Abfragender Agent muss zum selben Kunden gehören." });
    let oidProfile = null;
    if (oidProfileId) {
      if (!snmpOids.agentSupportsOids(poller.agent_version)) return res.status(400).json({ error: `Eigene OIDs fragt erst ein Agent ab Version ${snmpOids.MIN_AGENT.replace(/\.0$/, "")} ab – anderen Agenten wählen oder ohne OID-Profil speichern.` });
      oidProfile = (await pool.query(`SELECT id, name FROM rmm_snmp_profiles WHERE id = $1`, [oidProfileId])).rows[0];
      if (!oidProfile) return res.status(400).json({ error: "OID-Profil gibt es nicht." });
      const busy = ((await pool.query(`SELECT count(*)::int AS n FROM rmm_snmp_targets WHERE poller_agent_id = $1 AND oid_profile_id IS NOT NULL AND general_device_id <> $2`,
        [poller.id, deviceId])).rows[0] || {}).n || 0;
      if (busy >= snmpOids.LIMITS.maxOidTargets) return res.status(400).json({ error: `Dieser Agent fragt schon ${busy} Geräte mit OID-Profil ab (höchstens ${snmpOids.LIMITS.maxOidTargets}) – anderen Agenten wählen.` });
    }
    const existing = (await pool.query(`SELECT id, host, poller_agent_id, oid_profile_id FROM rmm_snmp_targets WHERE general_device_id = $1`, [deviceId])).rows[0];
    if (!existing && !community) return res.status(400).json({ error: "Community fehlt (bei Druckern und Switches oft „public“)." });
    // Review 12-08 Nr. 2: die gespeicherte Community geht nur an das bisherige Ziel über den bisherigen Agenten. Wer die
    // Adresse oder den abfragenden Agenten ändert, gibt sie neu ein — sonst ließe sie sich an eine eigene Maschine im
    // Kundennetz umleiten und dort mitschneiden. Port und SNMP-Version sind fest (161, v2c), es gibt keine weiteren Felder.
    if (existing && !community
      && (String(existing.host).toLowerCase() !== host.toLowerCase() || Number(existing.poller_agent_id) !== poller.id)) {
      return res.status(400).json({ error: "Neue Adresse oder anderer abfragender Agent: bitte die Community neu eingeben." });
    }
    if (existing) {
      // Ohne Feld oidProfileId (ältere Aufrufer) bleibt die Zuordnung, wie sie ist; mit null/"" wird sie entfernt.
      // Bleibt sie, muss der Poller sie trotzdem können (sonst ließe sich ein Profil auf einen alten Agenten umhängen).
      if (b.oidProfileId === undefined && !snmpOids.agentSupportsOids(poller.agent_version) && existing.oid_profile_id) {
        return res.status(400).json({ error: `Dieses Ziel hat ein OID-Profil – das fragt erst ein Agent ab Version ${snmpOids.MIN_AGENT.replace(/\.0$/, "")} ab.` });
      }
      const sets = ["host = $2", "profile = $3", "poller_agent_id = $4", "enabled = $5"];
      const params = [existing.id, host, profile, poller.id, b.enabled !== false];
      if (b.oidProfileId !== undefined) { params.push(oidProfileId); sets.push(`oid_profile_id = $${params.length}`); }
      if (community) { params.push(encryptField(community, snmpAad(device.customer_id))); sets.push(`community_enc = $${params.length}`); }
      await pool.query(`UPDATE rmm_snmp_targets SET ${sets.join(", ")} WHERE id = $1`, params);
    } else {
      await pool.query(
        `INSERT INTO rmm_snmp_targets (customer_id, general_device_id, poller_agent_id, host, community_enc, profile, enabled, created_by, oid_profile_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [device.customer_id, deviceId, poller.id, host, encryptField(community, snmpAad(device.customer_id)), profile, b.enabled !== false, currentUser(req), oidProfileId]);
    }
    await logAudit(pool, { customerId: device.customer_id, entityType: "rmm_snmp_targets", entityName: device.name, action: existing ? "update" : "create",
      deviceId, detail: `${host}, ${profile}${oidProfile ? `, OID-Profil ${oidProfile.name}` : ""}${community ? ", Community gesetzt" : ""}`, actor: currentUser(req) });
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
