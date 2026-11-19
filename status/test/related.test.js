"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// „Verknüpft" (Paket objektref): GET /api/internal/related — Kunde → Monitore mit Zustand als Wort.
// Auth wie attention (CUSTOMERS_INTERNAL_SECRET, sonst 404), ohne Aufrufer leer, ungültige Referenz 400.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-related-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");

const db = getDb();
const C = "11111111-2222-3333-4444-555555555555";
const ACTOR = require("@emha/stack-core/service-auth-testkit").headers("customers", "status", { "X-Console-Actor": "m.muster", "X-Console-Groups": "tool-status" }); // Dienst-Token (vf-w3b-auth)
let server;
let base;
const ids = {};

function monitor(name, customerId, state, active = 1) {
  const now = Date.now();
  const id = db
    .prepare(`INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
              VALUES ('http', ?, ?, NULL, '{}', 300, 1, ?, 0, 0, ?, ?)`)
    .run(name, customerId, active, now, now).lastInsertRowid;
  if (state) db.prepare("INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at) VALUES (?, ?, ?, ?)").run(id, state, now - 60000, now);
  return id;
}

before(async () => {
  const cust = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES ('Musterbau GmbH', ?, 'K-1', 1, ?)").run(C, Date.now()).lastInsertRowid;
  ids.up = monitor("Webseite", cust, "up");
  ids.down = monitor("Mailserver", cust, "down");
  ids.flap = monitor("VPN", cust, "flapping");
  ids.paused = monitor("Altes Portal", cust, "up", 0);
  const app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function related(ref, headers = ACTOR) {
  const res = await fetch(`${base}/api/internal/related?ref=${encodeURIComponent(ref)}`, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("related: falsches Secret 404, ungültige Referenz 400, ohne Aufrufer leer", async () => {
  assert.equal((await related(`emha:customers:customer:${C}`, { "X-Internal-Auth": "app-secret" })).status, 404);
  assert.equal((await related("emha:status:monitor:abc")).status, 400);
  assert.deepEqual((await related(`emha:customers:customer:${C}`, require("@emha/stack-core/service-auth-testkit").headers("customers", "status"))).data, { groups: [] });
});

test("related: Kunde → aktive Monitore, gestörte zuerst, Zustand als Wort, pausierte nicht mitgezählt", async () => {
  const r = await related(`emha:customers:customer:${C}`);
  assert.equal(r.status, 200);
  const g = r.data.groups.find((x) => x.key === "monitors");
  assert.equal(g.count, 3);
  assert.equal(g.summary, "3 Monitore, 1 gestört");
  assert.deepEqual(g.items.map((i) => i.state), ["gestört", "instabil", "erreichbar"]);
  assert.deepEqual(g.items.map((i) => i.tone), ["danger", "warn", "ok"]);
  assert.equal(g.items[0].ref, `emha:status:monitor:${ids.down}`);
  assert.equal(g.items[0].url, `https://status.example.test/#/monitors?monitor=${ids.down}&customer=${C}`);
  assert.equal(g.moreUrl, `https://status.example.test/#/monitors?customer=${C}`);
  assert.ok(!g.items.some((i) => i.title === "Altes Portal"));
});

test("related: unbekannter Kunde und fremde Typen liefern nichts", async () => {
  assert.deepEqual((await related("emha:customers:customer:99999999-2222-3333-4444-555555555555")).data, { groups: [] });
  assert.deepEqual((await related("emha:doku:device:g1")).data, { groups: [] });
});
