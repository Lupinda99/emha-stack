// Paket service-auth: share/server.js startet beim Laden (fester Port, Datenverzeichnis) und ist
// deshalb nicht als App testbar — hier wird die Verdrahtung geprüft (jede interne Route mit
// Absenderliste, Nutzer-Kopfzeilen nur vom Kundenstamm, App-Sperre am Caddy-Geheimnis), und die
// Prüfung selbst mit der Bibliothekskopie dieser App. Gegen den laufenden Container:
// test/integration.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "..", "..", "server.js"), "utf8");

test("jede interne Route prüft ein Dienst-Token mit ihrer Absenderliste", () => {
  const expected = {
    "/api/internal/customers/:centralId/summary": '["customers"]',
    "/api/internal/tickets/:number/shares": '["tickets"]',
    "/api/internal/attention": '["customers"]',
    "/api/internal/search": '["customers"]',
    // Welle A: Outbox des Ereignis-Rückgrats (P2), Aktionskatalog (P5), Chip „Verknüpft" (P4).
    "/api/internal/events/outbox-status": '["customers"]',
    "/api/internal/events/outbox-retry": '["customers"]',
    "/api/internal/assistant-catalog": '["customers"]',
    "/api/internal/related": '["customers"]',
    // Welle C: Export-Paket der Kundenakte (P13) nur für den Kundenstamm.
    "/api/internal/export": '["customers"]',
  };
  const routes = [...src.matchAll(/app\.(get|post|put|delete)\("(\/api\/internal[^"]*)"[^\n]*\n\s*if \(!customersAuthOk\(req, (\[[^\]]*\])\)\)/g)];
  assert.deepEqual(Object.fromEntries(routes.map((m) => [m[2], m[3]])), expected);
  assert.equal((src.match(/app\.(get|post|put|delete)\("\/api\/internal/g) || []).length, Object.keys(expected).length, "keine interne Route ohne Prüfung");
  assert.match(src, /function customersAuthOk\(req, allow\) \{\n\s*return serviceAuth\.authenticateService\(req, \{ app: "share", allow, legacy: CUSTOMERS_INTERNAL_SECRET \}\)\.ok;/);
});

test("Nutzer-Kopfzeilen nur vom Kundenstamm, App-Sperre dauerhaft am Caddy-Geheimnis", () => {
  assert.match(src, /async function consoleVisibility\(req\) \{\n[^\n]*\n\s*if \(!serviceAuth\.trustCallerContext\(req, \["customers"\]\)\) return \(\) => false;/);
  // App-Sperre aus @emha/stack-core/http (appLock = serviceAuth.hasLegacySecret, packages/stack-core/test).
  assert.match(src, /app\.use\(appLock\(INTERNAL_SECRET\)\);/);
});

test("Prüfung mit der Bibliothekskopie: customers ja, tickets nur für Ticket-Freigaben", () => {
  const sa = require("@emha/stack-core/service-auth");
  const pair = () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    return { priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), pub: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
  };
  const K = { share: pair(), customers: pair(), tickets: pair() };
  const env = { SERVICE_KEY_SHARE: K.share.priv, SERVICE_PUBKEYS: Object.entries(K).map(([a, k]) => `${a}:${k.pub}`).join(",") };
  const req = (iss) => {
    const t = sa.signServiceToken({ iss, aud: "share", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: K[iss].priv } });
    return { method: "GET", originalUrl: "/api/internal/attention", get: (n) => (n.toLowerCase() === "x-service-token" ? t : undefined) };
  };
  const log = { warn() {} };
  assert.equal(sa.authenticateService(req("customers"), { app: "share", allow: ["customers"], legacy: "alt", env, log }).ok, true);
  assert.equal(sa.authenticateService(req("tickets"), { app: "share", allow: ["customers"], legacy: "alt", env, log }).ok, false);
  assert.equal(sa.authenticateService(req("tickets"), { app: "share", allow: ["tickets"], legacy: "alt", env, log }).ok, true);
});
