// Öffentliche REST-API v1, RMM-Teil (Paket api-rmm): Bereiche rmm:*, Recht des Besitzers als
// Vorprüfung, Weitergabe an doku (/api/internal/rmm/api/* mit Dienst-Token, Besitzer und
// Schlüsselname), Kunden-ID statt zentraler Kennung, fremder Kunde → 404, Seriennummer/IP nur mit
// devices:details, Fehlercodes (policy_denied, not_resolvable, held), Idempotency-Key, engeres
// Rate-Limit für Handlungen, OpenAPI. doku ist eine Attrappe (options.apiFetch).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-papi-rmm-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3571";
process.env.API_RATE_MAX = "1000";
process.env.API_ACTION_RATE_MAX = "20";
process.env.DOKU_URL = "http://doku.test:3000";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET", "STACK_PERMS_STRICT"]) delete process.env[k];

const PERMS = require("@emha/stack-core/stack-perms");
const K = require("../lib/api-keys");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const ALL = PERMS.ALL_KEYS;
const ROLES = {
  "a.schmidt": ALL,
  // Techniker ohne Neustart-Recht.
  "b.keller": ALL.filter((k) => k !== "rmm.command.reboot"),
};
const fakeSettings = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  const u = new URL(req.url, "http://x");
  const user = u.searchParams.get("user");
  if (u.pathname === "/api/internal/permissions") {
    if (!ROLES[user]) { res.statusCode = 500; return res.end("{}"); }
    return res.end(JSON.stringify({ source: "rollen", roles: ["r"], permissions: ROLES[user] }));
  }
  if (u.pathname === "/api/internal/user-security") return res.end(JSON.stringify({ username: user, active: true }));
  if (u.pathname === "/api/internal/mail/status") return res.end(JSON.stringify({ configured: false }));
  res.statusCode = 404;
  res.end("{}");
});

// Attrappe von doku: Antwort je Pfad, Aufrufe werden mitgeschrieben.
const dokuCalls = [];
let dokuHandler = () => ({ status: 404, body: null });
async function fakeDoku(url, init = {}) {
  const u = new URL(url);
  const headers = {};
  for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
  const call = { method: init.method || "GET", path: u.pathname, query: Object.fromEntries(u.searchParams), headers, body: init.body ? JSON.parse(init.body) : undefined };
  dokuCalls.push(call);
  const out = dokuHandler(call) || { status: 404, body: null };
  return new Response(out.body === null ? "" : JSON.stringify(out.body), { status: out.status, headers: { "content-type": "application/json" } });
}

const H = (user) => ({ "X-Internal-Auth": "test", "X-Authentik-Username": user, "X-Authentik-Name": user, "X-Authentik-Groups": "admins" });
const CADDY = { "X-Internal-Auth": "test" };
let app, server, base, db;
const keys = {};
let custA, custB;
const CENTRAL_A = "c-musterbau";

async function call(method, url, { body, headers = H("a.schmidt") } = {}) {
  const h = { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) };
  const res = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
