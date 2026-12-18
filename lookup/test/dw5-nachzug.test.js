// Design-Welle 5, Nachzug (lookup): Ergebniszeilen halten die Bezeichnung zusammen, der lange Wert bricht um.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");

test("Ergebniszeile: Bezeichnung schrumpft nicht (A-Records bleibt einzeilig), Wert bricht um", () => {
  assert.match(css, /\.result-row:not\(\.wl-row\) > span:first-child \{ flex: 0 0 auto; max-width: 50%; \}/);
  assert.match(css, /\.result-row:not\(\.wl-row\) > span:last-child \{ min-width: 0; overflow-wrap: anywhere; text-align: right; \}/);
  assert.doesNotMatch(css, /^\.result-row > span:first-child \{[^}]*max-width/m, "die Überwachungszeile (Raster) bekommt keine 50-%-Grenze");
});
