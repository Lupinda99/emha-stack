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
const blank = (m) => m.replace(/[^\n]/g, " ");
// Vor einem „/“ steht ein Operator oder Schlüsselwort → Regex-Literal, sonst Division.
const REGEX_BEFORE = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|instanceof|case|in|of|void|delete|throw|new|do|else|yield|await))\s*$/;

/** JS-Kommentare entfernen, Strings, Vorlagen (samt ${…}) und Regex-Literale bleiben unangetastet.
 *  Ein Kleinst-Tokenizer: „/*“ in einem //-Kommentar oder in einem String („/api/*“) öffnet keinen Block.
 *  Nebenbei sammelt er den Inhalt aller Zeichenketten (ohne Anführungszeichen, ohne Code in ${…}) samt
 *  Zeilennummer in `segs` — für Zähler, die nur Text für Menschen prüfen (humanText). */
function tokenize(src) {
  let out = "";
  // Endstück und letztes sichtbares Zeichen laufen mit: out zwischendurch zu lesen, kopiert es jedes Mal ganz (eine Datendatei
  // mit 340 KB in einer Zeile kostete so 9 Sekunden je Durchlauf).
  let tail = "";
  let last = "";
  const emit = (t) => {
    out += t;
    tail = (tail + t.slice(-40)).slice(-40);
    const seen = t.trimEnd();
    if (seen) last = seen[seen.length - 1];
  };
  const segs = []; // { line, text, key } je Zeichenkette bzw. Vorlagen-Abschnitt (key: Schlüssel eines Objektliterals)
  let line = 1;
  // key: die Zeichenkette steht nach „{“ oder „,“ und vor „:“ ({ "in status": x }). Ein Ternär („? "a" : "b"“) und Beschriftungen
  // als Wert ({ label: "…" }) sind keine Schlüssel. Nur ' und " – Vorlagen sind nie Schlüssel.
  const seg = () => segs.push({ line, text: "", key: false, before: last });
  const put = (t) => { if (segs.length) segs[segs.length - 1].text += t; };
  let i = 0;
  const n = src.length;
  let mode = "code"; // code | sq | dq | tpl
  let depth = 0; // geschweifte Klammern im Code
  const tplStack = []; // depth beim Öffnen von ${ … }
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (mode === "code") {
      if (c === "/" && d === "/") {
        const j = src.indexOf("\n", i);
        const end = j < 0 ? n : j;
        emit(blank(src.slice(i, end)));
        i = end;
        continue;
      }
      if (c === "/" && d === "*") {
        const j = src.indexOf("*/", i + 2);
        const end = j < 0 ? n : j + 2;
        emit(blank(src.slice(i, end)));
        line += count(src.slice(i, end), /\n/g);
        i = end;
        continue;
      }
      if (c === "/" && REGEX_BEFORE.test(tail)) {
        // Regex-Literal bis zum schließenden „/“ (außerhalb [...]); Zeilenende → doch keine Regex.
        let j = i + 1;
        let inClass = false;
        for (; j < n; j++) {
          const ch = src[j];
          if (ch === "\n") break;
          if (ch === "\\") { j++; continue; }
          if (ch === "[") inClass = true;
          else if (ch === "]") inClass = false;
          else if (ch === "/" && !inClass) break;
        }
        if (j < n && src[j] === "/") {
          emit(src.slice(i, j + 1));
          i = j + 1;
          continue;
        }
      }
      if (c === "'") mode = "sq";
      else if (c === '"') mode = "dq";
      else if (c === "`") mode = "tpl";
      if (mode !== "code") seg();
      else if (c === "{") depth++;
      else if (c === "}") {
        if (tplStack.length && tplStack[tplStack.length - 1] === depth) {
          tplStack.pop();
          depth--;
          mode = "tpl";
          seg();
          emit(c);
          i++;
          continue;
        }
        depth--;
      }
      if (c === "\n") line++;
      emit(c);
      i++;
      continue;
    }
    if (c === "\\") {
      emit(src.slice(i, i + 2));
      // \n, \t in Zeichenketten sind Trenner, kein Text („…\nin tickets“ bleibt ein Wort davor).
      put(/[nrt]/.test(d || "") ? " " : d || "");
      if (d === "\n") line++;
      i += 2;
      continue;
    }
    if (mode === "tpl") {
      if (c === "`") mode = "code";
      else if (c === "$" && d === "{") {
        depth++;
        tplStack.push(depth);
        mode = "code";
        emit("${");
        i += 2;
        continue;
      } else put(c);
    } else if ((mode === "sq" && c === "'") || (mode === "dq" && c === '"') || c === "\n") {
      const sg = segs[segs.length - 1];
      if (c !== "\n" && /^[{,]$/.test(sg.before) && /^\s*:/.test(src.slice(i + 1, i + 40))) sg.key = true;
      mode = "code";
    } else put(c);
    if (c === "\n") line++;
    emit(c);
    i++;
  }
  return { code: out, segs };
}
// Die Selbsttests zählen den ganzen Baum immer wieder, geändert ist je Lauf nur eine Datei: jede Fassung einmal zerlegen.
const scanned = new Map();
function scanJs(src) {
  if (!scanned.has(src)) scanned.set(src, tokenize(src));
  return scanned.get(src);
}
const stripJsComments = (src) => scanJs(src).code;
// Protokollzeilen (console.*, warnOnce, log.*) richten sich an den Betrieb, nicht an Nutzer der Oberfläche.
const LOG_LINE = /\bconsole\.\w+\(|\bwarnOnce\(|\b(?:log|logger)\.(?:info|warn|error|debug)\(/;
/** Text für Menschen: in JS der Inhalt der Zeichenketten (ohne Protokollzeilen und HTML-Kommentare), in HTML
 *  der Text samt Attributwerten (title, aria-label, placeholder …), ohne Kommentare, Skripte und Styles. */
function humanText(src, r) {
  if (/\.m?js$/.test(r)) {
    const log = src.split("\n").map((l) => LOG_LINE.test(l));
    return scanJs(src)
      .segs.filter((x) => !log[x.line - 1] && !(x.key && KUERZEL_SCHLUESSEL.test(x.text)))
      .map((x) => x.text.replace(/<!--[\s\S]*?-->/g, " "))
      .join("\n");
  }
  if (/\.html$/.test(r)) return src.replace(/<!--[\s\S]*?-->/g, blank).replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, blank);
  return "";
}
/** CSS-Kommentare entfernen; Strings ("/*" in content oder url) bleiben. */
function stripCssComments(src) {
  return src.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\*[\s\S]*?(?:\*\/|$)/g, (m) => (m[0] === "/" ? blank(m) : m));
}
/** Kommentare entfernen (JS per Tokenizer, CSS-Block, HTML samt <style>). Zeilen bleiben erhalten. */
function stripComments(src, r) {
  if (/\.m?js$/.test(r)) return stripJsComments(src);
  if (/\.css$/.test(r)) return stripCssComments(src);
  if (/\.html$/.test(r)) {
    return src
      .replace(/<!--[\s\S]*?-->/g, blank)
      .replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/g, (m, a, body, z) => a + stripCssComments(body) + z);
  }
  return src;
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

/** Selektorliste an Kommas auf Klammerebene 0 teilen: „.x :where(input, select), td“ → [".x :where(input, select)", "td"].
 *  Kommas in :where()/:is()/:not()/:has() und in Attributwerten ([title="a, b"]) trennen nicht. */
function splitSelectors(sel) {
  const out = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if ((c === ")" || c === "]") && depth > 0) depth--;
    else if (c === "," && depth === 0) { out.push(sel.slice(start, i).trim()); start = i + 1; }
  }
  out.push(sel.slice(start).trim());
  return out.filter(Boolean);
}

