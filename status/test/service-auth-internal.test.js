// Paket service-auth: interne Routen von status mit Dienst-Token (Absender je Route), alter Weg nur
// ohne strict, und status liest doku:/metrics mit Token statt mit DOKU_INTERNAL_SECRET.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const APPS = ["status", "customers", "doku", "lookup", "tickets"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-service-auth-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
process.env.SERVICE_KEY_STATUS = KEYS.status.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");
delete process.env.DOKU_INTERNAL_SECRET;

const { createApp } = require("../server");
const sa = require("@emha/stack-core/service-auth");
const { runInternalCheck } = require("../lib/internal-checks");

const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "status", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });
let server;
let base;
const get = async (url, headers) => (await fetch(base + url, { headers })).status;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Absender je Route: Console customers, Monitore doku/lookup", async () => {
  assert.equal(await get("/api/internal/attention", T("customers")), 200);
  assert.equal(await get("/api/internal/attention", { ...T("tickets"), "X-Console-Groups": "admins" }), 404);
  assert.equal(await get("/api/internal/monitors/states?ids=1", T("lookup")), 200);
  assert.equal(await get("/api/internal/monitors/states?ids=1", T("doku")), 200);
  assert.equal(await get("/api/internal/monitors/states?ids=1", T("customers")), 404);
  assert.equal(await get("/api/internal/monitors/by-target?targets=x", T("lookup")), 404, "by-target nur doku");
  assert.equal(await get("/api/internal/attention", { "X-Internal-Auth": "cust-secret" }), 404, "strikt ist Standard");
});

test("strikt: CUSTOMERS_INTERNAL_SECRET öffnet nichts mehr, Token schon; App-Sperre bleibt am Caddy-Geheimnis", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await get("/api/internal/attention", { "X-Internal-Auth": "cust-secret" }), 404);
    assert.equal(await get("/api/internal/attention", T("customers")), 200);
    assert.equal(await get("/api/monitors", { ...T("customers"), "X-Authentik-Username": "a" }), 403);
  } finally {
    console.warn = warn;
  }
});

test("rmm-queue: doku:/metrics mit Token (aud doku), kein altes Geheimnis", async () => {
  const orig = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, headers: init.headers }; return new Response("commands_queued 0\ncommands_oldest_queued_seconds 0\n", { status: 200 }); };
  try {
    const r = await runInternalCheck("rmm-queue");
    assert.equal(r.up, true);
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(seen.url, "http://doku:3000/metrics");
  assert.deepEqual(sa.verifyServiceToken(seen.headers["X-Service-Token"], { aud: "doku", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "status" });
  assert.equal(seen.headers["X-Internal-Auth"], undefined);
});
