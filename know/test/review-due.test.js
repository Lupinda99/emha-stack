// SQL-Fragmente der „Prüfung fällig“-Abfragen (lib/review-due.js, P8 "wissen-aus-ticket"): ein aus
// einem Ticket entstandener Eintrag ohne erste Prüfung ist sofort fällig, jeder andere erst nach
// (zuletzt geprüft, sonst erstellt) + Kategorie-Intervall. Beide Abfragen (/api/entries-review-due
// und die Attention Queue) bauen ihre Bedingung aus denselben Fragmenten -- der Quelltext-Test unten
// hält sie davon ab, wieder auseinanderzulaufen. Die echte Auswertung gegen Postgres steht in
// review-due-db.test.js (nur mit KNOW_TEST_DATABASE_URL).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { reviewDueSql } = require("../lib/review-due");

test("Bedingung: Ticket-Eintrag ohne Prüfung ODER Intervall abgelaufen", () => {
  const d = reviewDueSql(12);
  assert.equal(d.pendingSql, "(e.ticket_number IS NOT NULL AND e.last_verified_at IS NULL)");
  assert.ok(d.whereSql.includes(d.pendingSql));
  assert.ok(d.whereSql.includes("COALESCE(e.last_verified_at, e.created_at)"));
  assert.ok(d.whereSql.includes("COALESCE(ri.months, 12)"));
  assert.ok(d.whereSql.endsWith("<= now())"));
});

test("fällig seit: erstellt am bei Ticket-Einträgen ohne Prüfung, sonst Bezug + Intervall", () => {
  const d = reviewDueSql(12);
  assert.ok(d.dueSinceSql.startsWith(`CASE WHEN ${d.pendingSql} THEN e.created_at ELSE `));
  assert.ok(d.dueSinceSql.includes("COALESCE(e.last_verified_at, e.created_at) + (COALESCE(ri.months, 12) || ' months')::interval"));
  assert.ok(d.dueSinceSql.endsWith(" END"));
});

test("Standardintervall wird eingesetzt, ungültige Werte fallen auf 12 Monate zurück", () => {
  assert.ok(reviewDueSql(6).whereSql.includes("COALESCE(ri.months, 6)"));
  for (const bad of [undefined, null, 0, -3, 1.5, "12; DROP TABLE entries", NaN]) {
    assert.ok(reviewDueSql(bad).whereSql.includes("COALESCE(ri.months, 12)"), String(bad));
  }
});

test("server.js: beide Fälligkeits-Abfragen nutzen die gemeinsamen Fragmente, keine eigene Rechnung mehr", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.equal((src.match(/reviewDueSql\(DEFAULT_REVIEW_MONTHS\)/g) || []).length, 2);
  assert.ok(!src.includes("COALESCE(e.last_verified_at, e.created_at)"), "Fälligkeit nicht mehr von Hand in server.js");
  assert.ok(src.includes("${due.dueSinceSql}") && src.includes("${due.whereSql}"));
});
