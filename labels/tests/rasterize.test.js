const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const PDFDocument = require("pdfkit");
const { rasterizePdfToPngs } = require("../lib/rasterize");

// Ghostscript is an apk system package installed in the real Docker image, not an npm
// dependency — a plain `node:20-alpine` dev/test container won't have it. Skip gracefully rather
// than failing everywhere `gs` isn't installed; these run for real as part of the container-level
// export smoke test against the actual built image.
function hasGhostscript() {
  try {
    execFileSync("gs", ["--version"]);
    return true;
  } catch {
    return false;
  }
}
const itif = hasGhostscript() ? test : test.skip;

function docToBuffer(doc) {
  return new Promise((resolve) => {
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
}

itif("rasterizes a single-page PDF into exactly one PNG buffer", async () => {
  const doc = new PDFDocument({ size: [100, 50], margin: 0 });
  doc.text("Test", 10, 10);
  const pdfBuffer = await docToBuffer(doc);
  const pngs = await rasterizePdfToPngs(pdfBuffer, 300);
  assert.equal(pngs.length, 1);
  assert.equal(pngs[0].subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});

itif("rasterizes a multi-page PDF into one PNG per page, in page order", async () => {
  const doc = new PDFDocument({ size: [100, 50], margin: 0, autoFirstPage: false });
  doc.addPage({ size: [100, 50] });
  doc.text("Page 1");
  doc.addPage({ size: [100, 50] });
  doc.text("Page 2");
  const pdfBuffer = await docToBuffer(doc);
  const pngs = await rasterizePdfToPngs(pdfBuffer, 300);
  assert.equal(pngs.length, 2);
  pngs.forEach((buf) => assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a"));
});

itif("a higher DPI produces a larger PNG file", async () => {
  const doc = new PDFDocument({ size: [200, 200], margin: 0 });
  doc.rect(0, 0, 200, 200).fill("#000");
  const pdfBuffer = await docToBuffer(doc);
  const [low] = await rasterizePdfToPngs(pdfBuffer, 72);
  const [high] = await rasterizePdfToPngs(pdfBuffer, 300);
  assert.ok(high.length > low.length);
});
