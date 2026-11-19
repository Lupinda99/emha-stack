// Die Client-Bibliothek gegen einen echten Kundenstamm im selben Prozess, mit einer
// better-sqlite3-Datenbank als App-Cache — genau der Aufbau, den eine App im Stack hat.
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
require("@emha/stack-core/service-auth-testkit").keys("tickets", "doku", "pass", "portal", "share", "status"); // Bibliotheken sprechen hier als andere Apps
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const Database = require("better-sqlite3");
const { setup, caller, listen, AUTH } = require("./helper");

const dataDir = setup("customers-client-");
const { createApp } = require("../server");
const { createCustomerSync, sqliteAdapter, pgAdapter, CustomersUnavailableError } = require("@emha/stack-core/customers-sync");

let server;
let base = "";
const call = caller(() => base);

// Lokale Tabelle einer App: die vier Pflichtspalten plus eine Tabelle mit Fremdschlüssel.
const APP_SCHEMA = `
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  central_id TEXT UNIQUE,
  number TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  central_version INTEGER
);
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  title TEXT NOT NULL
);
`;

let appDb;
let sync;

function makeSync(extra = {}) {
  return createCustomerSync({
    app: "tickets",
    baseUrl: base,
    secret: "test",
    adapter: sqliteAdapter(appDb, { table: "customers", refs: [["tickets", "customer_id"]] }),
    intervalMs: 3600000,
    freshMs: 50,
    log: { warn() {} },
    ...extra,
  });
}

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
  appDb = new Database(path.join(dataDir, "app-cache.sqlite"));
  appDb.exec(APP_SCHEMA);
});
after(() => {
  if (sync) sync.stop();
  appDb.close();
  server.close();
});

test("Adapter weist ungültige Bezeichner ab", () => {
  assert.throws(() => sqliteAdapter(appDb, { table: "customers; DROP TABLE tickets" }), /Ungültiger Bezeichner/);
  assert.ok(typeof pgAdapter({ query() {} }, { table: "customers" }).listLocal === "function");
});

test("Adoption: vorhandener Kunde wird zugeordnet, unbekannter angelegt", async () => {
  // Zentral gibt es Musterbau schon (z. B. von einer anderen App angelegt).
  const zentral = (await call("POST", "/api/internal/customers", { body: { name: "Musterbau GmbH" }, headers: { ...AUTH, "X-Origin-App": "doku" } })).data.customer;

  // Lokal: zwei Zeilen ohne central_id, eine davon mit abweichender Schreibweise.
  appDb.prepare("INSERT INTO customers (name) VALUES (?)").run("  musterbau   GmbH ");
  appDb.prepare("INSERT INTO customers (name) VALUES (?)").run("Kanzlei Muster & Partner");
  appDb.prepare("INSERT INTO tickets (customer_id, title) VALUES (1, 'Drucker')").run();

  sync = makeSync();
  const status = await sync.start();
  assert.equal(status.reachable, true);
  assert.ok(status.version > 0);

  const rows = appDb.prepare("SELECT * FROM customers ORDER BY id").all();
  assert.equal(rows[0].central_id, zentral.id, "vorhandener Kunde wurde zugeordnet, nicht neu angelegt");
  assert.equal(rows[0].name, "Musterbau GmbH", "der zentrale Name gewinnt");
  assert.equal(rows[0].number, "K-1001");
  assert.ok(rows[1].central_id, "der unbekannte Kunde wurde zentral angelegt");
  assert.equal(rows[1].number, "K-1002");

  const zentralListe = (await call("GET", "/api/internal/customers?since=0")).data.customers;
  assert.equal(zentralListe.length, 2, "aus zwei lokalen Zeilen wurden genau zwei zentrale Kunden");
  assert.equal(zentralListe.find((c) => c.id === rows[1].central_id).originApp, "tickets");
});

