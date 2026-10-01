// Fristen-Route des Service Desks (Paket P17 fristen): GET /api/internal/deadlines liefert die
// Verträge mit Ablaufdatum in der Normalform {kind, title, due, daysLeft, url, severity}; dazu der
// Attention-Eintrag im Console-Fan-out, die Stufe in der Vertragsansicht.
// Alles ohne Netz, die zentrale Kennung steht direkt in der Tabelle. (Der Katalogeintrag in settings
// wird in settings/test geprüft — kein App-übergreifendes Lesen.)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-deadlines-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_INTERNAL_SECRET = "console-secret";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { berlinToday } = require("../lib/contract-reminders");
const { addDays } = require("../lib/contracts");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const CONSOLE_AUTH = { "X-Internal-Auth": "console-secret" };
const CENTRAL_A = "11111111-2222-3333-4444-555555555555";
const CENTRAL_B = "66666666-7777-8888-9999-000000000000";

let server;
let base;
let db;
let idA;
let idB;
const today = berlinToday();

async function call(url, headers = CONSOLE_AUTH) {
  const res = await fetch(base + url, { headers });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

function contract(customerId, name, renewsAt, active = 1) {
  return db
    .prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, renews_at, active, created_at) VALUES (?, ?, 'flatrate', 'jahr', '2026-01-01', ?, ?, 0)")
    .run(customerId, name, renewsAt, active).lastInsertRowid;
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("/api/me", AUTH);
  idA = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)").run("Musterbau GmbH", CENTRAL_A, Date.now()).lastInsertRowid;
  idB = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)").run("Kanzlei Muster", CENTRAL_B, Date.now()).lastInsertRowid;
  contract(idA, "Rundum-sorglos", addDays(today, 20));
  contract(idA, "Wartung Basis", addDays(today, 200));
  contract(idA, "Abgelaufen", addDays(today, -4));
  contract(idA, "Stillgelegt", addDays(today, 10), 0);
  contract(idA, "Ohne Ablauf", null);
  contract(idB, "Kanzlei-Vertrag", addDays(today, 45));
});
after(() => server.close());

test("Auth: ohne oder mit falschem Secret 404, nie 403", async () => {
  const url = `/api/internal/deadlines?customer=${CENTRAL_A}&days=90`;
  assert.equal((await call(url, {})).status, 404);
  assert.equal((await call(url, { "X-Internal-Auth": "falsch" })).status, 404);
  assert.equal((await call(url, { "X-Internal-Auth": "test" })).status, 404, "das App-eigene Secret öffnet die Console-Routen nicht");
});

test("Kundenfilter und Normalform: nur Verträge dieses Kunden, sortiert nach Fälligkeit", async () => {
  const r = await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=90`);
  assert.equal(r.status, 200);
  const items = r.data.items;
  assert.deepEqual(items.map((i) => i.title), ["Abgelaufen", "Rundum-sorglos"]);
  for (const it of items) {
    assert.deepEqual(Object.keys(it).sort(), ["customer", "daysLeft", "due", "kind", "severity", "title", "url"]);
    assert.equal(it.kind, "contract");
    assert.match(it.due, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isInteger(it.daysLeft));
    assert.match(it.url, /^https:\/\/tickets\.example\.test\/#\/contracts\?customer=/);
    assert.deepEqual(it.customer, { id: CENTRAL_A, name: "Musterbau GmbH" });
  }
  const rundum = items.find((i) => i.title === "Rundum-sorglos");
  assert.equal(rundum.daysLeft, 20);
  assert.equal(rundum.severity, "warning");
  assert.equal(items.find((i) => i.title === "Abgelaufen").severity, "critical");
  assert.equal(items.find((i) => i.title === "Abgelaufen").daysLeft, -4);
});

test("Zeitraum: days begrenzt, 365 holt auch den Vertrag in 200 Tagen", async () => {
  const short = await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=10`);
  assert.deepEqual(short.data.items.map((i) => i.title), ["Abgelaufen"]);
  const long = await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=365`);
  assert.deepEqual(long.data.items.map((i) => i.title), ["Abgelaufen", "Rundum-sorglos", "Wartung Basis"]);
  const def = await call(`/api/internal/deadlines?customer=${CENTRAL_A}`);
  assert.equal(def.data.days, 90, "ohne days gilt 90");
});

test("Ohne customer: alle Kunden (Dashboard-Kachel), jede Zeile mit ihrem Kunden", async () => {
  const r = await call("/api/internal/deadlines?days=90");
  assert.equal(r.status, 200);
  const names = r.data.items.map((i) => `${i.customer.name}:${i.title}`);
  assert.ok(names.includes("Kanzlei Muster:Kanzlei-Vertrag"));
  assert.ok(names.includes("Musterbau GmbH:Rundum-sorglos"));
});

test("Ungültige Parameter werden abgelehnt, ein unbekannter Kunde liefert eine leere Liste", async () => {
  assert.equal((await call("/api/internal/deadlines?customer=%3Cscript%3E&days=90")).status, 400);
  assert.equal((await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=abc`)).status, 400);
  assert.equal((await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=0`)).status, 400);
  assert.equal((await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=9999`)).status, 400);
  const unknown = await call("/api/internal/deadlines?customer=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&days=90");
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.data.items, []);
});

