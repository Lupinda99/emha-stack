const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeHelpful } = require("../lib/feedback");
const { feedbackSummaryLabel } = require("../public/feedbackDisplay");

test("normalizeHelpful accepts true, 'true', 1 and '1' as hilfreich", () => {
  assert.equal(normalizeHelpful(true), true);
  assert.equal(normalizeHelpful("true"), true);
  assert.equal(normalizeHelpful(1), true);
  assert.equal(normalizeHelpful("1"), true);
});

test("normalizeHelpful treats everything else as nicht hilfreich", () => {
  assert.equal(normalizeHelpful(false), false);
  assert.equal(normalizeHelpful(undefined), false);
  assert.equal(normalizeHelpful(null), false);
  assert.equal(normalizeHelpful("false"), false);
  assert.equal(normalizeHelpful(0), false);
  assert.equal(normalizeHelpful("ja klar"), false);
  assert.equal(normalizeHelpful({}), false);
});

test("feedbackSummaryLabel returns null for zero or missing helpful votes (kein Feedback statt '0 hilfreich')", () => {
  assert.equal(feedbackSummaryLabel(0), null);
  assert.equal(feedbackSummaryLabel(undefined), null);
  assert.equal(feedbackSummaryLabel(null), null);
});

test("feedbackSummaryLabel formats a positive count", () => {
  assert.equal(feedbackSummaryLabel(12), "12 hilfreich");
  assert.equal(feedbackSummaryLabel(1), "1 hilfreich");
});

test("feedbackSummaryLabel coerces a numeric string", () => {
  assert.equal(feedbackSummaryLabel("5"), "5 hilfreich");
});
