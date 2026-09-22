const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeVisibility,
  visibilityFilterClause,
  normalizeCustomerCentralId,
  centralIdFilterClause,
} = require("../lib/visibility");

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

test("normalizeCustomerCentralId is null when visibility is not 'kunde', even with a value given", () => {
  assert.equal(normalizeCustomerCentralId("intern", "c-1"), null);
  assert.equal(normalizeCustomerCentralId("alle", "c-1"), null);
  assert.equal(normalizeCustomerCentralId(undefined, "c-1"), null);
});

test("normalizeCustomerCentralId trims and keeps a value for visibility 'kunde'", () => {
  assert.equal(normalizeCustomerCentralId("kunde", "  c-1  "), "c-1");
});

test("normalizeCustomerCentralId returns null for an empty/whitespace-only value even with visibility 'kunde'", () => {
  assert.equal(normalizeCustomerCentralId("kunde", ""), null);
  assert.equal(normalizeCustomerCentralId("kunde", "   "), null);
  assert.equal(normalizeCustomerCentralId("kunde", undefined), null);
});

test("normalizeCustomerCentralId caps the length at 100 characters", () => {
  const long = "x".repeat(150);
  assert.equal(normalizeCustomerCentralId("kunde", long), "x".repeat(100));
});

test("centralIdFilterClause without a centralId matches everything", () => {
  const clause = centralIdFilterClause(undefined, 1);
  assert.equal(clause.sql, "TRUE");
  assert.deepEqual(clause.params, []);
});

test("centralIdFilterClause with a centralId includes 'alle' entries too, matches by customer_central_id not by name", () => {
  const clause = centralIdFilterClause("3fa85f64-5717-4562-b3fc-2c963f66afa6", 2);
  assert.equal(clause.sql, "(visibility = 'alle' OR (visibility = 'kunde' AND customer_central_id = $2))");
  assert.deepEqual(clause.params, ["3fa85f64-5717-4562-b3fc-2c963f66afa6"]);
});

test("centralIdFilterClause trims whitespace and treats a whitespace-only value as absent", () => {
  const withSpace = centralIdFilterClause("  c-1  ", 1);
  assert.deepEqual(withSpace.params, ["c-1"]);
  const blank = centralIdFilterClause("   ", 1);
  assert.equal(blank.sql, "TRUE");
});
