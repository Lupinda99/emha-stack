const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCharset, generateRandom, generatePassphrase, generateTemplate, generatePronounceable, secureRandomInt, CHARSETS } = require("../public/lib/generators.js");

test("secureRandomInt stays within bounds and covers the range", () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = secureRandomInt(10);
    assert.ok(v >= 0 && v < 10);
    seen.add(v);
  }
  assert.equal(seen.size, 10);
});

test("secureRandomInt(1) always returns 0", () => {
  for (let i = 0; i < 20; i++) assert.equal(secureRandomInt(1), 0);
});

test("buildCharset combines requested classes and dedupes", () => {
  const set = buildCharset({ upper: true, lower: true, digits: false, symbols: false });
  assert.equal(set, CHARSETS.upper + CHARSETS.lower);
});

test("buildCharset respects excludeAmbiguous", () => {
  const set = buildCharset({ upper: true, lower: false, digits: true, symbols: false, excludeAmbiguous: true });
  assert.ok(!set.includes("O"));
  assert.ok(!set.includes("0"));
  assert.ok(!set.includes("1"));
});

test("buildCharset dedupes overlapping custom symbolSet", () => {
  const set = buildCharset({ upper: false, lower: false, digits: false, symbols: true, symbolSet: "!!!@@@" });
  assert.equal(set, "!@");
});

test("generateRandom produces the requested length and only allowed characters", () => {
  const opts = { length: 24, upper: true, lower: true, digits: true, symbols: false };
  const { value, entropyBits } = generateRandom(opts);
  assert.equal(value.length, 24);
  assert.ok(/^[A-Za-z0-9]+$/.test(value));
  assert.ok(entropyBits > 0);
});

test("generateRandom returns empty value with no character classes selected", () => {
  const { value, entropyBits } = generateRandom({ length: 10, upper: false, lower: false, digits: false, symbols: false });
  assert.equal(value, "");
  assert.equal(entropyBits, 0);
});

test("generatePassphrase joins the requested word count with the separator", () => {
  const wordlist = ["alpha", "bravo", "charlie", "delta"];
  const { value, entropyBits } = generatePassphrase({ words: 4, separator: "-", capitalize: true, appendNumber: false }, wordlist);
  const parts = value.split("-");
  assert.equal(parts.length, 4);
  for (const p of parts) assert.ok(/^[A-Z][a-z]+$/.test(p));
  assert.ok(entropyBits > 0);
});

test("generatePassphrase appends a two-digit number when requested", () => {
  const wordlist = ["alpha", "bravo"];
  const { value } = generatePassphrase({ words: 2, separator: "-", capitalize: false, appendNumber: true }, wordlist);
  const parts = value.split("-");
  assert.equal(parts.length, 3);
  assert.ok(/^[0-9]{2}$/.test(parts[2]));
});

test("generatePassphrase with an empty wordlist yields nothing", () => {
  const { value, entropyBits } = generatePassphrase({ words: 3, separator: "-", capitalize: false, appendNumber: false }, []);
  assert.equal(value, "");
  assert.equal(entropyBits, 0);
});

test("generateTemplate follows the pattern's character classes", () => {
  const { value, entropyBits } = generateTemplate("Aa9#-xxxx");
  assert.equal(value.length, 9);
  assert.ok(/^[A-Z]$/.test(value[0]));
  assert.ok(/^[a-z]$/.test(value[1]));
  assert.ok(/^[0-9]$/.test(value[2]));
  assert.equal(value[4], "-");
  assert.ok(entropyBits > 0);
});

test("generateTemplate with only literal characters has zero entropy", () => {
  const { value, entropyBits } = generateTemplate("kunde-2026");
  assert.equal(value, "kunde-2026");
  assert.equal(entropyBits, 0);
});

test("generatePronounceable alternates syllables and appends digits", () => {
  const { value, entropyBits } = generatePronounceable({ syllables: 4, appendDigits: true });
  assert.match(value, /^[A-Z][a-z]+[0-9]{2}$/);
  assert.ok(entropyBits > 0);
});

test("generatePronounceable can omit the trailing digits", () => {
  const { value } = generatePronounceable({ syllables: 3, appendDigits: false });
  assert.match(value, /^[A-Z][a-z]+$/);
});
