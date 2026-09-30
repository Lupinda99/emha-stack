// Welle 0, Punkte 5 und 6: Gruppenzeile mit nur einem .row-link, Zeitart „Deaktivieren“ mit Rückfrage.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

test("Kategorien > Gruppen: je Zeile genau ein row-link, Mitglieder ein eigener Knopf", () => {
  const app = pub("app.js");
  const start = app.indexOf("data.teams.map((g) => `<tr");
  assert.ok(start >= 0);
  const row = app.slice(start, app.indexOf("</tr>", start));
  assert.equal((row.match(/class="row-link/g) || []).length, 1);
  assert.match(row, /row-link team-edit/);
  assert.match(row, /btn btn-ghost btn-sm team-members/);
});

test("Zeitarten: Deaktivieren fragt vorher per stackDialog.confirm", () => {
  const src = pub("activities.js");
  const i = src.indexOf('querySelectorAll(".at-toggle")');
  assert.ok(i >= 0);
  const block = src.slice(i, src.indexOf(".at-del", i));
  assert.match(block, /stackDialog\.confirm\(/);
  assert.ok(block.indexOf("stackDialog.confirm") < block.indexOf("api("));
});
