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
  assert.deepEqual(counts, { geraete: 2, tickets: null, alarme: 1 });
});

test("computeTabCounts: kein Ergebnis → 0 statt eines Absturzes", async () => {
  const pool = fakePool([[/FROM general_devices/, []]]);
  const counts = await computeTabCounts(pool, 7);
  assert.deepEqual(counts, { geraete: 0, tickets: null, alarme: 0 });
});

test("register(): GET /api/customers/:id/tab-counts liefert die Zähler als JSON", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ geraete: 5, alarme: 0 }]]]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "3" } }, res);
  assert.deepEqual(res.body, { geraete: 5, tickets: null, alarme: 0 });
});

test("register(): DB-Fehler → 500 statt eines Absturzes", async () => {
  const pool = { query: async () => { throw new Error("down"); } };
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/tab-counts"]({ params: { id: "3" } }, res);
  assert.equal(res.statusCode, 500);
});
