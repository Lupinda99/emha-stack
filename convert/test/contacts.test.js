// Regression coverage for the existing 3CX-specific converter, added while touching this file
// (isValidUtf8 moved out to lib.js) — not a rewrite of the tool itself.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const iconv = require("iconv-lite");
const { convertContacts, normNumber, splitName, stripUmlauts } = require("../contacts");

test("normNumber strips a single leading Amtsholung 0 from plain national numbers", () => {
  assert.equal(normNumber("0089 1234567"), "0891234567");
});

test("normNumber converts +49 numbers to national 0-form", () => {
  assert.equal(normNumber("+49 151 12345678"), "015112345678");
});

test("normNumber keeps other-country + numbers as 00-form", () => {
  assert.equal(normNumber("+44 7911 123456"), "00447911123456");
});

test("normNumber discards too-short garbage", () => {
  assert.equal(normNumber("12"), "");
});

test("splitName separates salutation, title and multi-word last name", () => {
  assert.deepEqual(splitName("Herr Dr. Max von Mustermann"), { first: "Max", last: "von Mustermann", title: "Dr." });
});

test("stripUmlauts maps German umlauts to ASCII digraphs", () => {
  assert.equal(stripUmlauts("Müller Straße Öl"), "Mueller Strasse Oel");
});

test("convertContacts maps a header-based CSV to the fixed 3CX column set", async () => {
  const csv = "Vorname,Nachname,Firma,Mobil,E-Mail\nAnna,Beispiel,Acme GmbH,0151 1234567,anna@acme.example\n";
  const result = await convertContacts(Buffer.from(csv, "utf8"), "csv");
  assert.equal(result.count, 1);
  assert.equal(result.preview[0].FirstName, "Anna");
  assert.equal(result.preview[0].Mobile, "01511234567");
  assert.match(result.csv, /^FirstName,LastName,Company/);
});

test("convertContacts decodes windows-1252 CSV input (and still applies umlaut stripping)", async () => {
  const csv = iconv.encode("Vorname,Nachname\nJörg,Müller\n", "windows-1252");
  const result = await convertContacts(csv, "csv");
  assert.equal(result.preview[0].FirstName, "Joerg");
  assert.equal(result.preview[0].LastName, "Mueller");
});

test("convertContacts handles a headerless positional export", async () => {
  const csv = "Acme GmbH,Herr Max Mustermann,0891234567,0151 7654321\n";
  const result = await convertContacts(Buffer.from(csv, "utf8"), "csv");
  assert.equal(result.count, 1);
  assert.equal(result.preview[0].Company, "Acme GmbH");
  assert.equal(result.preview[0].FirstName, "Max");
});
