// P9 portal-eins: Statusseite im Kundenportal. status liefert über GET
// /api/internal/portal/monitors NUR Monitore des Kunden aus dem signierten Kontext, NUR solche mit
// „Im Kundenportal zeigen“, Zustand als Wort, nie Ziel/URL/Fehlertext. Ohne Abschnitt „status“ im
// Kontext: 404 wie ein unbekannter Pfad.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-portal-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "tickets", "settings", "know", "runbooks", "emergency", "share");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-secret";
require("@emha/stack-core/service-auth-testkit").off("status", "settings");

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const portalContext = require("@emha/stack-core/portal-context");
const { stateWord } = require("../lib/portal-routes");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

function insertCustomer(name, centralId, active = 1) {
  return db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, ?, ?)").run(name, centralId, active, NOW).lastInsertRowid;
}
function insertMonitor({ name, target = "intern.example.test", customerId, portalVisible = 1, portalName = null, state = "up", active = 1, lastChangeAt = NOW - DAY, detail = "geheimes Detail 10.0.0.5" }) {
  const id = db
    .prepare("INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, portal_visible, portal_name, created_at, updated_at) VALUES ('http', ?, ?, ?, '{}', 300, 1, ?, 0, 0, ?, ?, 0, 0)")
    .run(name, customerId, target, active, portalVisible, portalName).lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id, state, last_change_at, last_detail) VALUES (?, ?, ?, ?)").run(id, state, lastChangeAt, detail);
  return id;
}

const muster = insertCustomer("Musterbau Portal GmbH", "cent-muster");
const fremd = insertCustomer("Fremdfirma AG", "cent-fremd");
const papierkorb = insertCustomer("Gelöscht GmbH", "cent-weg", 0);

const website = insertMonitor({ name: "Website https://intern.example.test", portalName: "Unsere Website", customerId: muster, target: "https://intern.example.test/login" });
const mail = insertMonitor({ name: "Mail", portalName: "E-Mail", customerId: muster, state: "down", lastChangeAt: NOW - 3600 * 1000 });
const unsichtbar = insertMonitor({ name: "Firewall intern", customerId: muster, portalVisible: 0 });
const pausiert = insertMonitor({ name: "Pausiert", portalName: "Pausiert", customerId: muster, active: 0 });
const neu = insertMonitor({ name: "Neu", portalName: "Neuer Dienst", customerId: muster, state: "unknown", lastChangeAt: null });
insertMonitor({ name: "Fremd sichtbar", portalName: "Fremde Website", customerId: fremd });
insertMonitor({ name: "Papierkorb sichtbar", portalName: "Weg", customerId: papierkorb });

