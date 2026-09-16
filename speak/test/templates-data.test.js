const { test } = require("node:test");
const assert = require("node:assert/strict");
const { BUILTIN_TEMPLATES, CATEGORIES, extractPlaceholders, fillTemplate } = require("../templates-data");

test("every builtin template belongs to a known category and has unique id", () => {
  const ids = new Set();
  for (const t of BUILTIN_TEMPLATES) {
    assert.ok(CATEGORIES.includes(t.category), `unbekannte Kategorie: ${t.category}`);
    assert.ok(!ids.has(t.id), `doppelte id: ${t.id}`);
    ids.add(t.id);
    assert.ok(t.body.length > 0);
  }
});

test("every category has at least one builtin template", () => {
  for (const cat of CATEGORIES) {
    assert.ok(BUILTIN_TEMPLATES.some((t) => t.category === cat), `keine Vorlage für ${cat}`);
  }
});

test("extractPlaceholders finds all distinct {Platzhalter}", () => {
  const found = extractPlaceholders("Willkommen bei {Firma}. Öffnungszeiten: {Öffnungszeiten}. {Firma} freut sich.");
  assert.deepEqual(found.sort(), ["Firma", "Öffnungszeiten"].sort());
});

test("extractPlaceholders returns empty array for plain text", () => {
  assert.deepEqual(extractPlaceholders("Kein Platzhalter hier."), []);
});

test("fillTemplate substitutes given values and leaves missing ones untouched", () => {
  const out = fillTemplate("Willkommen bei {Firma}, offen {Öffnungszeiten}.", { Firma: "Beispiel GmbH" });
  assert.equal(out, "Willkommen bei Beispiel GmbH, offen {Öffnungszeiten}.");
});

test("fillTemplate ignores empty-string values (keeps placeholder visible)", () => {
  const out = fillTemplate("Text {X}", { X: "" });
  assert.equal(out, "Text {X}");
});
