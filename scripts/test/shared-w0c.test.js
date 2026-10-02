"use strict";
// Welle 0c (2026-09-30): Prüfungen an shared/, die früher in doku/durchklick-w0c.test.js standen.
// Hier im Repo-Test, weil die App-Tests in ihrem Container kein ../shared sehen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

test("N1: stackDialog.prompt kennt required: false (leere Eingabe erlaubt)", () => {
  assert.match(read("shared", "dialog.js"), /o\.required !== false/);
});

test("N3: Raster-Formularzeilen erzwingen keine Mindestbreite über die Kartenbreite hinaus", () => {
  assert.match(read("shared", "tokens.css"), /\.field-row \{\s*display: grid;\s*grid-template-columns: repeat\(auto-fit, minmax\(min\(var\(--col-min, 220px\), 100%\), 1fr\)\);/);
});

test("F6 (w4d): Kombi-Auswahl zeigt jeden Vorschlag nur einmal", () => {
  assert.match(read("shared", "combobox.js"), /jeder Vorschlag nur einmal/);
});

test("rl-fix1: Bedienelemente im .chip liegen über der Tippfläche ::before (× im Kundengruppen-Dialog klickbar)", () => {
  assert.match(read("shared", "tokens.css"), /\.chip > :where\(button, a, input, select\) \{ position: relative; z-index: 1; \}/);
});
