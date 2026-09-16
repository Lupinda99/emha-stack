const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeVisibility, visibilityFilterClause } = require("../lib/visibility");

test("normalizeVisibility defaults to intern with empty customer", () => {
  assert.deepEqual(normalizeVisibility(undefined, undefined), { visibility: "intern", customer: "" });
});

test("normalizeVisibility falls back to intern for an unknown value", () => {
  assert.deepEqual(normalizeVisibility("wat", "ACME"), { visibility: "intern", customer: "" });
});

test("normalizeVisibility keeps alle but clears any stray customer", () => {
  assert.deepEqual(normalizeVisibility("alle", "ACME"), { visibility: "alle", customer: "" });
});

test("normalizeVisibility requires a customer name for kunde", () => {
  const result = normalizeVisibility("kunde", "  ");
  assert.ok(result.error);
});

test("normalizeVisibility trims and caps the customer name for kunde", () => {
  const result = normalizeVisibility("kunde", "  ACME GmbH  ");
  assert.deepEqual(result, { visibility: "kunde", customer: "ACME GmbH" });
});

test("visibilityFilterClause with no filter matches everything", () => {
  const clause = visibilityFilterClause(undefined, undefined, 1);
  assert.equal(clause.sql, "TRUE");
  assert.deepEqual(clause.params, []);
});

test("visibilityFilterClause with a customer includes 'alle' entries too", () => {
  const clause = visibilityFilterClause("ACME", undefined, 3);
  assert.equal(clause.sql, "(visibility = 'alle' OR (visibility = 'kunde' AND customer = $3))");
  assert.deepEqual(clause.params, ["ACME"]);
});

test("visibilityFilterClause with a plain visibility value filters exactly on it", () => {
  const clause = visibilityFilterClause(undefined, "intern", 2);
  assert.equal(clause.sql, "visibility = $2");
  assert.deepEqual(clause.params, ["intern"]);
});

test("visibilityFilterClause prefers customer over visibility when both given", () => {
  const clause = visibilityFilterClause("ACME", "intern", 1);
  assert.match(clause.sql, /customer = \$1/);
});

test("visibilityFilterClause ignores an unknown visibility value", () => {
  const clause = visibilityFilterClause(undefined, "nonsense", 1);
  assert.equal(clause.sql, "TRUE");
});
