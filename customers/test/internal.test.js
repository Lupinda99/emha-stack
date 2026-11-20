const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-internal-");
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);
const APP = { ...AUTH, "X-Origin-App": "tickets", "X-Actor": "a.schmidt" };
// Ansprechpartner eines Kunden liest laut Allowlist nur doku.
const DOKU = { ...AUTH, "X-Origin-App": "doku", "X-Actor": "a.schmidt" };

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("401 ohne Internal-Auth, /healthz ohne Anmeldung", async () => {
  assert.equal((await call("GET", "/api/internal/customers", { headers: {} })).status, 401);
  assert.equal((await call("GET", "/api/internal/customers", { headers: { "X-Internal-Auth": "falsch" } })).status, 401);
  const h = await fetch(base + "/healthz");
  assert.equal(h.status, 200);
  assert.equal(await h.text(), "ok");
});

let musterbau;
let kanzlei;

test("POST /api/internal/customers legt an und vergibt K-1001", async () => {
  const bad = await call("POST", "/api/internal/customers", { body: {}, headers: APP });
  assert.equal(bad.status, 400);
  const r = await call("POST", "/api/internal/customers", { body: { name: "Musterbau GmbH", city: "Ulm" }, headers: APP });
  assert.equal(r.status, 201);
  musterbau = r.data.customer;
  assert.equal(musterbau.number, "K-1001");
  assert.equal(musterbau.originApp, "tickets");
  assert.equal(musterbau.status, "aktiv");
  assert.ok(musterbau.version > 0);
});

test("409 bei Namensdublette nennt den vorhandenen Kunden", async () => {
  const r = await call("POST", "/api/internal/customers", { body: { name: "  musterbau   GMBH " }, headers: APP });
  assert.equal(r.status, 409);
  assert.equal(r.data.existing.id, musterbau.id);
  assert.equal(r.data.existing.name, "Musterbau GmbH");
});

test("match ist idempotent und unempfindlich gegen Schreibweise", async () => {
  const first = await call("POST", "/api/internal/customers/match", { body: { name: "Kanzlei Muster & Partner", origin_app: "runbooks" }, headers: APP });
  assert.equal(first.status, 200);
  assert.equal(first.data.created, true);
  kanzlei = first.data.customer;
  assert.equal(kanzlei.originApp, "runbooks");

  const second = await call("POST", "/api/internal/customers/match", { body: { name: "  KANZLEI   Muster & Partner  ", origin_app: "emergency" }, headers: APP });
  assert.equal(second.data.created, false);
  assert.equal(second.data.customer.id, kanzlei.id);

  const third = await call("POST", "/api/internal/customers/match", { body: { name: "Musterbau GmbH", origin_app: "doku" }, headers: APP });
  assert.equal(third.data.created, false);
  assert.equal(third.data.customer.id, musterbau.id);
  assert.equal((await call("POST", "/api/internal/customers/match", { body: { name: "  " }, headers: APP })).status, 400);
});

// Nachreview (klein): 'seed-demo' ist die Marke, an der customers/seed-demo.js einen Kunden als
// "unseren" Demo-Kunden erkennt (seit K2 auch fuer die automatische Portalfreischaltung). Die
// Marke wird NUR dort direkt in der SQL-Anlage gesetzt -- kein Aufrufer dieser internen Route
// (jede App mit CUSTOMERS_INTERNAL_SECRET) darf sie sich ueber den Anfragerumpf erschleichen.
test("match lehnt origin_app 'seed-demo' ab (reserviert fuers Seed selbst)", async () => {
  // Eigener Name, der in keinem anderen Test dieser Datei vorkommt -- ein abgelehnter Versuch legt
  // nichts an (siehe Anspruch unten), ein absichtlich bestandener würde aber die exakten
  // Kundenzahlen im "since-Pull"-Test verschieben; deshalb bleibt dieser Test bei zwei
  // ABGELEHNTEN Anfragen, ohne selbst einen Kunden anzulegen.
  const r = await call("POST", "/api/internal/customers/match", { body: { name: "Frisch & Neu GmbH", origin_app: "seed-demo" }, headers: APP });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /reserviert/);

  // Auch ueber den camelCase-Alias und case-insensitive gesperrt.
  const r2 = await call("POST", "/api/internal/customers/match", { body: { name: "Frisch & Neu GmbH", originApp: "SEED-DEMO" }, headers: APP });
  assert.equal(r2.status, 400);

  // Nichts wurde angelegt: derselbe Name ist beim naechsten (erlaubten) Versuch noch frei.
  const still = await call("POST", "/api/internal/customers/match", { body: { name: "Kanzlei Muster & Partner", origin_app: "doku" }, headers: APP });
  assert.equal(still.data.created, false, "der frueher angelegte Kunde ist unveraendert vorhanden -- die abgelehnten Versuche haben nichts angelegt");
});

