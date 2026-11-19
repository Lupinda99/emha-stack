// Fristen-Route des Monitorings (Paket P17 fristen): GET /api/internal/deadlines liefert Domain-Ablauf
// und Zertifikat-Resttage je Monitor mit Kunde in der Normalform {kind, title, due, daysLeft, url,
// severity}. Kundenfilter, Zeitraum, Papierkorb, nur aktive Monitore, kein Konfigurationsinhalt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-deadlines-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const D = require("../lib/deadlines");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

const CENTRAL_A = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
const CENTRAL_B = "11111111-2222-4333-8444-555555555555";
const AUTH = require("@emha/stack-core/service-auth-testkit").headers("customers", "status"); // Dienst-Token (vf-w3b-auth)
const DAY = 86400000;

let server;
let base;
let idA;
let idB;

function insertCustomer(name, centralId, active = 1) {
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, ?, ?)").run(name, centralId, null, active, Date.now()).lastInsertRowid;
}
function insertMonitor({ kind, name, target = "x.example", customerId = null, active = 1, config = "{}" }) {
  const now = Date.now();
  return db
    .prepare(`INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, 300, 1, ?, 0, 0, ?, ?)`)
    .run(kind, name, customerId, target, config, active, now, now).lastInsertRowid;
}
function setMeta(monitorId, meta, state = "up") {
  db.prepare(
    `INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at, last_detail, last_meta, last_ok_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET state = excluded.state, last_check_at = excluded.last_check_at, last_meta = excluded.last_meta`
  ).run(monitorId, state, Date.now(), Date.now(), "Detail", meta === null ? null : JSON.stringify(meta), Date.now());
}
// „Heute" ist der Berliner Kalendertag (wie in der Route) — sonst wäre der Test zwischen 22 und 24 Uhr UTC
// um einen Tag daneben.
const dayIn = (days) => {
  const [y, m, d] = D.berlinToday().split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const isoIn = (days, hour = 0) => `${dayIn(days)}T${String(hour).padStart(2, "0")}:00:00.000Z`;

async function get(url, headers = AUTH) {
  const res = await fetch(base + url, { headers });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

before(async () => {
  const app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  idA = insertCustomer("Musterbau GmbH", CENTRAL_A);
  idB = insertCustomer("Kanzlei Muster", CENTRAL_B);

  setMeta(insertMonitor({ kind: "domain", name: "musterbau.example", customerId: idA }), { expiresAt: isoIn(40), daysRemaining: 40, registrar: "Beispiel-Registrar", warn: false });
  setMeta(insertMonitor({ kind: "tls", name: "Shop-Zertifikat", target: "shop.musterbau.example:443", customerId: idA }), { daysRemaining: 20, warn: true, validTo: new Date(`${dayIn(20)}T23:59:59.000Z`).toUTCString() });
  setMeta(insertMonitor({ kind: "smtp", name: "Mailserver", target: "mail.musterbau.example", customerId: idA }), { tlsValidTo: new Date(isoIn(100, 12)).toUTCString(), tlsDaysRemaining: 100 });
  setMeta(insertMonitor({ kind: "domain", name: "abgelaufen.example", customerId: idA }), { expiresAt: isoIn(-3), daysRemaining: -3, warn: false }, "down");
  // nicht gemeldet:
  setMeta(insertMonitor({ kind: "domain", name: "ohne-datum.example", customerId: idA }), { expiresAt: null, unknownExpiry: true, warn: false });
  setMeta(insertMonitor({ kind: "tls", name: "ohne-meta", customerId: idA }), null, "down");
  setMeta(insertMonitor({ kind: "http", name: "Webseite", customerId: idA }), { daysRemaining: 5, validTo: isoIn(5) });
  setMeta(insertMonitor({ kind: "domain", name: "pausiert.example", customerId: idA, active: 0 }), { expiresAt: isoIn(10), daysRemaining: 10 });
  setMeta(insertMonitor({ kind: "domain", name: "stack-intern.example", customerId: null }), { expiresAt: isoIn(10), daysRemaining: 10 });
  setMeta(insertMonitor({ kind: "domain", name: "kanzlei.example", customerId: idB }), { expiresAt: isoIn(12), daysRemaining: 12 });
});
after(() => server.close());

test("Auth: ohne oder mit falschem Secret 404, das App-Secret öffnet die Route nicht", async () => {
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`, {})).status, 404);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`, { "X-Internal-Auth": "falsch" })).status, 404);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`, { "X-Internal-Auth": "app-secret" })).status, 404);
});

test("Domain und Zertifikat eines Kunden in der Normalform, sortiert nach Fälligkeit", async () => {
  const r = await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=90`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.items.map((i) => i.title), ["abgelaufen.example", "Shop-Zertifikat", "musterbau.example"]);
  assert.deepEqual(r.body.items.map((i) => i.kind), ["domain", "certificate", "domain"]);
  for (const it of r.body.items) {
    assert.deepEqual(Object.keys(it).sort(), ["customer", "daysLeft", "due", "kind", "severity", "title", "url"]);
    assert.match(it.due, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isInteger(it.daysLeft));
    assert.match(it.url, /^https:\/\/status\.example\.test\/#\/monitors\?monitor=\d+&customer=0f9a1c2d-/);
    assert.deepEqual(it.customer, { id: CENTRAL_A, name: "Musterbau GmbH" });
  }
  const domain = r.body.items.find((i) => i.title === "musterbau.example");
  assert.equal(domain.daysLeft, 40);
  assert.equal(domain.due, dayIn(40));
  assert.equal(domain.severity, "info");
  const cert = r.body.items.find((i) => i.title === "Shop-Zertifikat");
  assert.equal(cert.daysLeft, 20);
  assert.equal(cert.severity, "warning");
  const expired = r.body.items.find((i) => i.title === "abgelaufen.example");
  assert.equal(expired.daysLeft, -3);
  assert.equal(expired.severity, "critical");
});

