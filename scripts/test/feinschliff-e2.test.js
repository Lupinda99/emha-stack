"use strict";
// Feinschliff aus den Live-Browser-Checks (Wellen C und D, 2026-10-01): Prüfungen, die mehr als eine App
// betreffen (zentrales CSS in shared/ und die Apps, die es benutzen; Demo-Seeds zweier Apps), liegen hier —
// App-Tests dürfen nichts außerhalb ihrer App lesen (no-cross-app-reads.test.js). Läuft ohne node_modules.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const tokens = read("shared/tokens.css");

test("Etikett (.badge) ist nie breiter als sein Platz; .badge-wrap lässt einen ganzen Satz umbrechen", () => {
  const base = tokens.match(/\n\.badge \{[^}]*\}/)[0];
  assert.match(base, /max-width:\s*100%/, "kein Querscroll auf dem Handy (settings: Kette prüfen, 391 px bei 390)");
  assert.match(base, /overflow-wrap:\s*anywhere/, "anywhere senkt auch die Mindestbreite, break-word täte das nicht");
  assert.match(base, /white-space:\s*nowrap/, "ein Zustandswort bleibt in einer Zeile");
  assert.match(tokens, /\.badge-wrap \{[^}]*white-space:\s*normal/);
  // Dokumentiert im Katalog.
  assert.match(read("shared/design.html"), /class="badge badge-ok badge-wrap"/);
});

test("Dichte Tabelle (.data-table.is-compact) bleibt zentral — die Ticket-Vorlagen nutzen sie statt eigenem CSS", () => {
  assert.match(tokens, /\.data-table\.is-compact :is\(th, td\) \{ padding: 0\.5rem 0\.625rem;/);
  const app = read("tickets/public/app.js");
  const sec = app.slice(app.indexOf('data-sec="tpl"'), app.indexOf('data-sec="rec"'));
  assert.match(sec, /<table class="data-table is-compact">/);
});
