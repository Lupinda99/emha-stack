const test = require("node:test");
const assert = require("node:assert/strict");
const { parseModelJson } = require("../lib/llmJson");

test("parseModelJson liest reines JSON", () => {
  assert.deepEqual(parseModelJson('{"title":"A","tags":["x"]}'), { title: "A", tags: ["x"] });
});

test("parseModelJson schneidet Vorrede und Markdown-Zaun weg", () => {
  const raw = 'Hier ist das Ergebnis:\n```json\n{"answer":"ok","found":true}\n```\nViel Erfolg!';
  assert.deepEqual(parseModelJson(raw), { answer: "ok", found: true });
});

test("parseModelJson liefert null bei abgeschnittener Antwort statt zu werfen", () => {
  assert.equal(parseModelJson('{"entries":[{"title":"3CX – SIP","solution_steps":["a","b'), null);
});

test("parseModelJson liefert null bei leerer, fehlender oder Nicht-Objekt-Antwort", () => {
  assert.equal(parseModelJson(""), null);
  assert.equal(parseModelJson(undefined), null);
  assert.equal(parseModelJson("Dazu habe ich keinen Eintrag gefunden."), null);
  assert.equal(parseModelJson("[1,2,3]"), null);
  assert.equal(parseModelJson("42"), null);
});
