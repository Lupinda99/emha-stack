const { test } = require("node:test");
const assert = require("node:assert/strict");
const PDFDocument = require("pdfkit");
const { getFormat } = require("../lib/formats");
const {
  fitFontSize,
  renderSheetPdf,
  renderSinglePdf,
  renderTapePdf,
  measureTapeLengthMm,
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
