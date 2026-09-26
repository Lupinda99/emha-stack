// Rechte-Katalog 2026-09-26 (Tiefe-Audit A6 Paket 3): status prüft jede Aktion gegen die Rollen
// aus settings statt nur Gruppe admins — erlaubt, verboten, gesperrt, Admin immer.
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
  for (const a of ["ack", "unack", "assign", "escalate", "link-ticket"]) assert.deepEqual(rule("POST", `/api/monitors/3/${a}`), ["status.quittieren"], a);
  assert.deepEqual(rule("POST", "/api/monitors"), ["status.monitore"]);
  assert.deepEqual(rule("POST", "/api/monitors/preview-test"), ["status.monitore"]);
  assert.deepEqual(rule("PUT", "/api/monitors/3"), ["status.monitore"]);
  assert.deepEqual(rule("GET", "/api/monitors/3/heartbeat-url"), ["status.monitore"]);
  assert.deepEqual(rule("POST", "/api/maintenance"), ["status.wartung"]);
  assert.deepEqual(rule("POST", "/api/incidents/manual/4/updates"), ["status.wartung"]);
  assert.deepEqual(rule("POST", "/api/alert-channels/2/test"), ["status.alarmregeln"]);
  assert.deepEqual(rule("GET", "/api/alert-log"), ["status.alarmregeln"]);
  assert.deepEqual(rule("DELETE", "/api/public-pages/2"), ["status.statusseiten"]);
  assert.deepEqual(rule("POST", "/api/customers"), ["status.monitore", "customers.anlegen"]);
  assert.equal(rule("GET", "/api/monitors"), null, "Lesen bleibt offen");
  assert.equal(rule("GET", "/api/public/abc"), null, "öffentliche Statusseite unberührt");
});

test("jede ändernde Route hat eine Regel", () => {
  const routes = writeRoutes([path.join(__dirname, "..", "server.js")]);
  assert.ok(routes.length > 20);
  for (const r of routes) assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
});

test("Techniker ohne admins darf quittieren, aber keine Monitore anlegen", async () => {
  fake.set("t.user", ["status.quittieren"]);
  const ok = await callMiddleware(mw, { method: "POST", path: "/api/monitors/3/ack" });
  assert.equal(ok.passed, true);
  assert.deepEqual(ok.req.permGranted, ["status.quittieren"], "requireAdmin lässt damit durch");
  const no = await callMiddleware(mw, { method: "POST", path: "/api/monitors" });
  assert.equal(no.status, 403);
  assert.equal(no.body.permission, "status.monitore");
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  const r = await callMiddleware(mw, { method: "POST", path: "/api/monitors/3/ack" });
  assert.equal(r.status, 503);
  assert.equal(r.body.locked, true);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "DELETE", path: "/api/public-pages/2", groups: "admins" })).passed, true);
});
