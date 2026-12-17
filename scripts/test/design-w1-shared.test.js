"use strict";
// Design-Welle 1, Paket shared (Design-Audit 2026-12-16): Prüfungen für die zentralen Bausteine, die sich ohne Browser
// belegen lassen. Die Begründungen stehen im Audit-Bericht und in docs/ui-playbook.md.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

// --- AX-09: Ansagen für Assistent, Befehlspalette, Vorschlagsliste, Auswahl mit Suche --------------------------------------
test("AX-09: Verlauf des Assistenten ist role=log (angesagt), „Assistent denkt nach …“ steht darin", () => {
  const src = read("shared", "assistant-widget.js");
  assert.match(src, /class="ops-assistant-messages" role="log" aria-live="polite"/);
  assert.match(src, /ops-assistant-typing">Assistent denkt nach …</);
});

test("AX-09: Befehlspalette sagt die Trefferzahl in einer sr-only role=status-Zeile an", () => {
  const src = read("shared", "app-shell.js");
  assert.match(src, /class="sr-only" id="shell-palette-status" role="status" aria-live="polite"/);
  assert.match(src, /function announceResults\(note\)/);
  const run = src.slice(src.indexOf("async function runSearch("), src.indexOf("function onPaletteKeydown("));
  assert.match(run, /announceResults\(/, "nach der Suche");
  assert.match(run, /announceResults\("Suche nicht erreichbar/, "auch im Fehlerfall");
});

test("AX-09: combobox.js und select-search.js sagen die Zahl der Vorschläge/Treffer an", () => {
  const combo = read("shared", "combobox.js");
  assert.match(combo, /setAttribute\("role", "status"\)/);
  assert.match(combo, /" Vorschläge"/);
  assert.match(combo, /"Keine Vorschläge"/);
  const sel = read("shared", "select-search.js");
  assert.match(sel, /status\.setAttribute\("role", "status"\)/);
  assert.match(sel, /"Keine Treffer" : items\.length === 1 \? "1 Treffer"/);
});

// --- AX-10: Fokus nie unter klebenden Leisten ------------------------------------------------------------------------------
test("AX-10: scroll-padding aus den Höhen der klebenden Leisten abgeleitet (Kopfleiste, Kundenzeile am Handy, Speichern-Leiste)", () => {
  const css = read("shared", "tokens.css");
  const shell = read("shared", "app-shell.css");
  assert.match(css, /\nhtml \{ scroll-padding-top: calc\(var\(--shell-header-h, var\(--header-h\)\) \+ var\(--space-2\)\); \}/);
  assert.match(css, /\nhtml:has\(\.save-bar:not\(\[hidden\]\)\) \{ scroll-padding-bottom: calc\(44px \+ 2 \* var\(--space-3\) \+ 3px \+ var\(--space-2\)\); \}/);
  // Die Zahlen, aus denen abgeleitet wird, stehen noch so in den Quellen.
  assert.match(css, /\.save-bar \.btn \{ min-height: 44px; \}/);
  assert.match(css, /\.save-bar \{[^}]*padding: var\(--space-3\) var\(--space-4\);[^}]*border: 1px solid[^}]*border-top: 2px solid/);
  assert.match(shell, /\.shell-customer-btn \{[^}]*min-height: 44px;/);
  assert.match(shell, /\.shell-customer-bar \{[^}]*padding: var\(--space-2\) var\(--space-3\);[^}]*border-bottom: 1px solid/);
  // Handy-Zusatz steht im Abschnitt 7c (nur unter 640 px).
  const mobile = css.slice(css.indexOf("7c  HANDY"));
  assert.match(mobile, /html:has\(\.shell-customer-bar\) \{\s*scroll-padding-top: calc\(var\(--shell-header-h, var\(--header-h\)\) \+ 44px \+ 2 \* var\(--space-2\) \+ 1px \+ var\(--space-2\)\);/);
});

// --- SY-01 / DK-10: Segment als Link ---------------------------------------------------------------------------------------
test("SY-01: Segment als Link — nicht unterstrichen, gewähltes über aria-current wie .is-active, Leiste nicht vollbreit", () => {
  const css = read("shared", "tokens.css");
  const list = css.match(/\n([^\n{]*\.tab-btn[^\n{]*)\{ text-decoration: none; \}/);
  assert.ok(list && /\.seg-btn/.test(list[1]), ".seg-btn steht in der Liste ohne Unterstreichung");
  assert.match(css, /\n\.segmented \{[^}]*width: fit-content;/);
  assert.match(css, /\.seg-btn\.is-active, a\.seg-btn\[aria-current="page"\] \{ background: var\(--accent-solid\);/);
  assert.match(css, /:root\[data-theme="dark"\] a\.seg-btn\[aria-current="page"\] \{ color: var\(--accent-contrast\); \}/);
  const catalog = read("shared", "design.html");
  assert.match(catalog, /id="segment-link"/);
  assert.match(catalog, /<a class="seg-btn" href="[^"]*" aria-current="page">/);
});

// --- ID-06 / RA-09: Wortmarke ohne Lücke, zentral -----------------------------------------------------------------------------
test("ID-06: Wortmarke „emha.app“ ohne Lücke zentral in tokens.css; keine Sonderregel mehr im Dashboard", () => {
  const css = read("shared", "tokens.css");
  assert.match(css, /\.app-header \.brand:has\(> \[data-brand="wordmark-suffix"\]\) \{ gap: 0; \}/);
  assert.doesNotMatch(read("dashboard", "dashboard.css"), /\.brand\s*\{[^}]*gap/);
  // Beide Stellen mit Wortmarke + Endung tragen das Attribut, an dem die Regel hängt.
  for (const file of [["authbrand", "index.html"], ["dashboard", "index.html"]]) {
    assert.match(read(...file), /class="brand"[^>]*>[^\n]*data-brand="wordmark-suffix"/, file.join("/"));
  }
});

// --- RA-02: Profil und Einstellungen markieren den Konto-Knopf, nicht „Werkzeuge“ --------------------------------------------
test("RA-02: in profile/settings trägt der Konto-Knopf aria-current, „Werkzeuge“ nicht", () => {
  const src = read("shared", "app-shell.js");
  const fn = src.slice(src.indexOf("function markToolboxActive()"), src.indexOf("function renderToolbox()"));
  assert.match(fn, /const inAccount = ACCOUNT_APPS\.indexOf\(currentSlug\) >= 0;/, "currentSlug: leer bei <html data-no-current>");
  assert.match(fn, /const inTools = !inCore && !inAccount && /);
  assert.match(fn, /accountBtn\.setAttribute\("aria-current", "page"\)/);
  assert.match(src, /const ACCOUNT_APPS = \["profile", "settings"\];/);
  // Review R2: Balken unter dem Knopf statt Ring — ein Ring sähe aus wie der Fokusring (WCAG 2.4.7).
  const shellCss = read("shared", "app-shell.css");
  assert.match(shellCss, /\.account-btn\[aria-current="page"\]::after \{[^}]*height: 3px;[^}]*background: var\(--accent\);/);
  assert.doesNotMatch(shellCss, /\.account-btn\[aria-current="page"\] \{[^}]*(box-shadow|outline):/, "kein Ring, der wie der Fokus aussieht");
  assert.match(read("shared", "design.html"), /class="icon-btn account-btn"[^>]*aria-current="page"/, "im Katalog gezeigt");
});

// --- WB-02: zentrale Klasse für Telefonlinks ---------------------------------------------------------------------------------
test("WB-02: .tel-link bricht nicht um, tabellarische Ziffern, als Link erkennbar (hell und dunkel), im Katalog", () => {
  const css = read("shared", "tokens.css");
  const rule = css.match(/\n\.tel-link \{([^}]*)\}/);
  assert.ok(rule, ".tel-link fehlt in tokens.css");
  assert.match(rule[1], /white-space: nowrap;/);
  assert.match(rule[1], /font-variant-numeric: tabular-nums;/);
  assert.match(rule[1], /text-decoration: underline;/);
  assert.match(rule[1], /color: var\(--accent-solid\);/);
  assert.match(css, /:root\[data-theme="dark"\] \.tel-link \{ color: var\(--accent\); \}/);
  assert.doesNotMatch(rule[1], /outline/, "Fokusrahmen kommt aus :focus-visible");
  assert.match(read("shared", "design.html"), /<a class="tel-link" href="tel:\+\d+">/);
});
