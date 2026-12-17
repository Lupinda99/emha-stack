"use strict";
// AX-11 (Design-Audit 2026-12-16): Der Aufdecken-Knopf (Auge) am WLAN-Passwort startet mit
// aria-pressed="false" und führt den Zustand über stackReveal (shared/copy.js) nach; sein Name (aria-label aus
// renumberRows) bleibt konstant. Icon-Knöpfe ohne sichtbaren Text tragen keinen „×“ als Zeichen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

test("Aufdecken-Knopf im Markup startet mit aria-pressed=\"false\"", () => {
  const m = SRC.match(/<button\b[^>]*\bpw-reveal-btn\b[^>]*>/);
  assert.ok(m, "pw-reveal-btn fehlt im Markup");
  assert.match(m[0], /\baria-pressed="false"/);
});

test("das Aufdecken läuft über stackReveal (aria-pressed, Wieder-Maskieren), der Name kommt aus renumberRows", () => {
  const m = SRC.match(/stackReveal\(revealBtn, input[^)]*\);/);
  assert.ok(m, "stackReveal für den Aufdecken-Knopf nicht gefunden");
  // Der Name (aria-label) kommt aus renumberRows; stackReveal ändert ihn nicht.
  assert.match(SRC, /revealBtn\.setAttribute\("aria-label", `Passwort anzeigen – Zeile \$\{n\}`\)/);
});

test("Icon-Knöpfe tragen ein SVG statt eines Textzeichens „×“", () => {
  assert.ok(!/class="btn-icon[^"]*"[^>]*>\s*×\s*</.test(SRC), "btn-icon mit „×“ als Inhalt");
});
