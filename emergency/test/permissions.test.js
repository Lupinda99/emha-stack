// Rechte-Katalog 2026-09-26 (Tiefe-Audit A5 E7): emergency prüft jede Aktion gegen die Rollen aus
// settings — erlaubt, verboten, gesperrt (settings nicht erreichbar), Admin immer. Freigeben ist
// ein eigenes Recht.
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
  assert.deepEqual(rule("POST", "/api/customers/4/contacts"), ["emergency.bearbeiten"]);
  assert.deepEqual(rule("PATCH", "/api/customers/4/scenarios/order"), ["emergency.bearbeiten"]);
  assert.deepEqual(rule("POST", "/api/customers/4/doku-import/apply"), ["emergency.bearbeiten"]);
  assert.deepEqual(rule("POST", "/api/customers/4/releases"), ["emergency.freigeben"]);
  assert.deepEqual(rule("GET", "/api/customers/4/handbook.pdf"), ["emergency.exportieren"]);
  assert.deepEqual(rule("GET", "/api/customers/4/handbook"), ["emergency.exportieren"]);
  assert.deepEqual(rule("GET", "/api/customers/4/releases/2/handbook.pdf"), ["emergency.exportieren"]);
  assert.equal(rule("GET", "/api/customers/4/releases/2"), null, "eine Fassung ansehen bleibt offen");
  assert.deepEqual(rule("POST", "/api/customers"), ["emergency.bearbeiten", "customers.anlegen"]);
  assert.deepEqual(rule("DELETE", "/api/customers/4"), [], "Löschen regelt requireAdmin");
});

test("jede ändernde Route hat eine Regel (Kunde löschen: Admins)", () => {
  const OPEN = new Set(["DELETE /api/customers/x1"]);
  for (const r of writeRoutes([path.join(__dirname, "..", "server.js")])) {
    if (OPEN.has(`${r.method} ${r.path}`)) continue;
    assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
  }
});

test("Bearbeiten ohne Freigeben: bearbeiten erlaubt, freigeben verboten", async () => {
  fake.set("t.user", ["emergency.bearbeiten"]);
  assert.equal((await callMiddleware(mw, { method: "PUT", path: "/api/customers/4/systems/2" })).passed, true);
  const r = await callMiddleware(mw, { method: "POST", path: "/api/customers/4/releases" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "emergency.freigeben");
});

test("Kunde anlegen braucht zusätzlich das Kundenstamm-Recht", async () => {
  fake.set("t.user", ["emergency.bearbeiten"]);
  const r = await callMiddleware(mw, { method: "POST", path: "/api/customers" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "customers.anlegen");
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  const r = await callMiddleware(mw, { method: "GET", path: "/api/customers/4/handbook.pdf" });
  assert.equal(r.status, 503);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/customers/4/releases", groups: "admins" })).passed, true);
});
