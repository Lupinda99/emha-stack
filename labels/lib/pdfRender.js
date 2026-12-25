const PDFDocument = require("pdfkit");
const { mmToPt } = require("./formats");

// Largest font size (in pt, stepping down by 0.5) at which `text` still fits within `maxWidthPt`
// on a single line. Never returns below `minSize` — callers decide what to do with text that
// still doesn't fit (usually: let it overflow at the minimum rather than shrink to unreadable).
//
// IMPORTANT: doc.widthOfString(text, { size }) does NOT actually measure at `size` — this PDFKit
// version ignores that option entirely and always measures at whatever doc._fontSize currently
// is (only doc.fontSize(n) really changes it). Found live: a loop written against the documented-
// looking `{ size }` option measured every candidate size against the SAME stale width, so it
// either always passed on iteration 1 (leftover fontSize from a previous, unrelated call, e.g. a
// bigger port label right after a smaller one) or always failed and bottomed out at minSize
// regardless of the actual text (the very first measurement on a fresh doc, still at PDFKit's
// default fontSize 12) — both reproduced on a patch strip where slot 1 rendered correctly and
// slot 0 came out tiny, or vice versa depending on call order. Calling doc.fontSize(size) for
// real before every measurement is the only way this document's own state matches what's tested.
function fitFontSize(doc, text, maxWidthPt, { maxSize = 14, minSize = 6, font = "Helvetica-Bold" } = {}) {
  doc.font(font);
  let size = maxSize;
  doc.fontSize(size);
  while (size > minSize && doc.widthOfString(text) > maxWidthPt) {
    size = Math.max(minSize, size - 0.5);
    doc.fontSize(size);
  }
  return size;
}

