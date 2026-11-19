// Paket service-auth: pass nimmt keine Dienstaufrufe an (nur die App-Sperre, Caddy-Geheimnis),
// fragt aber settings nach Rechten — mit Dienst-Token (iss pass, aud settings).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("pass", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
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
const K = { pass: pair(), settings: pair() };
process.env.SERVICE_KEY_PASS = K.pass.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",");
process.env.SETTINGS_URL = "http://settings:3000";

test("Rechte aus settings: Token (iss pass, aud settings) ohne altes Geheimnis", async () => {
  const sa = require("@emha/stack-core/service-auth");
  const perms = require("@emha/stack-core/stack-perms");
  const orig = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, headers: init.headers }; return new Response(JSON.stringify({ source: "standard", roles: [], permissions: [] }), { status: 200 }); };
  try {
    await perms.permissionsFor("a.schmidt");
  } finally {
    globalThis.fetch = orig;
  }
  assert.match(seen.url, /^http:\/\/settings:3000\/api\/internal\/permissions\?user=a\.schmidt$/);
  assert.deepEqual(sa.verifyServiceToken(seen.headers["X-Service-Token"], { aud: "settings", env: process.env }), { ok: true, iss: "pass" });
  assert.equal(seen.headers["X-Internal-Auth"], undefined);
});

test("App-Sperre bleibt am Caddy-Geheimnis, Identität per configure", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  // App-Sperre aus @emha/stack-core/http (appLock = serviceAuth.hasLegacySecret, packages/stack-core/test).
  assert.match(src, /app\.use\(appLock\(INTERNAL_SECRET\)\);/);
  assert.match(src, /serviceAuth\.configure\(\{ app: "pass" \}\)/);
});
