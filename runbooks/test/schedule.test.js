// Terminberechnung (lib/schedule.js) — Monatsende, Schaltjahr, Wochentag, Zeitzonen-Hinweis.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const schedule = require("../lib/schedule");

test("firstRunAt monatlich: heutiger Tag zählt, wenn er noch vor der Laufstunde liegt, sonst der nächste passende Monat", () => {
  const from = Date.UTC(2026, 2, 10, 0, 0, 0); // 10. März 2026, 00:00 UTC
  const next = schedule.firstRunAt({ interval: "monatlich", dayOfMonth: 15 }, from);
  assert.equal(new Date(next).toISOString().slice(0, 10), "2026-03-15");

  // Tag bereits vorbei (nach der Laufstunde) -> nächster Monat.
  const fromLate = Date.UTC(2026, 2, 20, 12, 0, 0);
  const next2 = schedule.firstRunAt({ interval: "monatlich", dayOfMonth: 15 }, fromLate);
  assert.equal(new Date(next2).toISOString().slice(0, 10), "2026-04-15");
});

test("firstRunAt/advance monatlich am 31.: klemmt auf die tatsächliche Monatslänge (Monatsende)", () => {
  const from = Date.UTC(2026, 0, 1); // 1. Januar 2026
  const jan = schedule.firstRunAt({ interval: "monatlich", dayOfMonth: 31 }, from);
  assert.equal(new Date(jan).toISOString().slice(0, 10), "2026-01-31");
  // Februar 2026 hat 28 Tage (kein Schaltjahr) -> auf den 28. geklemmt.
  const feb = schedule.advance(jan, { interval: "monatlich", dayOfMonth: 31 });
  assert.equal(new Date(feb).toISOString().slice(0, 10), "2026-02-28");
  // März hat wieder 31 Tage -> zurück auf den 31., NICHT auf den 28. "vererbt" (advance() nimmt
  // dayOfMonth aus dem Plan, nicht aus dem geklemmten Vormonat).
  const mar = schedule.advance(feb, { interval: "monatlich", dayOfMonth: 31 });
  assert.equal(new Date(mar).toISOString().slice(0, 10), "2026-03-31");
});

test("advance monatlich am 29.: Schaltjahr behält den 29., normales Jahr klemmt auf den 28.", () => {
  // 2028 ist ein Schaltjahr (29. Februar existiert).
  const jan2028 = schedule.firstRunAt({ interval: "monatlich", dayOfMonth: 29 }, Date.UTC(2028, 0, 1));
  assert.equal(new Date(jan2028).toISOString().slice(0, 10), "2028-01-29");
  const feb2028 = schedule.advance(jan2028, { interval: "monatlich", dayOfMonth: 29 });
  assert.equal(new Date(feb2028).toISOString().slice(0, 10), "2028-02-29", "Schaltjahr: 29. Februar existiert");

  // 2026 ist kein Schaltjahr.
  const jan2026 = schedule.firstRunAt({ interval: "monatlich", dayOfMonth: 29 }, Date.UTC(2026, 0, 1));
  const feb2026 = schedule.advance(jan2026, { interval: "monatlich", dayOfMonth: 29 });
  assert.equal(new Date(feb2026).toISOString().slice(0, 10), "2026-02-28", "kein Schaltjahr: auf den 28. geklemmt");
});

test("firstRunAt/advance jährlich: braucht Monat UND Tag ('Datum', anders als monatlich nur 'Tag'), respektiert Schaltjahr-Klemmung am 29. Februar", () => {
  // Ohne Monat kein Termin (jährlich ist die einzige Stufe mit vollem Datum, Auftrag Z1).
  assert.equal(schedule.firstRunAt({ interval: "jaehrlich", dayOfMonth: 29 }, Date.UTC(2028, 0, 1)), null);
  assert.equal(schedule.firstRunAt({ interval: "jaehrlich", dayOfMonth: 29, month: 13 }, Date.UTC(2028, 0, 1)), null);

  // 1. Januar 2028 (Schaltjahr): "jährlich am 29. Februar" trifft denselben Februar, nicht sofort
  // den nächstgelegenen 29. irgendeines Monats (das wäre wie "monatlich" — Auftrag Z1 will das Datum
  // festhalten, nicht nur den Tag).
  const start = schedule.firstRunAt({ interval: "jaehrlich", dayOfMonth: 29, month: 2 }, Date.UTC(2028, 0, 1));
  assert.equal(new Date(start).toISOString().slice(0, 10), "2028-02-29");

  const next = schedule.advance(start, { interval: "jaehrlich", dayOfMonth: 29 });
  // 2029 ist kein Schaltjahr -> 28. Februar, aber immer noch Februar (advance() leitet den Monat aus
  // dem bisherigen, bereits korrekt verankerten Termin ab, nicht neu aus `month`).
  assert.equal(new Date(next).toISOString().slice(0, 10), "2029-02-28");

  // Ist der Zieltag im laufenden Jahr schon vorbei, springt firstRunAt ins nächste Jahr — nicht in
  // einen anderen Monat desselben Jahres.
  const late = schedule.firstRunAt({ interval: "jaehrlich", dayOfMonth: 15, month: 3 }, Date.UTC(2026, 5, 1)); // 1. Juni 2026
  assert.equal(new Date(late).toISOString().slice(0, 10), "2027-03-15");
});

