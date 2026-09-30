// Durchklick-Rest 2026-09-30 (w0d): go „Archivieren“ fragt nach und nennt die Folge.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("go: Archivieren fragt per stackDialog.confirm nach (Wiederherstellen nicht) und meldet Fehler", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "..", "public", "views-carriers.js"), "utf8");
  const i = js.indexOf('document.getElementById("archive-btn")');
  const block = js.slice(i, i + 1100);
  assert.match(block, /!item\.archived_at && !\(await stackDialog\.confirm\(/);
  assert.match(block, /404/);
  assert.match(block, /stackDialog\.error/);
});
