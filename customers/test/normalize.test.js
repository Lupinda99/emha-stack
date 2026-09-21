const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeName, normalizeEmail } = require("../lib/normalize");

test("normalizeName: trimmt, fasst Leerzeichen zusammen, macht klein", () => {
  assert.equal(normalizeName("  Musterbau   GmbH \n"), "musterbau gmbh");
  assert.equal(normalizeName("MUSTERBAU GMBH"), "musterbau gmbh");
});

test("normalizeName: Umlaute bleiben stehen (Müller ≠ Mueller)", () => {
  assert.equal(normalizeName("Müller GmbH"), "müller gmbh");
  assert.notEqual(normalizeName("Müller GmbH"), normalizeName("Mueller GmbH"));
});

test("normalizeName: leer und null ergeben den leeren Schlüssel", () => {
  assert.equal(normalizeName(null), "");
  assert.equal(normalizeName("   "), "");
  assert.equal(normalizeName(undefined), "");
});

test("normalizeEmail: klein und getrimmt", () => {
  assert.equal(normalizeEmail("  IT@Musterbau.Example "), "it@musterbau.example");
  assert.equal(normalizeEmail(null), "");
});
