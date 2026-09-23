const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateEntryInput, normalizeStructured, normalizeAssistantAnswer } = require("../lib/entryInput");

test("Audit 2026-09-23: Eintrag mit falscher Form wird vor dem Speichern abgelehnt", () => {
  assert.match(validateEntryInput({ title: "x", solution_steps: "Schritt" }).error, /solution_steps/);
  assert.match(validateEntryInput({ title: ["x"], solution_steps: ["a"] }).error, /solution_steps/);
  assert.match(validateEntryInput({ title: "x", solution_steps: [{ a: 1 }] }).error, /Text/);
  assert.match(validateEntryInput({ title: "x", solution_steps: ["a"], tags: "Snom" }).error, /Tags/);
  assert.match(validateEntryInput({ title: "x", solution_steps: ["a"], context: 5 }).error, /Kontext/);
  assert.match(validateEntryInput({ title: "x".repeat(201), solution_steps: ["a"] }).error, /Titel/);
  assert.match(validateEntryInput({ title: "x", solution_steps: ["  ", ""] }).error, /solution_steps/);
});

test("gültiger Eintrag wird getrimmt, Tags auf fünf begrenzt", () => {
  const r = validateEntryInput({ title: " 3CX – Trunk ", solution_steps: [" a ", "", "b"], tags: ["1", "2", "3", "4", "5", "6"], context: "k" });
  assert.deepEqual(r.value, { title: "3CX – Trunk", category: "", tags: ["1", "2", "3", "4", "5"], context: "k", solution_steps: ["a", "b"], raw_input: "" });
});

test("KI-Strukturierung: Modellantwort wird auf die erwartete Form gebracht", () => {
  const s = normalizeStructured({ title: "Snom – Kein Ton", solution_steps: "Neu starten", tags: "Snom, VoIP", category: 3, possible_duplicate_of: 7 });
  assert.deepEqual(s, {
    title: "Snom – Kein Ton",
    category: "3",
    context: "",
    solution_steps: ["Neu starten"],
    tags: ["Snom", "VoIP"],
    possible_duplicate_of: null,
  });
  assert.equal(normalizeStructured({ title: "", solution_steps: ["a"] }), null);
  assert.equal(normalizeStructured({ title: "x", solution_steps: [{}, null] }), null);
  assert.equal(normalizeStructured(null), null);
  assert.equal(normalizeStructured([]), null);
});

test("Assistent: answer muss Text sein, Quellen nur ganze Zahlen", () => {
  assert.deepEqual(normalizeAssistantAnswer({ answer: "Siehe #3", found: true, source_entry_ids: [3, "4", "x", -1, 2.5] }), {
    answer: "Siehe #3",
    found: true,
    source_entry_ids: [3, 4],
  });
  assert.equal(normalizeAssistantAnswer({ answer: { text: "x" } }), null);
  assert.deepEqual(normalizeAssistantAnswer({ answer: "a", found: "true", source_entry_ids: "3" }), { answer: "a", found: false, source_entry_ids: [] });
});
