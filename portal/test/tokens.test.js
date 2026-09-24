// Reine Token-Erzeugung: Entropie, Eindeutigkeit, Hash-Determinismus (Spec §2.2).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomToken, sha256Hex, emailHash, normalizeEmail } = require("../lib/tokens");

test("randomToken: 32 Byte (256 Bit), base64url, praktisch nie doppelt", () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i += 1) {
    const t = randomToken();
    assert.match(t, /^[A-Za-z0-9_-]{43}$/, "32 Byte base64url ohne Padding sind 43 Zeichen");
    assert.ok(!seen.has(t), "Token darf nicht doppelt vorkommen");
    seen.add(t);
  }
});

test("sha256Hex ist deterministisch und liefert 64 Hex-Zeichen", () => {
  const a = sha256Hex("wert");
  const b = sha256Hex("wert");
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(sha256Hex("wert"), sha256Hex("Wert"), "case-sensitiv, kein Normalisieren im Hash selbst");
});

test("emailHash normalisiert (Groß/Kleinschreibung, Leerraum) vor dem Hashen", () => {
  assert.equal(emailHash("Petra@Ostermann.example"), emailHash(" petra@ostermann.example "));
  assert.equal(normalizeEmail("Petra@Ostermann.example"), "petra@ostermann.example");
});
