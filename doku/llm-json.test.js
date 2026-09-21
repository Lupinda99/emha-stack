// Tests für llm-json.js — Modell-JSON weich parsen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseModelJson } = require("./llm-json");

test("reines JSON wird geparst", () => {
  assert.deepEqual(parseModelJson('{"understood": true, "action": "create_connection"}'), { understood: true, action: "create_connection" });
});

test("Code-Fence und Prosa drumherum stören nicht", () => {
  assert.deepEqual(parseModelJson('```json\n{"understood": false, "message": "Rückfrage"}\n```'), { understood: false, message: "Rückfrage" });
  assert.deepEqual(parseModelJson('Hier die Antwort:\n{"a": 1}\nGruß'), { a: 1 });
});

test("abgeschnittene oder kaputte Antworten ergeben null statt einer Ausnahme", () => {
  assert.equal(parseModelJson('{"understood": true, "action": '), null);
  assert.equal(parseModelJson("Dazu kann ich nichts sagen."), null);
  assert.equal(parseModelJson(""), null);
  assert.equal(parseModelJson(undefined), null);
});

test("nur Objekte zählen — Arrays und Skalare sind keine Aktionsvorschläge", () => {
  assert.equal(parseModelJson("[1,2]"), null);
  assert.equal(parseModelJson("42"), null);
  assert.equal(parseModelJson("null"), null);
});
