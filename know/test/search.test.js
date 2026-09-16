const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSearchQuery } = require("../lib/search");

test("parseSearchQuery with plain text has no operators", () => {
  assert.deepEqual(parseSearchQuery("SIP-Trunk registriert nicht"), {
    category: null,
    tag: null,
    customer: null,
    text: "SIP-Trunk registriert nicht",
  });
});

test("parseSearchQuery extracts a bare-word tag operator", () => {
  const r = parseSearchQuery("tag:3CX Registrierung");
  assert.equal(r.tag, "3CX");
  assert.equal(r.text, "Registrierung");
});

test("parseSearchQuery extracts a quoted category with spaces", () => {
  const r = parseSearchQuery('kategorie:"Microsoft 365 & Cloud" Postfach voll');
  assert.equal(r.category, "Microsoft 365 & Cloud");
  assert.equal(r.text, "Postfach voll");
});

test("parseSearchQuery extracts kunde operator", () => {
  const r = parseSearchQuery("kunde:ACME Drucker offline");
  assert.equal(r.customer, "ACME");
  assert.equal(r.text, "Drucker offline");
});

test("parseSearchQuery combines multiple operators", () => {
  const r = parseSearchQuery("kategorie:Netzwerk tag:VPN kunde:Beta Verbindung bricht ab");
  assert.equal(r.category, "Netzwerk");
  assert.equal(r.tag, "VPN");
  assert.equal(r.customer, "Beta");
  assert.equal(r.text, "Verbindung bricht ab");
});

test("parseSearchQuery leaves quoted phrases and exclusions in the remaining text untouched", () => {
  const r = parseSearchQuery('"Fehler 0x80070005" -Drucker');
  assert.equal(r.category, null);
  assert.equal(r.text, '"Fehler 0x80070005" -Drucker');
});

test("parseSearchQuery with only operators leaves empty text", () => {
  const r = parseSearchQuery("tag:VoIP");
  assert.equal(r.tag, "VoIP");
  assert.equal(r.text, "");
});

test("parseSearchQuery ignores an empty query", () => {
  assert.deepEqual(parseSearchQuery(""), { category: null, tag: null, customer: null, text: "" });
});
