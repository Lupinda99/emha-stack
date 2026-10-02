"use strict";
// Nachbesserung Welle G (Befund 5): zentrale Bausteine für sehr lange Dialogformulare — fester Fuß (.dialog-foot),
// Spalten statt Zeilen (.field-groups.is-columns) und 1 : 2 (.field-row.is-1-2). Das Markup des Richtlinien-Editors,
// das sich darauf stützt, prüft doku/policy-editor-foot.test.js; hier die Regeln in shared/tokens.css und der Eintrag
// im Katalog shared/design.html (liest beides, deshalb in scripts/test).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const tokens = fs.readFileSync(path.join(ROOT, "shared", "tokens.css"), "utf8");
const design = fs.readFileSync(path.join(ROOT, "shared", "design.html"), "utf8");

// Block einer Regel: ab „<Selektor> {“ bis zur schließenden Klammer.
const rule = (selector) => {
  const at = tokens.indexOf(`${selector} {`);
  assert.ok(at >= 0, `${selector} fehlt in tokens.css`);
  return tokens.slice(at, tokens.indexOf("}", at));
};

test(".dialog-foot klebt (sticky) am unteren Fensterrand, deckt den Inhalt ab und reicht über die Kartenpolsterung", () => {
  const foot = rule(".dialog-card .dialog-foot");
  assert.match(foot, /position: sticky;/);
  assert.match(foot, /bottom: calc\(-1 \* var\(--overlay-pad-y, var\(--space-7\)\)\);/, "das Overlay misst klebende Elemente vom Inhaltsrand — die Polsterung muss ausgeglichen werden");
  assert.match(foot, /background: var\(--card\);/, "deckt den Inhalt dahinter ab, hell und dunkel");
  assert.match(foot, /border-top: 1px solid var\(--border\);/);
  assert.match(foot, /margin: var\(--space-2\) calc\(-1 \* var\(--space-5\)\) calc\(-1 \* var\(--space-5\)\);/, "bis an den Kartenrand, wie die Polsterung der Karte");
  assert.match(foot, /border-radius: 0 0 var\(--radius-lg\) var\(--radius-lg\);/, "am Ende des Formulars schließt die Karte rund ab");
  assert.match(rule(".dialog-card .dialog-foot > .field-error"), /margin: 0;/);
});

test("das Overlay teilt seine Polsterung mit dem Fuß (eine Größe, --overlay-pad-y)", () => {
  assert.match(rule(".overlay"), /--overlay-pad-y: var\(--space-7\);\s*padding: var\(--overlay-pad-y\) var\(--space-4\);/);
});

test("Spalten statt Zeilen: jede Spalte ein Raster mit lückenlosem Abstand, Gruppen ohne Außenabstand; 1 : 2 erst ab 560 px", () => {
  assert.match(rule(".field-groups.is-columns"), /gap: var\(--space-5\) var\(--space-6\);/, "stehen die Spalten untereinander, trennt sie ein Zeilenabstand");
  assert.match(rule(".field-groups.is-columns > .field-col"), /display: grid;[\s\S]*align-content: start;[\s\S]*min-width: 0;/);
  assert.match(rule(".field-groups.is-columns .field-group"), /display: grid;[\s\S]*margin: 0;/);
  assert.match(tokens, /@media \(min-width: 560px\) \{\s*\.field-row\.is-1-2 \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 2fr\); \}\s*\}/);
});

test("design.html beschreibt den festen Fuß, die Spalten und 1 : 2 samt Markup", () => {
  for (const word of ["dialog-foot", "field-groups is-columns", "field-row is-1-2", "field-col"]) assert.ok(design.includes(word), `${word} fehlt im Katalog`);
  assert.match(design, /Blockbehälter/, "Hinweis: der Fuß gehört nicht direkt in das Raster des Formulars");
});

test("keine App-Kopie der neuen Bausteine: weder .dialog-foot noch .field-col in app-eigenem CSS", () => {
  const hits = [];
  for (const app of fs.readdirSync(ROOT)) {
    const pub = path.join(ROOT, app, "public");
    if (!fs.existsSync(pub) || !fs.statSync(pub).isDirectory()) continue;
    for (const f of fs.readdirSync(pub).filter((n) => n.endsWith(".css"))) {
      const css = fs.readFileSync(path.join(pub, f), "utf8");
      if (/\.dialog-foot\b|\.field-col\b|\.is-columns\b/.test(css)) hits.push(`${app}/public/${f}`);
    }
  }
  assert.deepEqual(hits, [], "Aussehen gehört nach shared/tokens.css");
});
