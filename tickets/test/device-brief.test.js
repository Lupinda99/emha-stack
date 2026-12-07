// Paket rmm-im-ticket (D4): die Gerätekarte der Ticketakte. tickets holt die Kurzfassung des Geräts
// bei doku (GET /api/internal/devices/:key/brief, lib/device-brief.js) und reicht sie bereinigt an
// die Oberfläche weiter. Geprüft: Aufruf (Dienst-Token, Nutzer, Gruppen UTF-8, Kundenbindung),
// Zwischenspeicher (30 s je Gerät und Nutzer), Ausfall → Wort „nicht verfügbar“, Bereinigung (nie
// ein Feld, das doku nicht kennt oder das ein Geheimnis wäre) und die Route der Ticketakte.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-device-brief-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const B = require("../lib/device-brief");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const CENTRAL = "11111111-2222-3333-4444-555555555555";
const NOW = Date.parse("2026-10-01T12:00:00Z");

const RAW = {
  key: "g12", name: "FW-01", kind: "Firewall", os: "FreeBSD 14", ip: "10.10.0.77",
  customer: { centralId: CENTRAL, name: "Musterbau GmbH" }, location: "Zentrale Ulm",
  agent: { word: "online", state: "online", online: true, hostname: "FW-01", version: "2.7.3", lastContactAt: "2026-10-01T11:58:00.000Z" },
  health: { score: 72, label: "beobachten", level: "beobachten" },
  pendingReboot: false,
  alerts: { total: 1, items: [{ id: 9, severity: "critical", severityWord: "kritisch", title: "Festplatte C: voll", since: "2026-10-01T10:30:00.000Z", state: "offen" }] },
  activity: [{ at: "2026-10-01T11:30:00.000Z", title: "Windows-Updates installiert" }],
  credentials: { count: 3 },
  can: { remote: true, reboot: true, script: false },
};

// --- Bereinigung ------------------------------------------------------------------------------------
test("sanitizeBrief: bekannte Felder bleiben, Unbekanntes und alles, was ein Geheimnis sein könnte, fällt weg", () => {
  const out = B.sanitizeBrief({ ...RAW, passwort: "Demo-2026!", secret: "x", credential_hash: "abc", machine_guid: "g", mac: "AA:BB", agent: { ...RAW.agent, credential_hash: "h", serial: "S" }, can: { ...RAW.can, admin: true } }, "g12");
  assert.deepEqual(out, RAW);
  const json = JSON.stringify(out);
  assert.doesNotMatch(json, /Demo-2026|credential_hash|machine_guid|AA:BB|"serial"/);
});

test("sanitizeBrief: `{}`, falscher Schlüssel, kein Objekt → null (= nichts anzeigen)", () => {
  assert.equal(B.sanitizeBrief({}, "g12"), null);
  assert.equal(B.sanitizeBrief(null, "g12"), null);
  assert.equal(B.sanitizeBrief("x", "g12"), null);
  assert.equal(B.sanitizeBrief({ ...RAW, key: "g99" }, "g12"), null, "doku antwortet für ein anderes Gerät als gefragt");
  assert.equal(B.sanitizeBrief({ ...RAW, name: "" }, "g12"), null);
});

test("sanitizeBrief: Längen begrenzt, Typen streng, Knöpfe nur bei echtem true, höchstens fünf Alarme und Aktivitäten", () => {
  const long = "x".repeat(500);
  const out = B.sanitizeBrief({
    ...RAW, name: long, location: long, os: long, ip: long, kind: long,
    agent: { ...RAW.agent, state: "böse", online: "ja", hostname: long, lastContactAt: "gestern" },
    pendingReboot: "ja",
    alerts: { total: "viele", items: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, severity: "böse", severityWord: long, title: long, since: "x", state: long })) },
    activity: Array.from({ length: 9 }, (_, i) => ({ at: `2026-10-01T0${i}:00:00.000Z`, title: long })),
    credentials: { count: -4 },
    can: { remote: "true", reboot: 1, script: true },
  }, "g12");
  assert.equal(out.name.length, 200);
  assert.equal(out.location.length, 200);
  assert.equal(out.os.length, 120);
  assert.equal(out.ip.length, 64);
  assert.equal(out.kind.length, 60);
  assert.equal(out.agent.state, "unknown");
  assert.equal(out.agent.online, false);
  assert.equal(out.agent.lastContactAt, null);
  assert.equal(out.pendingReboot, null);
  assert.equal(out.alerts.items.length, 5);
  assert.equal(out.alerts.total, 5, "keine Zahl → Länge der Liste");
  assert.equal(out.alerts.items[0].severity, "info");
  assert.equal(out.alerts.items[0].title.length, 200);
  assert.equal(out.activity.length, 5);
  assert.equal(out.credentials, undefined, "eine negative Zahl ist keine Zugangsdaten-Zahl");
  assert.deepEqual(out.can, { remote: false, reboot: false, script: true });
});

