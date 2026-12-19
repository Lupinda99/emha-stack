"use strict";
// Design-Welle 3, Paket shared: Prüfungen für Regeln und Bausteine, die sich ohne Browser belegen lassen.
// Die Begründungen stehen in docs/ui-playbook.md und im Katalog shared/design.html.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
const playbook = read("docs", "ui-playbook.md");
const katalog = read("shared", "design.html");

// --- Punkt 13: Glossar (TX-02 Status-Verben, TX-11 Apps, TX-12 Papierkorb) ------------------------------------------
test("Glossar: Status-Verben, „Apps“ und Papierkorb-Wörter stehen im Playbook (1c) und im Katalog (#begriffe)", () => {
  const glossar = playbook.slice(playbook.indexOf("## 1c. Glossar"), playbook.indexOf("## 2. "));
  assert.match(glossar, /\| \*\*Lösen\*\* → Status \*\*Gelöst\*\*/);
  assert.match(glossar, /\| \*\*Schließen\*\* → Status \*\*Geschlossen\*\* \| Abschließen \|/);
  assert.match(glossar, /\| \*\*App\*\* \/ \*\*Apps\*\*[^|]*\| Modul, Module, Werkzeuge/);
  assert.match(glossar, /\*\*in den Papierkorb gelegt\*\* · \*\*wiederhergestellt\*\* · \*\*endgültig gelöscht\*\*/);
  assert.match(glossar, /„Abschließen“\n?\s*entfällt/);

  const begriffe = katalog.slice(katalog.indexOf('<section id="begriffe">'));
  for (const row of ["<td>Lösen → Gelöst</td><td>Abschließen</td>", "<td>Schließen → Geschlossen</td><td>Abschließen</td>", "in den Papierkorb gelegt · wiederhergestellt · endgültig gelöscht"]) {
    assert.ok(begriffe.includes(row), `Katalog #begriffe: ${row}`);
  }
  assert.match(begriffe, /<td>App, Apps[^<]*<\/td><td>Modul, Module, Werkzeuge/);
  // Punkt 9 (TX-07): beide Helfer stehen im Katalog (Review W3 shared)
  assert.ok(begriffe.includes('stack.appName("tickets")') && begriffe.includes('require("@emha/stack-core/app-names")'), "Katalog #begriffe: appName Browser + Server");
});

// --- Punkt 1: eine Titelgröße für App-Ansichten (ID-02) --------------------------------------------------------------
const tokens = read("shared", "tokens.css");
const rule = (sel) => {
  const re = new RegExp("(?:^|\\n)" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}");
  const m = tokens.match(re);
  assert.ok(m, `Regel ${sel} fehlt`);
  return m[1];
};
test("Titel: .view-header h1 = --fs-xl ohne clamp/Sonder-Laufweite, nur .is-home --fs-2xl, page-head bleibt --fs-lg", () => {
  const h1 = rule(".view-header h1");
  assert.match(h1, /font-size: var\(--fs-xl\);/);
  assert.doesNotMatch(h1, /clamp\(|letter-spacing/);
  assert.match(rule(".view-header.is-home h1"), /font-size: var\(--fs-2xl\);/);
  assert.match(tokens, /\.view-header\.page-head h1 \{[^}]*font-size: var\(--fs-lg\)/);
  // keine App setzt die Titelgröße selbst – auch nicht dashboard, dessen Stylesheet ohne public/ liegt (dashboard/dashboard.css)
  const root = path.join(__dirname, "..", "..");
  const hits = [];
  let checked = 0;
  for (const app of fs.readdirSync(root)) {
    if (app === "shared" || app.startsWith(".") || app === "node_modules") continue;
    for (const dir of [path.join(root, app), path.join(root, app, "public")]) {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".css"))) {
        checked++;
        if (/\.view-header[^{,]*\bh1\b[^{]*\{[^}]*font-size/.test(fs.readFileSync(path.join(dir, f), "utf8"))) hits.push(path.relative(root, path.join(dir, f)));
      }
    }
  }
  assert.ok(fs.existsSync(path.join(root, "dashboard", "dashboard.css")) && checked > 10, "dashboard.css wird mitgeprüft");
  assert.deepEqual(hits, []);
  assert.ok(katalog.includes('id="titelgroesse"') && katalog.includes(".view-header.is-home h1"), "Katalog #titelgroesse");
  assert.match(playbook, /\*\*Titelgröße\*\* \(seit Welle 3, ID-02\)/);
});

