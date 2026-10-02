"use strict";
// Feinschliff aus den Live-Browser-Checks (Wellen C und D, 2026-10-01): kleine Layout- und
// Hinweis-Befunde der Geräteakte. Geprüft als Quelltext, ohne Browser und ohne node_modules
// (die CI startet `node --test` im doku-Verzeichnis gegen ein nacktes node:20-alpine).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const rule = (css, selector) => {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`));
  return m ? m[1] : null;
};

test("Erkannte Änderung (.sugg-row): kein starres Raster mehr, Werte behalten Platz und bleiben umbruchfähig", () => {
  const css = read("styles.css");
  const row = rule(css, ".sugg-row");
  assert.ok(row, ".sugg-row gefunden");
  // Das alte Raster „11rem | 1fr | auto“ gab der Wertespalte in der schmalen Mittelspalte 0 px.
  assert.doesNotMatch(row, /grid-template-columns/);
  assert.match(row, /display:\s*flex/);
  assert.match(row, /flex-wrap:\s*wrap/);
  // Werte: eigene Mindestbreite (Basis), schrumpfbar; Feldname fest, Aktionen nehmen ihre Breite.
  assert.match(rule(css, ".sugg-values"), /flex:\s*1 1 14rem/);
  assert.match(rule(css, ".sugg-values"), /min-width:\s*0/);
  assert.match(rule(css, ".sugg-field"), /flex:\s*0 0 11rem/);
  // Lange Werte brechen an Wortgrenzen, notfalls mitten im Wort — nie Zeichen für Zeichen bei 0 px.
  assert.match(rule(css, ".sugg-new"), /overflow-wrap:\s*anywhere/);
  assert.match(rule(css, ".sugg-old"), /overflow-wrap:\s*anywhere/);
  // Handy: Feld und Werte je eine volle Zeile.
  assert.match(css, /@media \(max-width: 720px\) \{\s*\.sugg-field, \.sugg-values \{ flex-basis: 100%; \}/);
});
