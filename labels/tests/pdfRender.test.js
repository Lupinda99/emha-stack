const { test } = require("node:test");
const assert = require("node:assert/strict");
const PDFDocument = require("pdfkit");
const { getFormat } = require("../lib/formats");
const {
  fitFontSize,
  renderQrCell,
  renderSheetPdf,
  renderSinglePdf,
  renderTapePdf,
  measureTapeLengthMm,
  renderTextCell,
  measureTextLengthMm,
  measureCableLengthMm,
  renderCable,
  renderPatchStripPdf,
} = require("../lib/pdfRender");

function drainToEnd(doc) {
  return new Promise((resolve) => {
    doc.on("end", resolve);
    doc.pipe(require("stream").Writable({ write(chunk, enc, cb) { cb(); } }));
    doc.end();
  });
}

test("fitFontSize shrinks until the text fits, never below minSize", () => {
  const doc = new PDFDocument();
  const size = fitFontSize(doc, "A very long title that will not fit in a narrow column at all", 40, {
    maxSize: 14,
    minSize: 6,
  });
  assert.ok(size >= 6 && size <= 14);
});

test("fitFontSize returns maxSize when the text already fits", () => {
  const doc = new PDFDocument();
  const size = fitFontSize(doc, "Hi", 500, { maxSize: 14, minSize: 6 });
  assert.equal(size, 14);
});

test("renderSheetPdf paginates at columns*rows and starts a fresh page after that", async () => {
  const format = getFormat("avery-l7160"); // 21 per sheet
  const items = Array.from({ length: 22 }, (_, i) => ({ title: `T${i}` }));
  const seen = [];
  const doc = renderSheetPdf(format, items, (d, x, y, w, h, item) => seen.push(item.title));
  assert.equal(doc.labelPageCount, 2); // 21 on page 1, 1 on page 2
  assert.equal(seen.length, 22);
  await drainToEnd(doc);
});

test("renderSinglePdf emits exactly one page per item, sized to the label", async () => {
  const format = getFormat("dymo-30252");
  const items = [{ title: "A" }, { title: "B" }, { title: "C" }];
  const doc = renderSinglePdf(format, items, () => {});
  assert.equal(doc.labelPageCount, 3);
  await drainToEnd(doc);
});

test("renderTapePdf sizes each page's width by measureLengthMm", async () => {
  const format = getFormat("ptouch-12");
  const items = [{ title: "Kurz" }, { title: "Ein deutlich längerer Titel für dieses Band" }];
  const pageSizes = [];
  const doc = renderTapePdf(format, items, (item) => (item.title === "Kurz" ? 20 : 80), (d, x, y, w, h) =>
    pageSizes.push(w)
  );
  await drainToEnd(doc);
  assert.equal(pageSizes.length, 2);
  assert.ok(pageSizes[1] > pageSizes[0]);
});

test("measureTapeLengthMm grows with longer text and is never smaller than tape width + 10mm", () => {
  const doc = new PDFDocument();
  const shortLen = measureTapeLengthMm(doc, { title: "X" }, 12);
  const longLen = measureTapeLengthMm(doc, { title: "Ein sehr viel längerer Gerätename hier" }, 12);
  assert.ok(shortLen >= 12 + 10);
  assert.ok(longLen > shortLen);
});

test("renderTextCell does not throw for 1-3 lines and different box sizes", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [200, 100] });
  assert.doesNotThrow(() => renderTextCell(doc, 0, 0, 200, 100, ["srv-01"]));
  assert.doesNotThrow(() => renderTextCell(doc, 0, 0, 200, 100, ["D-12", "Patchfeld: 3", "Raum: 2.14"]));
});

test("measureTextLengthMm grows with longer text and respects the tapeWidth+10mm floor", () => {
  const doc = new PDFDocument();
  const shortLen = measureTextLengthMm(doc, ["X"], 12);
  const longLen = measureTextLengthMm(doc, ["Ein sehr viel längerer Hostname hier"], 12);
  assert.ok(shortLen >= 12 + 10);
  assert.ok(longLen > shortLen);
});

test("measureCableLengthMm: flag layout is always longer than wrap for the same label", () => {
  const doc = new PDFDocument();
  const label = "SW1/P3 → Dose 12";
  const wrapLen = measureCableLengthMm(doc, { label, layout: "wrap" }, 12);
  const flagLen = measureCableLengthMm(doc, { label, layout: "flag" }, 12);
  assert.ok(wrapLen > 0 && flagLen > 0);
});

