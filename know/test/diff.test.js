const test = require("node:test");
const assert = require("node:assert/strict");
const { diffWords, tokenizeWords } = require("../public/diff.js");

test("tokenizeWords preserves whitespace as its own tokens", () => {
  assert.deepEqual(tokenizeWords("a  b"), ["a", "  ", "b"]);
});

test("diffWords on identical text returns a single equal token", () => {
  const d = diffWords("Hallo Welt", "Hallo Welt");
  assert.deepEqual(d, [{ type: "equal", value: "Hallo Welt" }]);
});

test("diffWords detects an appended word", () => {
  const d = diffWords("Hallo Welt", "Hallo schöne Welt");
  const added = d.filter((t) => t.type === "added").map((t) => t.value.trim());
  assert.deepEqual(added, ["schöne"]);
});

test("diffWords detects a removed word", () => {
  const d = diffWords("Hallo schöne Welt", "Hallo Welt");
  const removed = d.filter((t) => t.type === "removed").map((t) => t.value.trim());
  assert.deepEqual(removed, ["schöne"]);
});

test("diffWords reconstructs both sides by concatenating value by type", () => {
  const oldText = "Schritt eins zwei drei";
  const newText = "Schritt eins zwei vier";
  const d = diffWords(oldText, newText);
  const reconstructedOld = d.filter((t) => t.type !== "added").map((t) => t.value).join("");
  const reconstructedNew = d.filter((t) => t.type !== "removed").map((t) => t.value).join("");
  assert.equal(reconstructedOld, oldText);
  assert.equal(reconstructedNew, newText);
});

test("diffWords on empty strings returns no tokens", () => {
  assert.deepEqual(diffWords("", ""), []);
});

test("diffWords treats fully different words as remove+add (shared whitespace still marked equal)", () => {
  const d = diffWords("Alpha Beta", "Gamma Delta");
  const wordTypes = d.filter((t) => t.value.trim() !== "").map((t) => t.type);
  assert.deepEqual(wordTypes, ["removed", "added", "removed", "added"]);
});
