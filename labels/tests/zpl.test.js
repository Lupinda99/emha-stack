const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mmToDots, escapeZpl, buildZplDocument } = require("../lib/zpl");
const { getFormat } = require("../lib/formats");

test("mmToDots converts using the 203dpi Zebra default", () => {
  assert.equal(mmToDots(25.4), 203);
  assert.equal(mmToDots(0), 0);
});

test("escapeZpl strips ZPL command-prefix characters from user text", () => {
  assert.equal(escapeZpl("^XA~injected^FS"), "XAinjectedFS");
  assert.equal(escapeZpl("normal text"), "normal text");
});

test("buildZplDocument emits one ^XA...^XZ block per entry (code kind, qr)", () => {
  const format = getFormat("dymo-30252");
  const entries = [
    { title: "A", subtitle: "sub", qrContent: "A" },
    { title: "B", qrContent: "B" },
  ];
  const zpl = buildZplDocument(format, entries, "code", "qr");
  assert.equal((zpl.match(/\^XA/g) || []).length, 2);
  assert.equal((zpl.match(/\^XZ/g) || []).length, 2);
  assert.match(zpl, /\^BQN,2,4/);
  assert.match(zpl, /\^FDMA,A\^FS/);
});

test("buildZplDocument uses the right barcode command per codeType", () => {
  const format = getFormat("dymo-30252");
  const entries = [{ title: "X", qrContent: "12345678901" }];
  assert.match(buildZplDocument(format, entries, "code", "code128"), /\^BCN,60,N,N,N/);
  assert.match(buildZplDocument(format, entries, "code", "code39"), /\^B3N,N,60/);
  assert.match(buildZplDocument(format, entries, "code", "ean13"), /\^BEN,60,Y,N/);
  assert.match(buildZplDocument(format, entries, "code", "datamatrix"), /\^BXN,6/);
});

test("buildZplDocument (text kind) emits one ^FD per line, no barcode command", () => {
  const format = getFormat("dymo-30252");
  const entries = [{ lines: ["srv-01", "10.0.0.5"] }];
  const zpl = buildZplDocument(format, entries, "text", null);
  assert.match(zpl, /\^FDsrv-01\^FS/);
  assert.match(zpl, /\^FD10\.0\.0\.5\^FS/);
  assert.ok(!zpl.includes("^BQ") && !zpl.includes("^BC"));
});

test("buildZplDocument escapes user text so it cannot inject extra ZPL commands", () => {
  const format = getFormat("dymo-30252");
  const entries = [{ lines: ["^XA^FO0,0^GB100,100,100^FS^XZ"] }];
  const zpl = buildZplDocument(format, entries, "text", null);
  // Exactly one real ^XA/^XZ pair (the label's own), the injected ones got stripped of ^/~.
  assert.equal((zpl.match(/\^XA/g) || []).length, 1);
  assert.equal((zpl.match(/\^XZ/g) || []).length, 1);
});

test("^PW/^LL dimensions scale with the format's physical label size", () => {
  const small = getFormat("dymo-11352"); // 54 x 25mm
  const large = getFormat("dymo-99012"); // 89 x 36mm
  const entries = [{ title: "X", qrContent: "X" }];
  const smallZpl = buildZplDocument(small, entries, "code", "qr");
  const largeZpl = buildZplDocument(large, entries, "code", "qr");
  const smallWidth = Number(smallZpl.match(/\^PW(\d+)/)[1]);
  const largeWidth = Number(largeZpl.match(/\^PW(\d+)/)[1]);
  assert.ok(largeWidth > smallWidth);
});
