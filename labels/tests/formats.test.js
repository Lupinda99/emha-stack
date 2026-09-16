const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  SHEET_FORMATS,
  TAPE_FORMATS,
  ROLL_FORMATS,
  ALL_FORMATS,
  getFormat,
  perSheet,
  cellPosition,
  footprint,
  mmToPt,
} = require("../lib/formats");

test("every manufacturer sheet format's grid exactly fills the A4 page (0.1mm tolerance)", () => {
  for (const f of SHEET_FORMATS) {
    if (f.approximate) continue; // the free-cut fallback format is deliberately not exact
    const { width, height } = footprint(f);
    assert.ok(
      Math.abs(width - f.page.width) < 0.1,
      `${f.id}: computed width ${width} != page width ${f.page.width}`
    );
    assert.ok(
      Math.abs(height - f.page.height) < 0.1,
      `${f.id}: computed height ${height} != page height ${f.page.height}`
    );
  }
});

test("cellPosition places labels left-to-right, top-to-bottom without overlap", () => {
  const f = getFormat("avery-l7160");
  const first = cellPosition(f, 0);
  const second = cellPosition(f, 1);
  const rowTwoStart = cellPosition(f, f.columns);
  assert.deepEqual(first, { col: 0, row: 0, x: f.marginLeft, y: f.marginTop });
  assert.equal(second.x, first.x + f.label.width + f.gapX);
  assert.equal(second.y, first.y);
  assert.equal(rowTwoStart.x, first.x);
  assert.equal(rowTwoStart.y, first.y + f.label.height + f.gapY);
});

test("perSheet matches columns * rows", () => {
  const f = getFormat("avery-3652");
  assert.equal(perSheet(f), 21);
});

test("all format ids are unique", () => {
  const ids = ALL_FORMATS.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("tape formats cover the documented Brother TZe widths incl. 36mm", () => {
  const widths = TAPE_FORMATS.map((f) => f.tapeWidth).sort((a, b) => a - b);
  assert.deepEqual(widths, [3.5, 6, 9, 12, 18, 24, 36]);
});

test("roll formats have either a fixed label size (single) or a tape width (tape), never both", () => {
  for (const f of ROLL_FORMATS) {
    if (f.kind === "single") {
      assert.ok(f.label && f.label.width > 0 && f.label.height > 0, `${f.id} missing label size`);
    } else if (f.kind === "tape") {
      assert.ok(f.tapeWidth > 0, `${f.id} missing tapeWidth`);
    } else {
      assert.fail(`${f.id} has unexpected kind ${f.kind}`);
    }
  }
});

test("mmToPt converts using the standard 72pt/inch, 25.4mm/inch ratio", () => {
  assert.ok(Math.abs(mmToPt(25.4) - 72) < 1e-9);
  assert.ok(Math.abs(mmToPt(0) - 0) < 1e-9);
});

test("getFormat returns undefined for an unknown id", () => {
  assert.equal(getFormat("does-not-exist"), undefined);
});
