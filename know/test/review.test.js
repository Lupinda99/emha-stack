const test = require("node:test");
const assert = require("node:assert/strict");
const { addMonths, reviewDueDate, isReviewDue } = require("../public/review.js");

test("addMonths advances the month, keeping day/time", () => {
  const d = addMonths("2026-01-15T10:00:00Z", 12);
  assert.equal(d.getUTCFullYear(), 2027);
  assert.equal(d.getUTCMonth(), 0);
  assert.equal(d.getUTCDate(), 15);
});

test("reviewDueDate is an alias for addMonths from the reference date", () => {
  const ref = "2026-01-01T00:00:00Z";
  assert.equal(reviewDueDate(ref, 6).getTime(), addMonths(ref, 6).getTime());
});

test("isReviewDue is false right after the reference date with a 12-month interval", () => {
  assert.equal(isReviewDue("2026-09-16T00:00:00Z", 12, "2026-09-17T00:00:00Z"), false);
});

test("isReviewDue is true once the interval has fully elapsed", () => {
  assert.equal(isReviewDue("2025-01-01T00:00:00Z", 12, "2026-09-16T00:00:00Z"), true);
});

test("isReviewDue is true exactly at the due date (inclusive)", () => {
  assert.equal(isReviewDue("2026-01-01T00:00:00Z", 6, "2026-07-01T00:00:00Z"), true);
});

test("isReviewDue defaults 'now' to the current time when omitted", () => {
  assert.equal(isReviewDue("2000-01-01T00:00:00Z", 12), true);
});

// --- Einträge aus Tickets (P8 "wissen-aus-ticket"): sofort fällig, bis jemand sie geprüft hat -------
const { needsInitialReview, isEntryReviewDue } = require("../public/review.js");

test("needsInitialReview: Eintrag aus einem Ticket, noch nie geprüft", () => {
  assert.equal(needsInitialReview({ ticket_number: "1042", last_verified_at: null }), true);
  assert.equal(needsInitialReview({ ticket_number: "1042" }), true);
});

test("needsInitialReview: nicht bei geprüften Einträgen, Einträgen ohne Ticket oder ohne Angaben", () => {
  assert.equal(needsInitialReview({ ticket_number: "1042", last_verified_at: "2026-10-01T08:00:00Z" }), false);
  assert.equal(needsInitialReview({ ticket_number: null, last_verified_at: null }), false);
  assert.equal(needsInitialReview({ ticket_number: "", last_verified_at: null }), false);
  assert.equal(needsInitialReview({}), false);
  assert.equal(needsInitialReview(null), false);
});

test("isEntryReviewDue: Ticket-Eintrag ist am Erstelltag schon fällig, ein gewöhnlicher Eintrag nicht", () => {
  const now = "2026-10-01T12:00:00Z";
  assert.equal(isEntryReviewDue({ ticket_number: "1042", created_at: now, last_verified_at: null }, 12, now), true);
  assert.equal(isEntryReviewDue({ ticket_number: null, created_at: now, last_verified_at: null }, 12, now), false);
});

test("isEntryReviewDue: nach „Als geprüft markieren“ gilt wieder das Kategorie-Intervall", () => {
  const entry = { ticket_number: "1042", created_at: "2026-10-01T08:00:00Z", last_verified_at: "2026-10-01T09:00:00Z" };
  assert.equal(isEntryReviewDue(entry, 12, "2026-10-02T00:00:00Z"), false);
  assert.equal(isEntryReviewDue(entry, 12, "2027-10-02T00:00:00Z"), true);
});
