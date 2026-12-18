"use strict";
// Design-Welle 3, Nachzug shared: Pfad-Links am Handy, Trennstrich der Statuszeile, wischbare Unterebene, hervortretende
// Kennzahl, Seitentitel vor dem Grundtitel, leere Kartenzellen, Tippziele go/sites, Glossar „Apps“ in docs/.
// Begründungen: docs/ui-playbook.md (1d, 3, 7b, 7d) und Katalog shared/design.html.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
const tokens = read("shared", "tokens.css");
const playbook = read("docs", "ui-playbook.md");
const katalog = read("shared", "design.html");

// Block der @media-Regel, in der `needle` steht (vom @media bis zur schließenden Klammer auf Spalte 0).
function mediaOf(css, needle) {
  const i = css.indexOf(needle);
  assert.ok(i > 0, `fehlt: ${needle}`);
  const start = css.lastIndexOf("\n@media", i);
  const end = css.indexOf("\n}", i);
  assert.ok(start > 0 && start < i && end > i, `nicht in @media: ${needle}`);
  return css.slice(start + 1, end + 2);
}

test("Pfad-Links am Handy: Polster weitet den Schneiderand auf 44 px, negative Ränder halten die Zeile (nur unter 640 px)", () => {
  const crumb = ".view-header .crumb { padding-block: 13px; margin-top: -13px; margin-bottom: calc(2px - 13px); }";
  assert.match(mediaOf(tokens, crumb), /^@media \(max-width: 640px\) \{/);
  // 2 px Abstand zum Titel wie vorher (Grundregel margin-bottom: 2px, h1 im Kopf ohne Rand)
  assert.match(tokens, /\.view-header \.crumb \{\n  color: var\(--muted\);\n  font-size: var\(--fs-sm\);\n  margin-bottom: 2px;\n\}/);
  const pc = ".page-crumbs { padding-block: 13px; margin-block: -13px; }";
  const block = mediaOf(tokens, pc);
  assert.match(block, /^@media \(max-width: 640px\) \{/);
  assert.match(block, /\.page-crumbs a \{ position: relative; \}/);
  assert.match(block, /\.page-crumbs a::after \{\n    content: "";\n    position: absolute;\n    inset-block: min\(0px, calc\(\(100% - var\(--hit-min\)\) \/ 2\)\);/);
  // Desktop: .page-crumbs a bekommt kein ::after (Subpixel-Glättung), außerhalb des Handy-Blocks steht keins
  const outside = tokens.replace(block, "");
  assert.doesNotMatch(outside, /\.page-crumbs a::after/);
  // 13 + 13 + Zeilenhöhe der kleinsten Pfadschrift (12 px × 1.5 = 18) ≥ 44
  assert.ok(13 * 2 + 12 * 1.5 >= 44);
  assert.match(playbook, /Pfad-Links: `\.view-header \.crumb` und `\.page-crumbs` kürzen unter 640 px/);
  assert.doesNotMatch(playbook, /Am Handy bleiben Pfad-Links\n\s*deshalb so hoch wie ihre Zeile/);
});

test("Statuszeile: Trennstrich steht vor der Angabe in der Lücke, am Zeilenanfang schneidet clip-path ihn ab; Abstände wie vorher", () => {
  const ps = tokens.slice(tokens.indexOf(".page-status {"), tokens.indexOf(".page-quick {"));
  assert.match(ps, /gap: 2px calc\(var\(--space-3\) \* 2 \+ 1px\);/, "Lücke = 12 px + Strich + 12 px (wie früher gap + Strich + margin-right)");
  assert.match(ps, /\.page-status > \* \+ \*::before \{[^}]*margin-left: calc\(-1px - var\(--space-3\)\);\n  margin-right: var\(--space-3\);/);
  const clip = ps.match(/clip-path: inset\(-1em -1em -1em (-?\d+)px\);/);
  assert.ok(clip, "clip-path fehlt");
  // Der Strich am Zeilenanfang liegt 12–13 px links außerhalb; das Spiel für Fokusrahmen muss kleiner sein.
  assert.ok(-Number(clip[1]) < 12, "Spiel links kleiner als die Lücke");
  assert.match(katalog, /Ihre Trennstriche stehen nur\n\s*zwischen Angaben einer Zeile/);
  assert.match(playbook, /Die Trennstriche der Statuszeile `\.page-status` stehen nur zwischen Angaben einer Zeile/);
});

test("Unterebene .is-sub wischt am Handy wie .tabs (eine Zeile, Rand-Verlauf, aktiver Eintrag im Bild)", () => {
  const b = mediaOf(tokens, "  .tabs.is-pills.is-sub,\n  .scroll-row {\n    flex-wrap: nowrap;");
  assert.match(b, /^@media \(max-width: 640px\) \{/);
  assert.match(b, /\.tabs\.is-pills\.is-sub > \.tab-btn,\n  \.scroll-row > \* \{ flex: 0 0 auto; white-space: nowrap; \}/);
  // die Pillen behalten ihr Polster (das schmale Polster gilt nur für Unterstrich-Reiter)
  assert.match(b, /\.tabs:not\(\.is-pills\) > \.tab-btn \{ padding-inline: var\(--space-1\); \}/);
  const mobile = read("shared", "mobile.js");
  assert.match(mobile, /const TAB_ROWS = "\.tabs:not\(\.is-pills\), \.tabs\.is-pills\.is-sub, \.scroll-row";/);
  assert.match(mobile, /document\.querySelectorAll\(TAB_ROWS\)/);
  assert.match(katalog, /unter 640 px ist die Unterebene wie\n\s*<code>\.tabs<\/code> eine Zeile zum Wischen/);
});

test("Kennzahl mit Abweichung: Zahl --fs-2xl + fett in der Zeilenhöhe der ruhigen Zahl; .is-quiet nimmt es zurück", () => {
  const r = tokens.match(/\.kpi:where\(\.st-crit, \.st-warn, \.is-danger, \.is-warn\) \.kpi-value \{([^}]*)\}/);
  assert.ok(r, "Regel fehlt");
  assert.match(r[1], /font-size: var\(--fs-2xl\);/);
  assert.match(r[1], /font-weight: var\(--fw-bold\);/);
  assert.match(r[1], /line-height: calc\(var\(--fs-xl\) \* var\(--lh-tight\)\);/);
  assert.match(tokens, /\.kpi-value \{\n  font-size: var\(--fs-xl\);[^}]*line-height: var\(--lh-tight\);/, "ruhige Zahl: --fs-xl × --lh-tight");
  // .is-quiet (0,3,0) schlägt .kpi:where(…) .kpi-value (0,2,0) und steht später
  assert.match(tokens, /\.kpi\.is-quiet \.kpi-value \{ color: var\(--muted\); font-size: var\(--fs-xl\); font-weight: var\(--fw-semibold\); \}/);
  assert.ok(tokens.indexOf(".kpi.is-quiet .kpi-value") > r.index);
  assert.match(playbook, /Eine Abweichung tritt hervor: bei `st-crit`\/`st-warn` ist die Zahl eine Stufe größer/);
});

test("Seitentitel: zieht eine App ihn vor dem Grundtitel aus links.js nach, behält die Shell ihn (kein dauerhaftes Abgeben)", () => {
  const src = read("shared", "app-shell.js");
  const fnSrc = (name) => {
    const start = src.indexOf(`function ${name}(`);
    let depth = 0;
    for (let i = src.indexOf("{", start); i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error(name);
  };
  assert.match(src, /const titleAtStart = document\.title;/);
  const make = new Function("document", "stack", "appSlug", "viewHeading",
    `let titleOwned = false; let lastTitle = null; const titleAtStart = document.title;
     ${fnSrc("viewTitle")} ${fnSrc("applyViewTitle")}
     return { apply: applyViewTitle, owned: () => titleOwned };`);
  const stack = { name: "emha.app", appName: (s) => (s === "know" ? "Wissen" : s) };
  const h1 = (text, view) => ({ textContent: text, getAttribute: (a) => (a === "data-view-title" ? view : null) });

  // 1) know: Reiterwahl beim Laden, links.js hat den Grundtitel noch nicht gesetzt (<title>Wissen</title>)
  let doc = { title: "Wissen" };
  let api = make(doc, stack, "know", () => h1("Wissen", "Suche"));
  api.apply();
  assert.equal(doc.title, "Suche · Wissen · emha.app");
  assert.equal(api.owned(), false, "Shell gibt den Titel nicht ab");
  // … und folgt dem nächsten Reiter
  let heading = h1("Wissen", "Suche");
  doc = { title: "Wissen" };
  api = make(doc, stack, "know", () => heading);
  api.apply();
  heading = h1("Wissen", "Wissensportal");
  api.apply();
  assert.equal(doc.title, "Wissensportal · Wissen · emha.app");

  // 2) Grundtitel schon gesetzt: wie bisher
  doc = { title: "Wissen · emha.app" };
  api = make(doc, stack, "know", () => h1("Wissen", "Suche"));
  api.apply();
  assert.equal(doc.title, "Suche · Wissen · emha.app");

  // 3) Die App setzt einen eigenen Titel, bevor die Shell zum ersten Mal läuft: gehört ihr
  doc = { title: "Wissen" };
  api = make(doc, stack, "know", () => h1("Wissen", "Suche"));
  doc.title = "Eigener Titel";
  api.apply();
  assert.equal(doc.title, "Eigener Titel");
  assert.equal(api.owned(), true);

  // 4) Die App ändert den Titel nach der Shell: gehört ihr (unverändert)
  doc = { title: "Wissen" };
  api = make(doc, stack, "know", () => h1("Wissen", "Suche"));
  api.apply();
  doc.title = "Neu von der App";
  api.apply();
  assert.equal(doc.title, "Neu von der App");
  assert.equal(api.owned(), true);
});

test("Handy-Karten: wirklich leere Zellen fallen weg – auch gegen die Rollen-Regeln (höheres Gewicht)", () => {
  const b = mediaOf(tokens, ".data-table.is-cards tbody tr:has(> [data-card]) > :is(td, th):empty { display: none; }");
  assert.match(b, /^@media \(max-width: 640px\) \{/);
  assert.match(b, /  \.data-table\.is-cards tbody :is\(td, th\):empty,\n  \.data-table\.is-cards tbody tr:has\(> \[data-card\]\) > :is\(td, th\):empty \{ display: none; \}/);
  // steht nach den Rollen-Regeln (gleiches Gewicht wie .row-menu-cell → später gewinnt)
  assert.ok(b.indexOf(":empty") > b.indexOf('[data-card="hide"] { display: none; }'));
  assert.match(katalog, /Wirklich leere Zellen \(<code>:empty<\/code>\) fallen auf der\n\s*Karte weg/);
});

test("Tippziele go/sites: Live-Einträge und das Zeilenmenü ⋯ der Websites-Liste am Handy 44 px, Desktop unverändert", () => {
  const go = read("go", "public", "styles.css");
  assert.match(go, /@media \(max-width: 640px\), \(pointer: coarse\) \{ \.live-item\[href\] \{ min-height: 44px; \} \}/);
  // Das ⋯ der Websites-Liste (seit WZ-08 statt des Papierkorb-Knopfs): 44 × 44 px kommt zentral aus tokens.css
  // (Handy-Karten, Gewicht 0,4,2 – schlägt die Kartenregel "[data-label] > * { min-width: 0 }"), keine App-eigene Regel mehr.
  const card = ".data-table.is-cards tbody td.row-menu-cell > .row-menu-btn { min-width: 44px; min-height: 44px; }";
  assert.match(mediaOf(tokens, card), /^@media \(max-width: 640px\) \{/);
  assert.doesNotMatch(read("sites-admin", "public", "styles.css"), /row-menu-btn/);
  assert.doesNotMatch(read("speak", "public", "styles.css"), /row-menu-btn/);
  const app = read("sites-admin", "public", "app.js");
  assert.ok(app.includes('<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.label}`) : ""}<div data-row-actions hidden><button type="button" class="btn-danger delete-btn"'));
});

test("Glossar „Apps“ (TX-11) in den Produkt- und Handbuch-Übersichten von docs/", () => {
  for (const f of [["docs", "produkt", "modul-uebersicht.md"], ["docs", "module", "README.md"], ["docs", "betrieb", "README.md"]]) {
    const hits = read(...f).split("\n").filter((l) => /\bModul(e|en|s)?\b|Modul-|Modulübersicht/.test(l) && !/modul-uebersicht\.md|tool-<modul>/.test(l));
    assert.deepEqual(hits, [], f.join("/"));
  }
});
