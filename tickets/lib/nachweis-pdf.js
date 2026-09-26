// Leistungsnachweis als PDF und als Rechnungsexport (CSV).
//
// Schrift: die eingebauten Kerne Helvetica/Helvetica-Bold, genau wie labels/lib/pdfRender.js,
// know und doku es tun. Nachgesehen: im ganzen Stack liegt KEINE DejaVu-Datei, und es wird auch
// keine registriert — pdfkit kodiert die Kernschriften als WinAnsi, und WinAnsi enthält ä ö ü ß
// und das €-Zeichen. Eine mitgelieferte TTF wäre nur nötig, wenn Zeichen außerhalb von Latin-1
// vorkämen (Kyrillisch, „—" …); deshalb ersetzt escapeWinAnsi() die wenigen Typografiezeichen,
// die im Text auftauchen können, durch ihre ASCII-Entsprechung, statt eine Schrift mitzuschleppen.
//
// Geschrieben wird immer in ein vom Aufrufer erzeugtes PDFDocument ({ bufferPages: true }) — so
// kann der Test das Dokument in einen Puffer laufen lassen, ohne eine Datei anzufassen.
const { groupByActivity, csvCell, kmCell, addKm, qtyText } = require("./report");
const PRICING = require("./pricing");

const MARGIN = 45;
const FONT = "Helvetica";
const FONT_BOLD = "Helvetica-Bold";
const TEXT = "#171b20";
const MUTED = "#5b6167";
const LINE = "#c9ced4";

// Zeichen, die WinAnsi nicht kennt und die in Titeln/Beschreibungen realistisch vorkommen.
const REPLACEMENTS = [
  [/[‐-―]/g, "-"],
  [/[‘’‚‹›]/g, "'"],
  [/[“”„]/g, '"'],
  [/…/g, "..."],
  [/ /g, " "],
  [/[−]/g, "-"],
];

function winAnsi(value) {
  let s = String(value == null ? "" : value);
  for (const [re, to] of REPLACEMENTS) s = s.replace(re, to);
  // Was danach noch außerhalb von Latin-1 liegt, würde pdfkit als "?" setzen — wir tun es selbst,
  // damit das Ergebnis vorhersagbar ist.
  return s.replace(/[^\u0000-ÿ€]/g, "?");
}

