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

// --- Nachbesserung Welle J, Befund 1: „Woher“ und „Weicht ab“ ---------------------------------------------------------------
// Auf dem Handy ist jede Zelle einer Kartentabelle eine Flex-Zeile (Beschriftung | Wert). Steht in der Zelle gemischter Inhalt – Text
// neben Elementen („geerbt von: <a>…</a>“, die Kurzfassung „Dateizugriff: <strong>lesen und ändern</strong> · …“, ein Wert mit
// Zusatzzeile –, wird jedes lose Textstück und jedes Element eine eigene Spalte, und neben dem langen Rest schrumpfen sie Buchstabe
// für Buchstabe (gemessen bei 390 px: „Werkseinstellung“ in fünf Zeilen, „Dateizugriff: lesen und ändern …“ elf bis vierzehn
// Zeilen à 8–10 px). Behebung: der Inhalt steht in EINEM Hüllelement (policyCellHtml, rmm-tools-ui.js); die Titelrolle
// (data-card="title") passt hier nicht – sie hätte „Woher“ vor „Wert“ gestellt.
const FILES = ["public/rmm-tools-ui.js", "public/rmm-admin-ui.js"];
// Zellen mit gemischtem Inhalt je Datei: Beschriftung -> Anzahl der Vorlagen.
const MIXED_CELLS = {
  "public/rmm-admin-ui.js": { Woher: 1, "Weicht ab": 2 }, // Richtlinie des Kunden; Standorte + Geräte mit eigener Richtlinie
  "public/rmm-tools-ui.js": { Woher: 1, Art: 1, "Ändert": 1 }, // Gerät › Richtlinie; RMM › Richtlinien (Liste)
};

function loadHelper() {
  const m = read("public/rmm-tools-ui.js").match(/function policyCellHtml\(html\) \{[\s\S]*?\n\}/);
  assert.ok(m, "policyCellHtml fehlt in rmm-tools-ui.js");
  return new Function(`${m[0]}\nreturn policyCellHtml;`)();
}

test("policyCellHtml: genau ein Hüllelement um den Inhalt – gemischter Inhalt bleibt im Fluss statt einer Flex-Spalte je Stück", () => {
  const wrap = loadHelper();
  const mixed = 'geerbt von: <a href="#/rmm/richtlinien">Globale Einstellungen</a>';
  assert.equal(wrap(mixed), `<div>${mixed}</div>`);
  const summary = 'Dateizugriff: <strong>lesen und ändern</strong> · Windows Update: <strong>nach Freigabe</strong><div class="text-xs muted">Soll-Vorgaben: 12</div>';
  assert.equal(wrap(summary), `<div>${summary}</div>`);
  // Die Hülle trägt kein Klassenwort und keine Regel: oberhalb von 640 px bleibt die Zelle, wie sie war.
  assert.doesNotMatch(wrap("x"), /class=|style=/);
});

for (const [file, cells] of Object.entries(MIXED_CELLS)) {
  for (const [label, expected] of Object.entries(cells)) {
    test(`${file}: die Zelle „${label}“ steckt ihren Inhalt in policyCellHtml (${expected}× in der Vorlage)`, () => {
      const src = read(file);
      const all = [...src.matchAll(new RegExp(`<td data-label="${label}"[^>]*>(\\$\\{[^}]{0,40})`, "g"))];
      assert.equal(all.length, expected, `Vorlagen der Zelle „${label}“`);
      for (const m of all) assert.ok(m[1].startsWith("${policyCellHtml("), `„${label}“ ohne Hülle: ${m[0].slice(0, 120)}`);
    });
  }
}

test("keine Zelle der Richtlinien-Kartentabellen mit Wert aus policy*Html oder Zusatzzeile liegt ohne Hülle in der Vorlage", () => {
  for (const file of FILES) {
    const src = read(file);
    // Jede Datenzelle, deren Inhalt policyOriginHtml/policySummaryHtml/originHtml/summary( ruft, muss in policyCellHtml stehen.
    for (const m of src.matchAll(/<td data-label="[^"]+"[^>]*>\$\{([^}]*)\}/g)) {
      if (/policyOriginHtml|policySummaryHtml|originHtml\(|summary\(/.test(m[1])) assert.ok(m[1].startsWith("policyCellHtml("), `${file}: ${m[0].slice(0, 140)}`);
    }
  }
});
