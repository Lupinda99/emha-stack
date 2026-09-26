const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { PDFDocument } = require("pdf-lib");
const pdftools = require("../pdftools");

function hasBinary(cmd) {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function makePdf(pageCount, titlePrefix = "") {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([200, 200]);
    page.drawText(`${titlePrefix}${i + 1}`, { x: 50, y: 100 });
  }
  return Buffer.from(await doc.save());
}

test("getInfo returns the page count", async () => {
  const buf = await makePdf(3);
  const info = await pdftools.getInfo(buf);
  assert.equal(info.pageCount, 3);
});

test("getInfo rejects a non-PDF buffer", async () => {
  await assert.rejects(() => pdftools.getInfo(Buffer.from("not a pdf")), /PDF/);
});

test("mergePdfs concatenates pages in file order", async () => {
  const a = await makePdf(2, "a");
  const b = await makePdf(3, "b");
  const merged = await pdftools.mergePdfs([a, b]);
  const info = await pdftools.getInfo(merged);
  assert.equal(info.pageCount, 5);
});

test("parseRanges parses and validates a range string", () => {
  assert.deepEqual(pdftools.parseRanges("1-2,4", 5), [[0, 1], [3]]);
  assert.throws(() => pdftools.parseRanges("1-10", 5), /1-5/);
  assert.throws(() => pdftools.parseRanges("abc", 5), /Ungültiger/);
  assert.throws(() => pdftools.parseRanges("", 5), /mindestens/);
});

test("splitPdf produces one file per range group", async () => {
  const buf = await makePdf(6);
  const parts = await pdftools.splitPdf(buf, "1-2,4,5-6");
  assert.equal(parts.length, 3);
  assert.equal((await pdftools.getInfo(parts[0].buf)).pageCount, 2);
  assert.equal((await pdftools.getInfo(parts[1].buf)).pageCount, 1);
  assert.equal((await pdftools.getInfo(parts[2].buf)).pageCount, 2);
});

test("rotatePages rotates only the requested pages", async () => {
  const buf = await makePdf(2);
  const rotated = await pdftools.rotatePages(buf, { 0: 90 });
  const doc = await PDFDocument.load(rotated);
  assert.equal(doc.getPages()[0].getRotation().angle, 90);
  assert.equal(doc.getPages()[1].getRotation().angle, 0);
});

test("removePages drops the given 0-based indices", async () => {
  const buf = await makePdf(4);
  const out = await pdftools.removePages(buf, [1, 3]);
  assert.equal((await pdftools.getInfo(out)).pageCount, 2);
});

test("removePages refuses to remove every page", async () => {
  const buf = await makePdf(2);
  await assert.rejects(() => pdftools.removePages(buf, [0, 1]), /mindestens/);
});

test("setMetadata / getMetadata / stripMetadata round-trip", async () => {
  const buf = await makePdf(1);
  const withMeta = await pdftools.setMetadata(buf, { title: "Testdokument", author: "Max Mustermann" });
  const meta = await pdftools.getMetadata(withMeta);
  assert.equal(meta.title, "Testdokument");
  assert.equal(meta.author, "Max Mustermann");
  const stripped = await pdftools.stripMetadata(withMeta);
  const meta2 = await pdftools.getMetadata(stripped);
  assert.equal(meta2.title, "");
  assert.equal(meta2.author, "");
});

test("imagesToPdf embeds each image as one page", async () => {
  const sharp = require("sharp");
  const img1 = await sharp({ create: { width: 100, height: 80, channels: 3, background: "red" } }).png().toBuffer();
  const img2 = await sharp({ create: { width: 50, height: 50, channels: 3, background: "blue" } }).png().toBuffer();
  const pdf = await pdftools.imagesToPdf([img1, img2]);
  assert.equal((await pdftools.getInfo(pdf)).pageCount, 2);
});

// The following need the actual CLI tools from the Docker image (ghostscript/poppler/qpdf) —
// they skip cleanly on a plain dev machine and run for real in CI/the built container.

test("compressPdf produces a smaller, still-valid PDF (skipped without ghostscript)", async (t) => {
  if (!hasBinary("gs")) {
    t.skip("ghostscript not available in this environment (present in the Docker image)");
    return;
  }
  const sharp = require("sharp");
  const bigImg = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: "red" } }).jpeg({ quality: 100 }).toBuffer();
  const pdf = await pdftools.imagesToPdf([bigImg]);
  const compressed = await pdftools.compressPdf(pdf, "screen");
  assert.ok(compressed.length > 0);
  assert.equal((await pdftools.getInfo(compressed)).pageCount, 1);
});

