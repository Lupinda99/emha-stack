// Vertragsmodell für Geld (Tiefe-Audit A3, Paket 3): Cent-Beträge, Pauschale, Mehrstunden,
// Kontingent-Übertrag, Migration 20.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-pricing-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { openDb, migrate, SCHEMA, MIGRATIONS } = require("../lib/db");
const V = require("../lib/validate");
const PRICING = require("../lib/pricing");
const P = require("../lib/permissions");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
});
after(() => server.close());

test("Migration 20 übernimmt den Euro-Stundensatz als Cent und ist additiv", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tickets-mig20-")), "t.sqlite");
  const db = openDb(file);
  db.exec(SCHEMA);
  const ins = db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, 0)");
  for (const m of MIGRATIONS.filter((x) => x.version <= 19)) { m.up(db); ins.run(m.version); }
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (100, 'Alt', 0)").run();
  db.prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, hourly_rate, created_at) VALUES (100, 'Alt', 'einzelabrechnung', 'monat', '2026-01-01', 95.5, 0)").run();
  db.prepare("INSERT INTO contracts (customer_id, name, kind, period, period_start, hourly_rate, created_at) VALUES (100, 'Ohne', 'flatrate', 'monat', '2026-01-01', NULL, 0)").run();
  migrate(db);
  const rows = db.prepare("SELECT hourly_rate, hourly_rate_cents, period_fee_cents, tax_rate_bp, quota_carryover FROM contracts ORDER BY id").all();
  assert.deepEqual(rows[0], { hourly_rate: 95.5, hourly_rate_cents: 9550, period_fee_cents: null, tax_rate_bp: 1900, quota_carryover: 0 });
  assert.equal(rows[1].hourly_rate_cents, null);
  db.close();
});

test("validateContract: Cent-Felder, Euro-Altfeld, Grenzen", () => {
  const baseBody = { customerId: 1, name: "V", kind: "stundenpaket", hoursIncluded: 10, period: "monat", periodStart: "2026-01-01" };
  let v = V.validateContract({ ...baseBody, hourlyRate: 95.5 });
  assert.equal(v.value.hourlyRateCents, 9550);
  assert.equal(v.value.hourlyRate, 95.5);
  v = V.validateContract({ ...baseBody, hourlyRateCents: 12000, periodFeeCents: 49000, overageRateCents: 11000, taxRateBp: 700, quotaCarryover: true, billingArticle: "WART" });
  assert.equal(v.value.periodFeeCents, 49000);
  assert.equal(v.value.overageRateCents, 11000);
  assert.equal(v.value.taxRateBp, 700);
  assert.equal(v.value.quotaCarryover, 1);
  assert.equal(v.value.billingArticle, "WART");
  assert.ok(V.validateContract({ ...baseBody, periodFeeCents: 1.5 }).error);
  assert.ok(V.validateContract({ ...baseBody, overageRateCents: -1 }).error);
  assert.ok(V.validateContract({ ...baseBody, taxRateBp: 20000 }).error);
});

test("timeAmount: ohne Berechnung, enthalten, Einzelabrechnung in Cent, offen", () => {
  assert.deepEqual(PRICING.timeAmount({ kind: "einzelabrechnung", hourly_rate_cents: 9550 }, 50, false), { mode: "ohne", amountCents: 0, rateCents: null });
  assert.equal(PRICING.timeAmount({ kind: "stundenpaket", hourly_rate_cents: 9550 }, 50, true).mode, "enthalten");
  // 50 Minuten × 95,50 €/h = 79,583… → 7958 Cent (gerundet je Position).
  assert.deepEqual(PRICING.timeAmount({ kind: "einzelabrechnung", hourly_rate_cents: 9550 }, 50, true), { mode: "einzel", amountCents: 7958, rateCents: 9550 });
  assert.equal(PRICING.timeAmount(null, 50, true).mode, "offen");
  assert.equal(PRICING.timeAmount({ kind: "einzelabrechnung" }, 50, true).amountCents, null);
});

test("stripPrices entfernt auch die neuen Cent-Felder", () => {
  assert.deepEqual(P.stripPrices({ a: 1, hourlyRateCents: 1, periodFeeCents: 2, overageRateCents: 3, amountCents: 4, fees: [1], overage: [2] }), { a: 1 });
});

