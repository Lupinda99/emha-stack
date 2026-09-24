'use strict';
// Test-Werkzeug: baut ein minimales, aber gueltiges ZIP-Archiv von Hand (kein npm-Paket noetig,
// derselbe Aufbau wie lib/zip.js liest). Kein *.test.js-Name -- laeuft nicht selbst als Test,
// `node --test "test/unit/**/*.test.js"` uebergeht diese Datei.
const zlib = require('zlib');

function u16(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n & 0xffff, 0);
  return b;
}
function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

// entries: [{ name, content?: Buffer, method?: 'store'|'deflate', symlink?: bool }]
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const content = e.content || Buffer.alloc(0);
    const method = e.method === 'store' ? 0 : 8;
    const data = method === 0 ? content : zlib.deflateRawSync(content);
    const versionMadeBy = e.symlink ? (3 << 8) | 20 : 20;
    const externalAttrs = e.symlink ? ((0xa1ff << 16) >>> 0) : 0;

    const lfh = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0),
      u32(0), u32(data.length), u32(content.length),
      u16(nameBuf.length), u16(0), nameBuf,
    ]);
    localParts.push(lfh, data);

    const cdh = Buffer.concat([
      u32(0x02014b50), u16(versionMadeBy), u16(20), u16(0), u16(method), u16(0), u16(0),
      u32(0), u32(data.length), u32(content.length),
      u16(nameBuf.length), u16(0), u16(0), u16(0), u16(0),
      u32(externalAttrs), u32(offset), nameBuf,
    ]);
    centralParts.push(cdh);
    offset += lfh.length + data.length;
  }
  const centralDir = Buffer.concat(centralParts);
  const cdOffset = offset;
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
    u32(centralDir.length), u32(cdOffset), u16(0),
  ]);
  return Buffer.concat([...localParts, centralDir, eocd]);
}

module.exports = { buildZip };
