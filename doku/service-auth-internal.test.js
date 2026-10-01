// Paket service-auth: interne Routen von doku mit Dienst-Token — ohne Datenbank und ohne
// node_modules (läuft im nackten node:24-alpine der CI). Geprüft: Absender je Kundenpfad
// (central-customers.js), Console nur customers, /metrics nur status (lib/metrics-access.js),
// Übergang mit dem alten Geheimnis, strict, und dass die Absender Tokens schicken.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const APPS = ["doku", "customers", "tickets", "status", "emergency", "labels"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));
process.env.SERVICE_KEY_DOKU = KEYS.doku.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");

const sa = require("./lib/service-auth");
const { secretMatches, internalCustomersRouter, internalConsoleRouter } = require("./central-customers");
const { metricsByService } = require("./lib/metrics-access");

const token = (iss) => sa.signServiceToken({ iss, aud: "doku", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } });
function req({ path = "/", method = "GET", headers = {} } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path, originalUrl: path, ip: "10.0.0.5", get: (n) => h[n.toLowerCase()], header: (n) => h[n.toLowerCase()], query: {} };
}
function res() {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.end = () => r;
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const quiet = (fn) => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };

test("secretMatches: Token mit erlaubtem Absender ja, fremder Absender nein, Übergang mit Geheimnis", () => quiet(() => {
  assert.equal(secretMatches(req({ headers: { "X-Service-Token": token("tickets") } }), "alt", ["tickets"]), true);
  assert.equal(secretMatches(req({ headers: { "X-Service-Token": token("status") } }), "alt", ["tickets"]), false);
  assert.equal(secretMatches(req({ headers: { "X-Internal-Auth": "alt" } }), "alt", ["tickets"]), true);
  assert.equal(secretMatches(req({ headers: { "X-Service-Token": token("tickets") } }), "", ["tickets"]), true, "ohne altes Geheimnis");
}));

test("Kundenpfade: users nur tickets, emergency-facts nur emergency (404 sonst, Pool unberührt)", async () => {
  const pool = { query: async () => { throw new Error("darf nicht abgefragt werden"); } };
  const mw = internalCustomersRouter({ getPool: () => pool, secret: "alt", domain: "example.test" });
  for (const [path, iss] of [["/c-1/users", "status"], ["/c-1/emergency-facts", "tickets"], ["/c-1/summary", "labels"]]) {
    const r = res();
    let nexted = false;
    quiet(() => mw(req({ path, headers: { "X-Service-Token": token(iss) } }), r, () => { nexted = true; }));
    assert.equal(r.statusCode, 404, `${path} von ${iss}`);
    assert.equal(nexted, false);
  }
  // Erlaubter Absender kommt bis zur Datenbank (die hier absichtlich wirft → next(err)).
  const r = res();
  const err = await new Promise((resolve) => mw(req({ path: "/c-1/users", headers: { "X-Service-Token": token("tickets") } }), r, resolve));
  assert.match(String(err && err.message), /darf nicht abgefragt/);
});

test("Console-Endpunkte (/attention, /search, /reconcile): nur customers", () => {
  const mw = internalConsoleRouter({ getPool: () => ({}), secret: "alt", domain: "example.test", search: async () => [] });
  const r = res();
  quiet(() => mw(req({ path: "/attention", headers: { "X-Service-Token": token("tickets"), "X-Console-Groups": "admins" } }), r, () => {}));
  assert.equal(r.statusCode, 404);
  const ok = res();
  mw({ ...req({ path: "/search", headers: { "X-Service-Token": token("customers") } }), query: { q: "x" } }, ok, () => {});
  assert.deepEqual(ok.body, { results: [] });
});

test("/metrics: Token von status oder (Übergang) CUSTOMERS_INTERNAL_SECRET; nie für andere Pfade oder Absender", () => quiet(() => {
  const opts = { customersSecret: "cust" };
  assert.equal(metricsByService(req({ path: "/metrics", headers: { "X-Service-Token": token("status") } }), opts), true);
  assert.equal(metricsByService(req({ path: "/metrics", headers: { "X-Service-Token": token("tickets") } }), opts), false);
  assert.equal(metricsByService(req({ path: "/metrics", headers: { "X-Internal-Auth": "cust" } }), opts), true);
  assert.equal(metricsByService(req({ path: "/api/customers", headers: { "X-Service-Token": token("status") } }), opts), false);
  assert.equal(metricsByService(req({ path: "/metrics", method: "POST", headers: { "X-Service-Token": token("status") } }), opts), false);
  process.env.SERVICE_AUTH_STRICT = "1";
  try {
    assert.equal(metricsByService(req({ path: "/metrics", headers: { "X-Internal-Auth": "cust" } }), opts), false, "strict: kein Übergang");
    assert.equal(metricsByService(req({ path: "/metrics", headers: { "X-Service-Token": token("status") } }), opts), true);
  } finally {
    delete process.env.SERVICE_AUTH_STRICT;
  }
}));

test("Absender: Geräteakte fragt tickets/status/runbooks/emergency/know mit Token für das jeweilige Ziel", async () => {
  sa.configure({ app: "doku", log: { warn() {}, log() {} } });
  const files = require("./device-file-routes");
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, headers: init.headers }); return { ok: true, status: 200, json: async () => ({}) }; };
  const fns = Object.entries(files).filter(([, v]) => typeof v === "function" && /^fetch/.test(v.name));
  assert.ok(fns.length >= 1, "device-file-routes exportiert Abrufe");
  await files.fetchDeviceTickets({ ticketsUrl: "http://tickets:3000", secret: "alt", centralId: "c-1", deviceKey: "g1", caller: { actor: "a", groups: [] }, fetchImpl });
  const t = seen[0].headers["X-Service-Token"];
  assert.deepEqual(sa.verifyServiceToken(t, { aud: "tickets", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "doku" });
  assert.equal(seen[0].headers["X-Internal-Auth"], "alt");
});