test("sanitizeBrief: Gesundheitsscore (D1) nur als ganze Zahl 0–100 mit bekannter Stufe, Wort begrenzt", () => {
  const h = (health) => B.sanitizeBrief({ ...RAW, health }, "g12").health;
  assert.deepEqual(h({ score: 42, label: "kritisch", level: "kritisch", reasons: [{ text: "x" }] }), { score: 42, label: "kritisch", level: "kritisch" });
  assert.deepEqual(h({ score: 90, level: "gut" }), { score: 90, label: "gut", level: "gut" }, "ohne Wort steht die Stufe");
  assert.deepEqual(h({ score: 61, label: "beobachten", level: "<b>" }), { score: 61, label: "beobachten", level: null });
  assert.equal(h({ score: 101, label: "gut", level: "gut" }), undefined);
  assert.equal(h({ score: 7.5, label: "kritisch", level: "kritisch" }), undefined);
  assert.equal(h({ score: "80", label: "gut", level: "gut" }), undefined);
  assert.equal(h(null), undefined);
  assert.equal(h({ score: 50, label: "x".repeat(50), level: "kritisch" }).label.length, 20);
});

test("sanitizeBrief: ohne RMM-Block (kein Recht) bleiben Agent, Alarme und Aktivitäten weg", () => {
  const out = B.sanitizeBrief({ key: "g12", name: "FW-01", kind: "Firewall", os: "", ip: "", customer: { centralId: CENTRAL, name: "Musterbau GmbH" }, location: "", agent: null, can: { remote: false, reboot: false, script: false } }, "g12");
  assert.equal(out.agent, null);
  assert.equal(out.alerts, undefined);
  assert.equal(out.activity, undefined);
  assert.equal(out.pendingReboot, undefined);
  assert.equal(out.health, undefined);
});

// --- Aufruf, Zwischenspeicher, Ausfall --------------------------------------------------------------
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return handler(url, opts, calls.length);
  };
  fn.calls = calls;
  return fn;
}
const okJson = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const ARGS = { key: "g12", customerCentralId: CENTRAL, user: "a.schmidt", groups: ["tool-tickets", "Gruppe Ä"] };

beforeEach(() => B._resetCache());

test("fetchBrief: Aufruf mit Schlüssel, Nutzer und Kunde in der Adresse, Gruppen als UTF-8-Kopfzeile, Absender tickets", async () => {
  const f = fakeFetch(() => okJson(RAW));
  const r = await B.fetchBrief(ARGS, { baseUrl: "http://doku.test:3000", secret: "kunden-geheim", fetchImpl: f, now: () => NOW });
  assert.equal(r.available, true);
  assert.equal(r.empty, false);
  assert.deepEqual(r.brief, RAW);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, `http://doku.test:3000/api/internal/devices/g12/brief?user=a.schmidt&customer=${CENTRAL}`);
  const h = f.calls[0].opts.headers;
  assert.equal(h["X-Stack-Caller"], undefined);
  assert.equal(h["X-Internal-Auth"], undefined, "kein altes Geheimnis mehr neben dem Token");
  assert.match(String(h["X-Service-Token"] || ""), /^v1\./);
  assert.equal(Buffer.from(h["X-Console-Groups"], "latin1").toString("utf8"), "tool-tickets|Gruppe Ä");
  assert.equal(f.calls[0].opts.redirect, "manual");
});

