// Schrank: Termin der nächsten Prüfung vor Ort (lib/rack-check-due.js), reine Rechnung ohne Datenbank: Monatsende, Berliner
// Kalendertag, Prüfung des Abstands, Zeilenform der Fristen. Dass SQL und Funktion dasselbe rechnen, steht in
// rack-check-due-db.test.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const due = require("./rack-check-due");
const C = require("../public/racks-check");

test("Monatsende bleibt Monatsende: 31.08. + 6 Monate = 28.02., nicht der 03.03.", () => {
  assert.equal(due.addMonths("2026-08-31", 6), "2027-02-28");
  assert.equal(due.addMonths("2027-08-31", 6), "2028-02-29", "Schaltjahr");
  assert.equal(due.addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(due.addMonths("2028-02-29", 12), "2029-02-28");
  assert.equal(due.addMonths("2028-02-29", 24), "2030-02-28");
  assert.equal(due.addMonths("2026-11-30", 3), "2027-02-28");
  assert.equal(due.addMonths("2026-05-31", 1), "2026-06-30");
  assert.equal(due.addMonths("2026-12-15", 12), "2027-12-15");
});

test("Jahreswechsel und die Grenzen des Abstands", () => {
  assert.equal(due.addMonths("2026-12-31", 2), "2027-02-28");
  assert.equal(due.addMonths("2026-11-15", 3), "2027-02-15");
  assert.equal(due.addMonths("2026-12-01", 1), "2027-01-01");
  assert.equal(due.addMonths("2026-12-25", 60), "2031-12-25");
  assert.equal(due.addMonths("kein Datum", 6), null);
  assert.equal(due.addMonths("2026-12-25", 1.5), null);
});

test("Fällig am: letzte abgeschlossene Prüfung zählt, ohne Prüfung der Tag des Anlegens", () => {
  const created = new Date("2026-03-10T09:00:00Z");
  assert.deepEqual(due.dueDay({ months: 12, lastFinishedAt: new Date("2026-12-15T10:00:00Z"), createdAt: created }), { months: 12, due: "2027-12-15", since: "2026-12-15", never: false });
  assert.deepEqual(due.dueDay({ months: 6, lastFinishedAt: null, createdAt: created }), { months: 6, due: "2026-09-10", since: "2026-03-10", never: true });
  assert.equal(due.dueDay({ months: null, lastFinishedAt: new Date(), createdAt: created }), null, "ohne Abstand keine Erinnerung");
  assert.equal(due.dueDay({ months: undefined, lastFinishedAt: null, createdAt: created }), null);
});

test("Der Tag ist der Berliner Kalendertag, nicht der UTC-Tag", () => {
  // 31.08. 22:30 UTC ist in Berlin (Sommerzeit) schon der 01.09.; im Winter ist 23:30 UTC am 30.11. schon der 01.12.
  assert.equal(due.berlinDay(new Date("2026-08-31T22:30:00Z")), "2026-09-01");
  assert.equal(due.dueDay({ months: 6, lastFinishedAt: new Date("2026-08-31T22:30:00Z"), createdAt: null }).due, "2027-03-01");
  assert.equal(due.berlinDay(new Date("2026-11-30T23:30:00Z")), "2026-12-01");
  assert.equal(due.berlinDay(new Date("2026-06-01T21:59:00Z")), "2026-06-01");
  assert.equal(due.berlinDay("kein Datum"), null);
});

test("Eine laufende Prüfung ändert den Termin nicht: nur der Abschluss zählt (dueDay kennt nur das Ende der letzten)", () => {
  const created = new Date("2025-12-25T09:00:00Z");
  const before = due.dueDay({ months: 12, lastFinishedAt: null, createdAt: created });
  assert.equal(before.due, "2026-12-25");
  assert.equal(due.dueDay({ months: 12, lastFinishedAt: null, createdAt: created }).due, before.due);
});

test("Abstand prüfen: leer = keine Erinnerung, sonst ganze Zahl 1 bis 60", () => {
  assert.deepEqual(due.parseMonths(null), { value: null });
  assert.deepEqual(due.parseMonths(""), { value: null });
  assert.deepEqual(due.parseMonths(12), { value: 12 });
  assert.deepEqual(due.parseMonths("6"), { value: 6 });
  assert.deepEqual(due.parseMonths(" 24 "), { value: 24 });
  assert.deepEqual(due.parseMonths(1), { value: 1 });
  assert.deepEqual(due.parseMonths(60), { value: 60 });
  for (const bad of [0, 61, -3, 1.5, "abc", "12 Monate", "1e1", "０５", [], {}, true, NaN, Infinity, "999999"]) {
    assert.match(due.parseMonths(bad).error || "", /ganze Zahl von 1 bis 60/, `abgelehnt: ${JSON.stringify(bad)}`);
  }
});

test("Zeile der Fristen: Titel = Schrankname, Feld „Prüfung vor Ort“, Ziel /schrank/<id>, überfällig mit Wort", () => {
  const today = new Date("2026-12-25T10:00:00Z");
  const item = due.toAblaufItem({ id: 7, name: "Verteiler EG", customer_id: 3, customer_name: "Musterbau GmbH", due: "2027-01-24" }, today);
  assert.deepEqual([item.kind, item.id, item.fieldKey, item.title, item.field, item.url, item.customerId, item.typeId], ["rackcheck", 7, "rack_check", "Verteiler EG", "Prüfung vor Ort", "/schrank/7", 3, null]);
  assert.deepEqual([item.daysLeft, item.word, item.typeName], [30, "fällig in 30 Tagen", "Schrankprüfung"]);
  const late = due.toAblaufItem({ id: 7, name: "", customer_id: 3, customer_name: "X", due: "2026-12-13" }, today);
  assert.deepEqual([late.daysLeft, late.word, late.level, late.title], [-12, "überfällig seit 12 Tagen", "abgelaufen", "(ohne Name)"], "keine Untergrenze: überfällig bleibt stehen");
  assert.equal(due.dueWord(0), "fällig heute");
  assert.equal(due.dueWord(1), "fällig morgen");
  assert.equal(due.dueWord(-1), "überfällig seit 1 Tag");
});

test("Satz am Schrank: nächste Prüfung, fällig seit n Tagen, heute fällig", () => {
  assert.deepEqual(C.dueStatus({ due: "2027-12-15", days_left: 355 }), { overdue: false, text: "nächste Prüfung 15.12.2027", day: "15.12.2027" });
  assert.deepEqual(C.dueStatus({ due: "2026-12-13", days_left: -12 }), { overdue: true, text: "Prüfung vor Ort fällig seit 12 Tagen", day: "13.12.2026" });
  assert.equal(C.dueStatus({ due: "2026-12-24", days_left: -1 }).text, "Prüfung vor Ort fällig seit 1 Tag");
  assert.equal(C.dueStatus({ due: "2026-12-25", days_left: 0 }).text, "Prüfung vor Ort heute fällig");
  assert.equal(C.dueStatus({ due: "2026-12-25", days_left: 0 }).overdue, true);
  assert.equal(C.dueStatus(null), null, "ohne Abstand nichts");
  assert.equal(C.dueStatus({}), null);
  assert.equal(C.intervalText(null), "ohne Erinnerung");
  assert.equal(C.intervalText(12), "alle 12 Monate");
  assert.equal(C.intervalText(1), "jeden Monat");
  assert.deepEqual(C.INTERVAL_CHOICES, [3, 6, 12, 24]);
});
