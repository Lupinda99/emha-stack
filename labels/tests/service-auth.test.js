// Paket service-auth: labels nimmt als Dienstaufruf nur den Aktionskatalog an (Welle A, P5: vom
// Kundenstamm, sonst die App-Sperre mit dem Caddy-Geheimnis), ruft aber doku (Geräte) und customers
// (Kunden) auf — mit Dienst-Token für das jeweilige Ziel.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("labels"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const K = { labels: pair(), doku: pair() };
process.env.SERVICE_KEY_LABELS = K.labels.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",");
const sa = require("@emha/stack-core/service-auth");

test("Geräte aus doku: Token (iss labels, aud doku), kein altes Geheimnis", async () => {
  const { createDokuProxy } = require("../lib/doku-proxy");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ devices: [] }), { status: 200 }); };
  await createDokuProxy({ secret: "cust", fetchImpl, log: { warn() {} } }).devices("c-1");
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "doku", env: process.env }), { ok: true, iss: "labels" });
  assert.equal(seen["X-Internal-Auth"], undefined, "mit Token kein altes Geheimnis");
});

test("App-Sperre bleibt am Caddy-Geheimnis (hasLegacySecret), einzige Dienst-Route ist der Aktionskatalog", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  // App-Sperre aus @emha/stack-core/http (appLock = serviceAuth.hasLegacySecret, packages/stack-core/test).
  assert.match(src, /app\.use\(appLock\(INTERNAL_SECRET\)\);/);
  const routes = [...src.matchAll(/app\.(get|post|put|delete|use)\(\s*"(\/api\/internal[^"]*)"/g)].map((m) => m[2]);
  assert.deepEqual(routes, ["/api/internal/assistant-catalog"]);
  assert.match(src, /serviceAuth\.serviceAuth\(\{ app: "labels", allow: \["customers"\], rejectStatus: 404 \}\)/);
  assert.doesNotMatch(src, /["'`]X-Internal-Auth["'`]/, "kein roher Vergleich mit dem alten Header");
});

test("Aktionskatalog: nur der Kundenstamm per Token, sonst 404", () => {
  const C = pair();
  const env2 = { ...process.env, SERVICE_PUBKEYS: `${process.env.SERVICE_PUBKEYS},customers:${C.pub}` };
  const run = (headers) => {
    let status = 0;
    let passed = false;
    const req = { method: "GET", originalUrl: "/api/internal/assistant-catalog", get: (n) => headers[n.toLowerCase()] };
    const res = { status(c) { status = c; return this; }, end() { return this; }, type() { return this; }, send() { return this; } };
    sa.serviceAuth({ app: "labels", allow: ["customers"], rejectStatus: 404, env: env2, log: { warn() {}, log() {} } })(req, res, () => { passed = true; });
    return passed ? 200 : status;
  };
  const token = (iss, k) => sa.signServiceToken({ iss, aud: "labels", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: k.priv } });
  assert.equal(run({ "x-service-token": token("customers", C) }), 200);
  assert.equal(run({ "x-service-token": token("doku", K.doku) }), 404, "doku darf den Katalog nicht abrufen");
  assert.equal(run({ "x-internal-auth": "cust" }), 404, "altes Geheimnis allein öffnet nichts (nur Tokens)");
  assert.equal(run({}), 404);
});