test("Stundenpaket: Pauschale je Monat und Mehrstunden über dem Kontingent im Rechnungsexport", async () => {
  const customerId = (await call("POST", "/api/customers", { body: { name: "Paket GmbH" } })).data.id;
  const contractId = (await call("POST", "/api/contracts", { body: {
    customerId, name: "Wartung 2 h", kind: "stundenpaket", hoursIncluded: 2, period: "monat", periodStart: "2026-01-01",
    hourlyRateCents: 10000, periodFeeCents: 19000, overageRateCents: 12000,
  } })).data.id;
  const c = (await call("GET", `/api/contracts/${contractId}`)).data;
  assert.equal(c.periodFeeCents, 19000);
  assert.equal(c.hourlyRate, 100);
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Viel Arbeit" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 150, description: "Teil 1", workedOn: "2026-03-10" } });
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Teil 2", workedOn: "2026-03-20" } });
  const rep = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=2026-03-01&to=2026-03-31`)).data;
  assert.equal(rep.fees.length, 1);
  assert.equal(rep.fees[0].amountCents, 19000);
  // 210 Minuten verbraucht, 120 enthalten → 90 Mehrminuten × 120 €/h = 180 €.
  assert.equal(rep.overage.length, 1);
  assert.equal(rep.overage[0].overMinutes, 90);
  assert.equal(rep.overage[0].amountCents, 18000);
  const csv = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=2026-03-01&to=2026-03-31&format=invoice-csv`)).text;
  const lines = csv.replace(/^﻿/, "").split("\r\n");
  assert.ok(lines.some((l) => l.startsWith("PAUSCHALE;Wartung 2 h;;01.03.2026;Pauschale 01.03.2026–31.03.2026;") && l.endsWith(";190,00;190,00;;pauschale")), csv);
  assert.ok(lines.some((l) => l.startsWith("MEHRSTUNDEN;Wartung 2 h;") && l.endsWith(";90;90;1,50;120,00;180,00;;mehrstunden")), csv);
  assert.ok(lines.some((l) => l.includes("Teil 1 (im Vertrag enthalten)")));
  // Gesamt = 0 (Zeit enthalten) + 190 + 180 = 370 €.
  assert.ok(lines.some((l) => l.startsWith("Gesamt;") && l.includes(";370,00;")), csv);
  // Nachweis eines einzelnen Tickets: keine Vertragspositionen.
  const one = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=2026-03-01&to=2026-03-31&ticketId=${t}`)).data;
  assert.deepEqual(one.fees, []);
  assert.deepEqual(one.overage, []);
});

test("Kontingent-Übertrag: ungenutzte Stunden des Vormonats erhöhen das Kontingent (nur mit Schalter)", async () => {
  const customerId = (await call("POST", "/api/customers", { body: { name: "Übertrag KG" } })).data.id;
  const body = { customerId, name: "Paket 2 h", kind: "stundenpaket", hoursIncluded: 2, period: "monat", periodStart: "2026-01-01", overageRateCents: 6000 };
  const withCarry = (await call("POST", "/api/contracts", { body: { ...body, quotaCarryover: true } })).data.id;
  const without = (await call("POST", "/api/contracts", { body: { ...body, name: "Ohne Übertrag" } })).data.id;
  for (const contractId of [withCarry, without]) {
    const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: `T ${contractId}` } })).data.id;
    await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Februar", workedOn: "2026-02-10" } });
    await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 180, description: "März", workedOn: "2026-03-10" } });
  }
  const rep = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=2026-03-01&to=2026-03-31`)).data;
  // Mit Übertrag: 120 + 60 (Februar ungenutzt) = 180 verfügbar → keine Mehrstunden.
  assert.ok(!rep.overage.some((o) => o.contractId === withCarry));
  // Ohne Übertrag: 180 − 120 = 60 Mehrminuten × 60 €/h = 60 €.
  const o = rep.overage.find((x) => x.contractId === without);
  assert.equal(o.overMinutes, 60);
  assert.equal(o.amountCents, 6000);
});

test("Pauschale: Quartalsvertrag nur im ersten Monat, abgelaufen oder inaktiv gar nicht", () => {
  const q = { id: 1, kind: "flatrate", period: "quartal", period_start: "2026-01-01", period_fee_cents: 30000, active: 1, renews_at: null };
  assert.equal(PRICING.feeLines(q, "2026-01-01", "2026-01-31").length, 1);
  assert.equal(PRICING.feeLines(q, "2026-02-01", "2026-02-28").length, 0);
  assert.equal(PRICING.feeLines(q, "2026-04-01", "2026-04-30")[0].window.start, "2026-04-01");
  assert.equal(PRICING.feeLines({ ...q, renews_at: "2026-03-31" }, "2026-04-01", "2026-04-30").length, 0);
  assert.equal(PRICING.feeLines({ ...q, active: 0 }, "2026-01-01", "2026-01-31").length, 0);
  const once = { ...q, period: "einmalig", period_start: "2026-02-15" };
  assert.equal(PRICING.feeLines(once, "2026-02-01", "2026-02-28").length, 1);
  assert.equal(PRICING.feeLines(once, "2026-03-01", "2026-03-31").length, 0);
});
