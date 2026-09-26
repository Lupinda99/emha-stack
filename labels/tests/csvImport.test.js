const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseCsvRows, MAX_ENTRIES } = require("../lib/csvImport");

test("detects a header row and strips it", () => {
  const { headers, rows } = parseCsvRows("Inventarnummer,Bezeichnung\nINV-1,Laptop\nINV-2,Monitor");
  assert.deepEqual(headers, ["Inventarnummer", "Bezeichnung"]);
  assert.deepEqual(rows, [
    ["INV-1", "Laptop"],
    ["INV-2", "Monitor"],
  ]);
});

test("treats data-only CSV (no recognizable header) as headerless", () => {
  const { headers, rows } = parseCsvRows("INV-1,Laptop\nINV-2,Monitor");
  assert.equal(headers, null);
  assert.deepEqual(rows, [
    ["INV-1", "Laptop"],
    ["INV-2", "Monitor"],
  ]);
});

test("handles quoted commas and ragged column counts", () => {
  const { rows } = parseCsvRows('Titel,Zusatz\n"Serverraum, Rack 3",Switch\nNurTitel');
  assert.deepEqual(rows, [
    ["Serverraum, Rack 3", "Switch"],
    ["NurTitel"],
  ]);
});

test("trims cells and caps their length", () => {
  const { rows } = parseCsvRows(`Titel\n  padded  \n${"x".repeat(200)}`);
  assert.equal(rows[0][0], "padded");
  assert.equal(rows[1][0].length, 120);
});

test("caps at MAX_ENTRIES data rows but reports the true total and that it truncated", () => {
  const csv = "Titel\n" + Array.from({ length: MAX_ENTRIES + 20 }, (_, i) => `T${i}`).join("\n");
  const { rows, totalRows, truncated } = parseCsvRows(csv);
  assert.equal(rows.length, MAX_ENTRIES);
  // A7-Audit: vorher gab es keinen Weg zu erkennen, dass 20 Zeilen unbemerkt fehlen.
  assert.equal(totalRows, MAX_ENTRIES + 20);
  assert.equal(truncated, true);
});

test("truncated is false when the row count is within MAX_ENTRIES, even exactly at the limit", () => {
  const csv = "Titel\n" + Array.from({ length: MAX_ENTRIES }, (_, i) => `T${i}`).join("\n");
  const { rows, totalRows, truncated } = parseCsvRows(csv);
  assert.equal(rows.length, MAX_ENTRIES);
  assert.equal(totalRows, MAX_ENTRIES);
  assert.equal(truncated, false);
});

test("empty input yields no headers and no rows", () => {
  const { headers, rows, totalRows, truncated } = parseCsvRows("");
  assert.equal(headers, null);
  assert.deepEqual(rows, []);
  assert.equal(totalRows, 0);
  assert.equal(truncated, false);
});
