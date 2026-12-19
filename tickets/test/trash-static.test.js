// Papierkorb für Tickets (Design-Welle 5): ein gelöschtes Ticket (tickets.deleted_at gesetzt) darf in
// KEINER Liste, keinem Zähler, keiner Suche, keinem Bericht, keinem Hintergrundlauf und keiner Antwort an
// andere Apps mehr auftauchen. Zur Laufzeit prüft das test/ticket-trash.test.js an den wichtigen Wegen;
// dieser Quelltext-Abgleich findet auch die Wege, die kein Test durchläuft:
//
// JEDE SQL-Zeichenkette in server.js, lib/*.js und seed-demo.js, die aus `tickets` liest (FROM/JOIN
// tickets), nennt entweder `deleted_at` (filtert den Papierkorb) oder trägt den SQL-Kommentar
// `/* mit Papierkorb: <Grund> */` (liest bewusst auch Gelöschtes, z. B. nach der Pfadprüfung in
// server.js, beim Nummernzähler oder beim endgültigen Löschen). Eine neue Abfrage ohne beides wird rot.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const FILES = ["server.js", "seed-demo.js", ...fs.readdirSync(path.join(ROOT, "lib")).filter((f) => f.endsWith(".js")).map((f) => `lib/${f}`)];

// Zeichenketten und Template-Literale einer Quelldatei als [start, ende) — Kommentare und reguläre
// Ausdrücke werden übersprungen. Ein Template-Literal gilt mitsamt seinen ${…}-Ausdrücken (auch
// eingebetteten Templates) als EIN Bereich: die SQL-Abfrage als Ganzes.
function literalRanges(src) {
  const ranges = [];
  const n = src.length;
  function skipString(q, at) {
    let j = at + 1;
    while (j < n && src[j] !== q) { if (src[j] === "\\") j += 1; j += 1; }
    return j + 1;
  }
  function skipRegex(at) {
    let j = at + 1;
    let cls = false;
    while (j < n) {
      const c = src[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "[") cls = true;
      else if (c === "]") cls = false;
      else if (c === "/" && !cls) break;
      else if (c === "\n") return at + 1; // doch kein Ausdruck (Division)
      j += 1;
    }
    j += 1;
    while (j < n && /[a-z]/i.test(src[j])) j += 1;
    return j;
  }
  // Template ab dem Backtick bei `at`; liefert das Ende (hinter dem schließenden Backtick).
  function skipTemplate(at) {
    let j = at + 1;
    while (j < n) {
      const c = src[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "`") return j + 1;
      if (c === "$" && src[j + 1] === "{") { j = scan(j + 2, true); continue; }
      j += 1;
    }
    return j;
  }
  // Code ab `at`; inExpr: Ausdruck in ${…}, endet hinter der passenden schließenden Klammer.
  function scan(at, inExpr) {
    let i = at;
    let depth = 1;
    let lastSig = "";
    while (i < n) {
      const c = src[i];
      if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i += 1; continue; }
      if (c === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
      if (c === "'" || c === '"') { const e = skipString(c, i); if (!inExpr) ranges.push([i, e]); i = e; lastSig = "x"; continue; }
      if (c === "`") { const e = skipTemplate(i); if (!inExpr) ranges.push([i, e]); i = e; lastSig = "x"; continue; }
      if (c === "/" && (lastSig === "" || /[(,=:[!&|?{};+\-*%<>~^]$/.test(lastSig) || /^(return|typeof|case|in|of)$/.test(lastSig))) {
        i = skipRegex(i);
        lastSig = "x";
        continue;
      }
      if (inExpr && c === "{") depth += 1;
      if (inExpr && c === "}") { depth -= 1; if (depth === 0) return i + 1; }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < n && /[\w$]/.test(src[j])) j += 1;
        lastSig = src.slice(i, j);
        i = j;
        continue;
      }
      if (!/\s/.test(c)) lastSig = c;
      i += 1;
    }
    return i;
  }
  scan(0, false);
  return ranges;
}

const READS = /\b(FROM|JOIN)\s+tickets\b(?!_)/i;

function offenders() {
  const bad = [];
  let seen = 0;
  for (const rel of FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const [a, b] of literalRanges(src)) {
      const text = src.slice(a, b);
      if (!READS.test(text)) continue;
      seen += 1;
      if (/deleted_at/.test(text) || /\/\*\s*mit Papierkorb:/.test(text)) continue;
      const line = src.slice(0, a).split("\n").length;
      bad.push(`${rel}:${line} ${text.replace(/\s+/g, " ").slice(0, 140)}`);
    }
  }
  return { bad, seen };
}

test("Quelltext: jede Abfrage auf tickets blendet den Papierkorb aus oder sagt, warum nicht", () => {
  const { bad, seen } = offenders();
  assert.ok(seen > 150, `zu wenige Abfragen gefunden (${seen}) — Abgleich kaputt?`);
  assert.deepEqual(bad, [], `Abfragen ohne Papierkorb-Filter (deleted_at) und ohne /* mit Papierkorb: … */:\n  ${bad.join("\n  ")}`);
});

test("Abgleich erkennt Zeichenketten, Templates mit Ausdrücken und überspringt Kommentare und Regex", () => {
  const src = [
    "// FROM tickets im Kommentar zählt nicht",
    "const re = /FROM tickets'/;",
    "const lit = (x) => `'${String(x).replace(/'/g, \"''\")}'`;",
    "const a = db.prepare(`SELECT * FROM tickets t WHERE ${x ? `t.a = '${y}'` : \"1\"} AND t.deleted_at IS NULL`);",
    "const b = \"SELECT id FROM tickets WHERE id = ?\";",
    "const c = 'SELECT 1 FROM tickets /* mit Papierkorb: Test */ WHERE id = ?';",
  ].join("\n");
  const found = literalRanges(src).map(([a, b]) => src.slice(a, b)).filter((t) => READS.test(t));
  assert.equal(found.length, 3);
  assert.match(found[0], /deleted_at/);
  assert.match(found[1], /^"SELECT id FROM tickets WHERE id = \?"$/);
  assert.match(found[2], /mit Papierkorb/);
});

module.exports = { literalRanges, offenders };
