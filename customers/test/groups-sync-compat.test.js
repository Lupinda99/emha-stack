// Das neue Feld `groups` (am Kunden und als Katalog in der Antwort) darf den Pull der Apps nicht
// brechen: die Client-Bibliothek (byte-identische Kopie in jeder App, u. a. tickets und status) holt
// weiter Name/Nummer/aktiv/Version und ignoriert, was sie nicht kennt.
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
require("@emha/stack-core/service-auth-testkit").keys("tickets", "doku", "pass", "portal", "share", "status"); // Bibliotheken sprechen hier als andere Apps
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const Database = require("better-sqlite3");
const { setup, caller, listen, AUTH } = require("./helper");

const dataDir = setup("customers-groups-compat-");
const { createApp } = require("../server");
const { createCustomerSync, sqliteAdapter } = require("@emha/stack-core/customers-sync");

let server;
let base = "";
const call = caller(() => base);
let appDb;
let sync;

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
  appDb = new Database(path.join(dataDir, "app-cache.sqlite"));
  appDb.exec(`CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, central_id TEXT UNIQUE, number TEXT, active INTEGER NOT NULL DEFAULT 1, central_version INTEGER);`);
});
after(() => { if (sync) sync.stop(); appDb.close(); server.close(); });

test("Pull mit groups in der Antwort: Kunden kommen an, Version steigt bei Gruppenänderung", async () => {
  const c = (await call("POST", "/api/customers", { headers: AUTH, body: { name: "Sync Gruppen GmbH" } })).data.customer;
  const g = (await call("POST", "/api/groups", { headers: AUTH, body: { name: "Sync-Gruppe", color: "blau" } })).data.group;
  await call("PUT", `/api/customers/${c.id}/groups`, { headers: AUTH, body: { groupIds: [g.id] } });
  sync = createCustomerSync({ app: "tickets", baseUrl: base, secret: "test", adapter: sqliteAdapter(appDb, { table: "customers", refs: [] }), intervalMs: 3600000, log: { warn() {} } });
  const r = await sync.pull();
  assert.ok(r.customers >= 1);
  const local = appDb.prepare("SELECT * FROM customers WHERE central_id = ?").get(c.id);
  assert.equal(local.name, "Sync Gruppen GmbH");
  const v1 = local.central_version;
  // Gruppe umbenennen → der Kunde kommt mit neuer Version im nächsten Pull, ohne Fehler.
  await call("PATCH", `/api/groups/${g.id}`, { headers: AUTH, body: { name: "Sync-Gruppe 2" } });
  await sync.pull();
  assert.ok(appDb.prepare("SELECT central_version FROM customers WHERE central_id = ?").get(c.id).central_version > v1);
});
