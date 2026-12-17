"use strict";
// Sperrklinken-Zähler je App (Design-Welle 2, Playbook Abschnitt 8): zählt Muster, die durch gemeinsame
// Bausteine ersetzt sind. Der erlaubte Stand je App steht in fixtures/ui-ratchet/<app>.json und darf nur
// sinken. Getrennt vom Test, damit der Selbsttest Verstöße im Speicher einspielen kann.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES = path.join(__dirname, "fixtures", "ui-ratchet");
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

/** Alle Oberflächen-Dateien (js/html/css) als Map rel → Quelltext. */
function loadSources() {
  const files = walk(ROOT).filter((p) => {
    const r = rel(p);
    return /\.(js|mjs|html|css)$/.test(r) && !/\.min\.|\.test\.js$/.test(r) && !r.startsWith("scripts/") && r.includes("/");
  });
  return new Map(files.map((f) => [rel(f), fs.readFileSync(f, "utf8")]));
}
const appOf = (r) => r.split("/")[0];
const isShared = (r) => r.startsWith("shared/");
// Der Katalog zeigt alte Namen und Wortlaute als Gegenbeispiel — dort zählen nur die Zähler, die echtes Markup prüfen.
const isCatalog = (r) => r === "shared/design.html";

// --- Hilfen ----------------------------------------------------------------------------------------
/** Kommentare entfernen (JS/CSS-Block, JS-Zeile am Zeilenanfang, HTML). Zeilen bleiben erhalten. */
function stripComments(src, r) {
  let s = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  if (/\.html$/.test(r)) s = s.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  if (/\.m?js$/.test(r)) s = s.replace(/^\s*\/\/.*$/gm, "");
  return s;
}
const count = (s, re) => (s.match(re) || []).length;

/** Öffnende Tags <name …> inklusive ${…} in Vorlagen-Strings. */
function openTags(src, names) {
  const out = [];
  const re = new RegExp(`<(${names})(?=[\\s>])`, "g");
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex;
    let depth = 0;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "$" && src[i + 1] === "{") { depth++; i++; continue; }
      if (c === "}" && depth > 0) { depth--; continue; }
      if (c === ">" && depth === 0) break;
      if (i - m.index > 2000) break;
    }
    out.push(src.slice(m.index, i + 1));
  }
  return out;
}

/** CSS-Regeln mit Selektor auf rohe Elemente (table, h2 …), ohne @keyframes/@font-face. */
function rawElementRules(css) {
  let s = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // @keyframes/@font-face samt Inhalt entfernen
  for (;;) {
    const m = /@(?:-webkit-)?(?:keyframes|font-face)[^{]*\{/.exec(s);
    if (!m) break;
    let i = m.index + m[0].length;
    let depth = 1;
    for (; i < s.length && depth; i++) {
      if (s[i] === "{") depth++;
      else if (s[i] === "}") depth--;
    }
    s = s.slice(0, m.index) + s.slice(i);
  }
  let n = 0;
  for (const m of s.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1].trim();
    if (!sel || sel.startsWith("@")) continue;
    const parts = sel.split(",").map((x) => x.trim());
    if (parts.some((p) => /^(?!html\b)[a-z][a-z0-9]*(?![\w-])/.test(p))) n++;
  }
  return n;
}

// --- Klassen aus tokens.css und Katalog --------------------------------------------------------------
function classesIn(css) {
  const out = new Set();
  const s = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of s.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1];
    if (/^\s*@/.test(sel) && !/\./.test(sel)) continue;
    for (const c of sel.replace(/url\([^)]*\)/g, "").replace(/"[^"]*"/g, "").matchAll(/\.([a-zA-Z_][\w-]*)/g)) out.add(c[1]);
  }
  return out;
}
const wordRe = (c) => new RegExp(`(?<![\\w-])${c.replace(/-/g, "\\-")}(?![\\w-])`);
function markupClasses(html) {
  const out = new Set();
  const body = html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<pre[\s\S]*?<\/pre>/g, "").replace(/<code[\s\S]*?<\/code>/g, "");
  for (const m of body.matchAll(/\bclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c) out.add(c);
  return out;
}

