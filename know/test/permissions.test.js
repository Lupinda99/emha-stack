// Rechte-Katalog 2026-09-26 (Tiefe-Audit A5 K3): know prüft jede Aktion gegen die Rollen aus
// settings — erlaubt, verboten, gesperrt (settings nicht erreichbar), Admin immer.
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
  assert.deepEqual(rule("GET", "/api/entries"), ["know.lesen"]);
  assert.deepEqual(rule("GET", "/api/export.csv"), ["know.lesen", "know.exportieren"]);
  assert.deepEqual(rule("POST", "/api/entries"), ["know.schreiben"]);
  assert.deepEqual(rule("PATCH", "/api/entries/7"), ["know.schreiben"]);
  assert.deepEqual(rule("POST", "/api/import/commit"), ["know.schreiben"]);
  assert.deepEqual(rule("DELETE", "/api/entries/7"), ["know.loeschen"]);
  assert.deepEqual(rule("DELETE", "/api/attachments/3"), ["know.anhaenge-loeschen"]);
  assert.deepEqual(rule("POST", "/api/entries/7/share"), ["know.freigeben"]);
  // Re-Audit R3 K-R1: Portal-Freigabe mit eigenem Recht; Bearbeiten/Wiederherstellen nur Arbeitsstand.
  assert.deepEqual(rule("PATCH", "/api/entries/7/portal"), ["know.portal"]);
  assert.deepEqual(rule("PATCH", "/api/attachments/3/portal"), ["know.portal"]);
  assert.deepEqual(rule("PUT", "/api/handbuch/kapitel/kunden-portal/portal"), ["know.portal"]);
  assert.deepEqual(rule("POST", "/api/entries/7/versions/2/restore"), ["know.schreiben"]);
  assert.deepEqual(rule("DELETE", "/api/entries/7/share/2"), ["know.lesen"], "Widerrufen nimmt nur Zugriff weg");
  assert.deepEqual(rule("POST", "/api/portal/sections"), ["know.lesen"]);
  assert.deepEqual(rule("GET", "/api/me"), [], "offen");
  assert.deepEqual(rule("GET", "/api/handbuch/kapitel/x"), [], "Handbuch offen");
  assert.deepEqual(rule("DELETE", "/API/Entries/7/"), ["know.loeschen"], "Groß-/Kleinschreibung und Schrägstrich wie Express");
});

test("jede ändernde Route hat eine Regel (Auffangregel „know.schreiben“)", () => {
  const routes = writeRoutes([path.join(__dirname, "..", "server.js")]);
  assert.ok(routes.length > 20);
  for (const r of routes) assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
});

test("erlaubt: Rolle mit dem Recht darf löschen", async () => {
  fake.set("t.user", ["know.lesen", "know.loeschen"]);
  const r = await callMiddleware(mw, { method: "DELETE", path: "/api/entries/7" });
  assert.equal(r.passed, true);
  assert.deepEqual(r.req.permGranted, ["know.loeschen"]);
});

test("verboten: Rolle ohne das Recht → 403 mit Klartext", async () => {
  fake.set("t.user", ["know.lesen"]);
  const r = await callMiddleware(mw, { method: "GET", path: "/api/export.csv" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "know.exportieren");
  assert.match(r.body.error, /Alle Einträge exportieren/);
  const w = await callMiddleware(mw, { method: "POST", path: "/api/entries" });
  assert.equal(w.status, 403);
});

test("gesperrt: settings nicht erreichbar → 503, auch fürs Lesen (fail-closed)", async () => {
  fake.down();
  const r = await callMiddleware(mw, { method: "GET", path: "/api/entries" });
  assert.equal(r.status, 503);
  assert.equal(r.body.locked, true);
  const open = await callMiddleware(mw, { method: "GET", path: "/api/handbuch" });
  assert.equal(open.passed, true, "Handbuch bleibt lesbar");
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  const r = await callMiddleware(mw, { method: "DELETE", path: "/api/attachments/1", groups: "tool-know|admins" });
  assert.equal(r.passed, true);
});

test("summary für /api/me: Rechte und gesperrter Zustand", async () => {
  fake.set("t.user", ["know.lesen"]);
  const req = { header: (n) => ({ "x-authentik-username": "t.user", "x-authentik-groups": "" })[n.toLowerCase()] };
  const s = await guard.summary(req);
  assert.deepEqual(s.permissions, ["know.lesen"]);
  assert.equal(s.permsLocked, false);
});
