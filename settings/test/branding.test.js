"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Logos für PDFs (client/stack-branding.js) und die Logo-Routen von settings.
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("zlib");
const { checkLogo, createBranding, drawLogos } = require("@emha/stack-core/stack-branding");

// Kleinstes gültiges PNG (w × h, schwarz).
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("checkLogo: PNG und JPEG mit Maßen, alles andere abgelehnt", () => {
  assert.deepEqual(checkLogo(png(120, 40)), { type: "image/png", width: 120, height: 40 });
  // Minimales JPEG-Gerüst: SOI, APP0, SOF0 mit 30 × 60
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x3c, 0x00, 0x1e, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
  assert.deepEqual(checkLogo(jpg), { type: "image/jpeg", width: 30, height: 60 });
  assert.ok(checkLogo(Buffer.from("<svg></svg>")).error);
  assert.ok(checkLogo(Buffer.alloc(0)).error);
  assert.ok(checkLogo(png(5000, 10)).error);
  assert.ok(checkLogo(Buffer.alloc(1024 * 1024 + 1)).error);
});

test("createBranding: lädt beide Logos mit Geheimnis, merkt sie sich, scheitert still", () => require("@emha/stack-core/service-auth-testkit").without("settings", async () => {
  const calls = [];
  const logo = png(10, 10);
  const fetchImpl = async (url, opts) => {
    calls.push([url, opts.headers["X-Internal-Auth"]]);
    if (url.includes("/customers/kaputt/")) return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, arrayBuffer: async () => logo.buffer.slice(logo.byteOffset, logo.byteOffset + logo.length) };
  };
  const b = createBranding({ settingsSecret: "", customersSecret: "c-secret", fetchImpl, settingsUrl: "http://settings:3000", customersUrl: "http://customers:3000" });
  const r = await b.load("abc-123");
  assert.equal(r.company.type, "image/png");
  assert.equal(r.customer.width, 10);
  assert.deepEqual(calls.map((c) => c[1]), ["c-secret", "c-secret"], "Firmenlogo ohne SETTINGS-Geheimnis mit dem Kundenstamm-Geheimnis");
  await b.load("abc-123");
  assert.equal(calls.length, 2, "5-Minuten-Cache");
  assert.equal((await b.load("kaputt")).customer, null);
  assert.equal((await b.load("../x")).customer, null, "ungültige Kennung wird gar nicht erst angefragt");
}));

test("drawLogos: links IT-Betrieb, rechts Kunde, Platzbedarf zurück; kaputtes Bild übersprungen", () => {
  const ops = [];
  const doc = {
    save() { ops.push("save"); return this; }, restore() { ops.push("restore"); return this; },
    roundedRect(x, y, w, h) { ops.push(["rect", Math.round(x), Math.round(w)]); return this; },
    fill() { return this; },
    image(data, x, y, o) { if (data === "kaputt") throw new Error("bad"); ops.push(["image", Math.round(x), Math.round(o.width)]); return this; },
  };
  const box = { x: 40, y: 10, width: 500, height: 52 };
  const r = drawLogos(doc, { company: { data: "a", width: 200, height: 50 }, customer: { data: "b", width: 100, height: 100 } }, box);
  assert.ok(r.leftWidth > 0 && r.rightWidth > 0);
  const rects = ops.filter((o) => o[0] === "rect");
  assert.equal(rects[0][1], 40);
  assert.ok(rects[1][1] + rects[1][2] <= 541);
  assert.deepEqual(drawLogos(doc, { company: { data: "kaputt", width: 10, height: 10 }, customer: null }, box), { leftWidth: 0, rightWidth: 0 });
  assert.deepEqual(drawLogos(doc, null, box), { leftWidth: 0, rightWidth: 0 });
});
