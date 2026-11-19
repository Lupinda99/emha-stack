// „Verknüpft" (Paket objektref): GET /api/internal/related in doku (lib/related.js) — Kunde →
// Geräte, offene Alarme, Standorte, Zugangsdaten NUR ALS ZAHL; Gerät → Agent-Status, offene Alarme,
// Zugangsdaten als Zahl. Rechte des Aufrufers: ohne tool-doku nichts, Alarme/Agent nur mit rmm.view,
// Zugangsdaten nur mit doku.secrets. Gegen eine Pool-Attrappe (wie central-customers.test.js) —
// ohne node_modules ladbar.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildRelated, relatedRouter } = require("./lib/related");
const { parseRef } = require("@emha/stack-core/object-ref");

const C = "11111111-2222-3333-4444-555555555555";
const q = (ref, extra = {}) => ({ ref: parseRef(ref), customer: null, label: null, ...extra });
const ALL = new Set(["rmm.view", "doku.secrets"]);

function fakePool(rowsByPattern) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) if (pattern.test(sql)) return { rows };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

const CUSTOMER_FIXTURES = [
  [/FROM customers WHERE central_id/, [{ id: 7, central_id: C }]],
  [/AS n_devices/, [{ n_devices: 12 }]],
  [/FROM locations/, [{ id: 3, name: "Hauptsitz", total: "2" }, { id: 4, name: "Lager", total: "2" }]],
  [/FROM rmm_alerts/, [{ id: 9, title: "Festplatte voll", device_name: "SRV01", severity: "critical", status: "open", opened_at: new Date("2026-10-01T06:00:00Z"), total: "3" }]],
  [/FROM access_credentials/, [{ n: 4 }]],
];

test("Kunde: Geräte, Alarme, Standorte, Zugangsdaten als Zahl — mit allen Rechten", async () => {
  const pool = fakePool(CUSTOMER_FIXTURES);
  const groups = await buildRelated(pool, q(`emha:customers:customer:${C}`), { domain: "example.test", perms: ALL });
  const by = Object.fromEntries(groups.map((g) => [g.key, g]));
  assert.equal(by.devices.count, 12);
  assert.equal(by.devices.summary, "12 Geräte");
  assert.equal(by.devices.moreUrl, `https://doku.example.test/?customer=${C}#/geraete`);
  assert.equal(by.alerts.count, 3);
  assert.equal(by.alerts.summary, "3 offene Alarme");
  assert.deepEqual(by.alerts.items[0], { title: "SRV01: Festplatte voll", url: `https://doku.example.test/?customer=${C}#/alarme`, state: "offen", tone: "danger", when: "2026-10-01T06:00:00.000Z" });
  assert.equal(by.locations.count, 2);
  assert.equal(by.locations.items[0].ref, "emha:doku:location:3");
  assert.equal(by.credentials.count, 4);
  assert.equal(by.credentials.summary, "Zugangsdaten vorhanden");
  assert.equal(by.credentials.detail, "4 vorhanden");
  assert.deepEqual(by.credentials.items, [], "nie Namen oder Inhalte von Zugangsdaten");
  // Die Zugangsdaten-Abfrage zählt nur — sie liest keine Spalte mit Inhalt.
  const credSql = pool.calls.find((c) => /access_credentials/.test(c.sql)).sql;
  assert.match(credSql, /count\(\*\)/);
  assert.doesNotMatch(credSql, /passwort|benutzer|anwendung|portal/);
});

test("Kunde: ohne rmm.view keine Alarme, ohne doku.secrets keine Zugangsdaten (nicht einmal gefragt)", async () => {
  const pool = fakePool(CUSTOMER_FIXTURES);
  const groups = await buildRelated(pool, q(`emha:customers:customer:${C}`), { domain: "example.test", perms: new Set() });
  assert.deepEqual(groups.map((g) => g.key).sort(), ["devices", "locations"]);
  assert.ok(!pool.calls.some((c) => /rmm_alerts|access_credentials/.test(c.sql)));
});

test("Kunde: unbekannt, im Papierkorb oder inaktiv → nichts", async () => {
  const pool = fakePool([[/FROM customers WHERE central_id/, []]]);
  assert.deepEqual(await buildRelated(pool, q(`emha:customers:customer:${C}`), { domain: "example.test", perms: ALL }), []);
  assert.match(pool.calls[0].sql, /deleted_at IS NULL/);
  assert.match(pool.calls[0].sql, /active IS NOT FALSE/);
});

const DEVICE_FIXTURES = (over = {}) => [
  [/FROM general_devices gd/, over.device || [{ id: 12, name: "PC-12", has_pw: true, central_id: C }]],
  [/FROM rmm_agents/, over.agents || [{ id: 5, hostname: "PC-12", status: "active", last_contact: new Date(Date.now() - 60000) }]],
  [/FROM rmm_alerts/, over.alerts || []],
  [/FROM rmm_device_secrets/, [{ n: 2 }]],
];

