// Paket service-auth: interne Routen von runbooks per Dienst-Token mit Absender je Route
// (Console customers, Regeln/Durchläufe tickets, Geräteakte/Offboarding doku, Übungen emergency,
// Portal portal), alter Weg nur ohne strict, App-Sperre am Caddy-Geheimnis; Rückkanal an tickets
// mit Token.
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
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
const APPS = ["runbooks", "customers", "tickets", "doku", "emergency", "status"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-service-auth-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
process.env.SERVICE_KEY_RUNBOOKS = KEYS.runbooks.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");

const { createApp } = require("../server");
const sa = require("@emha/stack-core/service-auth");

const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "runbooks", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });
let server;
let base;
const get = async (url, headers) => (await fetch(base + url, { headers })).status;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Absender je Route", async () => {
  assert.equal(await get("/api/internal/attention", T("customers")), 200);
  assert.equal(await get("/api/internal/attention", T("tickets")), 404);
  assert.equal(await get("/api/internal/rules?category=x", T("tickets")), 200);
  assert.equal(await get("/api/internal/rules?category=x", T("doku")), 404);
  assert.notEqual(await get("/api/internal/offboarding?user=a", T("doku")), 404);
  assert.equal(await get("/api/internal/offboarding?user=a", T("status")), 404);
  assert.equal(await get("/api/internal/exercise-templates", T("emergency")), 200);
  assert.equal(await get("/api/internal/exercise-templates", T("customers")), 404);
  assert.equal(await get("/api/internal/attention", { "X-Internal-Auth": "central-secret" }), 404, "strikt ist Standard");
});

test("strikt: altes Geheimnis aus, Token weiter; App-Sperre bleibt am Caddy-Geheimnis", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await get("/api/internal/attention", { "X-Internal-Auth": "central-secret" }), 404);
    assert.equal(await get("/api/internal/attention", T("customers")), 200);
    assert.equal(await get("/api/runbooks", { ...T("customers"), "X-Authentik-Username": "a" }), 403);
  } finally {
    console.warn = warn;
  }
});

test("Absender: Geräteliste an doku mit Token (iss runbooks, aud doku)", async () => {
  const { fetchDevices } = require("../lib/doku-devices");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ devices: [] }), { status: 200 }); };
  await fetchDevices("c-1", { secret: "central-secret", fetchImpl });
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "doku", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "runbooks" });
});
