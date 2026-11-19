// canary-routes.js — Köderdateien lesen (Paket H4 „Grundschutz-2“, Agent 2.8). rmm.view wie die anderen
// Karten der Geräteseite. Die Einstellungen schreibt PUT /api/rmm/policies (policy-routes.js, Gruppe
// „Köderdateien“), die Meldungen kommen vom Agenten (agent-extras.js → lib/canary-store.js).
//
//   GET /api/rmm/customers/:id/canary?deviceId=<id>   Karte „Köderdateien“ eines Doku-Geräts
//   GET /api/rmm/customers/:id/canary?agentId=<id>    dasselbe für einen Agenten ohne Doku-Gerät
//
// Kundenbindung in SQL: Gerät bzw. Agent gehören zum Kunden der Adresse, sonst 404. Kennungen werden
// geprüft, bevor eine Abfrage läuft.
"use strict";

const canary = require("./canary");
const { compareVersions } = require("./rmm-overview-text");

const ID_RE = /^\d{1,9}$/;
const idOf = (raw) => (ID_RE.test(String(raw)) && Number(raw) >= 1 ? Number(raw) : null);
const AGENT_MIN_VERSION = "2.8.0";

function register(app, { pool, requirePermission, store = require("./canary-store"), policyStore = require("../rmm/policy-store") }) {
  app.get("/api/rmm/customers/:id/canary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = idOf(req.params.id);
    const byDevice = req.query.deviceId !== undefined;
    const objectId = idOf(byDevice ? req.query.deviceId : req.query.agentId);
    if (customerId === null || objectId === null) return res.status(400).json({ error: "Ungültige Kennung." });

    let agent = null;
    if (byDevice) {
      const device = (await pool.query(
        `SELECT gd.id FROM general_devices gd JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
          WHERE gd.id = $1 AND gd.customer_id = $2`, [objectId, customerId])).rows[0];
      if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
      agent = (await pool.query(
        `SELECT * FROM rmm_agents WHERE general_device_id = $1 AND customer_id = $2 AND status IN ('active', 'quarantined')
          ORDER BY (status = 'active') DESC, last_seen_at DESC NULLS LAST LIMIT 1`, [objectId, customerId])).rows[0] || null;
    } else {
      agent = (await pool.query(
        `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
          WHERE a.id = $1 AND a.customer_id = $2 AND a.general_device_id IS NULL`, [objectId, customerId])).rows[0] || null;
      if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    }

    const card = await store.deviceCard(pool, byDevice ? { deviceId: objectId } : { agentId: objectId });
    let policy = null;
    if (agent) {
      const eff = await policyStore.effectiveForAgent(pool, agent);
      const v = eff.values;
      const src = eff.sources.canaryEnabled;
      policy = {
        enabled: v.canaryEnabled === true,
        action: v.canaryAction === "isolate" ? "isolate" : "alert",
        count: v.canaryCount,
        paths: Array.isArray(v.canaryPaths) ? v.canaryPaths : [],
        text: canary.policyText(v),
        source: src && src.label ? src.label : "Werkseinstellung",
      };
    }
    res.set("Cache-Control", "no-store");
    res.json({
      policy,
      agent: agent ? {
        id: agent.id, version: agent.agent_version || "",
        supported: !!agent.agent_version && compareVersions(agent.agent_version, AGENT_MIN_VERSION) >= 0,
      } : null,
      ...card,
    });
  });
}

module.exports = { register, AGENT_MIN_VERSION };
