// RMM-Monatsbericht: Monatsrechnung, Bewertung, Mailtext — ohne Datenbank.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("./rmm-monthly-report");

test("parseMonthKey: nur JJJJ-MM, sonst null", () => {
  assert.deepEqual(R.parseMonthKey("2026-09"), { year: 2026, month: 9 });
  assert.equal(R.parseMonthKey("2026-9"), null);
  assert.equal(R.parseMonthKey("2026-13"), null);
  assert.equal(R.parseMonthKey("2026-00"), null);
  assert.equal(R.parseMonthKey(""), null);
  assert.equal(R.parseMonthKey(null), null);
  assert.equal(R.parseMonthKey("nope"), null);
});

test("monthKeyOf/previousMonthKey rechnen in Europe/Berlin, auch über den Jahreswechsel", () => {
  // Donnerstag, 24.09.2026, 10:00 Berlin (MESZ) = 08:00 UTC.
  const sep = Date.UTC(2026, 8, 24, 8, 0);
  assert.equal(R.monthKeyOf(sep), "2026-09");
  assert.equal(R.previousMonthKey(sep), "2026-08");
  // 1. Januar 2027, 00:30 Berlin (Winterzeit, UTC+1) = 23:30 UTC am 31.12.2026 — der lokale Tag
  // ist schon der neue, der Monatsschlüssel muss das widerspiegeln (Grund, warum berlinParts und
  // nicht new Date(now).getUTCMonth() verwendet wird).
  const janEarly = Date.UTC(2026, 11, 31, 23, 30);
  assert.equal(R.monthKeyOf(janEarly), "2027-01");
  assert.equal(R.previousMonthKey(janEarly), "2026-12");
});

test("monthLabel: deutscher Monatsname", () => {
  assert.equal(R.monthLabel("2026-09"), "September 2026");
  assert.equal(R.monthLabel("2026-01"), "Januar 2026");
  assert.equal(R.monthLabel("2026-12"), "Dezember 2026");
});

test("monthBounds: erster bis letzter Tag, auch über den Jahreswechsel", () => {
  const b = R.monthBounds("2026-09");
  assert.equal(b.start.toISOString(), "2026-09-01T00:00:00.000Z");
  assert.equal(b.end.toISOString(), "2026-10-01T00:00:00.000Z");
  const dec = R.monthBounds("2026-12");
  assert.equal(dec.end.toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(R.monthBounds("nope"), null);
});

test("isFutureMonth: nur echt zukünftige Monate, nicht der laufende", () => {
  const now = Date.UTC(2026, 8, 24, 8, 0); // September 2026
  assert.equal(R.isFutureMonth("2026-10", now), true);
  assert.equal(R.isFutureMonth("2027-01", now), true);
  assert.equal(R.isFutureMonth("2026-09", now), false);
  assert.equal(R.isFutureMonth("2026-08", now), false);
});

test("classifyOnline: online bis 30 min, sonst offline, nie gemeldet ist unknown", () => {
  const now = Date.UTC(2026, 8, 24, 12, 0, 0);
  assert.equal(R.classifyOnline(null, now).state, "unknown");
  assert.equal(R.classifyOnline(new Date(now - 10 * 60000).toISOString(), now).state, "online");
  assert.equal(R.classifyOnline(new Date(now - 30 * 60000).toISOString(), now).state, "online");
  assert.equal(R.classifyOnline(new Date(now - 31 * 60000).toISOString(), now).state, "offline");
  const longOffline = R.classifyOnline(new Date(now - 72 * 3600000).toISOString(), now);
  assert.equal(longOffline.state, "offline");
  assert.match(longOffline.label, /Tagen/);
});

test("diskWarnings: nur unter der Warnschwelle, knappstes zuerst, fail unter 5 %", () => {
  const disks = [
    { drive: "C:", freeGb: 2, totalGb: 100 },   // 2 % -> fail
    { drive: "D:", freeGb: 12, totalGb: 100 },  // 12 % -> warn
    { drive: "E:", freeGb: 50, totalGb: 100 },  // 50 % -> ok, nicht in der Liste
    { drive: "F:", totalGb: 0 },                // ungültig, wird übersprungen
  ];
  const out = R.diskWarnings(disks);
  assert.equal(out.length, 2);
  assert.equal(out[0].drive, "C:");
  assert.equal(out[0].status, "fail");
  assert.equal(out[1].drive, "D:");
  assert.equal(out[1].status, "warn");
  assert.deepEqual(R.diskWarnings(null), []);
  assert.deepEqual(R.diskWarnings([]), []);
});

test("bitlockerStatus: nur 'Aktiviert' ist ok, leer ist unknown, alles andere warn", () => {
  assert.equal(R.bitlockerStatus("Aktiviert").state, "ok");
  assert.equal(R.bitlockerStatus("").state, "unknown");
  assert.equal(R.bitlockerStatus("Deaktiviert").state, "warn");
});

test("boolStatus: true/false/unbekannt", () => {
  assert.deepEqual(R.boolStatus(true, "an", "aus"), { state: "ok", label: "an" });
  assert.deepEqual(R.boolStatus(false, "an", "aus"), { state: "fail", label: "aus" });
  assert.equal(R.boolStatus(null, "an", "aus").state, "unknown");
});

test("reportFileName: säubert den Kundennamen, behält Umlaute", () => {
  assert.equal(R.reportFileName("Bäckerei Müller & Co./GmbH", "2026-09"), "RMM-Monatsbericht_Bäckerei_Müller_Co_GmbH_2026-09.pdf");
  assert.equal(R.reportFileName("", "2026-09"), "RMM-Monatsbericht_Bericht_2026-09.pdf");
});

test("buildMailText: Zusammenfassung ohne Gerätenamen oder Einzelalarme", () => {
  const report = {
    customer: { id: 5, name: "Beispiel GmbH" },
    month: "2026-09",
    devices: { total: 4, online: 3, offline: 1 },
    patching: { installedTotal: 7 },
    alerts: { monthTotal: 3, byMonthSeverity: { critical: 1, warning: 2 }, openNow: 1 },
    disk: { count: 2 },
  };
  const text = R.buildMailText(report, { baseUrl: "https://doku.example" });
  assert.match(text, /Beispiel GmbH — September 2026/);
  assert.match(text, /Geräte: 4 \(3 online, 1 offline\)/);
  assert.match(text, /Updates installiert im Monat: 7/);
  assert.match(text, /Alarme im Monat: 3 \(1 Kritisch, 2 Warnung\), davon 1 noch offen/);
  assert.match(text, /Speicherplatz knapp: 2 Laufwerke/);
  assert.match(text, /doku\.example\/#\/kunden\/5\/bericht/);
  assert.doesNotMatch(text, /PC01|Server/); // keine Gerätenamen im Text
});
