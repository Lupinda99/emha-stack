// Tests für scripts.js (Kap. 87, 88) und job-schedule.js (Kap. 67, 93).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const scripts = require("./rmm/scripts");
const schedule = require("./rmm/job-schedule");

test("Skripttext: Zeilenenden werden CRLF, der Hash hängt am normalisierten Text", () => {
  const a = scripts.validateVersionInput({ language: "powershell", body: "Write-Output 1\nWrite-Output 2" });
  const b = scripts.validateVersionInput({ language: "powershell", body: "Write-Output 1\r\nWrite-Output 2" });
  assert.equal(a.body, "Write-Output 1\r\nWrite-Output 2");
  assert.equal(a.sha256, b.sha256);
  assert.equal(a.sha256, scripts.sha256("Write-Output 1\r\nWrite-Output 2"));
  assert.equal(a.timeoutSeconds, 300);
});

test("Skripttext: leer, zu groß, falsche Sprache, falsches Zeitlimit werden abgelehnt", () => {
  assert.match(scripts.validateVersionInput({ language: "powershell", body: "  " }).error, /leer/);
  assert.match(scripts.validateVersionInput({ language: "bash", body: "ls" }).error, /Sprache/);
  assert.match(scripts.validateVersionInput({ language: "cmd", body: "x".repeat(300 * 1024) }).error, /zu groß/);
  assert.match(scripts.validateVersionInput({ language: "cmd", body: "dir", timeoutSeconds: 5 }).error, /Zeitlimit/);
});

test("Parameter: Namen, Typen, Auswahl; Geheimnisse ohne Vorgabewert", () => {
  const ok = scripts.validateParamSpec([
    { name: "Pfad", type: "string", required: true },
    { name: "Tage", type: "number", default: "30" },
    { name: "Modus", type: "choice", choices: ["schnell", "gründlich"], default: "schnell" },
    { name: "Kennwort", type: "secret", default: "sollte-weg" },
  ]);
  assert.equal(ok.error, undefined);
  assert.equal(ok.parameters[1].default, 30);
  assert.equal("default" in ok.parameters[3], false);
  assert.match(scripts.validateParamSpec([{ name: "1abc" }]).error, /nur Buchstaben/);
  assert.match(scripts.validateParamSpec([{ name: "a-b" }]).error, /nur Buchstaben/);
  assert.match(scripts.validateParamSpec([{ name: "X" }, { name: "x" }]).error, /doppelt/);
  assert.match(scripts.validateParamSpec([{ name: "CommandId" }]).error, /reserviert/);
  assert.match(scripts.validateParamSpec([{ name: "M", type: "choice", choices: [] }]).error, /Auswahlwerte/);
});

test("Aufrufwerte: Pflicht, Vorgabe, Typ — Geheimnisse getrennt", () => {
  const { parameters } = scripts.validateParamSpec([
    { name: "Pfad", type: "string", required: true },
    { name: "Tage", type: "number", default: 30 },
    { name: "Aktiv", type: "boolean" },
    { name: "Kennwort", type: "secret", required: true },
  ]);
  assert.match(scripts.validateArgs(parameters, {}).error, /Pfad/);
  const r = scripts.validateArgs(parameters, { Pfad: "C:\\Temp", Aktiv: "true", Kennwort: "geheim" });
  assert.deepEqual(r.values, { Pfad: "C:\\Temp", Tage: 30, Aktiv: true });
  assert.deepEqual(r.secrets, { Kennwort: "geheim" });
  assert.match(scripts.validateArgs(parameters, { Pfad: "x", Kennwort: "y", Fremd: 1 }).error, /Unbekannter Parameter/);
  assert.match(scripts.validateArgs(parameters, { Pfad: "x", Kennwort: "y", Tage: "viele" }).error, /Zahl/);
});

test("Zeitplan: Prüfung der Arten", () => {
  assert.deepEqual(schedule.validateSchedule({ kind: "manual" }).schedule, { kind: "manual" });
  assert.match(schedule.validateSchedule({ kind: "daily", time: "25:00" }).error, /HH:MM/);
  assert.match(schedule.validateSchedule({ kind: "weekly", days: [], time: "22:00" }).error, /Wochentag/);
  assert.match(schedule.validateSchedule({ kind: "hourly", everyHours: 0 }).error, /1 bis 24/);
  assert.match(schedule.validateSchedule({ kind: "cron" }).error, /Unbekannte/);
  assert.deepEqual(schedule.validateSchedule({ kind: "weekly", days: ["sat", "sat", "xx"], time: "22:00" }).schedule,
    { kind: "weekly", days: ["sat"], time: "22:00" });
});

test("Zeitplan: täglich 22:00 Berliner Zeit, auch über die Zeitumstellung", () => {
  // Sommerzeit (UTC+2): 22:00 Berlin = 20:00 UTC.
  const summer = schedule.nextRunAt({ kind: "daily", time: "22:00" }, new Date("2026-09-23T10:00:00Z"));
  assert.equal(summer.toISOString(), "2026-09-23T20:00:00.000Z");
  // Nach 22 Uhr: nächster Tag.
  const later = schedule.nextRunAt({ kind: "daily", time: "22:00" }, new Date("2026-09-23T20:30:00Z"));
  assert.equal(later.toISOString(), "2026-09-24T20:00:00.000Z");
  // Winterzeit (UTC+1) nach der Umstellung am 25.10.2026.
  const winter = schedule.nextRunAt({ kind: "daily", time: "22:00" }, new Date("2026-10-25T12:00:00Z"));
  assert.equal(winter.toISOString(), "2026-10-25T21:00:00.000Z");
});

test("Zeitplan: wöchentlich nur an den gewählten Tagen, einmalig und von Hand", () => {
  // 2026-09-23 ist ein Mittwoch; nächster Samstag 22:00 Berlin = 2026-09-26T20:00Z.
  const w = schedule.nextRunAt({ kind: "weekly", days: ["sat"], time: "22:00" }, new Date("2026-09-23T10:00:00Z"));
  assert.equal(w.toISOString(), "2026-09-26T20:00:00.000Z");
  assert.equal(schedule.nextRunAt({ kind: "manual" }), null);
  assert.equal(schedule.nextRunAt({ kind: "onboarding" }), null);
  assert.equal(schedule.nextRunAt({ kind: "once", at: "2020-01-01T00:00:00Z" }, new Date()), null);
  const h = schedule.nextRunAt({ kind: "hourly", everyHours: 6 }, new Date("2026-09-23T10:00:00Z"));
  assert.equal(h.toISOString(), "2026-09-23T16:00:00.000Z");
  assert.equal(schedule.describe({ kind: "weekly", days: ["mon", "fri"], time: "07:30" }), "Mo, Fr 07:30");
});
