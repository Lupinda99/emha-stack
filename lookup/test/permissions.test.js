// Rechte-Katalog 2026-09-26 (Tiefe-Audit A6): lookup prüft Watchlist und Übernahme nach status
// gegen die Rollen aus settings — erlaubt, verboten, gesperrt, Admin immer.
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

test("Regeltabelle: Watchlist und status-Übernahme", () => {
  assert.deepEqual(rule("POST", "/api/watchlist"), ["lookup.watchlist"]);
  assert.deepEqual(rule("DELETE", "/api/watchlist/ab12"), ["lookup.watchlist"]);
  assert.deepEqual(rule("POST", "/api/watchlist/ab12/recheck"), ["lookup.watchlist"]);
  assert.deepEqual(rule("POST", "/api/watchlist/ab12/digest"), ["lookup.watchlist"]);
  assert.deepEqual(rule("PUT", "/api/watchlist/ab12/einstellung"), ["lookup.watchlist"], "auch künftige Watchlist-Routen");
  assert.deepEqual(rule("POST", "/api/watchlist/ab12/to-status"), ["lookup.nach-status"]);
  // L-1: Massenübernahme und Übernahme aus den Ergebnisreitern.
  assert.deepEqual(rule("POST", "/api/watchlist/to-status"), ["lookup.nach-status"]);
  assert.deepEqual(rule("POST", "/api/status-monitors"), ["lookup.nach-status"]);
  assert.deepEqual(rule("POST", "/api/status-monitors/bulk"), ["lookup.nach-status"]);
});

test("nur Watchlist-Routen ändern einen Bestand — die Prüfwerkzeuge bleiben offen", () => {
  for (const r of writeRoutes([path.join(__dirname, "..", "server.js")])) {
    const changesData = r.path.startsWith("/api/watchlist") || r.path.startsWith("/api/status-monitors");
    assert.equal(!!rule(r.method, r.path), changesData, `${r.method} ${r.path}`);
  }
});

test("erlaubt / verboten: nach status übernehmen ohne admins", async () => {
  fake.set("t.user", ["lookup.watchlist", "lookup.nach-status"]);
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/watchlist/x/to-status" })).passed, true);
  fake.set("azubi", ["lookup.watchlist"]);
  const r = await callMiddleware(mw, { method: "POST", path: "/api/watchlist/x/to-status", user: "azubi" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "lookup.nach-status");
});

test("gesperrt: settings nicht erreichbar → 503; Prüfwerkzeuge laufen weiter", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "DELETE", path: "/api/watchlist/x" })).status, 503);
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/dns" })).passed, true);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "POST", path: "/api/watchlist/x/to-status", groups: "admins" })).passed, true);
});
