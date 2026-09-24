// Übernahme aus der lookup-Watchlist (Paket F): POST /api/internal/monitors/from-lookup.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-from-lookup-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.CUSTOMERS_INTERNAL_SECRET = "cust-secret";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const db = getDb();

async function withApp(fn) {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}
function post(base, body, secret = "cust-secret") {
  return fetch(`${base}/api/internal/monitors/from-lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Auth": secret },
    body: JSON.stringify(body),
  });
}

test("falsches Geheimnis: 404, nichts angelegt", async () => {
  await withApp(async (base) => {
    const before = db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n;
    assert.equal((await post(base, { host: "example.org", type: "ssl" }, "app-secret")).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n, before);
  });
});

test("SSL-Eintrag wird tls-Monitor mit Kunde, zweiter Aufruf liefert denselben", async () => {
  const custId = db.prepare("INSERT INTO customers (name, central_id, active) VALUES ('Muster GmbH', 'c-uuid-1', 1)").run().lastInsertRowid;
  await withApp(async (base) => {
    const r1 = await post(base, { host: "Shop.Example.org", type: "ssl", customerCentralId: "c-uuid-1" });
    assert.equal(r1.status, 201);
    const j1 = await r1.json();
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(j1.monitor.id);
    assert.equal(row.kind, "tls");
    assert.equal(row.target, "shop.example.org");
    assert.equal(row.customer_id, custId);
    assert.equal(row.interval_seconds, 300);
    assert.ok(db.prepare("SELECT 1 FROM monitor_state WHERE monitor_id = ?").get(j1.monitor.id));
    const r2 = await post(base, { host: "shop.example.org", type: "ssl" });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.existing, true);
    assert.equal(j2.monitor.id, j1.monitor.id);
  });
});

test("Domain-Eintrag wird domain-Monitor, unbekannter Kunde bleibt leer", async () => {
  await withApp(async (base) => {
    const r = await post(base, { host: "example.net", type: "domain", customerCentralId: "gibt-es-nicht" });
    assert.equal(r.status, 201);
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get((await r.json()).monitor.id);
    assert.equal(row.kind, "domain");
    assert.equal(row.customer_id, null);
    assert.equal(row.interval_seconds, 24 * 3600);
  });
});

test("ungültige Eingaben: 400", async () => {
  await withApp(async (base) => {
    for (const body of [{ host: "example.org", type: "http" }, { host: "http://x.org/a", type: "ssl" }, { host: "localhost", type: "ssl" }, { host: "", type: "domain" }]) {
      assert.equal((await post(base, body)).status, 400, JSON.stringify(body));
    }
  });
});
