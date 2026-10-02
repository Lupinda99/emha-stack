"use strict";
// Q1 (Live-Check tickets 2026-10-01, Randhinweis R1): unten rechts schwebt der Assistent (52 px, 1,5 rem vom Rand;
// auf dem Handy 48 px, 0,75 rem). Eine Seite, bei der das Fenster scrollt, braucht unten Luft, sonst endet der letzte
// Knopf (Pager „Weiter", „⋯" der letzten Zeile) unter ihm. Für Arbeitsseiten (main.page-work, nur doku und tickets)
// nahm `main.page-work { padding }` die Luft der Handy-Regel `:root main` wieder weg, und ab 641 px gab es sie nie.
// Gegenprobe im Browser: Pager und Assistent überschneiden sich am Seitenende in keiner Breite von 390 bis 1920 px,
// Arbeitsflächen mit fester Höhe (.work-body.is-fit, ab 1181 px) behalten ihren Rand (kein Fenster-Scroll).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const tokens = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "tokens.css"), "utf8");

// Der Körper eines @media-Blocks mit genau dieser Bedingung (ohne verschachtelte Klammern in den Regeln: reicht hier).
function mediaBody(condition) {
  const head = `@media ${condition} {`;
  const at = tokens.indexOf(head);
  assert.ok(at >= 0, `@media ${condition} fehlt in shared/tokens.css`);
  const end = tokens.indexOf("\n}", at);
  return tokens.slice(at + head.length, end);
}

test("Handy (bis 640 px): Arbeitsseiten behalten die Luft der Regel :root main — Assistent 48 px + 0,75 rem", () => {
  const body = mediaBody("screen and (max-width: 640px)");
  assert.match(body, /\.work-shell > main \{ padding-bottom: calc\(0\.75rem \+ 48px \+ var\(--space-5\) \+ env\(safe-area-inset-bottom\)\); \}/);
  // dieselbe Rechnung wie die allgemeine Handy-Regel
  assert.match(tokens, /:root main \{ padding-bottom: calc\(0\.75rem \+ 48px \+ var\(--space-5\) \+ env\(safe-area-inset-bottom\)\); \}/);
});

test("641 bis 1180 px: jede Arbeitsseite scrollt im Fenster und bekommt Luft für den Assistenten (52 px + 1,5 rem)", () => {
  const body = mediaBody("screen and (min-width: 641px) and (max-width: 1180px)");
  assert.match(body, /\.work-shell > main \{ padding-bottom: calc\(52px \+ 1\.5rem \+ var\(--space-3\)\); \}/);
});

test("ab 1181 px: nur Seiten OHNE feste Arbeitsfläche — .work-body.is-fit hat eine Fensterhöhe und bleibt ausgenommen", () => {
  const body = mediaBody("screen and (min-width: 1181px)");
  assert.match(body, /\.work-shell > main:not\(:has\(\.work-body\.is-fit\)\) \{ padding-bottom: calc\(52px \+ 1\.5rem \+ var\(--space-3\)\); \}/);
  // Kein Rand auf main ohne diese Ausnahme: sonst wüchse jede Arbeitsfläche über das Fenster hinaus.
  assert.doesNotMatch(body, /\.work-shell > main \{ padding-bottom/);
});

test("die Regeln gelten nur am Bildschirm, nicht im Druck", () => {
  for (const cond of ["screen and (max-width: 640px)", "screen and (min-width: 641px) and (max-width: 1180px)", "screen and (min-width: 1181px)"]) {
    assert.ok(tokens.includes(`@media ${cond} {`), cond);
  }
});

test("der Abstand reicht über die Höhe des Assistenten hinaus (Knopf plus Rand plus etwas Luft)", () => {
  // 52 px Knopf + 1,5 rem Rand + 12 px Luft = 88 px bei 16 px Schriftgröße; der Knopf selbst ist 52 px hoch.
  const widget = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "assistant-widget.js"), "utf8");
  assert.match(widget, /\.ops-assistant-fab \{[^}]*bottom: 1\.5rem;[^}]*width: 52px; height: 52px;/s);
  assert.match(widget, /@media \(max-width: 640px\) \{\s*\.ops-assistant-fab \{ width: 48px; height: 48px; right: 0\.75rem; bottom: calc\(0\.75rem \+ env\(safe-area-inset-bottom\)\); \}/);
});
