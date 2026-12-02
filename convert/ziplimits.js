// Zip-Bomben-Schutz für xlsx (F1). ExcelJS entpackt über JSZip jede Datei vollständig in den
// Speicher — eine xlsx unter 1 MB kann so mehrere hundert MB belegen und den Prozess per OOM
// beenden (nicht abfangbar). Deshalb VOR dem Laden: Anzahl der Einträge begrenzen und die
// tatsächlich entpackte Größe streamend zählen (die angegebene Größe im Verzeichnis ist eine
// Selbstauskunft der Datei und darf nicht allein entscheiden). Gezählt wird ohne die Daten zu
// behalten; abgebrochen wird, sobald die Summe die Grenze überschreitet.
"use strict";
const zlib = require("zlib");

const MAX_ENTRIES = 2000;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

function tooBig(msg) {
  const e = new Error(msg || "Die Datei ist entpackt zu groß (höchstens 100 MB).");
  e.userFacing = true;
  e.status = 413;
  return e;
}

function notZip() {
  const e = new Error("Datei ist keine gültige Excel-Datei.");
  e.userFacing = true;
  return e;
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

// Zählt die entpackte Größe eines deflate-Datenstroms, ohne sie zu behalten. Rejected mit tooBig,
// sobald `budget` überschritten ist.
function inflatedSize(data, budget) {
  return new Promise((resolve, reject) => {
    const inf = zlib.createInflateRaw();
    let n = 0;
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      if (err) reject(err);
      else resolve(val);
    };
    inf.on("data", (chunk) => {
      n += chunk.length;
      if (n > budget) {
        inf.destroy();
        finish(tooBig());
      }
    });
    inf.on("end", () => finish(null, n));
    inf.on("error", () => finish(notZip()));
    inf.end(data);
  });
}

async function assertZipWithinLimits(buf, { maxEntries = MAX_ENTRIES, maxTotal = MAX_TOTAL_BYTES } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw notZip();
  const eocd = findEocd(buf);
  if (eocd < 0) throw notZip();
  const entries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  // ZIP64 braucht keine xlsx dieser Größe — wer es angibt, will an der Prüfung vorbei.
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw tooBig();
  if (entries > maxEntries) throw tooBig(`Die Datei enthält zu viele Einträge (höchstens ${maxEntries}).`);
  if (cdOffset + cdSize > buf.length) throw notZip();

  let p = cdOffset;
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw notZip();
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const declared = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    p += 46 + nameLen + extraLen + commentLen;

    if (compSize === 0xffffffff || declared === 0xffffffff || localOff === 0xffffffff) throw tooBig();
    if (total + declared > maxTotal) throw tooBig();
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw notZip();
    const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    if (start + compSize > buf.length) throw notZip();
    const data = buf.subarray(start, start + compSize);
    if (method === 8) total += await inflatedSize(data, maxTotal - total);
    else total += Math.max(compSize, declared);
    if (total > maxTotal) throw tooBig();
  }
  return { entries, total };
}

module.exports = { assertZipWithinLimits, MAX_ENTRIES, MAX_TOTAL_BYTES };
