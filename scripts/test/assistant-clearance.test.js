"use strict";
// ID-10 (Design-Welle 5): der Assistent schwebt nicht mehr unten rechts über dem Inhalt, sondern sitzt als Symbolknopf in der
// Kopfleiste (Platz .shell-assistant-slot, gebaut von app-shell.js, befüllt von assistant-widget.js). Vorher (Q1, Live-Check
// tickets 2026-10-01) reservierten tokens.css unten Luft für den 52-px-Knopf (`:root main`, `.work-shell > main`, Ränder der
// Arbeitsfläche, Toast). Diese Reservierung entfällt; das CSS des Widgets steht in tokens.css und nicht mehr als Text im Skript.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const shared = (f) => fs.readFileSync(path.join(__dirname, "..", "..", "shared", f), "utf8");
const tokens = shared("tokens.css");
const widget = shared("assistant-widget.js");
const shell = shared("app-shell.js");

test("keine reservierte Luft mehr für einen schwebenden Assistenten (weder Seiten noch Toast noch Arbeitsfläche)", () => {
  assert.doesNotMatch(tokens, /48px \+ var\(--space-5\) \+ env\(safe-area-inset-bottom\)/);
  assert.doesNotMatch(tokens, /52px \+ 1\.5rem/);
  assert.doesNotMatch(tokens, /\.work-col\.is-scroll:last-child \{ margin-bottom: 3\.75rem/);
  assert.doesNotMatch(tokens, /table-wrap\.is-fill \{ padding-bottom: 4\.5rem/);
  assert.doesNotMatch(tokens, /bottom: calc\(1\.5rem \+ 52px/);
});

test("Handy: Luft unten nur noch, wo ein Knopf weiter schwebt (know .assistant-fab, Rückfall .ops-assistant-fab)", () => {
  assert.match(
    tokens,
    /:root:has\(\.assistant-fab, \.ops-assistant-fab\) main \{ padding-bottom: calc\(52px \+ var\(--space-5\) \+ var\(--space-3\) \+ env\(safe-area-inset-bottom\)\); \}/
  );
  // keine andere, unbedingte Luft auf main
  assert.doesNotMatch(tokens, /\n\s*:root main \{ padding-bottom/);
  assert.match(tokens, /html:has\(\.assistant-fab, \.ops-assistant-fab\):not\(:has\(\.save-bar:not\(\[hidden\]\)\)\) \.toast-region \{ bottom:/);
});

test("die Shell hält den Platz bereit, das Widget hängt den Knopf dort ein und fällt nur ohne Leiste auf den schwebenden zurück", () => {
  assert.match(shell, /class="shell-assistant-slot"/);
  assert.match(widget, /header\.app-header \.shell-assistant-slot/);
  assert.match(widget, /class="icon-btn shell-assistant"/);
  assert.match(widget, /class="ops-assistant-fab"/);
  assert.match(tokens, /\.shell-assistant-slot \{ display: contents; \}/);
  assert.match(tokens, /\.ops-assistant-fab \{[^}]*bottom: 1\.5rem;[^}]*width: 52px; height: 52px;/s);
});

test("das Widget schreibt kein CSS mehr zur Laufzeit (CSS gehört in tokens.css)", () => {
  const code = widget.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /createElement\("style"\)/);
  assert.doesNotMatch(code, /const STYLE\b/);
  for (const sel of [".ops-assistant-panel", ".ops-assistant-proposal", ".ops-assistant-form", ".ops-assistant-risk"]) {
    assert.ok(tokens.includes(sel), `${sel} steht in tokens.css`);
  }
});

test("das Symbol kommt aus dem gemeinsamen Satz (chat, nicht der Blitz)", () => {
  assert.match(widget, /stackIcon\("chat"/);
  assert.doesNotMatch(widget, /stackIcon\("zap"/);
});
