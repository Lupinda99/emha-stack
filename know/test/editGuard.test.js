const test = require("node:test");
const assert = require("node:assert/strict");
const { formSnapshot, isFormDirty, mayDiscard, DISCARD_PROMPT } = require("../public/editGuard.js");

const field = (id, value, type = "text", extra = {}) => ({ id, value, type, ...extra });
const form = (...elements) => ({ elements });

test("formSnapshot ignores buttons and elements without id", () => {
  const f = form(field("a", "x"), field("", "y"), field("b", "z", "button"), field("c", "", "submit"));
  assert.equal(formSnapshot(f), JSON.stringify(["a=x"]));
});

test("formSnapshot reads checked state of checkboxes", () => {
  assert.equal(formSnapshot(form(field("k", "on", "checkbox", { checked: true }))), JSON.stringify(["k=1"]));
  assert.equal(formSnapshot(form(field("k", "on", "checkbox", { checked: false }))), JSON.stringify(["k=0"]));
});

test("formSnapshot of nothing is an empty string", () => {
  assert.equal(formSnapshot(null), "");
  assert.equal(formSnapshot({}), "");
});

test("isFormDirty: unchanged form is clean, edited field is dirty, reverting is clean again", () => {
  const t = field("title", "Drucker");
  const f = form(t, field("tags", "a, b"));
  const initial = formSnapshot(f);
  assert.equal(isFormDirty(initial, f), false);
  t.value = "Drucker offline";
  assert.equal(isFormDirty(initial, f), true);
  t.value = "Drucker";
  assert.equal(isFormDirty(initial, f), false);
});

test("isFormDirty without a start state is never dirty", () => {
  assert.equal(isFormDirty(null, form(field("a", "x"))), false);
});

test("mayDiscard closes an unchanged form without asking", async () => {
  let asked = 0;
  const ok = await mayDiscard({ dirty: false, confirm: async () => { asked++; return false; } });
  assert.equal(ok, true);
  assert.equal(asked, 0);
});

test("mayDiscard asks exactly once for a changed form and follows the answer", async () => {
  let asked = 0;
  assert.equal(await mayDiscard({ dirty: true, confirm: async () => { asked++; return true; } }), true);
  assert.equal(await mayDiscard({ dirty: true, confirm: async () => { asked++; return false; } }), false);
  assert.equal(asked, 2);
});

test("the prompt names the consequence and a verb on the button", () => {
  assert.match(DISCARD_PROMPT.text, /ungespeicherte Änderungen/);
  assert.equal(DISCARD_PROMPT.confirmLabel, "Verwerfen");
});
