// POST /api/internal/contracts (Kunden-Starter): doku legt einen Vertrag für einen zentral
// angelegten Kunden an. Unbekannter Kunde: einmal Pull, dann 409.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-internal-contracts-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "lookup", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const kit = require("@emha/stack-core/service-auth-testkit");

let server, base, app, db;
before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Starter GmbH', 'c-known', 1, ?)").run(Date.now());
});
after(() => server && server.close());

function post(body, from = "doku") {
  return fetch(`${base}/api/internal/contracts`, { method: "POST", headers: { "Content-Type": "application/json", ...kit.headers(from, "tickets") }, body: JSON.stringify(body) });
}

test("internal contract created for known customer", async () => {
  const r = await post({ customerCentralId: "c-known", name: "Managed Service Basis", kind: "flatrate", slaResponseHours: 4 });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  const row = db.prepare("SELECT * FROM contracts WHERE id = ?").get(id);
  assert.equal(row.name, "Managed Service Basis");
  assert.equal(row.kind, "flatrate");
  assert.equal(row.period, "monat");
  assert.equal(row.active, 1);
  assert.deepEqual(JSON.parse(row.sla_response_hours), { normal: 4 });
  assert.equal(row.sla_resolve_hours, null);
  assert.equal(row.customer_id, db.prepare("SELECT id FROM customers WHERE central_id = 'c-known'").get().id);
});

test("internal contract validates like the normal route", async () => {
  assert.equal((await post({ customerCentralId: "c-known", name: "X", kind: "stundenpaket" })).status, 400);
  assert.equal((await post({ customerCentralId: "c-known", name: "", kind: "flatrate" })).status, 400);
  assert.equal((await post({ name: "X", kind: "flatrate" })).status, 400);
  const ok = await post({ customerCentralId: "c-known", name: "Paket", kind: "stundenpaket", hoursIncluded: 10 });
  assert.equal(ok.status, 201);
});

test("internal contract rejects other callers with 404", async () => {
  assert.equal((await post({ customerCentralId: "c-known", name: "X", kind: "flatrate" }, "lookup")).status, 404);
});

test("internal contract unknown customer returns 409 after pull", async () => {
  let pulls = 0;
  app.customerSync.pull = async () => { pulls += 1; };
  const before = db.prepare("SELECT COUNT(*) AS n FROM contracts").get().n;
  const r = await post({ customerCentralId: "c-nope", name: "X", kind: "flatrate" });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: "kunde_unbekannt" });
  assert.equal(pulls, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contracts").get().n, before);
});

test("internal contract finds customer that the pull delivers", async () => {
  app.customerSync.pull = async () => { db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Neu', 'c-late', 1, ?)").run(Date.now()); };
  const r = await post({ customerCentralId: "c-late", name: "Spät", kind: "flatrate" });
  assert.equal(r.status, 201);
});
