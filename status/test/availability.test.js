const { test } = require("node:test");
const assert = require("node:assert/strict");
const { percentFromRows } = require("../lib/availability");

test("percentFromRows combines hourly and raw rows", () => {
  const hourly = [{ upCount: 9, totalCount: 10 }]; // 90%
  const raw = [{ up: 1, counted: 1 }, { up: 0, counted: 1 }]; // 1 of 2
  // total up = 9 + 1 = 10, total = 10 + 2 = 12
  assert.equal(percentFromRows(raw, hourly), (10 / 12) * 100);
});

test("percentFromRows ignores raw rows during maintenance (counted = 0)", () => {
  const raw = [{ up: 0, counted: 0 }, { up: 1, counted: 1 }];
  assert.equal(percentFromRows(raw, []), 100);
});

test("percentFromRows returns null when nothing was counted", () => {
  assert.equal(percentFromRows([], []), null);
  assert.equal(percentFromRows([{ up: 0, counted: 0 }], []), null);
});

test("percentFromRows: all down is 0%", () => {
  assert.equal(percentFromRows([{ up: 0, counted: 1 }, { up: 0, counted: 1 }], []), 0);
});