test("fetchBrief: die Authentik-Uid reist als ?uid= mit, ungültige Werte fallen weg (Kundenkreis)", async () => {
  const f = fakeFetch(() => okJson(RAW));
  await B.fetchBrief({ ...ARGS, uid: "abc123DEF" }, { fetchImpl: f, now: () => NOW });
  assert.match(f.calls[0].url, /&customer=[^&]+&uid=abc123DEF$/);
  B._resetCache();
  await B.fetchBrief({ ...ARGS, uid: "a b&user=admin" }, { fetchImpl: f, now: () => NOW });
  assert.doesNotMatch(f.calls[1].url, /uid=/);
});

test("fetchBrief: Nutzer und Kunde werden kodiert, ungültige Eingaben erreichen doku nie", async () => {
  const f = fakeFetch(() => okJson(RAW));
  await B.fetchBrief({ ...ARGS, user: "ä b&c=d" }, { fetchImpl: f, now: () => NOW });
  assert.match(f.calls[0].url, /user=%C3%A4%20b%26c%3Dd&customer=/);
  for (const bad of [{ key: "12" }, { key: "g12;x" }, { customerCentralId: "" }, { customerCentralId: "a b" }, { user: "" }]) {
    const f2 = fakeFetch(() => okJson(RAW));
    const r = await B.fetchBrief({ ...ARGS, ...bad }, { fetchImpl: f2, now: () => NOW });
    assert.equal(r.available, false, JSON.stringify(bad));
    assert.equal(f2.calls.length, 0, JSON.stringify(bad));
  }
});

test("fetchBrief: 30 Sekunden Zwischenspeicher je Gerät UND Nutzer", async () => {
  const f = fakeFetch(() => okJson(RAW));
  let t = NOW;
  const opts = { fetchImpl: f, now: () => t };
  await B.fetchBrief(ARGS, opts);
  t += 29_000;
  const again = await B.fetchBrief(ARGS, opts);
  assert.equal(f.calls.length, 1, "innerhalb von 30 s kein zweiter Aufruf");
  assert.equal(again.available, true);
  await B.fetchBrief({ ...ARGS, user: "b.meier" }, opts);
  assert.equal(f.calls.length, 2, "anderer Nutzer = eigener Eintrag (Rechte!)");
  await B.fetchBrief({ ...ARGS, key: "g13" }, opts);
  assert.equal(f.calls.length, 3, "anderes Gerät = eigener Eintrag");
  t += 2_000;
  await B.fetchBrief(ARGS, opts);
  assert.equal(f.calls.length, 4, "nach 30 s wird neu gefragt");
});

test("fetchBrief: ein leeres `{}` (kein Recht) ist ein gültiges, zwischengespeichertes Ergebnis", async () => {
  const f = fakeFetch(() => okJson({}));
  const opts = { fetchImpl: f, now: () => NOW };
  const r = await B.fetchBrief(ARGS, opts);
  assert.deepEqual(r, { available: true, empty: true, brief: null });
  await B.fetchBrief(ARGS, opts);
  assert.equal(f.calls.length, 1);
});

test("fetchBrief: doku nicht erreichbar, Fehlerstatus, kaputte Antwort → degraded mit Wort, nie ein Fehler", async () => {
  const cases = {
    abbruch: () => { throw Object.assign(new Error("connect ECONNREFUSED"), { status: 502 }); },
    "http 500": () => okJson({ error: "x" }, 500),
    "http 404": () => okJson({}, 404),
    "kein JSON": () => ({ ok: true, status: 200, json: async () => { throw new Error("kein json"); } }),
    "kein Objekt": () => okJson([1, 2]),
  };
  for (const [name, handler] of Object.entries(cases)) {
    B._resetCache();
    const r = await B.fetchBrief(ARGS, { fetchImpl: fakeFetch(handler), now: () => NOW });
    assert.equal(r.available, false, name);
    assert.equal(r.degraded, true, name);
    assert.match(r.word, /nicht verfügbar/, name);
    assert.equal(r.brief, undefined, name);
  }
});

