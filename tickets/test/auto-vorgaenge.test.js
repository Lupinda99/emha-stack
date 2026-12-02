// Paket P7 auto-vorgaenge in tickets: Auto-Lösen je Kunde (Kundenschalter „Automatisch schließen bei
// Entwarnung" aus customers, globale Einstellung nur noch als Rückfall ohne Kunde), Obergrenze
// 20 neue Alarm-Tickets je Kunde und Quelle und Stunde → Sammelticket + Attention-Eintrag
// „Alarmflut", Migration 48 (alert_floods).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-auto-vorgaenge-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb, MIGRATIONS } = require("../lib/db");
const ALERTS = require("../lib/alerts");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
// Dienst-Token des Dienstes, zu dem die Quelle gehört (Quelle ist an den Absender gebunden, Audit A6).
const ALERT_ISS = { status: "status", "doku-rmm": "doku", lookup: "lookup" };
const ALERT_AUTH = (body) => require("@emha/stack-core/service-auth-testkit").headers(ALERT_ISS[body && body.source] || "status", "tickets");
const CONSOLE = require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets"); // Dienst-Token (vf-w3b-auth)

// Kundenschalter je zentraler Kennung, wie customers sie liefern würde (Ausfall: „default").
const switches = new Map();
const lookups = [];
const automation = {
  async get(centralId) {
    lookups.push(centralId);
    if (!centralId) return { autoTickets: true, autoResolve: true, source: "none" };
    if (switches.get(centralId) === "unconfigured") return { autoTickets: true, autoResolve: true, source: "unconfigured" };
    if (!switches.has(centralId)) return { autoTickets: true, autoResolve: true, source: "default" };
    return { ...switches.get(centralId), source: "fresh" };
  },
};

let server;
let base;
let db;
let custA;
let custB;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const alert = (body) => call("POST", "/api/internal/alerts", { body, headers: ALERT_AUTH(body) });
const statusOf = (id) => db.prepare("SELECT status FROM tickets WHERE id = ?").get(id).status;
const setGlobal = (patch) => ALERTS.writeSettings(db, { ...ALERTS.readSettings(db), ...patch });

before(async () => {
  const app = createApp({ customerAutomation: automation });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  // Mit CUSTOMERS_INTERNAL_SECRET ist der Kundenstamm-Abgleich an — Kunden direkt anlegen (wie
  // test/console.test.js), nicht über die eigene Oberfläche.
  const insert = db.prepare("INSERT INTO customers (name, contact_email, central_id, number, active, created_at) VALUES (?, NULL, ?, ?, 1, ?)");
  custA = insert.run("Musterbau Flut", "cent-flut", "K-9001", Date.now()).lastInsertRowid;
  custB = insert.run("Kanzlei Ruhe", "cent-ruhe", "K-9002", Date.now()).lastInsertRowid;
});
after(() => server.close());
beforeEach(() => { lookups.length = 0; });

test("Migration 48: Tabelle alert_floods, Versionsliste aufsteigend und ohne Doppel", () => {
  const cols = db.prepare("PRAGMA table_info(alert_floods)").all().map((c) => c.name);
  for (const c of ["customer_id", "source", "hour_key", "alert_count", "storm_ticket_id", "first_at", "last_at"]) assert.ok(cols.includes(c), `Spalte ${c} fehlt`);
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 48").get());
  const list = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(list, [...list].sort((a, b) => a - b));
  assert.equal(new Set(list).size, list.length);
});

// --- Auto-Lösen je Kunde ------------------------------------------------------------------------------
async function firingThenResolved(externalId, centralId) {
  const base = { source: "status", externalId, customerCentralId: centralId, severity: "error", title: `Störung ${externalId}` };
  const first = await alert(base);
  assert.equal(first.data.action, "created");
  const rec = await alert({ ...base, state: "resolved" });
  return { id: first.data.ticket.id, action: rec.data.action };
}

test("Kundenschalter an, global aus: Ticket wird bei Entwarnung gelöst", async () => {
  setGlobal({ autoResolve: false });
  switches.set("cent-flut", { autoTickets: true, autoResolve: true });
  const r = await firingThenResolved("monitor:ar-1", "cent-flut");
  assert.equal(r.action, "resolved-ticket");
  assert.equal(statusOf(r.id), "geloest");
  assert.ok(lookups.includes("cent-flut"), "tickets fragt den Kundenschalter des Ticket-Kunden");
});

