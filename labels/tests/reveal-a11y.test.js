"use strict";
// AX-11 (Design-Audit 2026-12-16): Der Aufdecken-Knopf (Auge) am WLAN-Passwort startet mit
// aria-pressed="false" und führt den Zustand im Klick-Handler nach; sein Name (aria-label aus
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

test("der Klick-Handler führt aria-pressed nach, ohne den Namen umzuschreiben", () => {
  const m = SRC.match(/revealBtn\.addEventListener\("click", \(\) => \{[\s\S]*?\n  \}\);/);
  assert.ok(m, "Klick-Handler des Aufdecken-Knopfs nicht gefunden");
  assert.match(m[0], /revealBtn\.setAttribute\("aria-pressed", String\(!showing\)\)/);
  assert.ok(!/setAttribute\("aria-label"/.test(m[0]), "der Name darf sich nicht ändern");
});

test("Icon-Knöpfe tragen ein SVG statt eines Textzeichens „×“", () => {
  assert.ok(!/class="btn-icon[^"]*"[^>]*>\s*×\s*</.test(SRC), "btn-icon mit „×“ als Inhalt");
});
