// CI-Reste (Qualitätspaket sd-qualitaet): Ein doku-Test, der über freshDb() eine Wegwerf-Datenbank
// braucht, läuft nur mit TEST_DB=1. Der Lauf „doku: node --test" in scripts/ci.sh hat die
// Datenbank nicht — dort überspringen sich solche Tests still. Wirklich laufen sie nur im Schritt
// „doku: API-Tests gegen Wegwerf-Datenbank". Stand eine Datei dort nicht in der Liste, blieb ein
// roter Test monatelang unbemerkt (demo-customers-db, device-page-db, rmm-admin-db, agent27).
// Dieser Wächter bricht die CI, sobald eine neue DB-Testdatei in der Liste vergessen wird.
//
// Regeln (siehe Kommentar im ci.sh-Schritt):
//   1. jede doku-Testdatei mit freshDb() steht in der Liste hinter `stack-doku node --test`;
//   2. liegt sie im Hauptordner von doku/, wird sie zusätzlich per -v eingehängt (das Image
//      enthält nur lib/ und die Laufzeitdateien, keine Tests im Hauptordner);
//   3. alles Gelistete und alles Eingehängte gibt es als Datei, und was eingehängt ist, läuft auch.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const dokuDir = path.join(root, "doku");
const ci = fs.readFileSync(path.join(root, "scripts", "ci.sh"), "utf8");

function testFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) testFiles(full, out);
    else if (entry.name.endsWith(".test.js")) out.push(path.relative(dokuDir, full).split(path.sep).join("/"));
  }
  return out;
}

// Die Liste der Testdateien hinter `stack-doku node --test` (eine lange Zeile, gegebenenfalls mit \ fortgesetzt).
function listedTests() {
  const lines = ci.split("\n");
  const at = lines.findIndex((l) => /stack-doku node --test\b/.test(l));
  assert.ok(at >= 0, "ci.sh: Zeile mit `stack-doku node --test` nicht gefunden");
  let text = lines[at];
  for (let i = at; /\\\s*$/.test(lines[i]) && i + 1 < lines.length; i += 1) text += ` ${lines[i + 1]}`;
  return new Set(text.replace(/\\\s*$/gm, " ").split(/\s+/).filter((t) => t.endsWith(".test.js")));
}
const mountedTests = () => new Set([...ci.matchAll(/doku\/([\w./-]+\.test\.js):\/app\/[\w./-]+\.test\.js:ro/g)].map((m) => m[1]));

const dbTests = testFiles(dokuDir).filter((f) => /\bfreshDb\s*\(/.test(fs.readFileSync(path.join(dokuDir, f), "utf8"))).sort();

test("es gibt doku-DB-Tests (sonst prüft dieser Wächter nichts)", () => {
  assert.ok(dbTests.length >= 40, `nur ${dbTests.length} Dateien mit freshDb() gefunden`);
});

test("jeder doku-Test mit freshDb() steht in der Liste der DB-Tests in scripts/ci.sh", () => {
  const listed = listedTests();
  const missing = dbTests.filter((f) => !listed.has(f));
  assert.deepEqual(missing, [], `fehlen in scripts/ci.sh (Schritt „doku: API-Tests gegen Wegwerf-Datenbank"): ${missing.join(", ")}`);
});

test("DB-Tests im Hauptordner von doku/ sind zusätzlich per -v eingehängt (das Image enthält sie nicht)", () => {
  const mounted = mountedTests();
  const missing = dbTests.filter((f) => !f.includes("/") && !mounted.has(f));
  assert.deepEqual(missing, [], `ohne -v-Einhängung in scripts/ci.sh: ${missing.join(", ")}`);
});

test("alles Gelistete und Eingehängte gibt es, und was eingehängt ist, wird auch ausgeführt", () => {
  const listed = listedTests();
  const mounted = mountedTests();
  for (const f of listed) assert.ok(fs.existsSync(path.join(dokuDir, f)), `in der Liste, aber ohne Datei: ${f}`);
  for (const f of mounted) {
    assert.ok(fs.existsSync(path.join(dokuDir, f)), `eingehängt, aber ohne Datei: ${f}`);
    assert.ok(listed.has(f), `eingehängt, aber nicht in der Liste der auszuführenden Tests: ${f}`);
  }
});
