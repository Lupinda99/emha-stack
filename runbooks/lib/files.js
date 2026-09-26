// Datei-Uploads je Schrittfeld (Tiefe-Runde runbooks-tiefe, Audit A5 R4). Whitelist, Magic-Bytes-
// Prüfung und Namensbereinigung nach dem Muster tickets/lib/attachments.js (gekürzt auf Formate, die
// als Nachweis taugen). Die Datei auf der Platte heißt immer nach einer UUID; der Name vom Client
// steht nur in der Datenbank und im Content-Disposition beim Herunterladen.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB je Datei
const MAX_FILES_PER_FIELD = 10;

// Endung → erlaubte MIME-Typen. Bewusst NICHT dabei: .svg/.html (können Skript enthalten),
// ausführbare Formate, Makro-Formate.
const ALLOWED = {
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  pdf: ["application/pdf"],
  txt: ["text/plain"],
  log: ["text/plain", "application/octet-stream"],
  csv: ["text/csv", "text/plain", "application/vnd.ms-excel"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  odt: ["application/vnd.oasis.opendocument.text"],
  ods: ["application/vnd.oasis.opendocument.spreadsheet"],
};
const ALLOWED_EXTENSIONS = Object.keys(ALLOWED);
const EXTENSION_TEXT = ALLOWED_EXTENSIONS.map((e) => `.${e}`).join(", ");
// Inline anzeigen dürfen nur Bilder und PDF; alles andere kommt als Download.
const INLINE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"]);

function extensionOf(filename) {
  const dot = String(filename || "").lastIndexOf(".");
  if (dot <= 0) return "";
  return String(filename).slice(dot + 1).toLowerCase();
}

function safeFilename(raw) {
  const input = typeof raw === "string" ? raw : "";
  const lastSep = Math.max(input.lastIndexOf("/"), input.lastIndexOf("\\"));
  let name = lastSep === -1 ? input : input.slice(lastSep + 1);
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\x00-\x1f\x7f]/g, "").replace(/^\.+/, "").trim();
  if (!name) name = "datei";
  if (name.length > 200) {
    const ext = extensionOf(name);
    name = ext ? `${name.slice(0, 200 - ext.length - 1)}.${ext}` : name.slice(0, 200);
  }
  return name;
}

function isZipContainer(buf) {
  if (!buf || buf.length < 4) return false;
  return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) && (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08);
}
function looksLikePlainText(buf) {
  if (!buf) return false;
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b < 0x20 || b === 0x7f) return false;
  }
  return true;
}
const MAGIC_CHECKS = {
  pdf: (buf) => buf.length >= 5 && buf.slice(0, 5).toString("latin1") === "%PDF-",
  png: (buf) => buf.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => buf[i] === b),
  jpg: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  jpeg: (buf) => MAGIC_CHECKS.jpg(buf),
  gif: (buf) => buf.length >= 6 && buf.slice(0, 3).toString("latin1") === "GIF" && ["87a", "89a"].includes(buf.slice(3, 6).toString("latin1")),
  webp: (buf) => buf.length >= 12 && buf.slice(0, 4).toString("latin1") === "RIFF" && buf.slice(8, 12).toString("latin1") === "WEBP",
  docx: isZipContainer,
  xlsx: isZipContainer,
  odt: isZipContainer,
  ods: isZipContainer,
  txt: looksLikePlainText,
  log: looksLikePlainText,
  csv: looksLikePlainText,
};

// Unbekannte Endung oder fehlender Puffer → false, nie stillschweigend erlauben.
function checkMagicBytes(buffer, ext) {
  const test = MAGIC_CHECKS[String(ext || "").toLowerCase()];
  if (!test || !Buffer.isBuffer(buffer)) return false;
  try {
    return !!test(buffer);
  } catch {
    return false;
  }
}

// Vollständige Prüfung eines Uploads: Name, Endung, MIME, Größe, Magic Bytes.
// Ergebnis { value: { filename, extension, mime, size, sha256 } } | { error }.
function checkUpload({ filename, mime, buffer }) {
  const name = safeFilename(filename);
  const ext = extensionOf(name);
  if (!ext || !ALLOWED[ext]) return { error: `Dateityp „${ext || "ohne Endung"}“ ist nicht erlaubt. Erlaubt sind: ${EXTENSION_TEXT}` };
  const type = String(mime || "").split(";")[0].trim().toLowerCase();
  if (type && type !== "application/octet-stream" && !ALLOWED[ext].includes(type)) return { error: `Inhalt (${type}) passt nicht zur Endung .${ext}` };
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { error: `„${name}“ ist leer` };
  if (buffer.length > MAX_FILE_BYTES) return { error: `„${name}“ ist größer als 10 MB` };
  if (!checkMagicBytes(buffer, ext)) return { error: `„${name}“ ist keine echte .${ext}-Datei (Inhalt passt nicht zur Endung)` };
  return {
    value: {
      filename: name, extension: ext, mime: ALLOWED[ext][0], size: buffer.length,
      sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
    },
  };
}

function filesDir(dataDir) {
  return path.join(dataDir, "files");
}

function absolutePath(baseDir, relative) {
  const full = path.resolve(baseDir, relative);
  const root = path.resolve(baseDir);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

// Schreibt den Puffer unter "<runId>/<uuid>" und liefert den relativen Pfad.
function writeFile(baseDir, runId, buffer) {
  const relative = `${Number(runId)}/${crypto.randomUUID()}`;
  const full = absolutePath(baseDir, relative);
  if (!full) return null;
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buffer, { mode: 0o640 });
  return relative;
}

function removeFile(baseDir, relative) {
  const full = absolutePath(baseDir, relative);
  if (!full) return false;
  try {
    fs.unlinkSync(full);
    return true;
  } catch (err) {
    if (err.code !== "ENOENT") console.error("runbooks: Datei konnte nicht gelöscht werden:", err.message);
    return false;
  }
}

// Content-Disposition mit RFC-5987-Namen (Umlaute) und ASCII-Ersatz.
function contentDisposition(filename, inline) {
  const ascii = String(filename).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

// Endgültiges Löschen eines Kunden (Kundenstamm-Purge): die Zeilen in run_files verschwinden per
// ON DELETE CASCADE mit den Durchläufen — die Dateien auf der Platte räumt diese Hülle NACH dem
// erfolgreichen Purge weg. Umhüllt adapter.purge wie lib/db.js withPurgeMarker.
function withFileCleanup(db, adapter, baseDir) {
  const purge = adapter.purge.bind(adapter);
  const filesOf = db.prepare("SELECT f.path FROM run_files f JOIN runs r ON r.id = f.run_id WHERE r.customer_id = ?");
  adapter.purge = (localId) => {
    const paths = filesOf.all(localId).map((f) => f.path);
    const result = purge(localId);
    for (const p of paths) removeFile(baseDir, p);
    return result;
  };
  return adapter;
}

module.exports = {
  withFileCleanup,
  ALLOWED, ALLOWED_EXTENSIONS, EXTENSION_TEXT, MAX_FILE_BYTES, MAX_FILES_PER_FIELD, INLINE_TYPES,
  safeFilename, extensionOf, checkMagicBytes, checkUpload, filesDir, absolutePath, writeFile, removeFile, contentDisposition,
};
