// OCR über Tesseract: Bilder direkt, PDFs werden zuerst mit Poppler (pdftoppm) je Seite in PNGs
// gerastert und dann Seite für Seite erkannt — als durchsuchbares PDF (Bild + unsichtbarer
// Textlayer, danach mit pdf-lib zu einer Datei zusammengeführt) oder als reiner Text.
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { runProcess, tmpSubdir, rmrf } = require("./lib");
const { mergePdfs } = require("./pdftools");

const ALLOWED_LANGS = new Set(["deu", "eng"]);
const MAX_OCR_PAGES = 50;

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

function langArg(langs) {
  const list = (Array.isArray(langs) ? langs : [langs]).filter((l) => ALLOWED_LANGS.has(l));
  return list.length ? list.join("+") : "deu+eng";
}

// Runs tesseract on one already-rasterized image file, returns the produced bytes.
async function ocrOneImage(imgPath, dir, base, langs, outputType) {
  const outBase = path.join(dir, base);
  await runProcess("tesseract", [imgPath, outBase, "-l", langArg(langs), outputType === "pdf" ? "pdf" : "txt"], {
    timeoutMs: 60000,
  });
  const outPath = outputType === "pdf" ? `${outBase}.pdf` : `${outBase}.txt`;
  if (!fs.existsSync(outPath)) throw userErr("OCR hat kein Ergebnis erzeugt.");
  return fsp.readFile(outPath, outputType === "pdf" ? undefined : "utf8");
}

async function ocrImage(buf, ext, langs, outputType) {
  const dir = tmpSubdir();
  const inPath = path.join(dir, `in.${(ext || "png").toLowerCase().replace(/^\./, "")}`);
  await fsp.writeFile(inPath, buf);
  try {
    const result = await ocrOneImage(inPath, dir, "out", langs, outputType);
    return outputType === "pdf" ? { buf: result, ext: "pdf" } : { buf: Buffer.from(result, "utf8"), ext: "txt" };
  } catch (err) {
    if (err.userFacing) throw err;
    throw userErr("OCR fehlgeschlagen — ist die Datei wirklich ein Bild?");
  } finally {
    rmrf(dir);
  }
}

async function ocrPdf(buf, langs, outputType) {
  const dir = tmpSubdir();
  const inPath = path.join(dir, "in.pdf");
  await fsp.writeFile(inPath, buf);
  try {
    await runProcess("pdftoppm", ["-png", "-r", "200", inPath, path.join(dir, "page")], { timeoutMs: 180000 });
    const pages = (await fsp.readdir(dir)).filter((f) => f.startsWith("page") && f.endsWith(".png")).sort();
    if (pages.length === 0) throw userErr("Keine Seiten gefunden — ist die Datei wirklich ein PDF?");
    if (pages.length > MAX_OCR_PAGES) {
      throw userErr(`PDF hat ${pages.length} Seiten — OCR ist auf ${MAX_OCR_PAGES} Seiten pro Lauf begrenzt.`);
    }

    if (outputType === "text") {
      const parts = [];
      for (const p of pages) {
        const base = p.replace(/\.png$/, "");
        const text = await ocrOneImage(path.join(dir, p), dir, `${base}-ocr`, langs, "text");
        parts.push(text.trim());
      }
      return { buf: Buffer.from(parts.join("\n\n----- Seitenumbruch -----\n\n"), "utf8"), ext: "txt" };
    }

    const pdfBuffers = [];
    for (const p of pages) {
      const base = p.replace(/\.png$/, "");
      pdfBuffers.push(await ocrOneImage(path.join(dir, p), dir, `${base}-ocr`, langs, "pdf"));
    }
    return { buf: await mergePdfs(pdfBuffers), ext: "pdf" };
  } finally {
    rmrf(dir);
  }
}

module.exports = { ocrImage, ocrPdf, MAX_OCR_PAGES, ALLOWED_LANGS };