test("Kundenschalter aus, global an: nur Notiz, Ticket bleibt offen", async () => {
  setGlobal({ autoResolve: true });
  switches.set("cent-ruhe", { autoTickets: false, autoResolve: false });
  const r = await firingThenResolved("monitor:ar-2", "cent-ruhe");
  assert.equal(r.action, "resolved");
  assert.equal(statusOf(r.id), "neu");
  setGlobal({ autoResolve: false });
});

test("customers nicht erreichbar ohne bekannten Wert: Vorgabe an (löst)", async () => {
  setGlobal({ autoResolve: false });
  db.prepare("UPDATE customers SET central_id = 'cent-unbekannt' WHERE id = ?").run(custB);
  try {
    const r = await firingThenResolved("monitor:ar-3", "cent-unbekannt");
    assert.equal(r.action, "resolved-ticket");
  } finally {
    db.prepare("UPDATE customers SET central_id = 'cent-ruhe' WHERE id = ?").run(custB);
  }
});

test("ohne Kunde (Unzugeordnet) oder nicht eingerichtet: die globale Einstellung gilt", async () => {
  setGlobal({ autoResolve: false });
  const noCustomer = await firingThenResolved("monitor:ar-4", null);
  assert.equal(noCustomer.action, "resolved", "global aus → bleibt offen");
  setGlobal({ autoResolve: true });
  const noCustomer2 = await firingThenResolved("monitor:ar-5", null);
  assert.equal(noCustomer2.action, "resolved-ticket", "global an → gelöst");
  setGlobal({ autoResolve: false });
  switches.set("cent-flut", "unconfigured");
  const unconfigured = await firingThenResolved("monitor:ar-6", "cent-flut");
  assert.equal(unconfigured.action, "resolved", "Kundenstamm nicht eingerichtet → global (aus)");
  switches.set("cent-flut", { autoTickets: true, autoResolve: true });
});

test("der Kunde des TICKETS zählt (umgehängt), nicht die Kennung in der Erholungsmeldung", async () => {
  setGlobal({ autoResolve: false });
  switches.set("cent-flut", { autoTickets: true, autoResolve: false });
  switches.set("cent-ruhe", { autoTickets: true, autoResolve: true });
  const b = { source: "doku-rmm", externalId: "check:7:device:7", customerCentralId: "cent-flut", severity: "error", title: "Platte voll" };
  const first = await alert(b);
  db.prepare("UPDATE tickets SET customer_id = ? WHERE id = ?").run(custB, first.data.ticket.id);
  const rec = await alert({ ...b, state: "resolved" });
  assert.equal(rec.data.action, "resolved-ticket", "Ticket hängt jetzt an cent-ruhe (Auto-Lösen an)");
  switches.set("cent-flut", { autoTickets: true, autoResolve: true });
});

