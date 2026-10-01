// ZIP-Schreiber des Export-Pakets (lib/zip.js): ohne npm-Abhängigkeit, Rundreise über den
// eigenen Leser und über Node-zlib (Prüfsumme, Deflate, UTF-8-Namen, Dateirechte).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ZIP = require("../lib/zip");

test("crc32: bekannte Werte", () => {
  assert.equal(ZIP.crc32(Buffer.from("")), 0);
  assert.equal(ZIP.crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("writeZipFile + readZip: Rundreise mit Umlauten, leeren und großen Dateien", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zip-test-"));
  const file = path.join(dir, "paket.zip");
  const big = Buffer.alloc(200_000, "a");
  const entries = [
    { name: "manifest.json", data: Buffer.from('{"ok":true}') },
    { name: "tickets/Störung Büro.json", data: Buffer.from("äöü") },
    { name: "leer.txt", data: Buffer.alloc(0) },
    { name: "doku/groß.bin", data: big },
  ];
  const info = ZIP.writeZipFile(file, entries, { mode: 0o600, date: new Date("2026-10-01T12:00:00Z") });
  assert.equal(info.entries, 4);
  assert.ok(info.bytes > 0);
  assert.equal(fs.statSync(file).size, info.bytes);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const back = ZIP.readZip(fs.readFileSync(file));
  assert.deepEqual(back.map((e) => e.name), entries.map((e) => e.name));
  for (const e of entries) assert.ok(back.find((b) => b.name === e.name).data.equals(e.data), e.name);
  assert.ok(info.bytes < big.length, "Deflate greift");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("writeZipFile: lehnt unsichere und doppelte Namen ab, schreibt dann nichts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zip-test-"));
  const file = path.join(dir, "x.zip");
  assert.throws(() => ZIP.writeZipFile(file, [{ name: "../x", data: Buffer.from("1") }]), /Name/);
  assert.throws(() => ZIP.writeZipFile(file, [{ name: "a", data: Buffer.from("1") }, { name: "a", data: Buffer.from("2") }]), /doppelt/);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