test("firstRunAt/advance quartalsweise: drei Monate weiter, Jahreswechsel korrekt", () => {
  const start = schedule.firstRunAt({ interval: "quartal", dayOfMonth: 1 }, Date.UTC(2026, 10, 1)); // 1. Nov 2026
  assert.equal(new Date(start).toISOString().slice(0, 10), "2026-11-01");
  const next = schedule.advance(start, { interval: "quartal", dayOfMonth: 1 });
  assert.equal(new Date(next).toISOString().slice(0, 10), "2027-02-01", "November + 3 Monate -> Februar des Folgejahrs");
});

test("firstRunAt wöchentlich: trifft den nächsten passenden Wochentag (ISO 1=Montag..7=Sonntag)", () => {
  // 9. März 2026 ist ein Montag (isoWeekday = 1).
  const monday = Date.UTC(2026, 2, 9, 0, 0, 0);
  assert.equal(schedule.isoWeekday(new Date(monday)), 1);
  // Zielwochentag Freitag (5): 4 Tage später.
  const next = schedule.firstRunAt({ interval: "woechentlich", weekday: 5 }, monday);
  assert.equal(new Date(next).toISOString().slice(0, 10), "2026-03-13");
  assert.equal(schedule.isoWeekday(new Date(next)), 5);
  // advance() springt exakt sieben Tage weiter, bleibt also am selben Wochentag.
  const weekLater = schedule.advance(next, { interval: "woechentlich" });
  assert.equal(schedule.isoWeekday(new Date(weekLater)), 5);
  assert.equal(weekLater - next, 7 * schedule.DAY_MS);
});

test("catchUp: ein Zeitplan, der lange nicht lief, landet mit EINEM Sprung in der Zukunft (kein Nachholen mehrerer Termine)", () => {
  const now = Date.UTC(2026, 5, 1);
  const veryOld = Date.UTC(2020, 0, 1);
  const next = schedule.catchUp(veryOld, { interval: "monatlich", dayOfMonth: 1 }, now);
  assert.ok(next > now, "liegt in der Zukunft");
  assert.ok(next < now + schedule.DAY_MS * 32, "aber nicht Monate voraus, sondern der nächste passende Monatstag");
});

test("due(): nur aktive Zeitpläne, deren Termin nicht in der Zukunft liegt", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  // lib/db.js liest RUNBOOKS_DATA_DIR beim ersten require — hier der erste Zugriff in dieser
  // Testdatei (die anderen Tests oben sind reine Funktionen ohne Datenbank), deshalb genügt das
  // Setzen direkt vor dem require, kein require-Cache aufzuräumen nötig.
  process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-schedule-due-"));
  const db = require("../lib/db").getDb();
  const now = Date.now();
  const tplId = db
    .prepare("INSERT INTO templates (name, description, category, steps_json, version, archived, created_by, created_at, updated_at) VALUES ('T','','','[]',1,0,'x',?,?)")
    .run(now, now).lastInsertRowid;
  const due1 = db
    .prepare("INSERT INTO schedules (template_id, interval, weekday, day_of_month, assignee, assignee_kind, active, next_run_at, created_by, created_at) VALUES (?, 'monatlich', NULL, 1, '', 'user', 1, ?, 'x', ?)")
    .run(tplId, now - 1000, now).lastInsertRowid;
  db.prepare("INSERT INTO schedules (template_id, interval, weekday, day_of_month, assignee, assignee_kind, active, next_run_at, created_by, created_at) VALUES (?, 'monatlich', NULL, 1, '', 'user', 1, ?, 'x', ?)")
    .run(tplId, now + 100000, now); // noch nicht fällig
  db.prepare("INSERT INTO schedules (template_id, interval, weekday, day_of_month, assignee, assignee_kind, active, next_run_at, created_by, created_at) VALUES (?, 'monatlich', NULL, 1, '', 'user', 0, ?, 'x', ?)")
    .run(tplId, now - 1000, now); // fällig, aber pausiert
  const rows = schedule.due(db, now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, due1);
});
