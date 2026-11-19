// Paket service-auth: lookup/server.js startet beim Laden und ist nicht als App testbar — geprüft
// werden die Verdrahtung (interne Pfade nur vom Kundenstamm, App-Sperre am Caddy-Geheimnis) und
// die Absender (Monitor-Übernahme an status mit Token).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("lookup"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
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
const K = { lookup: pair(), status: pair(), customers: pair() };
process.env.SERVICE_KEY_LOOKUP = K.lookup.priv;
process.env.SERVICE_PUBKEYS = Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",");
const sa = require("@emha/stack-core/service-auth");
const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

test("Verdrahtung: /api/internal per Token (Kachel und attention nur customers, Protokoll nur settings), App-Sperre am Caddy-Geheimnis", () => {
  assert.match(src, /INTERNAL_CALLERS = \[\[\/\^\\\/customers\\\/\[\^\/\]\+\\\/summary\\\/\?\$\/, \["customers"\]\], \[\/\^\\\/attention\\\/\?\$\/, \["customers"\]\], \[\/\^\\\/audit-export\\\/\?\$\/, \["settings"\]\]\]/);
  assert.match(src, /serviceAuth\.authenticateService\(req, \{ app: "lookup", allow: hit \? hit\[1\] : undefined \}\)/);
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ""), /legacy:|CUSTOMERS_INTERNAL_SECRET/, "kein Rückfall auf ein Dienst-Geheimnis");
  // App-Sperre aus @emha/stack-core/http (appLock = serviceAuth.hasLegacySecret, packages/stack-core/test).
  assert.match(src, /app\.use\(appLock\(INTERNAL_SECRET\)\);/);
  const internalUse = src.indexOf('app.use("/api/internal"');
  for (const route of ["/api/internal/customers/:centralId/summary", "/api/internal/attention"]) {
    assert.ok(src.indexOf(`app.get("${route}"`) > internalUse, `${route} hinter der Prüfung`);
  }
});

test("Absender: Monitor-Übernahme an status mit Token (iss lookup, aud status) ohne altes Geheimnis", async () => {
  const { createStatusLink } = require("../lib/status-link");
  const orig = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, headers: init.headers }; return new Response(JSON.stringify({ ok: true, monitorId: 1 }), { status: 200 }); };
  try {
    await createStatusLink({ baseUrl: "http://status:3000", secret: "cust" }).createMonitor({ host: "example.test", type: "ssl" });
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(seen.url, "http://status:3000/api/internal/monitors/from-lookup");
  assert.deepEqual(sa.verifyServiceToken(seen.headers["X-Service-Token"], { aud: "status", env: process.env }), { ok: true, iss: "lookup" });
  assert.equal(seen.headers["X-Internal-Auth"], undefined);
});