const api = (method, url, key, body, extra = {}) => call(method, `/api/public/v1${url}`, { body, headers: { ...CADDY, Authorization: `Bearer ${key}`, ...extra } });
async function newKey(user, scopes, name) {
  const r = await call("POST", "/api/settings/api-keys", { headers: H(user), body: { name: name || `RMM ${user} ${Object.keys(keys).length}`, scopes } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.apiKey;
}
const RMM_ALL = ["devices:read", "devices:details", "customers:read", "rmm:read", "rmm:alerts", "rmm:actions", "rmm:jobs", "rmm:scripts"];

before(async () => {
  await new Promise((r) => fakeSettings.listen(3571, "127.0.0.1", r));
  app = createApp({ apiFetch: fakeDoku });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  custA = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  custB = (await call("POST", "/api/customers", { body: { name: "Ohne Kundenstamm" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run(CENTRAL_A, custA);
  keys.full = await newKey("a.schmidt", RMM_ALL, "Monitoring Überwachung");
  keys.noDetails = await newKey("a.schmidt", ["devices:read", "rmm:read"]);
  keys.ticketsOnly = await newKey("a.schmidt", ["tickets:read"]);
  keys.readOnly = await newKey("a.schmidt", ["devices:read", "rmm:read", "customers:read"]);
  keys.keller = await newKey("b.keller", RMM_ALL);
});

after(() => {
  server.close();
  fakeSettings.close();
  app.publicApi.dispatcher.close();
});

const CUSTOMER_A = { centralId: CENTRAL_A, name: "Musterbau GmbH" };
// Vor jeder Handlung fragt tickets doku nach dem Kunden des Ziels (…/scope/<art>/<id>).
const withScope = (fn, customer = CUSTOMER_A) => (c) => (c.path.includes("/scope/") ? { status: 200, body: { data: { customer } } } : fn(c));
const posts = () => dokuCalls.filter((c) => c.method === "POST");
const INVENTORY = () => ({ data: { key: "g12", customer: { ...CUSTOMER_A }, hardware: { serial: "SN-1", manufacturer: "Dell" }, network: { ips: ["192.0.2.7"], macs: ["00-11"] } } });

test("Bereiche: rmm:* im Katalog; Handeln am Gerät nur zusammen mit „Geräte lesen“", () => {
  for (const s of ["rmm:read", "rmm:alerts", "rmm:actions", "rmm:jobs", "rmm:scripts"]) assert.ok(K.SCOPE_KEYS.includes(s), s);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["rmm:actions"] }).error, /nur zusammen mit „Geräte lesen“/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["rmm:scripts", "rmm:read"] }).error, /Geräte lesen/);
  assert.match(K.validateKeyInput({ name: "x", scopes: ["devices:details"] }).error, /„Seriennummer und IP-Adresse“ nur zusammen mit „Geräte lesen“/);
  assert.deepEqual(K.validateKeyInput({ name: "x", scopes: ["rmm:read", "rmm:alerts", "rmm:jobs"] }).value.scopes, ["rmm:read", "rmm:alerts", "rmm:jobs"]);
});

test("Bereich fehlt → 403 insufficient_scope; doku wird nicht gefragt", async () => {
  dokuCalls.length = 0;
  for (const [m, url, body] of [["GET", "/alerts"], ["GET", "/devices/g12/inventory"], ["POST", "/devices/g12/actions", { type: "inventory" }], ["POST", "/jobs/3/run", {}], ["POST", "/alerts/4/ack", {}]]) {
    const r = await api(m, url, keys.ticketsOnly, body);
    assert.equal(r.status, 403, url);
    assert.equal(r.data.error.code, "insufficient_scope", url);
  }
  const r = await api("POST", "/alerts/4/ack", keys.readOnly, {});
  assert.equal(r.data.error.scope, "rmm:alerts");
  assert.equal(dokuCalls.length, 0);
});

test("Recht des Besitzers fehlt → 403 forbidden mit permission (je Aktionstyp)", async () => {
  dokuCalls.length = 0;
  const r = await api("POST", "/devices/g12/actions", keys.keller, { type: "reboot" });
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "forbidden");
  assert.equal(r.data.error.permission, "rmm.command.reboot");
  assert.equal(dokuCalls.length, 0);
  const bad = await api("POST", "/devices/g12/actions", keys.keller, { type: "format_c" });
  assert.equal(bad.status, 400);
});

