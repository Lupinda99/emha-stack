'use strict';
const zlib = require('zlib');

// Minimaler ZIP-Leser fuer Ziel 3 (Website als ZIP hochladen) -- bewusst ohne npm-Paket, damit
// keine fremde Zip-Bibliothek Dateien fuer uns auf die Platte schreibt. Liest NUR das zentrale
// Verzeichnis am Dateiende und prueft JEDEN Eintrag (Pfad, Symlink-Flag, Groesse, Dateityp) BEVOR
// irgendetwas entpackt wird (Bauregel 16: Validierung als eigener, ablehnender Schritt vor dem
// Persistieren). Unterstuetzt nur Kompressionsmethode 0 (Store) und 8 (Deflate) -- das deckt jeden
// Astro-Build und jeden gaengigen Zip-Ersteller ab; alles andere wird abgelehnt statt still
// uebersprungen. Kein ZIP64 (weit ausserhalb jeder plausiblen Website-Groesse).

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_COMMENT = 65536;
const EOCD_MIN = 22;

const ALLOWED_EXT = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'xml', 'txt', 'md',
  'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp4', 'webm', 'm4a', 'mp3', 'wav', 'ogg',
  'pdf', 'webmanifest', 'map', 'csv',
]);

function findEOCD(buf) {
  const maxScan = Math.min(buf.length, MAX_COMMENT + EOCD_MIN);
  const floor = buf.length - maxScan;
  for (let i = buf.length - EOCD_MIN; i >= floor && i >= 0; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function isZip64(buf, eocd) {
  const total = buf.readUInt16LE(eocd + 10);
  const size = buf.readUInt32LE(eocd + 12);
  const offset = buf.readUInt32LE(eocd + 16);
  return total === 0xffff || size === 0xffffffff || offset === 0xffffffff;
}

// Zip-Slip-Schutz: keine absoluten Pfade, kein Windows-Laufwerksbuchstabe, kein "..", das die
// Wurzel verlaesst, keine Nullbytes. Liefert den bereinigten relativen Pfad oder null.
function safeRelativePath(name) {
  if (typeof name !== 'string' || name.includes('\0')) return null;
  if (name.startsWith('/') || name.startsWith('\\')) return null;
  if (/^[a-zA-Z]:/.test(name)) return null;
  const parts = name.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (parts.length === 0) return null;
  const resolved = [];
  for (const seg of parts) {
    if (seg === '..') {
      if (resolved.length === 0) return null;
      resolved.pop();
      continue;
    }
    resolved.push(seg);
  }
  return resolved.length ? resolved.join('/') : null;
}

function readZip(buf, { maxEntries, maxTotalBytes, maxEntryBytes, allowedExt = ALLOWED_EXT } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < EOCD_MIN) throw new Error('Keine gültige ZIP-Datei.');
  const eocd = findEOCD(buf);
  if (eocd === -1) throw new Error('Keine gültige ZIP-Datei (End-of-Central-Directory fehlt).');
  if (isZip64(buf, eocd)) throw new Error('ZIP64-Archive werden nicht unterstützt.');

  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total > maxEntries) throw new Error(`Höchstens ${maxEntries} Dateien je Archiv.`);
  if (cdOffset + cdSize > buf.length) throw new Error('Beschädigtes Archiv (zentrales Verzeichnis außerhalb der Datei).');

  const out = [];
  let totalBytes = 0;
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CDH_SIG) throw new Error('Beschädigtes Archiv (zentraler Eintrag).');
    const versionMadeBy = buf.readUInt16LE(p + 4);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const nameStart = p + 46;
    if (nameStart + nameLen > buf.length) throw new Error('Beschädigtes Archiv (Dateiname außerhalb der Datei).');
    const name = buf.slice(nameStart, nameStart + nameLen).toString('utf8').replace(/\\/g, '/');
    p = nameStart + nameLen + extraLen + commentLen;
    if (p > buf.length) throw new Error('Beschädigtes Archiv (zentraler Eintrag zu kurz).');

    if (!name || name.endsWith('/')) continue; // reiner Verzeichniseintrag, nichts zu entpacken

    // Symlink? Unix-Modus liegt in den oberen 16 Bit von externalAttrs, wenn "version made by"
    // (oberes Byte) Unix ist (3). S_IFLNK = 0xA000. Ein Symlink im Archiv koennte sonst aus dem
    // Kundenverzeichnis heraus auf beliebige Pfade des Containers zeigen.
    const unixMode = (versionMadeBy >>> 8) === 3 ? externalAttrs >>> 16 : 0;
    if ((unixMode & 0xf000) === 0xa000) throw new Error(`Symlinks sind nicht erlaubt: ${name}`);

    const safe = safeRelativePath(name);
    if (!safe) throw new Error(`Unzulässiger Pfad im Archiv: ${name}`);

    const ext = (safe.includes('.') ? safe.split('.').pop() : '').toLowerCase();
    if (!allowedExt.has(ext)) throw new Error(`Dateityp nicht erlaubt: ${name}`);

    if (uncompSize > maxEntryBytes) throw new Error(`Datei zu groß: ${name}`);
    totalBytes += uncompSize;
    if (totalBytes > maxTotalBytes) throw new Error('Archiv insgesamt zu groß (entpackt).');
    if (method !== 0 && method !== 8) throw new Error(`Nicht unterstützte Kompression bei ${name}.`);

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LFH_SIG) {
      throw new Error(`Beschädigtes Archiv bei ${name}.`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataStart > buf.length || dataEnd > buf.length) throw new Error(`Beschädigtes Archiv bei ${name}.`);
    const raw = buf.slice(dataStart, dataEnd);

    let content;
    if (method === 0) {
      content = Buffer.from(raw);
    } else {
      try {
        // maxOutputLength ist die eigentliche Bombe-Bremse: selbst eine falsch angegebene
        // uncompSize im Header kann nicht mehr als maxEntryBytes tatsaechlich erzeugen.
        content = zlib.inflateRawSync(raw, { maxOutputLength: maxEntryBytes + 1024 });
      } catch (err) {
        throw new Error(`Konnte nicht entpackt werden: ${name}`);
      }
    }
    if (content.length !== uncompSize) throw new Error(`Größe stimmt nicht bei ${name}.`);
    out.push({ path: safe, content });
  }
  if (out.length === 0) throw new Error('Archiv enthält keine Dateien.');
  return out;
}

module.exports = { readZip, safeRelativePath, ALLOWED_EXT };
