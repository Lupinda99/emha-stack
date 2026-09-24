// SLA-Bericht als PDF — "für den Monatsbericht an den Kunden" (Brief, Punkt 6). Ein Stream statt
// eines Puffers im Speicher, gleiches Muster wie doku/know's pdfkit-Exporte.
const PDFDocument = require("pdfkit");

function fmtPct(v) {
  return v == null ? "—" : v.toFixed(2) + " %";
}
function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem ? `${h} h ${rem} min` : `${h} h`;
}

// report: { customerName, periodLabel, generatedAt, monitors: [{name, availabilityPercent, incidents:[{startedAt,resolvedAt,cause,isConsequence}]}] }
// `isConsequence`: der Vorfall war eine Folge eines gestörten Eltern-Monitors (lib/dependencies.js)
// — zählt weiterhin als Ausfall in der Verfügbarkeit oben, wird im Bericht aber als „Folge" markiert.
function renderSlaPdf(res, report, { branding = null, drawLogos = null } = {}) {
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="sla-bericht-${(report.customerName || "stack").replace(/[^a-z0-9]+/gi, "-")}.pdf"`);
  doc.pipe(res);

  // Logos (IT-Betrieb links, Kunde rechts) über dem Titel.
  if (branding && drawLogos && (branding.company || branding.customer)) {
    drawLogos(doc, branding, { x: 50, y: 40, width: doc.page.width - 100, height: 42 });
    doc.y = 94;
  }
  doc.fontSize(18).text("SLA-Bericht", 50, doc.y, { continued: false });
  doc.moveDown(0.3);
  doc.fontSize(11).fillColor("#555").text(report.customerName || "Gesamter Stack");
  doc.text(report.periodLabel);
  doc.text(`Erstellt am ${new Date(report.generatedAt).toLocaleString("de-DE")}`);
  doc.fillColor("#000");
  doc.moveDown(1);

  for (const m of report.monitors) {
    doc.fontSize(13).text(m.name, { underline: false });
    doc.fontSize(10).fillColor("#333").text(`Verfügbarkeit im Zeitraum: ${fmtPct(m.availabilityPercent)}`);
    doc.fillColor("#000");
    if (m.incidents.length === 0) {
      doc.fontSize(10).fillColor("#777").text("Keine Ausfälle im Zeitraum.").fillColor("#000");
    } else {
      doc.moveDown(0.2);
      doc.fontSize(9).fillColor("#555");
      for (const inc of m.incidents) {
        const start = new Date(inc.startedAt).toLocaleString("de-DE");
        const end = inc.resolvedAt ? new Date(inc.resolvedAt).toLocaleString("de-DE") : "andauernd";
        const dur = inc.resolvedAt ? fmtDuration(inc.resolvedAt - inc.startedAt) : "—";
        doc.text(`${start} – ${end}  (${dur})${inc.isConsequence ? "  · Folge" : ""}${inc.cause ? "  · " + inc.cause : ""}`);
      }
      doc.fillColor("#000");
    }
    doc.moveDown(0.8);
  }

  doc.end();
}

module.exports = { renderSlaPdf };
