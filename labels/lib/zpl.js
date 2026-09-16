// Simple ZPL (Zebra Programming Language) text export — native printer commands (^BQ for QR,
// ^BC for Code128, ...) rather than an embedded raster image, since that's both simpler to
// generate and how a Zebra printer actually expects to receive a label (much faster to print,
// no image decoding). Only offered for "single" (fixed die-cut) formats — a Zebra desktop
// printer's normal use case, and it sidesteps re-deriving a tape's variable per-entry length in
// dots for a "einfacher Typ" (simple) export that isn't meant to be pixel-exact anyway.
const ZPL_DPI = 203; // the common default resolution for desktop Zebra printers (203 or 300 dpi)

function mmToDots(mm) {
  return Math.round((mm / 25.4) * ZPL_DPI);
}

// ZPL uses ^ and ~ as its own command prefixes — strip them from user-supplied text so a label
// value can never inject additional ZPL commands into the print stream.
function escapeZpl(text) {
  return String(text || "").replace(/[\^~]/g, "");
}

const BARCODE_COMMANDS = {
  qr: (content) => [`^BQN,2,4`, `^FDMA,${content}^FS`],
  code128: (content) => [`^BCN,60,N,N,N`, `^FD${content}^FS`],
  code39: (content) => [`^B3N,N,60`, `^FD${content}^FS`],
  ean13: (content) => [`^BEN,60,Y,N`, `^FD${content}^FS`],
  datamatrix: (content) => [`^BXN,6`, `^FD${content}^FS`],
};

function zplLabel(widthDots, heightDots, bodyLines) {
  // ^CI28 schaltet den Drucker auf UTF-8 — ohne das druckt ein Zebra mit Standard-Codepage 850 den
  // Mittelpunkt (·) und Umlaute in den Feldtexten als zwei Fremdzeichen.
  return [`^XA`, `^CI28`, `^PW${widthDots}`, `^LL${heightDots}`, ...bodyLines, `^XZ`].join("\n");
}

function zplForCodeEntry(format, item, codeType) {
  const widthDots = mmToDots(format.label.width);
  const heightDots = mmToDots(format.label.height);
  const margin = Math.max(10, Math.round(widthDots * 0.05));
  const codeSize = Math.round(Math.min(widthDots, heightDots) * 0.4);
  const textX = margin + codeSize + margin;
  const cmd = BARCODE_COMMANDS[codeType] || BARCODE_COMMANDS.qr;
  const body = [`^FO${margin},${margin}`, ...cmd(escapeZpl(item.qrContent)), `^FO${textX},${margin}^A0N,32,32^FD${escapeZpl(item.title)}^FS`];
  if (item.subtitle) body.push(`^FO${textX},${margin + 40}^A0N,24,24^FD${escapeZpl(item.subtitle)}^FS`);
  return zplLabel(widthDots, heightDots, body);
}

function zplForTextEntry(format, lines) {
  const widthDots = mmToDots(format.label.width);
  const heightDots = mmToDots(format.label.height);
  const margin = Math.max(10, Math.round(widthDots * 0.08));
  const body = [];
  let y = margin;
  lines.forEach((line, i) => {
    const size = i === 0 ? 36 : 24;
    body.push(`^FO${margin},${y}^A0N,${size},${size}^FD${escapeZpl(line)}^FS`);
    y += size + 10;
  });
  return zplLabel(widthDots, heightDots, body);
}

// `kind`: "text" for device/socket/shelf entries (`item.lines`), "code" for everything else
// (`item.qrContent`/`item.title`/`item.subtitle`).
function buildZplDocument(format, entries, kind, codeType) {
  return entries.map((item) => (kind === "text" ? zplForTextEntry(format, item.lines) : zplForCodeEntry(format, item, codeType))).join("\n");
}

module.exports = { ZPL_DPI, mmToDots, escapeZpl, buildZplDocument };