test("Keine Beträge, keine Konditionen in der Antwort", async () => {
  db.prepare("UPDATE contracts SET hourly_rate = 123.45, period_fee_cents = 987654 WHERE name = 'Rundum-sorglos'").run();
  const r = await call(`/api/internal/deadlines?customer=${CENTRAL_A}&days=90`);
  const raw = JSON.stringify(r.data);
  assert.ok(!/123|987654|rate|fee|cents/i.test(raw), raw);
});

test("Kunde im Papierkorb: seine Verträge tauchen nicht auf", async () => {
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(idB);
  const r = await call("/api/internal/deadlines?days=90");
  assert.ok(!r.data.items.some((i) => i.customer.name === "Kanzlei Muster"));
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(idB);
});

test("Attention-Fan-out enthält den Vertrag mit Wort, Stufe im Schlüssel und kind frist", async () => {
  const r = await call("/api/internal/attention");
  assert.equal(r.status, 200);
  const hit = r.data.items.find((i) => /^tickets:contract:\d+:30:/.test(i.id));
  assert.ok(hit, "Vertrag in 20 Tagen steht in der Queue");
  assert.equal(hit.problem, "Vertrag Rundum-sorglos läuft in 20 Tagen ab");
  assert.equal(hit.kind, "frist");
  assert.equal(hit.severity, "warning");
  assert.equal(hit.customer.id, CENTRAL_A);
  const overdue = r.data.items.find((i) => i.object && i.object.label === "Abgelaufen");
  assert.equal(overdue.severity, "critical");
  assert.ok(!r.data.items.some((i) => i.object && i.object.label === "Wartung Basis"), "200 Tage voraus: noch keine Stufe");
  assert.ok(!r.data.items.some((i) => i.object && i.object.label === "Stillgelegt"));
});

test("Vertragsansicht: renewalStage nennt Stufe und Wort, ohne Stufe null", async () => {
  const r = await call("/api/contracts", AUTH);
  assert.equal(r.status, 200);
  const byName = Object.fromEntries(r.data.contracts.map((c) => [c.name, c]));
  assert.equal(byName["Rundum-sorglos"].renewalStage.stage, 30);
  assert.equal(byName["Rundum-sorglos"].renewalStage.word, "läuft in 20 Tagen ab");
  assert.equal(byName["Rundum-sorglos"].renewalStage.stageWord, "Stufe 30 Tage");
  assert.equal(byName["Wartung Basis"].renewalStage, null);
  assert.equal(byName["Ohne Ablauf"].renewalStage, null);
  assert.equal(byName.Abgelaufen.renewalStage.severity, "critical");
});
