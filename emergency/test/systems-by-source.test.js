// GET /api/internal/customers/:centralId/systems/by-source (Ausbau-Runde 2026-09-24
// "Rückverweise", Auftrag Punkt 4): "Im Notfallplan" für ein Gerät, das hier als System mit
// diesem source_key geführt wird -- die doku-Geräteakte fragt das live ab. Dieselbe
// Auth/Antwortregel wie /summary (CONSOLE_AUTH, immer 404 statt 403/400).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-systems-by-source-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const CONSOLE_AUTH = require("@emha/stack-core/service-auth-testkit").headers("doku", "emergency"); // by-source ruft doku (Geräteakte) // Dienst-Token (vf-w3b-auth)
const CENTRAL = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";

let server;
let base;
let db;
let customerId;

async function call(method, urlPath, headers = CONSOLE_AUTH) {
  const res = await fetch(base + urlPath, { method, headers });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  customerId = db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run("Musterbau GmbH", CENTRAL, "K-2001", Date.now()).lastInsertRowid;
});
after(() => server.close());

test("systems/by-source: falsches/fehlendes Secret ist 404, nie 403", async () => {
  assert.equal((await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g1`, {})).status, 404);
  assert.equal((await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g1`, { "X-Internal-Auth": "falsch" })).status, 404);
});

test("systems/by-source: unbekannter Kunde ist 404", async () => {
  const r = await call("GET", "/api/internal/customers/unbekannt/systems/by-source?key=g1");
  assert.equal(r.status, 404);
});

test("systems/by-source: ohne key oder ohne passendes System liefert { system: null }, kein Fehler", async () => {
  let r = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { system: null });
  r = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g999`);
  assert.deepEqual(r.data, { system: null });
});

test("systems/by-source: passendes System liefert Name/Kritikalität/Wiederanlauf-Reihenfolge/Link", async () => {
  db.prepare(
    `INSERT INTO systems (customer_id, name, kind, criticality, restart_order, source_key, source_url)
     VALUES (?, 'Fileserver', 'Server', 'hoch', 2, 'g5', 'https://doku.example.test/?customer=${CENTRAL}&device=g5#/geraet')`
  ).run(customerId);
  const r = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g5`);
  assert.equal(r.status, 200);
  assert.equal(r.data.system.name, "Fileserver");
  assert.equal(r.data.system.criticality, "hoch");
  assert.equal(r.data.system.restartOrder, 2);
  assert.ok(r.data.system.url.includes(`customer=${CENTRAL}`));
});

test("systems/by-source: ein System eines anderen Kunden mit demselben source_key bleibt draußen", async () => {
  const CENTRAL2 = "11112222-3333-4444-5555-666677778888";
  const otherId = db
    .prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)")
    .run("Anderer Kunde", CENTRAL2, "K-2002", Date.now()).lastInsertRowid;
  db.prepare(
    `INSERT INTO systems (customer_id, name, kind, criticality, restart_order, source_key, source_url)
     VALUES (?, 'Fremdes System', 'Server', 'niedrig', 1, 'g5', '')`
  ).run(otherId);
  const r = await call("GET", `/api/internal/customers/${CENTRAL2}/systems/by-source?key=g5`);
  assert.equal(r.data.system.name, "Fremdes System");
  const r2 = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g5`);
  assert.equal(r2.data.system.name, "Fileserver", "darf nicht das System des anderen Kunden liefern");
});

test("systems/by-source: Geräteakte-Schlüssel g/r findet die Quellschlüssel gd:/rack: aus der doku-Übernahme", async () => {
  db.prepare(
    `INSERT INTO systems (customer_id, name, kind, criticality, restart_order, source_key, source_url)
     VALUES (?, 'Firewall', 'Netz', 'hoch', 1, 'gd:515', ''), (?, 'Switch', 'Netz', 'mittel', 3, 'rack:44', '')`
  ).run(customerId, customerId);
  let r = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g515`);
  assert.equal(r.data.system.name, "Firewall");
  r = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=r44`);
  assert.equal(r.data.system.name, "Switch");
  r = await call("GET", `/api/internal/customers/${CENTRAL}/systems/by-source?key=g999,r44`);
  assert.equal(r.data.system.name, "Switch");
});