/** Katalog-Abgleich: A = tokens-Klassen in ≥2 Apps ohne Katalog-Eintrag, B = Katalog-Klassen ohne Regel. */
function katalogBefund(sources) {
  const tokens = sources.get("shared/tokens.css") || "";
  const design = sources.get("shared/design.html") || "";
  const defined = classesIn(tokens);
  const fehltImKatalog = [];
  const perApp = new Map();
  for (const [r, s] of sources) if (!isShared(r)) perApp.set(appOf(r), (perApp.get(appOf(r)) || "") + "\n" + s);
  for (const c of defined) {
    const rx = wordRe(c);
    if (rx.test(design)) continue;
    let apps = 0;
    for (const s of perApp.values()) if (rx.test(s) && ++apps >= 2) break;
    if (apps >= 2) fehltImKatalog.push(c);
  }
  const known = new Set(defined);
  for (const r of ["shared/app-shell.css"]) for (const c of classesIn(sources.get(r) || "")) known.add(c);
  for (const m of design.matchAll(/<style>([\s\S]*?)<\/style>/g)) for (const c of classesIn(m[1])) known.add(c);
  const sharedJs = [...sources].filter(([r]) => isShared(r) && /\.js$/.test(r)).map(([, s]) => s).join("\n");
  const ohneRegel = [...markupClasses(design)].filter((c) => !known.has(c) && !wordRe(c).test(sharedJs));
  return { fehltImKatalog: fehltImKatalog.sort(), ohneRegel: ohneRegel.sort() };
}

// --- Zähler ------------------------------------------------------------------------------------------
const OLD_STATE = /(?<![\w-])(?:badge-(?:ok|warn|danger)|status-(?:ok|warn|fail|unknown)|is-(?:ok|warn|fail|critical|warning))(?![\w-])/g;
const OLD_CLASS_NAMES = "dropzone|pw-field|icon-btn-sm|link-btn|text-button|ghost-link";
const OLD_CLASS = new RegExp(
  `\\.(?:${OLD_CLASS_NAMES})(?![\\w-])|class(?:Name)?\\s*=\\s*["'\`][^"'\`]*?(?<![\\w-])(?:${OLD_CLASS_NAMES})(?![\\w-])|classList\\.\\w+\\(\\s*["'](?:${OLD_CLASS_NAMES})["']`,
  "g"
);

