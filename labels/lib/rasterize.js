const { execFile } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

// Rasterizes every page of a PDF (as produced by pdfkit) to PNG at the given DPI, one buffer per
// page in page order. Shells out to Ghostscript (an apk system package, no native npm build)
// rather than pulling in a JS PDF-rendering stack — this only ever rasterizes label PDFs this
// same server just generated a moment earlier, never arbitrary/untrusted input.
//
// Ghostscript runs with a hard time limit, the same way every other external program in the stack
// is called (convert's runProcess uses execFile's `timeout` too). Without one, a gs process that
// never finishes — a pathological label sheet, a very high DPI, a Ghostscript bug — holds its
// request, its temp directory and its CPU forever. 60 s is far above a real label sheet, which
// rasterizes in well under a second.
const GS_TIMEOUT_MS = 60000;

// timeoutMs ist nur für den Test überschreibbar; die Aufrufer im Dienst lassen es weg.
async function rasterizePdfToPngs(pdfBuffer, dpi, { timeoutMs = GS_TIMEOUT_MS } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "labels-raster-"));
  const pdfPath = path.join(dir, "in.pdf");
  const outPattern = path.join(dir, "page-%03d.png");
  try {
    await fs.writeFile(pdfPath, pdfBuffer);
    await new Promise((resolve, reject) => {
      execFile(
        "gs",
        ["-dBATCH", "-dNOPAUSE", "-dQUIET", "-dSAFER", "-sDEVICE=png16m", `-r${dpi}`, `-sOutputFile=${outPattern}`, pdfPath],
        { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (!err) return resolve();
          // Bei Zeitüberschreitung tötet execFile den Prozess und meldet killed/SIGTERM — dann ist
          // stderr meist leer, deshalb eine eigene, verständliche Meldung.
          if (err.killed || err.signal) return reject(new Error(`Ghostscript abgebrochen (Zeitlimit ${Math.round(timeoutMs / 1000)}s)`));
          reject(new Error(stderr || err.message));
        }
      );
    });
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith("page-")).sort();
    if (files.length === 0) throw new Error("Ghostscript hat keine Seiten erzeugt");
    return await Promise.all(files.map((f) => fs.readFile(path.join(dir, f))));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { rasterizePdfToPngs, GS_TIMEOUT_MS };
