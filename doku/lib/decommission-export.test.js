// „Kunde abbauen" ↔ Export-Paket (Paket P13 on-offboarding): Abfrage beim Kundenstamm, Export-
// Schritt automatisch erledigt bei Paket < 7 Tage, Ereignis customer.offboarded (gemockter Versand).
// Ohne node_modules, ohne Datenbank.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const X = require("./decommission-export");

const C = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const ENV = require("@emha/stack-core/service-auth-testkit").envFor("doku", { CUSTOMERS_URL: "http://customers.test:3000" });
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
  assert.match(String(f.calls[0].init.headers["X-Service-Token"] || f.calls[0].init.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(f.calls[0].init.headers["X-Origin-App"], undefined);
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
  // Welle C: abgelegt wird in der Outbox von doku (P2), nicht mehr direkt an customers gesendet.
  const sent = [];
  const emitter = { emit: (e) => { sent.push(e); return e.event_id; } };
  const r = await X.sendEvent(ev, { emitter, log: { warn() {} } });
  assert.equal(r.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "customer.offboarded");
  assert.equal(sent[0].schema, "stack.event/1");
  assert.equal(r.eventId, sent[0].event_id);
});

test("sendEvent: unbekannter Typ verworfen, ohne Outbox und bei Outbox-Fehler kein Wurf", async () => {
  const sent = [];
  const emitter = { emit: (e) => { sent.push(e); return e.event_id; } };
  const bad = await X.sendEvent({ type: "customer.gibtsnicht" }, { emitter, log: { warn() {} } });
  assert.equal(bad.ok, false);
  assert.equal(sent.length, 0);
  const ev = X.offboardedEvent({ centralId: C, name: "X", actor: null, steps: [] });
  assert.equal((await X.sendEvent(ev, { emitter: null, log: { warn() {} } })).ok, false, "Outbox nicht gestartet");
  const broken = { emit: () => { throw new Error("weg"); } };
  assert.equal((await X.sendEvent(ev, { emitter: broken, log: { warn() {} } })).ok, false);
  assert.equal((await X.sendEvent(ev, { emitter: { emit: () => null }, log: { warn() {} } })).ok, false, "verworfen");
});
