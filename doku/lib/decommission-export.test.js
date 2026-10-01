// „Kunde abbauen" ↔ Export-Paket (Paket P13 on-offboarding): Abfrage beim Kundenstamm, Export-
// Schritt automatisch erledigt bei Paket < 7 Tage, Ereignis customer.offboarded (gemockter Versand).
// Ohne node_modules, ohne Datenbank.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const X = require("./decommission-export");

const C = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const ENV = { CUSTOMERS_URL: "http://customers.test:3000", CUSTOMERS_INTERNAL_SECRET: "geheim" };
const NOW = Date.parse("2026-10-01T12:00:00Z");
const DAY = 24 * 3600 * 1000;

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = await handler(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status || 200, headers: { "content-type": "application/json" } });
  };
  fn.calls = calls;
  return fn;
}

test("latestExportPackage: frisch (< 7 Tage), alt, keins, nicht erreichbar, ohne Geheimnis", async () => {
  let f = fakeFetch(() => ({ body: { latest: { createdAt: NOW - 2 * DAY, available: false } } }));
  let r = await X.latestExportPackage(C, { fetchImpl: f, env: ENV, now: NOW });
  assert.deepEqual(r, { available: true, latest: { createdAt: NOW - 2 * DAY, downloadable: false }, fresh: true });
  assert.equal(f.calls[0].url, `http://customers.test:3000/api/internal/customers/${C}/export-package/latest`);
  assert.equal(f.calls[0].init.headers["X-Internal-Auth"], "geheim");
  assert.equal(f.calls[0].init.headers["X-Origin-App"], "doku");
  f = fakeFetch(() => ({ body: { latest: { createdAt: NOW - 8 * DAY } } }));
  assert.equal((await X.latestExportPackage(C, { fetchImpl: f, env: ENV, now: NOW })).fresh, false);
  f = fakeFetch(() => ({ body: { latest: null } }));
  assert.deepEqual(await X.latestExportPackage(C, { fetchImpl: f, env: ENV, now: NOW }), { available: true, latest: null, fresh: false });
  f = fakeFetch(() => ({ status: 403, body: {} }));
  assert.equal((await X.latestExportPackage(C, { fetchImpl: f, env: ENV, now: NOW })).available, false);
  const broken = async () => { throw new Error("ECONNREFUSED"); };
  assert.equal((await X.latestExportPackage(C, { fetchImpl: broken, env: ENV, now: NOW })).available, false);
  assert.match((await X.latestExportPackage(C, { fetchImpl: f, env: {}, now: NOW })).reason, /nicht angebunden/);
  assert.match((await X.latestExportPackage(null, { fetchImpl: f, env: ENV })).reason, /verknüpft/);
});

test("withExportPackage: frisches Paket hakt ab, von Hand Abgehaktes bleibt, Link in die Kundenakte", () => {
  const step = { key: "export", label: "Export" };
  const fresh = { available: true, latest: { createdAt: NOW - DAY }, fresh: true };
  const out = X.withExportPackage(step, fresh, C);
  assert.equal(out.auto, true);
  assert.equal(out.done_by, "Export-Paket");
  assert.equal(out.done_at, new Date(NOW - DAY).toISOString());
  assert.deepEqual(out.link, { app: "customers", path: `/#/kunden/${C}/export` });
  const manual = X.withExportPackage({ ...step, done_at: "2026-09-01T00:00:00.000Z", done_by: "admin" }, fresh, C);
  assert.equal(manual.done_by, "admin");
  assert.equal(manual.auto, undefined);
  const stale = X.withExportPackage(step, { available: true, latest: { createdAt: NOW - 9 * DAY }, fresh: false }, C);
  assert.equal(stale.done_at, undefined);
  assert.equal(X.withExportPackage(step, null, null).link, null);
});

test("allDone + offboardedEvent: gültiges Ereignis nach Katalog, Versand mit Geheimnis", async () => {
  const steps = [{ key: "export", done_at: "x", auto: true }, { key: "trash", done_at: "y" }];
  assert.equal(X.allDone(steps), true);
  assert.equal(X.allDone([{ key: "a", done_at: "x" }, { key: "b" }]), false);
  assert.equal(X.allDone([]), false);
  const ev = X.offboardedEvent({ centralId: C, name: "Abbau GmbH", actor: "admin@example.test", steps });
  assert.equal(ev.type, "customer.offboarded");
  assert.equal(ev.customer_id, C);
  assert.equal(ev.data.exportPackage, true);
  const f = fakeFetch(() => ({ body: { accepted: 1 } }));
  const r = await X.sendEvent(ev, { fetchImpl: f, env: ENV, log: { warn() {} } });
  assert.equal(r.ok, true);
  const sent = JSON.parse(f.calls[0].init.body);
  assert.equal(f.calls[0].url, "http://customers.test:3000/api/internal/events");
  assert.equal(sent.events.length, 1);
  assert.equal(sent.events[0].type, "customer.offboarded");
  assert.equal(sent.events[0].schema, "stack.event/1");
});

test("sendEvent: unbekannter Typ verworfen, Netzfehler kein Wurf", async () => {
  const f = fakeFetch(() => ({ body: {} }));
  const bad = await X.sendEvent({ type: "customer.gibtsnicht" }, { fetchImpl: f, env: ENV, log: { warn() {} } });
  assert.equal(bad.ok, false);
  assert.equal(f.calls.length, 0);
  const broken = async () => { throw new Error("weg"); };
  const r = await X.sendEvent(X.offboardedEvent({ centralId: C, name: "X", actor: null, steps: [] }), { fetchImpl: broken, env: ENV, log: { warn() {} } });
  assert.equal(r.ok, false);
});