// Verfügbarkeit 30 Tage: Website 3 von 4 Prüfungen gut = 75 %. Migration 10 setzt den Wasserstand
// der Verdichtung auf „jetzt“ -- ohne ihn gelten wie vor jeder Verdichtung die Rohzeilen.
db.prepare("DELETE FROM meta WHERE key = 'compacted_until'").run();
const insertCheck = db.prepare("INSERT INTO checks_raw (monitor_id, ts, up, counted) VALUES (?, ?, ?, 1)");
insertCheck.run(website, NOW - 2 * DAY, 1);
insertCheck.run(website, NOW - 2 * DAY + 1000, 1);
insertCheck.run(website, NOW - DAY, 0);
insertCheck.run(website, NOW - 1000, 1);
// Laufende automatische Störung am Mail-Monitor (Ursache bleibt intern).
db.prepare("INSERT INTO incidents (monitor_id, started_at, resolved_at, cause) VALUES (?, ?, NULL, ?)").run(mail, NOW - 3600 * 1000, "connect ECONNREFUSED 10.0.0.5:25");
// Manuelle Störungsmeldungen: eine offene beim Kunden, eine behobene, eine beim fremden Kunden.
function manualIncident(customerId, title, status, message) {
  const id = db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(customerId, title, status, NOW - 7200 * 1000, NOW - 600 * 1000).lastInsertRowid;
  db.prepare("INSERT INTO manual_incident_updates (incident_id, status, message, ts) VALUES (?, ?, ?, ?)").run(id, status, message, NOW - 600 * 1000);
}
manualIncident(muster, "Mailversand verzögert", "identified", "Wir arbeiten daran.");
manualIncident(muster, "Alte Störung", "resolved", "Behoben.");
manualIncident(fremd, "Fremde Störung", "investigating", "nicht für Musterbau");
// Wartungsfenster: laufend am Website-Monitor, künftig kundenweit, vergangen, an unsichtbarem Monitor, fremd.
const insertWindow = db.prepare("INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, start_ts, end_ts, weekday, start_minute, duration_minutes, created_at, tz) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
insertWindow.run(website, null, "Website-Umzug", "once", NOW - 600 * 1000, NOW + 3600 * 1000, null, null, null, NOW, "Europe/Berlin");
insertWindow.run(null, muster, "Monatliche Wartung", "once", NOW + 5 * DAY, NOW + 5 * DAY + 7200 * 1000, null, null, null, NOW, "Europe/Berlin");
insertWindow.run(null, muster, "Vorbei", "once", NOW - 5 * DAY, NOW - 4 * DAY, null, null, null, NOW, "Europe/Berlin");
insertWindow.run(unsichtbar, null, "Firewall-Update", "once", NOW + DAY, NOW + 2 * DAY, null, null, null, NOW, "Europe/Berlin");
insertWindow.run(null, fremd, "Fremde Wartung", "once", NOW + DAY, NOW + 2 * DAY, null, null, null, NOW, "Europe/Berlin");
insertWindow.run(null, muster, "Sonntags-Wartung", "weekly", null, null, 0, 120, 60, NOW, "Europe/Berlin");

function ctx({ customer = "cent-muster", sections = ["status"], secret = "portal-context-secret" } = {}) {
  return portalContext.sign({ contactCentralId: "kontakt-1", customerCentralId: customer, scope: "own", portalEnabledAt: 1, name: "Petra", email: null, sections }, secret);
}

async function withApp(fn) {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}
function get(base, { auth = "portal-api-secret", context = ctx() } = {}) {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "portal-api-secret" ? require("@emha/stack-core/service-auth-testkit").headers("portal", "status") : v ? { "X-Internal-Auth": v } : {});
  const headers = { Accept: "application/json" };
  Object.assign(headers, authOf(auth));
  if (context) headers["X-Portal-Context"] = context;
  return fetch(`${base}/api/internal/portal/monitors`, { headers });
}

test("Migration 16: portal_visible (Vorgabe 0) und portal_name an monitors", () => {
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 16").get());
  const cols = Object.fromEntries(db.prepare("PRAGMA table_info(monitors)").all().map((c) => [c.name, c]));
  assert.ok(cols.portal_visible && cols.portal_name);
  assert.equal(String(cols.portal_visible.dflt_value), "0");
  const fresh = db.prepare("INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at) VALUES ('http', 'x', 'y', '{}', 300, 1, 0, 0, 0, 0, 0)").run().lastInsertRowid;
  assert.equal(db.prepare("SELECT portal_visible FROM monitors WHERE id = ?").get(fresh).portal_visible, 0);
  db.prepare("DELETE FROM monitors WHERE id = ?").run(fresh);
});

test("falsches/fehlendes Geheimnis, App-Geheimnis statt Portal-Geheimnis: 404", async () => {
  await withApp(async (base) => {
    assert.equal((await get(base, { auth: null })).status, 404);
    assert.equal((await get(base, { auth: "falsch" })).status, 404);
    assert.equal((await get(base, { auth: "app-secret" })).status, 404);
    assert.equal((await get(base, { auth: "cust-secret" })).status, 404);
  });
});

test("ohne, mit gefälschtem oder fremd signiertem Kontext: 404", async () => {
  await withApp(async (base) => {
    assert.equal((await get(base, { context: null })).status, 404);
    assert.equal((await get(base, { context: "kaputt.abc" })).status, 404);
    assert.equal((await get(base, { context: ctx({ secret: "anderes-geheimnis" }) })).status, 404);
  });
});

test("Abschnitt „status“ nicht freigeschaltet: 404", async () => {
  await withApp(async (base) => {
    assert.equal((await get(base, { context: ctx({ sections: [] }) })).status, 404);
    assert.equal((await get(base, { context: ctx({ sections: ["files"] }) })).status, 404);
  });
});

