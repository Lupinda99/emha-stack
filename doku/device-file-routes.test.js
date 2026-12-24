"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// device-file-routes.js — Geräteakte (Paket T, 2026-09-24): kombinierte Geräteliste eines Kunden
// und der Fan-out zu tickets/status. Ohne echten Pool/HTTP: ein Pool-Double schreibt nur die
// Abfragen mit (wie central-customers.test.js), die Routen werden aus einem Fake-`app` direkt
// mit Mock-req/res aufgerufen (kein echter Server nötig, s. central-customers.test.js für dasselbe
// Muster bei internalCustomersRouter).
const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  register,
  fetchDeviceTickets,
  fetchDeviceRecurrences,
  fetchDeviceRuns,
  fetchEmergencySystem,
  fetchMonitorsByTarget,
  fetchTicketCountsByDevice,
  fetchKnowledge,
  createDeviceMonitor,
  centralIdFor,
  queryDeviceFileItemsAllCustomers,
} = require("./device-file-routes");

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
  const routes = { get: {}, post: {} };
  return {
    routes,
    get(path, handler) {
      routes.get[path] = handler;
    },
    post(path, handler) {
      routes.post[path] = handler;
    },
  };
}

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
}

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  impl.calls = calls;
  return impl;
}
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// --- fetchDeviceTickets ---------------------------------------------------------------------

test("fetchDeviceTickets: ohne Secret/centralId/deviceKey wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { open: [], closed: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await fetchDeviceTickets({ secret: "", centralId: "c-1", deviceKey: "g1", fetchImpl: impl })).available, false); });
  assert.equal((await fetchDeviceTickets({ secret: "s", centralId: "", deviceKey: "g1", fetchImpl: impl })).available, false);
  assert.equal((await fetchDeviceTickets({ secret: "s", centralId: "c-1", deviceKey: "", fetchImpl: impl })).available, false);
  assert.equal(impl.calls.length, 0);
});

