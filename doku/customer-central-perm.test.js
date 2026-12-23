// Audit C9: Kunden in doku anlegen bzw. umbenennen wirkt zentral im Kundenstamm (sync.create /
// sync.rename als SYNC-App) — dafür braucht der Nutzer customers.anlegen bzw. customers.bearbeiten,
// doku.write allein reicht nicht. Reine Notizen bleiben mit doku.write möglich.
// Ohne Datenbank: echte Routen aus routes/customers.js, Pool und Kundenstamm als Stubs.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

let server, base;
let central = new Set();
let rmmView = true;
const pick = ({ devicesTotal, agentsTotal, agentsOffline, openAlerts, pendingSuggestions }) => ({ devicesTotal, agentsTotal, agentsOffline, openAlerts, pendingSuggestions });
const calls = [];
const rows = new Map([[7, { id: 7, name: "Alt GmbH", notes: "" }]]);

const pool = {
  async query(sql, params = []) {
    if (/AS devices_total/.test(sql)) return { rows: [{ id: 7, devices_total: 5, agents_total: 3, agents_offline: 1, open_alerts: 2, pending_suggestions: 4, expiring_licenses: 0, credentials_due: 0 }] };
    if (/SELECT name FROM customers WHERE id/.test(sql)) {
      const r = rows.get(Number(params[0]));
      return { rows: r ? [{ name: r.name }] : [] };
    }
    if (/UPDATE customers SET notes/.test(sql)) {
      const r = rows.get(Number(params[1]));
      if (r) r.notes = params[0];
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    if (/SELECT .* FROM customers WHERE id/.test(sql)) {
      const r = rows.get(Number(params[0]));
      return { rows: r ? [{ ...r }] : [] };
    }
    return { rows: [], rowCount: 0 };
  },
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });
  require("./routes/customers")(app, {
    SERVICE_READY: true, CUSTOMERS_URL: "http://customers.test", CustomersUnavailableError: class extends Error {},
    UPLOAD_DIR: "/nonexistent", currentUser: () => "azubi", deleteAttachmentsFor: async () => {},
    isAdminReq: () => false, logAudit: async () => {}, pool, requirePermission: () => true, hasPermission: (_req, key) => key === "rmm.view" && rmmView,
    hasCentralPermission: async (_req, key) => central.has(key),
    stackPerms: { labelOf: (k) => k },
    sync: {
      async create({ name }) { calls.push(["create", name]); rows.set(8, { id: 8, name, notes: "" }); return { id: 8 }; },
      async rename(id, name) { calls.push(["rename", name]); rows.get(Number(id)).name = name; },
      async ensureFresh() {},
    },
  });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));
beforeEach(() => { central = new Set(); calls.length = 0; });

const send = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test("GET /api/customer-risks: Agenten und Alarme nur mit rmm.view, sonst null statt einer Zahl", async () => {
  const get = async () => (await (await fetch(`${base}/api/customer-risks`)).json()).risks[0];
  rmmView = true;
  assert.deepEqual(pick(await get()), { devicesTotal: 5, agentsTotal: 3, agentsOffline: 1, openAlerts: 2, pendingSuggestions: 4 });
  rmmView = false;
  assert.deepEqual(pick(await get()), { devicesTotal: 5, agentsTotal: null, agentsOffline: null, openAlerts: null, pendingSuggestions: 4 });
  rmmView = true;
});

test("POST /api/customers ohne customers.anlegen → 403, nichts zentral angelegt", async () => {
  const r = await send("POST", "/api/customers", { name: "Neu GmbH" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "customers.anlegen");
  assert.deepEqual(calls, []);
});

test("POST /api/customers mit customers.anlegen → 201 (bisheriges Verhalten)", async () => {
  central = new Set(["customers.anlegen"]);
  const r = await send("POST", "/api/customers", { name: "Neu GmbH" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(calls, [["create", "Neu GmbH"]]);
});

test("PATCH Umbenennen ohne customers.bearbeiten → 403, Name unverändert", async () => {
  const r = await send("PATCH", "/api/customers/7", { name: "Anders GmbH", notes: "" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "customers.bearbeiten");
  assert.deepEqual(calls, []);
  assert.equal(rows.get(7).name, "Alt GmbH");
});

test("PATCH nur Notizen (Name gleich) bleibt ohne Kundenstamm-Recht erlaubt", async () => {
  const r = await send("PATCH", "/api/customers/7", { name: "Alt GmbH", notes: "Schlüssel beim Empfang" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(rows.get(7).notes, "Schlüssel beim Empfang");
  assert.deepEqual(calls, []);
});

test("PATCH Umbenennen mit customers.bearbeiten → 200", async () => {
  central = new Set(["customers.bearbeiten"]);
  const r = await send("PATCH", "/api/customers/7", { name: "Anders GmbH", notes: "" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(calls, [["rename", "Anders GmbH"]]);
});
