// Kundenportal-Karte in der Kundenakte (Ausbau, Review 2026-09-24 "Zusätzlich"): Ein-/Ausschalten
// und der Zugriffsumfang je Ansprechpartner sind Administratorensache -- ein normaler Nutzer darf
// beides über die Oberflächen-Route nicht ändern, auch nicht durch einen direkten API-Aufruf.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-portal-ui-");
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let customer;
let contact;

test("Vorbereitung: Kunde mit einem Ansprechpartner", async () => {
  const c = await call("POST", "/api/customers", { body: { name: "Gruber Elektro GmbH" }, headers: AUTH });
  customer = c.data.customer;
  assert.equal(customer.portalEnabled, false);
  assert.equal(customer.portalEnabledAt, null);
  const k = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Frank Gruber" }, headers: AUTH });
  contact = k.data.contact;
});

test("ein normaler Nutzer kann das Kundenportal nicht einschalten (403), auch nicht direkt per API", async () => {
  const r = await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: 1 }, headers: USER });
  assert.equal(r.status, 403);
  const check = await call("GET", `/api/customers/${customer.id}`, { headers: AUTH });
  assert.equal(check.data.customer.portalEnabled, false, "die Ablehnung darf nichts gespeichert haben");
});

test("ein normaler Nutzer kann den Portalzugang eines Ansprechpartners nicht ändern (403)", async () => {
  const r = await call("PUT", `/api/contacts/${contact.id}`, { body: { portalAccess: "all" }, headers: USER });
  assert.equal(r.status, 403);
});

test("ein Administrator kann das Portal einschalten -- der Stichtag wird gesetzt und bleibt beim erneuten Umschalten stehen", async () => {
  const on = await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: 1 }, headers: AUTH });
  assert.equal(on.status, 200);
  assert.equal(on.data.customer.portalEnabled, true);
  const stichtag = on.data.customer.portalEnabledAt;
  assert.ok(Number.isFinite(stichtag));

  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: 0 }, headers: AUTH });
  const on2 = await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: 1 }, headers: AUTH });
  assert.equal(on2.data.customer.portalEnabledAt, stichtag, "der erste Stichtag bleibt beim erneuten Einschalten stehen");
});

test("ein Administrator kann den Portalzugang eines Ansprechpartners ändern", async () => {
  const r = await call("PUT", `/api/contacts/${contact.id}`, { body: { portalAccess: "own" }, headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.data.contact.portalAccess, "own");
});
