// RMM-Monatsbericht: Monatsrechnung, Bewertung, Sammelmail-Aufteilung/-Text — ohne Datenbank.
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

test("firewallStatus: aktiv/nicht aktiv/unbekannt — nie geraten ohne Daten", () => {
  assert.deepEqual(R.firewallStatus(true), { state: "ok", label: "aktiv" });
  assert.deepEqual(R.firewallStatus(false), { state: "fail", label: "nicht aktiv" });
  assert.deepEqual(R.firewallStatus(null), { state: "unknown", label: "unbekannt" });
  assert.deepEqual(R.firewallStatus(undefined), { state: "unknown", label: "unbekannt" });
});

test("statusCell: Zeichen + Wort", () => {
  assert.equal(R.statusCell(R.firewallStatus(true)), "✓ aktiv");
  assert.equal(R.statusCell(R.firewallStatus(false)), "✕ nicht aktiv");
  assert.equal(R.statusCell(R.firewallStatus(null)), "– unbekannt");
});

test("reportFileName: säubert den Kundennamen, behält Umlaute", () => {
  assert.equal(R.reportFileName("Bäckerei Müller & Co./GmbH", "2026-09"), "RMM-Monatsbericht_Bäckerei_Müller_Co_GmbH_2026-09.pdf");
  assert.equal(R.reportFileName("", "2026-09"), "RMM-Monatsbericht_Bericht_2026-09.pdf");
});

function report(id, name, { total = 4, online = 3, offline = 1, openPatches = 2, diskCount = 1 } = {}) {
  return {
    customer: { id, name },
    month: "2026-09",
    devices: { total, online, offline },
    patching: { installedTotal: 7, openTotal: openPatches, criticalTotal: 0, failedTotal: 0 },
    alerts: { monthTotal: 3, byMonthSeverity: { critical: 1, warning: 2 }, openNow: 1 },
    disk: { count: diskCount },
  };
}

test("customerOverviewLine: Geräte, offline, Patches offen, Speicher knapp — keine Gerätenamen", () => {
  const line = R.customerOverviewLine(report(1, "Beispiel GmbH"));
  assert.equal(line, "Beispiel GmbH: 4 Geräte (1 offline), 2 Patches offen, 1 Laufwerk knapp.");
  assert.doesNotMatch(line, /PC01|Server/);
});

test("customerOverviewLine: Einzahl bei genau 1", () => {
  const line = R.customerOverviewLine(report(1, "Solo AG", { total: 1, offline: 0, openPatches: 1, diskCount: 1 }));
  assert.match(line, /1 Gerät \(/);
  assert.match(line, /1 Patch offen/);
  assert.match(line, /1 Laufwerk knapp/);
});

test("collectiveMailSubject: Teilnummer nur ab zwei Teilen", () => {
  assert.equal(R.collectiveMailSubject("2026-09"), "RMM-Monatsbericht September 2026");
  assert.equal(R.collectiveMailSubject("2026-09", { partIndex: 1, totalParts: 1 }), "RMM-Monatsbericht September 2026");
  assert.equal(R.collectiveMailSubject("2026-09", { partIndex: 1, totalParts: 2 }), "RMM-Monatsbericht September 2026 — Teil 1/2");
});

test("buildCollectiveMailText: eine Zeile je Kunde, alphabetisch, keine Gerätenamen/Einzelalarme", () => {
  const reports = [report(2, "Zweite AG", { total: 2, offline: 0, openPatches: 0, diskCount: 0 }), report(1, "Beispiel GmbH")];
  const text = R.buildCollectiveMailText(reports, { baseUrl: "https://doku.example", month: "2026-09" });
  const lines = text.split("\n");
  // Beispiel GmbH vor Zweite AG (alphabetisch), unabhängig von der Reihenfolge im Input.
  assert.ok(lines.findIndex((l) => l.includes("Beispiel GmbH")) < lines.findIndex((l) => l.includes("Zweite AG")));
  assert.match(text, /2 Kunden, 6 Geräte gesamt \(1 offline\)/);
  assert.match(text, /doku\.example\/#\/rmm/);
  assert.doesNotMatch(text, /PC01|Server|Kritisch|Warnung/);
});

test("buildCollectiveMailText: Hinweis auf Aufteilung nur bei mehreren Teilen", () => {
  const reports = [report(1, "Beispiel GmbH")];
  const one = R.buildCollectiveMailText(reports, { month: "2026-09" });
  assert.doesNotMatch(one, /Teil/);
  const two = R.buildCollectiveMailText(reports, { month: "2026-09", partIndex: 2, totalParts: 3 });
  assert.match(two, /Teil 2\/3/);
});

test("packReportsByLimit: passt alles in einen Teil, wenn Grenzen nicht überschritten werden", () => {
  const items = [{ id: 1, pdfBytes: 1000 }, { id: 2, pdfBytes: 2000 }];
  const parts = R.packReportsByLimit(items, { maxBytes: 10000, maxAttachments: 20 });
  assert.equal(parts.length, 1);
  assert.equal(parts[0].length, 2);
});

test("packReportsByLimit: teilt bei der Anzahl der Anhänge (kein Kunde geht verloren)", () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ id: i, pdfBytes: 10 }));
  const parts = R.packReportsByLimit(items, { maxBytes: 1_000_000, maxAttachments: 2 });
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.map((p) => p.length), [2, 2, 1]);
  assert.equal(parts.flat().length, 5);
});

test("packReportsByLimit: teilt bei der Gesamtgröße (kein Kunde geht verloren)", () => {
  const items = [{ id: 1, pdfBytes: 6000 }, { id: 2, pdfBytes: 6000 }, { id: 3, pdfBytes: 6000 }];
  const parts = R.packReportsByLimit(items, { maxBytes: 10000, maxAttachments: 20 });
  // 6000+6000 > 10000 -> jedes Element bekommt hier einen eigenen Teil.
  assert.equal(parts.length, 3);
  assert.equal(parts.flat().length, 3);
});

test("packReportsByLimit: ein einzelnes PDF über der Grenze bekommt trotzdem einen eigenen Teil statt wegzufallen", () => {
  const items = [{ id: 1, pdfBytes: 500 }, { id: 2, pdfBytes: 50000 }, { id: 3, pdfBytes: 500 }];
  const parts = R.packReportsByLimit(items, { maxBytes: 10000, maxAttachments: 20 });
  assert.equal(parts.flat().length, 3);
  const oversized = parts.find((p) => p.some((it) => it.id === 2));
  assert.equal(oversized.length, 1);
});

test("packReportsByLimit: leere Liste ergibt keine Teile", () => {
  assert.deepEqual(R.packReportsByLimit([]), []);
});
