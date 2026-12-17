"use strict";
// AX-05: Prüfungen im Browser melden den Fehler am Feld (aria-invalid + aria-describedby über
// stackDialog.fieldError), statt die Zeile des Formulars zu füllen und den Fokus selbst zu setzen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

test("Ticket-Dialog: Kunde und Titel gehen als Feld an fieldError, kein eigener focus()-Aufruf", () => {
  const src = read("app.js");
  assert.match(src, /fieldError\(overlay, "Bitte einen Kunden wählen\.", customerSel\)/);
  assert.match(src, /fieldError\(overlay, "Titel erforderlich\.", overlay\.querySelector\("#tf-title"\)\)/);
  assert.doesNotMatch(src, /customerSel\.focus\(\); return;/);
});

test("Vertrags- und Projektdialog: das fehlerhafte Feld (r.focus) geht als dritter Parameter mit", () => {
  for (const f of ["app.js", "projects.js"]) {
    const src = read(f);
    assert.match(src, /fieldError\(overlay, r\.error, overlay\.querySelector\(r\.focus\)\)/, f);
    assert.doesNotMatch(src, /querySelector\(r\.focus\)\?\.focus\(\)/, f);
  }
});
