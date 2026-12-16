"use strict";
// Design-Welle 1, Paket shared (Design-Audit 2026-12-16): Prüfungen für die zentralen Bausteine, die sich ohne Browser
// belegen lassen. Die Begründungen stehen im Audit-Bericht und in docs/ui-playbook.md.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

// --- AX-09: Ansagen für Assistent, Befehlspalette, Vorschlagsliste, Auswahl mit Suche --------------------------------------
test("AX-09: Verlauf des Assistenten ist role=log (angesagt), „Assistent denkt nach …“ steht darin", () => {
  const src = read("shared", "assistant-widget.js");
  assert.match(src, /class="ops-assistant-messages" role="log" aria-live="polite"/);
  assert.match(src, /ops-assistant-typing">Assistent denkt nach …</);
});

test("AX-09: Befehlspalette sagt die Trefferzahl in einer sr-only role=status-Zeile an", () => {
  const src = read("shared", "app-shell.js");
  assert.match(src, /class="sr-only" id="shell-palette-status" role="status" aria-live="polite"/);
  assert.match(src, /function announceResults\(note\)/);
  const run = src.slice(src.indexOf("async function runSearch("), src.indexOf("function onPaletteKeydown("));
  assert.match(run, /announceResults\(/, "nach der Suche");
  assert.match(run, /announceResults\("Suche nicht erreichbar/, "auch im Fehlerfall");
});

test("AX-09: combobox.js und select-search.js sagen die Zahl der Vorschläge/Treffer an", () => {
  const combo = read("shared", "combobox.js");
  assert.match(combo, /setAttribute\("role", "status"\)/);
  assert.match(combo, /" Vorschläge"/);
  assert.match(combo, /"Keine Vorschläge"/);
  const sel = read("shared", "select-search.js");
  assert.match(sel, /status\.setAttribute\("role", "status"\)/);
  assert.match(sel, /"Keine Treffer" : items\.length === 1 \? "1 Treffer"/);
});
