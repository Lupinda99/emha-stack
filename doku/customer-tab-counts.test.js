"use strict";
// customer-tab-counts.js — Zähler für die Reiter der Kundenseite (Task 2, Navigations-Umbau
// Welle 1). Ohne echten Pool/HTTP: ein Pool-Double schreibt nur die Abfragen mit, die Route wird
// aus einem Fake-`app` direkt mit Mock-req/res aufgerufen — dasselbe Muster wie
// device-file-routes.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { register, computeTabCounts } = require("./customer-tab-counts");

function fakePool(rowsByPattern) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) {
        if (pattern.test(sql)) return { rows };
      }
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}
function fakeApp() {
  const routes = { get: {} };
  return { routes, get(path, handler) { routes.get[path] = handler; } };
}
function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

test("computeTabCounts: Kunde mit 2 Geräten + 1 offenem Alarm → tickets bleibt null (kein App-Aufruf vorhanden)", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ geraete: 2, alarme: 1 }]]]);
  const counts = await computeTabCounts(pool, 7);
  assert.deepEqual(counts, { geraete: 2, tickets: null, alarme: 1, agenten: 0 });
});

test("computeTabCounts: kein Ergebnis → 0 statt eines Absturzes", async () => {
  const pool = fakePool([[/FROM general_devices/, []]]);
  const counts = await computeTabCounts(pool, 7);
  assert.deepEqual(counts, { geraete: 0, tickets: null, alarme: 0, agenten: 0 });
});

test("register(): GET /api/customers/:id/tab-counts liefert die Zähler als JSON", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ geraete: 5, alarme: 0 }]]]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "3" } }, res);
  assert.deepEqual(res.body, { geraete: 5, tickets: null, alarme: 0, agenten: 0 });
});

test("register(): DB-Fehler → 500 statt eines Absturzes", async () => {
  const pool = { query: async () => { throw new Error("down"); } };
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "3" } }, res);
  assert.equal(res.statusCode, 500);
});

// Fix-Runde 1 (I2): alarme bleibt null ohne rmm.view — die Alarme-Route selbst verlangt das Recht
// (rmm-routes.js), der Zähler darf die Zahl nicht ohne Prüfung verraten (AP-9).
test("computeTabCounts: ohne canSeeAlarme bleibt alarme null, geraete unverändert", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ geraete: 2, alarme: 1 }]]]);
  const counts = await computeTabCounts(pool, 7, { canSeeAlarme: false });
  assert.deepEqual(counts, { geraete: 2, tickets: null, alarme: null, agenten: null });
});

test("register(): hasPermission(req, 'rmm.view') entscheidet, ob alarme geliefert wird", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ geraete: 5, alarme: 3 }]]]);
  const app = fakeApp();
  const calls = [];
  const hasPermission = (req, perm) => { calls.push(perm); return req.params.id === "3"; };
  register(app, { pool, hasPermission });
  const withRight = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "3" } }, withRight);
  assert.equal(withRight.body.alarme, 3);
  const withoutRight = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "9" } }, withoutRight);
  assert.equal(withoutRight.body.alarme, null);
  assert.deepEqual(calls, ["rmm.view", "rmm.view"]);
});

// Abschluss-Fixrunde (Review Welle 1 M7): Zähler passt zur Liste, unbekannter Kunde → 404.
test("computeTabCounts: Geräte = Doku-Geräte + Schrankgeräte ohne Datensatz + Agenten ohne Gerät", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ found: true, geraete: 2, schrank: 3, nur_agent: 1, alarme: 0, agenten: 4 }]]]);
  // agenten: daran entscheidet die Kundenseite, ob sie die RMM-Reiter zeigt (dokuNav.visibleCustomerTabs) – gesperrte zählen nicht.
  assert.deepEqual(await computeTabCounts(pool, 7), { geraete: 6, tickets: null, alarme: 0, agenten: 4 });
  assert.equal((pool.calls[0].sql.match(/status NOT IN \('revoked', 'disabled'\)/g) || []).length, 2, "Agenten ohne Gerät und Agenten gesamt");
  // ohne rmm.view keine Agentenzeilen (die Liste zeigt dann auch keine).
  const pool2 = fakePool([[/FROM general_devices/, [{ found: true, geraete: 2, schrank: 3 }]]]);
  assert.deepEqual(await computeTabCounts(pool2, 7, { canSeeAlarme: false }), { geraete: 5, tickets: null, alarme: null, agenten: null });
  assert.doesNotMatch(pool2.calls[0].sql, /rmm_agents/);
});
test("register(): unbekannter oder gelöschter Kunde → 404", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ found: false, geraete: 0, schrank: 0, alarme: 0 }]]]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "99" } }, res);
  assert.equal(res.statusCode, 404);
});
