// P9 portal-eins: Status und Dateien im Kundenportal. Das Portal entscheidet keine Sichtbarkeit --
// geprüft wird hier, dass es (1) einen Bereich nur zeigt/weiterreicht, wenn customers ihn im
// Live-Check freigeschaltet hat (sonst 404, ohne Aufruf der Ziel-App), (2) den signierten Kontext
// unverändert und mit Dienst-Token weiterreicht, (3) Downloads nur als Anhang durchreicht und
// je Kontakt bremst (10/min), (4) „Datei an uns senden“ ungepuffert an share streamt, mit CSRF,
// Größen- und Mengengrenzen, und (5) die Seiten in Sie-Form mit Zeichen + Wort anzeigen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("portal", { off: ["doku", "go", "labels", "lookup", "pass", "profile", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const vm = require("vm");

process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-eins-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("portal");
process.env.BRAND_NAME = "Beispiel IT";

const { getDb } = require("../lib/db");
const sessions = require("../lib/sessions");

const seen = [];
const CONTEXT = "signierter-kontext-mit-abschnitten";
let sections = ["status", "files"];
let upstream = {}; // Pfad → erzwungener Status für den nächsten Aufruf
let lastUploadBody = null;
function send(res, status, body, type = "application/json", extra = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    const raw = Buffer.concat(chunks);
    seen.push({ method: req.method, path: p + url.search, auth: req.headers["x-service-token"], ctx: req.headers["x-portal-context"], headers: req.headers, size: raw.length });
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return send(res, 404, {});
    if (req.method === "GET" && p === "/api/internal/portal/contacts/k-1") {
      return send(res, 200, {
        contactId: "k-1", customerId: "c-1", name: "Petra Kunde", emailHash: "h", access: "own", context: CONTEXT, sections,
        profile: { email: "petra@kunde.example", phone: null, mobile: null, notify: true },
        customer: { id: "c-1", name: "Kunde GmbH", portalEnabled: true, status: "aktiv" },
      });
    }
    if (req.headers["x-portal-context"] !== CONTEXT) return send(res, 404, {});
    if (upstream[p]) {
      const s = upstream[p];
      delete upstream[p];
      return send(res, s, s === 400 || s === 409 ? { error: "Dateityp „.exe“ ist aus Sicherheitsgründen nicht erlaubt." } : {});
    }
    if (p === "/api/internal/portal/monitors") {
      return send(res, 200, { monitors: [{ name: "Website", state: "up", stateLabel: "In Betrieb", since: 1, availability30d: 99.5, incidentSince: null }], incidents: [], maintenance: [], summary: { total: 1, ok: 1, problems: 0, maintenance: 0, unknown: 0 } });
    }
    if (p === "/api/internal/portal/shares") return send(res, 200, { shares: [{ id: "share-0000-aaaa", title: "Angebot", status: "available", statusLabel: "verfügbar", size: 3, fileCount: 1, files: [{ id: "file-0000-aaaa", name: "a.pdf", size: 3 }], expiresAt: 9e12 }] });
    if (req.method === "GET" && p === "/api/internal/portal/uploads") return send(res, 200, { open: true, uploads: [], limits: { maxBytes: 52428800, blockedExtensions: ["exe"] } });
    if (req.method === "POST" && p === "/api/internal/portal/uploads") {
      lastUploadBody = raw;
      return send(res, 201, { ok: true, file: { name: decodeURIComponent(req.headers["x-file-name"] || ""), size: raw.length } });
    }
    if (p === "/api/internal/portal/shares/share-0000-aaaa/download") {
      return send(res, 200, "%PDF", "application/pdf", { "Content-Disposition": 'inline; filename="a.pdf"' });
    }
    return send(res, 404, {});
  });
});

let server;
let base;
let db;
let cookie;
let csrf;

async function call(method, url, { body, raw, headers = {}, withCsrf = true } = {}) {
  const h = { Accept: "application/json", "X-Internal-Auth": "test", Cookie: `__Host-portal_sid=${cookie}`, ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  if (withCsrf && method !== "GET") h["X-Portal-CSRF"] = csrf;
  const res = await fetch(base + url, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = {};
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = {}; }
  return { status: res.status, data, buf, headers: res.headers };
}
function sendFile(name, content, { headers = {}, withCsrf = true } = {}) {
  return call("POST", "/api/dateien/senden", { raw: Buffer.from(content), withCsrf, headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(name), ...headers } });
}
const targetCalls = () => seen.filter((s) => !s.path.startsWith("/api/internal/portal/contacts/"));