test("Weitergabe an doku: Pfad, Besitzer und Schlüsselname im Kopf, kein altes Geheimnis", async () => {
  dokuCalls.length = 0;
  dokuHandler = () => ({ status: 200, body: INVENTORY() });
  const r = await api("GET", "/devices/g12/inventory", keys.full);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = dokuCalls[0];
  assert.equal(c.path, "/api/internal/rmm/api/devices/g12/inventory");
  assert.equal(decodeURIComponent(c.headers["x-api-actor"]), "a.schmidt");
  assert.equal(decodeURIComponent(c.headers["x-api-key-name"]), "Monitoring Überwachung");
  assert.equal(c.headers["x-internal-auth"], undefined);
  // Uid des Besitzers (Kundenkreis in doku): nur wenn der Schlüssel eine kennt, nie ein leerer Kopf.
  const keyRow = db.prepare("SELECT id, owner_uid FROM api_keys WHERE name = ?").get("Monitoring Überwachung");
  assert.equal(c.headers["x-api-actor-uid"], keyRow.owner_uid || undefined);
  db.prepare("UPDATE api_keys SET owner_uid = ? WHERE id = ?").run("uid-a.schmidt_1", keyRow.id);
  try {
    dokuCalls.length = 0;
    const r2 = await api("GET", "/devices/g12/inventory", keys.full);
    assert.equal(r2.status, 200, JSON.stringify(r2.data));
    assert.equal(dokuCalls[0].headers["x-api-actor-uid"], "uid-a.schmidt_1");
  } finally {
    db.prepare("UPDATE api_keys SET owner_uid = ? WHERE id = ?").run(keyRow.owner_uid, keyRow.id);
  }
  // Kunde: zentrale Kennung → Kunden-ID dieser API.
  assert.deepEqual(r.data.data.customer, { id: custA, name: "Musterbau GmbH" });
  assert.equal(r.data.data.hardware.serial, "SN-1");
  assert.deepEqual(r.data.data.network.ips, ["192.0.2.7"]);
});

test("Ohne devices:details: keine Seriennummer, keine IP-/MAC-Adressen", async () => {
  dokuHandler = () => ({ status: 200, body: INVENTORY() });
  const r = await api("GET", "/devices/g12/inventory", keys.noDetails);
  assert.equal(r.status, 200);
  assert.equal(r.data.data.hardware.serial, null);
  assert.deepEqual(r.data.data.network, { ips: [], macs: [], hidden: "devices:details" });
  assert.equal(r.data.data.hardware.manufacturer, "Dell");
});

test("Kunde fremd → 404 (Einzelobjekt) bzw. Zeile fällt weg (Liste); kaputte Geräte-Kennung → 404 ohne doku", async () => {
  dokuHandler = () => ({ status: 200, body: { data: { key: "g13", customer: { centralId: "c-unbekannt", name: "Fremd" } } } });
  assert.equal((await api("GET", "/devices/g13/inventory", keys.full)).status, 404);
  dokuHandler = () => ({ status: 200, body: { data: [{ id: 1, customer: { ...CUSTOMER_A } }, { id: 2, customer: { centralId: "c-unbekannt" } }, { id: 3, customer: null }], nextCursor: "abc" } });
  const list = await api("GET", "/scripts", keys.full);
  assert.deepEqual(list.data.data.map((s) => s.id), [1, 3]);
  dokuCalls.length = 0;
  assert.equal((await api("GET", "/devices/r5/inventory", keys.full)).status, 404);
  assert.equal((await api("GET", "/devices/g12;x/policy", keys.full)).status, 404);
  assert.equal(dokuCalls.length, 0);
  // doku sagt „nicht gefunden" (Papierkorb, nicht im Kundenstamm) → 404 durchgereicht.
  dokuHandler = () => ({ status: 404, body: { error: { code: "not_found", message: "Gerät nicht gefunden." } } });
  const nf = await api("GET", "/devices/g99/inventory", keys.full);
  assert.equal(nf.status, 404);
  assert.equal(nf.data.error.code, "not_found");
});

test("Alarme: Filter customer als Kunden-ID → zentrale Kennung an doku; unbekannter Kunde → 404; Cursor wird durchgereicht", async () => {
  dokuCalls.length = 0;
  dokuHandler = () => ({ status: 200, body: { data: [{ id: 7, customer: { ...CUSTOMER_A } }], nextCursor: "eyJ4IjoxfQ" } });
  const r = await api("GET", `/alerts?customer=${custA}&severity=critical&status=open&limit=5&cursor=abc`, keys.full);
  assert.equal(r.status, 200);
  assert.equal(r.data.nextCursor, "eyJ4IjoxfQ");
  assert.deepEqual(dokuCalls[0].query, { status: "open", severity: "critical", limit: "5", cursor: "abc", customer: CENTRAL_A });
  assert.equal(r.data.data[0].customer.id, custA);
  assert.equal((await api("GET", `/alerts?customer=${custB}`, keys.full)).status, 404, "Kunde ohne Kundenstamm");
  assert.equal((await api("GET", "/alerts?customer=999", keys.full)).status, 404);
  dokuHandler = () => ({ status: 400, body: { error: { code: "invalid_cursor", message: "cursor: ungültig." } } });
  const bad = await api("GET", "/alerts?cursor=kaputt", keys.full);
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error.code, "invalid_cursor");
});

