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

test("shared/mobile.js greift nur unter der Handy-Grenze (640px)", () => {
  const js = fs.readFileSync(path.join(ROOT, "shared/mobile.js"), "utf8");
  assert.match(js, /matchMedia\("\(max-width: 640px\)"\)/);
  assert.match(js, /if \(mq\.matches\)/);
});
