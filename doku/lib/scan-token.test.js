"use strict";
// lib/scan-token.js — Muster des Scan-Tokens und die Kurzadresse, die labels in den QR-Code druckt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SCAN_TOKEN_RE, isScanToken, scanShortUrl } = require("./scan-token");

const TOKEN = "AbCdEfGhIjKlMnOpQrSt-_";

test("isScanToken: genau 22 Zeichen base64url (16 Byte ohne Auffüllung)", () => {
  assert.equal(isScanToken(TOKEN), true);
  for (const bad of ["", "abc", "A".repeat(21), "A".repeat(23), `${"A".repeat(21)}=`, `${"A".repeat(21)}+`, `${"A".repeat(21)}/`, `${"A".repeat(21)}\n`, null, undefined, 7, {}, [TOKEN]]) {
    assert.equal(isScanToken(bad), false, JSON.stringify(bad));
  }
});

test("dasselbe Muster wie in go (go/lib/device-scan.js): die Kurzadresse muss dort ankommen", () => {
  assert.equal(SCAN_TOKEN_RE.source, "^[A-Za-z0-9_-]{22}$");
});

test("scanShortUrl: go-Host der Domain, nur der opake Token im Pfad", () => {
  assert.equal(scanShortUrl("example.test", TOKEN), `https://go.example.test/d/${TOKEN}`);
  // Kein Name, keine Kunden-ID, kein Hash: die Adresse besteht nur aus Host und Token.
  assert.match(scanShortUrl("example.test", TOKEN), /^https:\/\/go\.example\.test\/d\/[A-Za-z0-9_-]{22}$/);
});

test("scanShortUrl: ohne gültigen Token oder Domain leer statt einer halben Adresse", () => {
  assert.equal(scanShortUrl("example.test", ""), "");
  assert.equal(scanShortUrl("example.test", "kurz"), "");
  assert.equal(scanShortUrl("example.test", null), "");
  assert.equal(scanShortUrl("", TOKEN), "");
  assert.equal(scanShortUrl(undefined, TOKEN), "");
});
