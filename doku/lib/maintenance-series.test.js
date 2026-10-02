// Wartungsserien (Paket G1, Migration 066) — der reine Teil von lib/maintenance-series.js: Eingabe prüfen,
// konkrete Termine ausrechnen (Wochentage in Berliner Ortszeit, Sommer-/Winterzeit, Enddatum), Klartext.
// Die Datenbankseite (Materialisieren, Beenden, Löschen) prüft maintenance-series-db.test.js.
// Läuft ohne node_modules und ohne Datenbank.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const series = require("./maintenance-series");

const NOW = new Date("2026-10-02T08:00:00Z"); // Freitag 10:00 Uhr Berliner Zeit
const rec = (over = {}) => ({ weekdays: [7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null, ...over });
const starts = (list) => list.map((o) => o.startsAt.toISOString());
const ends = (list) => list.map((o) => o.endsAt.toISOString());

// --- Eingabe prüfen -------------------------------------------------------------------------------

test("Serie prüfen: gültige Eingabe wird in die gespeicherte Form gebracht (sortiert, ohne Doppelte, Zeitzone Berlin)", () => {
  const v = series.validateRecurrence({ weekdays: [7, 1, 7, "3"], startTime: "02:00", durationMin: 180 }, { now: NOW });
  assert.equal(v.error, undefined);
  assert.deepEqual(v.value, { weekdays: [1, 3, 7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null });
  // Die gespeicherte Form (snake_case) besteht die Prüfung ebenfalls — der Minutenjob prüft sie vor dem Rechnen noch einmal.
  assert.deepEqual(series.validateRecurrence(v.value, { now: NOW }).value, v.value);
});

test("Serie prüfen: Wochentage 1–7, mindestens einer", () => {
  for (const bad of [undefined, null, [], "7", [0], [8], ["x"], [1.5], [null], [7, 9]]) {
    const v = series.validateRecurrence({ weekdays: bad, startTime: "02:00", durationMin: 60 }, { now: NOW });
    assert.ok(v.error, `weekdays ${JSON.stringify(bad)} müsste abgelehnt werden`);
    assert.match(v.error, /Wochentag/);
  }
  for (const d of [1, 2, 3, 4, 5, 6, 7]) assert.equal(series.validateRecurrence({ weekdays: [d], startTime: "02:00", durationMin: 60 }, { now: NOW }).error, undefined);
});

test("Serie prüfen: Startzeit HH:MM", () => {
  for (const bad of [undefined, "", "2:00", "24:00", "02:60", "02:00:00", "0200", 200, "ab:cd"]) {
    const v = series.validateRecurrence({ weekdays: [7], startTime: bad, durationMin: 60 }, { now: NOW });
    assert.match(v.error || "", /Startzeit/, `startTime ${JSON.stringify(bad)}`);
  }
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "00:00", durationMin: 60 }, { now: NOW }).value.start_time, "00:00");
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "23:59", durationMin: 60 }, { now: NOW }).value.start_time, "23:59");
});

test("Serie prüfen: Dauer je Fenster höchstens 24 Stunden, mindestens 5 Minuten, ganze Minuten", () => {
  for (const bad of [undefined, null, "", 0, 4, 1441, 90.5, "x", -60]) {
    assert.match(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: bad }, { now: NOW }).error || "", /Dauer/, `durationMin ${JSON.stringify(bad)}`);
  }
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 1440 }, { now: NOW }).value.duration_min, 1440);
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 5 }, { now: NOW }).value.duration_min, 5);
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: "180" }, { now: NOW }).value.duration_min, 180);
});

test("Serie prüfen: eine Serie, die die ganze Woche abdeckt, ist Dauerwartung und wird abgelehnt", () => {
  const all = [1, 2, 3, 4, 5, 6, 7];
  assert.match(series.validateRecurrence({ weekdays: all, startTime: "00:00", durationMin: 1440 }, { now: NOW }).error || "", /ganze Woche|Dauerwartung/);
  assert.equal(series.validateRecurrence({ weekdays: all.slice(0, 6), startTime: "00:00", durationMin: 1440 }, { now: NOW }).error, undefined);
  assert.equal(series.validateRecurrence({ weekdays: all, startTime: "00:00", durationMin: 1439 }, { now: NOW }).error, undefined);
});

