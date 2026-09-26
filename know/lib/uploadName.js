"use strict";
// Multer/busboy liefert Dateinamen als latin1 gelesene Bytes — „Prüfbericht_ä.pdf“ käme als
// „PrÃ¼fbericht_Ã¤.pdf“ an (dieselbe Falle wurde im Portal behoben). Nur umdeuten, wenn das
// Ergebnis gültiges UTF-8 ist; reine ASCII-Namen bleiben unverändert.
function decodeUploadName(name) {
  const raw = String(name || "");
  if (!/[\u0080-\u00ff]/.test(raw)) return raw;
  const decoded = Buffer.from(raw, "latin1").toString("utf8");
  return decoded.includes("\ufffd") ? raw : decoded;
}

module.exports = { decodeUploadName };
