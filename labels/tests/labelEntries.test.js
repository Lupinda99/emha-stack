const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildEntries, MAX_ENTRIES } = require("../lib/labelEntries");

test("text type requires a title, subtitle optional", () => {
  const out = buildEntries("text", [{ title: "Switch-01", subtitle: "Serverraum" }, { title: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, "Switch-01");
  assert.equal(out[0].qrContent, "Switch-01 - Serverraum");
});

test("url type skips non-http(s) urls", () => {
  const out = buildEntries("url", [{ url: "https://emha.app" }, { url: "javascript:alert(1)" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].qrContent, "https://emha.app");
});

test("wifi type builds a WIFI: qr payload", () => {
  const out = buildEntries("wifi", [{ ssid: "Office", password: "secret", encryption: "WPA" }]);
  assert.equal(out.length, 1);
  assert.match(out[0].qrContent, /^WIFI:T:WPA;S:Office;P:secret;;$/);
});

test("vcard type requires a name", () => {
  const out = buildEntries("vcard", [{ name: "" }, { name: "Max" }]);
  assert.equal(out.length, 1);
  assert.match(out[0].qrContent, /FN:Max/);
});

test("caps at MAX_ENTRIES rows", () => {
  const rows = Array.from({ length: MAX_ENTRIES + 50 }, (_, i) => ({ title: `T${i}` }));
  const out = buildEntries("text", rows);
  assert.equal(out.length, MAX_ENTRIES);
});

test("unknown type falls back to text behavior", () => {
  const out = buildEntries("bogus", [{ title: "X" }]);
  assert.equal(out.length, 1);
});
