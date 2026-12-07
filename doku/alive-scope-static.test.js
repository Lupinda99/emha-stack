// Statischer Test (Rechte je Kunde, Spec 4.1, Paket P2): jeder Aufruf von alive(…)/aliveOrGlobal(…)
// in den RMM-Dateien nennt den Kundenkreis als zweites Argument (req.scope bzw. scopeOf(req), oder
// ausdrücklich SYSTEM für Hintergrundläufe). alive() wirft zusätzlich zur Laufzeit ohne Kreis — der
// Test hier findet den Fehler aber schon, wenn die Abfrage in keinem Test durchlaufen wird.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { alive, aliveOrGlobal } = require("./lib/alive-customer");
const { SYSTEM } = require("@emha/stack-core/stack-scope");

const ROOT = __dirname;

// Dateien des Pakets P2 (ohne Tests). rmm-api.js gehört zur späteren Welle (öffentliche API).
function packageFiles() {
  const out = [path.join(ROOT, "lib", "alive-customer.js"), path.join(ROOT, "incident-routes.js"), path.join(ROOT, "hold-routes.js")];
  for (const f of fs.readdirSync(path.join(ROOT, "rmm"))) {
    if (f.endsWith(".js") && !f.endsWith(".test.js")) out.push(path.join(ROOT, "rmm", f));
  }
  for (const f of fs.readdirSync(path.join(ROOT, "lib"))) {
    if (!f.endsWith(".js") || f.endsWith(".test.js") || f === "rmm-api.js") continue;
    if (/^(rmm-|health-score-|compliance-)/.test(f)) out.push(path.join(ROOT, "lib", f));
  }
  return out;
}

// Argumente eines Aufrufs ab der öffnenden Klammer: Zahl der Argumente auf oberster Ebene (Klammern,
// Strings und Template-Literale werden übersprungen).
function argCount(src, open) {
  let depth = 0;
  let args = 0;
  let sawToken = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === "\\") i++;
      sawToken = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") { depth++; if (depth > 1) sawToken = true; continue; }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return sawToken ? args + 1 : 0;
      continue;
    }
    if (depth === 1 && ch === ",") { args++; continue; }
    if (!/\s/.test(ch)) sawToken = true;
  }
  return -1;
}

function calls(src) {
  const found = [];
  const re = /(?<![\w.$])(alive|aliveOrGlobal)\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    const before = src.slice(Math.max(0, m.index - 9), m.index);
    if (/function\s*$/.test(before)) continue; // Definition
    const line = src.slice(0, m.index).split("\n").length;
    found.push({ fn: m[1], line, args: argCount(src, m.index + m[0].length - 1) });
  }
  return found;
}

test("argCount zählt Argumente auf oberster Ebene", () => {
  const n = (s) => argCount(s, s.indexOf("("));
  assert.equal(n('alive("a.customer_id")'), 1);
  assert.equal(n('alive("a.customer_id", sc)'), 2);
  assert.equal(n('alive(`${x}.customer_id`, scopeOf(req))'), 2);
  assert.equal(n('alive("a, b")'), 1);
  assert.equal(n("alive()"), 0);
});

test("RMM-Dateien: kein alive()/aliveOrGlobal() ohne Kundenkreis", () => {
  const bad = [];
  let total = 0;
  for (const file of packageFiles()) {
    const src = fs.readFileSync(file, "utf8");
    for (const c of calls(src)) {
      total++;
      if (c.args < 2) bad.push(`${path.relative(ROOT, file)}:${c.line} ${c.fn}() mit ${c.args} Argument(en)`);
    }
  }
  assert.ok(total > 20, `zu wenige Aufrufe gefunden (${total}) — Suche kaputt?`);
  assert.deepEqual(bad, []);
});

test("alive()/aliveOrGlobal() werfen ohne Kundenkreis, SYSTEM lässt den Text unverändert", () => {
  assert.throws(() => alive("a.customer_id"), /Kundenkreis fehlt/);
  assert.throws(() => aliveOrGlobal("a.customer_id"), /Kundenkreis fehlt/);
  assert.throws(() => alive("a.customer_id", {}), /Kundenkreis fehlt/);
  assert.equal(alive("a.customer_id", SYSTEM), "a.customer_id IN (SELECT id FROM customers WHERE deleted_at IS NULL)");
  assert.equal(aliveOrGlobal("a.customer_id", SYSTEM), "(a.customer_id IS NULL OR a.customer_id IN (SELECT id FROM customers WHERE deleted_at IS NULL))");
});
