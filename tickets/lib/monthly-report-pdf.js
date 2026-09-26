// Monatsbericht als PDF (Paket Q, Ausbau-Runde 2026-09-24): Deckblatt-Angaben, Kennzahlen,
// Ticketliste und Tätigkeiten-Summen je Mitarbeiter/Zeitart. Zeichnet mit denselben Bausteinen wie
// der Leistungsnachweis (lib/nachweis-pdf.js: headerBand mit Logos, tableHead/tableRow/ensureSpace,
// winAnsi, Farben) statt sie ein zweites Mal zu bauen — siehe dort für die Begründung von Schrift
// und Kodierung (Helvetica-Kernschriften, WinAnsi). Aus demselben Grund: keine ✓/✕-Zeichen im PDF
// (außerhalb WinAnsi, würde als "?" gesetzt) — SLA-Zustände stehen hier als Wort.
"use strict";
const NP = require("./nachweis-pdf");
const { headerBand, tableHead, tableRow, ensureSpace, winAnsi, fmtDay, MARGIN, FONT, FONT_BOLD, TEXT, MUTED, LINE } = NP;

const KIND_LABELS = { stundenpaket: "Stundenpaket", flatrate: "Flatrate", einzelabrechnung: "Einzelabrechnung" };
const RENEWAL_WORDS = { ok: "gültig", laeuft_ab: "läuft bald ab", abgelaufen: "abgelaufen" };
const PRIORITY_LABELS = { niedrig: "niedrig", normal: "normal", hoch: "hoch", kritisch: "kritisch" };
const STATUS_LABELS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };

