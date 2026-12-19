// Ticketakte, Design-Welle 5: Prüfungen an public/app.js, soweit sie ohne Browser gehen
// (Aussehen hell/dunkel/375 prüft die Vorschau der Hauptsitzung).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

test("Titel-Stift: Symbolknopf im Kopf nur mit „Tickets bearbeiten“, er startet die Bearbeitung des Titels", () => {
  assert.match(app, /quick: can\("tickets\.bearbeiten"\) \? \[\{ id: "title-edit", label: "Titel bearbeiten", icon: EDIT_ICON \}\] : null,/);
  assert.match(app, /getElementById\("title-edit"\)\?\.addEventListener\("click", \(\) => \{ const el = document\.querySelector\("h1 \[data-inline=title\]"\); if \(el\) startInlineEdit\(el\); \}\);/);
});
