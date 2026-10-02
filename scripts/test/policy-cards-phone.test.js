"use strict";
// Richtlinien-Karten auf dem Handy (Nachbesserung Welle H, Befund 7), Teil shared/tokens.css. Die Vorlagen der beiden Tabellen
// (data-card="title" an der Zelle „Einstellung“) prüft doku/test/policy-cards-phone.test.js. Hier im Repo-Test, weil die
// doku-Tests in ihrem Container kein ../shared sehen.
//
// Die Rolle data-card="title" (Handy-Karten mit Rollen, tokens.css 7c) soll Name und Hilfetext untereinander zeigen und die
// Zeile füllen – auch ohne ein „status“ daneben. Mit min-width: 0 passte der Umbruch (::after, 100 %) noch neben eine Titelzelle
// der Größe 0, und der Titel stand Buchstabe für Buchstabe untereinander (gemessen im Browser bei 390 px).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

// Alle Regeln mit [data-card] in tokens.css: innerhalb von @media (max-width: 640px)? Kleiner Klammer-Zähler statt eines CSS-Parsers.
function dataCardRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const stack = [];
  const found = [];
  let head = "";
  for (const ch of text) {
    if (ch === "{") {
      stack.push(head.trim());
      if (head.includes("[data-card")) found.push({ head: head.trim(), inPhone: stack.slice(0, -1).some((h) => /^@media \(max-width: 640px\)/.test(h)) });
      head = "";
    } else if (ch === "}") {
      stack.pop();
      head = "";
    } else if (ch === ";") head = "";
    else head += ch;
  }
  return found;
}

test("tokens.css: die Rollen der Handy-Karten gelten nur im Handy-Block (≤ 640 px) – Desktop unverändert", () => {
  const rules = dataCardRules(read("shared", "tokens.css"));
  assert.ok(rules.length >= 8, "Rollen-Regeln gefunden");
  assert.deepEqual(rules.filter((r) => !r.inPhone).map((r) => r.head), [], "Regel mit [data-card] außerhalb der Handy-Abfrage");
});

test("tokens.css: die Titelzelle stellt Name/Hilfe untereinander und füllt die Zeile (mindestens 1px, nie 0)", () => {
  const css = read("shared", "tokens.css");
  const title = css.match(/tr:has\(> \[data-card\]\) > \[data-card="title"\] \{[^}]*\}/);
  assert.ok(title, "Regel für die Titelzelle fehlt");
  assert.match(title[0], /display: block;/, "Block: Name und Hilfetext stehen untereinander");
  assert.match(title[0], /flex: 1 1 0;/);
  assert.match(title[0], /text-align: left;/);
  assert.match(title[0], /min-width: 1px;/, "mindestens 1px, damit der Umbruch immer umbricht und der Titel die Zeile füllt");
  assert.doesNotMatch(title[0], /min-width: 0;/);
  // Keine Beschriftung („Einstellung“) vor dem Titel.
  assert.match(css, /tr:has\(> \[data-card\]\) > :is\(\[data-card="title"\], \[data-card="status"\], \[data-card="meta"\]\)::before \{ content: none; \}/);
});

test("Die beiden Richtlinien-Tabellen nutzen die Titelrolle (Gerät und Kunde) – nicht eine eigene Handy-Regel in der App-CSS", () => {
  for (const file of ["doku/public/rmm-tools-ui.js", "doku/public/rmm-admin-ui.js"]) {
    assert.match(read(...file.split("/")), /<th scope="row" data-label="Einstellung" data-card="title">/, file);
  }
  const appCss = read("doku", "public", "styles.css");
  assert.doesNotMatch(appCss, /data-label="Einstellung"/, "keine app-eigene Kopie der Kartenregeln für die Richtlinien-Tabellen");
});

// --- Nachbesserung Welle J, Befund 1: Zellen mit gemischtem Inhalt (Woher, Weicht ab, Art, Ändert) ---------------------------
// Die Vorlagen (policyCellHtml, EIN Hüllelement) prüft doku/test/policy-cards-phone.test.js. Hier die Voraussetzung in
// tokens.css, auf der die Behebung beruht – wer sie ändert, muss die Zellen neu bedenken.
test("tokens.css: eine Kartenzelle mit data-label ist auf dem Handy eine Flex-Zeile (Beschriftung | Wert) – gemischter Inhalt braucht eine Hülle", () => {
  const css = read("shared", "tokens.css").replace(/\/\*[\s\S]*?\*\//g, "");
  // Die Grundregel der Kartenzelle: display: flex (Beschriftung ::before links, Inhalt rechts) – deshalb wird loser Text neben
  // Elementen zu mehreren Spalten, solange er nicht in einem Hüllelement steht.
  const cell = css.match(/\.data-table\.is-cards tbody :is\(td, th\) \{\s*display: flex;[^}]*\}/);
  assert.ok(cell, "Grundregel der Kartenzelle (display: flex) nicht gefunden");
  // Die Hülle ist das einzige Kind neben dem ::before: sie darf auf die freie Breite schrumpfen (min-width: 0) und bricht dort um.
  assert.match(css, /\.data-table\.is-cards tbody :is\(td, th\)\[data-label\] > \* \{ min-width: 0; \}/);
});

test("Die Hülle ist keine App-Regel: doku/public/styles.css kennt weder die Zellen noch ein eigenes Kartenverhalten dafür", () => {
  const appCss = read("doku", "public", "styles.css");
  for (const label of ["Woher", "Weicht ab", "Ändert"]) assert.doesNotMatch(appCss, new RegExp(`data-label="${label}"`), label);
});