test("fetchBrief: Zeitüberschreitung bricht ab und meldet degraded", async () => {
  const f = fakeFetch((_url, opts) => new Promise((_resolve, reject) => opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
  const r = await B.fetchBrief(ARGS, { fetchImpl: f, timeoutMs: 20, now: () => NOW });
  assert.equal(r.degraded, true);
});

test("fetchBrief: ein Ausfall wird nur 10 Sekunden gemerkt, danach wird neu gefragt (Erholung)", async () => {
  let up = false;
  const f = fakeFetch(() => (up ? okJson(RAW) : okJson({}, 500)));
  let t = NOW;
  const opts = { fetchImpl: f, now: () => t };
  assert.equal((await B.fetchBrief(ARGS, opts)).degraded, true);
  t += 5_000;
  assert.equal((await B.fetchBrief(ARGS, opts)).degraded, true);
  assert.equal(f.calls.length, 1, "innerhalb von 10 s kein neuer Versuch gegen das ausgefallene doku");
  up = true;
  t += 6_000;
  const r = await B.fetchBrief(ARGS, opts);
  assert.equal(r.available, true);
  assert.equal(f.calls.length, 2);
});

test("fetchBrief: der Zwischenspeicher ist begrenzt", async () => {
  const f = fakeFetch(() => okJson(RAW));
  for (let i = 1; i <= B.CACHE_MAX + 20; i += 1) await B.fetchBrief({ ...ARGS, user: `u${i}` }, { fetchImpl: f, now: () => NOW });
  assert.ok(B._cacheSize() <= B.CACHE_MAX);
});

// --- Route der Ticketakte ---------------------------------------------------------------------------
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "tool-tickets|admins" };
const dokuCalls = [];
let dokuReply = () => ({ status: 200, body: RAW });
const fakeDoku = http.createServer((req, res) => {
  dokuCalls.push({ method: req.method, url: req.url, headers: req.headers });
  const { status, body } = dokuReply();
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
});

let app;
let server;
let base;
let db;
before(async () => {
  await new Promise((r) => fakeDoku.listen(0, "127.0.0.1", r));
  process.env.DOKU_URL = `http://127.0.0.1:${fakeDoku.address().port}`;
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
});
after(() => {
  server.close();
  fakeDoku.close();
});
beforeEach(() => {
  dokuCalls.length = 0;
  dokuReply = () => ({ status: 200, body: RAW });
});

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  await app.settleFollowUps();
  return { status: res.status, data };
}
function insertCustomer(name, centralId, active = 1) {
  const known = centralId ? db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId) : null;
  if (known) return known.id;
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, ?, ?)").run(name, centralId || null, centralId ? "K-" + centralId.slice(0, 4) : null, active, Date.now()).lastInsertRowid;
}
async function newTicket(customerId, { device = true } = {}) {
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Firewall meldet Fehler", description: "Der Tunnel zum Bauhof bricht ab und baut sich nicht wieder auf." } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (device) {
    const d = await call("PUT", `/api/tickets/${r.data.id}/device`, { body: { deviceRef: { deviceId: "12", customerCentralId: CENTRAL, name: "FW-01", key: "g12", source: "general" } } });
    assert.equal(d.status, 200, JSON.stringify(d.data));
  }
  return r.data.id;
}

test("Route: Ticket mit Gerät liefert die bereinigte Karte; doku bekommt Nutzer, Kunde und Gruppen", async () => {
  B._resetCache();
  const id = await newTicket(insertCustomer("Musterbau GmbH", CENTRAL));
  dokuReply = () => ({ status: 200, body: { ...RAW, passwort: "Demo-2026!", secret: "x" } });
  const r = await call("GET", `/api/tickets/${id}/device-brief`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.available, true);
  assert.deepEqual(r.data.brief, RAW);
  assert.doesNotMatch(JSON.stringify(r.data), /Demo-2026/);
  assert.equal(dokuCalls.length, 1);
  assert.equal(dokuCalls[0].method, "GET");
  assert.equal(dokuCalls[0].url, `/api/internal/devices/g12/brief?user=a.schmidt&customer=${CENTRAL}`);
  assert.equal(dokuCalls[0].headers["x-console-groups"], "tool-tickets|admins");
  assert.equal(dokuCalls[0].headers["x-stack-caller"], undefined, "kein alter Absendername");
});

