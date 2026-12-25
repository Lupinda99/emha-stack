"use strict";
// Schrank-Routen gegen eine Wegwerf-Datenbank (nur mit TEST_DB=1, sonst siehe test-db.js): Express-App mit rack-routes.js und den
// Papierkorb-Routen, ein Kunde mit zwei Schränken, ein fremder Kunde. Kopfzeilen: x-user = Benutzer, x-no-delete = ohne doku.delete.
//   const kit = await rackDb(); await kit.json("POST", "/api/…", body); kit.audits; await kit.close();
//   kit.site(name) = eigener Schrank mit Patchfeld, altem Switch und Core-Switch für die Tausch-Tests; kit.restore(tabelle, id) holt
//   den jüngsten Papierkorb-Eintrag eines Datensatzes zurück.
const assert = require("node:assert/strict");
const { freshDb } = require("../test-db");

async function rackDb() {
  const express = require("express");
  const registerRackRoutes = require("../rack-routes");
  const trash = require("../trash");
  const db = await freshDb();
  const audits = [];
  const app = express();
  // Fehler aus async-Routen an Express geben (wie server.js).
  ["get", "post", "put", "patch", "delete"].forEach((method) => {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) =>
      original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
  });
  app.use(express.json({ limit: "1mb" }));
  const mayDelete = (req) => !req.headers["x-no-delete"];
  const mayRmm = (req) => !req.headers["x-no-rmm"];
  const allowed = (req, perm) => (perm === "doku.delete" ? mayDelete(req) : perm === "rmm.view" ? mayRmm(req) : true);
  registerRackRoutes(app, {
    pool: db.pool,
    logAudit: async (_db, entry) => { audits.push(entry); },
    currentUser: (req) => req.headers["x-user"] || "tester",
    hasPermission: allowed,
    requirePermission: (req, res, perm) => {
      if (allowed(req, perm)) return true;
      res.status(403).json({ error: "Dafür fehlt das Recht.", permission: perm });
      return false;
    },
    isAdminReq: () => true,
    viaAssistant: (_req, detail) => detail,
    safeUrl: (v) => String(v || ""),
    parseVlanList: (v) => String(v || ""),
    publicBaseUrl: () => "https://doku.test",
    deleteAttachmentsFor: async () => {},
    DEVICE_TYPES: ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"],
    resolveLocationId: async (customerId) => {
      const { rows } = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id LIMIT 1`, [customerId]);
      return rows[0] ? rows[0].id : null;
    },
  });
  app.use(require("../lib/deadlock").onDeadlock);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const json = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const one = async (sql, params) => (await db.pool.query(sql, params)).rows[0];
  const all = async (sql, params) => (await db.pool.query(sql, params)).rows;
  const addRack = async (customerId, name, more = {}) => {
    const r = await json("POST", `/api/customers/${customerId}/racks`, { name, height_u: 12, ...more });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.rack.id;
  };
  const addDevice = async (rackId, body) => {
    const r = await json("POST", `/api/racks/${rackId}/devices`, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.device.id;
  };
  // Kennung eines Anschlusses über seine Nummer am Gerät.
  const port = async (deviceId, nr) => (await one(`SELECT id FROM ports WHERE device_id = $1 AND port_number = $2`, [deviceId, nr])).id;

  const kunde = (await one(`INSERT INTO customers (name) VALUES ('Schrank-Kunde') RETURNING id`)).id;
  const fremd = (await one(`INSERT INTO customers (name) VALUES ('Fremd-Kunde') RETURNING id`)).id;
  await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale'), ($2, 'Fremd-Standort')`, [kunde, fremd]);
  const connect = async (a, b, more = {}) => {
    const r = await json("POST", `/api/customers/${kunde}/patch`, { ops: [{ op: "connect", port_a_id: a, port_b_id: b, ...more }], confirm: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.results[0].connection.id;
  };
  const restore = async (table, recordId) => {
    const { id } = await one(`SELECT max(id) AS id FROM record_trash WHERE table_name = $1 AND record_id = $2`, [table, recordId]);
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await trash.restoreFromTrash(client, id);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  };
  async function site(name) {
    const rack = await addRack(kunde, name);
    const pf = await addDevice(rack, { name: `PF ${name}`, type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 });
    const sw = await addDevice(rack, { name: `SW ${name}`, type: "switch", position_u: 2, height_u: 1, port_count: 24, sfp_port_count: 2, power_port_count: 1, power_source: "USV 1", know_url: "https://know.test/sw" });
    const core = await addDevice(rack, { name: `Core ${name}`, type: "switch", position_u: 5, height_u: 1, port_count: 8, sfp_port_count: 2 });
    const c1 = await connect(await port(pf, 1), await port(sw, 1), { vlan: 10, cable_color: "blau", length_cm: 100, note: "Büro" });
    const c7 = await connect(await port(sw, 7), await port(pf, 7));
    const up = await connect(await port(sw, 25), await port(core, 9), { purpose: "uplink" });
    // Zuordnung der drei Kabel auf gleiche Nummern; over = { alt: neu | null | undefined }.
    const moves = async (over = {}) => {
      const out = [];
      for (const [nr, to] of Object.entries({ 1: 1, 7: 7, 25: 25, ...over })) if (to !== undefined) out.push({ port_id: await port(sw, Number(nr)), to });
      return out;
    };
    const target = { name: `Neu ${name}`, type: "switch", position_u: 2, height_u: 1, port_count: 24, sfp_port_count: 4, power_port_count: 1, poe: true };
    return { rack, pf, sw, core, c1, c7, up, all: moves, target };
  }
  return {
    db, pool: db.pool, audits, json, one, all, addRack, addDevice, port, connect, restore, site, kunde, fremd, trash,
    async close() {
      await new Promise((r) => server.close(r));
      await db.drop();
    },
  };
}

module.exports = { rackDb };
