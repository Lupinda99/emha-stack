// Angebot als PDF im Firmen-Layout — gleiche Bausteine wie der Abrechnungsbeleg (lib/billing-pdf.js,
// lib/nachweis-pdf.js): Kopfband mit Logos, Kernschrift Helvetica, WinAnsi-Ersatz, Seitenzahlen.
//
// Gerendert wird ausschließlich aus dem Stand der Version (Positionen, Texte) und dem Firmenstand, der
// beim Versand festgeschrieben wurde (company_json) — nie aus späteren Änderungen. Ein Entwurf wird
// mit Hinweis „ENTWURF“ gerendert (Vorschau).
"use strict";
const N = require("./nachweis-pdf");
const Q = require("./quotes");

const COLUMNS = [
  { key: "pos", label: "Pos.", width: 26, align: "right" },
  { key: "text", label: "Bezeichnung", width: 226 },
  { key: "qty", label: "Menge", width: 44, align: "right" },
  { key: "unit", label: "Einheit", width: 40 },
  { key: "price", label: "Einzelpreis", width: 62, align: "right" },
  { key: "disc", label: "Rabatt", width: 40, align: "right" },
  { key: "amount", label: "Betrag netto", width: 67, align: "right" },
];

function euroText(cents) {
  return Q.euro(cents).replace("€", "EUR");
}
function percent(bp) {
  return `${(bp / 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`;
}

function paragraph(doc, text, { color = N.TEXT, size = 9, gap = 6 } = {}) {
  if (!text) return;
  doc.font(N.FONT).fontSize(size).fillColor(color).text(N.winAnsi(text), N.MARGIN, doc.y, { width: doc.page.width - 2 * N.MARGIN });
  doc.y += gap;
}

// quote: { number, version (Zeile aus quote_versions als versionOut), customerName, status, createdAt }
// company: Firmenstand (name, street, zip, city, phone, email, website, vatId) oder {}.
function render(doc, quote, { company = {}, brandName = "", branding = null, drawLogos = null, draft = false, customerNumber = null } = {}) {
  const v = quote.version;
  const issued = draft ? Q.dayIso() : Q.dayIso(v.lockedAt || Date.now());
  const sender = [company.name || brandName, [company.street, [company.zip, company.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(" - ");
  const ctx = {
    title: `Angebot ${quote.number}`, brandName: company.name || brandName, subtitle: quote.customerName,
    metaLine: `${draft ? "ENTWURF - noch nicht versendet - " : ""}Version ${v.version} - ${Q.fmtDay(issued)}${v.validUntil ? ` - gültig bis ${Q.fmtDay(v.validUntil)}` : ""}`,
    columns: COLUMNS, branding, drawLogos,
  };
  N.headerBand(doc, ctx);
  if (sender) paragraph(doc, sender, { color: N.MUTED, size: 8, gap: 4 });

  const facts = [
    ["Angebot", `${quote.number} (Version ${v.version})`],
    ["Kunde", `${quote.customerName}${customerNumber ? ` (Kundennr. ${customerNumber})` : ""}`],
    ...(v.contactName ? [["Ansprechpartner", v.contactName]] : []),
    ["Betreff", v.subject || "-"],
    ["Angebotsdatum", Q.fmtDay(issued)],
    ["Gültig bis", v.validUntil ? Q.fmtDay(v.validUntil) : "-"],
  ];
  for (const [label, value] of facts) {
    const y = doc.y;
    doc.font(N.FONT_BOLD).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(label), N.MARGIN, y, { width: 110 });
    doc.font(N.FONT).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(value), N.MARGIN + 110, y, { width: 390 });
    doc.y = Math.max(doc.y, y + 13);
  }
  doc.y += 6;
  if (v.contactName) paragraph(doc, `Guten Tag ${v.contactName},`, { gap: 4 });
  paragraph(doc, v.introText, { gap: 8 });

  N.tableHead(doc, COLUMNS);
  for (const it of v.items) {
    N.ensureSpace(doc, 34, ctx);
    const text = [it.name, it.articleNo ? `Art.-Nr. ${it.articleNo}` : "", it.description, it.optional ? "Optionale Position (nicht in der Summe enthalten)" : ""].filter(Boolean).join("\n");
    N.tableRow(doc, {
      pos: String(it.position), text, qty: Q.qtyText(it.quantity), unit: it.unit, price: Q.euro(it.unitPriceCents).replace(" €", ""),
      disc: it.discountBp ? percent(it.discountBp) : "", amount: it.optional ? `(${Q.euro(it.lineNetCents).replace(" €", "")})` : Q.euro(it.lineNetCents).replace(" €", ""),
    }, { columns: COLUMNS });
  }

  N.ensureSpace(doc, 110, ctx);
  doc.y += 6;
  doc.moveTo(N.MARGIN, doc.y).lineTo(doc.page.width - N.MARGIN, doc.y).strokeColor(N.LINE).lineWidth(0.5).stroke();
  doc.y += 6;
  const t = v.totals;
  const sums = [["Summe netto", euroText(t.netCents)]];
  for (const tl of t.taxLines) sums.push([`zzgl. USt ${percent(tl.rateBp)} auf ${euroText(tl.netCents)}`, euroText(tl.taxCents)]);
  sums.push(["Gesamtsumme brutto", euroText(t.grossCents)]);
  sums.forEach(([label, value], i) => {
    const y = doc.y;
    const bold = i === sums.length - 1;
    doc.font(bold ? N.FONT_BOLD : N.FONT).fontSize(9).fillColor(N.TEXT).text(N.winAnsi(label), N.MARGIN + 190, y, { width: 230 });
    doc.font(bold ? N.FONT_BOLD : N.FONT).text(N.winAnsi(value), N.MARGIN + 420, y, { width: 85, align: "right" });
    doc.y = Math.max(doc.y, y + 13);
  });
  if (t.optionalNetCents > 0) {
    doc.y += 2;
    paragraph(doc, `Nicht enthalten: optionale Positionen im Wert von ${euroText(t.optionalNetCents)} netto.`, { color: N.MUTED, size: 8.5, gap: 4 });
  }
  doc.y += 8;
  paragraph(doc, v.closingText, { gap: 6 });
  if (v.validUntil) paragraph(doc, `Dieses Angebot ist gültig bis ${Q.fmtDay(v.validUntil)}.`, { gap: 6 });
  paragraph(doc, "Mit freundlichen Grüßen", { gap: 2 });
  paragraph(doc, company.name || brandName, { gap: 8 });
  const foot = [company.phone && `Telefon ${company.phone}`, company.email, company.website, company.vatId && `USt-ID ${company.vatId}`].filter(Boolean).join(" - ");
  if (foot) paragraph(doc, foot, { color: N.MUTED, size: 7.5, gap: 2 });

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(N.FONT).fontSize(8).fillColor(N.MUTED).text(N.winAnsi(`${quote.number} - Seite ${i + 1} von ${range.count}`), N.MARGIN, doc.page.height - N.MARGIN + 6, { width: doc.page.width - 2 * N.MARGIN, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.flushPages();
  return range.count;
}

module.exports = { render, COLUMNS };
