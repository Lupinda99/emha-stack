// Durchklick-Rest 2026-09-30 (w0d): Rollen ohne Querscroll; „Kopieren“ bei gespeichertem Wert gesperrt mit Grund.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

test("settings: Rollenraster einspaltig mit minmax(0,1fr) und Schalterspalten ohne feste Mindestbreite", () => {
  const css = read("styles.css");
  assert.match(css, /\.roles-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(css, /minmax\(min\(280px, 100%\), 1fr\)/);
});

test("settings: „Kopieren“ bei gespeichertem Geheimnis ist deaktiviert und nennt den Grund", () => {
  const js = read("app.js");
  assert.match(js, /data-stored="1" disabled aria-disabled="true" title="Gespeichert – nur neu setzen möglich/);
  assert.match(js, /document\.addEventListener\("input"/);
});
