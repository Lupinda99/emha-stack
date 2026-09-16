const test = require("node:test");
const assert = require("node:assert/strict");
const { suggestUsernames, normalize } = require("../public/lib/username.js");

test("normalize transliterates umlauts and lowercases", () => {
  assert.equal(normalize("Jürgen"), "juergen");
  assert.equal(normalize("Groß"), "gross");
});

test("normalize strips characters outside a-z and hyphen", () => {
  assert.equal(normalize("O'Brien 2"), "obrien");
});

test("suggestUsernames builds the standard onboarding patterns", () => {
  const out = suggestUsernames("Max", "Mustermann");
  const byPattern = Object.fromEntries(out.map((o) => [o.pattern, o.value]));
  assert.equal(byPattern["vorname.nachname"], "max.mustermann");
  assert.equal(byPattern["v.nachname"], "m.mustermann");
  assert.equal(byPattern["vornamenachname"], "maxmustermann");
  assert.equal(byPattern["Initialen"], "mm");
});

test("suggestUsernames flattens a hyphenated surname for the full-name patterns", () => {
  const out = suggestUsernames("Anna", "Müller-Schmidt");
  const byPattern = Object.fromEntries(out.map((o) => [o.pattern, o.value]));
  assert.equal(byPattern["vorname.nachname"], "anna.muellerschmidt");
});

test("suggestUsernames returns nothing without both names", () => {
  assert.deepEqual(suggestUsernames("", "Mustermann"), []);
  assert.deepEqual(suggestUsernames("Max", ""), []);
});

test("suggestUsernames never returns duplicate values", () => {
  const out = suggestUsernames("A", "B");
  const values = out.map((o) => o.value);
  assert.equal(new Set(values).size, values.length);
});
