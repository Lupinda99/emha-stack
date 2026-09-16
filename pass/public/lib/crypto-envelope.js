// AES-GCM envelope shared by public/secret.js (encrypt, when creating a link) and
// public/reveal.js (decrypt, when opening one). Runs with the Web Crypto API, available both
// in the browser and in Node 20+ (globalThis.crypto.subtle) — same code, same test coverage.
// The key is base64url so it drops cleanly into a URL fragment with no escaping.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PassCrypto = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function toBase64Url(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function fromBase64Url(str) {
    let s = str.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function importKey(keyB64) {
    return crypto.subtle.importKey("raw", fromBase64Url(keyB64), "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  async function encryptText(text) {
    const rawKey = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(text);
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
    return { keyB64: toBase64Url(rawKey), ciphertextB64: toBase64Url(ciphertext), ivB64: toBase64Url(iv) };
  }

  async function decryptText(ciphertextB64, ivB64, keyB64) {
    const key = await importKey(keyB64);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(ivB64) }, key, fromBase64Url(ciphertextB64));
    return new TextDecoder().decode(plain);
  }

  return { encryptText, decryptText, toBase64Url, fromBase64Url };
});
