const { execFile } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

// Rasterizes every page of a PDF (as produced by pdfkit) to PNG at the given DPI, one buffer per
// page in page order. Shells out to Ghostscript (an apk system package, no native npm build)
// rather than pulling in a JS PDF-rendering stack — this only ever rasterizes label PDFs this
// same server just generated a moment earlier, never arbitrary/untrusted input.
async function rasterizePdfToPngs(pdfBuffer, dpi) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "labels-raster-"));
  const pdfPath = path.join(dir, "in.pdf");
  const outPattern = path.join(dir, "page-%03d.png");
  try {
    await fs.writeFile(pdfPath, pdfBuffer);
    await new Promise((resolve, reject) => {
      execFile(
        "gs",
        ["-dBATCH", "-dNOPAUSE", "-dQUIET", "-dSAFER", "-sDEVICE=png16m", `-r${dpi}`, `-sOutputFile=${outPattern}`, pdfPath],
        (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve())
      );
    });
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith("page-")).sort();
    if (files.length === 0) throw new Error("Ghostscript hat keine Seiten erzeugt");
    return await Promise.all(files.map((f) => fs.readFile(path.join(dir, f))));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { rasterizePdfToPngs };
