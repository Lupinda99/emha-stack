"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { isWeakCipher, detectChainGap, gradeTls } = require("../lib/tls-deep");

test("isWeakCipher: flags known-broken ciphers", () => {
  assert.equal(isWeakCipher("ECDHE-RSA-RC4-SHA"), true);
  assert.equal(isWeakCipher("EDH-RSA-DES-CBC-SHA"), true);
  assert.equal(isWeakCipher("DES-CBC3-SHA"), true);
  assert.equal(isWeakCipher("ECDHE-RSA-NULL-SHA"), true);
  assert.equal(isWeakCipher("AECDH-AES256-SHA"), true);
});

test("isWeakCipher: modern ciphers pass, including AES which contains 'ES'", () => {
  assert.equal(isWeakCipher("ECDHE-ECDSA-AES128-GCM-SHA256"), false);
  assert.equal(isWeakCipher("TLS_AES_256_GCM_SHA384"), false);
  assert.equal(isWeakCipher("ECDHE-ECDSA-CHACHA20-POLY1305"), false);
});

test("isWeakCipher: null/empty is not weak (no data, not a claim)", () => {
  assert.equal(isWeakCipher(null), false);
  assert.equal(isWeakCipher(""), false);
});

test("detectChainGap: single non-self-signed cert is a gap", () => {
  assert.equal(detectChainGap([{ subject: "example.com", selfSigned: false }]), true);
});

test("detectChainGap: single self-signed cert is not a gap (that's just self-signed)", () => {
  assert.equal(detectChainGap([{ subject: "example.com", selfSigned: true }]), false);
});

test("detectChainGap: leaf + intermediate + root is not a gap", () => {
  assert.equal(
    detectChainGap([
      { subject: "example.com", selfSigned: false },
      { subject: "Intermediate CA", selfSigned: false },
      { subject: "Root CA", selfSigned: true },
    ]),
    false
  );
});

test("gradeTls: self-signed is always F regardless of other factors", () => {
  assert.equal(gradeTls({ selfSigned: true, supportsLegacyProtocol: false, weakCipherFound: false }), "F");
});

test("gradeTls: hostname mismatch is F", () => {
  assert.equal(gradeTls({ hostnameMismatch: true }), "F");
});

test("gradeTls: missing intermediate is D", () => {
  assert.equal(gradeTls({ missingIntermediate: true }), "D");
});

test("gradeTls: legacy protocol support caps at C", () => {
  assert.equal(gradeTls({ supportsLegacyProtocol: true }), "C");
});

test("gradeTls: weak cipher caps at C", () => {
  assert.equal(gradeTls({ weakCipherFound: true }), "C");
});

test("gradeTls: clean modern setup is A", () => {
  assert.equal(gradeTls({ selfSigned: false, hostnameMismatch: false, expired: false, missingIntermediate: false, supportsLegacyProtocol: false, weakCipherFound: false, trusted: true }), "A");
});