test("nur eigene, sichtbare, aktive Monitore -- mit Anzeigename und Zustand als Wort", async () => {
  await withApp(async (base) => {
    const r = await get(base);
    assert.equal(r.status, 200);
    const data = await r.json();
    const names = data.monitors.map((m) => m.name);
    assert.deepEqual(names.slice().sort(), ["E-Mail", "Neuer Dienst", "Unsere Website"].sort());
    const byName = Object.fromEntries(data.monitors.map((m) => [m.name, m]));
    // Website steckt in einem laufenden Wartungsfenster -> „Wartung“ statt des Messwerts.
    assert.equal(byName["Unsere Website"].state, "maintenance");
    assert.equal(byName["Unsere Website"].stateLabel, "Wartung");
    assert.equal(byName["E-Mail"].state, "down");
    assert.equal(byName["E-Mail"].stateLabel, "Gestört");
    assert.equal(byName["E-Mail"].since, NOW - 3600 * 1000);
    assert.equal(byName["E-Mail"].incidentSince, NOW - 3600 * 1000, "laufende Störung mit Beginn");
    assert.equal(byName["Neuer Dienst"].stateLabel, "Noch keine Daten");
    assert.equal(byName["Neuer Dienst"].since, null);
    assert.equal(byName["Unsere Website"].availability30d, 75);
    assert.equal(byName["Neuer Dienst"].availability30d, null);
    assert.deepEqual(data.summary, { total: 3, ok: 0, problems: 1, maintenance: 1, unknown: 1 });
  });
});

test("keine Ziele, URLs, Fehlertexte oder Ursachen in der Antwort", async () => {
  await withApp(async (base) => {
    const text = await (await get(base)).text();
    for (const leak of ["intern.example.test", "https://", "10.0.0.5", "ECONNREFUSED", "geheimes Detail", "Firewall", "target", "cause", "Fremd", "Weg"]) {
      assert.ok(!text.includes(leak), `„${leak}“ darf nicht in der Portal-Antwort stehen`);
    }
  });
});

test("Störungsmeldungen: nur offene des eigenen Kunden, Status als Wort", async () => {
  await withApp(async (base) => {
    const data = await (await get(base)).json();
    assert.equal(data.incidents.length, 1);
    assert.equal(data.incidents[0].title, "Mailversand verzögert");
    assert.equal(data.incidents[0].statusLabel, "Ursache erkannt");
    assert.equal(data.incidents[0].message, "Wir arbeiten daran.");
  });
});

test("Wartungsfenster: laufende und künftige des Kunden bzw. seiner sichtbaren Monitore", async () => {
  await withApp(async (base) => {
    const data = await (await get(base)).json();
    const titles = data.maintenance.map((w) => w.title).sort();
    assert.deepEqual(titles, ["Monatliche Wartung", "Sonntags-Wartung", "Website-Umzug"].sort());
    const umzug = data.maintenance.find((w) => w.title === "Website-Umzug");
    assert.equal(umzug.active, true);
    assert.equal(umzug.activeLabel, "läuft gerade");
    assert.deepEqual(umzug.appliesTo, ["Unsere Website"]);
    const monat = data.maintenance.find((w) => w.title === "Monatliche Wartung");
    assert.equal(monat.active, false);
    assert.equal(monat.activeLabel, "geplant");
    assert.equal(monat.appliesTo, null, "kundenweit = alle Dienste");
    const sonntag = data.maintenance.find((w) => w.title === "Sonntags-Wartung");
    assert.equal(sonntag.kind, "weekly");
    assert.equal(sonntag.weekday, 0);
    assert.equal(sonntag.startMinute, 120);
    assert.equal(sonntag.durationMinutes, 60);
  });
});

test("fremder Kunde sieht nur seine Monitore; Kunde im Papierkorb oder unbekannt: leere Liste", async () => {
  await withApp(async (base) => {
    const f = await (await get(base, { context: ctx({ customer: "cent-fremd" }) })).json();
    assert.deepEqual(f.monitors.map((m) => m.name), ["Fremde Website"]);
    assert.equal(f.incidents[0].title, "Fremde Störung");
    for (const customer of ["cent-weg", "cent-gibt-es-nicht"]) {
      const r = await get(base, { context: ctx({ customer }) });
      assert.equal(r.status, 200);
      const d = await r.json();
      assert.deepEqual(d.monitors, []);
      assert.deepEqual(d.incidents, []);
      assert.deepEqual(d.maintenance, []);
    }
  });
});

