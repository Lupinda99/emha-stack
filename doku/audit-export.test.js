// Zentrales Protokoll (P12): GET /api/internal/audit-export in doku — hängt im Console-Router
// (central-customers.js internalConsoleRouter) und damit hinter derselben Prüfung wie /attention
// (Dienst-Token von customers, sonst 404). Gemockter Pool wie in console-api.test.js: geprüft wird die
// Abfrage und was aus dem Ergebnis wird; die echte SQL prüft audit-export-db.test.js (TEST_DB).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { internalConsoleRouter } = require("./central-customers");
const { auditSources, SETTLE_SECONDS } = require("./lib/audit-source");
const L = require("@emha/stack-core/audit-export");

const ROWS = [
  { id: 11, created_at: new Date("2026-09-30T10:00:00Z"), actor: "a.schmidt@example.test", entity_type: "device", entity_name: "Drucker Empfang", action: "update", detail: "IP 192.168.1.20 → 192.168.1.21, Passwort: Sommer2026!", result: "ok", source_ip: "198.51.100.23", device_id: 7, agent_id: null, record_table: null, record_id: null, central_id: "kunde-zentral-1", settled: true },
  { id: 12, created_at: new Date("2026-09-30T10:01:00Z"), actor: "b.keller@example.test", entity_type: "credential", entity_name: "Router", action: "secret-revealed", detail: "", result: "ok", source_ip: "", device_id: null, agent_id: null, record_table: "access_credentials", record_id: 99, central_id: null, settled: true },
  { id: 13, created_at: new Date(), actor: "a.schmidt@example.test", entity_type: "device", entity_name: "Neu", action: "create", detail: "", result: "ok", source_ip: "", device_id: 8, agent_id: null, record_table: null, record_id: null, central_id: "kunde-zentral-1", settled: false },
  { id: 14, created_at: new Date("2026-09-30T09:00:00Z"), actor: "x", entity_type: "device", entity_name: "Alt", action: "update", detail: "", result: "ok", source_ip: "", device_id: 9, agent_id: null, record_table: null, record_id: null, central_id: null, settled: true },
];
function fakePool(rows = ROWS) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM audit_log a LEFT JOIN customers c/.test(sql)) return { rows: rows.filter((r) => r.id > params[0]).slice(0, params[2]) };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}
async function call(router, { path = "/audit-export", headers = {}, query = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method: "GET", path, query, header: (h) => lower[h.toLowerCase()], get: (h) => lower[h.toLowerCase()] };
  const out = { status: 200, headers: {}, nextCalled: false };
  const res = {
    status(s) { out.status = s; return this; },
    set(k, v) { out.headers[k] = v; return this; },
    json(b) { out.body = b; return this; },
    end() { return this; },
  };
  await new Promise((resolve, reject) => {
    const orig = res.json.bind(res);
    res.json = (b) => { orig(b); resolve(); return res; };
    res.end = () => { resolve(); return res; };
    router(req, res, (err) => (err ? reject(err) : ((out.nextCalled = true), resolve())));
  });
  return out;
}
function router(pool = fakePool()) {
  return internalConsoleRouter({ getPool: () => pool, secret: "geheim", domain: "example.test", search: async () => [], auditExport: L.createExportHandler({ app: "doku", sources: auditSources(() => pool) }) });
}

test("hinter der Console-Sperre: nur ein Token von settings, sonst 404", async () => {
  assert.equal((await call(router(), { headers: { "X-Internal-Auth": "falsch", "X-Stack-Caller": "settings" } })).status, 404);
  assert.equal((await call(router(), { headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "doku") })).status, 404, "fremder Absender scheitert schon an der Sperre");
  assert.equal((await call(router(), { headers: { "X-Internal-Auth": "geheim", "X-Stack-Caller": "settings" } })).status, 404, "altes Geheimnis allein → 404");
});

test("Normalform: Kunde zentral, IP-Präfix, Scrub, Kennung des Datensatzes, keine Kundennamen", async () => {
  const r = await call(router(), { headers: require("@emha/stack-core/service-auth-testkit").headers("settings", "doku") });
  assert.equal(r.status, 200);
  assert.equal(r.body.app, "doku");
  assert.deepEqual(r.body.entries.map((e) => e.sourceId), ["audit_log:11", "audit_log:12"], "Zeile 13 ist zu jung, 14 kommt erst nach ihr");
  const [dev, cred] = r.body.entries;
  assert.equal(dev.customerCentralId, "kunde-zentral-1");
  assert.equal(dev.entityId, "7");
  assert.equal(dev.detail.ip, "198.51.100.0/24");
  assert.equal(dev.detail.text, "IP 192.168.1.0/24 → 192.168.1.0/24, Passwort: [entfernt]");
  assert.equal(cred.entityId, "99");
  assert.equal(cred.detail.datensatz, "access_credentials");
  assert.deepEqual(L.decodeCursor(r.body.cursor), { audit_log: 12 });
});

test("Abfrage: Cursor, Wartezeit und Seitengröße als Parameter", async () => {
  const pool = fakePool();
  await call(router(pool), { headers: require("@emha/stack-core/service-auth-testkit").headers("settings", "doku"), query: { limit: "50", since: L.encodeCursor({ audit_log: 3 }) } });
  assert.deepEqual(pool.calls[0].params, [3, SETTLE_SECONDS, 50]);
});

test("andere Pfade laufen unverändert weiter", async () => {
  const r = await call(router(), { path: "/sonstwas", headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "doku") });
  assert.equal(r.nextCalled, true);
});