test("Serie prüfen: Zeitzone nur Europe/Berlin (fehlend = Berlin)", () => {
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 60, tz: "Europe/Berlin" }, { now: NOW }).value.tz, "Europe/Berlin");
  assert.equal(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 60, tz: "" }, { now: NOW }).value.tz, "Europe/Berlin");
  assert.match(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 60, tz: "America/New_York" }, { now: NOW }).error || "", /Zeitzone/);
  assert.match(series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 60, tz: "Nirgendwo/Fantasie" }, { now: NOW }).error || "", /Zeitzone/);
});

test("Serie prüfen: Enddatum JJJJ-MM-TT, echtes Datum, nicht vor heute (Berliner Kalendertag, nicht UTC)", () => {
  const ok = (until, now = NOW) => series.validateRecurrence({ weekdays: [7], startTime: "02:00", durationMin: 60, until }, { now });
  assert.equal(ok("2026-12-31").value.until, "2026-12-31");
  assert.equal(ok("2026-10-02").value.until, "2026-10-02", "heute ist erlaubt");
  assert.equal(ok(null).value.until, null);
  assert.equal(ok("").value.until, null);
  assert.match(ok("2026-10-01").error || "", /Vergangenheit/);
  for (const bad of ["31.12.2026", "2026-13-01", "2026-02-30", "2026-1-5", "morgen", 20261231]) {
    assert.match(ok(bad).error || "", /Enddatum|Bis/, `until ${JSON.stringify(bad)}`);
  }
  // 00:30 Uhr in Berlin ist noch der Vortag in UTC: der 1. Oktober ist dann schon gestern.
  const midnight = new Date("2026-10-01T22:30:00Z");
  assert.match(ok("2026-10-01", midnight).error || "", /Vergangenheit/);
  assert.equal(ok("2026-10-02", midnight).error, undefined);
});

test("Serie prüfen: Heute in Berlin über Sommer- und Winterzeit", () => {
  assert.equal(series.berlinToday(new Date("2026-10-01T22:30:00Z")), "2026-10-02");
  assert.equal(series.berlinToday(new Date("2026-10-01T21:59:00Z")), "2026-10-01");
  assert.equal(series.berlinToday(new Date("2026-12-31T23:30:00Z")), "2027-01-01");
});

// --- Termine ausrechnen ---------------------------------------------------------------------------

test("Termine: sonntags 02:00 für drei Stunden, die nächsten sieben Tage ab Freitag", () => {
  const list = series.nextOccurrences(rec(), NOW, new Date(NOW.getTime() + 7 * 86400000));
  // Sonntag 4. Oktober 2026, 02:00 MESZ = 00:00 UTC.
  assert.deepEqual(starts(list), ["2026-10-04T00:00:00.000Z"]);
  assert.deepEqual(ends(list), ["2026-10-04T03:00:00.000Z"]);
  assert.equal(list[0].day, "2026-10-04");
});

test("Termine: mehrere Wochentage, aufsteigend, jeder Tag höchstens einmal", () => {
  const list = series.nextOccurrences(rec({ weekdays: [1, 3, 5], start_time: "22:00", duration_min: 60 }), new Date("2026-10-05T00:00:00Z"), new Date("2026-10-12T00:00:00Z"));
  // Mo 5. (20:00Z), Mi 7., Fr 9. — Montag, 12. Oktober, 22:00 MESZ liegt nach `to`.
  assert.deepEqual(starts(list), ["2026-10-05T20:00:00.000Z", "2026-10-07T20:00:00.000Z", "2026-10-09T20:00:00.000Z"]);
  assert.deepEqual(list.map((o) => o.day), ["2026-10-05", "2026-10-07", "2026-10-09"]);
});

