"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseWhoisExpiry, daysUntil } = require("../lib/domain-expiry");

test("parseWhoisExpiry: parses RFC3339-style date", () => {
  const r = parseWhoisExpiry("2027-09-16T04:00:00Z");
  assert.equal(r.valid, true);
  assert.equal(r.date, "2027-09-16T04:00:00.000Z");
});

test("parseWhoisExpiry: parses plain date", () => {
  const r = parseWhoisExpiry("2027-09-16");
  assert.equal(r.valid, true);
});

test("parseWhoisExpiry: parses legacy DD-Mon-YYYY format", () => {
  const r = parseWhoisExpiry("16-sep-2027");
  assert.equal(r.valid, true);
  assert.equal(r.date, "2027-09-16T00:00:00.000Z");
});

test("parseWhoisExpiry: unparseable text is invalid, not a throw", () => {
  const r = parseWhoisExpiry("see registrar website");
  assert.equal(r.valid, false);
  assert.equal(r.date, null);
});

test("parseWhoisExpiry: null/empty input is invalid", () => {
  assert.equal(parseWhoisExpiry(null).valid, false);
  assert.equal(parseWhoisExpiry("").valid, false);
});

test("daysUntil: computes whole days from a fixed reference point", () => {
  const now = Date.parse("2026-09-16T00:00:00Z");
  assert.equal(daysUntil("2026-09-26T00:00:00Z", now), 10);
  assert.equal(daysUntil("2026-09-06T00:00:00Z", now), -10);
});