/** CSS-Regeln mit Selektor auf rohe Elemente (table, h2 …), ohne @keyframes/@font-face. */
function rawElementRules(css) {
  let s = stripCssComments(css);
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
    const parts = splitSelectors(sel);
    if (parts.some((p) => /^(?!html\b)[a-z][a-z0-9]*(?![\w-])/.test(p))) n++;
  }
  return n;
}

// Ladetexte: das Wort selbst („Lädt …“, „Wird geladen“, „Laden …“) gehört in stackText.LOADING. Eigener
// Wortlaut ist erlaubt, wenn er mehr sagt („Lädt Geräte …“) – aber in derselben Form wie die Konstante:
// „Lädt <was> …“ mit echtem Auslassungszeichen. Gezählt werden deshalb auch die abweichenden Formen
// „Lade <was> …“, „<was> lädt/laden …“, „<was> wird/werden geladen“ und „Lädt <was>...“ (drei Punkte).
const LADETEXT = [
  /Lädt\s?(?:\.\.\.|…)|Wird geladen|(?<![\w-])Lade(?:n)?\s?(?:\.\.\.|…)/g,
  /(?<![\w-])Lade\s+[^"'<>`\n…]{1,40}?(?:\.\.\.|…)/g,
  /(?<![\w-])Lädt\s+[^"'<>`\n.…]{1,40}?\.\.\./g,
  /(?<![\w-])(?:wird|werden) (?:gerade )?geladen(?![\w-])/g,
  /[\wäöüÄÖÜß-]+ (?:lädt|laden)\s?(?:\.\.\.|…)/g,
];
function ladetextCount(s) {
  return LADETEXT.reduce((n, re) => n + (s.match(re)?.length || 0), 0);
}

// --- Klassen aus tokens.css und Katalog --------------------------------------------------------------
function classesIn(css) {
  const out = new Set();
  const s = stripCssComments(css);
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
  for (const c of classesIn(sources.get("shared/app-shell.css") || "")) known.add(c);
  for (const m of design.matchAll(/<style>([\s\S]*?)<\/style>/g)) for (const c of classesIn(m[1])) known.add(c);
  const sharedJs = [...sources].filter(([r]) => isShared(r) && /\.js$/.test(r)).map(([, s]) => s).join("\n");
  const ohneRegel = [...markupClasses(design)].filter((c) => !known.has(c) && !wordRe(c).test(sharedJs));
  return { fehltImKatalog: fehltImKatalog.sort(), ohneRegel: ohneRegel.sort() };
}

// --- Zähler ------------------------------------------------------------------------------------------
const OLD_STATE = /(?<![\w-])(?:badge-(?:ok|warn|danger)|status-(?:ok|warn|fail|unknown)|is-(?:ok|warn|fail|critical|warning))(?![\w-])/g;
// .kpi.is-danger/.is-muted und .hint-bar.is-danger sind Aliasse der Leiter. is-danger/is-muted gibt es aber
// auch ohne Stufe (.btn-icon.is-danger, .menu-item.is-danger, .account-item.is-danger, .work-nav-count …):
// Zeilen mit so einem Baustein zählen deshalb nicht.
const OLD_STATE_CTX = /(?<![\w-])is-(?:danger|muted)(?![\w-])/g;
const NOT_STATE_CTX = /(?<![\w-])(?:menu-item|account-item|btn(?:-[a-z]+)?|work-nav-count|cockpit-row)(?![\w-])|\bbtn\(/;
function oldStateCount(s) {
  let n = count(s, OLD_STATE);
  for (const line of s.split("\n")) if (!NOT_STATE_CTX.test(line)) n += count(line, OLD_STATE_CTX);
  return n;
}

// Nacktes „Fehler“: mit Statuscode („Fehler (${res.status})“, „Fehler 500“) oder als „Fehler “ + … immer eine
// Meldung; das blanke Wort nur in einem Meldungskontext davor auf der Zeile. Stufenwörter in Tabellen
// (`error: "Fehler"`, `["error", "Fehler"]`, `s === "fail" ? "Fehler" : …`) sind keine Meldung.
const FEHLER_RE = /(["'`])Fehler( ?\(\$\{[^}]*\}\)| ?\d{3})?\.?\1|(["'])Fehler \3\s*\+/g;
const FEHLER_CTX = /new Error\(|\bthrow\b|\.json\(|\.send\(|stackDialog\.\w+\(|onError\(|textContent\s*=|innerHTML\s*=|\|\||\?\?/;
function fehlerNackt(s) {
  let n = 0;
  for (const line of s.split("\n")) {
    for (const m of line.matchAll(FEHLER_RE)) {
      if (m[2] || m[3] || FEHLER_CTX.test(line.slice(0, m.index))) n++;
    }
  }
  return n;
}

// Strichstärke nur an Zeichen: SVG im 24er-Raster (viewBox 0 0 24 24, auch als data:-URI) und CSS-Regeln an
// svg. Diagramme (Netzplan, Sparkline, Handbuch-Grafik) haben eigene Maße und zählen nicht.
const STROKE_RE = /stroke-width\s*[=:]\s*\\?["']?\s*(\d+(?:\.\d+)?)/g;
const ICON_VIEWBOX = /viewBox\s*=\s*\\?["']0 0 24 24\\?["']/;
const strokeOff = (text) => [...text.matchAll(STROKE_RE)].filter((m) => Number(m[1]) !== 1.5).length;
function strokeWidthCount(s, r) {
  let n = 0;
  // data:-URIs (CSS background/mask, auch in JS/HTML), dekodiert
  for (const m of s.matchAll(/data:image\/svg\+xml[^)"'`]*(?:["'][^"'`)]*)*?\)/g)) {
    let txt = m[0];
    try { txt = decodeURIComponent(txt); } catch (_) { /* roh */ }
    if (ICON_VIEWBOX.test(txt.replace(/'/g, '"'))) n += strokeOff(txt);
  }
  if (/\.css$/.test(r)) {
    const css = s.replace(/url\([^)]*\)/g, "");
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/(?<![\w-])svg(?![\w-])/.test(m[1])) n += strokeOff(m[2]);
    return n;
  }
  // Inline-SVG in JS/HTML: öffnendes <svg …> mit 24er-viewBox samt Inhalt bis </svg>
  const re = /<svg(?=[\s>])/g;
  let m;
  while ((m = re.exec(s))) {
    const open = openTags(s.slice(m.index, m.index + 2500), "svg")[0] || "";
    if (!ICON_VIEWBOX.test(open)) continue;
    const close = s.indexOf("</svg>", m.index);
    const end = close < 0 || close - m.index > 4000 ? m.index + open.length : close;
    n += strokeOff(s.slice(m.index, end));
    re.lastIndex = Math.max(re.lastIndex, end);
  }
  return n;
}
const OLD_CLASS_NAMES = "dropzone|pw-field|icon-btn-sm|link-btn|text-button|ghost-link";
const OLD_CLASS = new RegExp(
  `\\.(?:${OLD_CLASS_NAMES})(?![\\w-])|class(?:Name)?\\s*=\\s*["'\`][^"'\`]*?(?<![\\w-])(?:${OLD_CLASS_NAMES})(?![\\w-])|classList\\.\\w+\\(\\s*["'](?:${OLD_CLASS_NAMES})["']`,
  "g"
);

// App-Kürzel in Text für Menschen (TX-07, Design-Welle 3): „Vertrag in tickets anlegen“, „Noch kein Monitor in
// status“. Gezählt nur im Inhalt von Zeichenketten bzw. im HTML-Text, klein geschriebenes Kürzel nach einer
// Präposition; Pfade („/api/status“), Bezeichner („in status.js“, „tickets.view“) und Code („key in status“)
// zählen nicht. Anzeigename über stack.appName(slug) bzw. appName(slug) aus @emha/stack-core/app-names.
const APP_SLUGS = "tickets|status|know|emergency|doku|customers|runbooks|lookup|pass|share|speak|convert|labels|go|sites|portal|settings|dashboard|profile";
const APP_KUERZEL = new RegExp(`(?<![\\w/.:#-])(?:[Ii]n|[Aa]us|[Nn]ach|[Üü]ber|[Ii]m|[Vv]on|[Zz]u|[Aa]n|[Bb]ei)[ \\u00a0]+(?:${APP_SLUGS})(?![\\w/#@-]|[.:][\\w/])`, "g");
// Auch das Kürzel in Klammern hinter einem Anzeigenamen („RMM (doku)“, „Monitoring (status)“, „Kunden (customers, tickets)“): ein
// Wort davor, Leerzeichen, Klammer auf, nur Kürzel (klein geschrieben, durch Komma/Schrägstrich getrennt), Klammer zu. Fließtext
// in Klammern („(go live)“) und Bezeichner („(status.js)“, „(tickets/api)“) bleiben unberührt (Live-Prüfung Welle 3).
const APP_KUERZEL_KLAMMER = new RegExp(`(?<=[\\p{L}\\d)])[ \\u00a0]\\((?:${APP_SLUGS})(?:[,/][ \\u00a0]?(?:${APP_SLUGS}))*\\)`, "gu");
// Ein Objekt-Schlüssel, der NUR aus „<Präposition> <Kürzel>“ besteht ({ "in status": … }, Meta-Schlüssel des Dienstvertrags in
// lookup), ist kein Text für Menschen. Ein Schlüssel mit mehr Wörtern ({ "Vertrag in tickets anlegen": … }) zählt weiter, und
// ein Wert („label: "in status"“, Ternär, Argument) ebenso: so versteckt sich kein echter Text als Schlüssel.
const KUERZEL_SCHLUESSEL = new RegExp(`^\\s*${APP_KUERZEL.source}\\s*$`);
function appKuerzelCount(text) {
  return count(text, APP_KUERZEL) + count(text, APP_KUERZEL_KLAMMER);
}
// Platzhalter tragen keine Bedeutung (AX-02): „leer = keine“ im Platzhalter ist weg, sobald man tippt. Aus
// ui-conventions.test.js (PLACEHOLDER_MEANING_ALLOWLIST) übernommen, damit die Apps je App senken.
// Schlussreview W3: auch „leer lassen …“ und der Platzhalter als Argument eines Bausteins derselben Datei, dessen
// Parameter „placeholder“ heißt (share: passwordFieldHtml("id", "Leer = kein Passwort")). Ein Argument, das der
// Baustein als Hinweis einsetzt, zählt nicht.
const LEER_MEANING = /^\s*["'`]\s*leer\s*(?:=|lassen\b)/i;
function placeholderMeaningCount(src) {
  let n = count(src, /placeholder\s*[=:]\s*\\?["'`][^"'`]*\bleer\s*(?:=|lassen\b)/gi);
  for (const def of src.matchAll(/function\s+(\w+)\s*\(([^)]*)\)/g)) {
    const idx = def[2].split(",").map((p) => p.trim().replace(/\s*=.*$/, "")).indexOf("placeholder");
    if (idx < 0) continue;
    for (const call of src.matchAll(new RegExp(`(?<![\\w.])${def[1]}\\s*\\(([^()]*)\\)`, "g"))) {
      if (call.index === def.index + def[0].indexOf(def[1])) continue; // die Definition selbst
      const arg = call[1].split(",")[idx];
      if (arg && LEER_MEANING.test(arg)) n++;
    }
  }
  return n;
}
// Kopf der Arbeitsfläche (DK-02, Playbook 1d): in Apps mit work-shell trägt jede Ansicht .view-header.page-head
// mit .page-crumbs. Gezählt in den Skripten, die die index.html der App lädt (und in ihr selbst), je
// class-Wert mit „view-header“: ohne „page-head“ oder ohne „page-crumbs“ in den folgenden 1500 Zeichen.
const CLASS_ATTR = /class(?:Name)?\s*=\s*\\?["'`]([^"'`]*)/g;
// Ein fester Kopf in der index.html mit id (tickets: #view-head) wird je Ansicht von einem Skript gefüllt — er
// zählt als richtig, wenn die Skripte der Seite den Pfad (.page-crumbs) bauen (crumbsByScript).
function workHeadCount(code, crumbsByScript) {
  let n = 0;
  for (const m of code.matchAll(CLASS_ATTR)) {
    const cls = m[1].split(/\s+/);
    if (!cls.includes("view-header")) continue;
    if (!cls.includes("page-head")) { n++; continue; }
    if (/page-crumbs/.test(code.slice(m.index, m.index + 1500))) continue;
    const tag = code.slice(code.lastIndexOf("<", m.index), code.indexOf(">", m.index) + 1);
    if (crumbsByScript && /\sid\s*=/.test(tag)) continue;
    n++;
  }
  return n;
}
let workShellFilesCache = null;
/** Dateien der Arbeitsflächen-Seiten: index.html jeder App, die shared/work-shell.js lädt, und ihre lokalen Skripte. */
function workShellFiles(sources) {
  if (workShellFilesCache && workShellFilesCache.sources === sources) return workShellFilesCache.files;
  const files = new Set();
  for (const [r, src] of sources) {
    if (!/^[\w-]+\/public\/index\.html$/.test(r) || !/\/shared\/work-shell\.js/.test(src)) continue;
    const app = appOf(r);
    files.add(r);
    for (const m of src.matchAll(/<script[^>]*\bsrc="\/(?!shared\/)([^"?]+)/g)) files.add(`${app}/public/${m[1]}`);
  }
  workShellFilesCache = { sources, files };
  return files;
}
function crumbsByScript(sources, app) {
  for (const f of workShellFiles(sources)) if (f.startsWith(`${app}/`) && f.endsWith(".js") && /page-crumbs/.test(sources.get(f) || "")) return true;
  return false;
}

// Werkzeug-Muster (WZ-02, Design-Welle 4, Playbook 7e): eine Werkzeug-App zeigt ihr Ergebnis in einem
// <section|div|article class="… tool-result …">. Gezählt wird je App (1 oder 0): sie ist ein Werkzeug — eine der
// Apps in WERKZEUG_APPS oder sonst eine, deren Markup `page-narrow` trägt, außer den benannten Nicht-Werkzeugen —
// und hat in keiner ihrer Dateien so ein Element. Ein Wort im Kommentar, im Text, in einem Selektor oder in einer
// Liste von Namen reicht nicht (nur das öffnende Tag mit class-Wert zählt, Kommentare sind entfernt). Wer
// `page-narrow` aus einer Werkzeug-App entfernt, kommt dadurch nicht davon (die Liste zählt unabhängig vom Markup).
const WERKZEUG_APPS = ["convert", "labels", "lookup", "pass", "share", "speak"];
// page-narrow ohne Eingabe → Ergebnis: Formular (profile), Verwaltungsliste (sites-admin), Fehlerseite (dashboard 404,
// packages/stack-core: sendNotFoundPage), Endkunden-Seiten mit Anzeige statt Eingabe (status: öffentliche Statusseite;
// portal: Kundenportal).
const KEIN_WERKZEUG = new Set(["profile", "sites-admin", "dashboard", "packages", "status", "portal"]);
const RESULT_TAG = /class(?:Name)?\s*=\s*\\?["'`][^"'`]*(?<![\w-])tool-result(?![\w-])/;
const hasResultMarkup = (code) => openTags(code, "section|div|article").some((t) => RESULT_TAG.test(t));
// Kopf des Ergebnisses (Playbook 7e Punkt 8, Hinweis des Zählers: „mit .tool-result-head“): ein leeres <div class="tool-result">
// erfüllt den Zähler nicht. Der Kopf darf in einer anderen Datei oder per Skript entstehen (lookup/share bauen ihn dynamisch),
// also je App geprüft. Den Körper (.tool-result-body) verlangt die Prüfung bewusst NICHT: lookup setzt seine Ergebnis-Karten
// selbst in die Sektion (Fehlalarm), und ein Körper ohne Kopf wäre kein Ergebnis im Sinn des Musters.
const classToken = (token) => new RegExp(`class(?:Name)?\\s*=\\s*\\\\?["'\`][^"'\`]*(?<![\\w-])${token}(?![\\w-])|className\\s*=\\s*["'\`]${token}["'\`]|classList\\.add\\(\\s*["']${token}["']`);
const RESULT_HEAD = classToken("tool-result-head");
const NARROW_MARKUP = /class(?:Name)?\s*=\s*\\?["'`][^"'`]*(?<![\w-])page-narrow(?![\w-])|classList\.\w+\(\s*["']page-narrow["']/;
let werkzeugCache = null;
function werkzeugOhneErgebnisApps(sources) {
  if (werkzeugCache && werkzeugCache.sources === sources) return werkzeugCache.apps;
  const info = new Map(); // app → { narrow, result, file }
  for (const [r, raw] of sources) {
    if (isShared(r) || /(^|\/)seed-demo[\w-]*\.js$/.test(r)) continue;
    const app = appOf(r);
    const e = info.get(app) || { narrow: false, result: false, head: false, file: r };
    const code = stripComments(raw, r);
    if (!e.narrow && NARROW_MARKUP.test(code)) e.narrow = true;
    if (!e.result && hasResultMarkup(code)) e.result = true;
    if (!e.head && RESULT_HEAD.test(code)) e.head = true;
    const pub = (f) => (/^[\w-]+\/public\//.test(f) ? 0 : 1);
    if (pub(r) < pub(e.file) || (pub(r) === pub(e.file) && r < e.file)) e.file = r;
    info.set(app, e);
  }
  const apps = new Map();
  for (const [app, e] of info) {
    const werkzeug = WERKZEUG_APPS.includes(app) || (e.narrow && !KEIN_WERKZEUG.has(app));
    if (werkzeug && !(e.result && e.head)) apps.set(app, e.file);
  }
  werkzeugCache = { sources, apps };
  return apps;
}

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
    count: (s, r) => {
      if (isCatalog(r)) return 0;
      if (/\.m?js$/.test(r)) return fehlerNackt(s);
      if (/\.html$/.test(r)) return count(s, />\s*Fehler\.?\s*</g);
      return 0;
    },
    probe: { ext: /\.js$/, add: '\nthrow new Error("Fehler");\n' },
  },
  ladetext: {
    hinweis: "Ladewort aus stackText.LOADING („Lädt …“) bzw. stackText.loading(el), nicht abgeschrieben",
    count: (s, r) =>
      r === "shared/dialog.js" || isCatalog(r)
        ? 0
        : ladetextCount(s.split("\n").filter((l) => !/\bLOADING\b/.test(l)).join("\n")),
    probe: { ext: /\.js$/, add: '\nel.textContent = "Lädt...";\n' },
  },
  "zustand-alt": {
    hinweis: "Zustandsleiter .st-ok/-warn/-crit/-off/-none statt alter Namen (Playbook 5)",
    count: (s, r) => (r === "shared/tokens.css" || isCatalog(r) ? 0 : oldStateCount(s)),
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
    // .feed-group (Verlauf/Feed, tokens.css) ist die Fold-Variante für Gruppen in einer Ereignisliste: eigener
    // Kopf mit Zeichen + Wort, Aufklappwinkel und Einrückung – zählt wie .fold.
    hinweis: "<details class=\"fold\"> oder .fold.is-plain, in Feeds .feed-group (Playbook 2)",
    count: (s) => openTags(s, "details").filter((t) => !/class\s*=\s*\\?["'`][^"'`]*(?<![\w-])(fold|feed-group)(?![\w-])/.test(t)).length,
    probe: { ext: /\.(js|html)$/, add: "\n<details><summary>Mehr</summary></details>\n" },
  },
  "stroke-width": {
    hinweis: "Zeichen aus stackIcon() — ein Strich 1.5 (stackIcon.STROKE)",
    count: (s, r) => strokeWidthCount(s, r),
    probe: { ext: /\.(js|html)$/, add: '\n<svg viewBox="0 0 24 24"><path stroke-width="2" d="M0 0"/></svg>\n' },
  },
  fehlerzeichen: {
    hinweis: "ein Fehlerzeichen „✕“ (nie „✗“/„✘“); offene Punkte „○ offen“ in --muted, erfüllte „✓“ (Playbook 1c/5)",
    count: (s, r) => (isCatalog(r) ? 0 : count(s, /[\u2717\u2718]/g)),
    probe: { ext: /\.js$/, add: '\nel.textContent = "\u2717 fehlt";\n' },
  },
  "app-kuerzel": {
    hinweis: "Anzeigename statt Kürzel („in Service Desk“ statt „in tickets“): stack.appName(slug) bzw. appName() aus @emha/stack-core/app-names",
    // seed-demo*.js sind Kommandozeilen-Werkzeuge für den Betrieb, kein Text der Oberfläche.
    count: (s, r, raw) => (isCatalog(r) || /(^|\/)seed-demo[\w-]*\.js$/.test(r) ? 0 : appKuerzelCount(humanText(raw, r))),
    probe: { ext: /\.js$/, add: '\nel.textContent = "Vertrag in tickets anlegen";\n' },
  },
  "platzhalter-bedeutung": {
    hinweis: "Bedeutung als <span class=\"hint\" id=\"…-hint\"> mit aria-describedby, im Platzhalter höchstens ein Beispiel (AX-02)",
    count: (s, r) => (isCatalog(r) || !/\.(js|html)$/.test(r) ? 0 : placeholderMeaningCount(s)),
    probe: { ext: /\.(js|html)$/, add: '\n<input placeholder="leer = alle">\n' },
  },
  "werkzeug-ohne-ergebnis": {
    hinweis: "Werkzeug-App ohne Ergebnisbereich: Ergebnis in <section class=\"tool-result\"> mit .tool-result-head (Kopieren/Herunterladen rechts), Playbook 7e (WZ-02)",
    count: (s, r, raw, sources) => (sources && werkzeugOhneErgebnisApps(sources).get(appOf(r)) === r ? 1 : 0),
    probe: { ext: /^know\/public\/[\w.-]+\.(js|html)$/, add: '\n<main class="page-narrow"><div class="card"></div></main>\n' },
  },
  "kopf-arbeitsflaeche": {
    hinweis: "in Apps mit work-shell: jede Ansicht .view-header.page-head mit nav.page-crumbs (Playbook 1d, DK-02)",
    count: (s, r, raw, sources) => (sources && workShellFiles(sources).has(r) ? workHeadCount(s, /\.html$/.test(r) && crumbsByScript(sources, appOf(r))) : 0),
    probe: { ext: /^(doku|tickets)\/public\/app\.js$/, add: '\nconst h = `<div class="view-header"><h1>X</h1></div>`;\n' },
  },
};

/** Zählstand je App: { app: { check: n } } plus Fundstellen je Datei. */
function countAll(sources) {
  const perApp = {};
  const perFile = {};
  for (const [r, raw] of sources) {
    const s = stripComments(raw, r);
    for (const [name, chk] of Object.entries(CHECKS)) {
      const n = chk.count(s, r, raw, sources);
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

module.exports = { werkzeugOhneErgebnisApps, WERKZEUG_APPS, scanJs, humanText, appKuerzelCount, placeholderMeaningCount, workHeadCount, workShellFiles, splitSelectors, ladetextCount, ROOT, FIXTURES, CHECKS, loadSources, countAll, loadFixtures, compare, katalogBefund, rawElementRules, openTags, stripComments, fehlerNackt, oldStateCount, strokeWidthCount };
