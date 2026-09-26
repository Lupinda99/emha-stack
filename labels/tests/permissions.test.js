// Rechte-Katalog (Re-Audit R4, Paket labels-1, Nutzerbefund: labels kannte bisher nur App-Zugang/
// Admin). Erlaubt, verboten, gesperrt, Admin immer — wie go/share/pass.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { startFakeSettings, callMiddleware, writeRoutes } = require("./fake-settings");
const { RULES, guard, PERMS } = require("../lib/permissions");

const mw = guard.middleware(RULES);
let fake;
before(async () => {
  fake = await startFakeSettings(PERMS);
});
after(() => fake.close());
beforeEach(() => fake.reset());

const rule = (method, p) => PERMS.ruleFor(RULES, method, p);

test("Regeltabelle: Aktion → Recht", () => {
  assert.deepEqual(rule("POST", "/api/labels/pdf"), ["labels.drucken"]);
  assert.deepEqual(rule("POST", "/api/labels/export"), ["labels.drucken"]);
  assert.deepEqual(rule("POST", "/api/labels/patch-pdf"), ["labels.drucken"]);
  assert.deepEqual(rule("POST", "/api/labels/parse-csv"), ["labels.drucken"]);
  assert.deepEqual(rule("POST", "/api/labels/templates"), ["labels.vorlagen"]);
  assert.deepEqual(rule("DELETE", "/api/labels/templates/abc-123"), ["labels.vorlagen"]);
  assert.deepEqual(rule("POST", "/api/labels/templates/abc-123/duplicate"), ["labels.vorlagen"]);
  assert.deepEqual(rule("POST", "/api/labels/templates/import"), ["labels.vorlagen"]);
  // Review-Nachbesserung: Druckprotokoll zeigt Kunde/Techniker/Zeit vergangener Druckaufträge --
  // dasselbe Recht wie die Vorlagenpflege (Verwaltung/Einblick), kein eigener dritter Katalogeintrag.
  assert.deepEqual(rule("GET", "/api/labels/print-log"), ["labels.vorlagen"]);
  assert.equal(rule("GET", "/api/labels/templates"), null, "Lesen bleibt offen");
  assert.equal(rule("GET", "/api/labels/calibration.pdf"), null, "Kalibrierseite bleibt offen");
  assert.equal(rule("GET", "/api/customers"), null);
});

test("jede ändernde Route hat eine Regel", () => {
  const file = path.join(__dirname, "..", "server.js");
  const routes = writeRoutes([file]);
  assert.ok(routes.length >= 8, `Routen gefunden: ${routes.length}`);
  for (const r of routes) assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
});

test("Drucken/Erzeugen: Recht statt fester Gruppe admins", async () => {
  fake.set("t.user", ["labels.drucken"]);
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/labels/pdf" })).passed, true);
  fake.set("azubi", []);
  const r = await callMiddleware(mw, { method: "POST", path: "/api/labels/pdf", user: "azubi" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "labels.drucken");
});

test("Vorlagen: eigenes Recht, unabhängig vom Drucken-Recht", async () => {
  fake.set("drucker", ["labels.drucken"]);
  const r = await callMiddleware(mw, { method: "POST", path: "/api/labels/templates", user: "drucker" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "labels.vorlagen");
  fake.set("vorlagenpfleger", ["labels.vorlagen"]);
  assert.equal((await callMiddleware(mw, { method: "DELETE", path: "/api/labels/templates/abc-123", user: "vorlagenpfleger" })).passed, true);
});

test("Druckprotokoll: braucht labels.vorlagen, wie die Vorlagenpflege", async () => {
  fake.set("drucker", ["labels.drucken"]);
  const denied = await callMiddleware(mw, { method: "GET", path: "/api/labels/print-log", user: "drucker" });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.permission, "labels.vorlagen");
  fake.set("vorlagenpfleger", ["labels.vorlagen"]);
  assert.equal((await callMiddleware(mw, { method: "GET", path: "/api/labels/print-log", user: "vorlagenpfleger" })).passed, true);
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/labels/pdf" })).status, 503);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/labels/templates/import", groups: "admins" })).passed, true);
});
