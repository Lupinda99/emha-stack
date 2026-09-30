// Durchklick-Rest 2026-09-30 (w0d): share „In Papierkorb“ fragt nach und nennt die Folge.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("share: „In Papierkorb“ fragt per stackDialog.confirm nach", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "..", "public", "app.js"), "utf8");
  const i = js.indexOf('querySelectorAll("[data-revoke]")');
  const block = js.slice(i, i + 900);
  assert.match(block, /stackDialog\.confirm\(/);
  assert.match(block, /sofort ungültig/);
  assert.ok(block.indexOf("if (!confirmed) return;") < block.indexOf("runShareAction"));
});
