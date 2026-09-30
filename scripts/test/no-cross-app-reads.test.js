"use strict";
// App-Tests laufen in der CI im Container ihrer App (nur deren Verzeichnis unter /app). Ein Test, der
// ../shared oder eine andere App liest, ist lokal grün und bricht erst beim Push (2026-09-30 viermal
// passiert). Solche Prüfungen gehören hierher nach scripts/test – oder der Test überspringt sich
// sichtbar, wenn die Datei fehlt (fs.existsSync + { skip }), wie client-copies.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const SKIP = new Set(["node_modules", ".git", "scripts", "agent", "docs"]);

function testFiles(dir, depth = 0, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 3) testFiles(p, depth + 1, out);
    else if (e.isFile() && e.name.endsWith(".test.js")) out.push(p);
  }
  return out;
}

test("App-Tests lesen keine Dateien außerhalb ihrer App (../shared, ../<andere App>)", () => {
  const bad = [];
  for (const f of testFiles(ROOT)) {
    const rel = path.relative(ROOT, f).split(path.sep);
    const appDepth = rel.length - 1; // Verzeichnisebenen zwischen Repo-Wurzel und Datei
    const src = fs.readFileSync(f, "utf8");
    if (/existsSync/.test(src)) continue; // überspringt sich selbst, wenn die fremde Datei fehlt
    // path.join(__dirname, "..", "..", …) mit mehr ".." als die Datei tief in ihrer App liegt
    for (const m of src.matchAll(/path\.(?:join|resolve)\(\s*__dirname((?:\s*,\s*["']\.\.["'])+)/g)) {
      const ups = (m[1].match(/\.\./g) || []).length;
      if (ups >= appDepth) bad.push(`${rel.join("/")}: ${m[0]}`);
    }
    if (/["'`](?:\.\.\/)+shared\//.test(src)) bad.push(`${rel.join("/")}: ../shared`);
  }
  assert.deepEqual(bad, [], "Gehört nach scripts/test:\n" + bad.join("\n"));
});
