// Monatsverfügbarkeit je Kunde für den einen Kundenbericht (P10 monatsbericht): Monatsgrenzen in
// Europe/Berlin (nicht UTC), Verfügbarkeit je Monitor und gesamt, Störungen mit Dauer, nur
// Verfügbarkeits-Arten, nur der angefragte Kunde, interne Route hinter CUSTOMERS_INTERNAL_SECRET.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-monthly-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const A = require("../lib/availability");
const MR = require("../lib/monthly-report");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;
const T = (iso) => Date.parse(iso);
const NOW = T("2026-10-05T08:00:00Z");

function insertCustomer(name, centralId, active = 1) {
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, ?, ?)").run(name, centralId, null, active, 0).lastInsertRowid;
}
function insertMonitor({ kind = "http", name, customerId, active = 1 }) {
  const now = Date.now();
  return db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 'https://beispiel.test', '{}', 300, 1, ?, 0, 0, ?, ?)`
    )
    .run(kind, name, customerId, active, now, now).lastInsertRowid;
}
function hourly(monitorId, hourIso, up, total) {
  db.prepare("INSERT OR REPLACE INTO checks_hourly (monitor_id, hour_ts, up_count, total_count) VALUES (?, ?, ?, ?)").run(monitorId, T(hourIso), up, total);
}
function incident(monitorId, startIso, endIso, { consequenceOf = null } = {}) {
  db.prepare("INSERT INTO incidents (monitor_id, started_at, resolved_at, cause, consequence_of_id) VALUES (?, ?, ?, 'Test', ?)").run(monitorId, T(startIso), endIso ? T(endIso) : null, consequenceOf);
}

// Wasserstand hinter alle Teststunden, sonst zählen die Stundenzeilen nicht (lib/availability.js).
A.setWatermark(db, T("2026-10-05T00:00:00Z"));

const kunde = insertCustomer("Musterbau GmbH", "aaaaaaaa-0000-0000-0000-000000000001");
const fremd = insertCustomer("Fremd AG", "bbbbbbbb-0000-0000-0000-000000000002");
const papierkorb = insertCustomer("Gelöscht GmbH", "cccccccc-0000-0000-0000-000000000003", 0);

const web = insertMonitor({ name: "Website", customerId: kunde });
const mail = insertMonitor({ kind: "smtp", name: "Mailserver", customerId: kunde });
const dom = insertMonitor({ kind: "domain", name: "Domain-Ablauf", customerId: kunde }); // keine Verfügbarkeits-Art
const fremdMon = insertMonitor({ name: "Fremde Website", customerId: fremd });

// Berlin im September 2026 = UTC+2: der Monat läuft von 2026-08-31T22:00Z bis 2026-09-30T22:00Z.
hourly(web, "2026-08-31T21:00:00Z", 0, 12); // Stunde VOR dem Monat (Berlin: 23-24 Uhr 31.08.) -- darf nicht zählen
hourly(web, "2026-08-31T22:00:00Z", 12, 12); // erste Stunde des Septembers (Berlin 00:00)
hourly(web, "2026-09-10T10:00:00Z", 6, 12); // Ausfall-Stunde mitten im Monat
hourly(web, "2026-09-30T21:00:00Z", 12, 12); // letzte Stunde des Septembers (Berlin 23:00)
hourly(web, "2026-09-30T22:00:00Z", 0, 12); // erste Stunde des Oktobers -- darf nicht zählen
hourly(mail, "2026-09-12T08:00:00Z", 12, 12);
hourly(mail, "2026-09-12T09:00:00Z", 12, 12);
hourly(dom, "2026-09-12T08:00:00Z", 0, 12);
hourly(fremdMon, "2026-09-12T08:00:00Z", 0, 12);

incident(web, "2026-09-10T10:00:00Z", "2026-09-10T11:30:00Z"); // 90 min mitten im Monat
incident(web, "2026-08-31T21:00:00Z", "2026-08-31T23:00:00Z"); // 60 min davon liegen im September (ab 22:00Z)
incident(web, "2026-09-30T21:30:00Z", null); // läuft über das Monatsende: nur 30 min zählen
incident(web, "2026-08-15T10:00:00Z", "2026-08-15T11:00:00Z"); // ganz im August
incident(fremdMon, "2026-09-12T08:00:00Z", "2026-09-12T09:00:00Z");

test("berlinMonthBounds: echte Europe/Berlin-Mitternacht, Sommer-, Winterzeit und Umstellmonat", () => {
  const sep = MR.berlinMonthBounds("2026-09");
  assert.equal(new Date(sep.start).toISOString(), "2026-08-31T22:00:00.000Z");
  assert.equal(new Date(sep.end).toISOString(), "2026-09-30T22:00:00.000Z");
  const jan = MR.berlinMonthBounds("2026-01");
  assert.equal(new Date(jan.start).toISOString(), "2025-12-31T23:00:00.000Z");
  // Oktober 2026: Beginn noch Sommerzeit, Ende schon Winterzeit (Umstellung am 25.10.).
  const oct = MR.berlinMonthBounds("2026-10");
  assert.equal(new Date(oct.start).toISOString(), "2026-09-30T22:00:00.000Z");
  assert.equal(new Date(oct.end).toISOString(), "2026-10-31T23:00:00.000Z");
  assert.equal(MR.berlinMonthBounds("quatsch"), null);
  assert.equal(MR.berlinMonthBounds("2026-13"), null);
});

test("windowCounts: dieselbe Trennung am Wasserstand wie windowAvailability, liefert up und total", () => {
  const b = MR.berlinMonthBounds("2026-09");
  const c = A.windowCounts(db, web, b.start, b.end - 1, NOW);
  assert.deepEqual(c, { up: 30, total: 36 });
  assert.equal(A.windowAvailability(db, web, b.start, b.end - 1, NOW), (30 / 36) * 100);
});

test("buildMonthlyAvailability: Monatsgrenzen Berlin, nur Verfügbarkeits-Arten, Gesamtwert nach Prüfungen gewichtet", () => {
  const r = MR.buildMonthlyAvailability(db, { id: kunde, name: "Musterbau GmbH", central_id: "aaaaaaaa-0000-0000-0000-000000000001" }, "2026-09", { now: NOW });
  assert.equal(r.month, "2026-09");
  assert.equal(r.from, "2026-08-31T22:00:00.000Z");
  assert.equal(r.to, "2026-09-30T22:00:00.000Z");
  assert.deepEqual(r.monitors.map((m) => m.name), ["Mailserver", "Website"], "Domain-Ablauf ist keine Verfügbarkeits-Art, Fremdmonitor gehört dem Kunden nicht");
  const w = r.monitors.find((m) => m.name === "Website");
  assert.equal(w.availabilityPercent, (30 / 36) * 100);
  // 90 min + 60 min (nur der Teil im September) + 30 min (bis Monatsende), der August-Vorfall fehlt.
  assert.equal(w.incidents, 3);
  assert.equal(w.downMinutes, 180);
  assert.equal(w.longestMinutes, 90);
  const m = r.monitors.find((x) => x.name === "Mailserver");
  assert.equal(m.availabilityPercent, 100);
  assert.equal(m.incidents, 0);
  assert.equal(m.downMinutes, 0);
  // gewichtet nach Prüfungen: (30 + 24) von (36 + 24)
  assert.equal(r.total.availabilityPercent, (54 / 60) * 100);
  assert.equal(r.total.incidents, 3);
  assert.equal(r.total.downMinutes, 180);
  assert.equal(r.total.monitors, 2);
});

test("buildMonthlyAvailability: Monitor ohne gezählte Prüfung und ohne Störung taucht nicht auf; Kunde ohne Monitore: leere Liste, kein Wert", () => {
  const leer = insertCustomer("Leer GmbH", "dddddddd-0000-0000-0000-000000000004");
  insertMonitor({ name: "Stumm", customerId: leer });
  const r = MR.buildMonthlyAvailability(db, { id: leer, name: "Leer GmbH", central_id: "dddddddd-0000-0000-0000-000000000004" }, "2026-09", { now: NOW });
  assert.deepEqual(r.monitors, []);
  assert.equal(r.total.availabilityPercent, null);
  assert.equal(r.total.monitors, 0);
});

test("buildMonthlyAvailability: Störung ohne Prüfdaten zählt trotzdem (Monitor erscheint mit Störung, Verfügbarkeit leer)", () => {
  const k = insertCustomer("Nur Störung GmbH", "eeeeeeee-0000-0000-0000-000000000005");
  const m = insertMonitor({ name: "Intranet", customerId: k });
  incident(m, "2026-09-03T10:00:00Z", "2026-09-03T10:20:00Z");
  const r = MR.buildMonthlyAvailability(db, { id: k, name: "Nur Störung GmbH", central_id: "eeeeeeee-0000-0000-0000-000000000005" }, "2026-09", { now: NOW });
  assert.equal(r.monitors.length, 1);
  assert.equal(r.monitors[0].availabilityPercent, null);
  assert.equal(r.monitors[0].downMinutes, 20);
  assert.equal(r.total.availabilityPercent, null);
});

async function listen() {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
async function get(base, p, secret = "cust-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "cust-secret" ? require("@emha/stack-core/service-auth-testkit").headers("tickets", "status") : v ? { "X-Internal-Auth": v } : {});
  const res = await fetch(base + p, { headers: authOf(secret) });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

test("Route /api/internal/report/monthly: Geheimnis, Kunde, Monat", async () => {
  const { server, base } = await listen();
  try {
    const q = (c, m) => `/api/internal/report/monthly?customer=${c}&month=${m}`;
    const ok = await get(base, q("aaaaaaaa-0000-0000-0000-000000000001", "2026-09"));
    assert.equal(ok.status, 200);
    assert.equal(ok.data.customer.centralId, "aaaaaaaa-0000-0000-0000-000000000001");
    assert.equal(ok.data.monitors.length, 2);
    // fremde Monitore tauchen nie auf
    assert.ok(!ok.data.monitors.some((m) => m.name === "Fremde Website"));

    // falsches/fehlendes Geheimnis und das App-eigene Geheimnis: 404, nie 403 (Route verrät sich nicht)
    assert.equal((await get(base, q("aaaaaaaa-0000-0000-0000-000000000001", "2026-09"), "falsch")).status, 404);
    assert.equal((await get(base, q("aaaaaaaa-0000-0000-0000-000000000001", "2026-09"), null)).status, 404);
    assert.equal((await get(base, q("aaaaaaaa-0000-0000-0000-000000000001", "2026-09"), "app-secret")).status, 404);

    // unbekannter Kunde und Kunde im Papierkorb: 404
    assert.equal((await get(base, q("zzzzzzzz-0000-0000-0000-000000000009", "2026-09"))).status, 404);
    assert.equal((await get(base, q("cccccccc-0000-0000-0000-000000000003", "2026-09"))).status, 404);
    assert.equal((await get(base, "/api/internal/report/monthly?month=2026-09")).status, 404, "ohne customer");

    // Monat: ungültig und Zukunft = 400
    assert.equal((await get(base, q("aaaaaaaa-0000-0000-0000-000000000001", "quatsch"))).status, 400);
    assert.equal((await get(base, q("aaaaaaaa-0000-0000-0000-000000000001", "2099-01"))).status, 400);
    assert.equal((await get(base, "/api/internal/report/monthly?customer=aaaaaaaa-0000-0000-0000-000000000001")).status, 400, "ohne month");
  } finally {
    server.close();
  }
});

after(() => { try { db.close(); } catch { /* egal */ } });
