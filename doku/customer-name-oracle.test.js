// Review doku Nr. 4 (2026-12-07): Namens-Orakel beim Umbenennen und Anlegen. Ein Konto mit Kundenkreis
// darf aus der Antwort nicht ablesen, ob es einen Kunden mit genau diesem Namen gibt (auch nicht
// außerhalb seines Kreises): die 409 trägt für Beschränkte keinen Hinweis auf eine Dublette („existiert
// bereits“, `existing`), und Namensänderungen sind je Konto begrenzt (Raten ist mühsam, nicht gratis).
// Unbeschränkte behalten Text und `existing`. Ohne Datenbank: echte Routen, Pool und Kundenstamm als Stubs.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const rateLimit = require("./rate-limit");

let server, base;
let restricted = false;
let taken = new Set();
const rows = new Map([[7, { id: 7, name: "Alt GmbH", notes: "" }]]);
const calls = [];

const pool = {
  async query(sql, params = []) {
    if (/SELECT name FROM customers WHERE id/.test(sql)) {
      const r = rows.get(Number(params[0]));
      return { rows: r ? [{ name: r.name }] : [] };
    }
    if (/UPDATE customers SET notes/.test(sql)) return { rows: [], rowCount: 1 };
    if (/SELECT .* FROM customers WHERE id/.test(sql)) {
      const r = rows.get(Number(params[0]));
      return { rows: r ? [{ ...r }] : [] };
    }
    return { rows: [], rowCount: 0 };
  },
};
function conflict(name) {
  const e = new Error("Kunde mit diesem Namen existiert bereits");
  e.status = 409;
  e.existing = { id: "c-99", name, number: "K-9999" };
  return e;
}

before(async () => {
  const app = express();
  app.use(express.json());
  // Kundenkreis-Attrappe: nur die drei Dinge, die scopeOf()/unrestricted() verlangen.
  app.use((req, _res, next) => {
    req.scope = { all: !restricted, sql: () => "TRUE", require: () => {}, has: () => true };
    next();
  });
  require("./routes/customers")(app, {
    SERVICE_READY: true, CUSTOMERS_URL: "http://customers.test", CustomersUnavailableError: class extends Error {},
    UPLOAD_DIR: "/nonexistent", currentUser: () => "beschraenkt", deleteAttachmentsFor: async () => {},
    isAdminReq: () => false, logAudit: async () => {}, pool, requirePermission: () => true,
    hasCentralPermission: async () => true, stackPerms: { labelOf: (k) => k },
    sync: {
      async create({ name }) { calls.push(["create", name]); if (taken.has(name)) throw conflict(name); rows.set(8, { id: 8, name, notes: "" }); return { id: 8 }; },
      async rename(id, name) { calls.push(["rename", name]); if (taken.has(name)) throw conflict(name); rows.get(Number(id)).name = name; },
      async ensureFresh() {},
    },
  });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));
beforeEach(() => { restricted = false; taken = new Set(["Fremd AG"]); calls.length = 0; rows.get(7).name = "Alt GmbH"; rateLimit._reset(); });

const send = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test("Unbeschränkt: Umbenennen auf vorhandenen Namen → 409 mit Text und existing (unverändert)", async () => {
  const r = await send("PATCH", "/api/customers/7", { name: "Fremd AG", notes: "" });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /existiert bereits/);
  assert.equal(r.body.existing.name, "Fremd AG");
});

test("Beschränkt: 409 beim Umbenennen ohne Dublettenhinweis und ohne fremden Namen", async () => {
  restricted = true;
  const r = await send("PATCH", "/api/customers/7", { name: "Fremd AG", notes: "" });
  assert.equal(r.status, 409);
  assert.equal(r.body.existing, undefined);
  assert.doesNotMatch(JSON.stringify(r.body), /existiert|bereits|Fremd|K-9999|c-99/);
  assert.equal(r.body.error, "Der Name ist nicht verfügbar.");
});

test("Beschränkt: dieselbe Neutralantwort beim Anlegen", async () => {
  restricted = true;
  const r = await send("POST", "/api/customers", { name: "Fremd AG" });
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { error: "Der Name ist nicht verfügbar." });
});

test("Beschränkt: Namensänderungen und Anlagen sind je Konto und Stunde begrenzt (429, ohne Aufruf beim Kundenstamm)", async () => {
  restricted = true;
  for (let i = 0; i < 10; i++) {
    const r = await send("PATCH", "/api/customers/7", { name: `Versuch ${i}`, notes: "" });
    assert.equal(r.status, 200, `Versuch ${i}`);
  }
  calls.length = 0;
  const over = await send("PATCH", "/api/customers/7", { name: "Fremd AG", notes: "" });
  assert.equal(over.status, 429);
  assert.match(over.body.error, /Zu viele Namensänderungen/);
  const overCreate = await send("POST", "/api/customers", { name: "Noch einer" });
  assert.equal(overCreate.status, 429);
  assert.deepEqual(calls, [], "über der Grenze erreicht nichts den Kundenstamm");
});

test("Beschränkt: reine Notizen (Name gleich) zählen nicht zur Grenze", async () => {
  restricted = true;
  for (let i = 0; i < 15; i++) {
    const r = await send("PATCH", "/api/customers/7", { name: "Alt GmbH", notes: `Notiz ${i}` });
    assert.equal(r.status, 200);
  }
});

test("Unbeschränkt: keine Grenze", async () => {
  for (let i = 0; i < 12; i++) {
    const r = await send("PATCH", "/api/customers/7", { name: `Name ${i}`, notes: "" });
    assert.equal(r.status, 200, `Versuch ${i}`);
  }
});