test("Termine: der Wochentag zählt in Berliner Ortszeit, nicht in UTC", () => {
  // Montag 00:30 Uhr MESZ ist Sonntag 22:30 UTC.
  const list = series.nextOccurrences(rec({ weekdays: [1], start_time: "00:30", duration_min: 60 }), new Date("2026-10-03T00:00:00Z"), new Date("2026-10-10T00:00:00Z"));
  assert.deepEqual(starts(list), ["2026-10-04T22:30:00.000Z"]);
  assert.equal(list[0].day, "2026-10-05");
  // Im Winter (MEZ, UTC+1): Sonntag 23:30 Uhr ist 22:30 UTC, der Tag bleibt der Sonntag.
  const sun = series.nextOccurrences(rec({ weekdays: [7], start_time: "23:30", duration_min: 30 }), new Date("2026-12-01T00:00:00Z"), new Date("2026-12-08T00:00:00Z"));
  assert.deepEqual(starts(sun), ["2026-12-06T22:30:00.000Z"]);
});

test("Termine: Sommerzeit-Beginn (29. März 2026) — die nicht vorhandene Stunde 02:xx rückt hinter die Umstellung, die Dauer bleibt", () => {
  const list = series.nextOccurrences(rec(), new Date("2026-03-20T00:00:00Z"), new Date("2026-04-06T00:00:00Z"));
  assert.deepEqual(starts(list), [
    "2026-03-22T01:00:00.000Z", // 02:00 MEZ
    "2026-03-29T01:00:00.000Z", // 02:00 gibt es nicht: 03:00 MESZ (derselbe Zeitpunkt wie 02:00 MEZ)
    "2026-04-05T00:00:00.000Z", // 02:00 MESZ
  ]);
  // Drei Stunden bleiben drei Stunden: am Umstellungstag zeigt die Uhr 03:00–06:00 Uhr.
  assert.deepEqual(ends(list), ["2026-03-22T04:00:00.000Z", "2026-03-29T04:00:00.000Z", "2026-04-05T03:00:00.000Z"]);
  // Eine Serie um 03:30 am Umstellungstag existiert dagegen ganz normal (03:30 MESZ).
  const half = series.nextOccurrences(rec({ start_time: "03:30" }), new Date("2026-03-28T12:00:00Z"), new Date("2026-03-30T12:00:00Z"));
  assert.deepEqual(starts(half), ["2026-03-29T01:30:00.000Z"]);
});

test("Termine: Sommerzeit-Ende (25. Oktober 2026) — die doppelte Stunde gilt beim zweiten Durchgang (MEZ), je Tag ein Termin", () => {
  const list = series.nextOccurrences(rec(), new Date("2026-10-10T00:00:00Z"), new Date("2026-11-02T00:00:00Z"));
  assert.deepEqual(starts(list), [
    "2026-10-11T00:00:00.000Z", // 02:00 MESZ
    "2026-10-18T00:00:00.000Z", // 02:00 MESZ
    "2026-10-25T01:00:00.000Z", // 02:00 kommt zweimal; die Uhr zeigt beim zweiten Mal (MEZ) 02:00
    "2026-11-01T01:00:00.000Z", // 02:00 MEZ
  ]);
  assert.deepEqual(ends(list), ["2026-10-11T03:00:00.000Z", "2026-10-18T03:00:00.000Z", "2026-10-25T04:00:00.000Z", "2026-11-01T04:00:00.000Z"]);
  assert.deepEqual(list.map((o) => o.day), ["2026-10-11", "2026-10-18", "2026-10-25", "2026-11-01"]);
});

test("Termine: auch 2027 stimmt die Umstellung (28. März, 31. Oktober)", () => {
  const spring = series.nextOccurrences(rec(), new Date("2027-03-27T00:00:00Z"), new Date("2027-03-30T00:00:00Z"));
  assert.deepEqual(starts(spring), ["2027-03-28T01:00:00.000Z"]);
  const autumn = series.nextOccurrences(rec(), new Date("2027-10-30T00:00:00Z"), new Date("2027-11-01T00:00:00Z"));
  assert.deepEqual(starts(autumn), ["2027-10-31T01:00:00.000Z"]);
});

