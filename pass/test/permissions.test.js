// Rechte-Katalog 2026-09-26 (Tiefe-Audit A7): pass prüft Einmal-Links anlegen und widerrufen gegen
// die Rollen aus settings — erlaubt, verboten, gesperrt, Admin immer.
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

test("Regeltabelle und Abdeckung", () => {
  assert.deepEqual(rule("POST", "/api/secrets"), ["pass.anlegen"]);
  assert.deepEqual(rule("DELETE", "/api/secrets/abc"), ["pass.loeschen"]);
  assert.equal(rule("GET", "/api/hibp/ABCDE"), null, "Prüfer bleibt offen");
  for (const r of writeRoutes([path.join(__dirname, "..", "server.js")])) assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path}`);
});

test("erlaubt / verboten", async () => {
  fake.set("t.user", ["pass.anlegen"]);
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/secrets" })).passed, true);
  const r = await callMiddleware(mw, { method: "DELETE", path: "/api/secrets/abc" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "pass.loeschen");
});

test("alle sehen und fremde widerrufen sind eigene Rechte", async () => {
  fake.set("lead", ["pass.alle-sehen", "pass.fremde-verwalten"]);
  const req = { header: (n) => ({ "x-authentik-username": "lead", "x-authentik-groups": "" })[n.toLowerCase()] };
  assert.equal(await guard.has(req, "pass.alle-sehen"), true);
  assert.equal(await guard.has(req, "pass.fremde-verwalten"), true);
  const std = { header: (n) => ({ "x-authentik-username": "neu", "x-authentik-groups": "" })[n.toLowerCase()] };
  assert.equal(await guard.has(std, "pass.alle-sehen"), false, "ohne Rolle: nur eigene Links (wie vorher)");
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/secrets" })).status, 503);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "DELETE", path: "/api/secrets/abc", groups: "admins" })).passed, true);
});
