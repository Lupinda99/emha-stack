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

// Liest nur den Seitenbaum (Poppler, im Image vorhanden), rastert nichts. Gibt null zurueck, wenn
// pdfinfo keine Seitenzahl liefert (kaputtes oder verschluesseltes PDF) — dann greift die
// nachgelagerte Pruefung.
async function pdfPageCount(inPath) {
  const { stdout } = await runProcess("pdfinfo", [inPath], { timeoutMs: 15000 });
  const m = /^Pages:\s+(\d+)\s*$/m.exec(stdout);
  return m ? Number(m[1]) : null;
}

async function ocrPdf(buf, langs, outputType) {
  const dir = tmpSubdir();
  const inPath = path.join(dir, "in.pdf");
  await fsp.writeFile(inPath, buf);
  try {
    // Die Seitengrenze griff bisher zu spaet: pdftoppm rasterte erst das komplette PDF (bis zu
    // 180 s Rechenzeit und entsprechend viele PNGs auf der Platte) und erst danach wurde gezaehlt
    // und abgelehnt — die Grenze kostete also genau das, was sie verhindern soll. pdfinfo klaert
    // das vorher fuer einen Bruchteil davon.
    const declaredPages = await pdfPageCount(inPath).catch(() => null);
    if (declaredPages !== null && declaredPages > MAX_OCR_PAGES) {
      throw userErr(`PDF hat ${declaredPages} Seiten — OCR ist auf ${MAX_OCR_PAGES} Seiten pro Lauf begrenzt.`);
    }
    // Zusaetzlich deckelt "-l" pdftoppm selbst, falls pdfinfo nichts liefern konnte. Bewusst
    // MAX+1: so entsteht eine Seite mehr als erlaubt, die Ablehnung unten greift also weiterhin,
    // statt ein zu grosses PDF still auf die ersten MAX Seiten zu kuerzen.
    await runProcess("pdftoppm", ["-png", "-r", "200", "-l", String(MAX_OCR_PAGES + 1), inPath, path.join(dir, "page")], { timeoutMs: 180000 });
    const pages = (await fsp.readdir(dir)).filter((f) => f.startsWith("page") && f.endsWith(".png")).sort();
    if (pages.length === 0) throw userErr("Keine Seiten gefunden — ist die Datei wirklich ein PDF?");
    if (pages.length > MAX_OCR_PAGES) {
      throw userErr(`PDF hat mehr als ${MAX_OCR_PAGES} Seiten — OCR ist auf ${MAX_OCR_PAGES} Seiten pro Lauf begrenzt.`);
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

module.exports = { ocrImage, ocrPdf, pdfPageCount, MAX_OCR_PAGES, ALLOWED_LANGS };
