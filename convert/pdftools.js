// PDF-Werkzeuge: zusammenführen/teilen/drehen/Seiten entfernen und Metadaten laufen rein über
// pdf-lib (reines JS, keine externen Prozesse). Komprimieren (Ghostscript), PDF->Bilder (Poppler
// pdftoppm) und Passwort setzen/entfernen (qpdf) brauchen die jeweiligen CLI-Werkzeuge aus dem
// Image, laufen aber immer über runProcess (Argument-Array, Timeout, kein Shell-String).
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { PDFDocument } = require("pdf-lib");
const { runProcess, tmpPath, tmpSubdir, rmrf } = require("./lib");

async function loadPdf(buf) {
  try {
    return await PDFDocument.load(buf, { ignoreEncryption: false });
  } catch (err) {
    if (String(err.message || "").toLowerCase().includes("encrypted")) {
      const e = new Error("PDF ist passwortgeschützt — bitte zuerst das Passwort entfernen.");
      e.userFacing = true;
      throw e;
    }
    const e = new Error("Datei ist kein gültiges PDF.");
    e.userFacing = true;
    throw e;
  }
}

async function getInfo(buf) {
  const doc = await loadPdf(buf);
  return { pageCount: doc.getPageCount() };
}

async function mergePdfs(buffers) {
  const out = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await loadPdf(buf);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return Buffer.from(await out.save());
}

// "1-3,5,7-9" (1-based, inclusive) -> [[0,1,2],[4],[6,7,8]], validated against pageCount.
function parseRanges(rangeStr, pageCount) {
  const groups = String(rangeStr || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (groups.length === 0) throw Object.assign(new Error("Bitte mindestens einen Seitenbereich angeben."), { userFacing: true });
  return groups.map((g) => {
    const m = g.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw Object.assign(new Error(`Ungültiger Seitenbereich: "${g}"`), { userFacing: true });
    const start = parseInt(m[1], 10);
    const end = m[2] ? parseInt(m[2], 10) : start;
    if (start < 1 || end < start || end > pageCount) {
      throw Object.assign(new Error(`Seitenbereich "${g}" liegt außerhalb von 1-${pageCount}.`), { userFacing: true });
    }
    const idx = [];
    for (let p = start; p <= end; p++) idx.push(p - 1);
    return idx;
  });
}

async function splitPdf(buf, rangeStr) {
  const src = await loadPdf(buf);
  const groups = parseRanges(rangeStr, src.getPageCount());
  const results = [];
  for (const idx of groups) {
    const out = await PDFDocument.create();
    const pages = await out.copyPages(src, idx);
    pages.forEach((p) => out.addPage(p));
    const first = idx[0] + 1;
    const last = idx[idx.length - 1] + 1;
    const name = first === last ? `seite-${first}.pdf` : `seiten-${first}-${last}.pdf`;
    results.push({ name, buf: Buffer.from(await out.save()) });
  }
  return results;
}

// rotations: { "0": 90, "3": 180 } — 0-based page index -> additional clockwise degrees (must be
// a multiple of 90). Pages not listed are left as-is.
async function rotatePages(buf, rotations) {
  const doc = await loadPdf(buf);
  const pages = doc.getPages();
  for (const [idxStr, degrees] of Object.entries(rotations || {})) {
    const idx = parseInt(idxStr, 10);
    const deg = parseInt(degrees, 10);
    if (!Number.isInteger(idx) || idx < 0 || idx >= pages.length) continue;
    if (![90, 180, 270, -90, -180, -270].includes(deg)) continue;
    const page = pages[idx];
    const current = page.getRotation().angle;
    page.setRotation({ angle: (current + deg + 360) % 360, type: "degrees" });
  }
  return Buffer.from(await doc.save());
}

async function removePages(buf, pageIndices) {
  const doc = await loadPdf(buf);
  const total = doc.getPageCount();
  const toRemove = new Set(pageIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < total));
  if (toRemove.size >= total) {
    throw Object.assign(new Error("Es müssen mindestens eine Seite übrig bleiben."), { userFacing: true });
  }
  // Remove highest index first so earlier indices stay valid.
  [...toRemove].sort((a, b) => b - a).forEach((i) => doc.removePage(i));
  return Buffer.from(await doc.save());
}

async function getMetadata(buf) {
  const doc = await loadPdf(buf);
  return {
    title: doc.getTitle() || "",
    author: doc.getAuthor() || "",
    subject: doc.getSubject() || "",
    keywords: (doc.getKeywords() || "").toString(),
    creator: doc.getCreator() || "",
    producer: doc.getProducer() || "",
    creationDate: doc.getCreationDate() ? doc.getCreationDate().toISOString() : "",
    modificationDate: doc.getModificationDate() ? doc.getModificationDate().toISOString() : "",
    pageCount: doc.getPageCount(),
  };
}

async function setMetadata(buf, fields) {
  const doc = await loadPdf(buf);
  if (fields.title !== undefined) doc.setTitle(fields.title);
  if (fields.author !== undefined) doc.setAuthor(fields.author);
  if (fields.subject !== undefined) doc.setSubject(fields.subject);
  if (fields.keywords !== undefined) doc.setKeywords(fields.keywords ? [fields.keywords] : []);
  if (fields.creator !== undefined) doc.setCreator(fields.creator);
  if (fields.producer !== undefined) doc.setProducer(fields.producer);
  return Buffer.from(await doc.save());
}