test("Zeitraum: 365 holt das SMTP-Zertifikat in 100 Tagen, 30 nur das Nahe; Tage werden täglich neu gerechnet", async () => {
  const long = await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=365`);
  assert.ok(long.body.items.some((i) => i.title === "Mailserver" && i.kind === "certificate" && i.daysLeft === 100));
  const short = await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=30`);
  assert.deepEqual(short.body.items.map((i) => i.title), ["abgelaufen.example", "Shop-Zertifikat"]);
});

test("Nicht gemeldet: unbekanntes Ablaufdatum, fehlende Messung, Monitorart ohne Frist, pausiert, ohne Kunde, anderer Kunde, Papierkorb", async () => {
  const titles = (await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=365`)).body.items.map((i) => i.title);
  for (const weg of ["ohne-datum.example", "ohne-meta", "Webseite", "pausiert.example", "stack-intern.example", "kanzlei.example"]) {
    assert.ok(!titles.includes(weg), `${weg} darf nicht erscheinen`);
  }
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(idB);
  const all = await get("/api/internal/deadlines?days=365");
  assert.ok(!all.body.items.some((i) => i.title === "kanzlei.example"), "Kunde im Papierkorb fehlt");
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(idB);
});

test("Ohne customer: alle Kunden, jede Zeile mit ihrem Kunden; unbekannter Kunde leer; ungültige Parameter 400", async () => {
  const all = await get("/api/internal/deadlines?days=90");
  assert.equal(all.status, 200);
  assert.ok(all.body.items.some((i) => i.customer.id === CENTRAL_B && i.title === "kanzlei.example"));
  assert.ok(all.body.items.some((i) => i.customer.id === CENTRAL_A));
  const unknown = await get("/api/internal/deadlines?customer=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&days=90");
  assert.deepEqual(unknown.body.items, []);
  assert.equal((await get("/api/internal/deadlines?customer=%3Cx%3E&days=90")).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=abc`)).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=0`)).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=400`)).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`)).body.days, 90);
});

test("Keine Konfiguration, kein Ziel und keine Registrar-Angabe in der Antwort", async () => {
  db.prepare("UPDATE monitors SET config = ? WHERE name = 'musterbau.example'").run(JSON.stringify({ secret: "GEHEIM-TOKEN" }));
  const raw = JSON.stringify((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=365`)).body);
  for (const x of ["GEHEIM-TOKEN", "Beispiel-Registrar", "shop.musterbau.example:443", "mail.musterbau.example"]) assert.ok(!raw.includes(x), x);
});

// --- reine Funktionen ---------------------------------------------------------------------------

test("severityFor und dueOf: Schwere nach Resttagen, Datum aus ISO und Zertifikatsformat, Unsinn ergibt null", () => {
  assert.equal(D.severityFor(-1), "critical");
  assert.equal(D.severityFor(7), "critical");
  assert.equal(D.severityFor(8), "warning");
  assert.equal(D.severityFor(31), "info");
  assert.equal(D.dueOf("2026-11-10T00:00:00.000Z"), "2026-11-10");
  assert.equal(D.dueOf("Dec 31 23:59:59 2026 GMT"), "2026-12-31");
  assert.equal(D.dueOf("Thu, 01 Oct 2026 12:00:00 GMT"), "2026-10-01");
  assert.equal(D.dueOf(null), null);
  assert.equal(D.dueOf("kein datum"), null);
});