function fmtEuro(amount) {
  return amount == null ? "" : `${amount.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
}
function fmtPercent(v) {
  return v == null ? "keine Daten" : `${v.toLocaleString("de-DE", { maximumFractionDigits: 1 })} %`;
}
function fmtHoursOrNone(v) {
  return v == null ? "keine Daten" : `${v.toLocaleString("de-DE", { maximumFractionDigits: 1 })} h`;
}
function billingWord(billable) {
  return billable ? "abrechenbar" : "ohne Berechnung";
}

// Spaltenraster je Tabelle — alle Breiten summieren auf die nutzbare Breite bei A4 hoch und
// MARGIN=45 (505 pt), wie in lib/nachweis-pdf.js.
const TICKET_COLUMNS = [
  { key: "number", label: "Ticket", width: 44 },
  { key: "title", label: "Titel", width: 150 },
  { key: "category", label: "Kategorie", width: 75 },
  { key: "priority", label: "Priorität", width: 55 },
  { key: "status", label: "Status", width: 75 },
  { key: "minutes", label: "Erfasst (Min.)", width: 53, align: "right" },
  { key: "billable", label: "Abgerechnet (Min.)", width: 53, align: "right" },
];

const ACTIVITY_COLUMNS = [
  { key: "who", label: "Mitarbeiter", width: 130 },
  { key: "code", label: "Zeitart", width: 45 },
  { key: "label", label: "Bezeichnung", width: 140 },
  { key: "billing", label: "Abrechnung", width: 90 },
  { key: "minutes", label: "Erfasst (Min.)", width: 50, align: "right" },
  { key: "billed", label: "Abger. (Min.)", width: 50, align: "right" },
];

const CONTRACT_COLUMNS = [
  { key: "name", label: "Vertrag", width: 115 },
  { key: "kind", label: "Art", width: 90 },
  { key: "usage", label: "Kontingent im Monat", width: 145 },
  { key: "amount", label: "Betrag", width: 75 },
  { key: "renewal", label: "Ablauf", width: 80 },
];

function sectionTitle(doc, text, ctx) {
  ensureSpace(doc, 40, ctx);
  doc.y += 8;
  doc.font(FONT_BOLD).fontSize(11).fillColor(TEXT).text(winAnsi(text), MARGIN, doc.y);
  doc.y += 6;
}

function factRow(doc, label, value, widths = [100, 360]) {
  const y = doc.y;
  doc.font(FONT_BOLD).fontSize(9).fillColor(TEXT).text(winAnsi(label), MARGIN, y, { width: widths[0] });
  doc.font(FONT).fontSize(9).fillColor(TEXT).text(winAnsi(value), MARGIN + widths[0], y, { width: widths[1] });
  doc.y = Math.max(doc.y, y + 12);
}

function quotaText(usage) {
  if (usage.includedMinutes == null) return `${(usage.minutesUsed / 60).toLocaleString("de-DE", { maximumFractionDigits: 1 })} h verbraucht (kein Kontingent)`;
  const word = usage.exceeded ? "überschritten" : usage.percent >= 80 ? "fast aufgebraucht" : "verfügbar";
  return `${(usage.minutesUsed / 60).toLocaleString("de-DE", { maximumFractionDigits: 1 })} von ${(usage.includedMinutes / 60).toLocaleString("de-DE", { maximumFractionDigits: 1 })} h (${fmtPercent(usage.percent)}, ${word})`;
}

function render(doc, report, { brandName = "", branding = null, drawLogos = null } = {}) {
  const ctx = { title: "Monatsbericht", brandName, subtitle: report.customer.name, metaLine: report.monthLabel, branding, drawLogos };
  headerBand(doc, ctx);

  // Deckblatt: Kunde, Zeitraum, Ansprechpartner, Erstellungszeitpunkt.
  factRow(doc, "Kunde", report.customer.name);
  factRow(doc, "Ansprechpartner", report.customer.contactName || "-");
  factRow(doc, "Zeitraum", `${fmtDay(report.from)} - ${fmtDay(report.to)} (${report.monthLabel})`);
  factRow(doc, "Erstellt am", new Date(report.generatedAt).toLocaleString("de-DE"));

  // --- Kennzahlen ---------------------------------------------------------------------------------
  sectionTitle(doc, "Kennzahlen", ctx);
  const t = report.tickets;
  doc.font(FONT).fontSize(9).fillColor(TEXT);
  const lines = [
    `Tickets: ${t.new} neu, ${t.closed} gelöst, ${t.openNow} zurzeit offen (Stand: Berichtserstellung, kein Monatswert)`,
    `Reaktionszeit (bis zur ersten Antwort): Median ${fmtHoursOrNone(report.responseTime.medianHours)}, 90.-Perzentil ${fmtHoursOrNone(report.responseTime.p90Hours)} (${report.responseTime.count} im Monat gelöste Tickets mit Reaktion)`,
    `Lösungszeit: Median ${fmtHoursOrNone(report.resolutionTime.medianHours)}, 90.-Perzentil ${fmtHoursOrNone(report.resolutionTime.p90Hours)} (${report.resolutionTime.count} im Monat gelöste Tickets)`,
  ];
  for (const line of lines) {
    doc.text(winAnsi(line), MARGIN, doc.y, { width: 505 });
    doc.y += 3;
  }
  doc.y += 4;

  // SLA-Einhaltung je Frist — Wort statt Farbe (kein ✓/✕ im PDF, siehe Kopfkommentar).
  for (const [label, s] of [["Reaktion", report.sla.response], ["Lösung", report.sla.resolve]]) {
    const state = s.percent == null ? "keine entschiedene Frist im Monat" : s.percent >= 100 ? "erfüllt" : "teilweise verletzt";
    doc.font(FONT_BOLD).fontSize(9).text(winAnsi(`SLA ${label}: ${fmtPercent(s.percent)} (${state})`), MARGIN, doc.y, { width: 505 });
    doc.font(FONT).fontSize(8.5).fillColor(MUTED).text(
      winAnsi(`${s.met} erfüllt, ${s.missed} verletzt von ${s.decided} entschiedenen Fristen (noch laufende Fristen zaehlen nicht mit)`),
      MARGIN, doc.y, { width: 505 }
    );
    doc.fillColor(TEXT).y += 2;
  }

  // --- Verträge und Kontingent --------------------------------------------------------------------
  if (report.contracts.length) {
    sectionTitle(doc, "Verträge und Kontingent", ctx);
    const cCtx = { ...ctx, columns: CONTRACT_COLUMNS };
    tableHead(doc, CONTRACT_COLUMNS);
    for (const c of report.contracts) {
      ensureSpace(doc, 24, cCtx);
      tableRow(doc, {
        name: `${c.name}${c.active ? "" : " (inaktiv)"}`,
        kind: KIND_LABELS[c.kind] || c.kind,
        usage: quotaText(c.usageInMonth),
        amount: c.amountInMonth != null ? fmtEuro(c.amountInMonth) : "-",
        renewal: c.renewsAt ? `${fmtDay(c.renewsAt)} (${RENEWAL_WORDS[c.renewalState] || ""})` : "-",
      }, { columns: CONTRACT_COLUMNS });
    }
    doc.y += 4;
  }

  // --- Tätigkeiten je Zeitart (abrechenbar vs. nicht) ---------------------------------------------
  sectionTitle(doc, "Tätigkeiten je Zeitart", ctx);
  if (!report.activities.types.length) {
    doc.font(FONT).fontSize(9).fillColor(MUTED).text("Keine Tätigkeiten im Monat.", MARGIN, doc.y);
    doc.y += 12;
  } else {
    const typeCtx = { ...ctx, columns: ACTIVITY_COLUMNS };
    tableHead(doc, ACTIVITY_COLUMNS);
    for (const g of report.activities.types) {
      ensureSpace(doc, 20, typeCtx);
      tableRow(doc, { who: "", code: g.code, label: g.label, billing: billingWord(g.billable), minutes: String(g.minutes), billed: g.billable ? String(g.billedMinutes) : "-" }, { columns: ACTIVITY_COLUMNS });
    }
    ensureSpace(doc, 20, typeCtx);
    tableRow(doc, {
      who: "", code: "", label: "Summe", billing: "",
      minutes: String(report.activities.totals.minutes), billed: String(report.activities.totals.billedMinutes),
    }, { bold: true, color: MUTED, columns: ACTIVITY_COLUMNS });
    doc.y += 4;
    doc.font(FONT).fontSize(8.5).fillColor(MUTED).text(
      winAnsi(`davon abrechenbar: ${(report.activities.totals.billableMinutes / 60).toLocaleString("de-DE", { maximumFractionDigits: 1 })} h, ohne Berechnung: ${(report.activities.totals.nonBillableMinutes / 60).toLocaleString("de-DE", { maximumFractionDigits: 1 })} h`),
      MARGIN, doc.y, { width: 505 }
    );
    doc.y += 12;
  }

  // --- Tätigkeiten je Mitarbeiter und Zeitart ------------------------------------------------------
  sectionTitle(doc, "Tätigkeiten je Mitarbeiter und Zeitart", ctx);
  if (!report.activities.byUser.length) {
    doc.font(FONT).fontSize(9).fillColor(MUTED).text("Keine Tätigkeiten im Monat.", MARGIN, doc.y);
    doc.y += 12;
  } else {
    const empCtx = { ...ctx, columns: ACTIVITY_COLUMNS };
    tableHead(doc, ACTIVITY_COLUMNS);
    const typeLabel = new Map(report.activities.types.map((g) => [g.code, g]));
    for (const u of report.activities.byUser) {
      ensureSpace(doc, 20, empCtx);
      tableRow(doc, { who: u.authorName, code: "", label: "", billing: "", minutes: String(u.minutes), billed: String(u.billedMinutes) }, { bold: true, columns: ACTIVITY_COLUMNS });
      for (const code of Object.keys(u.types)) {
        const cell = u.types[code];
        const g = typeLabel.get(code);
        ensureSpace(doc, 18, empCtx);
        tableRow(doc, {
          who: "", code, label: g ? g.label : code, billing: g ? billingWord(g.billable) : "",
          minutes: String(cell.minutes), billed: g && g.billable ? String(cell.billedMinutes) : "-",
        }, { color: MUTED, columns: ACTIVITY_COLUMNS });
      }
    }
    doc.y += 4;
  }

  // --- Ticketliste ----------------------------------------------------------------------------------
  sectionTitle(doc, "Tickets im Monat", ctx);
  const withheld = report.tickets.withheld;
  if (!report.tickets.list.length && !(withheld && withheld.count)) {
    doc.font(FONT).fontSize(9).fillColor(MUTED).text("Keine Tickets im Monat.", MARGIN, doc.y);
    doc.y += 12;
  } else {
    const ticketCtx = { ...ctx, columns: TICKET_COLUMNS };
    tableHead(doc, TICKET_COLUMNS);
    for (const tk of report.tickets.list) {
      ensureSpace(doc, 24, ticketCtx);
      tableRow(doc, {
        number: `T-${tk.number}`, title: tk.title, category: tk.category || "-",
        priority: PRIORITY_LABELS[tk.priority] || tk.priority, status: STATUS_LABELS[tk.status] || tk.status,
        minutes: String(tk.minutes), billable: String(tk.billableMinutes),
      }, { columns: TICKET_COLUMNS });
    }
  }
  // Portal-Fassung: nicht einzeln aufgeführte Vorgänge als eine Sammelzeile (lib/monthly-report.js
  // portalVersion) -- die Minuten sind in den Summen oben enthalten.
  if (withheld && withheld.count) {
    ensureSpace(doc, 20, ctx);
    doc.font(FONT).fontSize(9).fillColor(MUTED).text(
      winAnsi(`${withheld.count} vertrauliche/interne ${withheld.count === 1 ? "Vorgang" : "Vorgänge"}, ${withheld.minutes} Min. (davon abrechenbar ${withheld.billableMinutes} Min.) -- nicht einzeln aufgeführt.`),
      MARGIN, doc.y + 4, { width: 505 }
    );
    doc.y += 12;
  }

  // Seitenzahlen über alle gepufferten Seiten (siehe lib/nachweis-pdf.js für die Begründung:
  // bufferPages muss beim Anlegen des Dokuments gesetzt sein).
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(FONT).fontSize(8).fillColor(MUTED).text(
      winAnsi(`Seite ${i + 1} von ${range.count}`),
      MARGIN, doc.page.height - MARGIN + 6,
      { width: doc.page.width - 2 * MARGIN, align: "right", lineBreak: false }
    );
    doc.page.margins.bottom = bottom;
  }
  doc.flushPages();
  return range.count;
}

module.exports = { render };