/** Jeder Zähler: (Quelltext ohne Kommentare, Pfad, roher Quelltext) → Anzahl. */
const CHECKS = {
  "role-dialog": {
    hinweis: "Dialog über stackDialog.open (shared/dialog.js), kein eigenes role=\"dialog\"",
    count: (s, r) => (isShared(r) ? 0 : count(s, /role\s*=\s*\\?["'`]?(?:alert)?dialog\b|setAttribute\(\s*["']role["']\s*,\s*["'](?:alert)?dialog["']/g)),
    probe: { ext: /\.(js|html)$/, add: '\n<div role="dialog" aria-modal="true"></div>\n' },
  },
  clipboard: {
    hinweis: "Kopieren über stackCopy (shared/copy.js)",
    count: (s, r) => (isShared(r) ? 0 : count(s, /navigator\.clipboard\b/g)),
    probe: { ext: /\.js$/, add: "\nnavigator.clipboard.writeText(x);\n" },
  },
  "btn-icon-ohne-label": {
    hinweis: "Zeichenknöpfe brauchen aria-label (oder aria-labelledby)",
    count: (s) => openTags(s, "button|a").filter((t) => /(?<![\w-])(?:btn-icon|icon-btn)(?![\w-])/.test(t) && !/aria-label(?:ledby)?\s*=/.test(t)).length,
    probe: { ext: /\.(js|html)$/, add: '\n<button type="button" class="btn-icon"><svg></svg></button>\n' },
  },
  "fehler-nackt": {
    hinweis: "Meldung sagt, was schiefging und was zu tun ist — friendlyFetchError statt nacktem „Fehler“",
    count: (s, r) =>
      isCatalog(r)
        ? 0
        : /\.m?js$/.test(r)
        ? count(s, /(["'`])Fehler(?: ?\(\$\{[^}]*\}\)| ?\d{3})?\.?\1|(["'])Fehler \2\s*\+/g)
        : /\.html$/.test(r)
          ? count(s, />\s*Fehler\.?\s*</g)
          : 0,
    probe: { ext: /\.js$/, add: '\nthrow new Error("Fehler");\n' },
  },
  ladetext: {
    hinweis: "Ladewort aus stackText.LOADING („Lädt …“) bzw. stackText.loading(el), nicht abgeschrieben",
    count: (s, r) =>
      r === "shared/dialog.js" || isCatalog(r)
        ? 0
        : s.split("\n").filter((l) => !/\bLOADING\b/.test(l)).join("\n").match(/Lädt\s?(?:\.\.\.|…)|Wird geladen|(?<![\w-])Lade(?:n)?\s?(?:\.\.\.|…)/g)?.length || 0,
    probe: { ext: /\.js$/, add: '\nel.textContent = "Lädt...";\n' },
  },
  "zustand-alt": {
    hinweis: "Zustandsleiter .st-ok/-warn/-crit/-off/-none statt alter Namen (Playbook 5)",
    count: (s, r) => (r === "shared/tokens.css" || r === "shared/design.html" ? 0 : count(s, OLD_STATE)),
    probe: { ext: /\.(js|html)$/, add: '\n<span class="badge badge-ok">ok</span>\n' },
  },
  "klassen-alt": {
    hinweis: ".drop-zone(-lg), .input-with-actions + .btn-icon, .btn-ghost statt alter App-Klassen",
    count: (s, r) => (isCatalog(r) ? 0 : count(s, OLD_CLASS)),
    probe: { ext: /\.css$/, add: "\n.link-btn { color: red; }\n" },
  },
  "style-roh": {
    hinweis: "keine Style-Elemente aus Skript und keine Regeln auf rohe Elemente außerhalb von tokens.css",
    count: (s, r, raw) => {
      if (r === "shared/tokens.css") return 0;
      let n = count(s, /createElement\(\s*["']style["']\s*\)/g);
      if (/\.css$/.test(r)) n += rawElementRules(raw);
      if (/\.html$/.test(r)) for (const m of raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) n += rawElementRules(m[1]);
      return n;
    },
    probe: { ext: /\.css$/, add: "\ntable { border: 0; }\n" },
  },
  "details-ohne-fold": {
    hinweis: "<details class=\"fold\"> oder .fold.is-plain (Playbook 2)",
    count: (s) => openTags(s, "details").filter((t) => !/class\s*=\s*\\?["'`][^"'`]*(?<![\w-])fold(?![\w-])/.test(t)).length,
    probe: { ext: /\.(js|html)$/, add: "\n<details><summary>Mehr</summary></details>\n" },
  },
  "stroke-width": {
    hinweis: "Zeichen aus stackIcon() — ein Strich 1.5 (stackIcon.STROKE)",
    count: (s) => [...s.matchAll(/stroke-width\s*[=:]\s*\\?["']?\s*(\d+(?:\.\d+)?)/g)].filter((m) => Number(m[1]) !== 1.5).length,
    probe: { ext: /\.(js|html)$/, add: '\n<svg><path stroke-width="2" d="M0 0"/></svg>\n' },
  },
};

/** Zählstand je App: { app: { check: n } } plus Fundstellen je Datei. */
function countAll(sources) {
  const perApp = {};
  const perFile = {};
  for (const [r, raw] of sources) {
    const s = stripComments(raw, r);
    for (const [name, chk] of Object.entries(CHECKS)) {
      const n = chk.count(s, r, raw);
      if (!n) continue;
      const app = appOf(r);
      perApp[app] = perApp[app] || {};
      perApp[app][name] = (perApp[app][name] || 0) + n;
      (perFile[name] = perFile[name] || []).push(`${r}: ${n}`);
    }
  }
  const k = katalogBefund(sources);
  const nk = k.fehltImKatalog.length + k.ohneRegel.length;
  if (nk) {
    perApp.shared = perApp.shared || {};
    perApp.shared.katalog = nk;
    perFile.katalog = [...k.fehltImKatalog.map((c) => `fehlt im Katalog: .${c}`), ...k.ohneRegel.map((c) => `im Katalog ohne Regel: .${c}`)];
  }
  return { perApp, perFile };
}

function loadFixtures() {
  const out = {};
  if (!fs.existsSync(FIXTURES)) return out;
  for (const f of fs.readdirSync(FIXTURES)) {
    if (!f.endsWith(".json")) continue;
    const data = JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8"));
    delete data._hinweis;
    out[f.replace(/\.json$/, "")] = data;
  }
  return out;
}

/** Vergleich: über = Zähler über dem erlaubten Stand (rot), unter = gesunken (Fixture senken). */
function compare(perApp, fixtures) {
  const ueber = [];
  const unter = [];
  const apps = new Set([...Object.keys(perApp), ...Object.keys(fixtures)]);
  for (const app of apps) {
    for (const name of [...Object.keys(CHECKS), "katalog"]) {
      const ist = (perApp[app] && perApp[app][name]) || 0;
      const soll = (fixtures[app] && fixtures[app][name]) || 0;
      if (ist > soll) ueber.push({ app, name, ist, soll });
      else if (ist < soll) unter.push({ app, name, ist, soll });
    }
  }
  return { ueber, unter };
}

module.exports = { ROOT, FIXTURES, CHECKS, loadSources, countAll, loadFixtures, compare, katalogBefund, rawElementRules, openTags };
