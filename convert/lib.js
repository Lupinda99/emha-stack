// Shared helpers for every conversion module: temp-file handling, a disk-space gate, a safe
// external-process runner (argument array, hard timeout — never a shell string), and magic-byte
// sniffing for the formats added in this session (image/audio/video keep their pre-existing
// extension-only check, documented in server.js, and are left as-is).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const TMP_DIR = "/tmp/convert-jobs";
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

const MIN_FREE_DISK = 3 * 1024 * 1024 * 1024; // 3 GB
function requireDiskSpace(req, res, next) {
  const stat = fs.statfsSync(TMP_DIR);
  if (stat.bavail * stat.bsize < MIN_FREE_DISK) {
    return res.status(507).json({ error: "Server-Speicher ist knapp — bitte später erneut versuchen." });
  }
  next();
}

function tmpPath(ext) {
  const safeExt = (ext || "").slice(0, 12).replace(/[^a-zA-Z0-9.]/g, "");
  return path.join(TMP_DIR, `${crypto.randomUUID()}${safeExt ? "." + safeExt.replace(/^\./, "") : ""}`);
}

function tmpSubdir() {
  const dir = path.join(TMP_DIR, crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function rmrf(p) {
  if (!p) return;
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    // best-effort cleanup — a leftover temp file gets swept up by the OS tmp lifecycle at worst
  }
}

// Umgebung fuer externe Werkzeuge ohne Geheimnisse (INTERNAL_SECRET u. ae.). ffmpeg, LibreOffice
// und Ghostscript verarbeiten fremde Dateien; kann eine praeparierte Datei eine lokale Datei
// einlesen (/proc/self/environ), soll dort nichts Verwertbares stehen.
function childEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/SECRET|TOKEN|PASSWORD|PASSWD|_KEY$|^KEY$|API_KEY|PRIVATE/i.test(k)) env[k] = v;
  }
  return { ...env, ...extra };
}

// Runs an external binary with an argument array and a hard timeout, so a crafted input can never
// hang a worker indefinitely or smuggle shell syntax in through a filename/option value.
function runProcess(cmd, args, { timeoutMs = 60000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, cwd, env: childEnv() }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stdout, stderr }));
      resolve({ stdout, stderr });
    });
  });
}

const OFFICE_ZIP_EXT = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp"]);
const OFFICE_OLE_EXT = new Set(["doc", "xls", "ppt", "msg"]);

function isZipMagic(buf) {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
}
function isOleMagic(buf) {
  return buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0 && buf.readUInt32BE(4) === 0xa1b11ae1;
}

// Best-effort check that the bytes match what the extension claims — not full container
// validation, just enough to reject an obviously mislabeled upload before it reaches
// LibreOffice/Ghostscript/qpdf/tesseract. Plain-text formats (csv, json, xml, yaml, ldif, eml,
// pem…) have no binary signature to check and always pass here; real validation happens when the
// actual parser/converter runs.
function sniffOk(ext, buf) {
  const e = (ext || "").toLowerCase().replace(/^\./, "");
  if (e === "pdf") return buf.slice(0, 5).toString("latin1") === "%PDF-";
  if (e === "rtf") return buf.slice(0, 5).toString("latin1") === "{\\rtf";
  if (OFFICE_ZIP_EXT.has(e)) return isZipMagic(buf);
  if (OFFICE_OLE_EXT.has(e)) return isOleMagic(buf);
  if (e === "png") return buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47;
  if (["jpg", "jpeg"].includes(e)) return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (e === "gif") return buf.slice(0, 3).toString("latin1") === "GIF";
  if (["heic", "heif"].includes(e)) return buf.length >= 12 && buf.slice(4, 8).toString("latin1") === "ftyp";
  return true;
}

// Node's Buffer.toString("utf8") silently replaces invalid byte sequences instead of throwing, so
// telling "this really is UTF-8" from "this is windows-1252 pretending" needs a manual byte-level
// walk of the UTF-8 continuation-byte rules. Shared by contacts.js and charset.js.
function isValidUtf8(buf) {
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    let n;
    if (b <= 0x7f) n = 0;
    else if ((b & 0xe0) === 0xc0) n = 1;
    else if ((b & 0xf0) === 0xe0) n = 2;
    else if ((b & 0xf8) === 0xf0) n = 3;
    else return false;
    for (let j = 1; j <= n; j++) {
      if (i + j >= buf.length || (buf[i + j] & 0xc0) !== 0x80) return false;
    }
    i += n + 1;
  }
  return true;
}

// ffmpeg erkennt das Eingabeformat am Inhalt, nicht an der Endung: eine als .mp4/.mp3 hochgeladene
// HLS-Playlist (#EXTM3U) oder ffconcat-Liste liesse ffmpeg weitere (lokale) Dateien nachladen —
// -protocol_whitelist file,pipe erlaubt "file" ja gerade. Echte Audio-/Videodateien beginnen nie
// mit diesen Texten.
function looksLikeMediaPlaylist(buf) {
  const head = buf.slice(0, 512).toString("latin1").replace(/^﻿|^\xEF\xBB\xBF/, "").trimStart().toLowerCase();
  return head.startsWith("#extm3u") || head.startsWith("ffconcat") || head.startsWith("#ext-x-") || head.startsWith("[playlist]") || head.startsWith("<?xml") || head.startsWith("<mpd");
}

module.exports = { TMP_DIR, requireDiskSpace, tmpPath, tmpSubdir, rmrf, runProcess, childEnv, looksLikeMediaPlaylist, sniffOk, isValidUtf8 };
