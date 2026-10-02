// grundschutz-pdf.js — Nachweis „Sicherheits-Grundschutz“ je Kunde (Paket G2, 2026-10-02): eine Seite
// für den NIS2-Fragebogen oder die Cyber-Versicherung — Datum, Richtlinie, Prozentwert, Zahl je Vorgabe,
// Abweichungen, Geräte und der Hinweis, was „unbekannt“ heißt.
//
// Nutzt ausschließlich die PDF-Hilfen aus server.js (per DI, dieselben wie der RMM-Monatsbericht) und
// die Zahlen aus lib/compliance-store.js customerCompliance — keine eigene Zeichenlogik, keine Abfrage.
"use strict";

const { sanitizeFilePart } = require("./rmm-monthly-report");

const TZ = "Europe/Berlin";
const DATE = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const ISO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const valid = (v) => v && Number.isFinite(Date.parse(v));
const deDate = (v) => (valid(v) ? DATE.format(new Date(v)) : "–");
const deDateTime = (v) => (valid(v) ? DATE_TIME.format(new Date(v)) : "–");
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const UNKNOWN_HINT = "„Unbekannt“ heißt: der Agent liefert das Feld noch nicht (ab Agent-Version 2.8: lokale Administratoren, Remotedesktop, SMBv1, "
  + "Manipulationsschutz, Bildschirmsperre) oder es gibt keinen aktuellen Messwert. Unbekannt zählt nicht in den Prozentwert.";
const SCOPE_NOTE = "Dieser Nachweis vergleicht den gemeldeten Zustand mit den Soll-Vorgaben der Richtlinie; behoben oder deinstalliert wird nichts automatisch.";

function fileName(customerName, generatedAt) {
  return `Grundschutz_${sanitizeFilePart(customerName)}_${ISO_DAY.format(valid(generatedAt) ? new Date(generatedAt) : new Date())}.pdf`;
}

// Zeilen der Übersicht (auch für den Test).
function overviewLines({ generatedAt, compliance: c }) {
  const lines = [
    `Erstellt: ${deDateTime(generatedAt)}`,
    `Richtlinie: ${c.origins && c.origins.length ? c.origins.join(", ") : "–"}`,
    c.percent === null
      ? "Grundschutz: noch kein Befund (alle Vorgaben unbekannt)"
      : `Grundschutz: ${c.percent} % der geprüften Vorgaben erfüllt (${c.ok} erfüllt, ${c.deviation} abweichend; ${c.unknown} unbekannt, zählen nicht)`,
    `Geräte mit Agent: ${c.devices}, davon ${plural(c.devicesWithDeviation, "Gerät", "Geräte")} mit Abweichungen`,
    `Abweichungen: ${c.deviation}${c.high ? `, davon ${c.high} mit Schwere hoch` : ""}`,
    `Stand des Abgleichs: ${deDateTime(c.checkedAt)}`,
  ];
  return lines;
}

async function buildGrundschutzPdf(pdf, { customer, generatedAt, compliance: c }) {
  const { newDoc, headerBand, footer, toBuffer, table, sectionHeading, margin, colors, brandingFor } = pdf;
  const doc = newDoc("portrait");
  if (brandingFor) doc.stackBranding = await brandingFor(customer.id);
  // Die Sammelzusage MUSS vor dem ersten Schreiben stehen (wie im RMM-Monatsbericht).
  const bufferPromise = toBuffer(doc);
  const width = doc.page.width - margin * 2;
  const muted = (text) => {
    doc.font("Body").fontSize(8.5).fillColor(colors.muted).text(text, margin, doc.y, { width });
    doc.moveDown(0.5);
  };
  headerBand(doc, "Sicherheits-Grundschutz", `${customer.name} · Stand ${deDate(generatedAt)}`);

  sectionHeading(doc, "Übersicht");
  doc.font("Body").fontSize(9.5).fillColor(colors.text);
  for (const line of overviewLines({ generatedAt, compliance: c })) {
    doc.text(line, margin, doc.y, { width });
    doc.moveDown(0.25);
  }

  sectionHeading(doc, "Vorgaben");
  table(doc, {
    x: margin, width,
    columns: [
      { label: "Vorgabe", weight: 4 }, { label: "Schwere", weight: 1.5 }, { label: "Erfüllt", weight: 1.5 },
      { label: "Abweichend", weight: 1.7 }, { label: "Unbekannt", weight: 1.7 },
    ],
    rows: c.rules.map((r) => ({ cells: [r.texts && r.texts.length === 1 ? r.texts[0] : r.label, r.severityLabel || "–", r.ok, r.deviation, r.unknown] })),
  });

  sectionHeading(doc, "Abweichungen");
  if (c.deviations.length) {
    table(doc, {
      x: margin, width,
      columns: [
        { label: "Gerät", weight: 2.2 }, { label: "Vorgabe", weight: 2.8 }, { label: "Schwere", weight: 1.3 },
        { label: "Seit", weight: 1.6 }, { label: "Befund", weight: 4 },
      ],
      rows: c.deviations.map((d) => ({ cells: [d.name, d.label, d.severityLabel, deDate(d.since), d.detail] })),
    });
  } else {
    muted("Keine Abweichungen.");
  }

  sectionHeading(doc, "Geräte");
  table(doc, {
    x: margin, width,
    columns: [
      { label: "Gerät", weight: 3.5 }, { label: "Erfüllt", weight: 1.5 }, { label: "Abweichend", weight: 1.7 },
      { label: "Unbekannt", weight: 1.7 }, { label: "Anteil erfüllt", weight: 2 },
    ],
    rows: c.deviceList.map((d) => ({ cells: [d.name, d.ok, d.deviation, d.unknown, d.percent === null ? "–" : `${d.percent} %`] })),
  });

  doc.moveDown(0.5);
  muted(UNKNOWN_HINT);
  muted(SCOPE_NOTE);
  footer(doc);
  doc.end();
  return bufferPromise;
}

module.exports = { buildGrundschutzPdf, overviewLines, fileName, UNKNOWN_HINT };
