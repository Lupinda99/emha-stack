const fs = require("fs");
const path = require("path");

const UPLOAD_ROOT = process.env.UPLOAD_ROOT || "/data/uploads";
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_FILE = 100 * 1024 * 1024;
const QUOTA_BYTES = 2 * 1024 * 1024 * 1024;

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: "image/png", ext: "png" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { mime: "image/gif", ext: "gif" };
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}
function imageDimensions(buf, mime) {
  try {
    if (mime === "image/png") return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === "image/gif") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  } catch {}
  return null; // jpeg/webp dimensions omitted (not worth a parser); nullable columns.
}
function dir(kind) {
  return path.join(UPLOAD_ROOT, kind === "image" ? "images" : "files");
}
function saveUpload(kind, token, buf, ext) {
  const d = dir(kind);
  fs.mkdirSync(d, { recursive: true });
  const p = path.join(d, `${token}.${ext}`);
  fs.writeFileSync(p, buf);
  return p;
}
function readUpload(storagePath) {
  return fs.readFileSync(storagePath);
}
function deleteUpload(storagePath) {
  try {
    fs.unlinkSync(storagePath);
  } catch {}
}
async function totalUploadBytes(pool) {
  const { rows } = await pool.query(
    "SELECT COALESCE((SELECT SUM(size_bytes) FROM images WHERE archived_at IS NULL),0) + COALESCE((SELECT SUM(size_bytes) FROM files WHERE archived_at IS NULL),0) AS total"
  );
  return Number(rows[0].total);
}
module.exports = { UPLOAD_ROOT, MAX_IMAGE, MAX_FILE, QUOTA_BYTES, sniffImage, imageDimensions, saveUpload, readUpload, deleteUpload, totalUploadBytes };
