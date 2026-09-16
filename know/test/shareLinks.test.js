const test = require("node:test");
const assert = require("node:assert/strict");
const { generateToken, validateExpiresInDays, shareLinkStatus } = require("../lib/shareLinks");

test("generateToken returns a 48-char hex string, different each time", () => {
  const a = generateToken();
  const b = generateToken();
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.notEqual(a, b);
});

test("validateExpiresInDays accepts empty/null/undefined as 'no expiry'", () => {
  assert.deepEqual(validateExpiresInDays(null), { ok: true, days: null });
  assert.deepEqual(validateExpiresInDays(undefined), { ok: true, days: null });
  assert.deepEqual(validateExpiresInDays(""), { ok: true, days: null });
});

test("validateExpiresInDays accepts a valid day count", () => {
  assert.deepEqual(validateExpiresInDays(30), { ok: true, days: 30 });
});

test("validateExpiresInDays rejects zero, negative, non-integer, and too-large values", () => {
  assert.ok(validateExpiresInDays(0).error);
  assert.ok(validateExpiresInDays(-5).error);
  assert.ok(validateExpiresInDays(2.5).error);
  assert.ok(validateExpiresInDays(400).error);
});

test("shareLinkStatus is 'aktiv' with no expiry and no revoke", () => {
  assert.equal(shareLinkStatus({ revoked_at: null, expires_at: null }), "aktiv");
});

test("shareLinkStatus is 'abgelaufen' once expires_at is in the past", () => {
  assert.equal(shareLinkStatus({ revoked_at: null, expires_at: "2020-01-01T00:00:00Z" }, "2026-01-01T00:00:00Z"), "abgelaufen");
});

test("shareLinkStatus is 'widerrufen' even if not yet expired", () => {
  assert.equal(
    shareLinkStatus({ revoked_at: "2026-01-01T00:00:00Z", expires_at: "2030-01-01T00:00:00Z" }, "2026-06-01T00:00:00Z"),
    "widerrufen"
  );
});

test("shareLinkStatus prefers 'widerrufen' over 'abgelaufen' when both apply", () => {
  assert.equal(
    shareLinkStatus({ revoked_at: "2020-01-01T00:00:00Z", expires_at: "2020-01-01T00:00:00Z" }, "2026-01-01T00:00:00Z"),
    "widerrufen"
  );
});
