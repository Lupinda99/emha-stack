"use strict";

// Pure helpers for the TLS deep-check — cipher/grade/chain-gap logic kept separate from the
// actual handshakes in server.js so it stays unit-testable without a network connection.

// Cipher names that are considered broken/weak regardless of protocol version: RC4/DES/3DES are
// cryptographically broken, NULL/export ciphers provide no or crippled encryption, anonymous (no
// authentication) ciphers allow MITM, MD5 is broken as a MAC.
const WEAK_CIPHER_RE = /RC4|DES|NULL|EXPORT|MD5|_anon_|ADH|AECDH/i;

function isWeakCipher(name) {
  if (!name) return false;
  return WEAK_CIPHER_RE.test(name);
}

// A chain "gap" is a missing intermediate: only the leaf came back and it isn't self-signed, so a
// client that doesn't already trust the issuer directly (most don't) can't build a trust path.
function detectChainGap(chain) {
  if (!chain || chain.length === 0) return false;
  if (chain.length === 1) return !chain[0].selfSigned;
  return false;
}

function gradeTls({ selfSigned, hostnameMismatch, expired, missingIntermediate, supportsLegacyProtocol, weakCipherFound, trusted }) {
  if (selfSigned || hostnameMismatch || expired) return "F";
  if (missingIntermediate) return "D";
  if (supportsLegacyProtocol || weakCipherFound || trusted === false) return "C";
  return "A";
}

module.exports = { isWeakCipher, detectChainGap, gradeTls };