test("Alarm auflösen: Sonderalarm → 409 not_resolvable; Notiz wird geprüft", async () => {
  dokuHandler = withScope(() => ({ status: 409, body: { error: { code: "not_resolvable", message: "Vorfall: dieser Alarm wird nicht von Hand aufgelöst." } } }));
  const r = await api("POST", "/alerts/5/resolve", keys.full, {});
  assert.equal(r.status, 409);
  assert.equal(r.data.error.code, "not_resolvable");
  assert.equal((await api("POST", "/alerts/5/ack", keys.full, { note: 5 })).status, 400);
  assert.equal((await api("POST", "/alerts/5/ack", keys.full, { anders: "x" })).status, 400);
});

test("Aktion: policy_denied mit Grund, held mit releaseAt (202), unbekannter Fehlercode → internal_error", async () => {
  dokuHandler = withScope(() => ({ status: 403, body: { error: { code: "policy_denied", message: "Die Richtlinie dieses Geräts erlaubt das nicht (patchMode, gesetzt durch: Richtlinie Gerät PC-07).", policy: "patchMode" } } }));
  let r = await api("POST", "/devices/g12/actions", keys.full, { type: "patch_scan" });
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "policy_denied");
  assert.equal(r.data.error.policy, "patchMode");
  assert.match(r.data.error.message, /gesetzt durch/);
  dokuHandler = withScope(() => ({ status: 202, body: { data: { commandId: "0b0c3e1a-1111-4222-8333-444455556666", status: "held", releaseAt: "2026-10-02T10:10:00.000Z" } } }));
  r = await api("POST", "/devices/g12/actions", keys.full, { type: "reboot" });
  assert.equal(r.status, 202);
  assert.equal(r.data.data.status, "held");
  assert.equal(r.data.data.releaseAt, "2026-10-02T10:10:00.000Z");
  dokuHandler = withScope(() => ({ status: 418, body: { error: { code: "teapot", message: "intern: Stack-Trace" } } }));
  r = await api("POST", "/devices/g12/actions", keys.full, { type: "inventory" });
  assert.equal(r.status, 500);
  assert.equal(r.data.error.code, "internal_error");
  assert.equal(JSON.stringify(r.data).includes("Stack-Trace"), false);
});