test("fetchDeviceTickets: richtiger Pfad, richtige Header, offene/erledigte durchgereicht", async () => {
  const impl = fakeFetch(() => json(200, { open: [{ id: 1 }], closed: [{ id: 2 }] }));
  const r = await fetchDeviceTickets({ ticketsUrl: "http://tickets:3000", secret: "s3cret", centralId: "c-7", deviceKey: "r5", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.deepEqual(r.open, [{ id: 1 }]);
  assert.deepEqual(r.closed, [{ id: 2 }]);
  assert.equal(impl.calls[0].url, "http://tickets:3000/api/internal/devices/tickets?customer=c-7&device=r5");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
});

test("fetchDeviceTickets: 404/500/Ausfall enden in available=false, nie in einer Ausnahme", async () => {
  assert.equal((await fetchDeviceTickets({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  assert.equal((await fetchDeviceTickets({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(500, {})) })).available, false);
  const boom = await fetchDeviceTickets({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => { throw new Error("ECONNREFUSED"); }) });
  assert.deepEqual(boom, { available: false, open: [], closed: [], canCreate: false });
});

test("fetchDeviceTickets: canCreate kommt nur bei ausdrücklichem true durch (fail-closed)", async () => {
  const ask = (body) => fetchDeviceTickets({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(200, body)) });
  assert.equal((await ask({ open: [], closed: [], canCreate: true })).canCreate, true);
  assert.equal((await ask({ open: [], closed: [], canCreate: false })).canCreate, false);
  assert.equal((await ask({ open: [], closed: [] })).canCreate, false);
  assert.equal((await ask({ open: [], closed: [], canCreate: "true" })).canCreate, false);
});

// --- fetchDeviceRecurrences (Paket D2 wiederkehrend, 2026-10-01) ---------------------------

test("fetchDeviceRecurrences: ohne Secret/centralId/deviceKey wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { items: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.deepEqual(await fetchDeviceRecurrences({ secret: "", centralId: "c-1", deviceKey: "g1", fetchImpl: impl }), { available: false, items: [] }); });
  assert.equal((await fetchDeviceRecurrences({ secret: "s", centralId: "", deviceKey: "g1", fetchImpl: impl })).available, false);
  assert.equal((await fetchDeviceRecurrences({ secret: "s", centralId: "c-1", deviceKey: "", fetchImpl: impl })).available, false);
  assert.equal(impl.calls.length, 0);
});

test("fetchDeviceRecurrences: richtiger Pfad (Kunde + Gerät), Aufrufer-Header, Muster durchgereicht", async () => {
  const item = { id: 7, kind: "alarm", countText: "4× in 30 Tagen", problem: { label: "T-1040", word: "offen" } };
  const impl = fakeFetch(() => json(200, { items: [item] }));
  const r = await fetchDeviceRecurrences({ ticketsUrl: "http://tickets:3000", secret: "s3cret", centralId: "c-7", deviceKey: "r5", caller: { actor: "a.schmidt", groups: ["admins"] }, fetchImpl: impl });
  assert.deepEqual(r, { available: true, items: [item] });
  assert.equal(impl.calls[0].url, "http://tickets:3000/api/internal/recurrences?customer=c-7&device=r5");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(impl.calls[0].options.headers["X-Console-Actor"], "a.schmidt");
});

test("fetchDeviceRecurrences: 404/500/Ausfall/Unsinn enden in available=false bzw. leerer Liste, nie in einer Ausnahme", async () => {
  const ask = (handler) => fetchDeviceRecurrences({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(handler) });
  assert.equal((await ask(() => json(404, {}))).available, false);
  assert.equal((await ask(() => json(500, {}))).available, false);
  assert.deepEqual(await ask(() => { throw new Error("ECONNREFUSED"); }), { available: false, items: [] });
  assert.deepEqual(await ask(() => json(200, { items: "kaputt" })), { available: true, items: [] });
});

test("device-file/:key/tickets: hängt die Muster wiederkehrender Störungen an (auch alte Schlüssel, entdoppelt)", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-1" }]], [/device_key_aliases/, [{ old_id: 7 }]]]);
  const app = fakeApp();
  const impl = fakeFetch((url) => (/\/recurrences\?/.test(url) ? json(200, { items: [{ id: 9, countText: "3× in 30 Tagen" }] }) : json(200, { open: [], closed: [] })));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/tickets"]({ params: { id: "1", key: "g2" } }, res);
  assert.deepEqual(impl.calls.filter((c) => /\/recurrences\?/.test(c.url)).map((c) => new URL(c.url).searchParams.get("device")).sort(), ["g2", "g7"]);
  assert.deepEqual(res.body.recurrences, [{ id: 9, countText: "3× in 30 Tagen" }]);
  assert.equal(res.body.available, true);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

// --- fetchDeviceRuns (Ausbau-Runde 2026-09-24 "Rückverweise") -------------------------------

test("fetchDeviceRuns: ohne Secret/centralId/deviceKey wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { runs: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await fetchDeviceRuns({ secret: "", centralId: "c-1", deviceKey: "g1", fetchImpl: impl })).available, false); });
  assert.equal((await fetchDeviceRuns({ secret: "s", centralId: "", deviceKey: "g1", fetchImpl: impl })).available, false);
  assert.equal((await fetchDeviceRuns({ secret: "s", centralId: "c-1", deviceKey: "", fetchImpl: impl })).available, false);
  assert.equal(impl.calls.length, 0);
});

test("fetchDeviceRuns: richtiger Pfad, richtige Header, Durchläufe durchgereicht", async () => {
  const impl = fakeFetch(() => json(200, { runs: [{ id: 1, title: "Wartung" }] }));
  const r = await fetchDeviceRuns({ runbooksUrl: "http://runbooks:3000", secret: "s3cret", centralId: "c-7", deviceKey: "r5", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.deepEqual(r.runs, [{ id: 1, title: "Wartung" }]);
  assert.equal(impl.calls[0].url, "http://runbooks:3000/api/internal/devices/runs?customer=c-7&device=r5");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
});

test("fetchDeviceRuns: 404/500/Ausfall enden in available=false, nie in einer Ausnahme", async () => {
  assert.equal((await fetchDeviceRuns({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  assert.equal((await fetchDeviceRuns({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(500, {})) })).available, false);
  const boom = await fetchDeviceRuns({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => { throw new Error("ECONNREFUSED"); }) });
  assert.deepEqual(boom, { available: false, runs: [] });
});

// --- fetchEmergencySystem (Ausbau-Runde 2026-09-24 "Rückverweise") --------------------------

test("fetchEmergencySystem: ohne Secret/centralId/deviceKey wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { system: null }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await fetchEmergencySystem({ secret: "", centralId: "c-1", deviceKey: "g1", fetchImpl: impl })).available, false); });
  assert.equal((await fetchEmergencySystem({ secret: "s", centralId: "", deviceKey: "g1", fetchImpl: impl })).available, false);
  assert.equal((await fetchEmergencySystem({ secret: "s", centralId: "c-1", deviceKey: "", fetchImpl: impl })).available, false);
  assert.equal(impl.calls.length, 0);
});

test("fetchEmergencySystem: richtiger Pfad, richtige Header, System durchgereicht", async () => {
  const impl = fakeFetch(() => json(200, { system: { id: 3, name: "Fileserver", criticality: "hoch", restartOrder: 1, url: "https://emergency.example/#/kunden?customer=c-7" } }));
  const r = await fetchEmergencySystem({ emergencyUrl: "http://emergency:3000", secret: "s3cret", centralId: "c-7", deviceKey: "g9", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.system.criticality, "hoch");
  assert.equal(impl.calls[0].url, "http://emergency:3000/api/internal/customers/c-7/systems/by-source?key=g9");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
});

test("fetchEmergencySystem: kein System / 404 / Ausfall enden in system=null, nie in einer Ausnahme", async () => {
  assert.equal((await fetchEmergencySystem({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(200, { system: null })) })).system, null);
  assert.equal((await fetchEmergencySystem({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  const boom = await fetchEmergencySystem({ secret: "s", centralId: "c", deviceKey: "g1", fetchImpl: fakeFetch(() => { throw new Error("ECONNREFUSED"); }) });
  assert.deepEqual(boom, { available: false, system: null });
});

// --- fetchMonitorsByTarget -------------------------------------------------------------------

test("fetchMonitorsByTarget: ohne Secret oder ohne Ziele wird nicht gefragt", async () => {
  const impl = fakeFetch(() => json(200, { items: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await fetchMonitorsByTarget({ secret: "", targets: ["10.0.0.5"], fetchImpl: impl })).available, false); });
  assert.equal((await fetchMonitorsByTarget({ secret: "s", targets: [], fetchImpl: impl })).available, true, "kein Fehler, nur keine Ziele");
  assert.deepEqual((await fetchMonitorsByTarget({ secret: "s", targets: [], fetchImpl: impl })).items, []);
  assert.equal(impl.calls.length, 0);
});

test("fetchMonitorsByTarget: höchstens 10 Ziele, leere/doppelte Einträge raus, kommagetrennt gesendet", async () => {
  const impl = fakeFetch(() => json(200, { items: [] }));
  const targets = [...Array.from({ length: 12 }, (_, i) => `ziel-${i}.test`), "", "  "];
  await fetchMonitorsByTarget({ statusUrl: "http://status:3000", secret: "s", targets, fetchImpl: impl });
  const url = new URL(impl.calls[0].url);
  const sent = url.searchParams.get("targets").split(",");
  assert.equal(sent.length, 10);
  assert.equal(sent[0], "ziel-0.test");
});

test("fetchMonitorsByTarget: Ergebnis wird durchgereicht", async () => {
  const impl = fakeFetch(() => json(200, { items: [{ id: 1, name: "Ping SRV-01", state: "up" }] }));
  const r = await fetchMonitorsByTarget({ statusUrl: "http://status:3000", secret: "s", targets: ["10.0.0.9"], fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].state, "up");
});

test("fetchMonitorsByTarget: nennt status den Aufrufer samt Gruppen und Uid (Kundenkreis), ohne Aufrufer nichts davon", async () => {
  const impl = fakeFetch(() => json(200, { items: [] }));
  const base = { statusUrl: "http://status:3000", secret: "s", targets: ["192.168.178.1"], fetchImpl: impl };
  await fetchMonitorsByTarget({ ...base, caller: { actor: "ext.müller", groups: ["tool-doku", "rmm-operator"], uid: "uid-ext_1" } });
  const h = impl.calls[0].options.headers;
  assert.equal(Buffer.from(h["X-Console-Actor"], "latin1").toString("utf8"), "ext.müller");
  assert.equal(Buffer.from(h["X-Console-Groups"], "latin1").toString("utf8"), "tool-doku|rmm-operator");
  assert.equal(h["X-Console-Uid"], "uid-ext_1");
  await fetchMonitorsByTarget(base);
  await fetchMonitorsByTarget({ ...base, caller: { actor: "", groups: [] } });
  for (const call of impl.calls.slice(1)) {
    assert.equal(call.options.headers["X-Console-Actor"], undefined, "Hintergrund: kein leerer Aufrufer");
    assert.equal(call.options.headers["X-Console-Uid"], undefined);
  }
});

// --- centralIdFor -----------------------------------------------------------------------------

test("centralIdFor: liest central_id über die lokale id, null wenn unbekannt/leer", async () => {
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-42" }]]]);
  assert.equal(await centralIdFor(pool, 7), "c-42");
  const empty = fakePool([[/FROM customers/, []]]);
  assert.equal(await centralIdFor(empty, 999), null);
});

// --- register(): /api/customers/:id/device-file-list ------------------------------------------

test("device-file-list: Schrank- und general_devices-Geräte zusammengeführt, ein verknüpftes Schrankgerät fällt raus", async () => {
  // Präzise Muster auf den Anfang jeder SELECT-Liste, nicht bloß "FROM general_devices" — die
  // zweite Abfrage (Schrankgeräte) enthält im NOT-EXISTS-Unterquery ebenfalls
  // "FROM general_devices gd2" (Alias "gd2" fängt mit "gd" an), ein zu weiches Muster träfe also
  // beide Abfragen mit derselben Fixture.
  const pool = fakePool([
    [
      /SELECT gd\.id, 'g' \|\|/,
      [{ id: 2, key: "g2", name: "PC-Buero1", kind: "Client", location: "Büro", ip: "10.0.0.5", last_seen_at: null, agent_id: null, open_alerts: 0 }],
    ],
    // Das verknüpfte Schrankgerät (id 9) ist in dieser Fixture absichtlich NICHT enthalten —
    // die SQL selbst filtert es per NOT EXISTS heraus, hier wird nur geprüft, dass die Abfrage
    // läuft und die zurückgegebenen Zeilen (hier: nur das unverknüpfte Gerät 1) korrekt geformt
    // werden.
    [/SELECT d\.id, 'r' \|\|/, [{ id: 1, key: "r1", name: "SW-01", kind: "Switch", location: "Serverraum" }]],
  ]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file-list"]({ params: { id: "7" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.items.length, 2);
  const rack = res.body.items.find((i) => i.key === "r1");
  const general = res.body.items.find((i) => i.key === "g2");
  assert.equal(rack.source, "rack");
  assert.equal(rack.ip, "");
  assert.equal(general.source, "general");
  assert.equal(general.ip, "10.0.0.5");
  assert.equal(general.hasAgent, false);
  // Die zweite Abfrage bekam einen NOT EXISTS-Ausschluss gegen general_devices.linked_device_id.
  assert.match(pool.calls[1].sql, /linked_device_id/);
});

// --- register(): Fan-out-Routen -----------------------------------------------------------------

test("device-file/:key/tickets: ohne central_id (unbekannter Kunde) trotzdem eine Antwort statt eines Absturzes", async () => {
  const pool = fakePool([[/FROM customers/, []], [/device_key_aliases/, []]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { open: [], closed: [] }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/tickets"]({ params: { id: "999", key: "g1" } }, res);
  assert.equal(res.body.available, false);
  assert.equal(impl.calls.length, 0, "ohne central_id wird tickets gar nicht erst gefragt");
});

test("device-file/:key/runbooks: leitet centralId/deviceKey an fetchDeviceRuns weiter", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-1" }]], [/device_key_aliases/, []]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { runs: [{ id: 5 }] }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/runbooks"]({ params: { id: "1", key: "g2" } }, res);
  assert.equal(res.body.available, true);
  assert.deepEqual(res.body.runs, [{ id: 5 }]);
  assert.match(impl.calls[0].url, /customer=c-1&device=g2$/);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

test("device-file/:key/emergency: leitet centralId/deviceKey an fetchEmergencySystem weiter", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-1" }]], [/device_key_aliases/, []]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { system: { id: 1, name: "Fileserver", criticality: "hoch", restartOrder: 2 } }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/emergency"]({ params: { id: "1", key: "g2" } }, res);
  assert.equal(res.body.available, true);
  assert.equal(res.body.system.criticality, "hoch");
  assert.equal(impl.calls[0].url, "http://emergency:3000/api/internal/customers/c-1/systems/by-source?key=g2");
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

// Tiefen-Audit A1: nach einer Gerätezusammenführung liegen Tickets/Läufe/Notfallplan-Einträge
// noch unter dem alten Schlüssel g<alt> — die Akte des Behalters fragt ihn mit ab.
test("device-file/:key/tickets: fragt auch alte Schlüssel zusammengeführter Geräte ab und entdoppelt", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-1" }]], [/device_key_aliases/, [{ old_id: 7 }]]]);
  const app = fakeApp();
  const impl = fakeFetch((url) =>
    /device=g2$/.test(url)
      ? json(200, { open: [{ id: 1, title: "neu" }], closed: [] })
      : json(200, { open: [{ id: 1, title: "neu" }, { id: 2, title: "alt" }], closed: [{ id: 3 }] })
  );
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/tickets"]({ params: { id: "1", key: "g2" } }, res);
  assert.deepEqual(impl.calls.filter((c) => /\/devices\/tickets\?/.test(c.url)).map((c) => new URL(c.url).searchParams.get("device")).sort(), ["g2", "g7"]);
  assert.deepEqual(res.body.open.map((t) => t.id), [1, 2]);
  assert.deepEqual(res.body.closed.map((t) => t.id), [3]);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

test("device-file/:key/emergency: findet den Eintrag auch unter dem alten Schlüssel", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-1" }]], [/device_key_aliases/, [{ old_id: 7 }]]]);
  const app = fakeApp();
  const impl = fakeFetch((url) => (/key=g7$/.test(url) ? json(200, { system: { id: 4, name: "Alt" } }) : json(200, { system: null })));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/emergency"]({ params: { id: "1", key: "g2" } }, res);
  assert.equal(res.body.system.name, "Alt");
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

test("device-file/:key/resolve: g<alt> leitet auf den Behalter weiter, eine existierende Zeile gewinnt", async () => {
  const app = fakeApp();
  const pool = {
    async query(sql, params) {
      if (/FROM general_devices/.test(sql)) return { rows: params[0] === 2 ? [{ 1: 1 }] : [] };
      if (/FROM device_key_aliases/.test(sql)) return { rows: params[0] === 7 ? [{ new_id: 2 }] : [] };
      throw new Error(sql);
    },
  };
  register(app, { pool, fetchImpl: fakeFetch(() => json(200, {})) });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/resolve"]({ params: { id: "1", key: "g7" } }, res);
  assert.equal(res.body.key, "g2");
  const res2 = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/resolve"]({ params: { id: "1", key: "g2" } }, res2);
  assert.equal(res2.body.key, "g2");
  const res3 = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/resolve"]({ params: { id: "1", key: "r5" } }, res3);
  assert.equal(res3.body.key, "r5");
});

test("device-file-monitors: targets aus der Query werden aufgesplittet und weitergereicht", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { items: [{ id: 3 }] }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file-monitors"]({ params: { id: "7" }, query: { targets: "10.0.0.9,SRV-01" } }, res);
  assert.equal(res.body.items.length, 1);
  const url = new URL(impl.calls[0].url);
  assert.deepEqual(url.searchParams.get("targets").split(","), ["10.0.0.9", "SRV-01"]);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

// --- createDeviceMonitor --------------------------------------------------------------------

test("createDeviceMonitor: ohne Secret oder ohne Ziel wird nicht gefragt", async () => {
  const impl = fakeFetch(() => json(201, { monitor: { id: 1 }, existing: false }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await createDeviceMonitor({ secret: "", host: "10.0.0.9", fetchImpl: impl })).ok, false); });
  assert.equal((await createDeviceMonitor({ secret: "s", host: "", fetchImpl: impl })).ok, false);
  assert.equal(impl.calls.length, 0);
});

test("createDeviceMonitor: richtiger Pfad, Ergebnis durchgereicht", async () => {
  const impl = fakeFetch(() => json(201, { monitor: { id: 5, name: "Ping SRV-01" }, existing: false }));
  const r = await createDeviceMonitor({ statusUrl: "http://status:3000", secret: "s3cret", host: "10.0.0.9", deviceName: "SRV-01", centralId: "c-7", fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.monitor.name, "Ping SRV-01");
  assert.equal(impl.calls[0].url, "http://status:3000/api/internal/monitors/from-device");
  assert.deepEqual(JSON.parse(impl.calls[0].options.body), { host: "10.0.0.9", deviceName: "SRV-01", customerCentralId: "c-7" });
});

test("createDeviceMonitor: Fehlerantwort/Ausfall wird als { ok: false, error } gemeldet, nie als Ausnahme", async () => {
  const err = await createDeviceMonitor({ statusUrl: "http://status:3000", secret: "s", host: "10.0.0.9", fetchImpl: fakeFetch(() => json(400, { error: "Ungültiges Ziel" })) });
  assert.equal(err.ok, false);
  assert.equal(err.error, "Ungültiges Ziel");
  const boom = await createDeviceMonitor({ statusUrl: "http://status:3000", secret: "s", host: "10.0.0.9", fetchImpl: fakeFetch(() => { throw new Error("ECONNREFUSED"); }) });
  assert.equal(boom.ok, false);
});

test("device-file/:key/monitor (POST): ruft createDeviceMonitor mit host/deviceName aus dem Body auf", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-7" }]]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(201, { monitor: { id: 9, name: "Ping SRV-01" }, existing: false }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.post["/api/customers/:id/device-file/:key/monitor"](
    { params: { id: "7", key: "g2" }, body: { host: "10.0.0.9", deviceName: "SRV-01" } },
    res
  );
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.monitor.name, "Ping SRV-01");
  assert.deepEqual(JSON.parse(impl.calls[0].options.body), { host: "10.0.0.9", deviceName: "SRV-01", customerCentralId: "c-7" });
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

test("device-file/:key/monitor (POST): Fehler vom status-Fan-out wird als 502 gemeldet", async () => {
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-7" }]]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(400, { error: "Ungültiges Ziel" }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.post["/api/customers/:id/device-file/:key/monitor"]({ params: { id: "7", key: "r1" }, body: { host: "" } }, res);
  assert.equal(res.statusCode, 502);
  assert.ok(res.body.error);
});

test("device-file/:key/monitor (POST): ohne status.monitore → 403, kein Aufruf an status (Audit K3)", async () => {
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-7" }]]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(201, { monitor: { id: 9, name: "Ping" }, existing: false }));
  const asked = [];
  register(app, { pool, fetchImpl: impl, centralPermission: async (_req, key) => { asked.push(key); return false; } });
  const res = mockRes();
  await app.routes.post["/api/customers/:id/device-file/:key/monitor"]({ params: { id: "7", key: "g2" }, body: { host: "example.org", deviceName: "X" } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.permission, "status.monitore");
  assert.deepEqual(asked, ["status.monitore"]);
  assert.equal(impl.calls.length, 0);
});

test("server.js reicht die Kundenstamm-/Katalog-Rechteprüfung an device-file-routes durch (Audit K3)", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "server.js"), "utf8");
  assert.match(src, /require\("\.\/device-file-routes"\)\.register\(app, \{[^}]*centralPermission: require\("\.\/lib\/central-permission"\)\.createCentralPermission\(deps\)/);
});

// --- device-file-monitors: Deckel für die Geräteliste (Paket T2) ------------------------------

test("device-file-monitors: bis zu 200 Ziele werden weitergereicht (Geräteliste), nicht nur 10", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { items: [] }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  const targets = Array.from({ length: 50 }, (_, i) => `10.0.0.${i}`).join(",");
  await app.routes.get["/api/customers/:id/device-file-monitors"]({ params: { id: "7" }, query: { targets } }, res);
  const url = new URL(impl.calls[0].url);
  assert.equal(url.searchParams.get("targets").split(",").length, 50);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

// --- fetchTicketCountsByDevice ------------------------------------------------------------------

test("fetchTicketCountsByDevice: ohne Secret/centralId/Schlüssel wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { items: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await fetchTicketCountsByDevice({ secret: "", centralId: "c-1", deviceKeys: ["g1"], fetchImpl: impl })).available, false); });
  assert.equal((await fetchTicketCountsByDevice({ secret: "s", centralId: "", deviceKeys: ["g1"], fetchImpl: impl })).available, false);
  assert.equal((await fetchTicketCountsByDevice({ secret: "s", centralId: "c-1", deviceKeys: [], fetchImpl: impl })).available, true);
  assert.equal(impl.calls.length, 0);
});

test("fetchTicketCountsByDevice: höchstens 200 Schlüssel, kommagetrennt gesendet, Ergebnis durchgereicht", async () => {
  const impl = fakeFetch(() => json(200, { items: [{ device: "g1", open: 2 }] }));
  const keys = Array.from({ length: 250 }, (_, i) => `g${i + 1}`);
  const r = await fetchTicketCountsByDevice({ ticketsUrl: "http://tickets:3000", secret: "s", centralId: "c-7", deviceKeys: keys, fetchImpl: impl });
  assert.equal(r.available, true);
  assert.deepEqual(r.items, [{ device: "g1", open: 2 }]);
  const url = new URL(impl.calls[0].url);
  assert.equal(url.searchParams.get("devices").split(",").length, 200);
  assert.equal(url.searchParams.get("customer"), "c-7");
});

test("fetchTicketCountsByDevice: 404/500/Ausfall enden in available=false, nie in einer Ausnahme", async () => {
  assert.equal((await fetchTicketCountsByDevice({ secret: "s", centralId: "c", deviceKeys: ["g1"], fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  const boom = await fetchTicketCountsByDevice({ secret: "s", centralId: "c", deviceKeys: ["g1"], fetchImpl: fakeFetch(() => { throw new Error("ECONNREFUSED"); }) });
  assert.deepEqual(boom, { available: false, items: [] });
});

// --- fetchKnowledge -------------------------------------------------------------------------

test("fetchKnowledge: ohne Secret oder ohne Suchtext wird nicht gefragt", async () => {
  const impl = fakeFetch(() => json(200, { items: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("doku", async () => { assert.equal((await fetchKnowledge({ secret: "", query: "FW-01", fetchImpl: impl })).available, false); });
  assert.equal((await fetchKnowledge({ secret: "s", query: "", fetchImpl: impl })).available, true);
  assert.equal(impl.calls.length, 0);
});

test("fetchKnowledge: richtiger Pfad, höchstens 5 Treffer, 404 wird zu available=false", async () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: `Treffer ${i}`, url: `https://know.test/${i}` }));
  const impl = fakeFetch(() => json(200, { items }));
  const r = await fetchKnowledge({ knowUrl: "http://know:3000", secret: "s3cret", query: "FW-01", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.items.length, 5);
  assert.equal(impl.calls[0].url, "http://know:3000/api/internal/search?q=FW-01");
  const notFound = await fetchKnowledge({ secret: "s", query: "x", fetchImpl: fakeFetch(() => json(404, {})) });
  assert.equal(notFound.available, false);
});

// --- register(): /api/customers/:id/device-file/:key/rack-link (Paket T2) ---------------------

test("device-file/:key/rack-link: nur general_devices-Schlüssel (g<id>), sonst { linked: null } ohne Abfrage", async () => {
  const pool = fakePool([]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/rack-link"]({ params: { id: "7", key: "r1" } }, res);
  assert.deepEqual(res.body, { linked: null });
  assert.equal(pool.calls.length, 0);
});

test("device-file/:key/rack-link: general_devices ohne Verknüpfung liefert { linked: null }", async () => {
  const pool = fakePool([[/FROM general_devices/, [{ linked_device_id: "" }]], [/FROM connections/, []]]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/rack-link"]({ params: { id: "7", key: "g2" } }, res);
  assert.deepEqual(res.body, { linked: null, plugged: [] });
});

test("device-file/:key/rack-link: verknüpftes Schrankgerät liefert Schrank/HE/know_url", async () => {
  const pool = fakePool([
    [/FROM general_devices/, [{ linked_device_id: "9" }]],
    [/FROM connections/, []],
    [/FROM devices d JOIN racks/, [{ id: 9, name: "FW-01", position_u: 3, height_u: 1, know_url: "https://know.test/fw", rack_id: 1, rack_name: "Serverschrank" }]],
  ]);
  const app = fakeApp();
  register(app, { pool });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file/:key/rack-link"]({ params: { id: "7", key: "g2" } }, res);
  assert.equal(res.body.linked.key, "r9");
  assert.equal(res.body.linked.rackName, "Serverschrank");
  assert.equal(res.body.linked.knowUrl, "https://know.test/fw");
});

// --- register(): /api/customers/:id/device-file-tickets-batch ---------------------------------

test("device-file-tickets-batch: leitet Schlüssel aus der Query weiter", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-7" }]]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { items: [{ device: "g1", open: 1 }] }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/device-file-tickets-batch"]({ params: { id: "7" }, query: { keys: "g1,r2" } }, res);
  assert.deepEqual(res.body.items, [{ device: "g1", open: 1 }]);
  const url = new URL(impl.calls[0].url);
  assert.deepEqual(url.searchParams.get("devices").split(","), ["g1", "r2"]);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

// --- queryDeviceFileItemsAllCustomers (Paket T2, "Alle Geräte") -------------------------------

test("device-file-monitors-all: leitet Ziele weiter, ohne Kundenbezug in der Route selbst", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { items: [{ id: 1, target: "10.0.0.5", state: "up" }] }));
  register(app, { pool, fetchImpl: impl });
  const res = mockRes();
  await app.routes.get["/api/device-file-monitors-all"]({ query: { targets: "10.0.0.5,10.0.0.6" } }, res);
  assert.equal(res.body.items.length, 1);
  const url = new URL(impl.calls[0].url);
  assert.deepEqual(url.searchParams.get("targets").split(","), ["10.0.0.5", "10.0.0.6"]);
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

test("queryDeviceFileItemsAllCustomers: EIN UNION über general/rack, Papierkorb raus, Filter und Seite als Parameter", async () => {
  const pool = fakePool([
    [/array_agg\(DISTINCT kind\)/, [{ kinds: ["Switch", "Client"], locations: ["Büro"] }]],
    [/count\(\*\) OVER/, [
      { key: "g2", source: "general", name: "PC-Buero1", kind: "Client", location: "Büro", ip: "10.0.0.5", agent_id: 7, heartbeat_state: "pending_reboot",
        open_alerts: 1, patches_open: 2, customer_id: 3, customer_name: "Bäckerei Muster", total_count: 42 },
    ]],
  ]);
  const out = await queryDeviceFileItemsAllCustomers(pool, { activeOnly: true, q: "50%_x", agent: "offline", alerts: true, page: 2, pageSize: 10 });
  assert.equal(out.total, 42);
  assert.equal(out.page, 2);
  assert.deepEqual(out.types, ["Client", "Switch"]);
  assert.equal(out.items[0].pendingReboot, true);
  assert.equal(out.items[0].customerName, "Bäckerei Muster");
  const list = pool.calls.find((c) => /OVER/.test(c.sql));
  assert.match(list.sql, /UNION ALL/);
  assert.equal(list.sql.match(/deleted_at IS NULL AND c\.active/g).length, 2);
  assert.match(list.sql, /e\.open_alerts > 0/);
  assert.deepEqual(list.params, ["%50\\%\\_x%", 10, 10]);   // Platzhalter maskiert, LIMIT, OFFSET
});

test("queryDeviceFileItemsAllCustomers: Seitengröße gedeckelt, unbekannte Filter ignoriert", async () => {
  const pool = fakePool([[/array_agg/, [{}]], [/OVER/, []]]);
  const out = await queryDeviceFileItemsAllCustomers(pool, { pageSize: 99999, agent: "quatsch" });
  assert.equal(out.pageSize, 500);
  assert.equal(out.total, 0);
  assert.doesNotMatch(pool.calls.find((c) => /OVER/.test(c.sql)).sql, /WHERE e\./);
});

// Abschluss-Fixrunde D1: Zustand aus dem Lagebild als Spalte und Filter der einen Geräteliste.
test("fleetStateIndex: Schlüssel je Zustand, Zähler, Befunde", () => {
  const { fleetStateIndex } = require("./device-file-routes");
  const fleet = [
    { id: 1, state: "offline", issues: [{ level: "fail", text: "Offline seit 2 h" }] },
    { id: 2, state: "warning", issues: [{ level: "warn", text: "Neustart ausstehend" }] },
    { id: 3, state: "ok", issues: [] },
  ];
  const all = fleetStateIndex(fleet, "");
  assert.deepEqual(all.counts, { problems: 2, offline: 1, critical: 0, warning: 1, ok: 1 });
  assert.deepEqual(all.byKey.get("g2").issues.map((x) => x.text), ["Neustart ausstehend"]);
  assert.deepEqual(fleetStateIndex(fleet, "problems").keys, ["g1", "g2"]);
  assert.deepEqual(fleetStateIndex(fleet, "ok").keys, ["g3"]);
});
test("allDevicesFilter: Zustands-Schlüssel als eigener Parameter", () => {
  const { allDevicesFilter } = require("./device-file-routes");
  const f = allDevicesFilter({ keys: ["g1", "g2"] });
  assert.equal(f.where.length, 1);
  assert.match(f.where[0], /e\.key = ANY\(\$1::text\[\]\)/);
  assert.deepEqual(f.params, [["g1", "g2"]]);
});
test("allDevicesFilter: Merker der Gerätegesundheit (problemKeys, Paket C) als eigener Parameter neben dem Zustand", () => {
  const { allDevicesFilter } = require("./device-file-routes");
  const only = allDevicesFilter({ problemKeys: ["g3"] });
  assert.equal(only.where.length, 1);
  assert.match(only.where[0], /e\.key = ANY\(\$1::text\[\]\)/);
  assert.deepEqual(only.params, [["g3"]]);
  const both = allDevicesFilter({ keys: ["g1", "g2"], problemKeys: ["g2"] });
  assert.equal(both.where.length, 2);
  assert.match(both.where[1], /\$2::text/);
  assert.deepEqual(both.params, [["g1", "g2"], ["g2"]]);
  // Kein Filter, wenn nichts übergeben wird (Rückfall wie bei einem alten Link) — auch keine leere Liste erzwingen.
  assert.equal(allDevicesFilter({}).where.length, 0);
});
test("allDevicesOrder: Dringlichkeit als Vorgabe, Name als Alternative (Abschluss-Fixrunde 2)", () => {
  const { allDevicesOrder, fleetStateIndex } = require("./device-file-routes");
  const params = ["x"];
  const idx = fleetStateIndex([{ id: 1, state: "offline", issues: [] }, { id: 2, state: "critical", issues: [] }, { id: 3, state: "ok", issues: [] }], "");
  const sql = allDevicesOrder({ rankKeys: idx.rankKeys }, params);
  // Die Liste offline steht zuerst in den Parametern ($2), ihr Rang ist aber der dritte: kritisch 0, Warnung 1, offline 2 (Abnahme H7).
  assert.match(sql, /^CASE WHEN e\.key = ANY\(\$2::text\[\]\) THEN 2\s+WHEN e\.key = ANY\(\$3::text\[\]\) THEN 0\s+WHEN e\.key = ANY\(\$4::text\[\]\) THEN 1 /);
  assert.match(sql, /lower\(e\.name\), e\.key$/);
  assert.deepEqual(params.slice(1), [["g1"], ["g2"], []]);
  const p2 = [];
  assert.equal(allDevicesOrder({ sort: "name" }, p2), "lower(e.name), e.key");
  assert.equal(p2.length, 0);
});

// --- Abschluss-Fixrunde 3 -------------------------------------------------------------------------
// C1: jeder Platzhalter im SQL-Text braucht einen Parameter und umgekehrt — genau dieser Fehler
// (LIMIT/OFFSET ohne `$`) legte „Alle Geräte“ lahm.
function placeholderCheck(sql, params) {
  const nums = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  const max = nums.length ? Math.max(...nums) : 0;
  assert.equal(max, params.length, `höchster Platzhalter $${max}, aber ${params.length} Parameter`);
  for (let i = 1; i <= max; i++) assert.ok(nums.includes(i), `Platzhalter $${i} fehlt`);
  assert.match(sql, /LIMIT \$\d+ OFFSET \$\d+/);
}
test("queryDeviceFileItemsAllCustomers: Platzhalter passen zu den Parametern (jede Filter-/Sortierkombination)", async () => {
  const combos = [
    {},
    { sort: "name" },
    { q: "srv", type: "Server", location: "Büro", customer: 3, agent: "offline", alerts: true, reboot: true, problems: true },
    { keys: ["g1"], rankKeys: { offline: ["g1"], critical: [], warning: [], ok: [] } },
    { sort: "name", keys: [], rankKeys: { offline: [], critical: [], warning: [], ok: [] }, q: "x" },
    // Paket C: Merker der Gerätegesundheit allein und zusammen mit dem Zustand (Zähler behalten den Merker-Filter).
    { problemKeys: ["g1", "g2"] },
    { keys: ["g1"], problemKeys: ["g1"], rankKeys: { offline: ["g1"], critical: [], warning: [], ok: [] } },
  ];
  for (const opts of combos) {
    const pool = fakePool([
      [/array_agg\(DISTINCT kind\)/, [{ kinds: [], locations: [] }]],
      [/count\(\*\) OVER/, []],
      [/AS offline,/, [{ offline: 1, critical: 0, warning: 2, ok: 3 }]],
    ]);
    const out = await queryDeviceFileItemsAllCustomers(pool, { ...opts, page: 1, pageSize: 10 });
    const list = pool.calls.find((c) => /OVER/.test(c.sql));
    placeholderCheck(list.sql, list.params);
    const counts = pool.calls.find((c) => /AS offline,/.test(c.sql));
    if (opts.rankKeys) {
      // M2: Zähler über dieselben Filter, ohne den Zustandsfilter selbst.
      const nums = [...counts.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      assert.equal(Math.max(...nums), counts.params.length);
      const filterPart = counts.sql.split("FROM e ")[1];
      assert.equal((filterPart.match(/e\.key = ANY/g) || []).length, opts.problemKeys ? 1 : 0, "Zustandsfilter nicht in den Zählern, der Merker-Filter schon");
      assert.deepEqual(out.stateCounts, { problems: 3, offline: 1, critical: 0, warning: 2, ok: 3 });
    } else {
      assert.equal(counts, undefined);
    }
  }
});
test("fleetStateIndex: Gerät mit zwei Agenten zählt einmal, der schlechtere Zustand gewinnt (M2)", () => {
  const { fleetStateIndex } = require("./device-file-routes");
  const idx = fleetStateIndex([{ id: 1, state: "ok", issues: [] }, { id: 1, state: "offline", issues: [] }], "");
  assert.deepEqual(idx.counts, { problems: 1, offline: 1, critical: 0, warning: 0, ok: 0 });
  assert.deepEqual(idx.rankKeys.offline, ["g1"]);
});
test("device-file-list-all: Datenbankfehler → 500 statt einer hängenden Anfrage (C1)", async () => {
  const pool = { query: async () => { throw new Error("bind message supplies 2 parameters"); } };
  const app = fakeApp();
  register(app, { pool, hasPermission: () => false });
  const res = mockRes();
  await app.routes.get["/api/device-file-list-all"]({ query: {} }, res);
  assert.equal(res.statusCode, 500);
});
test("device-file-list-all: ohne rmm.view weder Zustand noch Zähler, state wird ignoriert (M9)", async () => {
  const pool = fakePool([
    [/array_agg\(DISTINCT kind\)/, [{ kinds: [], locations: [] }]],
    [/count\(\*\) OVER/, [{ key: "g1", name: "PC", source: "general", total_count: 1 }]],
  ]);
  const app = fakeApp();
  register(app, { pool, hasPermission: () => false });
  const res = mockRes();
  await app.routes.get["/api/device-file-list-all"]({ query: { state: "offline" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.stateCounts, undefined);
  assert.equal(res.body.items[0].fleetState, undefined);
  assert.ok(!pool.calls.some((c) => /FROM rmm_agents a\s+JOIN general_devices gd/.test(c.sql)), "kein Lagebild ohne rmm.view");
  assert.ok(!pool.calls.find((c) => /OVER/.test(c.sql)).sql.includes("e.key = ANY"), "Zustandsfilter ignoriert");
});

test("device-file-list-all: ohne rmm.view wird auch der Merker-Filter (flag) ignoriert, kein Lagebild", async () => {
  const pool = fakePool([
    [/array_agg\(DISTINCT kind\)/, [{ kinds: [], locations: [] }]],
    [/count\(\*\) OVER/, [{ key: "g1", name: "PC", source: "general", total_count: 1 }]],
  ]);
  const app = fakeApp();
  register(app, { pool, hasPermission: () => false });
  const res = mockRes();
  await app.routes.get["/api/device-file-list-all"]({ query: { flag: "updates" } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!pool.calls.some((c) => /FROM rmm_agents a\s+JOIN general_devices gd/.test(c.sql)), "kein Lagebild ohne rmm.view");
  assert.ok(!pool.calls.find((c) => /OVER/.test(c.sql)).sql.includes("e.key = ANY"), "Merker-Filter ignoriert");
});

test("device-file/:key/tickets: reicht den Aufrufer als X-Console-Actor/-Groups an tickets weiter", async () => {
  require("@emha/stack-core/service-auth-testkit").install("doku");
  const pool = fakePool([[/FROM customers/, [{ central_id: "c-1" }]], [/device_key_aliases/, []]]);
  const app = fakeApp();
  const impl = fakeFetch(() => json(200, { open: [], closed: [] }));
  register(app, { pool, fetchImpl: impl, callerOf: () => ({ actor: "moritz.häberle", groups: ["admins", "x"] }) });
  await app.routes.get["/api/customers/:id/device-file/:key/tickets"]({ params: { id: "1", key: "g1" } }, mockRes());
  const h = impl.calls[0].options.headers;
  assert.equal(Buffer.from(h["X-Console-Actor"], "latin1").toString("utf8"), "moritz.häberle");
  assert.equal(h["X-Console-Groups"], "admins|x");
  require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
});

// --- Live-Check B3: Typ-Filter ohne Beachtung der Schreibweise, Auswahlliste ohne Doppelte -------------------------
test("allDevicesFilter: Typ vergleicht ohne Beachtung der Schreibweise (server = Server)", () => {
  const { allDevicesFilter } = require("./device-file-routes");
  const f = allDevicesFilter({ type: "server" });
  assert.equal(f.where.length, 1);
  assert.match(f.where[0], /lower\(e\.kind\) = lower\(\$1\)/);
  assert.deepEqual(f.params, ["server"]);
});
test("mergeCase: Schreibweisen desselben Worts werden ein Eintrag, die mit großem Anfangsbuchstaben gewinnt", () => {
  const { mergeCase } = require("./device-file-routes");
  assert.deepEqual(mergeCase(["server", "Server", "switch", "Switch", "notebook", "Notebook", "Client"]), ["Server", "Switch", "Notebook", "Client"]);
  assert.deepEqual(mergeCase(["switch"]), ["switch"], "ohne große Variante bleibt die vorhandene");
  assert.deepEqual(mergeCase(null), []);
  assert.deepEqual(mergeCase(["Äpfel", "äpfel"]), ["Äpfel"], "auch Umlaute");
});
test("queryDeviceFileItemsAllCustomers: Typen der Auswahlliste ohne Doppelte (B3)", async () => {
  const pool = fakePool([
    [/array_agg\(DISTINCT kind\)/, [{ kinds: ["server", "Server", "Switch", "switch"], locations: [] }]],
    [/count\(\*\) OVER/, []],
  ]);
  const out = await queryDeviceFileItemsAllCustomers(pool, { page: 1, pageSize: 10 });
  assert.deepEqual(out.types, ["Server", "Switch"]);
});