function fmtDay(iso) {
  if (!iso || typeof iso !== "string" || iso.length < 10) return "";
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

function fmtHours(minutes) {
  return (minutes / 60).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtEuro(amount) {
  return amount == null ? "" : amount.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " EUR";
}

// Spaltenraster der Leistungstabelle (Summe = nutzbare Breite bei A4 hoch und MARGIN).
// Gruppiert wird nach Zeitart; je Tätigkeit stehen erfasste und abgerechnete Dauer (nach Takt und
// Faktor der Zeitart) nebeneinander, damit der Kunde die Rundung nachvollziehen kann.
const COLUMNS = [
  { key: "date", label: "Datum", width: 54 },
  { key: "ticket", label: "Ticket", width: 46 },
  { key: "who", label: "Mitarbeiter", width: 80 },
  { key: "what", label: "Leistung", width: 205 },
  { key: "minutes", label: "Erfasst (Min.)", width: 56, align: "right" },
  { key: "billed", label: "Abgerechnet (Min.)", width: 64, align: "right" },
];

const LOCATION_WORDS = { remote: "remote", vor_ort: "vor Ort" };

// Zweite Zeile der Leistungszelle: Betrifft, Ort und Uhrzeit — nur was es gibt.
function entryMeta(entry) {
  const parts = [];
  if (entry.subjectName) parts.push(`Betrifft: ${entry.subjectName}`);
  if (entry.location) parts.push(LOCATION_WORDS[entry.location] || entry.location);
  if (entry.startedAt && entry.endedAt) parts.push(`${entry.startedAt}-${entry.endedAt}`);
  if (entry.km) parts.push(`${kmCell(entry.km)} km`);
  return parts.join(" - ");
}

// `columns` ist austauschbar (Standard: die Leistungstabelle COLUMNS) — die Materialtabelle weiter
// unten hat ein eigenes, schmaleres Raster und nutzt dieselbe Zeichenfunktion.
function tableRow(doc, values, { bold = false, color = TEXT, columns = COLUMNS } = {}) {
  const y = doc.y;
  doc.font(bold ? FONT_BOLD : FONT).fontSize(8.5).fillColor(color);
  // Erst alle Zellen messen, dann schreiben: die Zeilenhöhe ist die der höchsten Zelle, und die
  // steht erst fest, wenn jede gemessen ist.
  const cells = columns.map((col) => ({ col, text: winAnsi(values[col.key]), options: { width: col.width - 6, align: col.align || "left" } }));
  const maxHeight = cells.reduce((high, c) => Math.max(high, doc.heightOfString(c.text, c.options)), 0);
  let x = MARGIN;
  for (const c of cells) {
    doc.text(c.text, x, y, c.options);
    x += c.col.width;
  }
  doc.y = y + maxHeight + 3;
  return maxHeight;
}

// Kopfband mit Logos (IT-Betrieb links, Kunde rechts, siehe lib/stack-branding.js), Titel,
// Markenname, einer fett hervorgehobenen Unterzeile (Kunde) und einer gedämpften Metazeile
// (Zeitraum). Gemeinsamer Baustein für alle PDF-Berichte des Service Desk (Leistungsnachweis,
// Monatsbericht — lib/monthly-report-pdf.js) statt eigener Kopien je Bericht.
function headerBand(doc, { title = "Leistungsnachweis", brandName, subtitle, metaLine, continued, branding, drawLogos }) {
  let top = MARGIN;
  if (branding && drawLogos && (branding.company || branding.customer)) {
    drawLogos(doc, branding, { x: MARGIN, y: MARGIN - 6, width: doc.page.width - MARGIN * 2, height: 42 });
    top += 46;
  }
  doc.font(FONT_BOLD).fontSize(15).fillColor(TEXT).text(winAnsi(`${title}${continued ? " (Fortsetzung)" : ""}`), MARGIN, top);
  doc.font(FONT).fontSize(9).fillColor(MUTED);
  doc.text(winAnsi(brandName || ""), MARGIN, doc.y + 2);
  if (subtitle) doc.font(FONT_BOLD).fontSize(11).fillColor(TEXT).text(winAnsi(subtitle), MARGIN, doc.y + 6);
  if (metaLine) doc.font(FONT).fontSize(9).fillColor(MUTED).text(winAnsi(metaLine), MARGIN, doc.y + 2);
  doc.moveTo(MARGIN, doc.y + 8).lineTo(doc.page.width - MARGIN, doc.y + 8).strokeColor(LINE).lineWidth(0.8).stroke();
  doc.y += 16;
}

function tableHead(doc, columns = COLUMNS) {
  const values = Object.fromEntries(columns.map((c) => [c.key, c.label]));
  tableRow(doc, values, { bold: true, color: MUTED, columns });
  doc.moveTo(MARGIN, doc.y - 1).lineTo(doc.page.width - MARGIN, doc.y - 1).strokeColor(LINE).lineWidth(0.5).stroke();
  doc.y += 3;
}

// Reicht der Platz noch für `needed` Punkt? Sonst neue Seite mit Kopf und Tabellenkopf. `ctx.columns`
// sagt, welches Spaltenraster der (neue) Tabellenkopf braucht — fehlt es, gilt COLUMNS.
function ensureSpace(doc, needed, ctx) {
  if (doc.y + needed < doc.page.height - MARGIN - 26) return;
  doc.addPage();
  headerBand(doc, { ...ctx, continued: true });
  tableHead(doc, ctx.columns);
}

// Eigenes, schmaleres Spaltenraster für die Materialtabelle (Karte „Materialien" — eigener
// Abschnitt, nicht in die Leistungstabelle gemischt).
const MATERIAL_COLUMNS = [
  { key: "date", label: "Datum", width: 54 },
  { key: "ticket", label: "Ticket", width: 46 },
  { key: "what", label: "Material", width: 219 },
  { key: "qty", label: "Menge", width: 46, align: "right" },
  { key: "price", label: "Einzelpreis", width: 66, align: "right" },
  { key: "sum", label: "Summe", width: 74, align: "right" },
];

function materialsSection(doc, report, ctx) {
  const materials = report.materials || [];
  if (!materials.length) return;
  const matCtx = { ...ctx, columns: MATERIAL_COLUMNS };
  ensureSpace(doc, 60, matCtx);
  doc.y += 8;
  doc.font(FONT_BOLD).fontSize(11).fillColor(TEXT).text("Materialien", MARGIN, doc.y);
  doc.y += 6;
  tableHead(doc, MATERIAL_COLUMNS);
  for (const m of materials) {
    ensureSpace(doc, 24, matCtx);
    tableRow(doc, {
      date: fmtDay(m.usedOn),
      ticket: `T-${m.ticketNumber}`,
      what: `${m.name}${m.articleNo ? ` (Art.-Nr. ${m.articleNo})` : ""}${m.serialNo ? `\nSeriennr. ${m.serialNo}` : ""}`,
      qty: `${qtyText(m.quantity)} ${m.unit}`,
      price: m.unitPriceCents != null ? fmtEuro(m.unitPriceCents / 100) : "offen",
      sum: m.totalCents != null ? fmtEuro(m.totalCents / 100) : "-",
    }, { columns: MATERIAL_COLUMNS });
  }
  ensureSpace(doc, 20, matCtx);
  tableRow(doc, { date: "", ticket: "", what: "Summe Material", qty: "", price: "", sum: fmtEuro((report.materialsTotalCents || 0) / 100) }, { bold: true, color: MUTED, columns: MATERIAL_COLUMNS });
  doc.y += 4;
}

function render(doc, report, { brandName = "", branding = null, drawLogos = null } = {}) {
  const period = `${fmtDay(report.from)} - ${fmtDay(report.to)}`;
  const ctx = { title: "Leistungsnachweis", brandName, subtitle: report.customer.name, metaLine: `Zeitraum ${period}`, report, period, branding, drawLogos };
  headerBand(doc, ctx);

  // Kopfdaten als Wortpaare, nicht als Tabelle: es sind vier Zeilen und sie sollen sich lesen.
  doc.font(FONT).fontSize(9).fillColor(TEXT);
  const facts = [
    ["Kunde", report.customer.name],
    ["Ansprechpartner", report.customer.contactName || "-"],
    ["Zeitraum", period],
    ["Erstellt am", new Date(report.generatedAt || Date.now()).toLocaleString("de-DE")],
  ];
  for (const [label, value] of facts) {
    const y = doc.y;
    doc.font(FONT_BOLD).text(winAnsi(label), MARGIN, y, { width: 100 });
    doc.font(FONT).text(winAnsi(value), MARGIN + 100, y, { width: 340 });
    doc.y = Math.max(doc.y, y + 12);
  }
  doc.y += 8;

  doc.font(FONT_BOLD).fontSize(11).fillColor(TEXT).text("Leistungen je Zeitart", MARGIN, doc.y);
  doc.y += 6;
  tableHead(doc);

  const groups = report.activityTypes || groupByActivity(report);
  if (groups.length === 0) {
    doc.font(FONT).fontSize(9).fillColor(MUTED).text("Keine Taetigkeiten im Zeitraum.", MARGIN, doc.y);
    doc.y += 14;
  }
  for (const group of groups) {
    ensureSpace(doc, 40, ctx);
    // Kopf der Gruppe: Kürzel und Bezeichnung, dazu das Wort, wie sie abgerechnet wird.
    tableRow(doc, { date: group.code, ticket: "", who: "", what: `${group.label} (${group.billable ? "abrechenbar" : "ohne Berechnung"})`, minutes: "", billed: "" }, { bold: true });
    for (const entry of group.entries) {
      ensureSpace(doc, 24, ctx);
      const meta = entryMeta(entry);
      tableRow(doc, {
        date: fmtDay(entry.workedOn),
        ticket: `T-${entry.ticketNumber}`,
        who: entry.authorName || entry.author,
        what: `${entry.description || "-"}${meta ? `\n${meta}` : ""}`,
        minutes: String(entry.minutes),
        billed: group.billable ? String(entry.billedMinutes) : "ohne Berechnung",
      });
    }
    tableRow(doc, {
      date: "", ticket: "", who: "", what: `Summe ${group.code}`,
      minutes: String(group.minutes),
      billed: group.billable ? String(group.billedMinutes) : "-",
    }, { bold: true, color: MUTED });
    doc.y += 4;
  }

  // Summen: immer mit Wort daneben, nie nur eine Zahl in einer Zelle.
  ensureSpace(doc, 80, ctx);
  doc.moveTo(MARGIN, doc.y + 2).lineTo(doc.page.width - MARGIN, doc.y + 2).strokeColor(LINE).lineWidth(0.8).stroke();
  doc.y += 8;
  doc.font(FONT_BOLD).fontSize(10).fillColor(TEXT);
  const billedTotal = report.totals.billedMinutes != null ? report.totals.billedMinutes : report.totals.billableMinutes;
  const sums = [
    ["Summe erfasst", `${report.totals.minutes} Minuten (${fmtHours(report.totals.minutes)} Stunden)`],
    ["davon abrechenbar (erfasst)", `${report.totals.billableMinutes} Minuten (${fmtHours(report.totals.billableMinutes)} Stunden)`],
    ["abgerechnet (Takt und Faktor)", `${billedTotal} Minuten (${fmtHours(billedTotal)} Stunden)`],
    ["ohne Berechnung", `${report.totals.nonBillableMinutes} Minuten (${fmtHours(report.totals.nonBillableMinutes)} Stunden)`],
    ["Einzelnachweise", `${report.totals.entries} Taetigkeit(en)`],
  ];
  if (report.totals.km) sums.push(["Kilometer (Reisezeit)", `${kmCell(report.totals.km)} km`]);
  for (const [label, value] of sums) {
    const y = doc.y;
    doc.font(FONT_BOLD).fontSize(9).text(winAnsi(label), MARGIN, y, { width: 180 });
    doc.font(FONT).fontSize(9).text(winAnsi(value), MARGIN + 180, y, { width: 300 });
    doc.y = Math.max(doc.y, y + 13);
  }

  materialsSection(doc, report, ctx);

  if (report.contracts && report.contracts.length) {
    ensureSpace(doc, 60, ctx);
    doc.y += 8;
    doc.font(FONT_BOLD).fontSize(11).text("Vertraege und Kontingent", MARGIN, doc.y);
    doc.y += 6;
    for (const c of report.contracts) {
      ensureSpace(doc, 24, ctx);
      const y = doc.y;
      doc.font(FONT_BOLD).fontSize(9).fillColor(TEXT).text(winAnsi(c.name), MARGIN, y, { width: 170 });
      const parts = [`${c.billedMinutesInRange != null ? c.billedMinutesInRange : c.billableMinutesInRange} Minuten abgerechnet im Zeitraum`];
      if (c.hourlyRate) parts.push(`Stundensatz ${fmtEuro(c.hourlyRate)}`);
      if (c.amountInRange != null) parts.push(`Betrag ${fmtEuro(c.amountInRange)}`);
      const feeCents = (report.fees || []).filter((f) => f.contractId === c.id).reduce((s, f) => s + f.amountCents, 0);
      if (feeCents) parts.push(`Pauschale ${fmtEuro(feeCents / 100)}`);
      const over = (report.overage || []).filter((o) => o.contractId === c.id);
      const overMinutes = over.reduce((s, o) => s + o.overMinutes, 0);
      if (overMinutes) {
        const overCents = over.reduce((s, o) => s + (o.amountCents || 0), 0);
        parts.push(`Mehrstunden ${fmtHours(overMinutes)} h${overCents ? ` = ${fmtEuro(overCents / 100)}` : " (Satz offen)"}`);
      }
      if (!c.active) parts.push("inaktiv");
      doc.font(FONT).fontSize(9).fillColor(MUTED).text(winAnsi(parts.join(" - ")), MARGIN + 170, y, { width: 330 });
      doc.y = Math.max(doc.y, y + 13);
    }
  }

  // Seitenzahlen ganz zum Schluss über alle gepufferten Seiten: erst jetzt steht fest, wie viele
  // es sind. Der Aufrufer muss das Dokument mit { bufferPages: true } erzeugt haben.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    // Die Fußzeile liegt im unteren Rand — ohne diese Freigabe legt pdfkit dafür eine leere
    // Folgeseite an (gefunden am Einsatzprotokoll, lib/protocol-pdf.js).
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(FONT).fontSize(8).fillColor(MUTED).text(
      winAnsi(`Seite ${i + 1} von ${range.count}`),
      MARGIN,
      doc.page.height - MARGIN + 6,
      { width: doc.page.width - 2 * MARGIN, align: "right", lineBreak: false }
    );
    doc.page.margins.bottom = bottom;
  }
  doc.flushPages();
  return range.count;
}

// --- Rechnungsexport ----------------------------------------------------------------------------
// Eine Zeile je Tätigkeit, gruppiert nach Zeitart, mit Sammelzeile je Zeitart. Abgerechnet wird
// die Dauer nach Takt und Faktor der Zeitart, zum Stundensatz des Vertrags, an dem die Tätigkeit
// hängt. Nicht abrechenbare Zeitarten stehen mit Betrag 0 und „ohne Berechnung" drin statt zu
// fehlen — der Rechnungssteller soll sehen, was nicht berechnet wird, und nicht raten, warum
// Minuten fehlen. Sie zählen nicht in die Rechnungssumme.
// Zellen über csvCell aus lib/report.js — inklusive Schutz gegen CSV-Formelinjektion.

// „Kilometer" und „Typ" stehen am Ende, damit ein bestehender Rechnungsimport beim Kunden nicht
// plötzlich in der falschen Spalte landet. „Typ" kennzeichnet Material- gegenüber Tätigkeitszeilen;
// für Materialzeilen tragen „Stundensatz" und „Betrag" den Einzelpreis je Einheit und die
// Zeilensumme — dieselben Spalten, nur anders belegt.
const INVOICE_HEADER = ["Zeitart", "Vertrag", "Ticket", "Datum", "Beschreibung", "Betrifft", "Ort", "Minuten erfasst", "Minuten abgerechnet", "Stunden abgerechnet", "Stundensatz", "Betrag", "Kilometer", "Typ"];

function num(value, digits) {
  return value.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// Leere Zelle statt „0,00", wenn es gar keinen Wert gibt — eine 0 läse sich wie ein Nulltarif.
function optNum(value, digits) {
  return value == null ? "" : num(value, digits);
}

// Preis einer Position über lib/pricing.js (dieselbe Regel wie Abrechnungslauf und Monatsbericht):
// nicht abrechenbar ist ausdrücklich 0 und nicht „nichts"; Stundenpaket und Flatrate sind „im
// Vertrag enthalten" (0 — sonst Doppelabrechnung, Tiefe-Audit A3); abrechenbar ohne Stundensatz
// bleibt offen (null), damit der Rechnungssteller es selbst einsetzt. Gerechnet wird in Cent.
function invoicePositions(report) {
  const contractsById = new Map((report.contracts || []).map((c) => [c.id, c]));
  const groups = [];
  for (const g of report.activityTypes || groupByActivity(report)) {
    const group = { code: g.code, label: g.label, billable: g.billable, positions: [], minutes: 0, billedMinutes: 0, amount: 0, amountCents: 0, km: 0 };
    const rates = new Set();
    for (const entry of g.entries) {
      const contract = entry.contractId != null ? contractsById.get(entry.contractId) : null;
      const billed = g.billable ? entry.billedMinutes : 0;
      const price = PRICING.timeAmount(contract, billed, g.billable);
      const hours = billed / 60;
      group.positions.push({
        activityType: g.code,
        contractId: contract ? contract.id : null,
        contractName: contract ? contract.name : "ohne Vertrag",
        ticketNumber: entry.ticketNumber,
        workedOn: entry.workedOn,
        description: entry.description || entry.ticketTitle || "",
        subjectName: entry.subjectName || "",
        location: entry.location || "",
        minutes: entry.minutes,
        billedMinutes: billed,
        hours: Math.round(hours * 100) / 100,
        rateCents: price.rateCents,
        hourlyRate: PRICING.euro(price.rateCents),
        amountCents: price.amountCents,
        amount: PRICING.euro(price.amountCents),
        billable: g.billable,
        included: price.mode === "enthalten",
        km: entry.km != null ? entry.km : null,
      });
      if (price.rateCents) rates.add(price.rateCents);
      group.minutes += entry.minutes;
      group.billedMinutes += billed;
      group.km = addKm(group.km, entry.km);
      if (price.amountCents) group.amountCents += price.amountCents;
    }
    group.amount = group.amountCents / 100;
    // Einheitlicher Satz der Gruppe, wenn alle Positionen denselben haben — sonst leer.
    const rateCents = rates.size === 1 ? [...rates][0] : null;
    group.rateCents = rateCents;
    group.hourlyRate = PRICING.euro(rateCents);
    groups.push(group);
  }
  return groups;
}

function euroCell(cents) {
  return cents == null ? "" : num(cents / 100, 2);
}

function invoiceCsv(report) {
  const lines = [INVOICE_HEADER.join(";")];
  const addLine = (values) => lines.push(values.map(csvCell).join(";"));
  let grandCents = 0;
  let billedTotal = 0;
  let kmTotal = 0;
  for (const group of invoicePositions(report)) {
    for (const p of group.positions) {
      addLine([
        group.code,
        p.contractName,
        `T-${p.ticketNumber}`,
        fmtDay(p.workedOn),
        p.description + (!p.billable ? " (ohne Berechnung)" : p.included ? " (im Vertrag enthalten)" : ""),
        p.subjectName,
        LOCATION_WORDS[p.location] || p.location,
        p.minutes,
        p.billedMinutes,
        num(p.hours, 2),
        euroCell(p.rateCents),
        euroCell(p.amountCents),
        kmCell(p.km),
        "taetigkeit",
      ]);
    }
    addLine([
      group.code,
      "Sammelzeile",
      "",
      "",
      `${group.label}: ${group.positions.length} Position(en)${group.billable ? "" : ", ohne Berechnung"}`,
      "",
      "",
      group.minutes,
      group.billedMinutes,
      num(group.billedMinutes / 60, 2),
      euroCell(group.rateCents),
      num(group.amountCents / 100, 2),
      kmCell(group.km),
      "taetigkeit",
    ]);
    grandCents += group.amountCents;
    billedTotal += group.billedMinutes;
    kmTotal = addKm(kmTotal, group.km);
  }

  // Vertragspositionen (Paket 3): Pauschale je Periode und Mehrstunden über dem Kontingent. Nur im
  // Nachweis eines Kunden, nicht eines einzelnen Tickets (lib/report.js).
  for (const f of report.fees || []) {
    addLine(["PAUSCHALE", f.contractName, "", fmtDay(f.window.start), `Pauschale ${periodText(f.window)}`, "", "", "", "", "", euroCell(f.amountCents), euroCell(f.amountCents), "", "pauschale"]);
    grandCents += f.amountCents;
  }
  for (const o of report.overage || []) {
    addLine([
      "MEHRSTUNDEN", o.contractName, "", fmtDay(o.window.start), `Mehrstunden über dem Kontingent ${periodText(o.window)}`, "", "",
      o.overMinutes, o.overMinutes, num(o.overMinutes / 60, 2), euroCell(o.rateCents), euroCell(o.amountCents), "", "mehrstunden",
    ]);
    if (o.amountCents) grandCents += o.amountCents;
  }

  // Materialien: eigene Zeilen, Kennzeichnung über die Typ-Spalte. Fließen mit in „Gesamt" ein —
  // eine Rechnung soll die tatsächliche Summe zeigen, nicht nur die abgerechnete Zeit.
  const materials = report.materials || [];
  let materialCents = 0;
  for (const m of materials) {
    if (m.totalCents != null) materialCents += m.totalCents;
    addLine([
      "MATERIAL",
      "",
      `T-${m.ticketNumber}`,
      fmtDay(m.usedOn),
      `${qtyText(m.quantity)} ${m.unit} ${m.name}${m.articleNo ? ` (Art.-Nr. ${m.articleNo})` : ""}`,
      m.serialNo || "",
      "",
      "",
      "",
      "",
      euroCell(m.unitPriceCents),
      euroCell(m.totalCents),
      "",
      "material",
    ]);
  }
  if (materials.length) {
    addLine(["MATERIAL", "Sammelzeile", "", "", `Material: ${materials.length} Position(en)`, "", "", "", "", "", "", num(materialCents / 100, 2), "", "material"]);
    grandCents += materialCents;
  }

  addLine(["Gesamt", "", "", "", "", "", "", report.totals.minutes, billedTotal, num(billedTotal / 60, 2), "", num(grandCents / 100, 2), kmCell(kmTotal), ""]);
  return "﻿" + lines.join("\r\n") + "\r\n";
}

// „01.03.2026–31.03.2026" für ein Periodenfenster (Ende exklusiv), „ab 01.03.2026" ohne Ende.
function periodText(window) {
  if (!window.end) return `ab ${fmtDay(window.start)}`;
  return `${fmtDay(window.start)}–${fmtDay(PRICING.lastDay(window))}`;
}

module.exports = {
  render, invoiceCsv, invoicePositions, winAnsi, INVOICE_HEADER, COLUMNS, MATERIAL_COLUMNS, entryMeta,
  // Gemeinsame PDF-Bausteine (Kopfband, Tabellenzeichnung, Farben) — wiederverwendet von
  // lib/monthly-report-pdf.js, statt sie dort ein zweites Mal zu bauen.
  headerBand, tableHead, tableRow, ensureSpace, fmtDay, fmtHours, fmtEuro,
  MARGIN, FONT, FONT_BOLD, TEXT, MUTED, LINE,
};
