// Fristen-Route des Notfallhandbuchs (Paket P17 fristen): GET /api/internal/deadlines liefert die
// jährliche Prüfung der Notfallkarte, „Gültig bis“ des Handbuchs und die jährliche Übung in der
// Normalform {kind, title, due, daysLeft, url, severity}. Kundenfilter, Zeitraum, Papierkorb.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-deadlines-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

const stub = http.createServer((req, res) => {
  res.writeHead(require("@emha/stack-core/service-auth-testkit").accepts(req) ? 200 : 404, { "content-type": "application/json" });
  res.end(JSON.stringify({ version: 0, customers: [], contacts: [] }));
});

const D = require("../lib/deadlines");

const CENTRAL_A = "aaaaaaaa-1111-0000-0000-000000000001";
const CENTRAL_B = "bbbbbbbb-2222-0000-0000-000000000002";
const CONSOLE = require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency"); // Dienst-Token (vf-w3b-auth)
const DAY = 86400000;

let app;
let server;
let base;
let db;
let idA;
let idB;

// Datum genau ein Kalenderjahr vor `iso` (die Übung ist ein Jahr nach der letzten fällig — kalendarisch,
// nicht in 365 Tagen; sonst wäre der Test in der Nähe eines Schalttags um einen Tag daneben).
function oneYearBefore(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

// „Heute" wie in der Route: Berliner Kalendertag.
const dayIn = (n) => D.addDays(D.berlinToday(), n);

async function get(url, headers = CONSOLE) {
  const res = await fetch(base + url, { headers });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

function addCustomer(name, central, active = 1) {
  const id = Number(db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, ?, ?)").run(name, central, null, active, Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO handbook_meta (customer_id) VALUES (?)").run(id);
  return id;
}
function setMeta(id, { validUntil = null, reviewedAt = null }) {
  db.prepare("UPDATE handbook_meta SET valid_until = ?, last_reviewed_at = ? WHERE customer_id = ?").run(validUntil, reviewedAt, id);
}
function addScenario(customerId) {
  return Number(db.prepare("INSERT INTO scenarios (customer_id, kind, title) VALUES (?, 'ransomware', 'Ransomware')").run(customerId).lastInsertRowid);
}
function addExercise(customerId, { performedOn = null, plannedOn = null }) {
  db.prepare("INSERT INTO exercises (customer_id, kind, title, planned_on, performed_on, created_at) VALUES (?, 'tabletop', 'Planspiel', ?, ?, ?)").run(customerId, plannedOn, performedOn, Date.now());
}

before(async () => {
  stub.listen(0, "127.0.0.1");
  await new Promise((r) => stub.once("listening", r));
  const url = `http://127.0.0.1:${stub.address().port}`;
  process.env.CUSTOMERS_URL = url;
  process.env.PROFILE_URL = url;
  process.env.PUBLIC_BASE_URL = "https://emergency.example.test";
  const { createApp } = require("../server");
  db = require("../lib/db").getDb();
  app = createApp();
  await app.locals.customerSyncReady;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;

  idA = addCustomer("Musterbau GmbH", CENTRAL_A);
  // Prüfung vor 340 Tagen → in 25 Tagen fällig; Gültig bis in 60 Tagen; Übung ein Jahr vor dem Tag in 35 Tagen → in 35 Tagen fällig
  setMeta(idA, { validUntil: dayIn(60), reviewedAt: Date.now() - 340 * DAY });
  addScenario(idA);
  addExercise(idA, { performedOn: oneYearBefore(dayIn(35)) });
  idB = addCustomer("Kanzlei Muster", CENTRAL_B);
  setMeta(idB, { validUntil: dayIn(-5), reviewedAt: null }); // abgelaufen, nie geprüft
});
after(() => {
  app.locals.customerSync?.stop();
  server.close();
  stub.close();
});

test("Auth: ohne oder mit falschem Secret 404, das App-Secret öffnet die Route nicht", async () => {
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`, {})).status, 404);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`, { "X-Internal-Auth": "falsch" })).status, 404);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`, { "X-Internal-Auth": "test" })).status, 404);
});

test("Prüfung, Gültig bis und Übung in der Normalform, sortiert nach Fälligkeit", async () => {
  const r = await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=90`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.items.map((i) => i.kind), ["review", "exercise", "validity"]);
  for (const it of r.body.items) {
    assert.deepEqual(Object.keys(it).sort(), ["customer", "daysLeft", "due", "kind", "severity", "title", "url"]);
    assert.match(it.due, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isInteger(it.daysLeft));
    assert.equal(it.url, `https://emergency.example.test/#/kunden?customer=${CENTRAL_A}`);
    assert.deepEqual(it.customer, { id: CENTRAL_A, name: "Musterbau GmbH" });
  }
  const review = r.body.items.find((i) => i.kind === "review");
  assert.equal(review.title, "Notfallkarte: jährliche Prüfung");
  assert.ok(review.daysLeft >= 24 && review.daysLeft <= 26, `Prüfung in etwa 25 Tagen, ist ${review.daysLeft}`);
  assert.equal(review.severity, "warning");
  const validity = r.body.items.find((i) => i.kind === "validity");
  assert.equal(validity.due, dayIn(60));
  assert.equal(validity.daysLeft, 60);
  assert.equal(validity.severity, "info");
  const ex = r.body.items.find((i) => i.kind === "exercise");
  assert.equal(ex.daysLeft, 35);
});

