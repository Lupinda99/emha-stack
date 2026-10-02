"use strict";
// Richtlinien-Karten auf dem Handy (Nachbesserung Welle H, Browser-Check Staging, Befund 7): Kunde › RMM-Einstellungen ›
// Richtlinie und Gerät › Einstellungen › Richtlinie zeigen jede Einstellung als Tabelle .is-cards. Die Zelle „Einstellung“
// hatte Namen und Hilfetext als lose Kinder einer Flex-Zeile (tokens.css: .is-cards td/th { display: flex }) – Name und
// Hilfe wurden zu zwei schmalen Spalten, „Signierte Befehle“ stand Buchstabe für Buchstabe untereinander.
// Behebung nach UI-Playbook (Handy-Karten mit Rollen): die Zelle trägt data-card="title" – Überschrift der Karte, Name und
// Hilfetext untereinander, darunter „Wert“ und „Woher“ als Beschriftung/Wert-Zeilen. Keine app-eigene Kopie einer gemeinsamen
// Komponente; oberhalb von 640 px ändert sich nichts. Die Regeln in shared/tokens.css prüft scripts/test/policy-cards-phone.test.js
// (die doku-Tests laufen in der CI im doku-Container, dort gibt es kein ../shared).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const TEMPLATES = [
  ["Gerät › Einstellungen › Richtlinie", "public/rmm-tools-ui.js"],
  ["Kunde › RMM-Einstellungen › Richtlinie", "public/rmm-admin-ui.js"],
];

for (const [name, file] of TEMPLATES) {
  test(`${name}: die Zelle „Einstellung“ ist der Titel der Karte (data-card="title"), Wert und Woher bleiben Beschriftung/Wert`, () => {
    const src = read(file);
    const cells = [...src.matchAll(/<th scope="row" data-label="Einstellung"[^>]*>/g)].map((m) => m[0]);
    assert.equal(cells.length, 1, "genau eine Vorlage für die Einstellungszeile");
    assert.match(cells[0], /data-card="title"/);
    // Wert und Woher tragen keine Rolle: sie bleiben „Beschriftung links, Wert rechts“ unter dem Titel.
    const at = src.indexOf(cells[0]);
    const row = src.slice(at, at + 800);
    assert.match(row, /<td data-label="Wert">/);
    assert.match(row, /<td data-label="Woher">/);
    assert.doesNotMatch(row, /<td data-label="(Wert|Woher)"[^>]*data-card/);
    // Name und Hilfetext stehen zusammen in der Titelzelle (Hilfe als Block darunter, nicht als zweite Spalte).
    assert.match(row, /<th scope="row"[^>]*>\$\{escapeHtml\([^)]*\.label\)\}\$\{help \? `<div class="text-xs fw-normal muted">/);
    // Die Tabelle ist (von Hand) eine Kartentabelle mit Kopf für die Desktop-Ansicht.
    assert.match(src, /<table class="data-table is-compact is-cards">[\s\S]{0,200}<th scope="col">Einstellung<\/th><th scope="col">Wert<\/th><th scope="col">Woher<\/th>/);
  });
}