test("Termine: ein Fenster über Mitternacht gilt noch am nächsten Morgen (läuft, wenn from mittendrin liegt)", () => {
  // Samstag 22:00 für sechs Stunden → Sonntag 04:00. Es ist Sonntag 01:00 Uhr (MESZ = 23:00 UTC Samstag).
  const r = rec({ weekdays: [6], start_time: "22:00", duration_min: 360 });
  const list = series.nextOccurrences(r, new Date("2026-10-03T23:00:00Z"), new Date("2026-10-04T23:00:00Z"));
  assert.deepEqual(starts(list), ["2026-10-03T20:00:00.000Z"]);
  assert.deepEqual(ends(list), ["2026-10-04T02:00:00.000Z"]);
  // Nach dem Ende ist es kein Termin mehr, vor dem Beginn aber schon.
  assert.deepEqual(series.nextOccurrences(r, new Date("2026-10-04T02:00:00Z"), new Date("2026-10-04T12:00:00Z")), []);
  assert.deepEqual(starts(series.nextOccurrences(r, new Date("2026-10-03T12:00:00Z"), new Date("2026-10-03T21:00:00Z"))), ["2026-10-03T20:00:00.000Z"]);
});

test("Termine: 24-Stunden-Fenster überlappen den nächsten Tag, ohne doppelt zu erscheinen", () => {
  const r = rec({ weekdays: [1, 2], start_time: "08:00", duration_min: 1440 });
  const list = series.nextOccurrences(r, new Date("2026-10-06T12:00:00Z"), new Date("2026-10-07T12:00:00Z"));
  // Dienstag 12:00 UTC: das Montagsfenster (bis Dienstag 08:00 MESZ = 06:00Z) ist vorbei, das Dienstagsfenster läuft.
  assert.deepEqual(starts(list), ["2026-10-06T06:00:00.000Z"]);
  const wide = series.nextOccurrences(r, new Date("2026-10-05T00:00:00Z"), new Date("2026-10-08T00:00:00Z"));
  assert.deepEqual(starts(wide), ["2026-10-05T06:00:00.000Z", "2026-10-06T06:00:00.000Z"]);
});

test("Termine: Halboffenes Intervall — Beginn genau bei to zählt nicht, Ende genau bei from zählt nicht", () => {
  const r = rec();
  assert.deepEqual(series.nextOccurrences(r, new Date("2026-10-03T00:00:00Z"), new Date("2026-10-04T00:00:00Z")), []);
  assert.deepEqual(starts(series.nextOccurrences(r, new Date("2026-10-03T00:00:00Z"), new Date("2026-10-04T00:00:01Z"))), ["2026-10-04T00:00:00.000Z"]);
  assert.deepEqual(series.nextOccurrences(r, new Date("2026-10-04T03:00:00Z"), new Date("2026-10-06T00:00:00Z")), []);
  assert.deepEqual(starts(series.nextOccurrences(r, new Date("2026-10-04T02:59:59Z"), new Date("2026-10-06T00:00:00Z"))), ["2026-10-04T00:00:00.000Z"]);
});

test("Termine: Enddatum gilt einschließlich seines Tages, danach kommt nichts mehr", () => {
  const r = rec({ until: "2026-10-18" });
  const list = series.nextOccurrences(r, new Date("2026-10-02T00:00:00Z"), new Date("2026-11-30T00:00:00Z"));
  assert.deepEqual(list.map((o) => o.day), ["2026-10-04", "2026-10-11", "2026-10-18"]);
  assert.deepEqual(series.nextOccurrences(rec({ until: "2026-10-17" }), new Date("2026-10-02T00:00:00Z"), new Date("2026-11-30T00:00:00Z")).map((o) => o.day), ["2026-10-04", "2026-10-11"]);
  assert.deepEqual(series.nextOccurrences(rec({ until: "2026-10-03" }), new Date("2026-10-05T00:00:00Z"), new Date("2026-11-30T00:00:00Z")), []);
});

