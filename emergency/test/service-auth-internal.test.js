"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Paket service-auth: interne Routen von emergency per Dienst-Token mit Absender je Route
// (Console customers, Systeme je Quelle und Vorfälle doku, Portal portal), alter Weg nur ohne
// strict, X-Doku-Actor nur vom legitimen Absender, App-Sperre am Caddy-Geheimnis.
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
const APPS = ["emergency", "customers", "doku", "tickets", "portal"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-service-auth-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("emergency");
process.env.SERVICE_KEY_EMERGENCY = KEYS.emergency.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");

const { createApp } = require("../server");
const sa = require("@emha/stack-core/service-auth");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "emergency", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });

let server;
let base;
const call = async (method, url, headers, body) => {
  const r = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.status;
};
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Absender je Route: Console customers, Systeme je Quelle und Vorfälle doku", async () => {
  assert.equal(await call("GET", "/api/internal/attention", T("customers")), 200);
  assert.equal(await call("GET", "/api/internal/attention", T("tickets")), 404);
  // Unbekannter Kunde → 404 auch für den richtigen Absender; der falsche Absender kommt gar nicht so weit.
  assert.equal(await call("GET", "/api/internal/customers/unbekannt/systems/by-source?key=g1", T("customers")), 404);
  assert.equal(await call("PUT", "/api/internal/customers/unbekannt/incidents/doku/1", T("tickets"), { title: "x" }), 404);
  assert.equal(await call("GET", "/api/internal/attention", { "X-Internal-Auth": "central-secret" }), 404, "strikt ist Standard");
});

test("strikt: altes Geheimnis aus, Token weiter; App-Sperre bleibt am Caddy-Geheimnis", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await call("GET", "/api/internal/attention", { "X-Internal-Auth": "central-secret" }), 404);
    assert.equal(await call("GET", "/api/internal/attention", T("customers")), 200);
    assert.equal(await call("GET", "/api/customers", { ...T("customers"), "X-Authentik-Username": "a" }), 403);
    assert.equal(await call("GET", "/api/customers", { "X-Internal-Auth": "test", "X-Authentik-Username": "a", "X-Authentik-Groups": "admins" }), 200);
  } finally {
    console.warn = warn;
  }
});

test("Absender: Notfall-Fakten aus doku mit Token (iss emergency, aud doku)", async () => {
  const { fetchDokuFacts } = require("../lib/doku-import");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({}), { status: 404 }); };
  await fetchDokuFacts({ baseUrl: "http://doku:3000", secret: "central-secret", centralId: "c-1", fetchImpl }).catch(() => {});
  assert.ok(seen, "Abruf ausgeführt");
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "doku", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "emergency" });
});
