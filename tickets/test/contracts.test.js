const { test } = require("node:test");
const assert = require("node:assert/strict");
const { periodWindow, addMonths, isIsoDay, usageFromMinutes, renewalState, minutesInWindow, addDays } = require("../lib/contracts");
const { openDb, migrate } = require("../lib/db");

test("isIsoDay erkennt echte Kalendertage", () => {
  assert.equal(isIsoDay("2026-02-28"), true);
  assert.equal(isIsoDay("2026-02-30"), false);
  assert.equal(isIsoDay("2026-13-01"), false);
  assert.equal(isIsoDay("26-1-1"), false);
  assert.equal(isIsoDay(null), false);
});

test("addMonths klemmt den Tag auf die Monatslänge", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2026-01-31", 3), "2026-04-30");
  assert.equal(addMonths("2026-11-15", 2), "2027-01-15");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
});

test("Periodenfenster Monat: enthält heute, Ende exklusiv", () => {
  const c = { period: "monat", period_start: "2026-01-15" };
  assert.deepEqual(periodWindow(c, "2026-09-21"), { start: "2026-09-15", end: "2026-10-15" });
  assert.deepEqual(periodWindow(c, "2026-09-14"), { start: "2026-08-15", end: "2026-09-15" });
  assert.deepEqual(periodWindow(c, "2026-09-15"), { start: "2026-09-15", end: "2026-10-15" });
});

test("Periodenfenster Quartal und Jahr", () => {
  assert.deepEqual(periodWindow({ period: "quartal", period_start: "2026-01-01" }, "2026-09-21"), { start: "2026-07-01", end: "2026-10-01" });
  assert.deepEqual(periodWindow({ period: "jahr", period_start: "2025-04-01" }, "2026-09-21"), { start: "2026-04-01", end: "2027-04-01" });
});

test("Periodenfenster: vor Beginn gilt die erste Periode, einmalig ist offen", () => {
  assert.deepEqual(periodWindow({ period: "monat", period_start: "2027-01-01" }, "2026-09-21"), { start: "2027-01-01", end: "2027-02-01" });
  assert.deepEqual(periodWindow({ period: "einmalig", period_start: "2026-01-01" }, "2026-09-21"), { start: "2026-01-01", end: null });
  assert.equal(periodWindow({ period: "monat", period_start: "kaputt" }, "2026-09-21"), null);
});

test("usageFromMinutes: Prozent, Rest, Überschreitung, ohne Kontingent null", () => {
  const u = usageFromMinutes({ hours_included: 10 }, 450);
  assert.equal(u.includedMinutes, 600);
  assert.equal(u.percent, 75);
  assert.equal(u.remainingMinutes, 150);
  assert.equal(u.exceeded, false);
  assert.equal(usageFromMinutes({ hours_included: 1 }, 61).exceeded, true);
  const flat = usageFromMinutes({ hours_included: null }, 200);
  assert.equal(flat.percent, null);
  assert.equal(flat.minutesUsed, 200);
});

test("minutesInWindow zählt nur abrechenbare Einträge im Fenster", () => {
  const db = openDb(":memory:");
  migrate(db);
  // Feste Kunden-ID 90: id 1 gehört seit Migration 2 dem Sammelkunden „Unzugeordnet".
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (90, 'K', 0)").run();
  db.prepare("INSERT INTO contracts (id, customer_id, name, kind, period, period_start, created_at) VALUES (7, 90, 'V', 'stundenpaket', 'monat', '2026-09-01', 0)").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, created_at, updated_at) VALUES (1, 1001, 90, 'T', 0, 0)").run();
  const ins = db.prepare("INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, worked_on, created_at) VALUES (1, 90, 7, 'a', ?, ?, ?, 0)");
  ins.run(30, 1, "2026-09-05");
  ins.run(45, 1, "2026-09-30");
  ins.run(60, 0, "2026-09-10"); // nicht abrechenbar
  ins.run(90, 1, "2026-10-01"); // nächste Periode
  ins.run(20, 1, "2026-08-31"); // vorige Periode
  assert.equal(minutesInWindow(db, 7, { start: "2026-09-01", end: "2026-10-01" }), 75);
  assert.equal(minutesInWindow(db, 7, { start: "2026-09-01", end: null }), 165);
  assert.equal(minutesInWindow(db, 7, null), 0);
});

test("renewalState: abgelaufen, läuft ab (30 Tage), ok, ohne Datum null", () => {
  assert.equal(renewalState({ renews_at: "2026-09-20" }, "2026-09-21"), "abgelaufen");
  assert.equal(renewalState({ renews_at: "2026-10-10" }, "2026-09-21"), "laeuft_ab");
  assert.equal(renewalState({ renews_at: "2027-01-01" }, "2026-09-21"), "ok");
  assert.equal(renewalState({ renews_at: null }, "2026-09-21"), null);
});
