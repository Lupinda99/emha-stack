// Abrechnungsbeleg eines festgeschriebenen Laufs als PDF — gerendert ausschließlich aus dem
// Snapshot (lib/billing.js), damit derselbe Lauf immer dasselbe Dokument ergibt. Kein
// Rechnungsdokument: die Rechnungsnummer vergibt weiter das Buchhaltungssystem (GoBD); der Beleg
// ist die prüfbare Grundlage dafür. Bausteine (Kopfband, Tabelle, Seitenzahlen) aus nachweis-pdf.
"use strict";
const N = require("./nachweis-pdf");

const COLUMNS = [
  { key: "pos", label: "Pos.", width: 28, align: "right" },
  { key: "day", label: "Datum", width: 54 },
  { key: "text", label: "Leistung", width: 222 },
  { key: "qty", label: "Menge", width: 52, align: "right" },
  { key: "unit", label: "Einheit", width: 40 },
  { key: "price", label: "Einzelpreis", width: 54, align: "right" },
  { key: "amount", label: "Betrag", width: 55, align: "right" },
];

function euro(cents) {
  return cents == null ? "offen" : `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
}
function qty(milli) {
  return (milli / 1000).toLocaleString("de-DE", { minimumFractionDigits: 0, maximumFractionDigits: 3 });
}

function render(doc, snap, { brandName = "", branding = null, drawLogos = null, status = "festgeschrieben", cancelReason = null, headerText = "", footerText = "" } = {}) {
  const period = `${N.fmtDay(snap.periodFrom)} - ${N.fmtDay(snap.periodTo)}`;
  const ctx = { title: `Abrechnung ${snap.runNo}`, brandName, subtitle: snap.customer.name, metaLine: `Leistungszeitraum ${period}`, columns: COLUMNS, branding, drawLogos };
  N.headerBand(doc, ctx);
  const facts = [
    ["Kunde", `${snap.customer.name}${snap.customer.number ? ` (Kundennr. ${snap.customer.number})` : ""}`],
    ["Leistungszeitraum", period],
    ...(snap.vat && snap.vat.vatId ? [["USt-ID Kunde", snap.vat.vatId]] : []),
    ["Festgeschrieben", `${new Date(snap.finalizedAt).toLocaleString("de-DE")}${snap.finalizedBy ? ` von ${snap.finalizedBy}` : ""}`],
    ["Status", status === "storniert" ? `STORNIERT${cancelReason ? ` - ${cancelReason}` : ""}` : status === "uebertragen" ? "übertragen" : "festgeschrieben"],
  ];
  for (const [label, value] of facts) {
    const y = doc.y;
    doc.font(N.FONT_BOLD).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(label), N.MARGIN, y, { width: 110 });
    doc.font(N.FONT).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(value), N.MARGIN + 110, y, { width: 390 });
    doc.y = Math.max(doc.y, y + 13);
  }
  if (headerText) {
    doc.y += 4;
    doc.font(N.FONT).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(headerText), N.MARGIN, doc.y, { width: doc.page.width - 2 * N.MARGIN });
  }
  doc.y += 8;
  N.tableHead(doc, COLUMNS);
  for (const it of snap.items) {
    N.ensureSpace(doc, 26, ctx);
    N.tableRow(doc, {
      pos: String(it.position), day: N.fmtDay(it.day), text: `${it.text}${it.mode === "enthalten" ? " (im Vertrag enthalten)" : ""}`,
      qty: qty(it.qtyMilli), unit: it.unit, price: it.unitPriceCents == null ? "offen" : euro(it.unitPriceCents).replace(" EUR", ""), amount: euro(it.amountCents),
    }, { columns: COLUMNS });
  }
  N.ensureSpace(doc, 90, ctx);
  doc.y += 6;
  doc.moveTo(N.MARGIN, doc.y).lineTo(doc.page.width - N.MARGIN, doc.y).strokeColor(N.LINE).lineWidth(0.5).stroke();
  doc.y += 6;
  const sums = [["Summe netto", euro(snap.totals.netCents)]];
  for (const t of snap.totals.taxes) sums.push([`USt ${(t.rateBp / 100).toLocaleString("de-DE")} % auf ${euro(t.netCents)}`, euro(t.taxCents)]);
  sums.push(["Summe brutto", euro(snap.totals.grossCents)]);
  for (const [label, value] of sums) {
    const y = doc.y;
    doc.font(N.FONT_BOLD).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(label), N.MARGIN + 220, y, { width: 200 });
    doc.font(N.FONT).fontSize(9).text(N.winAnsi(value), N.MARGIN + 420, y, { width: 85, align: "right" });
    doc.y = Math.max(doc.y, y + 13);
  }
  doc.y += 10;
  // Steuerfall (R-C1): Pflichthinweis bei 0 % (Reverse Charge bzw. nicht steuerbar).
  if (snap.vat && snap.vat.note) {
    doc.font(N.FONT_BOLD).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(snap.vat.note), N.MARGIN, doc.y, { width: doc.page.width - 2 * N.MARGIN });
    doc.y += 6;
  }
  if (footerText) {
    doc.font(N.FONT).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(footerText), N.MARGIN, doc.y, { width: doc.page.width - 2 * N.MARGIN });
    doc.y += 6;
  }
  doc.font(N.FONT).fontSize(7.5).fillColor(N.MUTED).text(
    N.winAnsi("Abrechnungsgrundlage, keine Rechnung. Die Rechnung mit Rechnungsnummer stellt das Buchhaltungssystem aus."),
    N.MARGIN, doc.y, { width: doc.page.width - 2 * N.MARGIN }
  );

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(N.FONT).fontSize(8).fillColor(N.MUTED).text(N.winAnsi(`${snap.runNo} - Seite ${i + 1} von ${range.count}`), N.MARGIN, doc.page.height - N.MARGIN + 6, { width: doc.page.width - 2 * N.MARGIN, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.flushPages();
  return range.count;
}

module.exports = { render, COLUMNS };
