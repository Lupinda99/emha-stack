// Tests für lib/field-validate.js (Tiefen-Audit A1, Befund 1 und 18).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeDate, safeDateSql } = require("./field-validate");

test("leer bleibt erlaubt", () => {
  assert.deepEqual(normalizeDate(""), { ok: true, value: "" });
  assert.deepEqual(normalizeDate("   "), { ok: true, value: "" });
  assert.deepEqual(normalizeDate(undefined), { ok: true, value: "" });
  assert.deepEqual(normalizeDate(null), { ok: true, value: "" });
});

test("ISO bleibt ISO, TT.MM.JJJJ wird zu ISO", () => {
  assert.deepEqual(normalizeDate("2026-12-31"), { ok: true, value: "2026-12-31" });
  assert.deepEqual(normalizeDate(" 31.12.2026 "), { ok: true, value: "2026-12-31" });
  assert.deepEqual(normalizeDate("1.2.2027"), { ok: true, value: "2027-02-01" });
  assert.deepEqual(normalizeDate("2028-02-29"), { ok: true, value: "2028-02-29" });
  assert.deepEqual(normalizeDate("2026-12-31T00:00:00.000Z"), { ok: true, value: "2026-12-31" });
});

test("unmögliche Daten werden abgelehnt, nicht still verschoben", () => {
  for (const bad of ["2026-02-30", "2027-02-29", "30.02.2026", "2026-13-01", "2026-00-10", "31.04.2026"]) {
    const r = normalizeDate(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /kein gültiges Datum/, bad);
  }
});

test("Freitext und fremde Formate werden abgelehnt", () => {
  for (const bad of ["demnächst", "12/31/2026", "2026/12/31", "31.12.26", "2026-1-5", "0001-01-01"]) {
    const r = normalizeDate(bad);
    assert.equal(r.ok, false, bad);
  }
});

test("safeDateSql castet nur hinter einer CASE-Wache und nimmt nur Spaltennamen", () => {
  const sql = safeDateSql("l.ablaufdatum");
  assert.match(sql, /^\(CASE WHEN l\.ablaufdatum ~ .* AND pg_input_is_valid\(l\.ablaufdatum, 'date'\) THEN l\.ablaufdatum::date END\)$/);
  assert.throws(() => safeDateSql("x; DROP TABLE y"));
});