test("Gerät: Agent online, Zugangsdaten als Zahl (eigenes Kennwort + BitLocker/LAPS)", async () => {
  const pool = fakePool(DEVICE_FIXTURES());
  const groups = await buildRelated(pool, q("emha:doku:device:g12", { customer: C }), { domain: "example.test", perms: ALL });
  const by = Object.fromEntries(groups.map((g) => [g.key, g]));
  assert.equal(by.agent.summary, "Agent online");
  assert.equal(by.agent.items[0].state, "online");
  assert.equal(by.agent.items[0].tone, "ok");
  assert.equal(by.agent.items[0].url, `https://doku.example.test/?customer=${C}&device=g12#/geraet`);
  assert.equal(by.credentials.count, 3);
  assert.equal(by.credentials.detail, "3 vorhanden");
  assert.deepEqual(by.credentials.items, []);
  assert.ok(!by.alerts, "keine offenen Alarme → keine Gruppe");
  const secretSql = pool.calls.find((c) => /rmm_device_secrets/.test(c.sql)).sql;
  assert.doesNotMatch(secretSql, /secret_enc|label|key_id/, "nur zählen");
});

test("Gerät: offline, Quarantäne, nie gemeldet — Zustand als Wort", async () => {
  const old = new Date(Date.now() - 3 * 3600 * 1000);
  const cases = [
    [{ status: "active", last_contact: old }, "offline", "danger", "Agent offline"],
    [{ status: "quarantined", last_contact: new Date() }, "Quarantäne", "warn", "Agent in Quarantäne"],
    [{ status: "active", last_contact: null }, "noch nie gemeldet", "warn", "Agent noch nie gemeldet"],
  ];
  for (const [agent, word, tone, summary] of cases) {
    const pool = fakePool(DEVICE_FIXTURES({ agents: [{ id: 5, hostname: "PC-12", ...agent }] }));
    const g = (await buildRelated(pool, q("emha:doku:device:g12"), { domain: "example.test", perms: ALL })).find((x) => x.key === "agent");
    assert.equal(g.items[0].state, word);
    assert.equal(g.items[0].tone, tone);
    assert.equal(g.summary, summary);
  }
});

test("Gerät: anderer Kunde als angegeben, Schrankgerät r<id> oder ohne Rechte → nichts bzw. nur Zahl", async () => {
  const other = fakePool(DEVICE_FIXTURES());
  assert.deepEqual(await buildRelated(other, q("emha:doku:device:g12", { customer: "99999999-2222-3333-4444-555555555555" }), { domain: "example.test", perms: ALL }), []);
  assert.deepEqual(await buildRelated(fakePool([]), q("emha:doku:device:r12"), { domain: "example.test", perms: ALL }), []);
  const none = fakePool(DEVICE_FIXTURES());
  assert.deepEqual(await buildRelated(none, q("emha:doku:device:g12"), { domain: "example.test", perms: new Set() }), []);
  assert.ok(!none.calls.some((c) => /rmm_agents|rmm_device_secrets|rmm_alerts/.test(c.sql)));
  assert.deepEqual(await buildRelated(fakePool([]), q("emha:tickets:ticket:1"), { domain: "example.test", perms: ALL }), [], "zu Tickets weiß doku nichts");
});

// --- Middleware: Auth, Prüfschritt, Rechte --------------------------------------------------------
function call(mw, { url, headers = {} }) {
  return new Promise((resolve) => {
    const u = new URL(url, "http://x");
    const req = { method: "GET", path: u.pathname, query: Object.fromEntries(u.searchParams), header: (n) => headers[n] || headers[n.toLowerCase()] || "" };
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, data: d }); },
      end() { resolve({ status: this.statusCode, data: null }); },
    };
    mw(req, res, () => resolve({ status: "next" }));
  });
}

test("Middleware: falsches Secret 404, ungültig 400, ohne Recht leer, sonst Gruppen", async () => {
  const pool = fakePool(CUSTOMER_FIXTURES);
  let perms = ALL;
  const mw = relatedRouter({ getPool: () => pool, secret: "s", domain: "example.test", permissionsOf: async () => perms });
  const ok = require("@emha/stack-core/service-auth-testkit").headers("customers", "doku");
  assert.equal((await call(mw, { url: `/?ref=emha:customers:customer:${C}`, headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  assert.equal((await call(mw, { url: "/?ref=emha:doku:device:x", headers: ok })).status, 400);
  assert.equal((await call(mw, { url: "/anders", headers: ok })).status, "next");
  perms = null;
  assert.deepEqual((await call(mw, { url: `/?ref=emha:customers:customer:${C}`, headers: ok })).data, { groups: [] });
  perms = ALL;
  const r = await call(mw, { url: `/?ref=emha:customers:customer:${C}`, headers: ok });
  assert.equal(r.status, 200);
  assert.ok(r.data.groups.length >= 3);
});
