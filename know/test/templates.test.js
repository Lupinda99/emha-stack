const test = require("node:test");
const assert = require("node:assert/strict");
const { TEMPLATES, TEMPLATE_KEYS, getTemplate } = require("../lib/templates");

test("TEMPLATES has 5 distinct, non-empty keys", () => {
  assert.equal(TEMPLATES.length, 5);
  assert.equal(new Set(TEMPLATE_KEYS).size, 5);
  for (const t of TEMPLATES) {
    assert.ok(t.key);
    assert.ok(t.label);
    assert.ok(t.contextLabel);
    assert.ok(t.stepsLabel);
    assert.ok(["numbered", "checklist"].includes(t.stepsStyle));
  }
});

test("getTemplate finds an existing template by key", () => {
  assert.equal(getTemplate("checkliste").label, "Checkliste");
});

test("getTemplate falls back to the default (first) template for an unknown key", () => {
  assert.equal(getTemplate("nonsense").key, TEMPLATES[0].key);
  assert.equal(getTemplate(undefined).key, TEMPLATES[0].key);
});

test("only checkliste uses checklist rendering", () => {
  const checklistTemplates = TEMPLATES.filter((t) => t.stepsStyle === "checklist").map((t) => t.key);
  assert.deepEqual(checklistTemplates, ["checkliste"]);
});