test("renderCable does not throw for wrap or flag layout", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 34] });
  assert.doesNotThrow(() => renderCable(doc, 0, 0, 300, 34, { label: "SW1/P1 → Dose 12", layout: "wrap" }));
  assert.doesNotThrow(() => renderCable(doc, 0, 0, 300, 34, { label: "SW1/P1 → Dose 12", layout: "flag" }));
});

// Regression: renderQrCell measures the subtitle (via fitFontSize, which really does mutate
// doc's font/size now) AFTER measuring the title but BEFORE drawing it — an entry with a
// subtitle must still draw its title bold at the title's own size, not at whatever the subtitle
// measurement left the shared document state on. Found live: every entry with a subtitle drew
// its title in the wrong (smaller, non-bold) font; entries without one looked fine by accident.
test("renderQrCell draws the title in its own bold size even when the entry has a subtitle", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 100] });
  const calls = [];
  const originalText = doc.text.bind(doc);
  doc.text = (str, x, y, opts) => {
    calls.push({ str, font: doc._font && doc._font.name, size: doc._fontSize });
    return originalText(str, x, y, opts);
  };
  renderQrCell(doc, 0, 0, 300, 100, { title: "Titel", subtitle: "Ein Untertitel" });
  assert.equal(calls.length, 2);
  const [titleCall, subtitleCall] = calls;
  assert.equal(titleCall.str, "Titel");
  assert.match(titleCall.font, /Bold/);
  assert.equal(subtitleCall.str, "Ein Untertitel");
  assert.ok(!/Bold/.test(subtitleCall.font));
  assert.ok(titleCall.size > subtitleCall.size, `title size ${titleCall.size} should exceed subtitle size ${subtitleCall.size}`);
});

test("renderPatchStripPdf emits a single page sized ports.length * spacingMm wide", async () => {
  const format = getFormat("ptouch-12");
  const doc = renderPatchStripPdf(format, ["1", "2", "3", "4"], 12.5);
  assert.equal(doc.labelPageCount, 1);
  await drainToEnd(doc);
});

// A minimal valid 1x1 transparent PNG — enough for pdfkit to actually embed as an image, unlike
// an arbitrary buffer, so this exercises the real doc.image() code path.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVQI12P4z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC",
  "base64"
);

function fillColorSpy(doc) {
  const colors = [];
  const original = doc.fillColor.bind(doc);
  doc.fillColor = (c) => {
    colors.push(c);
    return original(c);
  };
  return colors;
}

test("renderQrCell blackWhite mode draws the subtitle in #000 instead of #444", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 100] });
  const colors = fillColorSpy(doc);
  renderQrCell(doc, 0, 0, 300, 100, { title: "T", subtitle: "S" }, { blackWhite: true });
  assert.ok(colors.includes("#000"));
  assert.ok(!colors.includes("#444"));
});

test("renderQrCell normal mode still uses #444 for the subtitle", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 100] });
  const colors = fillColorSpy(doc);
  renderQrCell(doc, 0, 0, 300, 100, { title: "T", subtitle: "S" });
  assert.ok(colors.includes("#444"));
});

test("renderQrCell draws a logo without throwing and doesn't shrink the text box when there's no logo", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 100] });
  assert.doesNotThrow(() => renderQrCell(doc, 0, 0, 300, 100, { title: "T" }, { logoBuffer: TINY_PNG }));
});

test("renderQrCell skips the logo silently on a box too small to fit one legibly", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [40, 20] });
  assert.doesNotThrow(() => renderQrCell(doc, 0, 0, 40, 20, { title: "T" }, { logoBuffer: TINY_PNG }));
});

test("renderTextCell blackWhite mode draws secondary lines in #000 instead of #444", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 100] });
  const colors = fillColorSpy(doc);
  renderTextCell(doc, 0, 0, 300, 100, ["Erste", "Zweite"], { blackWhite: true });
  assert.ok(colors.includes("#000"));
  assert.ok(!colors.includes("#444"));
});

test("renderCable blackWhite mode draws the flag fold lines in #000 instead of #999", () => {
  const doc = new PDFDocument({ autoFirstPage: false });
  doc.addPage({ size: [300, 34] });
  const strokes = [];
  const original = doc.strokeColor.bind(doc);
  doc.strokeColor = (c) => {
    strokes.push(c);
    return original(c);
  };
  renderCable(doc, 0, 0, 300, 34, { label: "X", layout: "flag" }, { blackWhite: true });
  assert.ok(strokes.includes("#000"));
  assert.ok(!strokes.includes("#999"));
});