test("Route: zweiter Aufruf desselben Nutzers kommt aus dem Zwischenspeicher, ein anderer Nutzer fragt neu", async () => {
  B._resetCache();
  const id = await newTicket(insertCustomer("Musterbau GmbH", CENTRAL));
  await call("GET", `/api/tickets/${id}/device-brief`);
  await call("GET", `/api/tickets/${id}/device-brief`);
  assert.equal(dokuCalls.length, 1);
  await call("GET", `/api/tickets/${id}/device-brief`, { headers: { ...AUTH, "X-Authentik-Username": "b.meier" } });
  assert.equal(dokuCalls.length, 2);
  assert.match(dokuCalls[1].url, /user=b\.meier/);
});

test("Route: ohne Gerät, ohne zentrale Kundenkennung, unbekanntes Ticket, Kunde im Papierkorb", async () => {
  B._resetCache();
  const withCentral = insertCustomer("Musterbau GmbH", CENTRAL);
  const noDevice = await newTicket(withCentral, { device: false });
  assert.deepEqual((await call("GET", `/api/tickets/${noDevice}/device-brief`)).data, { available: false, reason: "kein-geraet" });
  const noCentral = insertCustomer("Lokal GmbH", null);
  const lokal = await call("POST", "/api/tickets", { body: { customerId: noCentral, title: "Lokal", description: "Ohne Kundenstamm angelegtes Ticket mit Gerät." } });
  db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify({ app: "doku", customerCentralId: CENTRAL, deviceId: "12", key: "g12", name: "FW-01" }), lokal.data.id);
  assert.deepEqual((await call("GET", `/api/tickets/${lokal.data.id}/device-brief`)).data, { available: false, reason: "keine-central-id" });
  assert.equal((await call("GET", "/api/tickets/999999/device-brief")).status, 404);
  const trashed = insertCustomer("Gelöscht GmbH", "99999999-2222-3333-4444-555555555555", 0);
  const t = await newTicket(withCentral);
  db.prepare("UPDATE tickets SET customer_id = ? WHERE id = ?").run(trashed, t);
  assert.equal((await call("GET", `/api/tickets/${t}/device-brief`)).status, 404);
  assert.equal(dokuCalls.length, 0, "in keinem dieser Fälle wird doku gefragt");
});

test("Route: ältere Gerätereferenz ohne key gilt als g<deviceId>", async () => {
  B._resetCache();
  const customerId = insertCustomer("Musterbau GmbH", CENTRAL);
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Alt", description: "Ticket aus der Zeit vor der Geräteakte, ohne Schlüssel im Verweis." } });
  db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify({ app: "doku", customerCentralId: CENTRAL, deviceId: "12", name: "FW-01" }), r.data.id);
  const out = await call("GET", `/api/tickets/${r.data.id}/device-brief`);
  assert.equal(out.data.available, true);
  assert.match(dokuCalls[0].url, /^\/api\/internal\/devices\/g12\/brief/);
});

test("Route: doku antwortet 500 → degraded mit Wort (HTTP 200, die Akte lädt weiter)", async () => {
  B._resetCache();
  const id = await newTicket(insertCustomer("Musterbau GmbH", CENTRAL));
  dokuReply = () => ({ status: 500, body: { error: "kaputt" } });
  const r = await call("GET", `/api/tickets/${id}/device-brief`);
  assert.equal(r.status, 200);
  assert.equal(r.data.available, false);
  assert.equal(r.data.degraded, true);
  assert.match(r.data.word, /nicht verfügbar/);
});

test("Route: kein Recht bei doku (`{}`) → leere Karte, kein Fehler", async () => {
  B._resetCache();
  const id = await newTicket(insertCustomer("Musterbau GmbH", CENTRAL));
  dokuReply = () => ({ status: 200, body: {} });
  const r = await call("GET", `/api/tickets/${id}/device-brief`);
  assert.deepEqual(r.data, { available: true, empty: true, brief: null });
});