// Places one entry's code (QR or a 1D/2D barcode) + title/subtitle inside the box [x, y, w, h]
// (pt). Shared by every format kind (sheet cell, single die-cut label, tape segment) so the
// visual layout is identical regardless of which physical product it ends up printed on.
// `{ fit: [...] }` (rather than a fixed width+height) matters here specifically because a 1D
// barcode (Code128/39, EAN-13) is a wide rectangle, not a square like a QR code or DataMatrix —
// forcing it into a square box would squash the bars into unreadable proportions.
function renderQrCell(doc, x, y, w, h, item, opts = {}) {
  const pad = Math.min(w, h) * 0.08;
  const qrSize = Math.min(h - 2 * pad, w * 0.42);
  const qrX = x + pad;
  const qrY = y + (h - qrSize) / 2;
  if (item.codeBuffer) doc.image(item.codeBuffer, qrX, qrY, { fit: [qrSize, qrSize] });

  // Kundenlogo, oben rechts — die Textspalte wird entsprechend schmaler reserviert (nicht erst
  // beim Zeichnen verkleinert), damit Titel/Zusatz nie unter das Logo laufen.
  const logoSize = opts.logoBuffer ? Math.min(w, h) * 0.22 : 0;
  const showLogo = opts.logoBuffer && logoSize >= 10;
  const subtitleColor = opts.blackWhite ? "#000" : "#444";

  const textX = qrX + qrSize + pad;
  const textW = x + w - pad - textX - (showLogo ? logoSize + pad : 0);
  if (textW > 0) {
    const titleSize = fitFontSize(doc, item.title || "", textW, { maxSize: opts.titleMaxSize || 12, minSize: 6, font: "Helvetica-Bold" });
    doc.font("Helvetica-Bold").fontSize(titleSize).fillColor("#000");
    const titleH = doc.heightOfString(item.title || "", { width: textW });
    const subtitleSize = item.subtitle
      ? fitFontSize(doc, item.subtitle, textW, { maxSize: Math.max(titleSize - 2, 7), minSize: 5, font: "Helvetica" })
      : 0;
    const subtitleH = item.subtitle ? doc.heightOfString(item.subtitle, { width: textW }) : 0;
    const blockH = titleH + (item.subtitle ? subtitleH + 2 : 0);
    let textY = y + (h - blockH) / 2;
    // Re-apply the title's font/size right before drawing it: fitFontSize's subtitle measurement
    // just above really does call doc.font()/doc.fontSize() now (needed for accurate width
    // checks — see fitFontSize's own comment), which leaves the shared `doc` state on the
    // subtitle's font/size, not the title's. Found live: any entry with a subtitle rendered its
    // title in Helvetica at the (smaller) subtitle size instead of bold at the title size;
    // entries with no subtitle looked fine purely because nothing overwrote the state afterward.
    doc.font("Helvetica-Bold").fontSize(titleSize).fillColor("#000");
    doc.text(item.title || "", textX, textY, { width: textW, lineBreak: false });
    if (item.subtitle) {
      doc.font("Helvetica").fontSize(subtitleSize).fillColor(subtitleColor);
      doc.text(item.subtitle, textX, textY + titleH + 2, { width: textW, lineBreak: false });
    }
  }
  if (showLogo) doc.image(opts.logoBuffer, x + w - pad - logoSize, y + pad, { fit: [logoSize, logoSize] });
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

// Purely-text labels (Gerätename, Netzwerkdose, Regal-/Lagerplatz): 1-3 centered lines, no QR,
// first line larger/bold. Plugs into the same sheet/single/tape engines as renderQrCell.
function renderTextCell(doc, x, y, w, h, lines, opts = {}) {
  const pad = Math.min(w, h) * 0.1;
  const availW = w - 2 * pad;
  const sizes = lines.map((line, i) =>
    fitFontSize(doc, line, availW, {
      maxSize: i === 0 ? opts.maxSize || 20 : (opts.maxSize || 20) - 8,
      minSize: 5,
      font: i === 0 ? "Helvetica-Bold" : "Helvetica",
    })
  );
  let totalH = 0;
  const heights = lines.map((line, i) => {
    doc.font(i === 0 ? "Helvetica-Bold" : "Helvetica").fontSize(sizes[i]);
    const hh = doc.heightOfString(line, { width: availW });
    totalH += hh + (i > 0 ? 2 : 0);
    return hh;
  });
  let cy = y + (h - totalH) / 2;
  const secondaryColor = opts.blackWhite ? "#000" : "#444";
  lines.forEach((line, i) => {
    doc.font(i === 0 ? "Helvetica-Bold" : "Helvetica").fontSize(sizes[i]).fillColor(i === 0 ? "#000" : secondaryColor);
    doc.text(line, x + pad, cy, { width: availW, align: "center", lineBreak: false });
    cy += heights[i] + 2;
  });
}

// Tape-length sizing for text-only cells (device/socket/shelf on a continuous band): based on the
// widest line at the same fixed sizes renderTextCell would use for a generously-sized single-page
// label, not on fitFontSize's shrink-to-fit (that's for when the length is already fixed).
function measureTextLengthMm(doc, lines, tapeWidthMm) {
  const padMm = tapeWidthMm * 0.15;
  let maxWidthPt = 0;
  lines.forEach((line, i) => {
    doc.font(i === 0 ? "Helvetica-Bold" : "Helvetica").fontSize(i === 0 ? 14 : 10);
    maxWidthPt = Math.max(maxWidthPt, doc.widthOfString(line));
  });
  const textWidthMm = (maxWidthPt / 72) * 25.4;
  return Math.max(textWidthMm + 2 * padMm, tapeWidthMm + 10);
}

// --- Kabel-Etikett -----------------------------------------------------------
// "Wrap": the identifier repeated evenly along the band so at least one instance faces the viewer
// once it's wound around a round cable — no fold, so no mirroring needed.
const CABLE_WRAP_REPEATS = 3;
const CABLE_WRAP_GAP_MM = 4;

function cableWrapPlan(doc, label, tapeWidthMm) {
  const fontSize = fitFontSize(doc, label, mmToPt(tapeWidthMm) * 4, { maxSize: Math.max(tapeWidthMm * 1.6, 8), minSize: 5 });
  doc.font("Helvetica-Bold").fontSize(fontSize);
  const textWidthMm = (doc.widthOfString(label) / 72) * 25.4;
  const segmentMm = textWidthMm + CABLE_WRAP_GAP_MM;
  return { fontSize, segmentMm, totalMm: Math.max(segmentMm * CABLE_WRAP_REPEATS, tapeWidthMm * 4) };
}

// "Flag": a wrap zone (plain, wound around the cable) between two identical text halves whose
// BACKS get glued together, so the flag sticks out with a printed face on each side. Both halves
// are printed the normal way round: folding about the vertical fold line turns the second half to
// face away, and seen from that side it reads normally — a fold is not a mirror. (An earlier
// version mirrored the second half and produced mirror-image text on the back of every flag.)
function cableFlagPlan(doc, label, tapeWidthMm) {
  const wrapLenMm = Math.max(tapeWidthMm * 1.2, 10);
  const fontSize = fitFontSize(doc, label, mmToPt(tapeWidthMm) * 3, { maxSize: Math.max(tapeWidthMm * 1.2, 8), minSize: 5 });
  doc.font("Helvetica-Bold").fontSize(fontSize);
  const textWidthMm = (doc.widthOfString(label) / 72) * 25.4;
  const flagLenMm = textWidthMm + tapeWidthMm * 0.6;
  return { wrapLenMm, flagLenMm, fontSize, totalMm: wrapLenMm + 2 * flagLenMm };
}

// --- Kabel-Etikett mit Nummer -----------------------------------------------------------
// Die Nummer ist das, was man am Kabel sucht: groß, fett, vor ("inline", schmales Band) bzw. über
// ("stacked", ab 15 mm Bandbreite) dem kleineren "von -> nach". Ohne Text (nur die Nummer drucken)
// bekommt sie die ganze Bandhöhe. Der Inhalt wird einmal vermessen (cableNumberPlan) und dann in
// Wickel- und Fahnen-Bauform gleich gezeichnet (drawCableNumber).
const CABLE_STACK_MIN_MM = 15;
const CAP_HEIGHT = 0.72; // Versalhöhe der Helvetica im Verhältnis zur Schriftgröße

function textWidthPt(doc, text, font, size) {
  doc.font(font).fontSize(size);
  return doc.widthOfString(text);
}

function cableNumberPlan(doc, item, tapeWidthMm) {
  const hPt = mmToPt(tapeWidthMm);
  const text = item.label || "";
  const maxW = hPt * 4;
  if (!text) {
    const nrSize = fitFontSize(doc, item.nr, maxW, { maxSize: hPt * 0.62, minSize: 5 });
    return { mode: "only", nrSize, textSize: 0, widthPt: textWidthPt(doc, item.nr, "Helvetica-Bold", nrSize) };
  }
  if (tapeWidthMm >= CABLE_STACK_MIN_MM) {
    const nrSize = fitFontSize(doc, item.nr, maxW, { maxSize: hPt * 0.46, minSize: 5 });
    const textSize = fitFontSize(doc, text, maxW, { maxSize: hPt * 0.22, minSize: 5, font: "Helvetica" });
    const widthPt = Math.max(textWidthPt(doc, item.nr, "Helvetica-Bold", nrSize), textWidthPt(doc, text, "Helvetica", textSize));
    return { mode: "stacked", nrSize, textSize, widthPt };
  }
  const nrSize = fitFontSize(doc, item.nr, maxW, { maxSize: hPt * 0.62, minSize: 5 });
  const textSize = fitFontSize(doc, text, maxW, { maxSize: hPt * 0.36, minSize: 5, font: "Helvetica" });
  const gapPt = nrSize * 0.6;
  const widthPt = textWidthPt(doc, item.nr, "Helvetica-Bold", nrSize) + gapPt + textWidthPt(doc, text, "Helvetica", textSize);
  return { mode: "inline", nrSize, textSize, gapPt, widthPt };
}

// Zeichnet Nummer (und Text) in der Spanne [x, x + w], waagerecht und senkrecht mittig im Band der Höhe h.
// Die Grundlinie wird selbst gesetzt, damit unterschiedlich große Schriften in einer Zeile auf einer Linie stehen.
function drawCableNumber(doc, plan, item, x, y, w, h) {
  const text = item.label || "";
  const black = "#000";
  // yy ist die Grundlinie. PDFKit setzt Text von der Oberkante der Zeile aus und beginnt eine neue Seite,
  // wenn die Zeile unten übersteht — bei einem 12-mm-Band mit großer Nummer wäre das schon die Zeilenhöhe
  // unter der Grundlinie. Der untere Rand wird deshalb für diesen Aufruf aufgehoben (die Schrift selbst liegt im Band).
  const base = (yy, size, font, str, xx, ww, align) => {
    doc.font(font).fontSize(size).fillColor(black);
    const top = yy - (doc._font.ascender / 1000) * size;
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = -size * 2;
    doc.text(str, xx, top, { width: ww, align, lineBreak: false });
    doc.page.margins.bottom = saved;
  };
  if (plan.mode === "only") {
    base(y + h / 2 + (plan.nrSize * CAP_HEIGHT) / 2, plan.nrSize, "Helvetica-Bold", item.nr, x, w, "center");
  } else if (plan.mode === "stacked") {
    const gap = h * 0.06;
    const block = plan.nrSize * CAP_HEIGHT + gap + plan.textSize * CAP_HEIGHT;
    const top = y + (h - block) / 2;
    const nrBase = top + plan.nrSize * CAP_HEIGHT;
    base(nrBase, plan.nrSize, "Helvetica-Bold", item.nr, x, w, "center");
    base(nrBase + gap + plan.textSize * CAP_HEIGHT, plan.textSize, "Helvetica", text, x, w, "center");
  } else {
    const line = y + h / 2 + (plan.nrSize * CAP_HEIGHT) / 2;
    const nrW = textWidthPt(doc, item.nr, "Helvetica-Bold", plan.nrSize);
    const startX = x + (w - plan.widthPt) / 2;
    base(line, plan.nrSize, "Helvetica-Bold", item.nr, startX, nrW + 2, "left");
    base(line, plan.textSize, "Helvetica", text, startX + nrW + plan.gapPt, plan.widthPt - nrW - plan.gapPt + 2, "left");
  }
}

function cableNumberLayout(doc, item, tapeWidthMm) {
  const plan = cableNumberPlan(doc, item, tapeWidthMm);
  const widthMm = (plan.widthPt / 72) * 25.4;
  if (item.layout === "flag") {
    const wrapLenMm = Math.max(tapeWidthMm * 1.2, 10);
    const flagLenMm = widthMm + tapeWidthMm * 0.6;
    return { plan, wrapLenMm, flagLenMm, totalMm: wrapLenMm + 2 * flagLenMm };
  }
  const segmentMm = widthMm + CABLE_WRAP_GAP_MM;
  return { plan, segmentMm, totalMm: Math.max(segmentMm * CABLE_WRAP_REPEATS, tapeWidthMm * 4) };
}

function measureCableLengthMm(doc, item, tapeWidthMm) {
  if (item.nr) return cableNumberLayout(doc, item, tapeWidthMm).totalMm;
  return item.layout === "flag" ? cableFlagPlan(doc, item.label, tapeWidthMm).totalMm : cableWrapPlan(doc, item.label, tapeWidthMm).totalMm;
}

function renderCable(doc, x, y, w, h, item, opts = {}) {
  const tapeWidthMm = (h / 72) * 25.4;
  const foldLineColor = opts.blackWhite ? "#000" : "#999";
  if (item.nr) {
    const lay = cableNumberLayout(doc, item, tapeWidthMm);
    if (item.layout === "flag") {
      const wrapLenPt = mmToPt(lay.wrapLenMm);
      const flagLenPt = mmToPt(lay.flagLenMm);
      [wrapLenPt, wrapLenPt + flagLenPt].forEach((foldX) => {
        doc.save().dash(1, { space: 1 }).moveTo(x + foldX, y).lineTo(x + foldX, y + h).strokeColor(foldLineColor).lineWidth(0.5).stroke().undash().restore();
      });
      drawCableNumber(doc, lay.plan, item, x + wrapLenPt, y, flagLenPt, h);
      drawCableNumber(doc, lay.plan, item, x + wrapLenPt + flagLenPt, y, flagLenPt, h);
    } else {
      const segmentPt = mmToPt(lay.segmentMm);
      for (let cx = x; cx < x + w - 1; cx += segmentPt) drawCableNumber(doc, lay.plan, item, cx, y, segmentPt, h);
    }
    return;
  }
  if (item.layout === "flag") {
    const { wrapLenMm, flagLenMm, fontSize } = cableFlagPlan(doc, item.label, tapeWidthMm);
    const wrapLenPt = mmToPt(wrapLenMm);
    const flagLenPt = mmToPt(flagLenMm);
    [wrapLenPt, wrapLenPt + flagLenPt].forEach((foldX) => {
      doc.save().dash(1, { space: 1 }).moveTo(x + foldX, y).lineTo(x + foldX, y + h).strokeColor(foldLineColor).lineWidth(0.5).stroke().undash().restore();
    });
    doc.font("Helvetica-Bold").fontSize(fontSize).fillColor("#000");
    doc.text(item.label, x + wrapLenPt, y + (h - fontSize) / 2, { width: flagLenPt, align: "center", lineBreak: false });
    doc.text(item.label, x + wrapLenPt + flagLenPt, y + (h - fontSize) / 2, { width: flagLenPt, align: "center", lineBreak: false });
  } else {
    const { fontSize, segmentMm } = cableWrapPlan(doc, item.label, tapeWidthMm);
    const segmentPt = mmToPt(segmentMm);
    doc.font("Helvetica-Bold").fontSize(fontSize).fillColor("#000");
    for (let cx = x; cx < x + w - 1; cx += segmentPt) {
      doc.text(item.label, cx, y + (h - fontSize) / 2, { width: segmentPt, align: "center", lineBreak: false });
    }
  }
}

// --- Patchfeld-Streifen -------------------------------------------------------
// One continuous band, one page, `ports.length` numbered slots — not entry-per-page like the
// other tape types, so it gets its own render function rather than reusing renderTapePdf.
// Eigene Aufdrucke (Dosennummern u. ä.): eine Schriftgröße für den ganzen Streifen, nämlich die, in
// der der längste Text noch in seinen Portabstand passt — unterschiedlich große Zahlen nebeneinander
// sähen am Patchfeld unruhig aus. Unter PATCH_MIN_FONT_PT wird nicht verkleinert (das liest am Schrank
// keiner mehr); dann sagt fitPatchLabels, welcher Portabstand mindestens nötig wäre.
const PATCH_MIN_FONT_PT = 6;
const PATCH_SLOT_FILL = 0.9;

function fitPatchLabels(format, ports, spacingMm) {
  const doc = new PDFDocument({ autoFirstPage: false });
  const slotPt = mmToPt(spacingMm);
  const maxSize = Math.max(mmToPt(format.tapeWidth) * 0.5, PATCH_MIN_FONT_PT);
  let longest = "";
  let longestW = 0;
  ports.forEach((p) => {
    doc.font("Helvetica-Bold").fontSize(PATCH_MIN_FONT_PT);
    const w = doc.widthOfString(p);
    if (w > longestW) { longestW = w; longest = p; }
  });
  const neededMm = Math.ceil(((longestW / PATCH_SLOT_FILL / 72) * 25.4) * 2) / 2; // auf 0,5 mm aufrunden
  if (!longest) return { fontSize: maxSize, fits: true, neededSpacingMm: 0, longest };
  const fontSize = fitFontSize(doc, longest, slotPt * PATCH_SLOT_FILL, { maxSize, minSize: PATCH_MIN_FONT_PT });
  doc.font("Helvetica-Bold").fontSize(fontSize);
  const fits = doc.widthOfString(longest) <= slotPt * PATCH_SLOT_FILL + 0.01;
  return { fontSize, fits, neededSpacingMm: neededMm, longest };
}

function renderPatchStripPdf(format, ports, spacingMm, { fontSize: fixedSize } = {}) {
  const widthPt = mmToPt(ports.length * spacingMm);
  const heightPt = mmToPt(format.tapeWidth);
  const doc = withPageCount(new PDFDocument({ size: [widthPt, heightPt], margin: 0, autoFirstPage: false }));
  doc.addPage({ size: [widthPt, heightPt], margin: 0 });
  const slotPt = mmToPt(spacingMm);
  ports.forEach((port, i) => {
    const slotX = i * slotPt;
    if (i > 0) doc.moveTo(slotX, 0).lineTo(slotX, heightPt).strokeColor("#ccc").lineWidth(0.5).stroke();
    const fontSize = fixedSize || fitFontSize(doc, port, slotPt * 0.85, { maxSize: Math.max(format.tapeWidth * 0.55, 6), minSize: 5 });
    doc.font("Helvetica-Bold").fontSize(fontSize).fillColor("#000");
    doc.text(port, slotX, (heightPt - fontSize) / 2, { width: slotPt, align: "center", lineBreak: false });
  });
  return doc;
}

module.exports = {
  fitFontSize,
  renderQrCell,
  drawCutGuide,
  renderSheetPdf,
  renderSinglePdf,
  renderTapePdf,
  measureTapeLengthMm,
  renderTextCell,
  measureTextLengthMm,
  measureCableLengthMm,
  renderCable,
  renderPatchStripPdf,
  fitPatchLabels,
  PATCH_MIN_FONT_PT,
};
