// Paket secret-hygiene (2026-10-01): Repo-Wächter gegen Geheimnisse im Log.
//   1. Kein console.log/info/warn/error/debug/trace(…) mit einer Variablen oder Eigenschaft, deren
//      Name ein Geheimnis bezeichnet: …_SECRET, …_KEY, …_PASS, …_PASSWORD, …_TOKEN (auch klein,
//      auch camelCase wie apiKey / internalSecret / accessToken, auch secret/token/password allein).
//      Funktionsaufrufe (maskToken(x)) und `.length` zählen nicht.
//   2. Kein JSON.stringify(process.env) / util.inspect(process.env) und kein ganzes process.env in
//      einem console-Aufruf.
// Geprüft wird Server-Code (alle .js/.mjs/.cjs außer node_modules, Tests, public/, shared/).
// Zeichenketten, Template-Text und Kommentare zählen nicht — nur Code (auch ${…} in Templates).
// Bewusste Ausnahme (z. B. ein Boolean namens hasToken): Kommentar `log-scrub: ok <Grund>` in der
// Zeile des Aufrufs oder direkt darüber. Laufzeit-Schutz zusätzlich: lib/log-scrub.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".git", ".claude", "public", "test", "tests", "__tests__", "fixtures"]);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (dir === root && e.name === "shared") continue; // Browser-Bausteine
      walk(p, out);
    } else if (/\.(c|m)?js$/.test(e.name) && !/\.test\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

// Ersetzt Kommentare, Zeichenketten-, Template- und Regex-Inhalte durch Leerzeichen (Zeilenumbrüche
// bleiben, Positionen bleiben gleich). ${…} in Templates bleibt Code.
function maskSource(src) {
  const out = src.split("");
  const blank = (i) => { if (out[i] !== "\n" && out[i] !== "\r") out[i] = " "; };
  let i = 0;
  const stack = []; // offene ${ … } in Templates: Klammertiefe beim Eintritt
  let braceDepth = 0;
  let lastSig = ""; // letztes bedeutsames Code-Zeichen (für Regex-Erkennung)
  let lastWord = "";
  const n = src.length;
  function skipString(q) {
    i++; // öffnendes Anführungszeichen bleibt stehen
    while (i < n) {
      const ch = src[i];
      if (ch === "\\") { blank(i); blank(i + 1); i += 2; continue; }
      if (ch === q || ch === "\n") break; // Ende (oder unbeendet am Zeilenende)
      blank(i);
      i++;
    }
    i++;
  }
  function skipTemplateText() {
    // i steht hinter ` oder hinter } eines ${…}
    while (i < n) {
      const c = src[i];
      if (c === "\\") { blank(i); blank(i + 1); i += 2; continue; }
      if (c === "`") { i++; return "end"; }
      if (c === "$" && src[i + 1] === "{") { i += 2; return "expr"; }
      blank(i);
      i++;
    }
    return "end";
  }
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") { blank(i); i++; }
      continue;
    }
    if (c === "/" && d === "*") {
      blank(i); blank(i + 1); i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { blank(i); i++; }
      blank(i); blank(i + 1); i += 2;
      continue;
    }
    if (c === '"' || c === "'") { skipString(c); lastSig = "s"; continue; }
    if (c === "`") {
      i++;
      if (skipTemplateText() === "expr") { stack.push(braceDepth); braceDepth++; lastSig = "{"; }
      else lastSig = "s";
      continue;
    }
    if (c === "/") {
      const regexAllowed = !lastSig || "(,=:[!&|?{};+-*%<>~^".includes(lastSig) || ["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new"].includes(lastWord);
      if (regexAllowed) {
        blank(i); i++;
        let inClass = false;
        while (i < n && src[i] !== "\n") {
          if (src[i] === "\\") { blank(i); i++; blank(i); i++; continue; }
          if (src[i] === "[") inClass = true;
          else if (src[i] === "]") inClass = false;
          else if (src[i] === "/" && !inClass) break;
          blank(i); i++;
        }
        blank(i); i++;
        lastSig = "s";
        continue;
      }
    }
    if (c === "{") braceDepth++;
    if (c === "}") {
      braceDepth--;
      if (stack.length && stack[stack.length - 1] === braceDepth) {
        stack.pop();
        i++;
        if (skipTemplateText() === "expr") { stack.push(braceDepth); braceDepth++; lastSig = "{"; }
        else lastSig = "s";
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      lastWord = src.slice(i, j);
      lastSig = "w";
      i = j;
      continue;
    }
    if (!/\s/.test(c)) { lastSig = c; lastWord = ""; }
    i++;
  }
  return out.join("");
}