test("since-Pull liefert nur Neues und die Versionen steigen monoton", async () => {
  const all = await call("GET", "/api/internal/customers?since=0", { headers: APP });
  assert.equal(all.status, 200);
  assert.equal(all.data.customers.length, 2);
  const versions = all.data.customers.map((c) => c.version);
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
  assert.equal(all.data.version, Math.max(...versions));

  const since = all.data.version;
  const empty = await call("GET", `/api/internal/customers?since=${since}`, { headers: APP });
  assert.equal(empty.data.customers.length, 0);
  assert.equal(empty.data.contacts.length, 0);

  await call("PUT", `/api/internal/customers/${musterbau.id}`, { body: { city: "Ulm", industry: "Handwerk" }, headers: APP });
  const delta = await call("GET", `/api/internal/customers?since=${since}`, { headers: APP });
  assert.equal(delta.data.customers.length, 1);
  assert.equal(delta.data.customers[0].id, musterbau.id);
  assert.equal(delta.data.customers[0].industry, "Handwerk");
  assert.ok(delta.data.customers[0].version > since);
});

test("PUT lehnt eine Umbenennung auf einen vorhandenen Namen ab", async () => {
  const r = await call("PUT", `/api/internal/customers/${musterbau.id}`, { body: { name: "Kanzlei Muster & Partner" }, headers: APP });
  assert.equal(r.status, 409);
  assert.equal(r.data.existing.id, kanzlei.id);
});

let contactId;

test("Kontakte: anlegen, ändern, lesen, entfernen (schreiben nur über die Oberfläche, intern nur lesen)", async () => {
  const bad = await call("POST", `/api/customers/${musterbau.id}/contacts`, { body: {}, headers: AUTH });
  assert.equal(bad.status, 400);
  const r = await call("POST", `/api/customers/${musterbau.id}/contacts`, { body: { name: "Petra Musterfrau", email: "it@musterbau.example", isPrimary: true }, headers: AUTH });
  assert.equal(r.status, 201);
  contactId = r.data.contact.id;
  assert.equal(r.data.contact.isPrimary, true);

  const upd = await call("PUT", `/api/contacts/${contactId}`, { body: { role: "Verwaltung" }, headers: AUTH });
  assert.equal(upd.data.contact.role, "Verwaltung");

  const list = await call("GET", `/api/internal/customers/${musterbau.id}/contacts`, { headers: DOKU });
  assert.equal(list.data.contacts.length, 1);
  assert.equal((await call("GET", "/api/internal/customers/gibtsnicht/contacts", { headers: DOKU })).status, 404);
});

test("lookup findet über Kontakt- und Kundenadresse, unabhängig von Groß/Klein", async () => {
  const viaContact = await call("GET", "/api/internal/lookup?email=IT@Musterbau.Example", { headers: APP });
  assert.equal(viaContact.status, 200);
  assert.equal(viaContact.data.customer.id, musterbau.id);
  assert.equal(viaContact.data.contact.id, contactId);

  await call("PUT", `/api/internal/customers/${kanzlei.id}`, { body: { email: "kanzlei@muster-partner.example" }, headers: APP });
  const viaCustomer = await call("GET", "/api/internal/lookup?email=KANZLEI@MUSTER-PARTNER.EXAMPLE", { headers: APP });
  assert.equal(viaCustomer.data.customer.id, kanzlei.id);
  assert.equal(viaCustomer.data.contact, null);

  assert.equal((await call("GET", "/api/internal/lookup?email=niemand@example.org", { headers: APP })).status, 404);
  assert.equal((await call("GET", "/api/internal/lookup", { headers: APP })).status, 400);
});