async function stripMetadata(buf) {
  return setMetadata(buf, { title: "", author: "", subject: "", keywords: "", creator: "", producer: "" });
}

const GS_LEVELS = { screen: "/screen", ebook: "/ebook", printer: "/printer" };
async function compressPdf(buf, level) {
  const setting = GS_LEVELS[level] || GS_LEVELS.ebook;
  const inPath = tmpPath("pdf");
  const outPath = tmpPath("pdf");
  await fsp.writeFile(inPath, buf);
  try {
    await runProcess(
      "gs",
      [
        "-sDEVICE=pdfwrite",
        "-dCompatibilityLevel=1.5",
        `-dPDFSETTINGS=${setting}`,
        "-dNOPAUSE",
        "-dBATCH",
        "-dSAFER",
        `-sOutputFile=${outPath}`,
        inPath,
      ],
      { timeoutMs: 120000 }
    );
    return await fsp.readFile(outPath);
  } finally {
    rmrf(inPath);
    rmrf(outPath);
  }
}

async function pdfToImages(buf, format, dpi) {
  const dir = tmpSubdir();
  const inPath = path.join(dir, "in.pdf");
  await fsp.writeFile(inPath, buf);
  const fmt = format === "jpeg" ? "jpeg" : "png";
  try {
    await runProcess("pdftoppm", [`-${fmt}`, "-r", String(Math.min(Math.max(parseInt(dpi, 10) || 150, 50), 600)), inPath, path.join(dir, "page")], {
      timeoutMs: 120000,
    });
    const files = (await fsp.readdir(dir)).filter((f) => f.startsWith("page")).sort();
    const results = [];
    for (const f of files) {
      results.push({ name: f, buf: await fsp.readFile(path.join(dir, f)) });
    }
    if (results.length === 0) throw Object.assign(new Error("Keine Seiten erzeugt."), { userFacing: true });
    return results;
  } finally {
    rmrf(dir);
  }
}

// Images -> one PDF, in upload order. Each image is first normalized to JPEG via sharp (pdf-lib
// only embeds JPEG or PNG directly) so any input sharp can decode works here.
async function imagesToPdf(buffers) {
  const sharp = require("sharp");
  const doc = await PDFDocument.create();
  for (const buf of buffers) {
    const jpeg = await sharp(buf).rotate().jpeg({ quality: 92 }).toBuffer();
    const meta = await sharp(jpeg).metadata();
    const img = await doc.embedJpg(jpeg);
    const page = doc.addPage([meta.width, meta.height]);
    page.drawImage(img, { x: 0, y: 0, width: meta.width, height: meta.height });
  }
  return Buffer.from(await doc.save());
}

// A7-Audit (pdftools.js:206/223): ein Passwort direkt in argv steht fuer jeden mit Leserechten
// auf den Prozess in /proc/<pid>/cmdline -- bei certs.js war das schon vermieden (Umgebungsvariable
// statt argv). qpdf liest eine @datei zeilenweise als eigene Argumente (kein Shell dazwischen,
// keine Escaping-Fallstricke, und ein Wert, der selbst mit "@" beginnt, wird NICHT nochmal als
// Datei expandiert -- nur an der obersten Kommandozeile). Die Datei bekommt 0600 und wird sofort
// danach geloescht, genau wie die PDF-Temp-Dateien.
function assertNoNewline(password) {
  if (/[\r\n]/.test(password)) {
    const e = new Error("Passwort darf keinen Zeilenumbruch enthalten.");
    e.userFacing = true;
    throw e;
  }
}
async function writeQpdfArgFile(lines) {
  const p = tmpPath("txt");
  await fsp.writeFile(p, lines.join("\n") + "\n", { mode: 0o600 });
  return p;
}

async function protectPdf(buf, password) {
  assertNoNewline(password);
  const inPath = tmpPath("pdf");
  const outPath = tmpPath("pdf");
  let argFile;
  await fsp.writeFile(inPath, buf);
  try {
    argFile = await writeQpdfArgFile(["--encrypt", password, password, "256", "--", inPath, outPath]);
    await runProcess("qpdf", [`@${argFile}`], { timeoutMs: 60000 });
    return await fsp.readFile(outPath);
  } catch (err) {
    const e = new Error("Passwort konnte nicht gesetzt werden.");
    e.userFacing = true;
    throw e;
  } finally {
    rmrf(inPath);
    rmrf(outPath);
    rmrf(argFile);
  }
}

async function unprotectPdf(buf, password) {
  assertNoNewline(password);
  const inPath = tmpPath("pdf");
  const outPath = tmpPath("pdf");
  let argFile;
  await fsp.writeFile(inPath, buf);
  try {
    argFile = await writeQpdfArgFile([`--password=${password}`, "--decrypt", "--", inPath, outPath]);
    await runProcess("qpdf", [`@${argFile}`], { timeoutMs: 60000 });
    return await fsp.readFile(outPath);
  } catch (err) {
    const e = new Error("Falsches Passwort oder Datei ist nicht verschlüsselt.");
    e.userFacing = true;
    throw e;
  } finally {
    rmrf(inPath);
    rmrf(outPath);
    rmrf(argFile);
  }
}

module.exports = {
  getInfo,
  mergePdfs,
  splitPdf,
  parseRanges,
  rotatePages,
  removePages,
  getMetadata,
  setMetadata,
  stripMetadata,
  compressPdf,
  pdfToImages,
  imagesToPdf,
  protectPdf,
  unprotectPdf,
};
