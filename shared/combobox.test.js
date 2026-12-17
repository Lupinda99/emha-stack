"use strict";
// shared/combobox.js: die Vorschlagsliste öffnet beim Fokus nur nach einem Zeigerklick (Vorschau W2).
// Schlussreview W2: Klick in den Kasten einer Tag-Eingabe (tag-input.js setzt den Fokus selbst ins Feld)
// zählt ebenfalls als Zeigerklick, der Knopf „Tag entfernen“ nicht. pointerAimed wird aus dem
// Quelltext gelöst (die Datei selbst braucht window/document).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "combobox.js"), "utf8");
const m = src.match(/function pointerAimed\(target, el\) \{[\s\S]*?\n  \}/);
assert.ok(m, "pointerAimed fehlt in shared/combobox.js");
const pointerAimed = new Function(`${m[0]}\nreturn pointerAimed;`)();

// Kleine Baum-Attrappe: closest(selector) für ".klasse" und Tagnamen, contains() über parent.
function node(tag, cls, parent) {
  const n = { tag, cls: cls || "", parent: parent || null };
  n.matches = (sel) => (sel.startsWith(".") ? n.cls.split(" ").includes(sel.slice(1)) : n.tag === sel);
  n.closest = (sel) => { for (let c = n; c; c = c.parent) if (c.matches(sel)) return c; return null; };
  n.contains = (other) => { for (let c = other; c; c = c.parent) if (c === n) return true; return false; };
  return n;
}

test("pointerAimed: direkt ins Feld, in Kasten oder Chip-Zeile der Tag-Eingabe", () => {
  const form = node("form");
  const wrap = node("div", "taginput", form);
  const chips = node("ul", "taginput-chips", wrap);
  const chip = node("li", "taginput-chip", chips);
  const remove = node("button", "taginput-remove", chip);
  const entry = node("input", "taginput-entry", wrap);
  const other = node("input", "", form);
  assert.equal(pointerAimed(entry, entry), true);
  assert.equal(pointerAimed(wrap, entry), true);
  assert.equal(pointerAimed(chips, entry), true);
  assert.equal(pointerAimed(remove, entry), false, "Tag entfernen öffnet die Liste nicht");
  assert.equal(pointerAimed(form, entry), false, "Klick außerhalb der Tag-Eingabe zählt nicht");
  assert.equal(pointerAimed(other, entry), false);
  assert.equal(pointerAimed(null, entry), false);
});

test("focusin wertet pointerAimed statt nur pointerOn === el", () => {
  assert.match(src, /const byPointer = pointerAimed\(pointerOn, el\);/);
});