// Review rl-w1, Befund 3: Kundensichtbarkeit wird VOR der Handlung geprüft, nicht erst in der Antwort.
test("Handlung am fremden Kunden → 404 ohne Seiteneffekt (Gerät, Skript, Alarm, Job); globaler Job erlaubt", async () => {
  const FOREIGN = { centralId: "c-unbekannt", name: "Fremd" };
  const cases = [
    ["/devices/g13/actions", { type: "inventory" }, "/scope/devices/g13"],
    ["/devices/a9/scripts/5/run", {}, "/scope/devices/a9"],
    ["/alerts/8/ack", {}, "/scope/alerts/8"],
    ["/alerts/8/resolve", { note: "erledigt" }, "/scope/alerts/8"],
    ["/jobs/4/run", { deviceIds: ["g13"] }, "/scope/jobs/4"],
  ];
  for (const [url, body, scopePath] of cases) {
    dokuCalls.length = 0;
    dokuHandler = withScope(() => ({ status: 201, body: { data: { commandId: "x", status: "queued" } } }), FOREIGN);
    const r = await api("POST", url, keys.full, body);
    assert.equal(r.status, 404, url);
    assert.equal(r.data.error.code, "not_found", url);
    assert.equal(posts().length, 0, `${url}: keine Handlung in doku`);
    assert.equal(dokuCalls[0].path, `/api/internal/rmm/api${scopePath}`);
    assert.equal(decodeURIComponent(dokuCalls[0].headers["x-api-actor"]), "a.schmidt");
  }
  // Gerät ohne Kunden-Angabe (null) ist nie „global“ → 404; doku kennt die Prüfung nicht → 503, keine Handlung.
  dokuCalls.length = 0;
  dokuHandler = withScope(() => ({ status: 201, body: {} }), null);
  assert.equal((await api("POST", "/devices/g12/actions", keys.full, { type: "inventory" })).status, 404);
  dokuHandler = (c) => (c.path.includes("/scope/") ? { status: 200, body: { data: [] } } : { status: 201, body: { data: {} } });
  const old = await api("POST", "/alerts/8/ack", keys.full, {});
  assert.equal(old.status, 503);
  assert.equal(old.data.error.code, "upstream_unavailable");
  // doku: Ziel unbekannt → 404 durchgereicht, keine Handlung.
  dokuHandler = (c) => (c.path.includes("/scope/") ? { status: 404, body: { error: { code: "not_found", message: "Alarm nicht gefunden." } } } : { status: 200, body: {} });
  assert.equal((await api("POST", "/alerts/99/resolve", keys.full, {})).status, 404);
  assert.equal(posts().length, 0);
  // Globaler Job (customer null): Handlung geht weiter.
  dokuHandler = withScope(() => ({ status: 201, body: { data: { runId: 5, status: "started", targets: 1 } } }), null);
  const g = await api("POST", "/jobs/4/run", keys.full, {});
  assert.equal(g.status, 201, JSON.stringify(g.data));
  assert.equal(posts().length, 1);
});

test("doku weist den Absender ab (404 ohne Fehlerobjekt) oder ist weg → 503 upstream_unavailable", async () => {
  dokuHandler = () => ({ status: 404, body: null });
  let r = await api("GET", "/jobs", keys.full);
  assert.equal(r.status, 503);
  assert.equal(r.data.error.code, "upstream_unavailable");
  dokuHandler = () => { throw new Error("ECONNREFUSED"); };
  r = await api("GET", "/scripts", keys.full);
  assert.equal(r.status, 503);
});

