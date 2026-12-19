// Gerätesicht im Kundenportal (RMM-Abgleich Nr. 50): Das Portal reicht nur durch. Geprüft wird, dass
//   (1) der Bereich „devices“ je Kunde schaltbar ist (aus = 404, kein Aufruf an doku),
//   (2) den Kunden allein die Sitzung bestimmt (signierter Kontext aus dem Live-Check; ein Parameter der
//       Anfrage kommt nie bis doku) — zwei Sitzungen sehen zwei verschiedene Gerätelisten,
//   (3) eine fremde Geräte-ID 404 ergibt und eine kaputte Kennung doku gar nicht erst erreicht,
//   (4) ist doku nicht angebunden oder nicht erreichbar, die Liste einen Leerzustand (200, available:false)
//       statt eines Fehlers liefert,
//   (5) nur die Whitelist-Felder an den Browser gehen, und
//   (6) die Seite Zeichen + Wort, Sie-Form und die gemeinsamen Komponenten nutzt.
"use strict";
const kit = require("@emha/stack-core/service-auth-testkit");
kit.install("portal");
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const vm = require("vm");

process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-geraete-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";

const { getDb } = require("../lib/db");
const sessions = require("../lib/sessions");

const CTX = { "k-1": "kontext-kunde-eins", "k-2": "kontext-kunde-zwei" };
let sections = ["devices"];
const seen = [];

const FIELDS = { ref: "g11", name: "PC-Buchhaltung", type: "Arbeitsplatz", manufacturer: "Dell Inc.", model: "OptiPlex 7090", os: "Windows 11 Pro", location: "Zentrale", state: "online", stateLabel: "Online", lastContact: "2026-12-04T09:00:00.000Z", openAlerts: 0, patchState: "current", patchLabel: "Aktuell", purchaseDate: "2022-06-01", ageYears: 4.5, ageText: "4,5 Jahre", ageEstimated: false, warrantyUntil: "2027-06-01", warrantyState: "valid", warrantyLabel: "Gültig" };
// doku liefert je Kontext andere Geräte — und (Fehlerfall) Felder, die das Portal nie weitergeben darf.
const DEVICES = {
  [CTX["k-1"]]: [{ ...FIELDS, passwort: "geheim", ip: "10.0.0.5", serial: "SN-1", customerId: 1 }, { ...FIELDS, ref: "g12", name: "FW-01", type: "Firewall" }],
  [CTX["k-2"]]: [{ ...FIELDS, ref: "g21", name: "SRV-ZWEI", type: "Server", state: "offline", stateLabel: "Offline", openAlerts: 3 }],
};
let dokuDown = false;

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}
const fake = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  seen.push({ method: req.method, path: p + url.search, ctx: req.headers["x-portal-context"], auth: req.headers["x-service-token"] });
  if (!kit.accepts(req)) return send(res, 404, {});
  const m = /^\/api\/internal\/portal\/contacts\/(k-\d)$/.exec(p);
  if (req.method === "GET" && m) {
    const id = m[1];
    return send(res, 200, {
      contactId: id, customerId: id === "k-1" ? "c-1" : "c-2", name: id === "k-1" ? "Petra Kunde" : "Paul Zwei", emailHash: "h", access: "own", context: CTX[id], sections,
      profile: { email: "x@kunde.example", phone: null, mobile: null, notify: true },
      customer: { id: id === "k-1" ? "c-1" : "c-2", name: id === "k-1" ? "Kunde GmbH" : "Zwei AG", portalEnabled: true, status: "aktiv" },
    });
  }
  if (dokuDown) return req.destroy();
  const list = DEVICES[req.headers["x-portal-context"]];
  if (!list) return send(res, 404, {});
  if (p === "/api/internal/portal/devices") return send(res, 200, { devices: list, generatedAt: "x" });
  const one = /^\/api\/internal\/portal\/devices\/(g\d+)$/.exec(p);
  if (one) {
    const dev = list.find((d) => d.ref === one[1]);
    return dev ? send(res, 200, { device: dev, generatedAt: "x" }) : send(res, 404, {});
  }
  return send(res, 404, {});
});

