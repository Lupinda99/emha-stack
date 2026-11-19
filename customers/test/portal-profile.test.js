// „Mein Profil“ im Kundenportal (Tiefe-Runde portal-inhalte): der einzige schreibende Portal-Weg in
// customers. Doppelt gebunden -- PORTAL_API_SECRET UND ein gültiger, selbst ausgestellter Kontext,
// dessen Kontakt genau :id ist. Nur Name, Telefon, Mobil, Benachrichtigungen; nie E-Mail/Zugang.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-portal-profile-");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
const { createApp } = require("../server");
const portalContext = require("@emha/stack-core/portal-context");
const { getDb } = require("../lib/db");

let server;
let base = "";
const call = caller(() => base);
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("portal", "customers"); // Dienst-Token (vf-w3b-auth)

let custA, custB, petra, kolja, bernd;

function withCtx(contact, customer, { secret = process.env.PORTAL_CONTEXT_SECRET } = {}) {
  // headers() statt Spread: jedes Lesen liefert ein frisches Token (wiederverwendetes h wäre ein Replay).
  return require("@emha/stack-core/service-auth-testkit").headers("portal", "customers", { "X-Portal-Context": portalContext.sign({ contactCentralId: contact.id, customerCentralId: customer.id, scope: "all" }, secret) });
}

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
  custA = (await call("POST", "/api/internal/customers", { body: { name: "Alpha GmbH" }, headers: AUTH })).data.customer;
  custB = (await call("POST", "/api/internal/customers", { body: { name: "Beta GmbH" }, headers: AUTH })).data.customer;
  petra = (await call("POST", `/api/internal/customers/${custA.id}/contacts`, { body: { name: "Petra Alpha", email: "petra@alpha.example", phone: "0731 1", isPrimary: true }, headers: AUTH })).data.contact;
  kolja = (await call("POST", `/api/internal/customers/${custA.id}/contacts`, { body: { name: "Kolja Alpha", email: "kolja@alpha.example" }, headers: AUTH })).data.contact;
  bernd = (await call("POST", `/api/internal/customers/${custB.id}/contacts`, { body: { name: "Bernd Beta", email: "bernd@beta.example", isPrimary: true }, headers: AUTH })).data.contact;
  await call("PUT", `/api/customers/${custA.id}`, { body: { portalEnabled: true }, headers: AUTH });
  await call("PUT", `/api/customers/${custB.id}`, { body: { portalEnabled: true }, headers: AUTH });
});
after(() => server.close());

test("Live-Check liefert die eigenen Profilangaben, Benachrichtigungen Vorgabe an", async () => {
  const r = await call("GET", `/api/internal/portal/contacts/${petra.id}`, { headers: PORTAL });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.profile, { email: "petra@alpha.example", phone: "0731 1", mobile: null, notify: true });
});

test("Profil ändern: Name, Telefon, Benachrichtigungen aus -- Protokoll und Sync-Feld portalNotify", async () => {
  const r = await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: withCtx(petra, custA), body: { name: "Petra Alpha-Muster", phone: "+49 (731) 12-34", notify: false } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.changed, ["Name", "Telefon", "Mail-Benachrichtigungen aus"]);
  const row = getDb().prepare("SELECT name, phone, email, portal_access, portal_notify FROM contacts WHERE id = ?").get(petra.id);
  assert.equal(row.name, "Petra Alpha-Muster");
  assert.equal(row.phone, "+49 (731) 12-34");
  assert.equal(row.email, "petra@alpha.example");
  assert.equal(row.portal_access, "all");
  assert.equal(row.portal_notify, 0);
  const log = getDb().prepare("SELECT app, summary FROM changes WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(custA.id);
  assert.equal(log.app, "portal");
  assert.match(log.summary, /Kundenportal/);
  const contacts = await call("GET", `/api/internal/customers/${custA.id}/contacts`, { headers: AUTH });
  assert.equal(contacts.data.contacts.find((c) => c.id === petra.id).portalNotify, false);
});

test("E-Mail, Zugang und Kunde lassen sich über den Portalweg nicht ändern", async () => {
  const r = await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: withCtx(petra, custA), body: { email: "boese@example.test", portalAccess: "all", customerId: custB.id, notes: "x" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.changed, []);
  const row = getDb().prepare("SELECT email, customer_id FROM contacts WHERE id = ?").get(petra.id);
  assert.equal(row.email, "petra@alpha.example");
  assert.equal(row.customer_id, custA.id);
});

test("Fremder Kontakt: Kontext von Kolja oder Kunde B ändert Petra nie (404)", async () => {
  // Kolja hat keinen Portalzugang, sein Kontext zielt aber auf Petras Kennung.
  const r1 = await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: withCtx(kolja, custA), body: { name: "Übernommen" } });
  assert.equal(r1.status, 404);
  const r2 = await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: withCtx(bernd, custB), body: { name: "Übernommen" } });
  assert.equal(r2.status, 404);
  // Kontext mit Petras Kennung, aber Kunde B: passt nicht zum Datensatz.
  const r3 = await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: withCtx(petra, custB), body: { name: "Übernommen" } });
  assert.equal(r3.status, 404);
  // Falsch signiert / ohne Kontext / ohne Geheimnis.
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: withCtx(petra, custA, { secret: "falsch" }), body: { name: "x" } })).status, 404);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: PORTAL, body: { name: "x" } })).status, 404);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: { "X-Internal-Auth": "falsch", "X-Portal-Context": withCtx(petra, custA)["X-Portal-Context"] }, body: { name: "x" } })).status, 404);
  assert.equal(getDb().prepare("SELECT name FROM contacts WHERE id = ?").get(petra.id).name, "Petra Alpha-Muster");
});

test("Kontakt ohne Portalzugang kann sich nicht selbst ändern", async () => {
  const r = await call("PATCH", `/api/internal/portal/contacts/${kolja.id}/profile`, { headers: withCtx(kolja, custA), body: { name: "Kolja neu" } });
  assert.equal(r.status, 404);
});

test("Validierung: leerer Name, Buchstaben in der Telefonnummer, notify kein Wahrheitswert", async () => {
  const h = withCtx(petra, custA);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: h, body: { name: "  " } })).status, 400);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: h, body: { phone: "0731 abc" } })).status, 400);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: h, body: { phone: "1".repeat(41) } })).status, 400);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: h, body: { notify: "false" } })).status, 400);
  assert.equal((await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: h, body: { name: "a\u0000b" } })).status, 400);
  const clear = await call("PATCH", `/api/internal/portal/contacts/${petra.id}/profile`, { headers: h, body: { phone: "", notify: true } });
  assert.equal(clear.status, 200);
  assert.equal(clear.data.profile.phone, null);
  assert.equal(clear.data.profile.notify, true);
});
