// Zeichensatz (ANSI/CP1252/ISO-8859-1 <-> UTF-8, mit/ohne BOM) und Zeilenenden (CRLF <-> LF)
// für Textdateien aus alten TK-Anlagen/CRM-Exporten — mit Erkennung, damit man vor dem Umwandeln
// sieht, was man eigentlich hat.
const iconv = require("iconv-lite");
const { isValidUtf8 } = require("./lib");

const ENCODING_ICONV_NAME = { "utf-8": "utf8", "windows-1252": "windows-1252", "iso-8859-1": "latin1" };
const ENCODING_LABELS = {
  "utf-8-bom": "UTF-8 (mit BOM)",
  "utf-8": "UTF-8",
  "windows-1252": "Windows-1252 (ANSI)",
  "iso-8859-1": "ISO-8859-1 (Latin-1)",
};

function hasBom(buf) {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

function detectLineEnding(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const bareLf = (text.match(/(?<!\r)\n/g) || []).length;
  const bareCr = (text.match(/\r(?!\n)/g) || []).length;
  const kinds = [crlf && "crlf", bareLf && "lf", bareCr && "cr"].filter(Boolean);
  if (kinds.length === 0) return "keine";
  if (kinds.length > 1) return "gemischt";
  return kinds[0];
}

// windows-1252 and iso-8859-1 are both always "decodable" (every byte maps to something), so the
// only real signal is whether the bytes are valid UTF-8 or not — cannot tell 1252 from 8859-1
// from bytes alone; windows-1252 is assumed since that's what Windows-era exports actually use.
function detect(buf) {
  const bom = hasBom(buf);
  const body = bom ? buf.subarray(3) : buf;
  const encoding = isValidUtf8(body) ? (bom ? "utf-8-bom" : "utf-8") : "windows-1252";
  const text = decodeWith(buf, encoding);
  return {
    encoding,
    encodingLabel: ENCODING_LABELS[encoding],
    lineEnding: detectLineEnding(text),
    sizeBytes: buf.length,
    preview: text.slice(0, 4000),
  };
}

function decodeWith(buf, encoding) {
  if (encoding === "utf-8-bom" || encoding === "utf-8") {
    return (hasBom(buf) ? buf.subarray(3) : buf).toString("utf8");
  }
  return iconv.decode(buf, ENCODING_ICONV_NAME[encoding] || "windows-1252");
}

function convert(buf, { fromEncoding, toEncoding, toLineEnding, addBom }) {
  const from = fromEncoding || detect(buf).encoding;
  let text = decodeWith(buf, from);
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (toLineEnding === "crlf") text = text.replace(/\n/g, "\r\n");
  else if (toLineEnding === "cr") text = text.replace(/\n/g, "\r");

  const to = toEncoding || "utf-8";
  let out = to === "utf-8" ? Buffer.from(text, "utf8") : iconv.encode(text, ENCODING_ICONV_NAME[to] || "windows-1252");
  if (to === "utf-8" && addBom) out = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), out]);
  return out;
}

module.exports = { detect, convert, detectLineEnding, ENCODING_LABELS };