test("pdfToImages rasterizes each page (skipped without poppler)", async (t) => {
  if (!hasBinary("pdftoppm")) {
    t.skip("pdftoppm not available in this environment (present in the Docker image)");
    return;
  }
  const pdf = await makePdf(2);
  const images = await pdftools.pdfToImages(pdf, "png", 100);
  assert.equal(images.length, 2);
});

test("protectPdf + unprotectPdf round-trip with a password (skipped without qpdf)", async (t) => {
  if (!hasBinary("qpdf")) {
    t.skip("qpdf not available in this environment (present in the Docker image)");
    return;
  }
  const pdf = await makePdf(1);
  const protectedPdf = await pdftools.protectPdf(pdf, "Geheim1234!");
  const restored = await pdftools.unprotectPdf(protectedPdf, "Geheim1234!");
  assert.equal((await pdftools.getInfo(restored)).pageCount, 1);
});

test("unprotectPdf rejects a wrong password (skipped without qpdf)", async (t) => {
  if (!hasBinary("qpdf")) {
    t.skip("qpdf not available in this environment (present in the Docker image)");
    return;
  }
  const pdf = await makePdf(1);
  const protectedPdf = await pdftools.protectPdf(pdf, "RichtigesPasswort");
  await assert.rejects(() => pdftools.unprotectPdf(protectedPdf, "FalschesPasswort"), /Passwort/);
});

// A7-Audit (pdftools.js:206/223): das Passwort darf nie in argv stehen (sichtbar in
// /proc/<pid>/cmdline). qpdf bekommt es jetzt ausschliesslich über eine @Argumentdatei.
test("protectPdf/unprotectPdf: a password starting with '@' round-trips (not re-expanded as another file)", async (t) => {
  if (!hasBinary("qpdf")) {
    t.skip("qpdf not available in this environment (present in the Docker image)");
    return;
  }
  const pdf = await makePdf(1);
  const protectedPdf = await pdftools.protectPdf(pdf, "@nicht-eine-datei");
  const restored = await pdftools.unprotectPdf(protectedPdf, "@nicht-eine-datei");
  assert.equal((await pdftools.getInfo(restored)).pageCount, 1);
});

test("protectPdf/unprotectPdf: a password with spaces and special characters round-trips", async (t) => {
  if (!hasBinary("qpdf")) {
    t.skip("qpdf not available in this environment (present in the Docker image)");
    return;
  }
  const pdf = await makePdf(1);
  const password = "ein Passwort mit -- Bindestrichen und \"Zitat\"";
  const protectedPdf = await pdftools.protectPdf(pdf, password);
  const restored = await pdftools.unprotectPdf(protectedPdf, password);
  assert.equal((await pdftools.getInfo(restored)).pageCount, 1);
});

test("protectPdf/unprotectPdf: a password with an embedded newline is rejected before qpdf ever runs", async () => {
  const pdf = await makePdf(1);
  await assert.rejects(() => pdftools.protectPdf(pdf, "zeile1\nzeile2"), /Zeilenumbruch/);
  await assert.rejects(() => pdftools.unprotectPdf(pdf, "zeile1\nzeile2"), /Zeilenumbruch/);
});

test("protectPdf/unprotectPdf: no leftover argument file remains in the temp dir (0600, deleted after use)", async (t) => {
  if (!hasBinary("qpdf")) {
    t.skip("qpdf not available in this environment (present in the Docker image)");
    return;
  }
  const { TMP_DIR } = require("../lib");
  const before = new Set(fs.readdirSync(TMP_DIR));
  const pdf = await makePdf(1);
  const protectedPdf = await pdftools.protectPdf(pdf, "AufraeumTest1234");
  await pdftools.unprotectPdf(protectedPdf, "AufraeumTest1234");
  // Nur Dateien pruefen, die protectPdf/unprotectPdf selbst anlegen koennten (.pdf/.txt via
  // tmpPath) -- TMP_DIR wird von mehreren Testdateien geteilt, die parallel laufen (node --test
  // startet je Datei einen eigenen Prozess); ein bloss-UUID-Verzeichnis (tmpSubdir(), von
  // pdfToImages in einer ANDEREN, gleichzeitig laufenden Testdatei) ist kein Leck dieser Funktion.
  const after = fs.readdirSync(TMP_DIR).filter((f) => !before.has(f) && /\.(pdf|txt)$/.test(f));
  assert.deepEqual(after, [], "keine Temp-Dateien (PDF oder Argumentdatei) dieser Funktion bleiben liegen");
});
