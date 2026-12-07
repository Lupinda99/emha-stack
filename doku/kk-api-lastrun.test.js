// Nachzug Welle 4 (Review doku Nr. 3, Auftrag A3): öffentliche RMM-API — `lastRun` eines GLOBALEN
// Jobs nennt Zielzahlen über alle Kunden und die Kennung eines Laufs, den runOne für Beschränkte mit
// 404 ablehnt. Für beschränkte Schlüsselbesitzer fällt `lastRun` bei globalen Jobs weg (wie die
// Zielzähler der Oberfläche, rmm/jobs-routes.js targetCountScope). Ohne Datenbank.
"use strict";
const sat = require("@emha/stack-core/service-auth-testkit");
sat.install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
const scopes = createScope({
  app: "doku", isAdmin: () => false, username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA), enforce: () => mode, onDeny: () => {},
});

function mkReq(path, headers) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method: "GET", path, originalUrl: path, ip: "10.0.0.5", query: {}, headers: h, get: (n) => h[n.toLowerCase()], header: (n) => h[n.toLowerCase()] };
}
function run(mw, req) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.set = (k, v) => { res.headers[k] = v; return res; };
    res.json = (b) => { res.body = b; resolve(res); return res; };
    res.end = () => { resolve(res); return res; };
    mw(req, res, (err) => resolve({ statusCode: 599, err }));
  });
}

const JOB_ROWS = [
  { id: 7, customer_id: null, name: "Global", steps: [], enabled: true, last_run_id: 70, last_run_finished: null, last_run_counts: { success: 40, failed: 3 } },
  { id: 5, customer_id: 1, central_id: CA, customer_name: "A", name: "Eigen", steps: [], enabled: true, last_run_id: 50, last_run_finished: null, last_run_counts: { success: 2 } },
];
const pool = { query: async (sql, p) => {
  if (/FROM rmm_jobs j/.test(sql)) return { rows: /j\.id = \$1/.test(sql) ? JOB_ROWS.filter((r) => r.id === p[0]) : JOB_ROWS };
  return { rows: [] };
} };
const mw = require("./lib/rmm-api").rmmApiRouter({
  getPool: () => pool, dispatch: async () => ({ status: 500 }),
  ownerPermissions: async () => new Set(["rmm.view"]),
  ownerScope: (u) => scopes.forUser(u, [], undefined),
  customerSummary: async () => ({}), customerHealth: async () => null,
});
const call = async (account, path) => {
  const w = console.warn; console.warn = () => {};
  try { return await run(mw, mkReq(path, sat.headers("tickets", "doku", { "X-Api-Actor": account.username }))); } finally { console.warn = w; }
};

test("API /jobs: globaler Job ohne lastRun für Beschränkte, eigener Job und Unbeschränkte wie bisher", async () => {
  mode = "on";
  const list = await call(kit.ACCOUNTS.nurA, "/jobs");
  assert.equal(list.statusCode, 200);
  const glob = list.body.data.find((j) => j.id === 7);
  const own = list.body.data.find((j) => j.id === 5);
  assert.equal(glob.lastRun, null, "keine Zahlen über fremde Kunden, keine Lauf-ID");
  assert.equal(own.lastRun.id, 50);
  const one = await call(kit.ACCOUNTS.nurA, "/jobs/7");
  assert.equal(one.body.data.lastRun, null);

  const all = await call(kit.ACCOUNTS.unbeschraenkt, "/jobs");
  assert.deepEqual(all.body.data.find((j) => j.id === 7).lastRun.counts, { success: 40, failed: 3 });

  mode = "log";
  const lg = await call(kit.ACCOUNTS.nurA, "/jobs");
  assert.equal(lg.body.data.find((j) => j.id === 7).lastRun.id, 70, "log nimmt nichts weg");
  mode = "on";
});