test("Adoption ist idempotent: ein zweiter Lauf legt nichts an", async () => {
  const before = (await call("GET", "/api/internal/customers?since=0")).data.customers.length;
  const r = await sync.adopt();
  assert.deepEqual(r, { matched: 0, created: 0, mergedLocally: 0 });
  assert.equal((await call("GET", "/api/internal/customers?since=0")).data.customers.length, before);
});

test("Pull: eine zentrale Umbenennung kommt im Cache an", async () => {
  const id = appDb.prepare("SELECT central_id FROM customers WHERE id = 1").get().central_id;
  await call("PUT", `/api/internal/customers/${id}`, { body: { name: "Musterbau Bau GmbH" }, headers: AUTH });
  await sync.pull();
  const row = appDb.prepare("SELECT * FROM customers WHERE id = 1").get();
  assert.equal(row.name, "Musterbau Bau GmbH");
  assert.equal(row.active, 1);
});

test("Pull: ein zentral gelöschter Kunde wird lokal inaktiv, die Daten bleiben", async () => {
  const id = appDb.prepare("SELECT central_id FROM customers WHERE id = 2").get().central_id;
  await call("DELETE", `/api/internal/customers/${id}`, { headers: AUTH, raw: true });
  await sync.pull();
  const row = appDb.prepare("SELECT * FROM customers WHERE id = 2").get();
  assert.equal(row.active, 0);
  assert.equal(row.name, "Kanzlei Muster & Partner");
});

test("Pull: ein neuer zentraler Kunde landet im Cache", async () => {
  await call("POST", "/api/internal/customers", { body: { name: "Zahnarztpraxis Dr. Beispiel" }, headers: { ...AUTH, "X-Origin-App": "doku" } });
  await sync.pull();
  const row = appDb.prepare("SELECT * FROM customers WHERE name = 'Zahnarztpraxis Dr. Beispiel'").get();
  assert.ok(row, "neuer Kunde muss im Cache stehen");
  assert.equal(row.active, 1);
});

