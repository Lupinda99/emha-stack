// Bedenkzeit — Routen für Oberfläche und Schalter (Härtung Welle 3, lib/rmm-hold.js).
//
//   GET  /api/rmm/holds                     wartende (oder mit ?status=all die letzten) Anträge, rmm.view
//   POST /api/rmm/holds/:id/cancel          Abbrechen — mit dem Recht, das die Aktion selbst braucht
//   GET  /api/customers/:id/rmm-bedenkzeit  Schalter je Kunde, rmm.view
//   PUT  /api/customers/:id/rmm-bedenkzeit  {enabled} — an sofort, aus erst nach der Bedenkzeit (rmm.flags.edit)
"use strict";

const rmmHold = require("./lib/rmm-hold");
const { scopeOf, unrestricted } = require("./lib/rmm-scope");

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  app.get("/api/rmm/holds", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const items = await rmmHold.listHolds(pool, {
      customerId: intId(req.query.customerId), status: req.query.status === "all" ? "all" : "waiting",
      limit: req.query.status === "all" ? 50 : 100, scope: scopeOf(req),
    });
    // Kundenkreis: Anträge ohne Kunden (global) sehen Beschränkte, abbrechen nur Unbeschränkte.
    const all = unrestricted(scopeOf(req), "bedenkzeit-abbrechen");
    for (const h of items) h.can_cancel = h.status === "waiting" && (all || h.customer_id != null) && hasPermission(req, rmmHold.cancelPermission(h, h.command_type));
    res.json({ items, holdMinutes: rmmHold.holdMinutes() });
  });

  app.post("/api/rmm/holds/:id/cancel", async (req, res) => {
    const id = intId(req.params.id);
    const hold = id ? (await pool.query(
      `SELECT h.*, c.type AS command_type FROM rmm_holds h LEFT JOIN rmm_commands c ON c.id = h.command_id
        WHERE h.id = $1 AND ${scopeOf(req).sql("h.customer_id")}`, [id])).rows[0] : null;
    if (!hold) return res.status(404).json({ error: "Antrag nicht gefunden." });
    if (!requirePermission(req, res, rmmHold.cancelPermission(hold, hold.command_type))) return;
    const out = await rmmHold.cancelHold(pool, id, { user: currentUser(req), reason: req.body?.reason, logAudit });
    res.status(out.status).json(out.body);
  });

  async function settingState(customerId) {
    const row = (await pool.query(`SELECT enabled, updated_by, updated_at FROM rmm_hold_settings WHERE customer_id = $1`, [customerId])).rows[0];
    const off = (await pool.query(
      `SELECT id, hold_until, requested_by FROM rmm_holds WHERE customer_id = $1 AND kind = 'setting_off' AND status = 'waiting'
        ORDER BY id DESC LIMIT 1`, [customerId])).rows[0] || null;
    return {
      enabled: Boolean(row && row.enabled), updatedBy: row ? row.updated_by : "", updatedAt: row ? row.updated_at : null,
      holdMinutes: rmmHold.holdMinutes(), pendingOff: off,
    };
  }

  app.get("/api/customers/:id/rmm-bedenkzeit", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = intId(req.params.id);
    if (!id) return res.status(404).json({ error: "Kunde nicht gefunden." });
    res.json({ ...(await settingState(id)), canEdit: hasPermission(req, "rmm.flags.edit") });
  });

  app.put("/api/customers/:id/rmm-bedenkzeit", async (req, res) => {
    if (!requirePermission(req, res, "rmm.flags.edit")) return;
    const id = intId(req.params.id);
    const customer = id ? (await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0] : null;
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden." });
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled (true/false) fehlt." });
    const cur = await settingState(id);
    const actor = currentUser(req);
    if (req.body.enabled) {
      // Einschalten wirkt sofort — und erledigt ein angefordertes Ausschalten.
      await pool.query(
        `INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by, updated_at) VALUES ($1, true, $2, now())
         ON CONFLICT (customer_id) DO UPDATE SET enabled = true, updated_by = EXCLUDED.updated_by, updated_at = now()`, [id, actor]);
      if (cur.pendingOff) await rmmHold.cancelHold(pool, cur.pendingOff.id, { user: actor, reason: "Bedenkzeit wieder eingeschaltet", logAudit });
      if (!cur.enabled) {
        await logAudit(pool, { customerId: id, customerName: customer.name, entityType: "rmm_hold_settings", entityName: customer.name,
          action: "bedenkzeit-on", detail: `Bedenkzeit für riskante RMM-Aktionen eingeschaltet (${rmmHold.holdMinutes()} min)`, actor });
      }
      return res.json(await settingState(id));
    }
    if (!cur.enabled) return res.json(cur);
    if (cur.pendingOff) {
      return res.status(409).json({ error: `Ausschalten ist bereits angefordert (wirksam um ${rmmHold.berlinTime(cur.pendingOff.hold_until)} Uhr).` });
    }
    // Ausschalten ist selbst gehalten: sonst schaltete eine gestohlene Sitzung die Bedenkzeit ab und
    // handelte danach sofort.
    const { hold } = await rmmHold.createHold(pool, {
      kind: "setting_off", customerId: id, riskClass: "setting-off", requestedBy: actor,
      summary: `Bedenkzeit bei ${customer.name} ausschalten`,
    }, { logAudit });
    res.status(202).json({ ...(await settingState(id)), ...rmmHold.heldResponse(hold) });
  });
}

module.exports = { register };
