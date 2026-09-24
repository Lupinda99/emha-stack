// Wartungskalender (Paket Q, Ausbau-Runde 2026-09-24): reine Terminrechnung über Monatsgrenzen
// (lib/recurring.js occurrencesInRange), dann die HTTP-Route mit Filtern und Rechten. Muster wie
// test/recurring.test.js.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-calendar-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const recurring = require("../lib/recurring");
const { createApp } = require("../server");

const T = (iso) => Date.parse(iso);

// --- Reine Terminrechnung (kein DB, keine HTTP) ------------------------------------------------------

test("occurrencesInRange: monatlicher Plan über eine Monatsgrenze — Klemmung UND Rückkehr auf den 31.", () => {
  const from = T("2026-01-01T00:00:00Z");
  const to = T("2026-03-01T00:00:00Z");
  const occ = recurring.occurrencesInRange({ interval: "monatlich", dayOfMonth: 31 }, from, to);
  assert.deepEqual(occ.map((t) => new Date(t).toISOString()), ["2026-01-31T07:00:00.000Z", "2026-02-28T07:00:00.000Z"]);
});

test("occurrencesInRange: wöchentlicher Plan liefert einen Termin je Woche im Fenster", () => {
  const from = T("2026-01-01T00:00:00Z");
  const to = T("2026-02-01T00:00:00Z");
  const occ = recurring.occurrencesInRange({ interval: "woechentlich", weekday: 1 }, from, to); // Montag
  assert.equal(occ.length, 4); // 5., 12., 19., 26. Januar
  assert.equal(new Date(occ[0]).toISOString(), "2026-01-05T07:00:00.000Z");
  for (const ms of occ) assert.equal(recurring.isoWeekday(new Date(ms)), 1);
});

test("occurrencesInRange: leeres Fenster oder verkorkster Plan liefert eine leere Liste, keine Ausnahme", () => {
  assert.deepEqual(recurring.occurrencesInRange({ interval: "woechentlich", weekday: 1 }, T("2026-02-01T00:00:00Z"), T("2026-01-01T00:00:00Z")), []);
  assert.deepEqual(recurring.occurrencesInRange({ interval: "quatsch" }, T("2026-01-01T00:00:00Z"), T("2026-02-01T00:00:00Z")), []);
});

// --- HTTP: Kalenderroute ------------------------------------------------------------------------------
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
// Kalender ansehen ist keine Verwaltungsaufgabe — anders als Wartungspläne ANLEGEN (admin-only),
// muss das Ansehen jedem angemeldeten Nutzer offenstehen (Muster: Leistungsnachweis/Berichte).
const PLAIN = { ...ADMIN, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };

let server;
let base;
let customerId;
let otherCustomerId;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner" } })).data.id;
  await call("POST", "/api/recurring", { body: { customerId, title: "Monatliche Serverprüfung", interval: "monatlich", dayOfMonth: 31, assignee: "a.schmidt" } });
  await call("POST", "/api/recurring", { body: { customerId: otherCustomerId, title: "Wöchentlicher Blick", interval: "woechentlich", weekday: 1, assignee: "b.keller" } });
});
after(() => server.close());

test("HTTP: 403 ohne Internal-Auth, ein nicht-administrativer Nutzer darf den Kalender trotzdem sehen", async () => {
  assert.equal((await call("GET", "/api/recurring/calendar?from=2026-01-01&to=2026-02-28", { headers: {} })).status, 403);
  const r = await call("GET", "/api/recurring/calendar?from=2026-01-01&to=2026-02-28", { headers: PLAIN });
  assert.equal(r.status, 200);
});

test("HTTP: liefert Termine beider Pläne über die Monatsgrenze, mit Kundenname und Rhythmus", async () => {
  const r = await call("GET", "/api/recurring/calendar?from=2026-01-01&to=2026-02-28");
  assert.equal(r.status, 200);
  const server_ = r.data.events.filter((e) => e.title === "Monatliche Serverprüfung");
  assert.deepEqual(server_.map((e) => new Date(e.at).toISOString().slice(0, 10)), ["2026-01-31", "2026-02-28"]);
  assert.equal(server_[0].customerName, "Musterbau GmbH");
  assert.equal(server_[0].rhythm, "monatlich am 31.");
  assert.ok(r.data.events.some((e) => e.title === "Wöchentlicher Blick"));
  // Aufsteigend sortiert.
  const times = r.data.events.map((e) => e.at);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test("HTTP: Filter nach Kunde und Zuständigem", async () => {
  const byCustomer = await call("GET", `/api/recurring/calendar?from=2026-01-01&to=2026-02-28&customer=${customerId}`);
  assert.ok(byCustomer.data.events.every((e) => e.customerId === customerId));
  assert.ok(byCustomer.data.events.length > 0);
  const byAssignee = await call("GET", "/api/recurring/calendar?from=2026-01-01&to=2026-02-28&assignee=b.keller");
  assert.ok(byAssignee.data.events.every((e) => e.assignee === "b.keller"));
  assert.ok(byAssignee.data.events.length > 0);
});

test("HTTP: ungültiger Zeitraum ist 400", async () => {
  assert.equal((await call("GET", "/api/recurring/calendar?from=quatsch&to=2026-02-28")).status, 400);
  assert.equal((await call("GET", "/api/recurring/calendar?from=2026-03-01&to=2026-01-01")).status, 400);
});

test("HTTP: ein pausierter Plan bleibt im Kalender aus, ein Kunde im Papierkorb ebenfalls", async () => {
  const paused = (await call("POST", "/api/recurring", { body: { customerId, title: "Ruhender Plan", interval: "monatlich", dayOfMonth: 15, active: false } })).data.id;
  const r1 = await call("GET", "/api/recurring/calendar?from=2026-01-01&to=2026-02-28");
  assert.ok(!r1.data.events.some((e) => e.recurringId === paused));

  const db = require("../lib/db").getDb();
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(otherCustomerId);
  const r2 = await call("GET", "/api/recurring/calendar?from=2026-01-01&to=2026-02-28");
  assert.ok(!r2.data.events.some((e) => e.customerId === otherCustomerId));
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(otherCustomerId);
});
