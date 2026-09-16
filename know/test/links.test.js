const test = require("node:test");
const assert = require("node:assert/strict");
const { validateLinkTarget, dedupeAppend } = require("../lib/links");

test("validateLinkTarget rejects linking an entry to itself", () => {
  const r = validateLinkTarget(5, 5);
  assert.ok(r.error);
});

test("validateLinkTarget accepts two different entries", () => {
  assert.deepEqual(validateLinkTarget(5, 6), { ok: true });
});

test("validateLinkTarget rejects non-numeric ids", () => {
  const r = validateLinkTarget(5, "abc");
  assert.ok(r.error);
});

test("dedupeAppend skips rows already present by id", () => {
  const base = [{ id: 1 }, { id: 2 }];
  const extra = [{ id: 2 }, { id: 3 }];
  assert.deepEqual(dedupeAppend(base, extra, 10), [{ id: 1 }, { id: 2 }, { id: 3 }]);
});

test("dedupeAppend caps the number of appended rows", () => {
  const base = [{ id: 1 }];
  const extra = [{ id: 2 }, { id: 3 }, { id: 4 }];
  assert.deepEqual(dedupeAppend(base, extra, 2), [{ id: 1 }, { id: 2 }, { id: 3 }]);
});

test("dedupeAppend with empty extras returns base unchanged", () => {
  const base = [{ id: 1 }];
  assert.deepEqual(dedupeAppend(base, [], 10), [{ id: 1 }]);
});
