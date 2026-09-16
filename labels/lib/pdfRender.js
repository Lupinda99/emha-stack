const PDFDocument = require("pdfkit");
const { mmToPt } = require("./formats");

// Largest font size (in pt, stepping down by 0.5) at which `text` still fits within `maxWidthPt`
// on a single line, using PDFKit's own metrics for the currently-selected font. Never returns
// below `minSize` — callers decide what to do with text that still doesn't fit (usually: let it
// overflow at the minimum rather than shrink to unreadable).
function fitFontSize(doc, text, maxWidthPt, { maxSize = 14, minSize = 6 } = {}) {
  let size = maxSize;
  while (size > minSize && doc.widthOfString(text, { size }) > maxWidthPt) {
    size -= 0.5;
  }
  return size;
}

// Places one entry's QR/title/subtitle inside the box [x, y, w, h] (pt). Shared by every format
// kind (sheet cell, single die-cut label, tape segment) so the visual layout is identical
// regardless of which physical product it ends up printed on.
function renderQrCell(doc, x, y, w, h, item, opts = {}) {
  const pad = Math.min(w, h) * 0.08;
  const qrSize = Math.min(h - 2 * pad, w * 0.42);
  const qrX = x + pad;
  const qrY = y + (h - qrSize) / 2;
  if (item.qrBuffer) doc.image(item.qrBuffer, qrX, qrY, { width: qrSize, height: qrSize });

  const textX = qrX + qrSize + pad;
  const textW = x + w - pad - textX;
  if (textW > 0) {
    const titleSize = fitFontSize(doc, item.title || "", textW, { maxSize: opts.titleMaxSize || 12, minSize: 6 });
    doc.font("Helvetica-Bold").fontSize(titleSize).fillColor("#000");
    const titleH = doc.heightOfString(item.title || "", { width: textW });
    const subtitleSize = item.subtitle
      ? fitFontSize(doc, item.subtitle, textW, { maxSize: Math.max(titleSize - 2, 7), minSize: 5 })
      : 0;
    const subtitleH = item.subtitle ? doc.heightOfString(item.subtitle, { width: textW }) : 0;
    const blockH = titleH + (item.subtitle ? subtitleH + 2 : 0);
    let textY = y + (h - blockH) / 2;
    doc.text(item.title || "", textX, textY, { width: textW, lineBreak: false });
    if (item.subtitle) {
      doc.font("Helvetica").fontSize(subtitleSize).fillColor("#444");
      doc.text(item.subtitle, textX, textY + titleH + 2, { width: textW, lineBreak: false });
    }
  }
}

// Dashed cut-guide rectangle — only drawn for formats without a real manufacturer die-cut
// (format.cutGuide === true, currently just the "free A4 sheet" fallback).
function drawCutGuide(doc, x, y, w, h) {
  doc.save().dash(2, { space: 1.5 }).rect(x, y, w, h).strokeColor("#999").lineWidth(0.5).stroke().undash().restore();
}

// PDFKit emits 'pageAdded' synchronously as each addPage() call happens, so a listener attached
// by the caller AFTER a render*Pdf() call returns has already missed every event — these
// functions build entirely synchronously in one go. Counting internally and stamping the total
// onto the doc (`doc.labelPageCount`) sidesteps that instead of making callers race the emitter.
function withPageCount(doc) {
  doc.labelPageCount = 0;
  doc.on("pageAdded", () => doc.labelPageCount++);
  return doc;
}

// Sheet formats: fixed A4 pages, `columns x rows` entries per page, paginating as needed.
function renderSheetPdf(format, items, renderItem) {
  const pageSize = [mmToPt(format.page.width), mmToPt(format.page.height)];
  const doc = withPageCount(new PDFDocument({ size: pageSize, margin: 0, autoFirstPage: false }));
  const perPage = format.columns * format.rows;
  items.forEach((item, i) => {
    const posOnPage = i % perPage;
    if (posOnPage === 0) doc.addPage({ size: pageSize, margin: 0 });
    const col = posOnPage % format.columns;
    const row = Math.floor(posOnPage / format.columns);
    const xPt = mmToPt(format.marginLeft + col * (format.label.width + format.gapX));
    const yPt = mmToPt(format.marginTop + row * (format.label.height + format.gapY));
    const wPt = mmToPt(format.label.width);
    const hPt = mmToPt(format.label.height);
    if (format.cutGuide) drawCutGuide(doc, xPt, yPt, wPt, hPt);
    renderItem(doc, xPt, yPt, wPt, hPt, item);
  });
  return doc;
}

// Single die-cut labels (Dymo/Brother-QL rolls): one page per entry, page size == label size.
function renderSinglePdf(format, items, renderItem) {
  const pageSize = [mmToPt(format.label.width), mmToPt(format.label.height)];
  const doc = withPageCount(new PDFDocument({ size: pageSize, margin: 0, autoFirstPage: false }));
  items.forEach((item) => {
    doc.addPage({ size: pageSize, margin: 0 });
    renderItem(doc, 0, 0, pageSize[0], pageSize[1], item);
  });
  return doc;
}

// Continuous tape: fixed width (the tape), variable length per entry — `measureLengthMm(item)`
// decides how long each printed segment is (e.g. based on text width), one page per entry.
function renderTapePdf(format, items, measureLengthMm, renderItem) {
  const doc = new PDFDocument({ margin: 0, autoFirstPage: false });
  items.forEach((item) => {
    const lengthPt = mmToPt(measureLengthMm(item));
    const widthPt = mmToPt(format.tapeWidth);
    doc.addPage({ size: [lengthPt, widthPt], margin: 0 });
    renderItem(doc, 0, 0, lengthPt, widthPt, item);
  });
  return doc;
}

// Default length for a tape segment: enough for the QR (== tape width) plus the wider of
// title/subtitle at a fixed readable size, plus padding. Kept separate from renderQrCell's own
// auto-fit so a tape's length is chosen to make the text NOT need to shrink much, rather than
// picking an arbitrary length and hoping fitFontSize saves it.
function measureTapeLengthMm(doc, item, tapeWidthMm) {
  const padMm = tapeWidthMm * 0.08;
  const qrSizeMm = tapeWidthMm - 2 * padMm;
  doc.font("Helvetica-Bold").fontSize(12);
  const titleWidthPt = doc.widthOfString(item.title || "");
  doc.font("Helvetica").fontSize(9);
  const subtitleWidthPt = item.subtitle ? doc.widthOfString(item.subtitle) : 0;
  const textWidthMm = (Math.max(titleWidthPt, subtitleWidthPt) / 72) * 25.4;
  return Math.max(qrSizeMm + 3 * padMm + textWidthMm, tapeWidthMm + 10);
}

module.exports = {
  fitFontSize,
  renderQrCell,
  drawCutGuide,
  renderSheetPdf,
  renderSinglePdf,
  renderTapePdf,
  measureTapeLengthMm,
};
