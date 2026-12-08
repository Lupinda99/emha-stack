"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { plural, pick } = require("../plural");

test("plural: Einzahl nur bei genau 1, sonst Mehrzahl (auch bei 0)", () => {
  assert.equal(plural(1, "Datei", "Dateien"), "1 Datei");
  assert.equal(plural(0, "Datei", "Dateien"), "0 Dateien");
  assert.equal(plural(2, "Kunde", "Kunden"), "2 Kunden");
  assert.equal(plural("1", "Tag", "Tagen"), "1 Tag");
});

test("pick: nur das Wort, ohne Zahl", () => {
  assert.equal(pick(1, "Eintrag", "Einträge"), "Eintrag");
  assert.equal(pick(5, "Eintrag", "Einträge"), "Einträge");
});
