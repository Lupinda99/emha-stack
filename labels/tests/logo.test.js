const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateLogo, MAX_LOGO_BYTES } = require("../lib/logo");

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff]);

test("accepts a real PNG (by magic bytes)", () => {
  const buf = Buffer.concat([PNG_HEADER, Buffer.from("rest of file")]);
  const result = validateLogo(buf);
  assert.equal(result.ok, true);
  assert.equal(result.mime, "image/png");
});

test("accepts a real JPEG (by magic bytes)", () => {
  const buf = Buffer.concat([JPEG_HEADER, Buffer.from("rest of file")]);
  const result = validateLogo(buf);
  assert.equal(result.ok, true);
  assert.equal(result.mime, "image/jpeg");
});

test("rejects a file renamed to .png that isn't actually one", () => {
  const buf = Buffer.from("<svg onload=alert(1)></svg>");
  const result = validateLogo(buf);
  assert.equal(result.ok, false);
  assert.match(result.error, /PNG oder JPG/);
});

test("rejects SVG specifically (pdfkit cannot embed it, not just any non-raster format)", () => {
  const buf = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const result = validateLogo(buf);
  assert.equal(result.ok, false);
});

test("rejects an oversized file even with a valid PNG header", () => {
  const buf = Buffer.concat([PNG_HEADER, Buffer.alloc(MAX_LOGO_BYTES)]);
  const result = validateLogo(buf);
  assert.equal(result.ok, false);
  assert.match(result.error, /groß/);
});

test("rejects empty input", () => {
  assert.equal(validateLogo(Buffer.alloc(0)).ok, false);
});