test("Termine: notBefore schneidet alles davor ab (eine Serie beginnt nie rückwirkend)", () => {
  const list = series.nextOccurrences(rec(), new Date("2026-10-04T00:30:00Z"), new Date("2026-10-12T00:00:00Z"), { notBefore: new Date("2026-10-04T01:00:00Z") });
  // Der laufende Termin (00:00Z) begann vor notBefore und fällt weg; der nächste kommt.
  assert.deepEqual(starts(list), ["2026-10-11T00:00:00.000Z"]);
});

test("Termine: ohne gültige Serie keine Termine, Zeiträume verkehrt herum liefern nichts", () => {
  assert.deepEqual(series.nextOccurrences(null, NOW, new Date(NOW.getTime() + 86400000)), []);
  assert.deepEqual(series.nextOccurrences({}, NOW, new Date(NOW.getTime() + 86400000)), []);
  assert.deepEqual(series.nextOccurrences(rec(), new Date("2026-10-10T00:00:00Z"), new Date("2026-10-02T00:00:00Z")), []);
  assert.deepEqual(series.nextOccurrences(rec({ weekdays: [] }), NOW, new Date(NOW.getTime() + 7 * 86400000)), []);
});

test("Termine: ein ganzes Jahr ergibt 52 oder 53 Sonntage, alle aufsteigend und ohne Doppelte", () => {
  const list = series.nextOccurrences(rec(), new Date("2026-01-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z"));
  assert.equal(list.length, 52);
  const days = starts(list);
  assert.deepEqual([...days].sort(), days);
  assert.equal(new Set(days).size, days.length);
  // Immer 02:00 Uhr Ortszeit (Sommer 00:00Z, Winter 01:00Z; am Umstellungstag im März 03:00 MESZ = 01:00Z).
  for (const o of list) assert.ok(["00:00", "01:00"].includes(o.startsAt.toISOString().slice(11, 16)), o.startsAt.toISOString());
});

// --- Klartext -------------------------------------------------------------------------------------

test("Klartext: Wochentage, Zeit, Dauer, Enddatum", () => {
  assert.equal(series.describeRecurrence(rec()), "wöchentlich So 02:00–05:00 (3 h)");
  assert.equal(series.describeRecurrence(rec({ until: "2026-12-31" })), "wöchentlich So 02:00–05:00 (3 h), bis 31.12.2026");
  assert.equal(series.describeRecurrence(rec({ weekdays: [1, 2, 3, 4, 5], start_time: "22:00", duration_min: 90 })), "wöchentlich Mo–Fr 22:00–23:30 (1 h 30 min)");
  assert.equal(series.describeRecurrence(rec({ weekdays: [1, 3, 5], duration_min: 45 })), "wöchentlich Mo, Mi, Fr 02:00–02:45 (45 min)");
  assert.equal(series.describeRecurrence(rec({ weekdays: [1, 2, 3, 5], duration_min: 60 })), "wöchentlich Mo–Mi, Fr 02:00–03:00 (1 h)");
  assert.equal(series.describeRecurrence(rec({ weekdays: [6, 7], duration_min: 60 })), "wöchentlich Sa, So 02:00–03:00 (1 h)");
  assert.equal(series.describeRecurrence(rec({ weekdays: [1, 2, 3, 4, 5, 6, 7], duration_min: 60 })), "täglich 02:00–03:00 (1 h)");
  assert.equal(series.describeRecurrence(rec({ weekdays: [6], start_time: "22:00", duration_min: 360 })), "wöchentlich Sa 22:00–04:00 (6 h, bis Folgetag)");
  assert.equal(series.describeRecurrence(rec({ weekdays: [1], duration_min: 1440 })), "wöchentlich Mo 02:00–02:00 (24 h, bis Folgetag)");
  assert.equal(series.describeRecurrence(null), "");
});
