// Dokumente <-> PDF über LibreOffice headless (soffice). Jede Anfrage bekommt ein eigenes,
// frisches Benutzerprofil (-env:UserInstallation) in einem eigenen Temp-Verzeichnis — sonst
// verklemmen sich parallele soffice-Aufrufe gegenseitig auf demselben Profil-Lock.
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { runProcess, tmpSubdir, rmrf } = require("./lib");

const CATEGORY_TARGETS = {
  text: ["pdf", "docx", "odt"],
  sheet: ["pdf", "xlsx", "ods"],
  slide: ["pdf", "pptx", "odp"],
  pdf: ["docx"],
};
const EXT_CATEGORY = {
  docx: "text", doc: "text", odt: "text", rtf: "text",
  xlsx: "sheet", xls: "sheet", ods: "sheet",
  pptx: "slide", ppt: "slide", odp: "slide",
  pdf: "pdf",
};
const CATEGORY_LABELS = { text: "Textdokument", sheet: "Tabelle", slide: "Präsentation", pdf: "PDF" };

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

function categoryFor(ext) {
  return EXT_CATEGORY[(ext || "").toLowerCase().replace(/^\./, "")] || null;
}
function targetsFor(ext) {
  const cat = categoryFor(ext);
  const e = (ext || "").toLowerCase().replace(/^\./, "");
  return cat ? CATEGORY_TARGETS[cat].filter((t) => t !== e) : [];
}
function labelFor(ext) {
  return CATEGORY_LABELS[categoryFor(ext)] || "";
}

async function convert(buf, ext, target) {
  const e = (ext || "").toLowerCase().replace(/^\./, "");
  const t = (target || "").toLowerCase().replace(/^\./, "");
  const cat = categoryFor(e);
  if (!cat) throw userErr(`Dateityp .${e || "?"} wird nicht unterstützt.`);
  if (!CATEGORY_TARGETS[cat].includes(t)) throw userErr("Ungültiges Zielformat.");
  if (e === t) throw userErr("Quelle und Ziel sind gleich.");

  const dir = tmpSubdir();
  const profileDir = path.join(dir, "profile");
  const inPath = path.join(dir, `in.${e}`);
  await fsp.writeFile(inPath, buf);
  try {
    await runProcess(
      "soffice",
      [
        "--headless",
        "--norestore",
        "--invisible",
        "--nodefault",
        "--nolockcheck",
        "--nologo",
        `-env:UserInstallation=file://${profileDir}`,
        "--convert-to",
        t,
        "--outdir",
        dir,
        inPath,
      ],
      { timeoutMs: 90000 }
    );
    const outPath = path.join(dir, `in.${t}`);
    if (!fs.existsSync(outPath)) throw userErr("Umwandlung fehlgeschlagen — ist die Datei wirklich gültig?");
    return await fsp.readFile(outPath);
  } finally {
    rmrf(dir);
  }
}

module.exports = { categoryFor, targetsFor, labelFor, convert };
