const { test } = require("node:test");
const assert = require("node:assert/strict");
const iconv = require("iconv-lite");
const charset = require("../charset");

test("detect recognizes UTF-8 with BOM", () => {
  const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Grüße", "utf8")]);
  const info = charset.detect(buf);
  assert.equal(info.encoding, "utf-8-bom");
  assert.equal(info.preview, "Grüße");
});

test("detect recognizes plain UTF-8", () => {
  const info = charset.detect(Buffer.from("Grüße", "utf8"));
  assert.equal(info.encoding, "utf-8");
});

test("detect falls back to windows-1252 for non-UTF-8 bytes", () => {
  const buf = iconv.encode("Grüße", "windows-1252");
  const info = charset.detect(buf);
  assert.equal(info.encoding, "windows-1252");
  assert.equal(info.preview, "Grüße");
});

test("detectLineEnding distinguishes CRLF/LF/CR/mixed", () => {
  assert.equal(charset.detectLineEnding("a\r\nb\r\n"), "crlf");
  assert.equal(charset.detectLineEnding("a\nb\n"), "lf");
  assert.equal(charset.detectLineEnding("a\rb\r"), "cr");
  assert.equal(charset.detectLineEnding("a\r\nb\nc"), "gemischt");
  assert.equal(charset.detectLineEnding("keine zeilenenden"), "keine");
});

test("convert: windows-1252 -> UTF-8 with BOM, CRLF -> LF", () => {
  const input = iconv.encode("Straße\r\nzweite Zeile\r\n", "windows-1252");
  const out = charset.convert(input, { fromEncoding: "windows-1252", toEncoding: "utf-8", toLineEnding: "lf", addBom: true });
  assert.equal(out[0], 0xef);
  assert.equal(out[1], 0xbb);
  assert.equal(out[2], 0xbf);
  const text = out.subarray(3).toString("utf8");
  assert.equal(text, "Straße\nzweite Zeile\n");
});

test("convert: UTF-8 -> windows-1252, LF -> CRLF", () => {
  const input = Buffer.from("Straße\nzweite Zeile\n", "utf8");
  const out = charset.convert(input, { fromEncoding: "utf-8", toEncoding: "windows-1252", toLineEnding: "crlf" });
  assert.equal(iconv.decode(out, "windows-1252"), "Straße\r\nzweite Zeile\r\n");
});

test("convert auto-detects source encoding when not given", () => {
  const input = iconv.encode("Grüße", "windows-1252");
  const out = charset.convert(input, { toEncoding: "utf-8" });
  assert.equal(out.toString("utf8"), "Grüße");
});