test("Kontakt entfernen ist ein Tombstone im Pull", async () => {
  const before = (await call("GET", "/api/internal/customers?since=0", { headers: APP })).data.version;
  // Kein Dienst darf Ansprechpartner intern löschen (Allowlist leer) — der Weg ist die Oberfläche.
  const del = await call("DELETE", `/api/contacts/${contactId}`, { headers: AUTH, raw: true });
  assert.equal(del.status, 200);
  const delta = await call("GET", `/api/internal/customers?since=${before}`, { headers: APP });
  const tomb = delta.data.contacts.find((c) => c.id === contactId);
  assert.ok(tomb, "gelöschter Kontakt muss im Pull auftauchen");
  assert.ok(tomb.deletedAt > 0);
  assert.equal((await call("GET", `/api/internal/customers/${musterbau.id}/contacts`, { headers: DOKU })).data.contacts.length, 0);
});

test("DELETE ist ein Soft-Delete und erscheint als Tombstone", async () => {
  const before = (await call("GET", "/api/internal/customers?since=0", { headers: APP })).data.version;
  const del = await call("DELETE", `/api/internal/customers/${kanzlei.id}`, { headers: APP, raw: true });
  assert.equal(del.status, 204);
  const delta = await call("GET", `/api/internal/customers?since=${before}`, { headers: APP });
  const tomb = delta.data.customers.find((c) => c.id === kanzlei.id);
  assert.ok(tomb.deletedAt > 0);
  assert.equal(tomb.mergedInto, null);
  // Die Zeile bleibt lesbar — Daten gehen nie verloren.
  assert.equal((await call("GET", `/api/internal/customers/${kanzlei.id}`, { headers: APP })).status, 200);
});

test("Unbekannte Kennung ergibt 404, unbekannter API-Pfad ebenfalls", async () => {
  assert.equal((await call("GET", "/api/internal/customers/gibtsnicht", { headers: APP })).status, 404);
  assert.equal((await call("PUT", "/api/contacts/gibtsnicht", { body: { name: "X" }, headers: AUTH })).status, 404);
  // Unbekannter interner Pfad: keine Allowlist → abgelehnt (403), seit nur noch Tokens gelten.
  assert.equal((await call("GET", "/api/internal/quatsch", { headers: APP })).status, 403);
});

// --- Endgültiges Löschen: was die interne API (Apps) davon mitbekommt --------------------------------
// kanzlei liegt seit dem "DELETE ist ein Soft-Delete"-Test oben bereits im Papierkorb. Die
// manuelle Purge-Aktion läuft über dieselbe Oberflächenroute wie im Admin-UI — APP trägt (über
// AUTH aus helper.js) die Gruppe "admins" und denselben X-Internal-Auth-Header wie die interne API.
let purgedId;

test("Endgültig löschen setzt purgedAt, das der since-Pull mitliefert", async () => {
  const before = (await call("GET", "/api/internal/customers?since=0", { headers: APP })).data.version;
  const purge = await call("POST", `/api/customers/${kanzlei.id}/purge`, { headers: APP });
  assert.equal(purge.status, 200);
  assert.ok(purge.data.customer.purgedAt > 0);
  purgedId = kanzlei.id;

  const delta = await call("GET", `/api/internal/customers?since=${before}`, { headers: APP });
  const tomb = delta.data.customers.find((c) => c.id === purgedId);
  assert.ok(tomb, "gepurgter Kunde muss im Pull auftauchen");
  assert.ok(tomb.purgedAt > 0);
  assert.equal(tomb.name, "Kanzlei Muster & Partner", "Name bleibt als Tombstone stehen");
});

test("match ignoriert gepurgte Kunden — der Name ist wieder frei", async () => {
  const r = await call("POST", "/api/internal/customers/match", { body: { name: "Kanzlei Muster & Partner", origin_app: "tickets" }, headers: APP });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, true, "ein gepurgter Kunde darf den Namen nicht mehr blockieren");
  assert.notEqual(r.data.customer.id, purgedId);
});

test("GET /api/internal/customers/:id ergibt für gepurgte Kunden 410", async () => {
  assert.equal((await call("GET", `/api/internal/customers/${purgedId}`, { headers: APP })).status, 410);
});
