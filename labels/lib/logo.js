// Kundenlogo für eine gespeicherte Vorlage. Nur PNG/JPEG, bewusst KEIN SVG: pdfkit kann SVG nicht
// als Bild einbetten (doc.image() versteht nur Raster-Formate), ein SVG-Rasterizer wäre eine
// eigene schwere Abhängigkeit (z. B. resvg/sharp) für ein einzelnes Logo-Feld — der generelle
// Stack-Grundsatz "PNG/SVG/JPG per Magic Bytes" gilt hier also nur eingeschränkt, aus einem
// echten technischen Grund, nicht aus Bequemlichkeit.
const MAX_LOGO_BYTES = 500 * 1024;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function detectMime(buffer) {
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return "image/png";
  if (buffer.length >= JPEG_MAGIC.length && buffer.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) return "image/jpeg";
  return null;
}

// Returns { ok: true, mime, buffer } or { ok: false, error } — the caller decides how to surface
// the error (this module has no knowledge of HTTP/Express).
function validateLogo(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { ok: false, error: "Keine Logo-Datei" };
  if (buffer.length > MAX_LOGO_BYTES) {
    return { ok: false, error: `Logo zu groß (max. ${Math.floor(MAX_LOGO_BYTES / 1024)} KB)` };
  }
  const mime = detectMime(buffer);
  if (!mime) return { ok: false, error: "Nur PNG oder JPG (anhand der Datei erkannt, nicht der Endung)" };
  return { ok: true, mime, buffer };
}

module.exports = { MAX_LOGO_BYTES, detectMime, validateLogo };
