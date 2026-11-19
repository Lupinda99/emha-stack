// Einstellungen und Tags: seit 2026-09-23 gepflegt aus den zentralen Einstellungen (settings,
// Reiter „Werkzeuge") über /api/internal/*; die Oberflächenrouten unter /api/* ändern nur admins.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, USER } = require("./helper");

setup("customers-settings-");
const { createApp } = require("../server");

let server;
let base = "";
const call = caller(() => base);
// So ruft settings: nur das Kundenstamm-Geheimnis, dazu der echte Nutzer und die Herkunft.
const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "customers", { "X-Actor": "m.haeberle", "X-Origin-App": "settings" }); // Dienst-Token (vf-w3b-auth)

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Oberfläche: ändern von Einstellungen und Tags nur für Administratoren, lesen für alle", async () => {
  assert.equal((await call("GET", "/api/settings", { headers: USER })).status, 200);
  assert.equal((await call("GET", "/api/tags", { headers: USER })).status, 200);
  assert.equal((await call("PUT", "/api/settings", { headers: USER, body: { trashDays: 60 } })).status, 403);
  assert.equal((await call("POST", "/api/tags", { headers: USER, body: { name: "X" } })).status, 403);
  assert.equal((await call("PUT", "/api/tags/X", { headers: USER, body: { name: "Y" } })).status, 403);
  assert.equal((await call("DELETE", "/api/tags/X", { headers: USER })).status, 403);
});

test("intern: ohne Geheimnis kein Zugriff", async () => {
  assert.equal((await call("GET", "/api/internal/settings", { headers: {} })).status, 401);
  assert.equal((await call("PUT", "/api/internal/settings", { headers: { "X-Internal-Auth": "falsch" }, body: { trashDays: 60 } })).status, 401);
});

test("intern: Einstellungen lesen liefert Grenzen und Tag-Farben", async () => {
  const r = await call("GET", "/api/internal/settings", { headers: SETTINGS });
  assert.equal(r.status, 200);
  assert.equal(r.data.numberPrefix, "K-");
  assert.equal(r.data.trashDays, 30);
  assert.ok(r.data.trashDaysMin < r.data.trashDaysMax);
  assert.ok(Array.isArray(r.data.tagColors) && r.data.tagColors.includes("grau"));
});

test("intern: ungültiges Feld lässt auch das gültige ungespeichert", async () => {
  const r = await call("PUT", "/api/internal/settings", { headers: SETTINGS, body: { numberPrefix: "KD-", trashDays: 3 } });
  assert.equal(r.status, 400);
  assert.equal((await call("GET", "/api/internal/settings", { headers: SETTINGS })).data.numberPrefix, "K-");
});

test("intern: Änderung landet im Protokoll mit dem echten Nutzer als Akteur", async () => {
  const r = await call("PUT", "/api/internal/settings", { headers: SETTINGS, body: { numberPrefix: "KD-", trashDays: 45 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.numberPrefix, "KD-");
  assert.equal(r.data.trashDays, 45);
  assert.match(r.data.nextNumberExample, /^KD-\d+$/);
  const changes = (await call("GET", "/api/changes")).data.changes;
  const prefix = changes.find((c) => c.summary.includes("Nummernkreis-Präfix auf „KD-“"));
  assert.ok(prefix);
  assert.equal(prefix.actor, "m.haeberle");
  assert.equal(prefix.app, "settings");
  assert.ok(changes.some((c) => c.summary === "Papierkorb-Frist auf 45 Tage gesetzt" && c.actor === "m.haeberle"));
});

test("intern: Tags anlegen, umbenennen (auch am Kunden), löschen", async () => {
  const created = await call("POST", "/api/internal/tags", { headers: SETTINGS, body: { name: "Wartung", color: "gruen" } });
  assert.equal(created.status, 201);
  assert.equal((await call("POST", "/api/internal/tags", { headers: SETTINGS, body: { name: "wartung" } })).status, 409);
  assert.equal((await call("POST", "/api/internal/tags", { headers: SETTINGS, body: { name: "a,b" } })).status, 400);

  const kunde = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", tags: ["Wartung"] } })).data.customer;
  const list = (await call("GET", "/api/internal/tags", { headers: SETTINGS })).data.tags;
  assert.equal(list.find((t) => t.name === "Wartung").count, 1);

  assert.equal((await call("PUT", "/api/internal/tags/Wartung", { headers: SETTINGS, body: { name: "Wartungsvertrag" } })).status, 200);
  const akte = (await call("GET", `/api/customers/${kunde.id}`)).data;
  assert.deepEqual(akte.customer.tags, ["Wartungsvertrag"]);
  assert.ok(akte.changes.some((c) => c.summary.includes("heißt jetzt") && c.actor === "m.haeberle" && c.app === "settings"));

  assert.equal((await call("DELETE", "/api/internal/tags/Wartungsvertrag", { headers: SETTINGS })).status, 200);
  assert.equal((await call("DELETE", "/api/internal/tags/Wartungsvertrag", { headers: SETTINGS })).status, 404);
  assert.deepEqual((await call("GET", `/api/customers/${kunde.id}`)).data.customer.tags, []);
});