before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${fake.address().port}`;
  for (const k of ["CUSTOMERS_URL", "TICKETS_URL", "KNOW_URL", "EMERGENCY_URL", "RUNBOOKS_URL", "SETTINGS_URL", "STATUS_URL", "SHARE_URL"]) process.env[k] = url;
  const { createApp } = require("../server");
  db = getDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => fake.close(r));
});
beforeEach(() => {
  db.exec("DELETE FROM rate_events; DELETE FROM sessions; DELETE FROM audit;");
  const s = sessions.createSession(db, { contactId: "k-1", customerId: "c-1", emailHash: "h" });
  cookie = s.cookie;
  csrf = s.csrfToken;
  seen.length = 0;
  sections = ["status", "files"];
  upstream = {};
  lastUploadBody = null;
});

// --- Abschnitte -------------------------------------------------------------------------------------

test("/api/me nennt die freigeschalteten Bereiche (nur bekannte Kurznamen)", async () => {
  sections = ["files", "unbekannt", "status"];
  const r = await call("GET", "/api/me");
  assert.deepEqual(r.data.sections, ["files", "status"]);
  sections = [];
  assert.deepEqual((await call("GET", "/api/me")).data.sections, []);
});

test("Bereich aus: alle neuen Wege 404, kein Aufruf an status/share", async () => {
  sections = [];
  for (const [m, u] of [["GET", "/api/status"], ["GET", "/api/dateien"], ["GET", "/api/dateien/share-0000-aaaa/download"]]) {
    assert.equal((await call(m, u)).status, 404, u);
  }
  assert.equal((await sendFile("a.txt", "x")).status, 404);
  assert.deepEqual(targetCalls(), []);
  sections = ["files"];
  assert.equal((await call("GET", "/api/status")).status, 404, "Status bleibt aus, auch wenn Dateien an sind");
  sections = ["status"];
  assert.equal((await call("GET", "/api/dateien")).status, 404);
});

test("ohne Sitzung: 401, kein Aufruf", async () => {
  for (const u of ["/api/status", "/api/dateien", "/api/dateien/share-0000-aaaa/download"]) {
    const r = await fetch(base + u, { headers: { "X-Internal-Auth": "test", Accept: "application/json" } });
    assert.equal(r.status, 401, u);
  }
  assert.deepEqual(targetCalls(), []);
});

// --- Status -----------------------------------------------------------------------------------------

test("Status: Kontext unverändert mit PORTAL_API_SECRET an status, Antwort durchgereicht", async () => {
  const r = await call("GET", "/api/status?customer=fremd");
  assert.equal(r.status, 200);
  assert.equal(r.data.monitors[0].stateLabel, "In Betrieb");
  const c = targetCalls().find((s) => s.path.startsWith("/api/internal/portal/monitors"));
  assert.equal(c.path, "/api/internal/portal/monitors", "keine Kundenkennung aus der Anfrage");
  assert.equal(c.ctx, CONTEXT);
  assert.match(String(c.auth), /^v1\./);
});

test("Status: 404 von status → 404, Fehler → 503 mit freundlichem Text", async () => {
  upstream["/api/internal/portal/monitors"] = 404;
  assert.equal((await call("GET", "/api/status")).status, 404);
  upstream["/api/internal/portal/monitors"] = 500;
  const r = await call("GET", "/api/status");
  assert.equal(r.status, 503);
  assert.match(r.data.error, /nicht erreichbar/);
});

// --- Dateien ----------------------------------------------------------------------------------------

test("Dateien: Liste und Upload-Angaben zusammengeführt; Teilausfall markiert", async () => {
  const r = await call("GET", "/api/dateien");
  assert.equal(r.status, 200);
  assert.equal(r.data.shares.length, 1);
  assert.equal(r.data.send.open, true);
  assert.equal(r.data.send.limits.maxBytes, 52428800);
  assert.equal(r.data.partial, false);
  upstream["/api/internal/portal/uploads"] = 500;
  const part = await call("GET", "/api/dateien");
  assert.equal(part.data.shares.length, 1);
  assert.equal(part.data.partial, true);
  assert.equal(part.data.send, null);
});

test("Download: über das Portal als Anhang, Prüfprotokoll, ungültige Kennungen erreichen share nicht", async () => {
  const r = await call("GET", "/api/dateien/share-0000-aaaa/download");
  assert.equal(r.status, 200);
  assert.equal(r.buf.toString(), "%PDF");
  assert.match(r.headers.get("content-disposition"), /^attachment/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(db.prepare("SELECT kind FROM audit").all().map((a) => a.kind), ["file_download"]);
  const one = await call("GET", "/api/dateien/share-0000-aaaa/download?file=file-0000-aaaa");
  assert.equal(one.status, 200);
  assert.ok(targetCalls().some((c) => c.path === "/api/internal/portal/shares/share-0000-aaaa/download?file=file-0000-aaaa"));
  seen.length = 0;
  for (const u of ["/api/dateien/..%2F..%2Fx/download", "/api/dateien/kurz/download", "/api/dateien/share-0000-aaaa/download?file=..%2Fx"]) {
    assert.equal((await call("GET", u)).status, 404, u);
  }
  assert.deepEqual(targetCalls(), []);
});

test("Download: höchstens 10 je Minute und Kontakt (429 in Sie-Form, kein Aufruf an share)", async () => {
  for (let i = 0; i < 10; i++) assert.equal((await call("GET", "/api/dateien/share-0000-aaaa/download")).status, 200, `Abruf ${i + 1}`);
  seen.length = 0;
  const r = await call("GET", "/api/dateien/share-0000-aaaa/download");
  assert.equal(r.status, 429);
  assert.match(r.data.error, /Bitte warten Sie/);
  assert.deepEqual(targetCalls(), []);
});

test("Download: 404/410 von share → 404 mit freundlichem Text", async () => {
  upstream["/api/internal/portal/shares/share-0000-aaaa/download"] = 410;
  const r = await call("GET", "/api/dateien/share-0000-aaaa/download");
  assert.equal(r.status, 404);
  assert.match(r.data.error, /nicht \(mehr\)/);
});

// --- Datei an uns senden ----------------------------------------------------------------------------

test("Senden: ungepuffert an share, Bytes und Name unverändert, Kontext + Geheimnis, Protokoll", async () => {
  const content = Buffer.from("Hallo Team äöü");
  const r = await sendFile("Bericht ä.txt", content);
  assert.equal(r.status, 201);
  assert.equal(r.data.file.name, "Bericht ä.txt");
  assert.ok(lastUploadBody.equals(content));
  const c = targetCalls().find((s) => s.method === "POST");
  assert.equal(c.path, "/api/internal/portal/uploads");
  assert.equal(c.ctx, CONTEXT);
  assert.match(String(c.auth), /^v1\./);
  assert.equal(c.headers["content-length"], String(content.length));
  assert.equal(decodeURIComponent(c.headers["x-file-name"]), "Bericht ä.txt");
  assert.deepEqual(db.prepare("SELECT kind FROM audit").all().map((a) => a.kind), ["file_sent"]);
});

// Review Welle B: der Browser schickt den Typ der Datei (file.type). Eine .json-Datei kommt als
// application/json -- der JSON-Parser des Portals darf ihren Rumpf nicht vorher lesen.
test("Senden: auch eine JSON-Datei (application/json) kommt unverändert bei share an", async () => {
  const content = Buffer.from('{"kunde":"Beispiel","werte":[1,2,3]}');
  const r = await sendFile("export.json", content, { headers: { "Content-Type": "application/json" } });
  assert.equal(r.status, 201);
  assert.ok(lastUploadBody && lastUploadBody.equals(content), "Rumpf unverändert weitergereicht");
  const c = targetCalls().find((s) => s.method === "POST");
  assert.equal(c.headers["content-type"], "application/json");
});

test("Senden: CSRF Pflicht, Name Pflicht, über 50 MB sofort 413 -- jeweils ohne Aufruf an share", async () => {
  assert.equal((await sendFile("a.txt", "x", { withCsrf: false })).status, 403);
  assert.equal((await call("POST", "/api/dateien/senden", { raw: Buffer.from("x"), headers: { "Content-Type": "application/octet-stream" } })).status, 400);
  // Angekündigt 51 MB, gesendet nur 10 Bytes: die Antwort muss allein aus dem Kopf kommen, bevor
  // ein Byte des Rumpfs gelesen oder weitergereicht wird.
  const big = await rawPost("/api/dateien/senden", { "Content-Type": "application/octet-stream", "X-File-Name": "gross.bin", "Content-Length": String(51 * 1024 * 1024) }, Buffer.alloc(10));
  assert.equal(big.status, 413);
  assert.match(big.body, /höchstens 50 MB/);
  assert.deepEqual(targetCalls(), []);
});

function rawPost(url, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request(base + url, { method: "POST", headers: { "X-Internal-Auth": "test", Cookie: `__Host-portal_sid=${cookie}`, "X-Portal-CSRF": csrf, Accept: "application/json", ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        r.destroy();
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    r.on("error", (e) => (e.code === "ECONNRESET" ? null : reject(e)));
    r.write(body);
  });
}

test("Senden: Ablehnung von share (Typ, gesperrt) wird mit deren Text weitergegeben, Ausfall → 503", async () => {
  upstream["/api/internal/portal/uploads"] = 400;
  const bad = await sendFile("tool.exe", "x");
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /nicht erlaubt/);
  upstream["/api/internal/portal/uploads"] = 409;
  assert.equal((await sendFile("a.txt", "x")).status, 409);
  upstream["/api/internal/portal/uploads"] = 500;
  assert.equal((await sendFile("a.txt", "x")).status, 503);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit WHERE kind = 'file_sent'").get().n, 0, "nur Angenommenes steht im Protokoll");
});

test("Senden: höchstens 20 Dateien je Stunde und Kunde; abgelehnte zählen nicht", async () => {
  upstream["/api/internal/portal/uploads"] = 400;
  await sendFile("tool.exe", "x");
  for (let i = 0; i < 20; i++) assert.equal((await sendFile(`d${i}.txt`, "x")).status, 201, `Datei ${i + 1}`);
  seen.length = 0;
  const r = await sendFile("zuviel.txt", "x");
  assert.equal(r.status, 429);
  assert.match(r.data.error, /Bitte versuchen Sie es später/);
  assert.deepEqual(targetCalls(), []);
});

// --- Oberfläche -------------------------------------------------------------------------------------

const PUBLIC = path.join(__dirname, "..", "public");
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

test("Navigation: Status und Dateien nur, wenn der Bereich freigeschaltet ist", () => {
  const js = read("common.js");
  assert.match(js, /\{ href: "\/status\.html", label: "Status", match: \["\/status\.html"\], section: "status" \}/);
  assert.match(js, /\{ href: "\/dateien\.html", label: "Dateien", match: \["\/dateien\.html"\], section: "files" \}/);
  assert.match(js, /if \(item\.section && !\(me\.sections \|\| \[\]\)\.includes\(item\.section\)\) continue;/);
  assert.match(js, /dispatchEvent\(new CustomEvent\("portal:me"/);
});

test("Startseite (Vorgänge): Kacheln für Status/Dateien, nur bei freigeschaltetem Bereich", () => {
  const html = read("tickets.html");
  assert.match(html, /<ul class="kpi-grid portal-tiles" id="portal-tiles" aria-label="Ihre Bereiche" hidden><\/ul>/);
  assert.match(html, /<script src="\/tiles\.js"><\/script>/);
  const js = read("tiles.js");
  assert.match(js, /sections\.includes\("status"\)/);
  assert.match(js, /sections\.includes\("files"\)/);
});

for (const page of ["status", "dateien"]) {
  test(`${page}.html: Kopf wie alle Portalseiten, .view-header mit H1, Sie-Form, keine Inline-Skripte`, () => {
    const html = read(`${page}.html`);
    const head = html.slice(0, html.indexOf("</head>"));
    const order = ["/shared/tokens.css", "/shared/branding/brand.css", "/shared/branding/favicon.svg", "/shared/brand.js", "/shared/theme.js", "/shared/dialog.js", "/portal.css"];
    let last = -1;
    for (const ref of order) {
      const at = head.indexOf(ref);
      assert.ok(at > last, `${ref} in der richtigen Reihenfolge`);
      last = at;
    }
    assert.match(html, /<html lang="de" data-app="portal" data-formal[ >]/);
    assert.match(html, /<div class="view-header">\s*<div>\s*<h1>/);
    assert.ok(html.includes('<script src="/common.js"></script>') && html.includes(`<script src="/${page}.js"></script>`) && html.includes('<script src="/footer.js"></script>'));
    assert.doesNotMatch(html, /<script>(?!<\/script>)|onclick=|style="/);
    const text = html.replace(/<[^>]+>/g, " ");
    assert.match(text, /\b(Sie|Ihre?n?)\b/);
    assert.doesNotMatch(text, /\b(du|dein|deine|dich|dir)\b/i);
  });
}

// Die Seiten-Skripte legen ihre reine Aufbereitung offen (window.portalStatusView / portalFilesView),
// damit sie hier ohne Browser geprüft werden kann: Zustand immer als Zeichen UND Wort.
function loadView(file, name) {
  const ctx = { window: {}, console };
  vm.runInNewContext(read(file), ctx);
  return ctx.window[name];
}

test("Status-Ansicht: jeder Zustand mit Zeichen und Wort, Verfügbarkeit deutsch formatiert, Sie-Form", () => {
  const V = loadView("status.js", "portalStatusView");
  for (const state of ["up", "down", "flapping", "maintenance", "unknown", "erfunden"]) {
    const s = V.stateBadge(state, "");
    assert.ok(s.glyph && s.glyph.length >= 1, state);
    assert.ok(s.label.length > 2, state);
    assert.match(s.className, /^badge/);
  }
  assert.equal(V.stateBadge("down", "Gestört").glyph, "✕");
  assert.equal(V.stateBadge("up", "In Betrieb").label, "In Betrieb");
  assert.equal(V.percent(99.5), "99,50 %");
  assert.equal(V.percent(null), "noch keine Daten");
  assert.equal(V.summaryText({ total: 3, ok: 3, problems: 0, maintenance: 0, unknown: 0 }).text, "Alle 3 Dienste sind in Betrieb.");
  assert.match(V.summaryText({ total: 3, ok: 1, problems: 2, maintenance: 0, unknown: 0 }).text, /^2 von 3 Diensten sind gestört/);
  assert.equal(V.summaryText({ total: 0 }).text, "Für Ihr Unternehmen sind noch keine Dienste im Kundenportal freigegeben.");
  assert.match(V.windowText({ kind: "weekly", weekday: 0, startMinute: 120, durationMinutes: 60 }), /^Jeden Sonntag, 02:00–03:00 Uhr$/);
  // Review Welle B: Ortszeit ohne Zusatz, ältere Fenster in Weltzeit mit Hinweis (sonst 1–2 h daneben).
  assert.equal(V.windowText({ kind: "weekly", weekday: 1, startMinute: 1320, durationMinutes: 60, tz: "Europe/Berlin" }), "Jeden Montag, 22:00–23:00 Uhr");
  assert.equal(V.windowText({ kind: "weekly", weekday: 1, startMinute: 1320, durationMinutes: 60, tz: "UTC" }), "Jeden Montag, 22:00–23:00 Uhr (Weltzeit, UTC)");
});

test("Dateien-Ansicht: Wort „verfügbar/abgelaufen“ mit Zeichen, Größen, Prüfung vor dem Senden", () => {
  const V = loadView("dateien.js", "portalFilesView");
  // JSON-Kopie: Objekte aus dem vm-Kontext haben einen eigenen Prototyp.
  const plain = (o) => JSON.parse(JSON.stringify(o));
  assert.deepEqual(plain(V.availability("available")), { glyph: "✓", label: "verfügbar", className: "badge st-ok" });
  assert.deepEqual(plain(V.availability("expired")), { glyph: "–", label: "abgelaufen", className: "badge" });
  assert.equal(V.size(1536), "1,5 KB");
  assert.equal(V.size(52428800), "50 MB");
  const limits = { maxBytes: 100, blockedExtensions: ["exe", "js"] };
  assert.equal(V.precheck({ name: "a.pdf", size: 10 }, limits), null);
  assert.match(V.precheck({ name: "a.EXE", size: 10 }, limits), /aus Sicherheitsgründen/);
  assert.match(V.precheck({ name: "a.pdf", size: 101 }, limits), /zu groß/);
  assert.match(V.precheck({ name: "a.pdf", size: 0 }, limits), /leer/);
});
