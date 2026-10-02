// Feinschliff aus den Live-Browser-Checks (Wellen C und D, 2026-10-01), Seite tickets. Quelltext-Verträge
// ohne Browser: die Ansicht läuft nur im Browser, die Entscheidung steckt in Klassen und Markup.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

test("Ticket-Vorlagen (#/kategorien): dichte Tabelle, damit sie in der 784-px-Karte bei 1366 px nicht scrollt", () => {
  const app = pub("app.js");
  const sec = app.slice(app.indexOf('data-sec="tpl"'), app.indexOf('data-sec="rec"'));
  assert.ok(sec.length > 500, "Abschnitt gefunden");
  // Zentrale Dichte-Variante (tokens.css .data-table.is-compact: 0,5 rem / 0,625 rem Polster statt
  // 0,875 rem / 1 rem). Acht Spalten mit je 32 px Polster waren allein 96 px zu breit (857 px in 784 px).
  assert.match(sec, /<table class="data-table is-compact">/);
  assert.match(sec, /<th scope="col">Vorlage<\/th>[^]*<th scope="col">Zustand<\/th>/, "alle Spalten bleiben");
  const tokens = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "tokens.css"), "utf8");
  assert.match(tokens, /\.data-table\.is-compact :is\(th, td\) \{ padding: 0\.5rem 0\.625rem;/);
});
