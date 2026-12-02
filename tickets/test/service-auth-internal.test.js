// Paket service-auth: interne Routen von tickets mit Dienst-Token — Absender je Route (Console nur
// customers, Geräteakte/Offboarding nur doku, Alarme status/doku/lookup, Mail-Eingang settings,
// Anonymisieren customers, Runbook-Notiz runbooks, Portal portal), alter Weg nur ohne strict,
// Nutzer-Kopfzeilen nur vom legitimen Absender, App-Sperre bleibt am Caddy-Geheimnis.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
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
const APPS = ["tickets", "customers", "doku", "status", "lookup", "settings", "runbooks", "portal", "know"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-service-auth-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.SERVICE_KEY_TICKETS = KEYS.tickets.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const sa = require("@emha/stack-core/service-auth");

const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "tickets", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });
let server;
let base;
async function call(method, url, { body, headers = {} } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Console-Endpunkte: Token von customers ja, von anderen Diensten 404 (auch mit Gruppen-Kopfzeile)", async () => {
  assert.equal((await call("GET", "/api/internal/attention", { headers: T("customers") })).status, 200);
  assert.equal((await call("GET", "/api/internal/search?q=dru", { headers: T("customers") })).status, 200);
  assert.equal((await call("GET", "/api/internal/attention", { headers: { ...T("status"), "X-Console-Groups": "admins" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/devices/tickets?customer=x&device=g1", { headers: T("customers") })).status, 404, "Geräteakte nur doku");
  assert.notEqual((await call("GET", "/api/internal/devices/tickets?customer=x&device=g1", { headers: T("doku") })).status, 404);
  assert.notEqual((await call("GET", "/api/internal/offboarding?user=a.schmidt", { headers: T("doku") })).status, 404);
  assert.notEqual((await call("GET", "/api/internal/tickets/by-know-entry/1", { headers: T("know") })).status, 404);
});

test("Alarme: Token von status/doku/lookup statt TICKETS_ALERTS_SECRET; tickets selbst oder customers nicht", async () => {
  const body = { source: "status", externalId: "svc-auth-1", title: "Test-Alarm", state: "resolved" };
  assert.notEqual((await call("POST", "/api/internal/alerts", { headers: T("status"), body })).status, 404);
  assert.equal((await call("POST", "/api/internal/alerts", { headers: T("customers"), body })).status, 404);
  assert.equal((await call("POST", "/api/internal/alerts", { headers: { "X-Internal-Auth": "alerts-secret" }, body })).status, 404, "TICKETS_ALERTS_SECRET öffnet nichts mehr");
});

test("Alarme: source ist an den Absender gebunden — lookup kann keinen RMM-Alarm von doku lösen (Audit A6)", async () => {
  const rmm = { source: "doku-rmm", externalId: "alert:4711", title: "Ransomware-Köder berührt", severity: "critical" };
  const fired = await call("POST", "/api/internal/alerts", { headers: T("doku"), body: { ...rmm, state: "firing" } });
  assert.equal(fired.status, 200);
  assert.ok(fired.data.ticket, "doku legt das RMM-Ticket an");
  const spoof = await call("POST", "/api/internal/alerts", { headers: T("lookup"), body: { ...rmm, state: "resolved" } });
  assert.equal(spoof.status, 403);
  assert.equal((await call("POST", "/api/internal/alerts", { headers: T("status"), body: { ...rmm, state: "resolved" } })).status, 403);
  assert.equal((await call("POST", "/api/internal/alerts", { headers: T("doku"), body: { ...rmm, source: "status", state: "firing" } })).status, 403);
  // Das Ticket ist noch offen: die echte Entwarnung von doku wirkt weiterhin.
  const real = await call("POST", "/api/internal/alerts", { headers: T("doku"), body: { ...rmm, state: "resolved" } });
  assert.equal(real.status, 200);
  assert.ok(!["ignored", "duplicate"].includes(real.data.action), `Entwarnung wirkt (${real.data.action})`);
  // Der eigene Weg von lookup bleibt offen.
  assert.equal((await call("POST", "/api/internal/alerts", { headers: T("lookup"), body: { source: "lookup", externalId: "watch:1:expiry", title: "Zertifikat läuft ab" } })).status, 200);
});

test("Mail-Eingang: ohne TICKETS_INBOUND_SECRET nur noch per Token von settings erreichbar", async () => {
  const r = await call("GET", "/api/internal/mail/inbound", { headers: T("settings") });
  assert.equal(r.status, 200);
  assert.equal(typeof r.data.accepting, "boolean");
  assert.equal((await call("GET", "/api/internal/mail/inbound", { headers: T("runbooks") })).status, 404);
});

test("Anonymisieren nur customers, Runbook-Notiz nur runbooks", async () => {
  assert.notEqual((await call("POST", "/api/internal/contacts/k-1/anonymize", { headers: T("customers"), body: {} })).status, 404);
  assert.equal((await call("POST", "/api/internal/contacts/k-1/anonymize", { headers: T("runbooks"), body: {} })).status, 404);
  const note = { key: "k", kind: "started", text: "x", runId: 1 };
  assert.equal((await call("POST", "/api/internal/tickets/999/runbook-note", { headers: T("runbooks"), body: note })).status, 410);
  assert.equal((await call("POST", "/api/internal/tickets/999/runbook-note", { headers: T("customers"), body: note })).status, 404);
});

test("App-Sperre bleibt am Caddy-Geheimnis: ein Dienst-Token öffnet die Oberfläche nicht", async () => {
  const user = { "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
  assert.equal((await call("GET", "/api/me", { headers: { ...user, ...T("customers") } })).status, 403);
  assert.equal((await call("GET", "/api/me", { headers: { ...user, "X-Internal-Auth": "test" } })).status, 200);
});

test("nur Tokens: die alten Geheimnisse (CUSTOMERS_INTERNAL_SECRET, TICKETS_ALERTS_SECRET) öffnen nichts mehr, Tokens schon", async () => {
  const warn = console.warn;
  const lines = [];
  console.warn = (m) => lines.push(String(m));
  try {
    assert.equal((await call("GET", "/api/internal/attention", { headers: { "X-Internal-Auth": "console-secret" } })).status, 404);
    assert.equal((await call("POST", "/api/internal/alerts", { headers: { "X-Internal-Auth": "alerts-secret" }, body: {} })).status, 404);
    assert.equal((await call("GET", "/api/internal/attention", { headers: T("customers") })).status, 200);
    // Die App-Sperre (Caddy, Selbstaufruf der öffentlichen API) ist kein Übergang.
    assert.equal((await call("GET", "/api/me", { headers: { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" } })).status, 200);
  } finally {
    console.warn = warn;
  }
});

test("Absender: Geräteliste an doku trägt ein Token (iss tickets, aud doku) ohne altes Geheimnis", async () => {
  const { fetchDevices } = require("../lib/doku-devices");
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response(JSON.stringify({ devices: [] }), { status: 200 }); };
  await fetchDevices("c-1", { secret: "console-secret", fetchImpl });
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "doku", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "tickets" });
  assert.equal(seen["X-Internal-Auth"], undefined);
});