// --- Obergrenze 20 je Kunde und Quelle und Stunde ---------------------------------------------------------
test("Obergrenze: 20 Einzeltickets je Kunde+Quelle/h, der 21. Alarm geht ins Sammelticket + Attention „Alarmflut“", async () => {
  // Der vorhandene Sturmschutz (N in M Minuten) soll hier nicht greifen.
  setGlobal({ stormLimit: 100, stormWindowMin: 1 });
  db.prepare("DELETE FROM ticket_alerts").run();
  const results = [];
  for (let i = 1; i <= 21; i++) {
    results.push((await alert({ source: "doku-rmm", externalId: `alert:${9000 + i}`, customerCentralId: "cent-flut", severity: "warning", title: `Alarm ${i}` })).data);
  }
  assert.equal(results.slice(0, 20).filter((r) => r.action === "created").length, 20);
  assert.equal(results[20].action, "grouped");
  const storm = results[20].ticket.id;
  assert.match(db.prepare("SELECT title FROM tickets WHERE id = ?").get(storm).title, /Alarmsturm bei Musterbau Flut/);
  assert.match(db.prepare("SELECT description FROM tickets WHERE id = ?").get(storm).description, /20 neue Alarm-Tickets in einer Stunde/);

  const flood = db.prepare("SELECT * FROM alert_floods WHERE customer_id = ? AND source = 'doku-rmm'").all(custA);
  assert.equal(flood.length, 1);
  assert.equal(flood[0].alert_count, 21);
  assert.equal(flood[0].storm_ticket_id, storm);

  // Andere Quelle desselben Kunden: ein offenes Sammelticket des Kunden gewinnt immer (vorhandene
  // Regel), die Flut zählt aber je Quelle — status hat keine.
  const other = (await alert({ source: "status", externalId: "monitor:flut-x", customerCentralId: "cent-flut", title: "Web" })).data;
  assert.equal(other.action, "grouped");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alert_floods WHERE customer_id = ? AND source = 'status'").get(custA).n, 0, "status hat keine Flut");

  // Weiterer Alarm derselben Quelle: zählt hoch, kein zweiter Eintrag.
  await alert({ source: "doku-rmm", externalId: "alert:9100", customerCentralId: "cent-flut", title: "Alarm 22" });
  assert.equal(db.prepare("SELECT alert_count FROM alert_floods WHERE customer_id = ? AND source = 'doku-rmm'").get(custA).alert_count, 22);

  const att = await call("GET", "/api/internal/attention", { headers: CONSOLE });
  assert.equal(att.status, 200);
  const items = att.data.items.filter((it) => /alarmflut/.test(it.id));
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.severity, "warning");
  assert.equal(it.problem, "Alarmflut bei Musterbau Flut: 22 Alarme/h");
  assert.deepEqual(it.customer, { id: "cent-flut", name: "Musterbau Flut" });
  assert.match(it.id, /^tickets:alarmflut:cent-flut:doku-rmm:\d{4}-\d{2}-\d{2}T\d{2}$/, "Schlüssel mit Stundenanteil");
  assert.equal(it.dedupeKey, it.id);
  assert.match(it.action.url, new RegExp(`#/tickets/${storm}`));
  setGlobal({ stormLimit: 5, stormWindowMin: 5 });
});

test("je Kunde und Quelle nur der jüngste Flut-Eintrag (eine Flut über die volle Stunde hinweg)", async () => {
  const row = db.prepare("SELECT * FROM alert_floods WHERE customer_id = ?").get(custA);
  db.prepare("INSERT INTO alert_floods (customer_id, source, hour_key, alert_count, storm_ticket_id, first_at, last_at) VALUES (?, ?, '2000-01-01T00', 30, ?, ?, ?)")
    .run(custA, "doku-rmm", row.storm_ticket_id, row.first_at - 1000, row.last_at - 1000);
  const items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items.filter((it) => /alarmflut/.test(it.id));
  assert.equal(items.length, 1);
  assert.equal(items[0].id, `tickets:alarmflut:cent-flut:doku-rmm:${row.hour_key}`);
  db.prepare("DELETE FROM alert_floods WHERE hour_key = '2000-01-01T00'").run();
});

test("Alarmflut verschwindet aus der Attention, wenn das Sammelticket erledigt oder sie älter als 24 h ist", async () => {
  const row = db.prepare("SELECT * FROM alert_floods WHERE customer_id = ?").get(custA);
  db.prepare("UPDATE tickets SET status = 'geloest' WHERE id = ?").run(row.storm_ticket_id);
  let items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items.filter((it) => /alarmflut/.test(it.id));
  assert.equal(items.length, 0, "Sammelticket gelöst");
  db.prepare("UPDATE tickets SET status = 'neu' WHERE id = ?").run(row.storm_ticket_id);
  db.prepare("UPDATE alert_floods SET last_at = ? WHERE id = ?").run(Date.now() - 25 * 3600 * 1000, row.id);
  items = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items.filter((it) => /alarmflut/.test(it.id));
  assert.equal(items.length, 0, "älter als 24 h");
});

test("floodHourKey: Stundenanteil in UTC, stabil innerhalb der Stunde", () => {
  const t = Date.parse("2026-10-01T13:59:59Z");
  assert.equal(ALERTS.floodHourKey(t), "2026-10-01T13");
  assert.equal(ALERTS.floodHourKey(Date.parse("2026-10-01T13:00:00Z")), "2026-10-01T13");
  assert.equal(ALERTS.HOURLY_TICKET_CAP, 20);
});
