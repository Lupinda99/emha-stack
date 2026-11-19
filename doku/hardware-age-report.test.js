"use strict";
// Monatsbericht, Abschnitt „Hardwarealter" (Paket rl-suche-bericht): Verteilung und die ältesten
// zehn Geräte mit Garantie-Stand — nur wenn mindestens ein Anschaffungsdatum gepflegt ist, sonst
// der Satz „Keine Anschaffungsdaten gepflegt." Ohne Datenbank (Attrappen wie rmm-monthly-report-routes.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const RR = require("./rmm/rmm-monthly-report-routes");
const A = require("./public/device-age.js");

const TODAY = "2026-10-02";

function pdfStub() {
  const seen = { headings: [], texts: [], tables: [] };
  const doc = { page: { width: 600 }, y: 0 };
  for (const m of ["font", "fontSize", "fillColor", "moveDown"]) doc[m] = () => doc;
  doc.text = (t) => { seen.texts.push(String(t)); return doc; };
  doc.end = () => {};
  return {
    seen,
    pdf: {
      newDoc: () => doc, headerBand: () => {}, footer: () => {}, toBuffer: async () => Buffer.from("pdf"), margin: 40,
      colors: { text: "#000", muted: "#666" },
      table: (_d, t) => { seen.tables.push(t); }, sectionHeading: (_d, h) => { seen.headings.push(h); },
    },
  };
}

function report(hardwareAge) {
  return {
    customer: { id: 1, name: "Musterbau GmbH" }, month: "2026-09", monthLabel: "September 2026",
    devices: { total: 1, online: 1, offline: 0, unknown: 0, list: [] },
    patching: { installedTotal: 0, openTotal: 0, criticalTotal: 0, failedTotal: 0 },
    alerts: { monthTotal: 0, byMonthSeverity: {}, openNow: 0, list: [] }, disk: { count: 0, rows: [] }, backups: null, antivirus: null,
    hardwareAge,
  };
}

const dist = () => A.distribution([
  { name: "SRV-ALT", anschaffungsdatum: "2017-03-01", warranty_until: "2020-03-01" },
  { name: "PC-MITTE", anschaffungsdatum: "2022-06-01", warranty_until: "2027-06-01" },
  { name: "NB-NEU", anschaffungsdatum: "2026-02-01", warranty_until: "" },
  { name: "PC-OHNE", anschaffungsdatum: "", warranty_until: "" },
], TODAY);

test("summaryLine: Verteilung in einem Satz, ohne Daten der feste Satz", () => {
  assert.equal(A.summaryLine(dist()), "Hardwarealter: 3 von 4 Geräten mit Anschaffungsdatum — unter 3 Jahre: 1, 3 bis 5 Jahre: 1, über 5 Jahre: 1");
  assert.equal(A.summaryLine(A.distribution([{ name: "A", anschaffungsdatum: "" }], TODAY)), "Keine Anschaffungsdaten gepflegt.");
  assert.equal(A.summaryLine(null), "Keine Anschaffungsdaten gepflegt.");
  assert.equal(A.summaryLine(A.distribution([{ name: "A", anschaffungsdatum: "2025-01-01" }], TODAY)).includes("1 von 1 Gerät mit"), true, "Einzahl");
});

test("Monatsbericht mit Anschaffungsdaten: Übersichtszeile, Abschnitt, Tabelle der ältesten Geräte", async () => {
  const { pdf, seen } = pdfStub();
  await RR.buildReportPdf(pdf, report(dist()));
  assert.ok(seen.headings.includes("Hardwarealter"));
  assert.ok(seen.headings.indexOf("Hardwarealter") > seen.headings.indexOf("Speicherplatz knapp"));
  assert.ok(seen.texts.includes("Hardware älter als 5 Jahre: 1 von 3 Geräten mit Anschaffungsdatum"), "Übersichtszeile");
  assert.ok(seen.texts.includes(A.summaryLine(dist())), "Satz im Abschnitt");
  const t = seen.tables.find((x) => x.columns[0].label === "Gerät" && x.columns.some((c) => c.label === "Anschaffung"));
  assert.ok(t, "Tabelle der ältesten Geräte");
  assert.deepEqual(t.columns.map((c) => c.label), ["Gerät", "Anschaffung", "Alter (Jahre)", "Garantie"]);
  assert.deepEqual(t.rows[0].cells, ["SRV-ALT", "01.03.2017", "9,6", "Garantie abgelaufen am 01.03.2020"]);
  assert.equal(t.rows.length, 3, "nur Geräte mit Datum");
  assert.equal(t.rows[2].cells[0], "NB-NEU");
});

test("Monatsbericht ohne Anschaffungsdaten: nur der Satz, keine Tabelle, keine Übersichtszeile", async () => {
  for (const h of [A.distribution([{ name: "A", anschaffungsdatum: "" }], TODAY), null]) {
    const { pdf, seen } = pdfStub();
    await RR.buildReportPdf(pdf, report(h));
    assert.ok(seen.headings.includes("Hardwarealter"));
    assert.ok(seen.texts.includes("Keine Anschaffungsdaten gepflegt."));
    assert.ok(!seen.tables.some((x) => x.columns.some((c) => c.label === "Anschaffung")));
    assert.ok(!seen.texts.some((x) => x.startsWith("Hardware älter als")));
  }
});

test("Monatsbericht: ein Bericht ohne hardwareAge (älterer Aufrufer) bricht nicht", async () => {
  const { pdf, seen } = pdfStub();
  const r = report(undefined);
  delete r.hardwareAge;
  await RR.buildReportPdf(pdf, r);
  assert.ok(seen.texts.includes("Keine Anschaffungsdaten gepflegt."));
});
