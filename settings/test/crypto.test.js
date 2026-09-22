"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { encrypt, decrypt, keyAvailable, parseKey } = require("../lib/crypto");
const { KEY } = require("./helper");

const key = parseKey(KEY);
const otherKey = parseKey("f".repeat(64));

test("Rundlauf: verschlüsseln und wieder entschlüsseln", () => {
  const enc = encrypt("geheim äöü €", "smtp.password", key);
  assert.match(enc, /^v1:[0-9a-f]{24}:[0-9a-f]{32}:/);
  assert.equal(decrypt(enc, "smtp.password", key), "geheim äöü €");
});

test("Jeder Wert bekommt ein eigenes IV", () => {
  assert.notEqual(encrypt("x", "f", key), encrypt("x", "f", key));
});

test("Falscher Schlüssel schlägt fehl", () => {
  const enc = encrypt("geheim", "smtp.password", key);
  assert.throws(() => decrypt(enc, "smtp.password", otherKey));
});

test("Falsches Feld (AAD) schlägt fehl — kein Umkopieren zwischen Feldern", () => {
  const enc = encrypt("geheim", "imap.password", key);
  assert.throws(() => decrypt(enc, "smtp.password", key));
});

test("Manipulierter Chiffretext schlägt fehl", () => {
  const enc = encrypt("geheim", "f", key);
  const parts = enc.split(":");
  const ct = Buffer.from(parts[3], "base64");
  ct[0] ^= 1;
  parts[3] = ct.toString("base64");
  assert.throws(() => decrypt(parts.join(":"), "f", key));
});

test("Gekürzter Auth-Tag wird abgelehnt (authTagLength 16)", () => {
  const enc = encrypt("geheim", "f", key);
  const parts = enc.split(":");
  parts[2] = parts[2].slice(0, 8); // 4-Byte-Tag
  assert.throws(() => decrypt(parts.join(":"), "f", key));
});

test("Schlüssel muss genau 64 Hex-Zeichen haben", () => {
  assert.equal(parseKey("abc"), null);
  assert.equal(parseKey("g".repeat(64)), null);
  const saved = process.env.SETTINGS_ENCRYPTION_KEY;
  delete process.env.SETTINGS_ENCRYPTION_KEY;
  assert.equal(keyAvailable(), false);
  assert.throws(() => encrypt("x", "f"));
  process.env.SETTINGS_ENCRYPTION_KEY = saved;
});
