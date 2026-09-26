// Rechte-Katalog 2026-09-26 (Tiefe-Audit A6): go prüft Links, Statistiken und Einstellungen gegen
// die Rollen aus settings — erlaubt, verboten, gesperrt, Admin immer.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { startFakeSettings, callMiddleware, writeRoutes } = require("./fake-settings");
const { RULES, guard, PERMS } = require("../../lib/permissions");

const mw = guard.middleware(RULES);
let fake;
before(async () => {
  fake = await startFakeSettings(PERMS);
});
after(() => fake.close());
beforeEach(() => fake.reset());

const rule = (method, p) => PERMS.ruleFor(RULES, method, p);

test("Regeltabelle: Aktion → Recht", () => {
  assert.deepEqual(rule("PUT", "/api/settings"), ["go.einstellungen"]);
  assert.deepEqual(rule("POST", "/api/links"), ["go.links"]);
  assert.deepEqual(rule("PATCH", "/api/links/12"), ["go.links"]);
  assert.deepEqual(rule("POST", "/api/mailings/3/recipients"), ["go.links"]);
  assert.deepEqual(rule("DELETE", "/api/campaigns/3"), ["go.links"]);
  assert.deepEqual(rule("GET", "/api/hits.csv"), ["go.statistiken"]);
  assert.deepEqual(rule("GET", "/api/stats/overview"), ["go.statistiken"]);
  assert.deepEqual(rule("GET", "/api/live"), ["go.statistiken"]);
  assert.deepEqual(rule("GET", "/api/mailings/3/recipients"), ["go.statistiken"]);
  assert.deepEqual(rule("GET", "/api/mailings/3/recipient/9"), ["go.statistiken"]);
  assert.deepEqual(rule("POST", "/api/mailings/3/recipients"), ["go.links"], "Empfänger hinzufügen ist Pflege");
  assert.deepEqual(rule("POST", "/api/beacon"), [], "öffentlich");
  assert.deepEqual(rule("POST", "/api/hits/tok/gps"), [], "öffentlich");
  assert.equal(rule("GET", "/api/links"), null, "Liste bleibt offen");
});

test("jede ändernde Route der Oberfläche hat eine Regel", () => {
  const dir = path.join(__dirname, "..", "..", "routes");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "public.js" && f !== "internal.js").map((f) => path.join(dir, f));
  const routes = writeRoutes(files);
  assert.ok(routes.length > 20);
  for (const r of routes) assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
});

test("Einstellungen: Recht statt fester Gruppe admins", async () => {
  fake.set("t.user", ["go.links", "go.einstellungen"]);
  assert.equal((await callMiddleware(mw, { method: "PUT", path: "/api/settings" })).passed, true);
  fake.set("vertrieb", ["go.links"]);
  const r = await callMiddleware(mw, { method: "PUT", path: "/api/settings", user: "vertrieb" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "go.einstellungen");
  assert.equal((await callMiddleware(mw, { method: "GET", path: "/api/hits.csv", user: "vertrieb" })).status, 403);
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/links" })).status, 503);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "PUT", path: "/api/settings", groups: "admins" })).passed, true);
});
