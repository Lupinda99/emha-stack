// Kundenakte (Kundenstamm-Cockpit, GET /api/internal/customers/:centralId/summary): Verträge mit
// Pauschalen je Gerät/Benutzer zeigen die aktuelle Zählung und — nur mit „Preise sehen" des
// Aufrufers — den voraussichtlichen Monatsbetrag (Welle 3).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-unit-summary-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const UP = require("../lib/unit-pricing");
const { todayIso } = require("../lib/contracts");

const CENTRAL = "22222222-3333-4444-5555-666666666666";
let server;
let base;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const customerId = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)").run("Akte GmbH", CENTRAL, Date.now()).lastInsertRowid;
  const cfg = { countDay: "monatsletzter", basis: "agenten_doku", userSource: "doku", lines: { server: { priceCents: 4900 }, arbeitsplatz: { priceCents: 1900 } } };
  const contractId = db.prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, active, created_at, unit_pricing) VALUES (?, 'MSP', 'flatrate', 'monat', '2026-01-01', 1, ?, ?)")
    .run(customerId, Date.now(), JSON.stringify(cfg)).lastInsertRowid;
  const contract = db.prepare("SELECT * FROM contracts WHERE id = ?").get(contractId);
  const today = todayIso();
  const w = UP.unitWindows(contract, UP.configOf(contract), UP.monthStartOf(today), today)[0];
  UP.storeCount(db, { contract, window: w, count: { classes: { server: 2, arbeitsplatz: 5, netzwerk: 0, sonstige: 0 }, users: {}, list: [] }, provisional: true, demo: false, source: "doku", now: Date.now() });
});
after(() => server.close());

async function summary(headers) {
  const res = await fetch(`${base}/api/internal/customers/${CENTRAL}/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets"), ...headers } });
  assert.equal(res.status, 200);
  return (await res.json()).items;
}

test("Kundenakte: Zählung direkt hinter den Verträgen, Betrag mit Preisrecht", async () => {
  const items = await summary({ "X-Console-Actor": "a.schmidt", "X-Console-Groups": "admins" });
  const at = items.findIndex((i) => /Pauschalen je Gerät/.test(i.label));
  assert.ok(at > 0, JSON.stringify(items.map((i) => i.label)));
  assert.equal(items[at - 1].kind, "contract");
  assert.match(items[at].value, /^2 Server · 5 Arbeitsplatz · ≈ 193,00\s€\/Monat$/);
  assert.equal(items[at].meta.provisional, true);
});

test("Kundenakte: ohne Aufrufer kein Betrag", async () => {
  const items = await summary({});
  const item = items.find((i) => /Pauschalen je Gerät/.test(i.label));
  assert.equal(item.value, "2 Server · 5 Arbeitsplatz");
});
