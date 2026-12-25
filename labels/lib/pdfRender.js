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

const CAP_HEIGHT = 0.72; // Versalhöhe der Helvetica im Verhältnis zur Schriftgröße
function textWidthPt(doc, text, font, size) {
  doc.font(font).fontSize(size);
  return doc.widthOfString(text);
}

// Eine Zeile Text ab der Oberkante `top`. PDFKit beginnt eine neue Seite, sobald die Zeilenhöhe unten übersteht — auf einem schmalen Band
// schon dann, wenn die Schrift selbst noch hineinpasst. Der untere Rand ist deshalb für diesen einen Aufruf aufgehoben.
function textNoBreak(doc, str, x, top, { font = "Helvetica-Bold", size, color = "#000", width, align = "center" }) {
  doc.font(font).fontSize(size).fillColor(color);
  const saved = doc.page.margins.bottom;
  doc.page.margins.bottom = -size * 2;
  doc.text(str, x, top, { width, align, lineBreak: false });
  doc.page.margins.bottom = saved;
}
// Dasselbe mit der Grundlinie statt der Oberkante: unterschiedlich große Schriften in einer Zeile stehen dann auf einer Linie.
function textOnBaseline(doc, str, x, baseline, opts) {
  doc.font(opts.font || "Helvetica-Bold");
  textNoBreak(doc, str, x, baseline - (doc._font.ascender / 1000) * opts.size, opts);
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
    // Schmales Band: beide Zeilen so weit verkleinern, dass sie zusammen auf die Bandbreite passen.
    const k = Math.min(1, (h * 0.96) / blockH);
    const textY = y + (h - blockH * k) / 2;
    // Font and size are set per line (textNoBreak): fitFontSize's subtitle measurement just above leaves the shared `doc` state on
    // the subtitle's font/size. Found live: any entry with a subtitle rendered its title in Helvetica at the (smaller) subtitle size.
    textNoBreak(doc, item.title || "", textX, textY, { size: titleSize * k, width: textW, align: "left" });
    if (item.subtitle) textNoBreak(doc, item.subtitle, textX, textY + (titleH + 2) * k, { font: "Helvetica", size: subtitleSize * k, color: subtitleColor, width: textW, align: "left" });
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
//
// Die Zeilen müssen zusammen in die Höhe passen — auf einem Band ist das die Bandbreite. Ist es zu eng, wird erst die große erste Zeile
// kleiner, dann alle im selben Verhältnis. Unter TEXT_MIN_PT liest das keiner mehr: dann stehen sie hintereinander in einer Zeile. (Bis
// 2026-12-25 liefen drei Zeilen auf 12 mm oben und unten aus dem Band, und die letzte landete auf einer eigenen Seite.)
const TEXT_MIN_PT = 5;
const TEXT_FILL = 0.94; // so viel der Höhe darf der Text samt Unterlänge einnehmen
const TEXT_LEAD = 1.7; // die erste Zeile bleibt höchstens so viel größer als die übrigen, wenn es eng wird
const DESCENT = 0.22; // Unterlänge (g, p, y) und …
const LINE_AFTER = 0.4; // … der ganze Abstand bis zur nächsten Zeile, im Verhältnis zur Schriftgröße
const lineFont = (i) => (i === 0 ? "Helvetica-Bold" : "Helvetica");

// Zeilen untereinander. sizes: gewünschte Schriftgrößen, width: Breite, in der umgebrochen wird (fehlt sie, zählt jede Zeile einmal).
// Rückgabe { sizes, tops (Oberkante der Großbuchstaben je Zeile, ab 0), total (bis zur letzten Grundlinie), full (samt Unterlänge), readable }.
function stackPlan(doc, lines, sizes, h, width) {
  const small = Math.min(...sizes.slice(1)); // die übrigen Zeilen sind gleich groß
  let now = sizes.map((s, i) => (i === 0 ? s : small));
  const layout = () => {
    let y = 0;
    const tops = lines.map((line, i) => {
      doc.font(lineFont(i)).fontSize(now[i]);
      const row = doc.currentLineHeight(true);
      const rows = width ? Math.max(1, Math.round(doc.heightOfString(line, { width }) / row)) : 1;
      const top = y;
      y += now[i] * CAP_HEIGHT + (rows - 1) * row + (i < lines.length - 1 ? now[i] * LINE_AFTER : 0);
      return top;
    });
    return { sizes: now, tops, total: y, full: y + now[now.length - 1] * DESCENT, readable: now.every((s) => s >= TEXT_MIN_PT) };
  };
  let plan = layout();
  const room = h * TEXT_FILL;
  if (plan.full > room && lines.length > 1) {
    const over = (plan.full - room) / (CAP_HEIGHT + LINE_AFTER);
    now = [Math.max(Math.min(now[0], small * TEXT_LEAD), now[0] - over), ...now.slice(1)];
    plan = layout();
  }
  for (let n = 0; n < 6 && plan.full > room; n++) {
    const k = room / plan.full;
    now = now.map((s) => s * k * 0.999);
    plan = layout();
  }
  return plan;
}

// Alle Zeilen hintereinander: die erste groß, der Rest klein auf derselben Grundlinie.
function inlinePlan(doc, lines, h) {
  const parts = lines.map((line, i) => {
    const size = i === 0 ? h * 0.62 : Math.max(h * 0.36, TEXT_MIN_PT);
    return { line, size, font: lineFont(i), width: textWidthPt(doc, line, lineFont(i), size) };
  });
  const gap = parts[0].size * 0.6;
  return { parts, gap, width: parts.reduce((sum, p) => sum + p.width, 0) + gap * (parts.length - 1) };
}

function renderTextCell(doc, x, y, w, h, lines, opts = {}) {
  const pad = Math.min(w, h) * 0.1;
  const availW = w - 2 * pad;
  const maxSize = opts.maxSize || 20;
  const wanted = lines.map((line, i) => fitFontSize(doc, line, availW, { maxSize: i === 0 ? maxSize : maxSize - 8, minSize: TEXT_MIN_PT, font: lineFont(i) }));
  const plan = stackPlan(doc, lines, wanted, h, availW);
  const colorOf = (i) => (i === 0 || opts.blackWhite ? "#000" : "#444");
  const inline = !plan.readable && lines.length > 1 ? inlinePlan(doc, lines, h) : null;
  if (inline && inline.width <= availW + 1) {
    let left = x + (w - inline.width) / 2;
    const baseline = y + h / 2 + (inline.parts[0].size * CAP_HEIGHT) / 2;
    inline.parts.forEach((p, i) => {
      textOnBaseline(doc, p.line, left, baseline, { font: p.font, size: p.size, color: colorOf(i), width: p.width + 2, align: "left" });
      left += p.width + inline.gap;
    });
    return;
  }
  // Mittig nach dem Auge (Großbuchstaben bis Grundlinie), aber so weit oben, dass die Unterlänge der letzten Zeile noch drauf ist.
  const top = y + Math.min((h - plan.total) / 2, (h * (1 + TEXT_FILL)) / 2 - plan.full);
  lines.forEach((line, i) => {
    textOnBaseline(doc, line, x + pad, top + plan.tops[i] + plan.sizes[i] * CAP_HEIGHT, { font: lineFont(i), size: plan.sizes[i], color: colorOf(i), width: availW });
  });
}

// Tape-length sizing for text-only cells (device/socket/shelf on a continuous band): based on the
// widest line at the sizes renderTextCell will use there (at most 14/10 pt, less where the band is too
// narrow for all lines), not on fitFontSize's shrink-to-fit (that's for when the length is already fixed).
function measureTextLengthMm(doc, lines, tapeWidthMm) {
  const padMm = tapeWidthMm * 0.15;
  const h = mmToPt(tapeWidthMm);
  const plan = stackPlan(doc, lines, lines.map((_, i) => (i === 0 ? 14 : 10)), h);
  const widthPt = plan.readable || lines.length === 1
    ? Math.max(...lines.map((line, i) => textWidthPt(doc, line, lineFont(i), plan.sizes[i])))
    : inlinePlan(doc, lines, h).width;
  return Math.max((widthPt / 72) * 25.4 + 2 * padMm, tapeWidthMm + 10);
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
function drawCableNumber(doc, plan, item, x, y, w, h) {
  const text = item.label || "";
  const base = (baseline, size, font, str, left, width, align) => textOnBaseline(doc, str, left, baseline, { font, size, width, align });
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
    for (const left of [x + wrapLenPt, x + wrapLenPt + flagLenPt]) textNoBreak(doc, item.label, left, y + (h - fontSize) / 2, { size: fontSize, width: flagLenPt });
  } else {
    const { fontSize, segmentMm } = cableWrapPlan(doc, item.label, tapeWidthMm);
    const segmentPt = mmToPt(segmentMm);
    for (let cx = x; cx < x + w - 1; cx += segmentPt) textNoBreak(doc, item.label, cx, y + (h - fontSize) / 2, { size: fontSize, width: segmentPt });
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
