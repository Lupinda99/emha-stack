"use strict";
// Oberflächen-Regeln aus docs/ui-playbook.md, die sich mechanisch prüfen lassen. Läuft in der CI
// im Abschnitt „Modulübergreifend" mit dem ganzen Repo (nur Node-Bordmittel). Schlägt ein Test
// fehl, nicht die Regel aufweichen, sondern den Code an die Regel anpassen — die Begründungen
// stehen im Playbook.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
// Browser-Code, der nicht von uns stammt oder keine Stack-Oberfläche ist.
const SKIP_DIRS = new Set(["node_modules", ".git", "sites", "agent", "docs", "test", "tests", "vendor"]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
const all = walk(ROOT);
// Browser-Skripte: alles unter <app>/public/ und shared/, dazu authbrand und dashboard.
const browserJs = all.filter((p) => /\.js$/.test(p) && !/\.min\.js$/.test(p) && /^(\w[\w-]*\/public\/|shared\/|authbrand\/|dashboard\/)/.test(rel(p)));
const appCss = all.filter((p) => /\.css$/.test(p) && /^\w[\w-]*\/public\//.test(rel(p)));
const appPages = all.filter((p) => /^\w[\w-]*\/public\/index\.html$/.test(rel(p)));

function codeLines(file) {
  let inBlock = false;
  return fs.readFileSync(file, "utf8").split("\n").map((line, i) => {
    const t = line.trim();
    if (inBlock) {
      if (t.includes("*/")) inBlock = false;
      return [i + 1, ""];
    }
    if (t.startsWith("/*") && !t.includes("*/")) {
      inBlock = true;
      return [i + 1, ""];
    }
    if (t.startsWith("//") || t.startsWith("*")) return [i + 1, ""];
    return [i + 1, line];
  });
}

test("keine Browser-Popups (alert/confirm/prompt) — stackDialog aus shared/dialog.js", () => {
  const re = /(?<![\w$.])(?:window\.)?(alert|confirm|prompt)\s*\(/;
  const hits = [];
  for (const f of browserJs) {
    for (const [n, line] of codeLines(f)) {
      if (re.test(line)) hits.push(`${rel(f)}:${n}: ${line.trim().slice(0, 100)}`);
    }
  }
  assert.deepEqual(hits, [], "Statt alert/confirm/prompt: stackDialog.notice/warn/error, await stackDialog.confirm(), await stackDialog.prompt()");
});

// Ein Klick, der im Dialog beginnt und über dem Hintergrund endet (Text markieren und mit der Maus
// über den Rand hinaus), meldet click mit target = Hintergrund. Schließen darf nur, wer auch den
// mousedown auf dem Hintergrund gesehen hat.
test("Dialog-Hintergrund schließt nur, wenn auch mousedown dort war (Markieren über den Rand)", () => {
  const re = /addEventListener\("click",.*\.target === (\w+)\)/;
  const hits = [];
  for (const f of browserJs) {
    const lines = codeLines(f);
    for (const [n, line] of lines) {
      const m = re.exec(line);
      if (!m) continue;
      const near = lines.slice(Math.max(0, n - 4), n).map(([, l]) => l).join("\n");
      if (!near.includes('"mousedown"')) hits.push(`${rel(f)}:${n}: ${line.trim().slice(0, 100)}`);
    }
  }
  assert.deepEqual(hits, [], "mousedown auf dem Hintergrund merken und im click-Zuhörer prüfen (Vorlage tickets/public/app.js openDialog)");
});

// Design-Audit TX-01 (2026-12-16): eine Rückfrage, deren Bestätigen-Knopf „Abbrechen …" heißt, braucht ein eigenes
// cancelLabel („Weiterlaufen lassen"), sonst stehen zwei gleich klingende Knöpfe nebeneinander (dialog.js nennt den Abbruch
// dann zwar „Zurück", aber die Frage bleibt mehrdeutig). Ebenso dürfen beide Beschriftungen nie gleich sein.
// Gesucht wird das Optionsobjekt um „confirmLabel:" innerhalb eines stackDialog.confirm(…)-Aufrufs (auch über mehrere Zeilen).
function confirmLabelProblems(source) {
  const out = [];
  const re = /stackDialog\.confirm\(/g;
  let m;
  while ((m = re.exec(source))) {
    const next = source.indexOf("stackDialog.", m.index + 1);
    const call = source.slice(m.index, Math.min(next < 0 ? source.length : next, m.index + 1200));
    const at = call.search(/confirmLabel\s*:/);
    if (at < 0) continue;
    const open = call.lastIndexOf("{", at);
    const close = call.indexOf("}", at);
    const opts = call.slice(open, close < 0 ? call.length : close + 1);
    const label = (opts.match(/confirmLabel\s*:\s*(["'`])([^"'`]*)\1/) || [])[2];
    const cancel = (opts.match(/cancelLabel\s*:\s*(["'`])([^"'`]*)\1/) || [])[2];
    if (label === undefined) continue;
    const line = source.slice(0, m.index).split("\n").length;
    if (/^\s*abbrech/i.test(label) && !/cancelLabel\s*:/.test(opts)) out.push({ line, why: `confirmLabel „${label}“ ohne cancelLabel` });
    else if (cancel !== undefined && cancel.trim().toLowerCase() === label.trim().toLowerCase()) out.push({ line, why: `confirmLabel und cancelLabel beide „${label}“` });
  }
  return out;
}
// Bekannte Stellen außerhalb des Pakets shared, die im Paket der Apps bereinigt werden (Design-Welle 1), als genaue
// Anzahl je Datei: ein neuer Fund in derselben Datei fällt auf, und ist die Stelle bereinigt, schlägt die Prüfung an,
// bis der Eintrag gelöscht ist — nie einen neuen hinzufügen.
const CONFIRM_LABEL_KNOWN = {};

test("confirmLabelProblems: erkennt „Abbrechen“ ohne cancelLabel und gleiche Beschriftungen, auch mehrzeilig", () => {
  assert.equal(confirmLabelProblems(`await stackDialog.confirm("x?",\n  { title: "T", confirmLabel: "Abbrechen" })`).length, 1);
  assert.equal(confirmLabelProblems(`stackDialog.confirm("x?", { confirmLabel: "Abbrechen", cancelLabel: "Weiterlaufen lassen" })`).length, 0);
  assert.equal(confirmLabelProblems(`stackDialog.confirm("x?", { confirmLabel: "Befehl abbrechen" })`).length, 0);
  assert.equal(confirmLabelProblems(`stackDialog.confirm("x?", { confirmLabel: "Löschen", cancelLabel: "löschen" })`).length, 1);
  assert.equal(confirmLabelProblems(`stackDialog.confirm("x?", { title: "Lauf abbrechen" })`).length, 0);
});

test("Rückfragen: kein Bestätigen-Knopf „Abbrechen …“ ohne eigenes cancelLabel, nie zwei gleiche Beschriftungen (TX-01)", () => {
  const hits = [];
  const counts = {};
  for (const f of browserJs) {
    const problems = confirmLabelProblems(fs.readFileSync(f, "utf8"));
    if (problems.length) counts[rel(f)] = problems.length;
    if (rel(f) in CONFIRM_LABEL_KNOWN) continue;
    for (const p of problems) hits.push(`${rel(f)}:${p.line}: ${p.why}`);
  }
  assert.deepEqual(hits, [], "cancelLabel setzen, das sagt, was beim Abbruch passiert (z. B. „Weiterlaufen lassen“), oder confirmLabel eindeutig machen („Befehl abbrechen“)");
  // Die Ausnahmen gelten nur für genau die bekannte Anzahl: mehr ist ein neuer Fund, weniger eine überflüssige Ausnahme.
  const known = Object.fromEntries(Object.keys(CONFIRM_LABEL_KNOWN).map((f) => [f, counts[f] || 0]));
  assert.deepEqual(known, CONFIRM_LABEL_KNOWN, "Anzahl in CONFIRM_LABEL_KNOWN weicht ab: neue Stelle bereinigen bzw. bereinigte Ausnahme löschen");
});

test("jede App-Seite lädt shared/dialog.js vor shared/app-shell.js", () => {
  const bad = [];
  for (const f of appPages) {
    const s = fs.readFileSync(f, "utf8");
    const shell = s.indexOf("/shared/app-shell.js");
    if (shell < 0) continue;
    const dialog = s.indexOf("/shared/dialog.js");
    if (dialog < 0 || dialog > shell) bad.push(rel(f));
  }
  assert.deepEqual(bad, []);
});

test("jede App mit Shell hat einen Seitenkopf (.view-header)", () => {
  const bad = [];
  for (const f of appPages) {
    if (!fs.readFileSync(f, "utf8").includes("/shared/app-shell.js")) continue;
    const dir = path.dirname(f);
    const has = walk(dir).some((p) => /\.(js|html)$/.test(p) && fs.readFileSync(p, "utf8").includes("view-header"));
    if (!has) bad.push(rel(dir));
  }
  assert.deepEqual(bad, []);
});

test("Ankreuzfelder werden nur zentral gestaltet (Größe über --check-size)", () => {
  const FORBIDDEN = /^(width|height|min-width|min-height|max-width|max-height|appearance|-webkit-appearance|background|background-color|border|border-color|border-radius|accent-color|flex|flex-grow|flex-shrink|flex-basis)$/;
  const bad = [];
  for (const f of appCss) {
    const css = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(css))) {
      const selectors = m[1].split(",").map((s) => s.replace(/:not\([^)]*\)/g, "").trim());
      const targetsCheckbox = selectors.some((s) => /input/.test(s) && /checkbox|radio/.test(s) && /input[^\s>+~]*$/.test(s.replace(/::?[\w-]+(\([^)]*\))?$/g, "")));
      if (!targetsCheckbox) continue;
      for (const decl of m[2].split(";")) {
        const prop = decl.split(":")[0].trim().toLowerCase();
        if (FORBIDDEN.test(prop)) bad.push(`${rel(f)}: ${m[1].trim().slice(0, 80)} { ${decl.trim()} }`);
      }
    }
  }
  assert.deepEqual(bad, [], "Ankreuzfelder nicht in App-CSS umgestalten; für eine andere Größe --check-size setzen");
});

test("jede App-Seite mit Shell lädt shared/row-menu.js (Zeilenmenü, Playbook 7a)", () => {
  const bad = [];
  for (const f of appPages) {
    const s = fs.readFileSync(f, "utf8");
    if (s.includes("/shared/app-shell.js") && !s.includes("/shared/row-menu.js")) bad.push(rel(f));
  }
  assert.deepEqual(bad, []);
});

test("Tabellenzeilen öffnen über .row-link, nicht über tabindex oder Klick-Zuhörer auf <tr> (Playbook 7a)", () => {
  // Eine Zeile mit tabindex ist fast immer eine per Skript klickbare Zeile — ohne echten Link gehen
  // Strg-Klick, Mittelklick und „In neuem Tab öffnen" nicht, und das Zeilenmenü findet kein Ziel.
  const trTabindex = /<tr\b[^>]*\btabindex=/;
  const rowClick = /\b(row|tr)\.addEventListener\(\s*["'](click|dblclick)["']/;
  const hits = [];
  for (const f of browserJs) {
    for (const [n, line] of codeLines(f)) {
      if (trTabindex.test(line) || rowClick.test(line)) hits.push(`${rel(f)}:${n}: ${line.trim().slice(0, 100)}`);
    }
  }
  assert.deepEqual(hits, [], "Name der Zeile als <a class=\"row-link\" href> (eigene Seite) oder <button class=\"row-link\"> (Dialog)");
});

// Mobile-Runde 2026-09-25: der Handy-Abschnitt in tokens.css ist die Zusage an den Desktop —
// alles darin steht in @media (max-width: 640px). Eine Regel ohne Media-Abfrage in diesem
// Abschnitt würde die Desktop-Ansicht aller Apps verändern.
test("tokens.css Abschnitt 7c (Handy) enthält nur Regeln unter @media (max-width: 640px)", () => {
  const css = fs.readFileSync(path.join(ROOT, "shared/tokens.css"), "utf8");
  const start = css.indexOf("7c  HANDY");
  const end = css.indexOf("8  BEWEGUNG UND DRUCK");
  assert.ok(start > 0 && end > start, "Abschnitt 7c HANDY vor Abschnitt 8 in shared/tokens.css erwartet");
  let rest = css.slice(css.indexOf("*/", start) + 2, css.lastIndexOf("/*", end)).replace(/\/\*[\s\S]*?\*\//g, "");
  // Jeden Block @media (max-width: 640px) { … } samt verschachtelter Klammern herausnehmen.
  for (;;) {
    const at = rest.indexOf("@media (max-width: 640px)");
    if (at < 0) break;
    let i = rest.indexOf("{", at);
    let depth = 0;
    for (; i < rest.length; i++) {
      if (rest[i] === "{") depth++;
      else if (rest[i] === "}" && --depth === 0) break;
    }
    rest = rest.slice(0, at) + rest.slice(i + 1);
  }
  assert.equal(rest.trim(), "", "Regeln außerhalb von @media (max-width: 640px) in Abschnitt 7c:\n" + rest.trim().slice(0, 300));
});

// Live-Befund 2026-09-26 (doku „Windows Update", 320/390 px): ein Knopf mit langer Beschriftung in
// einer .toolbar ließ die Seite waagerecht scrollen (.btn ist nowrap). Zentral gelöst im Handy-
// Abschnitt — diese Probe hält die Regel dort fest.
test("tokens.css Handy-Abschnitt: Knöpfe in .toolbar/.cluster/.actions brechen um statt überzulaufen", () => {
  const css = fs.readFileSync(path.join(ROOT, "shared/tokens.css"), "utf8");
  const section = css.slice(css.indexOf("7c  HANDY"), css.indexOf("8  BEWEGUNG UND DRUCK"));
  const rule = /:where\(\.toolbar, \.cluster, \.actions\) > \.btn \{([^}]*)\}/.exec(section);
  assert.ok(rule, "Regel für Knöpfe in Leisten im Abschnitt 7c erwartet");
  assert.match(rule[1], /white-space:\s*normal/);
  assert.match(rule[1], /max-width:\s*100%/);
});

test("shared/mobile.js greift nur unter der Handy-Grenze (640px)", () => {
  const js = fs.readFileSync(path.join(ROOT, "shared/mobile.js"), "utf8");
  assert.match(js, /matchMedia\("\(max-width: 640px\)"\)/);
  assert.match(js, /if \(mq\.matches\)/);
});

// Re-Audit R4, Paket D4: die bisherige Prüfung oben ("hat einen Seitenkopf") verlangt nur
// IRGENDWO im App-Verzeichnis das Wort "view-header" — convert (21 Ansichten) und go (Bugs in
// go/lib/pages.js) hatten trotzdem <h1> IN der .card stehen, weil eine andere Ansicht der App
// (z. B. die Startseite) den Test schon grün machte. Diese Prüfung schaut stattdessen in jede
// einzelne Vorlage: kein <h1> darf das erste Element direkt nach einem öffnenden
// `<div class="card…">` sein — H1 (+ Einleitung) gehört per Bauregel 5 in ein `.view-header`
// darüber. go/lib/pages.js ist bewusst nicht Teil von browserJs/appPages: das sind
// serverseitige Landing-Pages für externe Linkklicks (eigenes Mini-Layout ohne App-Shell,
// keine `.view-header`-Ansicht) — geprüft in go/test/unit/pages.test.js stattdessen.
// Re-Audit S4 (D10): vorher nur `<div class="card">` mit H1 als ERSTEM Kind — `<section|article
// class="card">` (sites-admin) und ein H1 nach `toolBackLink()`/`<p>` in der Karte rutschten durch.
// Jetzt: jedes öffnende div/section/article mit der Klasse `card` (exakt, nicht `card-body`), H1
// irgendwo bis zum passenden schließenden Tag desselben Namens (Tiefe mitgezählt). Fehlt der
// schließende Tag im Quelltext (Karte per String-Verkettung zusammengesetzt), sucht die Prüfung
// höchstens CARD_WINDOW Zeichen weit, damit ein H1 einer späteren Ansicht nicht zählt.
const CARD_WINDOW = 1500;
function h1InsideCard(src) {
  const open = /<(div|section|article)\b[^>]*\bclass=["']([^"']*)["'][^>]*>/g;
  let m;
  while ((m = open.exec(src))) {
    if (!/(?:^|\s)card(?:\s|$)/.test(m[2])) continue;
    const rest = src.slice(open.lastIndex, open.lastIndex + CARD_WINDOW);
    const scan = new RegExp(`<(/?)${m[1]}\\b[^>]*>|<h1\\b`, "g");
    let depth = 1;
    let t;
    while ((t = scan.exec(rest))) {
      if (t[0].startsWith("<h1")) return true;
      depth += t[1] ? -1 : 1;
      if (depth === 0) break;
    }
  }
  return false;
}

test("h1InsideCard: erkennt section/article und H1 nach anderem Inhalt, ignoriert H1 nach der Karte", () => {
  assert.equal(h1InsideCard('<section class="card"><h1>x</h1></section>'), true);
  assert.equal(h1InsideCard('<article class="card wide"><a>zurück</a><p>t</p><h1>x</h1></article>'), true);
  assert.equal(h1InsideCard('<div class="card"><div class="row"></div><h1>x</h1></div>'), true);
  assert.equal(h1InsideCard('<div class="card"><div><p></p></div></div><h1>x</h1>'), false);
  assert.equal(h1InsideCard('<div class="card-body"><h1>x</h1></div>'), false);
  assert.equal(h1InsideCard('<header class="view-header"><h1>x</h1></header><section class="card"><h2>y</h2></section>'), false);
});

test("kein <h1> in einer .card (div/section/article; Bauregel 5 — Seitenkopf gehört in .view-header)", () => {
  const hits = [];
  for (const f of [...browserJs, ...appPages]) {
    const s = fs.readFileSync(f, "utf8");
    if (h1InsideCard(s)) hits.push(rel(f));
  }
  assert.deepEqual(hits, [], "H1 aus der .card vor die Karte in ein .view-header verschieben (z.B. convert/public/shared.js#toolHeader)");
});

// Re-Audit R4, Paket D4: zentrale Bausteine (tokens.css) app-eigen als BASISREGEL neu zu setzen
// (ohne App-Präfix, ohne Modifikator) zieht optisch unauffällig vom Designsystem weg — die CI war
// bisher blind dafür (share hatte z.B. eine eigene .badge-Basisregel, dashboard eine eigene
// .icon-btn-Basisregel, beide entfernt/umgestellt). Erlaubt bleiben Modifikator-Ketten
// (.chip.tag-blau), Nachfahren-Selektoren (.data-table td) und Zustände (.chip:hover,
// .chip[aria-pressed]) — nur die BLANKE Basisklasse ist verboten. Begründete Ausnahmen (Druck-
// oder Handy-Anpassung ohne Farb-/Formänderung) stehen in ALLOWLIST mit Begründung.
test("zentrale Klassen (.badge/.icon-btn/.data-table/.chip/.view-header/.empty-state) nicht als App-Basisregel neu definieren", () => {
  const FORBIDDEN = [".badge", ".icon-btn", ".data-table", ".chip", ".view-header", ".empty-state"];
  // { file, selector } — jede Zeile mit Begründung, warum die BLANKE Basisklasse hier trotzdem
  // steht (keine optische Abweichung vom Designsystem, nur Druck- oder Breakpoint-Verhalten).
  const ALLOWLIST = [
    { file: "customers/public/styles.css", selector: ".data-table", note: "@media print: nur font-size" },
    { file: "customers/public/styles.css", selector: ".data-table", note: "@media (max-width:640px): nur min-width fuer den waagerechten Scroll" },
    { file: "doku/public/styles.css", selector: ".data-table", note: "Druckbereich .patchlist-sheet: eigenes Druck-Layout, keine Bildschirm-Optik" },
    { file: "doku/public/styles.css", selector: ".view-header", note: "@media (max-width:720px): nur flex-wrap, keine Optik" },
    { file: "know/public/handbuch.css", selector: ".view-header", note: "@media print: nur display:none" },
    { file: "tickets/public/styles.css", selector: ".data-table", note: "@media print: nur font-size" },
    { file: "tickets/public/styles.css", selector: ".data-table", note: "@media (max-width:640px): nur min-width fuer den waagerechten Scroll" },
  ];
  const allowedCount = new Map();
  for (const a of ALLOWLIST) {
    const key = `${a.file}\u0000${a.selector}`;
    allowedCount.set(key, (allowedCount.get(key) || 0) + 1);
  }
  const seenCount = new Map();
  const hits = [];
  for (const f of appCss) {
    // Kommentare fuer den Abgleich leeren, Zeilenumbrueche erhalten (Zeilennummern bleiben exakt,
    // und ein Kommentar wie "„.chip, .badge kommen aus tokens.css" wird nicht selbst als
    // kommagetrennte Selektorliste gelesen).
    const css = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(css))) {
      for (const rawSel of m[1].split(",")) {
        const sel = rawSel.trim();
        // Nur einen anhaengenden Zustand (:hover, ::before, [attr] gehoert NICHT dazu — der bleibt
        // Teil der Basisklasse) abschneiden, um die blanke Basisklasse zu erkennen.
        const stripped = sel.replace(/(::?[a-zA-Z-]+(\([^)]*\))?)+$/, "").trim();
        if (!FORBIDDEN.includes(stripped)) continue;
        const key = `${rel(f)}\u0000${stripped}`;
        const idx = seenCount.get(key) || 0;
        seenCount.set(key, idx + 1);
        if (idx < (allowedCount.get(key) || 0)) continue; // von der Allowlist gedeckt
        const line = css.slice(0, m.index).split("\n").length;
        hits.push(`${rel(f)}:${line}: ${sel}`);
      }
    }
  }
  assert.deepEqual(hits, [], "Basisklasse app-eigen scopen (z.B. .app-header .icon-btn) oder auf einen Modifikator umstellen, statt die zentrale Klasse neu zu definieren");
});

// Design-Runde 2 (2026-09-28): Kennzahlen-Kacheln, Listen-Werkzeugleiste und Segmente gibt es
// genau einmal, in shared/tokens.css (.kpi-grid/.kpi/.kpi-value/.kpi-label/.kpi-meta,
// .list-toolbar*, .segmented/.seg-btn). Vorher hatte jede App ihre eigene Kachel (tickets, runbooks,
// customers .kpi-tile, doku .kpi-row) — viermal anders groß, anders getönt, anders beschriftet.
// Gemeldet wird jede App-Regel, deren Selektor eine dieser Klassen trifft, auch verschachtelt
// (`.overview .kpi-value`): Abweichungen gehören als Modifikator nach tokens.css.
test("Kennzahlen, Listen-Werkzeugleiste und Segmente nur zentral (.kpi*, .list-toolbar*, .segmented, .seg-btn)", () => {
  const CENTRAL = /\.(?:kpi(?:-[\w-]+)?|list-toolbar(?:-[\w-]+)?|segmented|seg-btn)(?![\w-])/;
  // Keine Ausnahmen mehr: share hatte eine eigene .list-toolbar (Design-Runde 3 entfernt).
  const hits = [];
  for (const f of appCss) {
    const css = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = ruleRe.exec(css))) {
      for (const rawSel of m[1].split(",")) {
        const sel = rawSel.trim();
        if (!CENTRAL.test(sel)) continue;
        const line = css.slice(0, m.index + m[0].indexOf(rawSel.trimStart())).split("\n").length;
        hits.push(`${rel(f)}:${line}: ${sel}`);
      }
    }
  }
  assert.deepEqual(hits, [], "Kennzahlen/Werkzeugleiste/Segmente kommen aus shared/tokens.css (siehe /shared/design.html) — App-Regel entfernen oder als Modifikator zentral aufnehmen");
});

// ---------------------------------------------------------------------------------------------
// Design-Runde 3 (2026-09-28): Drift-Zähler. Vier Regeln, die der Altbestand noch vielfach
// bricht. Statt ihn auf einen Schlag umzubauen, steht je Datei die heutige Anzahl in einer
// Zähler-Allowlist — die Zahl darf nur sinken. Mehr Treffer als erlaubt: neuer Verstoß, Test rot,
// Code anpassen. Weniger: Test bleibt grün, meldet aber per Diagnose, dass der Eintrag gesenkt
// werden soll (im selben Commit — sonst würde der gewonnene Spielraum wieder verbraucht). Eine Datei
// ohne Eintrag hat Anzahl 0.
function countsMatchAllowlist(counts, allow, fix) {
  const over = [];
  const lower = [];
  for (const [file, n] of Object.entries(counts)) {
    const max = allow[file] || 0;
    if (n > max) over.push(`${file}: ${n} Treffer, erlaubt ${max} — ${fix}`);
    else if (n < max) lower.push(`${file}: nur noch ${n} statt ${max} — Allowlist in scripts/test/ui-conventions.test.js auf ${n} senken`);
  }
  for (const [file, max] of Object.entries(allow)) {
    if (!(file in counts) && max > 0) lower.push(`${file}: 0 Treffer statt ${max} — Eintrag aus der Allowlist löschen`);
  }
  return { over, lower };
}
function checkAllowlist(t, counts, allow, fix) {
  const { over, lower } = countsMatchAllowlist(counts, allow, fix);
  for (const line of lower) t.diagnostic(line);
  assert.deepEqual(over, []);
}

// Kommentare leeren (Zeilen bleiben), damit ein „#fff" im Kommentar nicht zählt.
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
const publicMarkup = all.filter((p) => /^\w[\w-]*\/public\/.*\.(js|html)$/.test(rel(p)) && !/\.min\.js$/.test(p) && !/\/public\/(lib|vendor)\//.test(rel(p)));
const colorCss = all.filter((p) => /\.css$/.test(p) && (/^\w[\w-]*\/public\//.test(rel(p)) || /^dashboard\//.test(rel(p))));

function countColorLiterals(css) {
  let n = 0;
  const ruleRe = /\{([^{}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(stripCssComments(css)))) {
    for (const decl of m[1].split(";")) {
      const i = decl.indexOf(":");
      if (i < 0) continue;
      const value = decl.slice(i + 1);
      n += (value.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length + (value.match(/\b(?:rgba?|hsla?)\(/g) || []).length;
    }
  }
  return n;
}

// Eigenschaften, die Aussehen festlegen. Custom Properties (style="--col-min: 260px") zählen bewusst
// NICHT: sie sind Parameter einer zentralen Klasse (z. B. .grid-auto), kein Aussehen am Element.
const STYLE_SIZE_OR_COLOR = /(?:^|;)\s*(?:color|background(?:-color)?|border(?:-[a-z-]+)?|fill|stroke|outline(?:-color)?|box-shadow|(?:min-|max-)?(?:width|height)|font-size|font-weight|line-height|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|gap|top|left|right|bottom)\s*:/i;
function countStyleAttrs(src) {
  let n = 0;
  const re = /\sstyle=\\?(["'])([\s\S]*?)\\?\1/g;
  let m;
  while ((m = re.exec(src))) if (STYLE_SIZE_OR_COLOR.test(m[2])) n++;
  return n;
}

function countTablesWithoutDataTable(src) {
  let n = 0;
  const re = /<table\b([^>]*)>/g;
  let m;
  while ((m = re.exec(src))) {
    const cls = /\bclass=\\?["']([^"'\\]*)/.exec(m[1]);
    if (!cls || !/(?:^|\s)data-table(?:\s|$)/.test(cls[1])) n++;
  }
  return n;
}

// Reiter in einer Karte: die Karte gehört unter die Reiter, nicht die Reiter in die Karte
// (Playbook 7d). Gleiche Kartenerkennung wie h1InsideCard. `form.card` zählt auch als Karte
// (tickets-Kalender hatte den Umschalter in <form class="card"> versteckt — Nachbesserung e1-fix).
// Auch per Hilfsfunktion eingesetzte Reiter zählen (`${tabsHtml()}` in lookup/pass).
const TABS_MARK = /\brole=["']tablist["']|\bclass=["'](?:[^"']*\s)?tabs(?:\s[^"']*)?["']|\$\{\s*\w*[tT]abs\w*\(/;
function countTabsInsideCard(src) {
  let n = 0;
  const open = /<(div|section|article|form)\b[^>]*\bclass=["']([^"']*)["'][^>]*>/g;
  let m;
  while ((m = open.exec(src))) {
    if (!/(?:^|\s)card(?:\s|$)/.test(m[2])) continue;
    const rest = src.slice(open.lastIndex, open.lastIndex + CARD_WINDOW);
    const scan = new RegExp(`<(/?)${m[1]}\\b[^>]*>|\\brole=["']tablist["']|\\bclass=["'](?:[^"']*\\s)?tabs(?:\\s[^"']*)?["']|\\$\\{\\s*\\w*[tT]abs\\w*\\(`, "g");
    let depth = 1;
    let t;
    while ((t = scan.exec(rest))) {
      // Treffer ist entweder role/class außerhalb eines div-Tags, oder ein Tag desselben Namens,
      // das die Reiter selbst tragen kann (<div class="tabs" role="tablist">).
      if (!t[0].startsWith("<") || (!t[1] && TABS_MARK.test(t[0]))) { n++; break; }
      depth += t[1] ? -1 : 1;
      if (depth === 0) break;
    }
  }
  return n;
}

function countPerFile(files, fn) {
  const out = {};
  for (const f of files) {
    const n = fn(fs.readFileSync(f, "utf8"));
    if (n) out[rel(f)] = n;
  }
  return out;
}

test("Zähler-Helfer: Farben, style-Attribute, Tabellen, Reiter in Karten", () => {
  assert.equal(countColorLiterals(".a { color: #fff; background: rgb(0 0 0 / 50%); } /* #000 */ #id { top: 0 }"), 2);
  assert.equal(countStyleAttrs('<p style="margin:0">x</p><div style="display:none"></div><i style=\\"color:red\\"></i>'), 2);
  assert.equal(countTablesWithoutDataTable('<table class="data-table"></table><table></table><table class="x">'), 2);
  assert.equal(countTabsInsideCard('<div class="card"><div class="tabs" role="tablist"></div></div>'), 1);
  assert.equal(countTabsInsideCard('<div class="tabs" role="tablist"></div><div class="card"><p></p></div>'), 0);
  const r = countsMatchAllowlist({ a: 2, b: 1, d: 1 }, { a: 2, b: 3, c: 1 }, "x");
  assert.equal(r.over.length, 1); // d: neu
  assert.equal(r.lower.length, 2); // b gesunken, c verschwunden — nur Hinweis
  assert.equal(countTabsInsideCard('<div class="card">${customerHtml()}${tabsHtml()}<p></p></div>'), 1);
  assert.equal(countStyleAttrs('<div class="grid-auto" style="--col-min: 260px"></div>'), 0);
});

// Farbwerte gehören als Variable nach shared/tokens.css (hell UND dunkel definiert); ein Hex-Wert
// in App-CSS ist im dunklen Thema fast immer falsch.
const COLOR_ALLOWLIST = {
  "customers/public/styles.css": 1,
  "dashboard/dashboard.css": 1, // Abdunklung hinter dem Dialog (Übergabe d3-dashboard)
  "doku/public/styles.css": 16, // Rest: --type-*-Kennfarben (bewusst themenunabhängig), Druck-Marken-Reset (#fff/#111/#444/#999, muss die Werte selbst definieren) und .terminal-screen (feste Konsolenfarbe)
  "emergency/public/styles.css": 13, // komplett der Druck-Marken-Reset (@media print: --bg/--card/--text/--muted/--border/--danger/--ok/--warn/--accent/--accent-solid auf #fff/#000, dazu html/body und .data-table-Rand) — analog doku
  "go/public/styles.css": 3,
  "pass/public/styles.css": 1, // @media print: 1px dashed #999, wie shared/tokens.css eigener Druck-Block
  "runbooks/public/styles.css": 6,
  "settings/public/styles.css": 1,
};
test("keine Hex-/rgb()-Farben in App-CSS (Farben aus shared/tokens.css) — Zähler je Datei", (t) => {
  checkAllowlist(t, countPerFile(colorCss, countColorLiterals), COLOR_ALLOWLIST, "Farbe als Token aus shared/tokens.css (var(--…)) statt Hex/rgb()");
});

// style="" mit Farb-, Größen- oder Abstandsangaben: Klassen aus tokens.css (Abschnitt 9
// HILFSKLASSEN, .stack, .cluster) oder eine App-Klasse. Reine display:none-Umschalter zählen nicht
// (besser trotzdem das hidden-Attribut).
const STYLE_ALLOWLIST = {
  "convert/public/index.html": 2,
  "convert/public/shared.js": 3,
  "convert/public/tools/charset.js": 2,
  "convert/public/tools/pdf.js": 2,
  // Früher app.js (12, tatsächlich 10), seit Welle 3 (M7) auf die Teile verteilt:
  "doku/public/app-racks.js": 7, // Balken-/Legendenfarben und -breiten aus Gerätedaten (Rack), keine festen Werte
  "doku/public/app-records.js": 3, // Gerätetyp-Farbpunkt aus Daten (type-dot)
  "doku/public/documents-ui.js": 1, // Baumtiefe der Dokumente (padding-left aus f.depth)
  "doku/public/rack-tools.js": 1, // Fortschrittsbalken-Breite aus Daten
  "go/public/charts.js": 2, // Diagrammfarbe/-breite pro Balken, aus Daten berechnet
  "know/public/app.js": 4,
  "know/public/index.html": 1,
  "labels/public/app.js": 1,
  "lookup/public/app.js": 3,
  "lookup/public/index.html": 2,
  "pass/public/index.html": 2,
  "pass/public/secret.js": 1,
  "profile/public/index.html": 4,
  "share/public/app.js": 3,
  "share/public/index.html": 2,
  "share/public/upload-request.js": 1,
  "sites-admin/public/app.js": 2,
  "sites-admin/public/index.html": 1,
  "speak/public/app.js": 2,
  "speak/public/index.html": 1,
  "status/public/public.js": 1, // Uptime-Segmentfarbe pro Tag, aus Daten berechnet
  "tickets/public/app.js": 1, // Fortschrittsbalken-Breite (Kontingent), aus Daten berechnet
};
test("kein style=\"\" mit Farbe/Größe/Abstand in */public/*.{html,js} — Zähler je Datei", (t) => {
  checkAllowlist(t, countPerFile(publicMarkup, countStyleAttrs), STYLE_ALLOWLIST, "Hilfsklasse (tokens.css Abschnitt 9) oder App-Klasse statt style=\"\"");
});

const TABLE_ALLOWLIST = {
  "authbrand/qrcode.js": 1, // Fremdbibliothek (QR-Code als Tabelle)
  // Früher app.js (3), seit Welle 3 (M7) auf die Teile verteilt:
  "doku/public/app-itdoku-tabs.js": 2, // 2× .print-table (reines Druck-Layout, @media print)
  "doku/public/app-import.js": 1, // 1× sectionTableHtml(sec, tableClass) — Aufrufer übergeben "data-table" oder "print-table", von der Zählung nicht auflösbar
  "doku/public/markdown.js": 1, // Markdown-Tabellen im Fließtext
  "doku/public/rack-tools.js": 1, // .print-table, Patchliste zum Ausdrucken
  "know/public/markdown.js": 1, // Markdown-Tabellen im Fließtext
  "pass/public/lib/qrcode.js": 1, // Fremdbibliothek (QR-Code als Tabelle)
  "runbooks/public/app.js": 2, // Druckansicht (Nachweis), .print-only — eigenes Print-Layout, keine Bildschirm-Tabelle
  "tickets/public/planning.js": 1, // Planungsraster (plan-grid) — Kalenderraster mit sticky Kopf, keine Datenliste
};
test("jede <table> trägt class=\"data-table\" (Playbook 7a) — Zähler je Datei", (t) => {
  checkAllowlist(t, countPerFile([...publicMarkup, ...browserJs.filter((p) => !publicMarkup.includes(p))], countTablesWithoutDataTable), TABLE_ALLOWLIST, "class=\"data-table\" ergänzen (Druck-/Layouttabellen begründen)");
});

// Design-Runde „Einheitlich" (2026-09-28, Paket e1-werkzeuge): Reiter aus allen Werkzeugen in
// die Reiter-Regel ueberfuehrt (auch die lookup-Ausnahme aus Review Runde 3). Allowlist bleibt
// leer stehen, damit ein neuer Verstoss sofort auffaellt.
const TABS_IN_CARD_ALLOWLIST = {};
test("keine Reiter (.tabs / role=tablist) innerhalb einer .card — Zähler je Datei", (t) => {
  checkAllowlist(t, countPerFile([...publicMarkup, ...browserJs.filter((p) => !publicMarkup.includes(p))], countTabsInsideCard), TABS_IN_CARD_ALLOWLIST, "Reiter über die Karte setzen, die Karte ist der Reiterinhalt");
});

// Design-Audit AX-02 (2026-12-16, Review R5): ein Platzhalter trägt nie Information. „leer = keine“ im Platzhalter ist weg,
// sobald man tippt, und sieht im Dunklen wie ein Wert aus. Die Bedeutung eines leeren Felds gehört in einen
// <span class="hint" id="…-hint"> mit aria-describedby am Feld; im Platzhalter bleibt höchstens ein Beispiel.
// Zähler je Datei: die bekannten Stellen werden in den Paketen der Apps bereinigt, dann die Zahl senken.
function countPlaceholderMeaning(src) {
  return (src.match(/placeholder\s*[=:]\s*\\?["'`][^"'`]*\bleer\s*=/gi) || []).length;
}
const PLACEHOLDER_MEANING_ALLOWLIST = {
  "doku/public/rmm-automation-rules-ui.js": 2,
  "doku/public/rmm-incident-ui.js": 1,
  "doku/public/starter-fields.js": 1,
  "emergency/public/app.js": 1,
  "runbooks/public/app.js": 1,
  "tickets/public/app.js": 2,
  "tickets/public/articles.js": 1,
  "tickets/public/mailboxes.js": 1,
  "tickets/public/materials.js": 1,
  "tickets/public/unit-pricing.js": 1,
};
test("countPlaceholderMeaning: erkennt „leer = …“ im Platzhalter, nicht im Hinweis oder aria-label", () => {
  assert.equal(countPlaceholderMeaning(`<input placeholder="leer = keine">`), 1);
  assert.equal(countPlaceholderMeaning(`{ placeholder: "leer = dynamisch" }`), 1);
  assert.equal(countPlaceholderMeaning(`<input placeholder="z. B. Buchhaltung (leer = alle)">`), 1);
  assert.equal(countPlaceholderMeaning(`<input aria-label="Vertritt (leer = alle)" placeholder="alle">`), 0);
  assert.equal(countPlaceholderMeaning(`<input placeholder="z. B. 120"><span class="hint">Leer lassen: keine Pauschale.</span>`), 0);
});
test("Platzhalter tragen keine Bedeutung („leer = …“) — Zähler je Datei (AX-02)", (t) => {
  checkAllowlist(t, countPerFile([...publicMarkup, ...browserJs.filter((p) => !publicMarkup.includes(p))], countPlaceholderMeaning), PLACEHOLDER_MEANING_ALLOWLIST, "Bedeutung als <span class=\"hint\" id=\"…-hint\"> mit aria-describedby, im Platzhalter höchstens ein Beispiel");
});

// Design-Audit SY-02 (2026-12-16): `var(--x)` ohne Ersatzwert, für das es nirgends eine Definition gibt, ergibt den
// Anfangswert — die aufgeklappte Auswahl, die Vorschlagsliste und die Auswahl mit Suche hatten so mit `var(--radius)` eckige
// Ecken. Jede Variable ohne Ersatzwert braucht eine Definition in shared/ (tokens.css, app-shell.css …) oder in der eigenen App
// (CSS `--x:`, `style="--x: …"`, `style.setProperty("--x", …)`). Variablen mit Ersatzwert (`var(--x, …)`) sind bewusst offene
// Stellschrauben (--col-min, --stick-top …) und zählen nicht.
const CSS_VAR_FILES = all.filter((p) => /\.(css|js|html|mjs)$/.test(p) && !/\.min\.|\.test\.js$/.test(p) && !rel(p).startsWith("scripts/"));
function cssVarDefinitions(files) {
  const byApp = new Map();
  for (const f of files) {
    const app = rel(f).split("/")[0];
    if (!byApp.has(app)) byApp.set(app, new Set());
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/(?<![\w-])(--[a-zA-Z][\w-]*)\s*:/g)) byApp.get(app).add(m[1]);
    for (const m of s.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)) byApp.get(app).add(m[1]);
  }
  return byApp;
}
function undefinedCssVars(source, defined) {
  const out = [];
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  for (const m of code.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
    if (!defined.has(m[1])) out.push({ name: m[1], line: code.slice(0, m.index).split("\n").length });
  }
  return out;
}
// Bekannte, benannte Stellen außerhalb des Pakets shared (doku/labels/emergency/portal), die nach dem Zusammenführen der
// Design-Welle 1 abgebaut werden: "<datei>": ["--x", …]. Nur abbauen, nie ergänzen. Stand 2026-12-16: keine.
const UNDEFINED_CSS_VAR_KNOWN = {};

test("undefinedCssVars: meldet var(--x) ohne Ersatzwert und ohne Definition, nicht var(--x, …) und nicht in Kommentaren", () => {
  const defined = new Set(["--radius-lg"]);
  assert.deepEqual(undefinedCssVars(".a { border-radius: var(--radius); }", defined).map((h) => h.name), ["--radius"]);
  assert.deepEqual(undefinedCssVars(".a { border-radius: var(--radius-lg); }", defined), []);
  assert.deepEqual(undefinedCssVars(".a { gap: var(--col-min, 12rem); }", defined), []);
  assert.deepEqual(undefinedCssVars("/* var(--radius) */ .a {}", defined), []);
});

test("jede var(--x) ohne Ersatzwert hat eine Definition in shared/ oder in der eigenen App (SY-02)", () => {
  const byApp = cssVarDefinitions(CSS_VAR_FILES);
  const shared = byApp.get("shared") || new Set();
  const hits = [];
  for (const f of CSS_VAR_FILES) {
    const app = rel(f).split("/")[0];
    const defined = new Set([...shared, ...(byApp.get(app) || [])]);
    const known = new Set(UNDEFINED_CSS_VAR_KNOWN[rel(f)] || []);
    for (const h of undefinedCssVars(fs.readFileSync(f, "utf8"), defined)) {
      if (!known.has(h.name)) hits.push(`${rel(f)}:${h.line}: var(${h.name})`);
    }
  }
  assert.deepEqual(hits, [], "Token aus shared/tokens.css nehmen (z. B. --radius-lg statt --radius) oder einen Ersatzwert angeben");
});

// --- icons.js vor dialog.js (Design-Welle 2, Nachzug Punkt 9) ---------------------------------------------
// dialog.js setzt den Zeichensatz voraus (Schließen-Zeichen, Kopieren …) und fügt ihn nicht mehr selbst per
// document.write ein. Jede Seite und jedes Server-Template, das dialog.js per Script-Tag lädt, lädt deshalb
// /shared/icons.js davor – auch Endkundenseiten (portal, pass/share-Empfänger) und sites/. Das Portal liefert
// /shared/* nur über eine Liste in caddy/Caddyfile (@shared_allow): jede Datei, die eine Portalseite lädt, steht dort.
function dialogPagesIn(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ["node_modules", "test", "tests"].includes(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) dialogPagesIn(p, out);
    else if (/\.(html|js|mjs)$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) out.push(p);
  }
  return out;
}

test("icons.js vor dialog.js: jede Seite und jedes Server-Template mit dialog.js-Tag lädt den Zeichensatz davor", () => {
  const bad = [];
  let pages = 0;
  for (const f of dialogPagesIn(ROOT)) {
    if (rel(f).startsWith("scripts/")) continue;
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/<script\b[^>]*\bsrc="[^"]*\/shared\/dialog\.js[^"]*"[^>]*>/g)) {
      pages++;
      const before = src.slice(0, m.index);
      const icons = before.lastIndexOf("/shared/icons.js");
      // Das icons.js-Tag gehört zur selben Seite: zwischen ihm und dialog.js kein neues Dokument.
      if (icons < 0 || /<\/html>|<!doctype/i.test(before.slice(icons))) bad.push(rel(f));
    }
  }
  assert.ok(pages >= 40, `nur ${pages} Seiten mit dialog.js gefunden – Suche prüfen`);
  assert.deepEqual(bad, []);
  const dialog = fs.readFileSync(path.join(ROOT, "shared", "dialog.js"), "utf8");
  assert.doesNotMatch(dialog, /document\.write/, "kein Übergang mehr in dialog.js");
  // Lädt die Shell dialog.js selbst nach (Seite ohne Tag), holt sie den Zeichensatz zuerst.
  const shell = fs.readFileSync(path.join(ROOT, "shared", "app-shell.js"), "utf8");
  const ens = shell.slice(shell.indexOf("function ensureDialog()"));
  assert.ok(ens.indexOf('"/shared/icons.js"') > 0 && ens.indexOf('"/shared/icons.js"') < ens.indexOf('"/shared/dialog.js"'), "ensureDialog lädt icons.js vor dialog.js");
});

test("Portal: jede /shared/-Datei einer Portalseite steht in der Freigabeliste @shared_allow (caddy/Caddyfile)", () => {
  const caddy = fs.readFileSync(path.join(ROOT, "caddy", "Caddyfile"), "utf8");
  const line = caddy.match(/@shared_allow path ([^\n]+)/);
  assert.ok(line, "@shared_allow im portal-Block fehlt");
  const allowed = line[1].trim().split(/\s+/);
  const ok = (p) => allowed.some((a) => (a.endsWith("*") ? p.startsWith(a.slice(0, -1)) : a === p));
  const missing = new Set();
  const dir = path.join(ROOT, "portal", "public");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".html"))) {
    for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/(?:src|href)="(\/shared\/[^"?]+)/g)) {
      if (!ok(m[1])) missing.add(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual([...missing], []);
});