const SECRET_IDENT = [
  /(^|_)(secret|key|keys|pass|password|token)$/i, // FOO_SECRET, api_key, token, PASS
  /[a-z0-9](Secret|Key|Keys|Pass|Password|Token)$/, // apiKey, internalSecret, accessToken
  /password$/i, // PGPASSWORD, dbpassword
];
const isSecretIdent = (name) => SECRET_IDENT.some((re) => re.test(name));

function lineOf(src, index) {
  let line = 1;
  for (let k = 0; k < index; k++) if (src.charCodeAt(k) === 10) line++;
  return line;
}

// Befunde einer Quelldatei: [{ line, reason }]
function findings(src) {
  const masked = maskSource(src);
  const lines = src.split("\n");
  const exempt = (from, to) => {
    for (let l = Math.max(1, from - 1); l <= to; l++) if (/log-scrub:\s*ok\b/.test(lines[l - 1] || "")) return true;
    return false;
  };
  const out = [];
  const callRe = /\bconsole\s*\.\s*(log|info|warn|error|debug|trace)\s*\(/g;
  let m;
  while ((m = callRe.exec(masked))) {
    const start = m.index + m[0].length;
    let depth = 1;
    let k = start;
    for (; k < masked.length && depth > 0; k++) {
      if (masked[k] === "(") depth++;
      else if (masked[k] === ")") depth--;
    }
    const args = masked.slice(start, k - 1);
    const fromLine = lineOf(src, m.index);
    const toLine = lineOf(src, k);
    if (exempt(fromLine, toLine)) continue;
    const identRe = /(?<![\w$])[A-Za-z_$][\w$]*/g;
    let id;
    while ((id = identRe.exec(args))) {
      const name = id[0];
      if (!isSecretIdent(name)) continue;
      const after = args.slice(id.index + name.length);
      const before = args.slice(0, id.index);
      if (/^\s*\(/.test(after)) continue; // Funktionsaufruf maskToken(x)
      if (/^\s*\??\.\s*length\b/.test(after)) continue; // nur die Länge
      if (/^\s*:/.test(after) && /[{,]\s*$/.test(before)) continue; // Objekt-Schlüssel { token: … }
      out.push({ line: lineOf(src, start + id.index), reason: `console.${m[1]}(… ${name} …)` });
    }
    if (/\bprocess\s*\.\s*env\b(?!\s*(\.|\[|\?\.))/.test(args)) out.push({ line: fromLine, reason: `console.${m[1]}(process.env)` });
  }
  const dumpRe = /\b(JSON\s*\.\s*stringify|inspect)\s*\(\s*process\s*\.\s*env\s*[,)]/g;
  while ((m = dumpRe.exec(masked))) {
    const line = lineOf(src, m.index);
    if (!exempt(line, line)) out.push({ line, reason: `${m[1].replace(/\s+/g, "")}(process.env)` });
  }
  return out;
}

test("Wächter erkennt die verbotenen Muster (Selbsttest)", () => {
  const bad = [
    "console.log(process.env.CUSTOMERS_INTERNAL_SECRET);",
    "console.error('Fehler', apiKey);",
    "console.warn(`Token: ${token}`);",
    "console.log(\n  'mehrzeilig',\n  cfg.smtpPassword\n);",
    "console.info(PGPASSWORD)",
    "console.log(process.env)",
    "const s = JSON.stringify(process.env);",
    "logger.debug(util.inspect(process.env, { depth: 0 }))",
    "console.log(`a ${`b ${internal_secret}`}`)",
  ];
  for (const src of bad) assert.ok(findings(src).length >= 1, `nicht erkannt: ${src}`);
  const good = [
    "console.log('TICKETS_WEBHOOK_KEY fehlt in der Konfiguration');",
    "console.warn(`${keyVar(app)} fehlt`);",
    "console.log(`Schlüssel: ${token.length} Zeichen`);",
    "console.error(maskSecret(value));",
    "console.log({ token: '[entfernt]' });",
    "// console.log(secret)\n",
    "/* console.log(apiKey) */",
    "console.log(process.env.DOMAIN, process.env.PORT);",
    "console.log(hasToken); // log-scrub: ok Boolean",
    "const re = /console.log(secret)/; console.log(re.source.length)",
    "console.log(monkey, compass, keyboard)",
  ];
  for (const src of good) assert.deepEqual(findings(src), [], `Fehlalarm: ${src}`);
});

test("kein Geheimnis in console-Aufrufen, kein process.env-Dump im Server-Code", () => {
  const hits = [];
  for (const file of walk(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const src = fs.readFileSync(file, "utf8");
    if (!/console|process\.env/.test(src)) continue;
    for (const f of findings(src)) hits.push(`${rel}:${f.line} ${f.reason}`);
  }
  assert.deepEqual(hits, [], "Geheimnis nicht loggen (oder begründet mit `log-scrub: ok <Grund>` markieren)");
});
