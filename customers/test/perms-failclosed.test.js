// Tiefe-Audit A4 (settings, Befund 1): Ist settings nicht erreichbar und gibt es keine zuletzt
// bekannte Rolle, ist Ändern gesperrt (503 mit Klartext) -- nie der Rückfall auf Standardrechte.
// Lesen bleibt möglich, Administratoren sind nicht betroffen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-perms-failclosed-");
require("@emha/stack-core/service-auth-testkit").on("customers", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:9"; // nichts lauscht dort: settings "ausgefallen"
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  require("@emha/stack-core/service-auth-testkit").on("customers", "settings"); // Grundzustand der Datei wiederherstellen
});

test("settings ausgefallen: Nutzer ohne bekannte Rolle kann lesen, aber nichts ändern (503, Klartext)", async () => {
  const created = await call("POST", "/api/customers", { body: { name: "Failclosed GmbH" }, headers: AUTH });
  assert.equal(created.status, 201, "Administratoren sind nicht betroffen");
  const list = await call("GET", "/api/customers", { headers: USER });
  assert.equal(list.status, 200, "Lesen bleibt möglich");
  const put = await call("PUT", `/api/customers/${created.data.customer.id}`, { body: { city: "Ulm" }, headers: USER });
  assert.equal(put.status, 503);
  assert.match(put.data.error, /Rechteverwaltung/);
  const add = await call("POST", "/api/customers", { body: { name: "Soll nicht entstehen" }, headers: USER });
  assert.equal(add.status, 503);
});
