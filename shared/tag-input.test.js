const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, add, remove, toggle, has } = require("./tag-input.js");

test("parse: trimmt, verwirft Leeres und Doppelte ohne Groß/Klein", () => {
  assert.deepEqual(parse(" Kasse, kasse ,, Drucker ,  Filiale  2 "), ["Kasse", "Drucker", "Filiale 2"]);
  assert.deepEqual(parse(""), []);
  assert.deepEqual(parse(null), []);
});

test("add: hängt an, ignoriert Doppelte und hält die Obergrenze", () => {
  assert.deepEqual(add(["a"], " b "), ["a", "b"]);
  assert.deepEqual(add(["a"], "A"), ["a"]);
  assert.deepEqual(add(["a", "b"], "c", 2), ["a", "b"]);
  assert.deepEqual(add(["a"], "   "), ["a"]);
});

test("toggle: zweiter Klick wählt wieder ab (Nutzerwunsch 2026-09-29)", () => {
  let tags = [];
  tags = toggle(tags, "Kasse");
  assert.deepEqual(tags, ["Kasse"]);
  tags = toggle(tags, "kasse");
  assert.deepEqual(tags, []);
});

test("remove und has ohne Groß/Klein", () => {
  assert.deepEqual(remove(["Kasse", "Drucker"], "KASSE"), ["Drucker"]);
  assert.equal(has(["Kasse"], " kasse "), true);
});
