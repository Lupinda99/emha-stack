// Rechte-Katalog 2026-09-26 (Tiefe-Audit A5 R5): runbooks prüft jede Aktion gegen die Rollen aus
// settings — erlaubt, verboten, gesperrt (settings nicht erreichbar), Admin immer.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { startFakeSettings, callMiddleware, writeRoutes } = require("./fake-settings");
const { RULES, guard, PERMS, mayChangeCompleted } = require("../lib/permissions");

const mw = guard.middleware(RULES);
let fake;
before(async () => {
  fake = await startFakeSettings(PERMS);
});
after(() => fake.close());
beforeEach(() => fake.reset());

const rule = (method, p) => PERMS.ruleFor(RULES, method, p);

test("Regeltabelle: Aktion → Recht", () => {
  assert.deepEqual(rule("POST", "/api/runs"), ["runbooks.ausfuehren"]);
  assert.deepEqual(rule("PATCH", "/api/runs/5/steps/9"), ["runbooks.ausfuehren"]);
  // Re-Audit R3 R-R1: Portal-Freigabe braucht ein eigenes Recht.
  assert.deepEqual(rule("PATCH", "/api/runs/5/portal"), ["runbooks.portal"]);
  assert.deepEqual(rule("POST", "/api/templates"), ["runbooks.vorlagen"]);
  assert.deepEqual(rule("POST", "/api/templates/3/duplicate"), ["runbooks.vorlagen"]);
  assert.deepEqual(rule("PATCH", "/api/templates/3/archive"), ["runbooks.vorlagen"]);
  assert.deepEqual(rule("POST", "/api/templates/3/schedules"), ["runbooks.automatik"]);
  assert.deepEqual(rule("DELETE", "/api/schedules/4"), ["runbooks.automatik"]);
  assert.deepEqual(rule("PATCH", "/api/rules/4"), ["runbooks.automatik"]);
  assert.deepEqual(rule("POST", "/api/customer-rules"), ["runbooks.automatik"]);
  assert.deepEqual(rule("PATCH", "/api/customer-rules/4"), ["runbooks.automatik"]);
  assert.deepEqual(rule("DELETE", "/api/customer-rules/4"), ["runbooks.automatik"]);
  assert.deepEqual(rule("GET", "/api/audit-log"), ["runbooks.protokoll"]);
  assert.deepEqual(rule("POST", "/api/customers"), ["customers.anlegen"]);
  assert.deepEqual(rule("DELETE", "/api/customers/2"), ["customers.deaktivieren"]);
  assert.equal(rule("GET", "/api/runs"), null, "Lesen bleibt offen");
});

test("jede ändernde Route hat eine Regel (Durchlauf löschen bleibt Admins vorbehalten)", () => {
  const OPEN = new Set(["DELETE /api/runs/x1"]);
  for (const r of writeRoutes([path.join(__dirname, "..", "server.js")])) {
    if (OPEN.has(`${r.method} ${r.path}`)) continue;
    assert.ok(rule(r.method, r.path)?.length, `${r.method} ${r.path} ohne Recht`);
  }
});

test("erlaubt / verboten: Vorlagen bearbeiten", async () => {
  fake.set("t.user", ["runbooks.vorlagen"]);
  assert.equal((await callMiddleware(mw, { method: "PUT", path: "/api/templates/1" })).passed, true);
  fake.set("azubi", ["runbooks.ausfuehren"]);
  const r = await callMiddleware(mw, { method: "PUT", path: "/api/templates/1", user: "azubi" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "runbooks.vorlagen");
});

test("R-R1: Ausführender ohne runbooks.portal darf nicht im Kundenportal freigeben", async () => {
  fake.set("azubi", ["runbooks.ausfuehren"]);
  const r = await callMiddleware(mw, { method: "PATCH", path: "/api/runs/5/portal", user: "azubi" });
  assert.equal(r.status, 403);
  assert.equal(r.body.permission, "runbooks.portal");
  fake.set("teamleitung", ["runbooks.ausfuehren", "runbooks.portal"]);
  assert.equal((await callMiddleware(mw, { method: "PATCH", path: "/api/runs/5/portal", user: "teamleitung" })).passed, true);
});

test("gesperrt: settings nicht erreichbar → 503", async () => {
  fake.down();
  const r = await callMiddleware(mw, { method: "POST", path: "/api/runs" });
  assert.equal(r.status, 503);
  assert.equal(r.body.locked, true);
});

test("Admin darf alles, auch ohne settings", async () => {
  fake.down();
  assert.equal((await callMiddleware(mw, { method: "GET", path: "/api/audit-log", groups: "admins" })).passed, true);
});

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

test("abgeschlossener Durchlauf: ändern nur mit „Nachweis zurücksetzen“", async () => {
  fake.set("azubi", ["runbooks.ausfuehren"]);
  fake.set("t.user", ["runbooks.ausfuehren", "runbooks.nachweis-zuruecksetzen"]);
  const azubi = await callMiddleware(mw, { method: "PATCH", path: "/api/runs/1", user: "azubi" });
  assert.equal(azubi.passed, true, "offene Durchläufe darf die Rolle bearbeiten");
  const res = fakeRes();
  assert.equal(mayChangeCompleted(azubi.req, res, { status: "in_arbeit" }), true);
  assert.equal(mayChangeCompleted(azubi.req, res, { status: "erledigt" }), false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.permission, "runbooks.nachweis-zuruecksetzen");
  const tech = await callMiddleware(mw, { method: "PATCH", path: "/api/runs/1" });
  assert.equal(mayChangeCompleted(tech.req, fakeRes(), { status: "erledigt" }), true);
});