test("Idempotency-Key: gleiche Aktion zweimal → einmal an doku, Antwort wiederholt", async () => {
  dokuCalls.length = 0;
  dokuHandler = withScope(() => ({ status: 201, body: { data: { commandId: "0b0c3e1a-1111-4222-8333-444455556666", status: "queued" } } }));
  const h = { "Idempotency-Key": "inv-2026-10-02" };
  const a = await api("POST", "/devices/g12/actions", keys.full, { type: "inventory" }, h);
  const b = await api("POST", "/devices/g12/actions", keys.full, { type: "inventory" }, h);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(b.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(b.data, a.data);
  assert.equal(posts().length, 1);
  assert.equal(dokuCalls.length, 2, "einmal Kundenprüfung, einmal Handlung — die Wiederholung fragt doku nicht");
  const c = await api("POST", "/devices/g12/actions", keys.full, { type: "metrics" }, h);
  assert.equal(c.status, 422);
});

test("Skript, Joblauf, Befehl, Jobliste, Kundenzähler: Pfade an doku, Kunde umgesetzt", async () => {
  dokuCalls.length = 0;
  dokuHandler = (c) => {
    if (c.path.endsWith("/scope/jobs/3")) return { status: 200, body: { data: { customer: null } } };
    if (c.path.includes("/scope/")) return { status: 200, body: { data: { customer: { ...CUSTOMER_A } } } };
    if (c.path.endsWith("/run") && c.path.includes("/scripts/")) return { status: 201, body: { data: { commandId: "0b0c3e1a-1111-4222-8333-444455556666", status: "queued" } } };
    if (c.path.endsWith("/jobs/3/run")) return { status: 201, body: { data: { runId: 31, status: "started", targets: 2 } } };
    if (c.path.includes("/commands/")) return { status: 200, body: { data: { id: "x", status: "success", customer: { ...CUSTOMER_A } } } };
    if (c.path.endsWith("/jobs/runs/31")) return { status: 200, body: { data: { id: 31, targets: [] } } };
    if (c.path.endsWith("/customers/c-musterbau/rmm")) return { status: 200, body: { data: { customer: { ...CUSTOMER_A }, devices: { withAgent: 3 } } } };
    return { status: 200, body: { data: [], nextCursor: null } };
  };
  let r = await api("POST", "/devices/a7/scripts/5/run", keys.full, { params: { Pfad: "C:\\Temp" } });
  assert.equal(r.status, 201);
  assert.deepEqual(dokuCalls.at(-1).body, { params: { Pfad: "C:\\Temp" } });
  r = await api("POST", "/jobs/3/run", keys.full, { deviceIds: ["g12"] });
  assert.equal(r.data.data.runId, 31);
  assert.equal(dokuCalls.at(-1).path, "/api/internal/rmm/api/jobs/3/run");
  r = await api("GET", "/commands/0B0C3E1A-1111-4222-8333-444455556666", keys.full);
  assert.equal(r.status, 200);
  assert.equal(dokuCalls.at(-1).path, "/api/internal/rmm/api/commands/0b0c3e1a-1111-4222-8333-444455556666");
  assert.equal((await api("GET", "/commands/123", keys.full)).status, 404);
  assert.equal((await api("GET", "/jobs/runs/31", keys.full)).status, 200);
  r = await api("GET", `/customers/${custA}/rmm`, keys.full);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.data.customer, { id: custA, name: "Musterbau GmbH" });
  assert.equal((await api("GET", `/customers/${custB}/rmm`, keys.full)).status, 404, "ohne Kundenstamm keine RMM-Daten");
  assert.equal((await api("GET", `/customers/${custA}/rmm`, keys.ticketsOnly)).data.error.code, "insufficient_scope");
});

test("Rate-Limit für Handlungen enger als für Lesen (hier 20/min) → 429 mit Retry-After", async () => {
  dokuHandler = withScope(() => ({ status: 201, body: { data: { commandId: "0b0c3e1a-1111-4222-8333-444455556666", status: "queued" } } }));
  const key = await newKey("a.schmidt", RMM_ALL, "Limit");
  const codes = [];
  for (let i = 0; i < 22; i++) codes.push((await api("POST", "/devices/g12/actions", key, { type: "inventory" })).status);
  assert.deepEqual(codes, [...Array(20).fill(201), 429, 429]);
  const r = await api("POST", "/devices/g12/actions", key, { type: "inventory" });
  assert.ok(Number(r.headers.get("retry-after")) >= 1);
  // Lesen geht weiter.
  dokuHandler = () => ({ status: 200, body: { data: [], nextCursor: null } });
  assert.equal((await api("GET", "/alerts", key)).status, 200);
});

test("Audit-Log: Routenmuster ohne Nutzdaten; OpenAPI beschreibt die RMM-Pfade", async () => {
  const rows = app.publicApi.store.auditList({ limit: 200 });
  assert.ok(rows.some((r) => r.route === "/devices/:id/actions"));
  assert.ok(rows.some((r) => r.route === "/alerts/:id/resolve"));
  const doc = (await api("GET", "/openapi.json")).data;
  for (const p of ["/devices/{id}/inventory", "/devices/{id}/software", "/devices/{id}/policy", "/devices/{id}/actions", "/devices/{id}/scripts/{scriptId}/run",
    "/alerts", "/alerts/{id}", "/alerts/{id}/ack", "/alerts/{id}/resolve", "/scripts", "/commands/{id}", "/jobs", "/jobs/{id}", "/jobs/{id}/run", "/jobs/runs/{runId}", "/customers/{id}/rmm"]) {
    assert.ok(doc.paths[p], p);
  }
  assert.ok(doc.paths["/devices/{id}/actions"].post.responses["202"]);
});
