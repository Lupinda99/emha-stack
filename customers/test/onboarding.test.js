// „Kunde einrichten" (Paket P13 on-offboarding, Teil A): Schritte, Zustände, Idempotenz,
// Deep-Links ohne Hostnamen und das Ereignis customer.onboarded beim letzten Pflichtschritt.
// Fremd-Apps sind über options.fetch gefälscht (dieselben Routen wie im Stack), die Einladung über
// options.inviteContact, das Ereignis über options.emitEvent (der P2-Katalog ist gemockt).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-onboarding-");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ONB = require("../lib/onboarding");

const fake = { doku: false, contract: false, monitors: 0, know: 0, emergency: "0 %", calls: [], lookups: [] };
function json(status, body) {
  return new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
async function fakeFetch(url, init = {}) {
  const u = new URL(url);
  const headers = init.headers || {};
  fake.calls.push({ host: u.hostname, path: u.pathname, method: init.method || "GET", auth: headers["X-Service-Token"], origin: headers["X-Origin-App"] });
  const summary = /^\/api\/internal\/customers\/[^/]+\/summary$/.test(u.pathname);
  if (u.hostname === "doku" && summary) return fake.doku ? json(200, { items: [{ kind: "count", label: "Geräte", value: 0 }] }) : json(404, { error: "Nicht gefunden" });
  if (u.hostname === "tickets" && summary) return json(200, { items: fake.contract ? [{ kind: "contract", label: "Standard-Wartung", value: "10 h" }] : [] });
  if (u.hostname === "status" && summary) return json(200, { items: [{ kind: "count", label: "Überwachte Dienste", value: fake.monitors }] });
  if (u.hostname === "know" && summary) return json(200, { items: [{ kind: "count", label: "KB-Einträge", value: fake.know }] });
  if (u.hostname === "emergency" && summary) return json(200, { items: [{ kind: "count", label: "Notfallhandbuch", value: fake.emergency }] });
  if (u.hostname === "status" && u.pathname === "/api/internal/monitors/from-lookup" && init.method === "POST") {
    const body = JSON.parse(init.body);
    fake.lookups.push(body);
    return json(201, { monitor: { id: fake.lookups.length, name: `${body.type} ${body.host}` }, existing: false });
  }
  return json(404, {});
}

const invites = [];
const events = [];
let server;
let call;
let customer;

before(async () => {
  const app = createApp({
    fetch: fakeFetch,
    inviteContact: async (contact) => { invites.push(contact.id); return { ok: true }; },
    emitEvent: (type, row, ctx, data) => events.push({ type, id: row.id, actor: ctx.actor, data }),
  });
  server = await listen(app);
  call = caller(() => `http://127.0.0.1:${server.address().port}`);
  const r = await call("POST", "/api/customers", { body: { name: "Einrichtung Muster GmbH" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  customer = r.data.customer;
});
after(() => server && server.close());

const stepOf = (view, key) => view.steps.find((s) => s.key === key);

test("neuer Kunde: alle Schritte offen, Pflichtfelder genannt, Deep-Links ohne Hostnamen", async () => {
  const r = await call("GET", `/api/customers/${customer.id}/onboarding`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.steps.map((s) => s.key), ONB.KEYS);
  assert.ok(r.data.steps.every((s) => s.state === "open" && s.stateWord === "offen"));
  assert.match(stepOf(r.data, "stammdaten").detail, /Straße, PLZ, Ort, E-Mail oder Telefon/);
  assert.equal(r.data.complete, false);
  const know = stepOf(r.data, "wissen").link;
  assert.equal(know.app, "know");
  assert.equal(know.params.customer, customer.id);
  assert.equal(know.params.from, `emha:customers:customer:${customer.id}`);
  const all = JSON.stringify(r.data);
  assert.ok(!/https?:\/\//.test(all), "Deep-Links dürfen keinen Hostnamen tragen");
});

test("Prüfen: Stammdaten + Kontakt erledigt, doku noch nicht da → offen mit Hinweis", async () => {
  await call("PUT", `/api/customers/${customer.id}`, { body: { street: "Hauptstr. 1", zip: "10115", city: "Berlin", email: "info@muster.example" } });
  const k = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Maria Muster", email: "maria@muster.example", isPrimary: true } });
  assert.ok(k.status === 201 || k.status === 200, JSON.stringify(k.data));
  const r = await call("POST", `/api/customers/${customer.id}/onboarding/check`);
  assert.equal(r.status, 200);
  assert.equal(stepOf(r.data, "stammdaten").state, "done");
  assert.equal(stepOf(r.data, "kontakte").state, "done");
  assert.equal(stepOf(r.data, "doku").state, "open");
  assert.match(stepOf(r.data, "doku").detail, /Abgleich/);
  assert.equal(r.data.complete, false);
  const summaryCalls = fake.calls.filter((c) => c.path.endsWith("/summary"));
  assert.ok(summaryCalls.length >= 5);
  assert.ok(summaryCalls.every((c) => /^v1\./.test(String(c.auth)) && c.origin === undefined), "Fan-out-Geheimnis und Absender");
});

test("doku da, Vertrag fehlt → nicht abgeschlossen; Vertrag überspringen → abgeschlossen, Ereignis genau einmal", async () => {
  fake.doku = true;
  let r = await call("POST", `/api/customers/${customer.id}/onboarding/check`);
  assert.equal(stepOf(r.data, "doku").state, "done");
  assert.equal(stepOf(r.data, "vertrag").state, "open");
  assert.equal(r.data.complete, false);
  assert.equal(events.length, 0);
  r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/vertrag`, { body: { state: "skipped", note: "Abrechnung nach Aufwand" } });
  assert.equal(r.status, 200);
  assert.equal(stepOf(r.data.onboarding, "vertrag").stateWord, "übersprungen");
  assert.equal(r.data.onboarding.complete, true);
  assert.deepEqual(events.map((e) => e.type), ["customer.onboarded"]);
  assert.equal(events[0].id, customer.id);
  await call("POST", `/api/customers/${customer.id}/onboarding/check`);
  await call("POST", `/api/customers/${customer.id}/onboarding/steps/wissen`, { body: { state: "done" } });
  assert.equal(events.length, 1, "Ereignis nur beim ersten Abschluss");
  const changes = getDb().prepare("SELECT summary FROM changes WHERE customer_id = ?").all(customer.id).map((c) => c.summary);
  assert.ok(changes.some((s) => /Einrichtung abgeschlossen/.test(s)));
  assert.ok(changes.some((s) => /„Vertrag aus Vorlage „Standard““ übersprungen — Abrechnung nach Aufwand/.test(s)));
});

test("späterer Fund macht übersprungenen Schritt zu erledigt, nie zurück zu offen", async () => {
  fake.contract = true;
  let r = await call("POST", `/api/customers/${customer.id}/onboarding/check`);
  assert.equal(stepOf(r.data, "vertrag").state, "done");
  assert.match(stepOf(r.data, "vertrag").detail, /Standard-Wartung/);
  fake.contract = false;
  r = await call("POST", `/api/customers/${customer.id}/onboarding/check`);
  assert.equal(stepOf(r.data, "vertrag").state, "done");
});

test("von Hand: Prüfschritte nicht abhakbar, Pflichtschritt doku nicht überspringbar, unbekannter Schritt 404", async () => {
  assert.equal((await call("POST", `/api/customers/${customer.id}/onboarding/steps/stammdaten`, { body: { state: "done" } })).status, 400);
  assert.equal((await call("POST", `/api/customers/${customer.id}/onboarding/steps/doku`, { body: { state: "skipped" } })).status, 400);
  assert.equal((await call("POST", `/api/customers/${customer.id}/onboarding/steps/enrollment`, { body: { state: "fertig" } })).status, 400);
  assert.equal((await call("POST", `/api/customers/${customer.id}/onboarding/steps/gibtsnicht`, { body: { state: "done" } })).status, 404);
  const r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/enrollment`, { body: { state: "done" } });
  assert.equal(r.status, 200);
  assert.equal(stepOf(r.data.onboarding, "enrollment").by, "a.schmidt");
});

test("Monitore: ohne Website 400; mit Website Domain + Zertifikat über status from-lookup, zweiter Lauf idempotent", async () => {
  let r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/monitore/run`);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Website/);
  await call("PUT", `/api/customers/${customer.id}`, { body: { website: "https://www.muster-gmbh.example/kontakt" } });
  r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/monitore/run`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(fake.lookups.map((l) => [l.type, l.host, l.customerCentralId]), [
    ["domain", "muster-gmbh.example", customer.id],
    ["ssl", "www.muster-gmbh.example", customer.id],
  ]);
  assert.equal(stepOf(r.data.onboarding, "monitore").state, "done");
  r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/monitore/run`);
  assert.equal(r.status, 200);
  assert.equal(r.data.already, true);
  assert.equal(fake.lookups.length, 2, "kein zweites Anlegen");
});

test("Monitore nur für Administratoren", async () => {
  const r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/monitore/run`, { headers: USER });
  assert.equal(r.status, 403);
});

test("Portal: einschalten, Hauptkontakt bekommt Zugang und Einladung, zweiter Lauf lädt nicht erneut ein", async () => {
  let r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/portal/run`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(invites.length, 1);
  const row = getDb().prepare("SELECT portal_enabled FROM customers WHERE id = ?").get(customer.id);
  assert.equal(row.portal_enabled, 1);
  const contact = getDb().prepare("SELECT portal_access FROM contacts WHERE id = ?").get(invites[0]);
  assert.notEqual(contact.portal_access, "none");
  assert.equal(stepOf(r.data.onboarding, "portal").state, "done");
  r = await call("POST", `/api/customers/${customer.id}/onboarding/steps/portal/run`);
  assert.equal(r.data.already, true);
  assert.equal(invites.length, 1);
});

test("Kunde im Papierkorb: keine Einrichtung (409); unbekannt 404", async () => {
  const c = await call("POST", "/api/customers", { body: { name: "Papierkorb Einrichtung KG" } });
  await call("DELETE", `/api/customers/${c.data.customer.id}`);
  assert.equal((await call("GET", `/api/customers/${c.data.customer.id}/onboarding`)).status, 409);
  assert.equal((await call("GET", "/api/customers/gibt-es-nicht/onboarding")).status, 404);
});

test("domainOf / interpretSummary: Grenzfälle", () => {
  assert.deepEqual(ONB.domainOf("muster.example"), { host: "muster.example", domain: "muster.example" });
  assert.deepEqual(ONB.domainOf("http://WWW.Muster.example:8080/x"), { host: "www.muster.example", domain: "muster.example" });
  assert.equal(ONB.domainOf("10.0.0.1"), null);
  assert.equal(ONB.domainOf("kein host"), null);
  assert.equal(ONB.domainOf(""), null);
  assert.deepEqual(ONB.interpretSummary("doku", { ok: false, status: 0 }, "doku").keep, true);
  assert.equal(ONB.interpretSummary("notfall", { ok: true, status: 200, data: { items: [{ label: "Notfallhandbuch", value: "35 %" }] } }, "emergency").state, "done");
});

test("Nachlauf W3: vor der Umstellung gespeicherte Ergebnistexte erscheinen mit Anzeigenamen, ohne Kürzel", () => {
  assert.equal(ONB.modernDetail("In doku vorhanden"), "In der Dokumentation vorhanden");
  assert.equal(ONB.modernDetail("Noch kein Eintrag in know"), "Noch kein Eintrag im Bereich Wissen");
  assert.equal(ONB.modernDetail("3 überwachte Dienste in status"), "3 überwachte Dienste im Monitoring");
  assert.equal(ONB.modernDetail("Noch kein Vertrag im Service Desk"), "Noch kein Vertrag im Service Desk", "neue Texte bleiben");
  assert.equal(ONB.modernDetail("Datei in doku.js"), "Datei in doku.js", "Dateinamen bleiben");
  assert.equal(ONB.modernDetail(null), null);
});