let server;
let base;
let db;
let cookie;
const dokuCalls = () => seen.filter((s) => s.path.startsWith("/api/internal/portal/devices"));

async function call(url, { cookieValue = cookie, headers = {} } = {}) {
  const res = await fetch(base + url, { headers: { Accept: "application/json", "X-Internal-Auth": "test", ...(cookieValue ? { Cookie: `__Host-portal_sid=${cookieValue}` } : {}), ...headers } });
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  return { status: res.status, data };
}
const login = (contactId, customerId) => sessions.createSession(db, { contactId, customerId, emailHash: "h" }).cookie;

before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${fake.address().port}`;
  for (const k of ["CUSTOMERS_URL", "TICKETS_URL", "KNOW_URL", "EMERGENCY_URL", "RUNBOOKS_URL", "SETTINGS_URL", "STATUS_URL", "SHARE_URL", "DOKU_URL"]) process.env[k] = url;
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
  cookie = login("k-1", "c-1");
  seen.length = 0;
  sections = ["devices"];
  dokuDown = false;
  kit.on("portal", "doku");
});

// --- Schalter ---------------------------------------------------------------------------------------

test("Bereich „devices“: /api/me nennt ihn nur, wenn customers ihn freigeschaltet hat", async () => {
  assert.deepEqual((await call("/api/me")).data.sections, ["devices"]);
  sections = [];
  assert.deepEqual((await call("/api/me")).data.sections, []);
  sections = ["status", "devices", "unbekannt"];
  assert.deepEqual((await call("/api/me")).data.sections, ["status", "devices"]);
});

test("Bereich aus: Liste und Detail 404, doku wird nicht gefragt; ohne Sitzung 401", async () => {
  sections = [];
  assert.equal((await call("/api/geraete")).status, 404);
  assert.equal((await call("/api/geraete/g11")).status, 404);
  sections = ["status", "files"];
  assert.equal((await call("/api/geraete")).status, 404, "Status und Dateien öffnen Geräte nicht");
  assert.deepEqual(dokuCalls(), []);
  assert.equal((await call("/api/geraete", { cookieValue: null })).status, 401);
  assert.equal((await call("/api/geraete/g11", { cookieValue: null })).status, 401);
  assert.deepEqual(dokuCalls(), []);
});

// --- Kunde aus der Sitzung -------------------------------------------------------------------------

test("Liste: signierter Kontext der Sitzung mit Dienst-Token an doku, kein Parameter der Anfrage geht durch", async () => {
  const r = await call("/api/geraete?customer=c-2&centralId=c-2&ctx=kontext-kunde-zwei", { headers: { "X-Portal-Context": CTX["k-2"], "X-Portal-Customer": "c-2" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.available, true);
  assert.deepEqual(r.data.devices.map((d) => d.name), ["PC-Buchhaltung", "FW-01"], "Kunde der Sitzung, nicht der Parameter");
  const c = dokuCalls()[0];
  assert.equal(c.path, "/api/internal/portal/devices", "keine Kundenkennung, kein Query-String");
  assert.equal(c.ctx, CTX["k-1"]);
  assert.match(String(c.auth), /^v1\./, "Dienst-Token von portal");
});

test("Zwei Sitzungen, zwei Kunden: jeder sieht nur seine Geräte; die Geräte-ID des anderen ist 404", async () => {
  const second = login("k-2", "c-2");
  const a = await call("/api/geraete");
  const b = await call("/api/geraete", { cookieValue: second });
  assert.deepEqual(a.data.devices.map((d) => d.ref), ["g11", "g12"]);
  assert.deepEqual(b.data.devices.map((d) => d.ref), ["g21"]);
  assert.equal((await call("/api/geraete/g21")).status, 404, "g21 gehört dem anderen Kunden");
  assert.equal((await call("/api/geraete/g11", { cookieValue: second })).status, 404);
  assert.equal((await call("/api/geraete/g21", { cookieValue: second })).status, 200);
});

test("Detail: eigenes Gerät, fremde ID 404, kaputte Kennung erreicht doku nicht", async () => {
  const own = await call("/api/geraete/g12");
  assert.equal(own.status, 200);
  assert.equal(own.data.device.name, "FW-01");
  assert.equal((await call("/api/geraete/g999")).status, 404);
  seen.length = 0;
  for (const bad of ["11", "g0", "g01", "x1", "g1;DROP", "g12345678901", "r5", "..%2F..%2Fx"]) {
    assert.equal((await call(`/api/geraete/${bad}`)).status, 404, bad);
  }
  assert.deepEqual(dokuCalls(), []);
});

// --- Leerzustand -----------------------------------------------------------------------------------

test("doku nicht erreichbar: Liste ist ein Leerzustand (200, available:false), Detail 503 — nie ein Absturz", async () => {
  dokuDown = true;
  const r = await call("/api/geraete");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { available: false, devices: [] });
  const d = await call("/api/geraete/g11");
  assert.equal(d.status, 503);
  assert.match(d.data.error, /nicht erreichbar/);
});

test("doku nicht angebunden (kein Dienst-Schlüssel): Leerzustand ohne Aufruf", async () => {
  kit.off("portal", "doku");
  const r = await call("/api/geraete");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { available: false, devices: [] });
  assert.equal((await call("/api/geraete/g11")).status, 503);
  assert.deepEqual(dokuCalls(), []);
});

test("doku lehnt den Kontext ab (404 auf die Liste): ebenfalls Leerzustand statt Fehler", async () => {
  // doku kennt den Kontext nicht mehr (z. B. Abschnitt dort abgelehnt): Fake antwortet 404.
  delete DEVICES[CTX["k-1"]];
  try {
    const r = await call("/api/geraete");
    assert.deepEqual(r.data, { available: false, devices: [] });
  } finally {
    DEVICES[CTX["k-1"]] = [{ ...FIELDS }, { ...FIELDS, ref: "g12", name: "FW-01", type: "Firewall" }];
  }
});

// --- Whitelist -------------------------------------------------------------------------------------

test("Antwort an den Browser: nur Whitelist-Felder, nichts von dem, was doku fälschlich mitschickt", async () => {
  const list = await call("/api/geraete");
  const detail = await call("/api/geraete/g11");
  const json = JSON.stringify([list.data, detail.data]);
  for (const forbidden of ["geheim", "10.0.0.5", "SN-1", "customerId", "passwort", "serial", "\"ip\""]) assert.ok(!json.includes(forbidden), forbidden);
  const allowed = Object.keys(FIELDS).sort();
  for (const d of [...list.data.devices, detail.data.device]) assert.deepEqual(Object.keys(d).sort(), allowed);
});

// --- Oberfläche ------------------------------------------------------------------------------------

const PUBLIC = path.join(__dirname, "..", "public");
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

test("geraete.html: Kopf wie alle Portalseiten, .view-header, gemeinsame Komponenten, Sie-Form, keine Inline-Skripte", () => {
  const html = read("geraete.html");
  const head = html.slice(0, html.indexOf("</head>"));
  let last = -1;
  for (const ref of ["/shared/tokens.css", "/shared/branding/brand.css", "/shared/branding/favicon.svg", "/shared/brand.js", "/shared/theme.js", "/shared/dialog.js", "/portal.css"]) {
    const at = head.indexOf(ref);
    assert.ok(at > last, `${ref} in der richtigen Reihenfolge`);
    last = at;
  }
  assert.match(html, /<html lang="de" data-app="portal" data-formal[ >]/);
  assert.match(html, /<div class="view-header">\s*<div>\s*<h1 id="page-title">Geräte<\/h1>/);
  assert.match(html, /class="data-table is-cards"/);
  assert.match(html, /class="empty-state"/);
  // Im Image hat der Build __BUILD__ schon durch die Kennung ersetzt; beides ist gültig.
  assert.match(html, /<script src="\/common\.js\?v=[^"]+"><\/script>/);
  assert.match(html, /<script src="\/geraete\.js\?v=[^"]+"><\/script>/);
  assert.doesNotMatch(html, /<script>(?!<\/script>)|onclick=|style="/);
  const text = html.replace(/<[^>]+>/g, " ");
  assert.match(text, /\b(Sie|Ihre?n?)\b/);
  assert.doesNotMatch(text, /\b(du|dein|deine|dich|dir)\b/i);
  const js = read("geraete.js");
  assert.match(js, /className: "row-link"/, "ganze Zeile öffnet über .row-link");
  assert.doesNotMatch(js, /innerHTML|alert\(|confirm\(|prompt\(|localStorage/);
});

test("Navigation: „Geräte“ nur bei freigeschaltetem Bereich", () => {
  const js = read("common.js");
  assert.match(js, /\{ href: "\/geraete\.html", label: "Geräte", match: \["\/geraete\.html"\], section: "devices" \}/);
});

function loadView() {
  const ctx = { window: {}, console };
  vm.runInNewContext(read("geraete.js"), ctx);
  return ctx.window.portalDevicesView;
}

test("Geräte-Ansicht: jeder Zustand, Updatestand und jede Garantie mit Zeichen UND Wort, Sätze in Sie-Form", () => {
  const V = loadView();
  for (const [state, label] of [["online", "Online"], ["delayed", "Verzögert"], ["offline", "Offline"], ["setup", "Wird eingerichtet"], ["never", "Noch nicht gemeldet"], ["none", "Nicht überwacht"], ["erfunden", "Unbekannt"]]) {
    const s = V.stateBadge({ state, stateLabel: label });
    assert.ok(s.glyph.length >= 1 && s.label === label, state);
    assert.match(s.className, /^badge/);
  }
  assert.equal(V.stateBadge({ state: "offline", stateLabel: "Offline" }).glyph, "✕");
  assert.equal(V.stateBadge({ state: "online", stateLabel: "Online" }).glyph, "✓");
  assert.equal(V.patchBadge({ patchState: "pending", patchLabel: "Updates offen" }).glyph, "!");
  assert.equal(V.patchBadge({ patchState: "current", patchLabel: "Aktuell" }).label, "Aktuell");
  assert.equal(V.patchBadge({ patchState: "kaputt" }).label, "Nicht ermittelt");
  assert.equal(V.warrantyBadge({ warrantyState: "valid", warrantyUntil: "2027-06-01" }).label, "Gültig bis 01.06.2027");
  assert.equal(V.warrantyBadge({ warrantyState: "expired", warrantyUntil: "2025-01-31" }).label, "Abgelaufen am 31.01.2025");
  assert.equal(V.warrantyBadge({ warrantyState: "expired", warrantyUntil: "2025-01-31" }).glyph, "✕");
  assert.equal(V.warrantyBadge({}).label, "Nicht hinterlegt");
  assert.equal(V.alertsText({ openAlerts: 0 }), "keine");
  assert.equal(V.alertsText({ openAlerts: 3 }), "! 3");
  assert.equal(V.summaryText([]).text, "Für Ihr Unternehmen sind zurzeit keine Geräte hinterlegt.");
  assert.equal(V.summaryText([{ state: "online" }, { state: "online" }]).text, "Alle 2 Geräte sind in Ordnung.");
  assert.match(V.summaryText([{ state: "offline" }, { state: "online" }]).text, /^1 Gerät ist offline\. Wir kümmern uns darum\.$/);
  assert.match(V.summaryText([{ state: "online", openAlerts: 2 }, { state: "online" }]).text, /bei 1 Gerät gibt es offene Alarme/);
  assert.match(V.summaryText([{ state: "online", patchState: "pending" }, { state: "online" }]).text, /^Bei 1 von 2 Geräten stehen Updates aus\.$/);
  const rows = JSON.parse(JSON.stringify(V.detailRows({ ...FIELDS, manufacturer: null })));
  assert.deepEqual(rows.map((r) => r.label), ["Typ", "Modell", "Betriebssystem", "Standort", "Zustand", "Zuletzt gemeldet", "Offene Alarme", "Updates", "Angeschafft am", "Alter", "Garantie"], "leere Angaben fallen weg");
  assert.equal(rows.find((r) => r.label === "Angeschafft am").text, "01.06.2022");
});
