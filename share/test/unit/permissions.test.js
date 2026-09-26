// Rechte-Katalog 2026-09-26 (Tiefe-Audit A7): share prüft Anlegen, Löschen und Freigaben anderer
// gegen die Rollen aus settings — erlaubt, verboten, gesperrt, Admin immer.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { startFakeSettings, callMiddleware, writeRoutes } = require("./fake-settings");
const { RULES, guard, PERMS, mayManageForeign } = require("../../lib/permissions");

const mw = guard.middleware(RULES);
let fake;
before(async () => {
  fake = await startFakeSettings(PERMS);
});
after(() => fake.close());
beforeEach(() => fake.reset());

const rule = (method, p) => PERMS.ruleFor(RULES, method, p);

test("Regeltabelle: Aktion → Recht", () => {
  assert.deepEqual(rule("POST", "/api/shares"), ["share.anlegen"]);
  assert.deepEqual(rule("PATCH", "/api/shares/ab"), ["share.anlegen"]);
  assert.deepEqual(rule("POST", "/api/shares/ab/restore"), ["share.anlegen"]);
  assert.deepEqual(rule("PUT", "/api/shares/ab/uploads/u1"), ["share.anlegen"]);
  assert.deepEqual(rule("DELETE", "/api/shares/ab"), ["share.loeschen"]);
  assert.deepEqual(rule("DELETE", "/api/shares/ab/purge"), ["share.loeschen"]);
  assert.deepEqual(rule("DELETE", "/api/shares/ab/files/f1"), ["share.loeschen"]);
  assert.deepEqual(rule("DELETE", "/api/shares/ab/branding"), ["share.anlegen"], "Logo entfernen ist Ändern");
  assert.equal(rule("GET", "/api/shares"), null, "Liste filtert selbst (share.alle-sehen)");
});

test("jede ändernde Route der Mitarbeiter-API hat eine Regel", () => {
  const routes = writeRoutes([path.join(__dirname, "..", "..", "server.js")]);
  assert.ok(routes.length >= 10);
  for (const r of routes) assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
});

test("erlaubt / verboten / fremde Freigaben", async () => {
  fake.set("t.user", ["share.anlegen", "share.loeschen"]);
  const own = await callMiddleware(mw, { method: "DELETE", path: "/api/shares/ab" });
  assert.equal(own.passed, true);
  assert.equal(mayManageForeign(own.req), false, "fremde nur mit share.fremde-verwalten");
  fake.set("lead", ["share.loeschen", "share.fremde-verwalten"]);
  const lead = await callMiddleware(mw, { method: "DELETE", path: "/api/shares/ab", user: "lead" });
  assert.equal(mayManageForeign(lead.req), true);
  fake.set("azubi", ["share.alle-sehen"]);
  const no = await callMiddleware(mw, { method: "POST", path: "/api/shares", user: "azubi" });
  assert.equal(no.status, 403);
  assert.equal(no.body.permission, "share.anlegen");
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/shares" })).status, 503);
});

test("Admin darf alles und verwaltet fremde Freigaben, auch ohne settings", async () => {
  fake.down();
  const r = await callMiddleware(mw, { method: "DELETE", path: "/api/shares/ab/purge", groups: "admins" });
  assert.equal(r.passed, true);
  assert.equal(mayManageForeign(r.req), true);
});
