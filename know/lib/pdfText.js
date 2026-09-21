// Textextraktion aus hochgeladenen PDFs über `pdftotext` (poppler-utils), wie convert es macht.
//
// Vorher lief das über `pdf-parse` 1.1.x, einen unbetreuten Fork mit eigenem, altem pdf.js — für
// Dateien aus Benutzerhand (Import-Upload) ein Parser mit JS-Ausführungspfaden im selben Prozess
// wie die Datenbankverbindung. pdftotext läuft als eigener Prozess mit Zeitlimit und Größendeckel;
// ein bösartiges PDF kann damit höchstens seinen eigenen Aufruf scheitern lassen.
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DEFAULTS = {
  bin: process.env.PDFTOTEXT_BIN || "pdftotext",
  timeoutMs: 30_000,
  maxBytes: 10 * 1024 * 1024, // gleicher Deckel wie importUpload in server.js
  maxOutputBytes: 8 * 1024 * 1024,
};

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function pdfToText(buffer, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  if (!Buffer.isBuffer(buffer)) return Promise.reject(httpError(400, "Keine PDF-Daten übergeben."));
  if (buffer.length > opts.maxBytes) {
    return Promise.reject(httpError(413, `PDF ist zu groß (maximal ${Math.round(opts.maxBytes / 1024 / 1024)} MB).`));
  }
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return Promise.reject(httpError(422, "Die Datei ist keine gültige PDF-Datei."));
  }

  // Über eine Temporärdatei statt stdin: pdftotext braucht wahlfreien Zugriff (xref am Dateiende)
  // und liest stdin ohnehin erst komplett in eine Datei.
  const tmp = path.join(os.tmpdir(), `know-import-${crypto.randomUUID()}.pdf`);
  return new Promise((resolve, reject) => {
    try {
      fs.writeFileSync(tmp, buffer, { mode: 0o600 });
    } catch (err) {
      return reject(err);
    }
    execFile(
      opts.bin,
      ["-enc", "UTF-8", "-nopgbrk", tmp, "-"],
      { timeout: opts.timeoutMs, maxBuffer: opts.maxOutputBytes, windowsHide: true },
      (err, stdout) => {
        fs.unlink(tmp, () => {});
        if (err) {
          if (err.code === "ENOENT") {
            // Betriebsfehler, kein Benutzerfehler: poppler-utils fehlt im Image.
            return reject(new Error(`pdftotext nicht gefunden (${opts.bin}) — poppler-utils fehlt im Image`));
          }
          if (err.killed || err.signal) {
            return reject(httpError(422, "Die PDF konnte nicht in angemessener Zeit gelesen werden (zu groß oder zu komplex)."));
          }
          if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            return reject(httpError(413, "Der Text der PDF ist zu umfangreich für den Import."));
          }
          // Exit 1 = Datei nicht lesbar, 3 = verschlüsselt/ohne Berechtigung (poppler-Konvention).
          return reject(httpError(422, "Die PDF konnte nicht gelesen werden (beschädigt oder verschlüsselt)."));
        }
        resolve(String(stdout));
      }
    );
  });
}

module.exports = { pdfToText, DEFAULTS };
