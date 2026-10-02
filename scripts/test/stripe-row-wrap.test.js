"use strict";
// Nachbesserung Welle G (Befund 7): die Sub-Zeile einer .stripe-row („Kunde · Vorgabe · seit“ in der Lagebild-Karte
// Grundschutz) darf in schmalen Karten umbrechen statt abzuschneiden — als zentraler Modifikator .is-wrap in
// shared/tokens.css, nur ab 641 px (auf dem Handy bleibt es bei der einen Zeile, den vollen Text trägt das title).
// Liegt hier, weil die Prüfung tokens.css und das Skript der Karte zusammen liest.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const tokens = fs.readFileSync(path.join(ROOT, "shared", "tokens.css"), "utf8");

test(".stripe-row-sub.is-wrap bricht erst ab 641 px um; die Grundregel (eine Zeile mit Auslassung) bleibt", () => {
  assert.match(tokens, /\.stripe-row-sub \{ display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
  assert.match(tokens, /@media \(min-width: 641px\) \{\s*\.stripe-row-sub\.is-wrap \{ white-space: normal; overflow-wrap: anywhere; \}\s*\}/);
});

test("die Lagebild-Karte setzt is-wrap und ein title; keine andere Karte ändert dadurch ihr Verhalten", () => {
  const src = fs.readFileSync(path.join(ROOT, "doku", "public", "grundschutz-ui.js"), "utf8");
  assert.match(src, /<span class="stripe-row-sub is-wrap" title="\$\{esc\(sub\)\}">\$\{esc\(sub\)\}<\/span>/);
  for (const file of ["customer-overview-ui.js", "health-score-ui.js", "rmm-dashboard-ui.js"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "doku", "public", file), "utf8"), /stripe-row-sub is-wrap/, `${file} bleibt bei der einen Zeile`);
  }
});
