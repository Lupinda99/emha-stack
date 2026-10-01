// ZIP schreiben und lesen ohne npm-Abhängigkeit (Paket P13, Export-Paket der Kundenakte).
//
// Schreiben: createZipWriter() schreibt Eintrag für Eintrag direkt in die Datei (Deflate über
// zlib, gespeichert, wenn Deflate nichts bringt), UTF-8-Namen (Bit 11), kein ZIP64 — das Paket
// ist auf weit unter 4 GB begrenzt (lib/export-package.js). So liegt immer nur EIN Eintrag im
// Speicher. Die Datei entsteht unter einem Zwischennamen mit den Rechten `mode` und wird erst in
// finish() umbenannt: ein abgebrochener Lauf (abort()) hinterlässt kein halbes Paket.
// Lesen: nur für Tests und die Prüfung nach dem Schreiben (Zentralverzeichnis → Einträge).
"use strict";
const fs = require("fs");
const zlib = require("zlib");

const MAX_ENTRIES = 65000;
const LIMIT_32 = 0xffffffff;

let CRC_TABLE = null;
function crc32(buf) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function validName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 240 && !name.startsWith("/") && !name.includes("\\")
    && name.split("/").every((seg) => seg && seg !== "." && seg !== "..");
}

function createZipWriter(filePath, { mode = 0o600, date = new Date() } = {}) {
  const { time, date: dosDate } = dosTime(date);
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, "wx", mode);
  const central = [];
  const seen = new Set();
  let offset = 0;
  let closed = false;
  const write = (buf) => {
    fs.writeSync(fd, buf);
    offset += buf.length;
  };

  function add(name, input) {
    if (closed) throw new Error("ZIP: schon abgeschlossen");
    if (!validName(name)) throw new Error(`ZIP: ungültiger Name ${JSON.stringify(name)}`);
    if (seen.has(name)) throw new Error(`ZIP: Name doppelt: ${name}`);
    if (central.length >= MAX_ENTRIES) throw new Error("ZIP: zu viele Einträge");
    const data = Buffer.isBuffer(input) ? input : Buffer.from(input || "");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const deflated = data.length ? zlib.deflateRawSync(data, { level: 6 }) : data;
    const useDeflate = data.length > 0 && deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    if (offset + 30 + nameBuf.length + body.length > LIMIT_32 || data.length > LIMIT_32) throw new Error("ZIP: Paket zu groß");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const headerOffset = offset;
    write(local);
    write(nameBuf);
    if (body.length) write(body);
    seen.add(name);
    central.push({ name: nameBuf, crc, method, csize: body.length, usize: data.length, headerOffset });
    return { bytes: data.length };
  }

  function finish() {
    if (closed) throw new Error("ZIP: schon abgeschlossen");
    try {
      const cdStart = offset;
      for (const c of central) {
        const h = Buffer.alloc(46);
        h.writeUInt32LE(0x02014b50, 0);
        h.writeUInt16LE(0x0314, 4); // erstellt unter Unix, Version 2.0
        h.writeUInt16LE(20, 6);
        h.writeUInt16LE(0x0800, 8);
        h.writeUInt16LE(c.method, 10);
        h.writeUInt16LE(time, 12);
        h.writeUInt16LE(dosDate, 14);
        h.writeUInt32LE(c.crc, 16);
        h.writeUInt32LE(c.csize, 20);
        h.writeUInt32LE(c.usize, 24);
        h.writeUInt16LE(c.name.length, 28);
        h.writeUInt16LE(0, 30);
        h.writeUInt16LE(0, 32);
        h.writeUInt16LE(0, 34);
        h.writeUInt16LE(0, 36);
        h.writeUInt32LE((0o100600 << 16) >>> 0, 38); // Dateirechte 0600 im Archiv
        h.writeUInt32LE(c.headerOffset, 42);
        write(h);
        write(c.name);
      }
      const cdSize = offset - cdStart;
      if (offset + 22 > LIMIT_32) throw new Error("ZIP: Paket zu groß");
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(0, 4);
      end.writeUInt16LE(0, 6);
      end.writeUInt16LE(central.length, 8);
      end.writeUInt16LE(central.length, 10);
      end.writeUInt32LE(cdSize, 12);
      end.writeUInt32LE(cdStart, 16);
      end.writeUInt16LE(0, 20);
      write(end);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      closed = true;
      fs.renameSync(tmp, filePath);
    } catch (err) {
      abort();
      throw err;
    }
    try { fs.chmodSync(filePath, mode); } catch { /* Windows: Rechte ohne Wirkung */ }
    return { bytes: offset, entries: central.length };
  }

  function abort() {
    if (!closed) {
      try { fs.closeSync(fd); } catch { /* schon zu */ }
      closed = true;
    }
    try { fs.unlinkSync(tmp); } catch { /* nichts zu löschen */ }
  }

  return { add, finish, abort, get bytes() { return offset; }, get count() { return central.length; } };
}

// Bequemlichkeit: alle Einträge auf einmal (Tests, kleine Pakete).
function writeZipFile(filePath, entries, options = {}) {
  if (!Array.isArray(entries)) throw new Error("ZIP: Einträge fehlen");
  const seen = new Set();
  for (const e of entries) {
    if (!validName(e && e.name)) throw new Error(`ZIP: ungültiger Name ${JSON.stringify(e && e.name)}`);
    if (seen.has(e.name)) throw new Error(`ZIP: Name doppelt: ${e.name}`);
    seen.add(e.name);
  }
  const w = createZipWriter(filePath, options);
  try {
    for (const e of entries) w.add(e.name, e.data);
  } catch (err) {
    w.abort();
    throw err;
  }
  return w.finish();
}

function readZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("ZIP: Endsatz fehlt");
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error("ZIP: Zentralverzeichnis beschädigt");
    const method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16);
    const csize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.slice(p + 46, p + 46 + nameLen).toString("utf8");
    const lNameLen = buffer.readUInt16LE(local + 26);
    const lExtraLen = buffer.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = buffer.slice(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    if (crc32(data) !== crc) throw new Error(`ZIP: Prüfsumme falsch bei ${name}`);
    out.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

module.exports = { crc32, createZipWriter, writeZipFile, readZip, MAX_ENTRIES };
