"use strict";
// Design-Welle 5, Nachzug shared: das „⋯“ ist unter 640 px UND mit Finger (Tablet) selbst 44 × 44 px groß; auf der Karte
// reicht die erste Zeile bis unter das „⋯“, die Tippfläche ragt nicht in den Wert der zweiten Zeile.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const tokens = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "tokens.css"), "utf8");

test("Zeilenmenü-Knopf: 44 × 44 px unter 640 px und mit Finger, als eigene Regel außerhalb des Handy-Blocks", () => {
  assert.match(tokens, /@media \(max-width: 640px\), \(pointer: coarse\) \{ \.row-menu-btn \{ min-width: 44px; min-height: 44px; \} \}/);
  assert.equal((tokens.match(/^\s*\.row-menu-btn \{ min-width: 44px; min-height: 44px; \}/gm) || []).length, 0, "keine zweite, nur-Handy-Fassung");
});

test("Karte mit Zeilenmenü: erste Zeile mindestens so hoch, wie das „⋯“ reicht", () => {
  assert.match(tokens, /\.data-table\.is-cards tbody tr:has\(> td\.row-menu-cell\) > :first-child \{ padding-right: 44px; min-height: calc\(var\(--space-1\) \+ 44px - var\(--space-3\)\); \}/);
});
