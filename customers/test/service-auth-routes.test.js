// Paket service-auth: interne API des Kundenstamms mit Dienst-Token (Aufrufer = iss), Allowlist je
// Route gegen iss, Portal-Pfade nur iss portal, strict lehnt den alten Weg ab; Fan-out schickt Tokens.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { setup, caller, listen } = require("./helper");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const KEYS = Object.fromEntries(["customers", "tickets", "settings", "portal", "go"].map((a) => [a, pair()]));

setup("customers-serviceauth-");
process.env.SERVICE_KEY_CUSTOMERS = KEYS.customers.priv;
process.env.SERVICE_PUBKEYS = Object.entries(KEYS).map(([a, k]) => `${a}:${k.pub}`).join(",");
process.env.PORTAL_API_SECRET = "portal-sec";
const { createApp } = require("../server");
const sa = require("../lib/service-auth");
const { callModule } = require("../lib/console/fanout");

const quietLog = () => { const msgs = []; return { msgs, warn: (m) => msgs.push(String(m)), log: () => {} }; };
const token = (iss, aud = "customers") => sa.signServiceToken({ iss, aud, env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } });
const T = (iss) => ({ "X-Service-Token": token(iss) });

let server;
let base = "";
const call = caller(() => base);
const log = quietLog();

before(async () => {
  server = await listen(createApp({ appSecrets: new Map([["settings", "s-sec"]]), log }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Token ohne jedes Geheimnis: Aufrufer = iss, Allowlist gilt (Übergang: alter Weg, strict: 403)", async () => {
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: T("tickets") })).status, 200);
  assert.equal((await call("GET", "/api/internal/tags", { headers: T("settings") })).status, 200);
  // Nicht erlaubt: im Übergang entscheidet der alte Weg (hier kein Geheimnis → 401) und es wird protokolliert.
  assert.equal((await call("POST", "/api/internal/tags", { headers: T("go"), body: { name: "vip" } })).status, 401);
  assert.ok(log.msgs.some((m) => /Allowlist würde go \(Dienst-Token\)/.test(m)));
  // Glocke: nur settings — der Name kommt aus dem Token, ein X-Origin-App: settings hilft tickets nicht.
  assert.equal((await call("POST", "/api/internal/inbox", { headers: { ...T("tickets"), "X-Origin-App": "settings" }, body: {} })).status, 401);
  assert.notEqual((await call("POST", "/api/internal/inbox", { headers: T("settings"), body: {} })).status, 403);
  process.env.SERVICE_AUTH_STRICT = "1";
  try {
    const denied = await call("POST", "/api/internal/tags", { headers: T("go"), body: { name: "vip" } });
    assert.equal(denied.status, 403);
    assert.match(denied.data.error, /Dienst go darf/);
  } finally {
    delete process.env.SERVICE_AUTH_STRICT;
  }
});

test("abgelaufenes, wiederholtes oder fremd adressiertes Token öffnet nichts", async () => {
  const t = token("tickets");
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Service-Token": t } })).status, 200);
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Service-Token": t } })).status, 401, "Wiederholung");
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Service-Token": token("tickets", "doku") } })).status, 401, "aud doku");
  const old = sa.signServiceToken({ iss: "tickets", aud: "customers", now: Date.now() - 10 * 60 * 1000, env: { SERVICE_KEY_TICKETS: KEYS.tickets.priv } });
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Service-Token": old } })).status, 401, "abgelaufen");
});

test("Portal-Pfade: nur iss portal (sonst 404 wie bisher), Übergang mit PORTAL_API_SECRET", async () => {
  const body = { email: "niemand@example.test" };
  assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: T("portal"), body })).status, 200);
  assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: T("tickets"), body })).status, 404);
  assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: { "X-Internal-Auth": "portal-sec" }, body })).status, 200);
  assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: { "X-Internal-Auth": "test" }, body })).status, 404);
});

test("strict: alter Weg → 401 (eigenes wie gemeinsames Geheimnis), Token weiter 200", async () => {
  process.env.SERVICE_AUTH_STRICT = "1";
  try {
    assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "test", "X-Origin-App": "tickets" } })).status, 401);
    assert.equal((await call("GET", "/api/internal/tags", { headers: { "X-Internal-Auth": "s-sec", "X-Stack-Caller": "settings" } })).status, 401);
    assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: { "X-Internal-Auth": "portal-sec" }, body: { email: "x@example.test" } })).status, 404);
    assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: T("tickets") })).status, 200);
    assert.ok(log.msgs.some((m) => /^service-auth: legacy abgelehnt tickets \/api\/internal\/customers$/.test(m)), log.msgs.join("\n"));
    // Die Oberfläche (Caddy → customers) bleibt am Geheimnis, auch unter strict.
    const ui = await call("GET", "/api/tags", { headers: { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" } });
    assert.equal(ui.status, 200);
  } finally {
    delete process.env.SERVICE_AUTH_STRICT;
  }
});

test("Fan-out: Token je Modul (aud = Slug, auch wenn der Dienst anders heißt)", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, headers: init.headers }); return new Response(JSON.stringify({ items: [] }), { status: 200 }); };
  await callModule("sites-gateway", "/api/internal/attention", { secret: "test", aud: "sites", fetchImpl });
  await callModule("tickets", "/api/internal/attention", { secret: "test", fetchImpl });
  const env = { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS };
  assert.equal(seen[0].url, "http://sites-gateway:3000/api/internal/attention");
  assert.deepEqual(sa.verifyServiceToken(seen[0].headers["X-Service-Token"], { aud: "sites", env }), { ok: true, iss: "customers" });
  assert.deepEqual(sa.verifyServiceToken(seen[1].headers["X-Service-Token"], { aud: "tickets", env }), { ok: true, iss: "customers" });
  assert.equal(seen[1].headers["X-Internal-Auth"], "test", "Übergang: altes Geheimnis reist mit");
});