// --- Punkt 2: Trefferfläche ohne Layout (AX-12) ---------------------------------------------------------------------
const hitBlock = () => {
  const i = tokens.indexOf("/* --- Trefferfläche ohne Layout");
  assert.ok(i > 0, "Abschnitt Trefferfläche fehlt");
  return tokens.slice(i, tokens.indexOf("/* Laufender Vorgang", i));
};
test("Trefferfläche: --hit-min 24 px, unter 640 px/Finger 44 px; ::after mittig, Gewicht 0, nur wo ::after frei ist", () => {
  const b = hitBlock();
  // Grundwert steht seit SY-07 im gemeinsamen :root-Block (Abschnitt 1), die Handy-Stufe beim Baustein.
  const rootBlock = tokens.slice(tokens.indexOf(":root {"), tokens.indexOf("\n}", tokens.indexOf(":root {")));
  assert.match(rootBlock, /\n  --hit-min: 24px;\n/);
  assert.match(b, /@media \(max-width: 640px\), \(pointer: coarse\) \{ :root \{ --hit-min: 44px; \} \}/);
  // beide Regeln mit derselben Liste, in :where() (kein Gewicht → absolute Positionierung der App gewinnt)
  const lists = [...b.matchAll(/:where\(([^{]*?)\)(::after)? \{/g)].filter((m) => m[1].includes("summary"));
  assert.equal(lists.length, 2);
  assert.equal(lists[0][1], lists[1][1], "Bezugsrahmen und Fläche haben dieselbe Liste");
  for (const sel of ["summary:not(.fold:not(.is-plain) > summary)", ".card-head a", ".crumb a", ".hit-area"]) assert.ok(lists[0][1].includes(sel), sel);
  // .page-crumbs schneidet mit overflow: hidden (Ellipse) jede Fläche ab, und das ::after kostete dort am Desktop die
  // Subpixel-Kantenglättung (doku 1440 nicht mehr pixelgleich) – deshalb nicht in der Liste.
  assert.doesNotMatch(lists[0][1], /page-crumbs/);
  // .row-link nie: sein ::after spannt die Zeile auf, position: relative am Link würde die Fläche auf den Link schrumpfen
  assert.doesNotMatch(lists[0][1], /row-link/);
  assert.match(b, /inset-block: min\(0px, calc\(\(100% - var\(--hit-min\)\) \/ 2\)\);/);
  assert.match(b, /inset-inline: min\(0px, calc\(\(100% - var\(--hit-min\)\) \/ 2\)\);/);
  // die Zeilenfläche selbst bleibt unverändert
  assert.match(tokens, /\.data-table tbody tr:has\(> :is\(td, th\) > \.row-link\) \.row-link::after \{\n  content: "";\n  position: absolute;\n  inset: 0;/);
  assert.ok(read("sites-admin", "public", "app.js").includes('<a class="mono hit-area" href='), "sites: Link-Spalte mit .hit-area");
  assert.ok(katalog.includes('id="trefferflaeche"'), "Katalog #trefferflaeche");
  assert.match(playbook, /6\. \*\*Trefferfläche\*\* \(seit Welle 3, AX-12\)/);
});

// --- Punkt 3: Tippziele am Handy -----------------------------------------------------------------------------------
test("Tippziele: unter 640 px/Finger Fläche bis 44 px für Zeichen- und kleine Textknöpfe, Segment selbst 44 px", () => {
  const b = hitBlock();
  const m = b.match(/@media \(max-width: 640px\), \(pointer: coarse\) \{\n  :where\(([^)]*)\) \{ position: relative; \}\n  :where\(([^)]*)\)::after \{/);
  assert.ok(m, "Handy-Block für Tippziele fehlt");
  assert.equal(m[1], m[2]);
  for (const sel of [".btn-icon", ".fav-star", ".fold-toggle", ".btn-sm", ".page-actions .btn"]) assert.ok(m[1].split(", ").includes(sel), sel);
  assert.match(tokens, /@media \(max-width: 640px\), \(pointer: coarse\) \{ \.seg-btn \{ min-height: 44px; \} \}/);
  assert.match(tokens, /\.list-toolbar\.is-dense \.seg-btn, \.list-toolbar\.is-dense :where\(\.btn\) \{ min-height: 44px; \}/);
  // Desktop mit Maus: Grundmaße bleiben
  assert.match(tokens, /\.btn-icon \{[^}]*min-width: 30px;\n  min-height: 30px;/);
  assert.match(tokens, /\.seg-btn \{[^}]*min-height: 38px;/);
  assert.match(playbook, /7\. \*\*Tippziele\*\* \(seit Welle 3\)/);
});

// --- Punkt 6: leise Unterebene der Pillen-Reiter (TK-08) ------------------------------------------------------------
test("Unterebene .tabs.is-pills.is-sub: rahmenlos, klein, aktiv gefüllt + fett, eng unter der Reiterleiste, am Handy 44 px", () => {
  const sub = rule(".tabs.is-pills.is-sub .tab-btn");
  assert.match(sub, /min-height: 32px;/);
  assert.match(sub, /border-color: transparent;/);
  assert.match(sub, /background: none;/);
  assert.match(tokens, /\.tabs\.is-pills\.is-sub a\.tab-btn\[aria-current="page"\] \{[^}]*font-weight: var\(--fw-semibold\);/);
  assert.match(tokens, /\.tabs:has\(\+ \.tabs\.is-pills\.is-sub\) \{ margin-bottom: 0; \}/);
  assert.match(tokens, /\.tabs \+ \.tabs\.is-pills\.is-sub \{ margin-top: var\(--space-2\); \}/);
  assert.match(tokens, /@media \(max-width: 640px\), \(pointer: coarse\) \{ \.tabs\.is-pills\.is-sub \.tab-btn \{ min-height: 44px; \} \}/);
  // die Unterebene steht nach den Pillen-Grundregeln (gleiches Gewicht → später gewinnt)
  assert.ok(tokens.indexOf(".tabs.is-pills.is-sub .tab-btn {") > tokens.indexOf(".tabs.is-pills .tab-btn {"));
  assert.ok(katalog.includes('id="unterreiter"') && katalog.includes('class="tabs is-pills is-sub"'), "Katalog #unterreiter");
  assert.match(playbook, /`\.tabs\.is-pills\.is-sub`/);
});

// --- Punkt 7: ok ist leise (ID-04/ID-03) ---------------------------------------------------------------------------
test("ok ist leise: .st-text.is-quiet gedämpft ohne Pille, .kpi.is-quiet ohne Streifen/Ton, nach den Stufen", () => {
  assert.match(rule(".st-text.is-quiet"), /color: var\(--muted\);/);
  assert.match(rule(".kpi.is-quiet"), /--kpi-tone: var\(--border\);/);
  // kein Streifen (Review W3 shared): linker Rand wie der Rahmen, die 2 px gehen ins Polster (Zahl bleibt auf der Linie)
  assert.match(rule(".kpi.is-quiet"), /border-left-width: 1px; padding-left: calc\(var\(--space-4\) \+ 2px\);/);
  assert.match(rule(".kpi"), /padding: var\(--space-3\) var\(--space-4\);\n  border: 1px solid var\(--border\);\n  border-left: 3px solid var\(--kpi-tone\);/);
  assert.match(rule(".kpi.is-quiet .kpi-value"), /color: var\(--muted\);/);
  assert.match(rule(".kpi.is-quiet .kpi-label::before"), /content: none;/);
  // gleiches Gewicht wie .kpi.st-ok / .kpi.st-crit: steht später und gewinnt
  for (const sel of [".kpi.st-ok {", ".kpi.st-crit .kpi-label::before"]) assert.ok(tokens.indexOf(".kpi.is-quiet {") > tokens.indexOf(sel), sel);
  assert.ok(tokens.indexOf(".st-text.is-quiet") > tokens.indexOf(".st-text {"));
  // der neue Name ist kein alter Leiter-Alias (Zähler alte-zustandsnamen zählt is-muted, nicht is-quiet)
  const L = require("./ui-ratchet-lib.js");
  assert.equal(L.oldStateCount('<a class="kpi is-quiet">0</a><span class="st-text st-ok is-quiet">✓ ok</span>'), 0);
  assert.equal(L.oldStateCount('<a class="kpi is-muted">0</a>'), 1, "Gegenprobe: is-muted zählt als alter Name");
  assert.ok(katalog.includes('id="ok-leise"') && katalog.includes('class="kpi is-quiet"'), "Katalog #ok-leise");
  assert.match(playbook, /\*\*0 ist nie grün\*\*/);
});

// --- Punkt 11: Reiterleisten am Handy mit Rand-Verlauf (RA-12) -------------------------------------------------------
test("Rand-Verlauf: data-scroll-more → klebendes Pseudoelement ohne Platz und ohne Tipp, nur unter 640 px", () => {
  const i = tokens.indexOf("/* Rand-Verlauf (W3 Punkt 11");
  assert.ok(i > 0);
  // steht im Handy-Block (die letzte @media davor ist max-width: 640px)
  const before = tokens.slice(0, i);
  assert.match(before.slice(before.lastIndexOf("@media")), /^@media \(max-width: 640px\)/);
  const b = tokens.slice(i, tokens.indexOf("--scroll-fade: var(--card); }", i));
  assert.match(b, /\[data-scroll-more~="end"\]::after/);
  assert.match(b, /\[data-scroll-more~="start"\]::before/);
  assert.match(b, /position: sticky;/);
  assert.match(b, /pointer-events: none;/);
  assert.match(b, /margin-left: calc\(-2rem - var\(--scroll-gap, 0px\)\);/);
  assert.match(b, /margin-right: calc\(-2rem - var\(--scroll-gap, 0px\)\);/);
  assert.doesNotMatch(b, /mask/);
  const mobile = read("shared", "mobile.js");
  assert.match(mobile, /setAttribute\("data-scroll-more", v\)/);
  assert.match(mobile, /setProperty\("--scroll-gap", gap\)/);
  assert.match(mobile, /clearEdges\(\);/, "über 640 px kein Attribut");
  // Review W3 shared (status .tabs-scroller): scrollt ein Wrapper, ist die Reihe kein eigener Scrollbereich – sonst
  // klebt der Verlauf an ihrem eigenen, unsichtbaren Rand (status 375 px: x ≈ 636–668, nie im Bild).
  assert.match(mobile, /if \(el !== row\) \{ if \(!row\.hasAttribute\("data-scroll-wrapped"\)\) row\.setAttribute\("data-scroll-wrapped", ""\); \}/);
  assert.match(mobile, /\(ox === "auto" \|\| ox === "scroll"\)\) return parent;/, "nur ein Wrapper, der wirklich scrollt");
  assert.match(tokens, /\.tabs:not\(\.is-pills\)\[data-scroll-wrapped\],\n  \.tabs\.is-pills\.is-sub\[data-scroll-wrapped\],\n  \.scroll-row\[data-scroll-wrapped\] \{ overflow: visible; \}/);
  assert.ok(katalog.includes('id="reiter-handy"'));
  assert.match(playbook, /\*\*Rand-Verlauf\*\*/);
});

// --- Punkt 12: Seitenpanel ohne Sperre liegt unter Dialog/Sheet/Menü (Review W3 shared) ------------------------------
test("Panel ohne Sperre: .sidepanel.is-drawer unter .overlay/.sheet/.menu, über Kopfleiste und Arbeitsfläche", () => {
  const z = (sel) => Number((rule(sel).match(/z-index: (\d+);/) || [])[1]);
  const drawer = z(".sidepanel.is-drawer");
  // Rückfragen aus dem Panel (settings: Deaktivieren, Verwerfen …) müssen darüber liegen, sonst sind sie am Handy verdeckt
  for (const sel of [".overlay", ".sheet-overlay", ".sheet", ".menu"]) assert.ok(drawer < z(sel), `${sel} über dem Panel`);
  assert.ok(drawer > 100, "über der Kopfleiste (100)");
});
