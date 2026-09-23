const test = require("node:test");
const assert = require("node:assert/strict");
const { csvCell } = require("../../routes/mailings");

test("csv cells neutralize formulas and separators", () => {
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell("@SUM"), "'@SUM");
  assert.equal(csvCell("Anna;B"), "Anna,B");
  assert.equal(csvCell("a\r\nb"), "a b");
  assert.equal(csvCell("anna@kunde.de"), "anna@kunde.de");
});
