const test = require("node:test");
const assert = require("node:assert/strict");
const { analyze, buildDictionarySet, leetNormalize, formatDuration } = require("../public/lib/strength.js");

test("empty password is reported as empty", () => {
  const r = analyze("", buildDictionarySet());
  assert.equal(r.label, "leer");
  assert.equal(r.length, 0);
});

test("a common password is flagged as an exact hit", () => {
  const dict = buildDictionarySet(["password", "123456"]);
  const r = analyze("password", dict);
  assert.equal(r.commonPasswordHit, true);
  assert.equal(r.label, "sehr schwach");
  assert.ok(r.findings.some((f) => f.type === "common"));
});

test("a dictionary word inside the password is detected, including leetspeak", () => {
  const dict = buildDictionarySet(["passwort"]);
  const r = analyze("P4ssw0rt99!", dict);
  assert.ok(r.findings.some((f) => f.type === "dictionary"));
});

test("keyboard patterns are detected", () => {
  const r = analyze("qwertzuiop88", buildDictionarySet());
  assert.ok(r.findings.some((f) => f.type === "keyboard"));
});

test("repeated characters are detected", () => {
  const r = analyze("aaaaB3#kk", buildDictionarySet());
  assert.ok(r.findings.some((f) => f.type === "repetition"));
});

test("a plausible year is detected", () => {
  const r = analyze("Sommer2024!", buildDictionarySet());
  assert.ok(r.findings.some((f) => f.type === "year"));
});

test("a long random password with no findings scores as strong", () => {
  const r = analyze("qX7#mK2$pL9@zR4!", buildDictionarySet());
  assert.equal(r.findings.length, 0);
  assert.equal(r.label, "stark");
});

test("leetNormalize maps common substitutions", () => {
  assert.equal(leetNormalize("P4$$w0rd"), "password");
  assert.equal(leetNormalize("4b3l1"), "abeli");
});

test("formatDuration renders sensible units", () => {
  assert.equal(formatDuration(0.5), "< 1 Sekunde");
  assert.equal(formatDuration(1e15), "praktisch unbegrenzt");
  assert.ok(formatDuration(3700).includes("Stunde"));
});
