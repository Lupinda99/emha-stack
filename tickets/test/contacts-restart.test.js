// Ansprechpartner-Cache nach einem Neustart (Live-Test 2026-09-30, B1): die Kontakte liegen nur im
// Arbeitsspeicher, der Pull-Zeiger `since` aber aus der persistierten Kundentabelle. Nach dem Start
// muss deshalb ein VOLLSTAENDIGER Abgleich laufen, und bis er fertig ist, wartet jeder Zugriff darauf.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-restart-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { createCustomerSync } = require("@emha/stack-core/customers-sync");

const CUSTOMER = { id: "c-1", number: "K-1001", name: "Musterbau GmbH", version: 5, deletedAt: null, mergedInto: null };
const PETRA = { id: "k-petra", customerId: "c-1", name: "Petra Musterfrau", email: "it@musterbau.example", version: 3 };
const JONAS = { id: "k-jonas", customerId: "c-1", name: "Jonas Musterbauer", email: "jonas@musterbau.example", version: 4 };

// Kundenstamm-Attrappe mit Delta-Verhalten wie der echte Dienst: nur version > since.
function stubFetch({ down = () => false, log = [] } = {}) {
  return async (url) => {
    log.push(url);
    if (down()) throw new Error("connect ECONNREFUSED");
    const since = Number(new URL(url).searchParams.get("since")) || 0;
    const all = [PETRA, JONAS].filter((c) => c.version > since);
    return { status: 200, ok: true, json: async () => ({ version: 5, customers: CUSTOMER.version > since ? [CUSTOMER] : [], contacts: all }) };
  };
}

// Lokale Kundentabelle, die den Neustart ueberlebt (persistierte central_version = 5).
function persistedAdapter() {
  const rows = [{ id: 1, name: CUSTOMER.name, central_id: "c-1", number: "K-1001", active: 1, central_version: 5 }];
  return {
    listLocal: () => rows.map((r) => ({ ...r })),
    findByCentralId: (id) => rows.find((r) => r.central_id === id) || null,
    findByLocalId: (id) => rows.find((r) => r.id === id) || null,
    insert: (r) => { rows.push({ id: rows.length + 1, ...r }); return rows[rows.length - 1]; },
    update: (id, patch) => Object.assign(rows.find((r) => r.id === id), patch),
    remapRefs() {}, purge() {},
  };
}

test("Neustart: der erste Abgleich holt ALLE Ansprechpartner, danach nur noch Aenderungen", async () => {
  const log = [];
  const sync = createCustomerSync({ app: "tickets", secret: "s", adapter: persistedAdapter(), fetchImpl: stubFetch({ log }), log: { warn() {}, error() {} } });
  assert.deepEqual(sync.listContacts("c-1"), [], "vor dem Abgleich leer");
  await sync.start();
  sync.stop();
  assert.match(log.find((u) => u.includes("/api/internal/customers?")), /since=0$/, "erster Abgleich ohne Zeiger");
  assert.deepEqual(sync.listContacts("c-1").map((c) => c.name).sort(), ["Jonas Musterbauer", "Petra Musterfrau"]);
  assert.equal(sync.status().contactsLoaded, true);
  log.length = 0;
  await sync.pull();
  assert.match(log[0], /since=5$/, "danach wieder Delta ab dem gespeicherten Stand");
  assert.equal(sync.listContacts("c-1").length, 2, "Delta loescht den Bestand nicht");
});

test("Kundenstamm beim Start nicht erreichbar: ensureContacts holt nach, gedrosselt", async () => {
  let down = true;
  const log = [];
  const sync = createCustomerSync({ app: "tickets", secret: "s", adapter: persistedAdapter(), fetchImpl: stubFetch({ down: () => down, log }), log: { warn() {}, error() {} } });
  await sync.start();
  sync.stop();
  assert.equal(sync.status().contactsLoaded, false);
  assert.deepEqual(sync.listContacts("c-1"), []);
  down = false;
  const n = log.length;
  assert.equal(await sync.ensureContacts(), false, "gedrosselt: kein zweiter Versuch innerhalb von 10 s");
  assert.equal(log.length, n, "kein Netzaufruf");
  // Drosselung aufheben (Zeit vorspulen) und erneut versuchen.
  const realNow = Date.now;
  Date.now = () => realNow() + 20000;
  try {
    assert.equal(await sync.ensureContacts(), true);
  } finally {
    Date.now = realNow;
  }
  assert.equal(sync.listContacts("c-1").length, 2);
  assert.equal(await sync.ensureContacts(), true, "danach sofort wahr, ohne Aufruf");
});

test("HTTP: eine Anfrage direkt nach dem Neustart wartet auf die Kontakte und findet sie", async () => {
  const stub = express();
  stub.get("/api/internal/customers", async (req, res) => {
    const since = Number(req.query.since) || 0;
    await new Promise((r) => setTimeout(r, 300));
    res.json({ version: 5, customers: CUSTOMER.version > since ? [CUSTOMER] : [], contacts: [PETRA, JONAS].filter((c) => c.version > since) });
  });
  stub.post("/api/internal/sync-status", (req, res) => res.status(204).end());
  stub.post("/api/internal/customers/match", (req, res) => res.json({ customer: CUSTOMER, created: false }));
  const stubServer = stub.listen(0);
  await new Promise((r) => stubServer.once("listening", r));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${stubServer.address().port}`;
  require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
  const { createApp } = require("../server");
  const { getDb } = require("../lib/db");
  // Persistierter Stand vor dem "Neustart": Kunde mit central_id und central_version.
  const db = getDb();
  db.prepare("INSERT INTO customers (name, central_id, number, active, central_version, created_at) VALUES ('Musterbau GmbH', 'c-1', 'K-1001', 1, 5, ?)").run(Date.now());
  const app = createApp();
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    assert.equal(app.customerSync.status().contactsLoaded, false, "Abgleich laeuft noch");
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/me`, { headers: { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" } });
    assert.equal(res.status, 200);
    assert.equal(app.customerSync.status().contactsLoaded, true, "die Anfrage hat gewartet, bis der Abgleich fertig war");
    assert.equal(app.customerSync.listContacts("c-1").length, 2);
  } finally {
    app.customerSync.stop();
    await new Promise((r) => server.close(r));
    stubServer.close();
    delete process.env.CUSTOMERS_URL;
    require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status"); // Grundzustand der Datei wiederherstellen
  }
});
