const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ean13CheckDigit, isValidForSymbology, generateBarcodeBuffer } = require("../lib/barcode");

test("ean13CheckDigit matches a real published GTIN (4006381333931)", () => {
  assert.equal(ean13CheckDigit("400638133393"), 1);
});

test("ean13CheckDigit matches another known example (5901234123457)", () => {
  assert.equal(ean13CheckDigit("590123412345"), 7);
});

test("isValidForSymbology: ean13 accepts a bare 12-digit code (check digit computed later)", () => {
  assert.equal(isValidForSymbology("ean13", "400638133393"), true);
});

test("isValidForSymbology: ean13 accepts a 13-digit code only with the correct check digit", () => {
  assert.equal(isValidForSymbology("ean13", "4006381333931"), true);
  assert.equal(isValidForSymbology("ean13", "4006381333939"), false);
});

test("isValidForSymbology: ean13 rejects non-digit or wrong-length input", () => {
  assert.equal(isValidForSymbology("ean13", "abc"), false);
  assert.equal(isValidForSymbology("ean13", "12345"), false);
  assert.equal(isValidForSymbology("ean13", ""), false);
});

test("isValidForSymbology: code39 only accepts its native character set", () => {
  assert.equal(isValidForSymbology("code39", "ABC-123"), true);
  assert.equal(isValidForSymbology("code39", "abc-123"), false); // lowercase not supported
  assert.equal(isValidForSymbology("code39", "Ünïcode"), false);
});

test("isValidForSymbology: code128 and datamatrix accept arbitrary printable text", () => {
  assert.equal(isValidForSymbology("code128", "Beliebiger Text äöü 123!"), true);
  assert.equal(isValidForSymbology("datamatrix", "Beliebiger Text äöü 123!"), true);
});

test("isValidForSymbology: unknown symbology is never valid", () => {
  assert.equal(isValidForSymbology("bogus", "123"), false);
});

test("generateBarcodeBuffer produces a non-empty PNG buffer for each symbology", async () => {
  for (const [symbology, content] of [
    ["code128", "INV-042"],
    ["code39", "INV-042"],
    ["ean13", "400638133393"],
    ["datamatrix", "INV-042"],
  ]) {
    const buf = await generateBarcodeBuffer(symbology, content);
    assert.ok(Buffer.isBuffer(buf) && buf.length > 0, `${symbology} produced no buffer`);
    assert.equal(buf.slice(0, 8).toString("hex"), "89504e470d0a1a0a", `${symbology} is not a PNG`);
  }
});

test("generateBarcodeBuffer rejects an unknown symbology", async () => {
  await assert.rejects(() => generateBarcodeBuffer("bogus", "x"));
});
