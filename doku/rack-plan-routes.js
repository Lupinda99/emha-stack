// Kabelnummern und Planung im Schrank (2026-12-25). Registriert von rack-routes.js; Regeln in lib/cable-numbers.js und lib/rack-plan.js,
// Rechnen und Texte in public/racks-patch.js und public/racks-plan.js.
//
//   PUT    /api/customers/:id/cable-numbers   { start, fill, auto }  fill: alle Kabel ohne Nummer nummerieren, auto: neue Kabel bekommen
//                                             die nächste von selbst (false = aufhören, vergebene bleiben)
//   POST   /api/customers/:id/plan/done       { devices: [id], cables: [id], done }  abhaken bzw. Haken zurücknehmen. Antwort: alles, was
//                                             sich dadurch geändert hat – mit einem Kabel auch die Geräte an seinen Enden – und unter `now`
//                                             der jetzige Stand des Genannten (hat es gerade schon jemand anders abgehakt, steht es nur dort)
//
// Beide unter /api/customers/:id/…: Kundenkreis und Papierkorb-Riegel lösen den Kunden aus dem Pfad; Schreiben braucht doku.write.
"use strict";

const cableNumbers = require("./lib/cable-numbers");
const rackPlan = require("./lib/rack-plan");
const P = require("./public/racks-patch");
const { isDeadlock, DEADLOCK_TEXT } = require("./lib/deadlock");
const { MAX_PG_INTEGER } = require("./id-param");

const intOf = (v) => {
  const n = typeof v === "number" ? v : /^\d{1,10}$/.test(String(v ?? "").trim()) ? Number(String(v).trim()) : NaN;
  return Number.isInteger(n) && n > 0 && n <= MAX_PG_INTEGER ? n : null;
};
const idList = (raw) => [...new Set((Array.isArray(raw) ? raw : []).map(intOf))];

class PlanError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = function registerRackPlanRoutes(app, { pool, logAudit, currentUser, patchData }) {
  const inTx = async (res, work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await work(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (isDeadlock(err)) res.status(409).json({ error: DEADLOCK_TEXT });
      else if (err instanceof PlanError) res.status(err.status).json({ error: err.message });
      else throw err;
      return null;
    } finally {
      client.release();
    }
  };
  const customerOf = async (raw) => {
    const id = intOf(raw);
    const { rows } = id ? await pool.query(`SELECT id, name FROM customers WHERE id = $1`, [id]) : { rows: [] };
    return rows[0] || null;
  };

  app.put("/api/customers/:id/cable-numbers", async (req, res) => {
    const customer = await customerOf(req.params.id);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const b = req.body || {};
    const [fill, auto] = [b.fill === true, b.auto === true];
    const start = P.cableNoFrom(b.start);
    if (start.error) return res.status(400).json({ error: start.error });
    if ((fill || auto) && !P.nextCableNo(start.value)) return res.status(400).json({ error: "Bitte eine Nummer angeben, die sich hochzählen lässt, z. B. 101 oder K-001." });
    const out = await inTx(res, async (client) => {
      // Alle Anschlüsse mit Kabel sperren wie beim Stecken: währenddessen kommt keins dazu und keins weg.
      if (fill) {
        await client.query(
          `SELECT p.id FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
            WHERE r.customer_id = $1 AND EXISTS (SELECT 1 FROM connections c WHERE p.id IN (c.port_a_id, c.port_b_id)) ORDER BY p.id FOR UPDATE OF p`, [customer.id]
        );
      }
      const order = fill ? P.numberingOrder(P.buildGraph(await patchData(client, customer.id))) : [];
      return cableNumbers.numberAll(client, customer.id, { start: start.value, order, auto });
    });
    if (!out) return;
    const n = out.numbered.length;
    const facts = [
      n ? `${n} Kabel nummeriert (${n === 1 ? out.numbered[0].no : `${out.numbered[0].no} bis ${out.numbered[n - 1].no}`})` : "",
      out.next ? `neue Kabel ab ${out.next}` : "neue Kabel ohne Nummer",
    ].filter(Boolean).join(" · ");
    await logAudit(pool, { customerId: customer.id, customerName: customer.name, entityType: "customer", entityName: customer.name, action: "updated", detail: `Kabelnummern: ${facts}`, actor: currentUser(req) });
    res.json({ numbered: n, first: n ? out.numbered[0].no : null, last: n ? out.numbered[n - 1].no : null, next: out.next });
  });

  app.post("/api/customers/:id/plan/done", async (req, res) => {
    const customer = await customerOf(req.params.id);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const b = req.body || {};
    const [deviceIds, cableIds] = [idList(b.devices), idList(b.cables)];
    if (typeof b.done !== "boolean" || !(deviceIds.length + cableIds.length) || deviceIds.includes(null) || cableIds.includes(null)) return res.status(400).json({ error: "Nichts zum Abhaken angegeben." });
    if (deviceIds.length + cableIds.length > 5000) return res.status(400).json({ error: "Zu viele auf einmal." });
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      // Unbekannt und fremd gleich: nicht gefunden.
      const devices = await client.query(`SELECT d.id FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = ANY($1::int[]) AND r.customer_id = $2`, [deviceIds, customer.id]);
      const cables = await client.query(
        `SELECT c.id FROM connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE c.id = ANY($1::int[]) AND r.customer_id = $2`,
        [cableIds, customer.id]
      );
      if (devices.rows.length !== deviceIds.length || cables.rows.length !== cableIds.length) throw new PlanError(404, "Das Gerät oder Kabel gibt es nicht mehr. Bitte neu laden.");
      const changed = b.done ? await rackPlan.markDone(client, { deviceIds, cableIds, actor }) : await rackPlan.markPlanned(client, { deviceIds, cableIds, ticked: true });
      const nowOf = async (table, ids) => (await client.query(`SELECT * FROM ${table} WHERE id = ANY($1::int[]) ORDER BY id`, [ids])).rows;
      return { ...changed, now: { devices: await nowOf("devices", deviceIds), cables: await nowOf("connections", cableIds) }, log: await rackPlan.logEntries(client, changed, b.done) };
    });
    if (!out) return;
    for (const entry of out.log) await logAudit(pool, { customerId: customer.id, customerName: customer.name, actor, ...entry });
    const facts = (x) => ({ id: x.id, planned: x.planned, plan_done_at: x.plan_done_at, plan_done_by: x.plan_done_by });
    const list = (x) => ({ devices: x.devices.map(facts), cables: x.cables.map(facts) });
    res.json({ ...list(out), now: list(out.now) });
  });
};
