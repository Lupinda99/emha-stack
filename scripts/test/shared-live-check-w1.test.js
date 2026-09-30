"use strict";
// Live-Check nach Welle 1 (2026-09-30), Teil shared/: hier im Repo-Test, weil die doku-Tests in ihrem
// Container kein ../shared sehen (doku/test/live-check-w1.test.js prüft den Rest).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

test("B15: die Schublade (unter 900 px) spannt sich zwischen Kopfleiste und Fensterrand auf", () => {
  const tokens = read("shared", "tokens.css");
  const start = tokens.indexOf("@media (max-width: 899px) {");
  const drawer = tokens.slice(start, tokens.indexOf(".work-shell.is-drawer-open .work-side", start));
  assert.match(drawer, /\.work-side \{[^}]*align-self: stretch;/);
});
