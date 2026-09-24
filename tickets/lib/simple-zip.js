// Minimaler ZIP-Baukasten ohne npm-Abhängigkeit (Methode "store", keine Kompression) — für den
// Sammel-Monatsbericht (Paket Q, Ausbau-Runde 2026-09-24), der ein paar bereits komprimierte PDFs
// (pdfkit komprimiert selbst) zu einer Datei bündelt. Eine echte Deflate-Kompression brächte hier
// kaum etwas, würde aber eine weitere Abhängigkeit ins Image ziehen — die anderen PDF-Berichte im
// Stack kommen ebenfalls ohne zusätzliche Pakete aus (siehe lib/nachweis-pdf.js).
"use strict";

// CRC-32 (IEEE 802.3) — Standardtabelle, wie sie jedes ZIP-Werkzeug erwartet.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// MS-DOS-Datum/Zeit aus einem JS-Datum — nur für die ZIP-Kopfzeilen, kein Feld liest es zurück.
function dosDateTime(date) {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const day = ((Math.max(date.getFullYear(), 1980) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

// `files`: [{ name, data: Buffer }]. Liefert den fertigen ZIP-Puffer.
function buildZip(files, { now = new Date() } = {}) {
  const { time, day } = dosDateTime(now);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const data = f.data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // Version needed
    local.writeUInt16LE(0x0800, 6); // Flag: UTF-8-Dateiname (Bit 11)
    local.writeUInt16LE(0, 8); // Methode: store
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // Version made by
    central.writeUInt16LE(20, 6); // Version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // Extra
    central.writeUInt16LE(0, 32); // Kommentar
    central.writeUInt16LE(0, 34); // Datenträgernummer
    central.writeUInt16LE(0, 36); // Interne Attribute
    central.writeUInt32LE(0, 38); // Externe Attribute
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralStart = offset;
  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, end]);
}

module.exports = { buildZip, crc32 };