test("Pull: ein Merge biegt die lokalen Fremdschlüssel auf die Zielzeile um", async () => {
  const quelle = (await call("POST", "/api/customers", { body: { name: "Musterbau Gesellschaft mbH" }, headers: AUTH })).data.customer;
  await sync.pull();
  const quelleLocal = appDb.prepare("SELECT * FROM customers WHERE central_id = ?").get(quelle.id);
  appDb.prepare("INSERT INTO tickets (customer_id, title) VALUES (?, 'Aus der Dublette')").run(quelleLocal.id);

  const ziel = appDb.prepare("SELECT * FROM customers WHERE id = 1").get();
  const r = await call("POST", `/api/customers/${quelle.id}/merge`, { body: { targetId: ziel.central_id }, headers: AUTH });
  assert.equal(r.status, 200);

  const result = await sync.pull();
  assert.equal(result.merges, 1);
  assert.equal(appDb.prepare("SELECT active FROM customers WHERE id = ?").get(quelleLocal.id).active, 0);
  assert.equal(appDb.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ?").get(ziel.id).n, 2, "beide Tickets hängen jetzt am Ziel");
  assert.equal(appDb.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ?").get(quelleLocal.id).n, 0);
});

test("create: legt zentral an und schreibt erst danach lokal", async () => {
  const row = await sync.create({ name: "Neuer Kunde GmbH", actor: "a.schmidt" });
  assert.equal(row.name, "Neuer Kunde GmbH");
  assert.ok(row.central_id);
  assert.equal(row.active, 1);
  const zentral = (await call("GET", `/api/internal/customers/${row.central_id}`, { headers: AUTH })).data.customer;
  assert.equal(zentral.name, "Neuer Kunde GmbH");
  assert.equal(zentral.createdBy, "a.schmidt");
});

test("create: Namensdublette wirft einen Fehler mit status 409 und existing", async () => {
  await assert.rejects(
    () => sync.create({ name: "neuer kunde gmbh" }),
    (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.existing.name, "Neuer Kunde GmbH");
      assert.ok(!(err instanceof CustomersUnavailableError));
      return true;
    }
  );
});

test("rename und remove gehen über den Kundenstamm", async () => {
  const row = appDb.prepare("SELECT * FROM customers WHERE name = 'Neuer Kunde GmbH'").get();
  const renamed = await sync.rename(row.id, "Umbenannter Kunde GmbH", "a.schmidt");
  assert.equal(renamed.name, "Umbenannter Kunde GmbH");
  assert.equal((await call("GET", `/api/internal/customers/${row.central_id}`, { headers: AUTH })).data.customer.name, "Umbenannter Kunde GmbH");

  const removed = await sync.remove(row.id, "a.schmidt");
  assert.equal(removed.active, 0);
  assert.ok((await call("GET", `/api/internal/customers/${row.central_id}`, { headers: AUTH })).data.customer.deletedAt > 0);
});

test("create: nicht erreichbarer Dienst wirft CustomersUnavailableError", async () => {
  const offline = createCustomerSync({
    app: "tickets",
    baseUrl: base,
    secret: "test",
    adapter: sqliteAdapter(appDb, { table: "customers" }),
    log: { warn() {} },
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  await assert.rejects(() => offline.create({ name: "Geht nicht GmbH" }), CustomersUnavailableError);
  await assert.rejects(() => offline.create({ name: "Geht nicht GmbH" }), /Kundenstamm nicht erreichbar/);
  assert.equal(offline.status().reachable, false);
  assert.equal(appDb.prepare("SELECT COUNT(*) AS n FROM customers WHERE name = 'Geht nicht GmbH'").get().n, 0, "kein stiller lokaler Kunde");
});

test("Hintergrund-Abgleich schluckt Fehler: der Cache bleibt stehen", async () => {
  const offline = createCustomerSync({
    app: "tickets",
    baseUrl: base,
    secret: "test",
    adapter: sqliteAdapter(appDb, { table: "customers" }),
    log: { warn() {} },
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  const before = appDb.prepare("SELECT COUNT(*) AS n FROM customers").get().n;
  await offline.start();
  offline.stop();
  assert.equal(appDb.prepare("SELECT COUNT(*) AS n FROM customers").get().n, before);
  assert.match(offline.status().lastError, /nicht erreichbar/);
});

test("ensureFresh holt erst nach Ablauf der Frist nach", async () => {
  let calls = 0;
  const counting = createCustomerSync({
    app: "tickets",
    baseUrl: base,
    secret: "test",
    adapter: sqliteAdapter(appDb, { table: "customers" }),
    freshMs: 80,
    log: { warn() {} },
    // Nur die Pull-Aufrufe zählen: safePull() meldet danach zusätzlich seinen Zustand an
    // /api/internal/sync-status, das ist hier nicht gemeint.
    fetchImpl: async (url, opts) => { if (String(url).includes("/api/internal/customers?since=")) calls++; return globalThis.fetch(url, opts); },
  });
  await counting.pull();
  const afterFirst = calls;
  assert.equal(await counting.ensureFresh(), false, "innerhalb der Frist wird nicht gepullt");
  assert.equal(calls, afterFirst);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await counting.ensureFresh(), true);
  assert.equal(calls, afterFirst + 1);
  counting.stop();
});

test("status() meldet Zeitpunkt, Version und Erreichbarkeit", async () => {
  const s = sync.status();
  assert.ok(s.lastPullAt > 0);
  assert.ok(s.version > 0);
  assert.equal(s.reachable, true);
  assert.equal(s.lastError, null);
});

test("Kontakte aus dem Pull stehen im Arbeitsspeicher bereit", async () => {
  const row = appDb.prepare("SELECT * FROM customers WHERE id = 1").get();
  await call("POST", `/api/internal/customers/${row.central_id}/contacts`, { body: { name: "Petra Musterfrau", email: "petra@musterbau.example", isPrimary: true }, headers: AUTH });
  await sync.pull();
  const contacts = sync.listContacts(row.central_id);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].name, "Petra Musterfrau");
});
