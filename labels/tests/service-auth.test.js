// Paket service-auth: labels nimmt keine Dienstaufrufe an (nur die App-Sperre, Caddy-Geheimnis),
// ruft aber doku (Geräte) und customers (Kunden) auf — mit Dienst-Token für das jeweilige Ziel.
"use strict";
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
const sa = require("../lib/service-auth");

test("Geräte aus doku: Token (iss labels, aud doku) und im Übergang das Geheimnis", async () => {
  const { createDokuProxy } = require("../lib/doku-proxy");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ devices: [] }), { status: 200 }); };
  await createDokuProxy({ secret: "cust", fetchImpl, log: { warn() {} } }).devices("c-1");
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "doku", env: process.env }), { ok: true, iss: "labels" });
  assert.equal(seen["X-Internal-Auth"], "cust");
});

test("App-Sperre bleibt am Caddy-Geheimnis (hasLegacySecret), keine Dienst-Route", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /if \(!serviceAuth\.hasLegacySecret\(req, INTERNAL_SECRET\)\) \{/);
  assert.doesNotMatch(src, /\/api\/internal/);
});
