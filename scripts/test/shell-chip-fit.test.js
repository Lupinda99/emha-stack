// Durchklick 2026-12-08, F3: der Kundenchip ist das einzige Stück der Kopfleiste, dessen Breite von Daten abhängt.
// (a) Ein gekürzter Name hatte keinen Tooltip. (b) In doku rückte bei 1366px mit einem Namen von 25 Zeichen die
// ganze Reihe der Bereiche in eine zweite Zeile, obwohl der Chip nur etwas schmaler hätte sein müssen.
// Rein statisch (kein Browser); die Breiten selbst misst der Durchklick im Browser.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8").replace(/\r\n/g, "\n");
const js = read("shared/app-shell.js");
const css = read("shared/app-shell.css");

test("aktiver Kunde: der Chip trägt den vollen Namen (und die Nummer) als title", () => {
  const active = js.slice(js.indexOf('chipWrap.classList.add("is-active");'), js.indexOf("chipMenu = el("));
  assert.match(active, /b\.setAttribute\("title", customer\.name \+ \(customer\.number \? " · " \+ customer\.number : ""\)\);/);
});

test("fitNav kürzt zuerst den Chip und verlegt die Reihe erst, wenn das nicht reicht", () => {
  const fn = /function fitNav\(\) \{[\s\S]*?\n  \}\n/.exec(js)[0];
  const reset = fn.indexOf('header.style.removeProperty("--shell-chip-fit")');
  const fit = fn.indexOf("fitChip(() => navOver() || brandCut()) || fitChip(navOver)");
  const below = fn.lastIndexOf('header.classList.add("nav-below")');
  assert.ok(reset > 0, "jede Messung beginnt ohne die Vorgabe der letzten");
  assert.ok(fit > reset, "erst passen Reihe und Marke, sonst wenigstens die Reihe");
  assert.ok(below > fit, "die zweite Zeile ist der letzte Ausweg");
  // Vorschau 2026-12-08: gerechnet (Chipbreite minus Überlauf) reichte nicht, 10px weniger Chip brachten der Reihe
  // nur etwa 3px. Deshalb wird die Breite gemessen gesucht (Halbierung zwischen Untergrenze und heutiger Breite).
  assert.match(fn, /while \(hi - lo > 1\)/);
  assert.doesNotMatch(fn, /getBoundingClientRect\(\)\.width - over/);
  assert.match(fn, /CHIP_MIN_REM \* \(/, "nie schmaler als die Untergrenze des Platzplans");
  assert.match(js, /const CHIP_MIN_REM = 9;/);
});

test("die Stücke der Kopfleiste werden beobachtet: wächst eines nachträglich, wird neu gemessen", () => {
  // Kontoname, Glocke oder ein App-Knopf kommen nach dem ersten Messen. Die Leiste selbst ändert ihre Größe dabei
  // nicht, der bisherige Beobachter meldete nichts, und die Reihe blieb 2 bis 5px zu eng.
  assert.ok(js.includes("const parts = new ResizeObserver(later);"));
  assert.ok(js.includes("const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; fitNav(); }); };"),
    "neu messen im nächsten Bild, nicht im Beobachter (sonst „ResizeObserver loop“)");
});

test("app-shell.css: die Vorgabe aus fitNav begrenzt den Chip in der Kopfleiste", () => {
  assert.match(css, /\.shell-customer-btn \{[^}]*max-width: min\(var\(--shell-chip-fit, 22rem\), 22rem\);/);
  assert.match(css, /\.shell-customer-btn \{ max-width: min\(var\(--shell-chip-fit, 22rem\), clamp\(9rem, 9rem \+ \(100vw - 1280px\) \* 1\.5, 22rem\)\); \}/);
  // Auf dem Telefon steht der Chip in der eigenen Zeile außerhalb der Kopfleiste und bleibt unbegrenzt.
  assert.match(css, /\.shell-customer-bar \.shell-customer-btn \{ width: 100%; max-width: none;/);
});
