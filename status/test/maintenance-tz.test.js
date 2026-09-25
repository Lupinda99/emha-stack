// Wöchentliche Wartungsfenster in Ortszeit (Europe/Berlin) statt UTC, über Mitternacht hinweg
// (Tiefe-Runde 2026-09-26, Audit A6). Gerechnet per Intl in der App, ohne TZ im Container.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { windowIsActive, localWeekMinute, isValidTimeZone } = require("../lib/maintenance");

test("Sommerzeit: Montag 02:00 Berlin ist 00:00 UTC", () => {
  const w = { kind: "weekly", weekday: 1, startMinute: 120, durationMinutes: 60, tz: "Europe/Berlin" };
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 6, 0, 30)), true); // Mo 06.07.2026 02:30 CEST
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 6, 2, 30)), false); // 04:30 Ortszeit
});

test("Winterzeit: Montag 02:00 Berlin ist 01:00 UTC", () => {
  const w = { kind: "weekly", weekday: 1, startMinute: 120, durationMinutes: 60, tz: "Europe/Berlin" };
  assert.equal(windowIsActive(w, Date.UTC(2026, 0, 5, 1, 30)), true); // Mo 05.01.2026 02:30 CET
  assert.equal(windowIsActive(w, Date.UTC(2026, 0, 5, 0, 30)), false); // 01:30 Ortszeit
});

test("Fenster ohne tz (Altbestand) bleibt in UTC", () => {
  const w = { kind: "weekly", weekday: 1, startMinute: 120, durationMinutes: 60 };
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 6, 2, 30)), true);
  assert.equal(windowIsActive({ ...w, tz: "UTC" }, Date.UTC(2026, 6, 6, 2, 30)), true);
});

test("Fenster über Mitternacht greift auch nach 24:00", () => {
  // Sonntag 23:00 Ortszeit, zwei Stunden → bis Montag 01:00
  const w = { kind: "weekly", weekday: 0, startMinute: 23 * 60, durationMinutes: 120, tz: "Europe/Berlin" };
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 5, 21, 30)), true); // So 23:30
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 5, 22, 30)), true); // Mo 00:30
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 5, 23, 30)), false); // Mo 01:30
});

test("Samstag 22:00 über das Wochenende bis Montag (Wochenwechsel Sa → So → Mo)", () => {
  const w = { kind: "weekly", weekday: 6, startMinute: 22 * 60, durationMinutes: 30 * 60, tz: "Europe/Berlin" };
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 5, 12, 0)), true); // So 14:00
  // Sa 22:00 + 30 h = Mo 04:00 Ortszeit
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 6, 1, 0)), true); // Mo 03:00
  assert.equal(windowIsActive(w, Date.UTC(2026, 6, 6, 3, 0)), false); // Mo 05:00
});

test("localWeekMinute und Zeitzonenprüfung", () => {
  assert.deepEqual(localWeekMinute(Date.UTC(2026, 6, 5, 22, 30), "Europe/Berlin"), { weekday: 1, minuteOfDay: 30 });
  assert.equal(isValidTimeZone("Europe/Berlin"), true);
  assert.equal(isValidTimeZone("Mars/Olympus"), false);
});
