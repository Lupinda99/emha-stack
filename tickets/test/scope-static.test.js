// Kundenkreis (Spec 2026-12-07, 4.2): die Bausteine aus lib/visibility.js verlangen den Kundenkreis
// als Pflichtargument (req.scope oder ausdrücklich SYSTEM). Zur Laufzeit wirft requireScope; dieser
// Quelltext-Abgleich findet Aufrufe ohne das Argument auch auf Wegen, die kein Test durchläuft.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const FILES = ["server.js", ...fs.readdirSync(path.join(ROOT, "lib")).filter((f) => f.endsWith(".js")).map((f) => `lib/${f}`)];
// Name → Zahl der Argumente, deren letztes der Kundenkreis ist.
const NEEDS = { activeCustomerSql: 2, andActiveCustomer: 2, guardCustomer: 4 };

// Argumente eines Aufrufs ab der öffnenden Klammer; Strings, Template-Literale und Klammern zählen mit.
function argsAt(src, open) {
  const args = [];
  let depth = 0;
  let cur = "";
  let quote = null;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === "\\") { cur += src[i + 1] || ""; i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; cur += c; continue; }
    if ("([{".includes(c)) { depth += 1; if (depth === 1) continue; }
    if (")]}".includes(c)) {
      depth -= 1;
      if (depth === 0) { if (cur.trim()) args.push(cur.trim()); return args; }
    }
    if (c === "," && depth === 1) { args.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  return null;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p) => p + " ".repeat(m.length - p.length));
}

test("Quelltext: activeCustomerSql, andActiveCustomer und guardCustomer nie ohne Kundenkreis", () => {
  const bad = [];
  let seen = 0;
  for (const rel of FILES) {
    const src = stripComments(fs.readFileSync(path.join(ROOT, rel), "utf8"));
    for (const [name, n] of Object.entries(NEEDS)) {
      const re = new RegExp(`\\b${name}\\s*\\(`, "g");
      let m;
      while ((m = re.exec(src))) {
        const before = src.slice(Math.max(0, m.index - 9), m.index);
        if (/function\s*$/.test(before)) continue; // Definition
        const args = argsAt(src, m.index + m[0].length - 1);
        seen += 1;
        const line = src.slice(0, m.index).split("\n").length;
        if (!args || args.length !== n || !args[n - 1] || args[n - 1] === "undefined" || args[n - 1] === "null") {
          bad.push(`${rel}:${line} ${name}(${(args || []).join(", ")})`);
        }
      }
    }
  }
  assert.ok(seen > 80, `zu wenige Aufrufe gefunden (${seen}) — Abgleich kaputt?`);
  assert.deepEqual(bad, [], `Aufrufe ohne Kundenkreis:\n  ${bad.join("\n  ")}`);
});

test("Quelltext: Riegel ist eingebaut und die scope-map hat keine Klasse außerhalb des Katalogs", () => {
  const server = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  assert.match(server, /app\.use\(app\.scopeGuard\)/);
  assert.match(server, /app\.use\(scopes\.errorHandler\(\)\)/);
  const map = require("../lib/scope-map")({ prepare: () => ({ get: () => undefined }) });
  const classes = new Set(["kunde", "liste", "global", "persoenlich", "nur-unbeschraenkt", "intern", "oeffentlich"]);
  for (const r of map) assert.ok(classes.has(r.class), `unbekannte Klasse ${r.class} bei ${r.path}`);
});