test("Zeitraum begrenzt; überfälliges Gültig-bis bleibt, nie geprüft hat keine Frist", async () => {
  const short = await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=30`);
  assert.deepEqual(short.body.items.map((i) => i.kind), ["review"]);
  const b = await get(`/api/internal/deadlines?customer=${CENTRAL_B}&days=90`);
  assert.deepEqual(b.body.items.map((i) => i.kind), ["validity"]);
  assert.equal(b.body.items[0].daysLeft, -5);
  assert.equal(b.body.items[0].severity, "critical");
});

test("Übung: ohne Szenario (Handbuch nicht in Gebrauch) keine Übungsfrist; geplante erste Übung zählt mit Datum", async () => {
  const idC = addCustomer("Neu GmbH", "cccccccc-3333-0000-0000-000000000003");
  addExercise(idC, { plannedOn: dayIn(12) });
  const without = await get(`/api/internal/deadlines?customer=cccccccc-3333-0000-0000-000000000003&days=90`);
  assert.deepEqual(without.body.items, []);
  addScenario(idC);
  const withScenario = await get(`/api/internal/deadlines?customer=cccccccc-3333-0000-0000-000000000003&days=90`);
  assert.deepEqual(withScenario.body.items.map((i) => [i.kind, i.daysLeft]), [["exercise", 12]]);
});

test("Ohne customer alle Kunden; Papierkorb, unbekannter Kunde und ungültige Parameter", async () => {
  const all = await get("/api/internal/deadlines?days=90");
  assert.equal(all.status, 200);
  assert.ok(all.body.items.some((i) => i.customer.id === CENTRAL_A));
  assert.ok(all.body.items.some((i) => i.customer.id === CENTRAL_B));
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(idB);
  const trashed = await get("/api/internal/deadlines?days=90");
  assert.ok(!trashed.body.items.some((i) => i.customer.id === CENTRAL_B));
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(idB);
  assert.deepEqual((await get("/api/internal/deadlines?customer=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&days=90")).body.items, []);
  assert.equal((await get("/api/internal/deadlines?customer=%3Cx%3E&days=90")).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=x`)).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=0`)).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}&days=366`)).status, 400);
  assert.equal((await get(`/api/internal/deadlines?customer=${CENTRAL_A}`)).body.days, 90);
});

test("Reine Funktionen: Tagesrechnung, Schwere, ungültiges Gültig-bis ergibt keine Zeile", () => {
  assert.equal(D.addDays("2026-02-27", 2), "2026-03-01");
  assert.equal(D.addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(D.severityFor(-1), "critical");
  assert.equal(D.severityFor(7), "critical");
  assert.equal(D.severityFor(30), "warning");
  assert.equal(D.severityFor(31), "info");
  const items = D.deadlineItems({
    customer: { name: "K", central_id: "x-1" },
    data: { meta: { valid_until: "31.12.2026", last_reviewed_at: null }, scenarios: [], exercises: [] },
    now: Date.parse("2026-10-01T10:00:00Z"), baseUrl: "https://e.test", days: 365,
  });
  assert.deepEqual(items, []);
});
