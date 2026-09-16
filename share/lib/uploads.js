// Upload safety checks shared by the staff "send" flow and the public file-request flow.
//
// Scope decision: the extension/magic-byte block applies to PUBLIC file-request uploads only
// (the customer -> us direction, reachable with no account at all — the actual attacker-facing
// surface, e.g. someone using an open request link to host/deliver malware). Staff-initiated
// "send" shares deliberately skip it: an IT-Dienstleister routinely has to send a customer a
// legitimate .exe/.msi installer, and treating our own staff as the threat model here would just
// break that. This is documented, not silent — see server.js call sites.
const fs = require("fs");

const BLOCKED_EXTENSIONS = new Set([
  "exe", "dll", "com", "bat", "cmd", "cpl", "scr", "msi", "msp", "msc",
  "ps1", "ps1xml", "psc1", "psm1", "vbs", "vbe", "vb", "js", "jse", "wsf", "wsh",
  "hta", "jar", "gadget", "application", "lnk", "inf", "reg", "scf", "sct", "shs", "pif", "apk", "sh",
]);

// Invisible formatting characters (bidi overrides, zero-width marks, BOM). U+202E in particular
// lets "annexe<RLO>fdp.exe" render as "annexe exe.pdf" while the real extension stays .exe, so
// they are removed before anything looks at the name.
const INVISIBLE_CHARS = /[​-‏‪-‮⁦-⁩﻿]/g;

// Shared normalization: last path segment only (defends against ../ traversal whichever separator
// style the client sends), no control/invisible characters, no leading dots, and — the important
// part — no TRAILING dots or whitespace. Windows silently drops those when saving, so "evil.hta."
// arrives here with extension "" but lands on disk as evil.hta.
function normalizeFilename(name) {
  return (String(name || "").split(/[\\/]+/).pop() || "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(INVISIBLE_CHARS, "")
    .replace(/^[\s.]+/, "")
    .slice(0, 255)
    .replace(/[\s.]+$/, "");
}

function extOf(filename) {
  // Windows alternate data streams: saving "evil.exe:harmlos.pdf" creates evil.exe and writes the
  // payload into a stream, so only the part before the first ":" decides the extension. The
  // display name keeps the colon (replaced, see sanitizeFilename) — cutting it there would mangle
  // legitimate names like "Meeting: Notizen.pdf".
  const base = normalizeFilename(filename).split(":")[0].replace(/[\s.]+$/, "");
  const m = /\.([^.]+)$/.exec(base);
  return m ? m[1].toLowerCase() : "";
}

function isBlockedExtension(filename) {
  return BLOCKED_EXTENSIONS.has(extOf(filename));
}

// Magic-byte sniff for the common "renamed .exe to .pdf" trick — catches a dangerous file even
// when its extension alone looks harmless.
function sniffDangerousBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return "Windows-Programm (PE/MZ)";
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return "Linux-Programm (ELF)";
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return "ausführbares Skript (Shebang)";
  return null;
}

// Reads just enough of the file's head to run sniffDangerousBuffer without loading it whole.
function sniffDangerousFile(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(4);
    const n = fs.readSync(fd, buf, 0, 4, 0);
    return sniffDangerousBuffer(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
}

// The stored/displayed name. Same normalization the extension check uses, so name and check can
// never disagree; ":" is not a valid Windows name character and would otherwise open a stream, so
// it is replaced rather than kept.
function sanitizeFilename(name) {
  return normalizeFilename(name).replace(/:/g, "_") || "Datei";
}

// Minimal ZIP central-directory reader: lists entry filenames without decompressing anything, so
// there's no zip-bomb exposure (only tiny metadata is read). Used to catch a blocked extension
// smuggled inside a .zip. Standard (non-Zip64) archives only — Zip64 or a directory bigger than
// the scanned tail returns null, meaning "couldn't check", not "clean"; callers should treat null
// as informational only, never as a pass.
function listZipEntryNames(filePath, maxEntries = 5000) {
  const EOCD_SIG = 0x06054b50;
  const CEN_SIG = 0x02014b50;
  const stat = fs.statSync(filePath);
  const tailSize = Math.min(stat.size, 65557); // max comment length (65535) + EOCD record (22)
  if (tailSize < 22) return null;
  const fd = fs.openSync(filePath, "r");
  try {
    const tail = Buffer.alloc(tailSize);
    fs.readSync(fd, tail, 0, tailSize, stat.size - tailSize);
    let eocdOffset = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) return null;
    const totalEntries = tail.readUInt16LE(eocdOffset + 10);
    const cdSize = tail.readUInt32LE(eocdOffset + 12);
    const cdOffset = tail.readUInt32LE(eocdOffset + 16);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) return null; // Zip64, not handled
    if (cdSize > 32 * 1024 * 1024 || totalEntries > maxEntries) return null; // sanity cap
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const names = [];
    let p = 0;
    while (p + 46 <= cd.length && names.length < totalEntries) {
      if (cd.readUInt32LE(p) !== CEN_SIG) break;
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      names.push(name);
      p += 46 + nameLen + extraLen + commentLen;
    }
    return names;
  } finally {
    fs.closeSync(fd);
  }
}

// Full check run once a public file-request upload is complete and sitting at filePath under its
// declared filename. Returns a German user-facing reason string, or null if the file is fine.
function rejectReason(filePath, filename) {
  if (isBlockedExtension(filename)) return `Dateityp „.${extOf(filename)}“ ist aus Sicherheitsgründen nicht erlaubt.`;
  const dangerous = sniffDangerousFile(filePath);
  if (dangerous) return `Datei wurde als ${dangerous} erkannt und ist aus Sicherheitsgründen nicht erlaubt.`;
  if (extOf(filename) === "zip") {
    const names = listZipEntryNames(filePath);
    if (names) {
      const bad = names.find((n) => isBlockedExtension(n));
      if (bad) return `ZIP enthält eine gesperrte Datei (${bad}) und ist aus Sicherheitsgründen nicht erlaubt.`;
    }
  }
  return null;
}

// Raster-image sniff used to validate per-share branding logo uploads. Deliberately does not
// recognize SVG — an uploaded "logo.svg" gets served back to every visitor of that share link,
// and SVG can carry <script>, so accepting it would reopen the stored-XSS class the stack's
// emoji-to-SVG cleanup moved away from. Same signatures as go/labels/doku's lib/uploads.js.
function sniffImage(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mime: "image/png", ext: "png" };
  }
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF" && (buf.toString("ascii", 3, 6) === "87a" || buf.toString("ascii", 3, 6) === "89a")) {
    return { mime: "image/gif", ext: "gif" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

module.exports = {
  BLOCKED_EXTENSIONS,
  extOf,
  isBlockedExtension,
  sniffDangerousBuffer,
  sniffDangerousFile,
  sanitizeFilename,
  listZipEntryNames,
  rejectReason,
  sniffImage,
};
