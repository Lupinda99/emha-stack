const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const sharp = require("sharp");
const ocr = require("../ocr");
const { imagesToPdf } = require("../pdftools");

function hasBinary(cmd) {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// tesseract/pdftoppm only exist inside the Docker image — these are the real integration tests
// for OCR and are expected to skip on a plain dev machine.
test("ocrImage extracts text from a rendered PNG (skipped without tesseract)", async (t) => {
  if (!hasBinary("tesseract")) {
    t.skip("tesseract not available in this environment (present in the Docker image)");
    return;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="150">
    <rect width="100%" height="100%" fill="white"/>
    <text x="20" y="90" font-family="DejaVu Sans" font-size="48" fill="black">HELLO WORLD</text>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const { buf, ext } = await ocr.ocrImage(png, "png", ["eng"], "text");
  assert.equal(ext, "txt");
  assert.match(buf.toString("utf8").toUpperCase(), /HELLO WORLD/);
});

test("ocrImage produces a searchable PDF (skipped without tesseract)", async (t) => {
  if (!hasBinary("tesseract")) {
    t.skip("tesseract not available in this environment (present in the Docker image)");
    return;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="150">
    <rect width="100%" height="100%" fill="white"/>
    <text x="20" y="90" font-family="DejaVu Sans" font-size="48" fill="black">TEST PDF</text>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const { buf, ext } = await ocr.ocrImage(png, "png", ["eng"], "pdf");
  assert.equal(ext, "pdf");
  assert.equal(buf.slice(0, 5).toString("latin1"), "%PDF-");
});

test("ocrPdf runs page-by-page and merges results (skipped without tesseract/pdftoppm)", async (t) => {
  if (!hasBinary("tesseract") || !hasBinary("pdftoppm")) {
    t.skip("tesseract/pdftoppm not available in this environment (present in the Docker image)");
    return;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="150">
    <rect width="100%" height="100%" fill="white"/>
    <text x="20" y="90" font-family="DejaVu Sans" font-size="48" fill="black">PAGE ONE</text>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const pdf = await imagesToPdf([png]);
  const { buf, ext } = await ocr.ocrPdf(pdf, ["eng"], "text");
  assert.equal(ext, "txt");
  assert.match(buf.toString("utf8").toUpperCase(), /PAGE ONE/);
});

test("ocrPdf enforces the max-pages limit", async (t) => {
  if (!hasBinary("pdftoppm")) {
    t.skip("pdftoppm not available in this environment (present in the Docker image)");
    return;
  }
  const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "white" } }).png().toBuffer();
  const pages = new Array(ocr.MAX_OCR_PAGES + 1).fill(png);
  const pdf = await imagesToPdf(pages);
  await assert.rejects(() => ocr.ocrPdf(pdf, ["eng"], "text"), new RegExp(`${ocr.MAX_OCR_PAGES} Seiten`));
});

test("pdfPageCount liest die Seitenzahl, ohne zu rastern (skipped without pdfinfo)", async (t) => {
  if (!hasBinary("pdfinfo")) {
    t.skip("pdfinfo not available in this environment (present in the Docker image)");
    return;
  }
  const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "white" } }).png().toBuffer();
  const pdf = await imagesToPdf(new Array(3).fill(png));
  const dir = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "ocr-pages-"));
  const p = path.join(dir, "in.pdf");
  await require("node:fs/promises").writeFile(p, pdf);
  assert.equal(await ocr.pdfPageCount(p), 3);
});

test("ocrPdf lehnt ein zu grosses PDF ab, bevor es gerastert wird (skipped without pdfinfo)", async (t) => {
  if (!hasBinary("pdfinfo")) {
    t.skip("pdfinfo not available in this environment (present in the Docker image)");
    return;
  }
  const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "white" } }).png().toBuffer();
  const pdf = await imagesToPdf(new Array(ocr.MAX_OCR_PAGES + 1).fill(png));
  const started = Date.now();
  await assert.rejects(() => ocr.ocrPdf(pdf, ["eng"], "text"), new RegExp(`${ocr.MAX_OCR_PAGES} Seiten`));
  // Die Ablehnung kommt aus pdfinfo, nicht aus einem kompletten pdftoppm-Lauf — deshalb schnell.
  assert.ok(Date.now() - started < 15000, "Ablehnung dauerte zu lange, es wurde offenbar doch gerastert");
});
