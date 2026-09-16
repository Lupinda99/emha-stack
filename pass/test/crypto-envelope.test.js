const test = require("node:test");
const assert = require("node:assert/strict");
const { encryptText, decryptText, toBase64Url, fromBase64Url } = require("../public/lib/crypto-envelope.js");

test("encryptText/decryptText round-trip", async () => {
  const { keyB64, ciphertextB64, ivB64 } = await encryptText("geheimer Text äöü");
  const plain = await decryptText(ciphertextB64, ivB64, keyB64);
  assert.equal(plain, "geheimer Text äöü");
});

test("each call generates a fresh, different key", async () => {
  const a = await encryptText("hallo");
  const b = await encryptText("hallo");
  assert.notEqual(a.keyB64, b.keyB64);
  assert.notEqual(a.ciphertextB64, b.ciphertextB64);
});

test("decryption fails with the wrong key", async () => {
  const { ciphertextB64, ivB64 } = await encryptText("top secret");
  const { keyB64: wrongKey } = await encryptText("something else");
  await assert.rejects(() => decryptText(ciphertextB64, ivB64, wrongKey));
});

test("base64url round-trips arbitrary bytes without padding characters", () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = toBase64Url(bytes);
  assert.ok(!encoded.includes("+"));
  assert.ok(!encoded.includes("/"));
  assert.ok(!encoded.includes("="));
  assert.deepEqual(fromBase64Url(encoded), bytes);
});