test("Kennung aus der Anfrage wird nie übernommen (Query-Parameter wirkungslos)", async () => {
  await withApp(async (base) => {
    const r = await fetch(`${base}/api/internal/portal/monitors?customer=cent-fremd&customerId=${fremd}`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("portal", "status"), "X-Portal-Context": ctx() } });
    const data = await r.json();
    assert.ok(!data.monitors.some((m) => m.name === "Fremde Website"));
  });
});

test("stateWord: jedes Wort hat ein Zeichen, kein Zustand nur als Farbe", () => {
  for (const s of ["up", "down", "flapping", "unknown", "maintenance"]) {
    const w = stateWord(s);
    assert.ok(w.label && w.label.length > 2, s);
  }
  assert.equal(stateWord("up").label, "In Betrieb");
  assert.equal(stateWord("flapping").label, "Eingeschränkt");
  assert.equal(stateWord("irgendwas").label, "Noch keine Daten");
});

// --- Monitor-Editor ------------------------------------------------------------------------------

const adminHeaders = { "Content-Type": "application/json", "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "admins", "X-Authentik-Username": "moh", "X-Authentik-Name": "Moritz" };
const call = (base, method, url, body) => fetch(base + url, { method, headers: adminHeaders, body: body === undefined ? undefined : JSON.stringify(body) });
const baseMonitor = { kind: "http", name: "Shop", target: "https://shop.example.org", intervalSeconds: 300, retriesBeforeDown: 2 };

test("Editor: „Im Kundenportal zeigen“ speichert, Anzeigename wird beim Einschalten übernommen", async () => {
  await withApp(async (base) => {
    const created = await call(base, "POST", "/api/monitors", { ...baseMonitor, customerId: muster, portalVisible: true });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    let m = await (await call(base, "GET", `/api/monitors/${id}`)).json();
    assert.equal(m.portalVisible, true);
    assert.equal(m.portalName, "Shop", "ohne eigenen Namen gilt der Monitorname -- sichtbar im Editor");
    const put = await call(base, "PUT", `/api/monitors/${id}`, { ...baseMonitor, customerId: muster, portalVisible: true, portalName: "Onlineshop" });
    assert.equal(put.status, 200);
    m = await (await call(base, "GET", `/api/monitors/${id}`)).json();
    assert.equal(m.portalName, "Onlineshop");
    // PUT ohne die Felder (z. B. Pausieren) lässt beides stehen.
    await call(base, "PUT", `/api/monitors/${id}`, { ...baseMonitor, customerId: muster, active: false });
    m = await (await call(base, "GET", `/api/monitors/${id}`)).json();
    assert.equal(m.portalVisible, true);
    assert.equal(m.portalName, "Onlineshop");
    await call(base, "PUT", `/api/monitors/${id}`, { ...baseMonitor, customerId: muster, portalVisible: false });
    m = await (await call(base, "GET", `/api/monitors/${id}`)).json();
    assert.equal(m.portalVisible, false);
    const list = await (await call(base, "GET", "/api/monitors?summary=0")).json();
    assert.equal(list.monitors.find((x) => x.id === id).portalVisible, false);
  });
});

test("Editor: ablehnende Prüfung vor dem Speichern", async () => {
  await withApp(async (base) => {
    assert.equal((await call(base, "POST", "/api/monitors", { ...baseMonitor, customerId: muster, portalVisible: "ja" })).status, 400);
    const noCustomer = await call(base, "POST", "/api/monitors", { ...baseMonitor, customerId: null, portalVisible: true });
    assert.equal(noCustomer.status, 400);
    assert.match((await noCustomer.json()).error, /Kunde/);
    assert.equal((await call(base, "POST", "/api/monitors", { ...baseMonitor, customerId: muster, portalVisible: true, portalName: "x".repeat(121) })).status, 400);
    assert.equal((await call(base, "POST", "/api/monitors", { ...baseMonitor, customerId: muster, portalVisible: true, portalName: "Zeile\nZwei" })).status, 400);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors WHERE name = 'Shop' AND portal_visible = 1 AND portal_name != 'Shop' AND portal_name != 'Onlineshop'").get().n, 0);
  });
});

test("Oberfläche: Schalter im Monitor-Editor (zentral gestaltet) und Feld für den Anzeigenamen", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(js, /<label class="switch-line"><input type="checkbox" role="switch" id="mf-portal-visible"[^>]*> Im Kundenportal zeigen<\/label>/);
  assert.match(js, /id="mf-portal-name"/);
  assert.match(js, /portalVisible: overlay\.querySelector\("#mf-portal-visible"\)\.checked/);
});
