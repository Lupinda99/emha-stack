// CI-Wächter für die doku-Tests (Architektur-Review S2, 2026-11-18).
//
// Früher stand in scripts/ci.sh eine handgepflegte Liste der doku-DB-Tests (-v je Datei plus eine
// lange `node --test a.test.js b.test.js …`-Zeile). Wer eine neue Datei dort vergaß, dessen Test lief
// nie mit Datenbank (demo-customers-db, device-page-db, rmm-admin-db, agent27 blieben monatelang
// unbemerkt rot). Jetzt läuft `node --test` über den GANZEN doku-Ordner im Image mit TEST_DB=1 —
// neue Testdatei = keine Änderung an ci.sh. Dieser Wächter sorgt dafür, dass es so bleibt.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const ci = fs.readFileSync(path.join(root, "scripts", "ci.sh"), "utf8");

// Der Befehl, der die doku-Tests startet (mit \-Fortsetzungen zu einer Zeile zusammengezogen).
function dokuRun() {
  const lines = ci.split("\n");
  const at = lines.findIndex((l) => /stack-doku node --test\b/.test(l));
  assert.ok(at >= 0, "ci.sh: Zeile mit `stack-doku node --test` nicht gefunden");
  let start = at;
  while (start > 0 && /\\\s*$/.test(lines[start - 1])) start -= 1;
  return lines.slice(start, at + 1).join(" ").replace(/\\\s+/g, " ");
}

test("doku-Tests laufen ohne Dateiliste: kein einzelner *.test.js-Name im Aufruf", () => {
  const run = dokuRun();
  assert.doesNotMatch(run, /\.test\.js/, `ci.sh nennt wieder einzelne Testdateien: ${run}`);
  assert.match(run, /stack-doku node --test\s*$/, "node --test ohne Argumente: Node sucht alle *.test.js selbst");
});

test("doku-Tests laufen mit Datenbank, Abhängigkeiten aus dem Image und dem ganzen Arbeitsbaum", () => {
  const run = dokuRun();
  assert.match(run, /-e TEST_DB=1\b/);
  // Abhängigkeiten aus dem Image, @emha/stack-core aus dem Arbeitsbaum (packages/stack-core).
  assert.match(run, /-e NODE_PATH=\/opt\/core:\/app\/node_modules\b/);
  assert.match(run, /"\$\{CORE_MOUNT\[@\]\}"/);
  assert.match(ci, /CORE_MOUNT=\(-v "\$PWD\/packages\/stack-core:\/opt\/core\/@emha\/stack-core:ro"\)/);
  assert.match(run, /-v "\$PWD\/doku:\/src:ro" -w \/src\b/);
  assert.doesNotMatch(ci, /doku\/[\w./-]+\.test\.js:\/app\//, "keine Einzel-Einhängungen von Testdateien mehr");
});

test("es gibt doku-DB-Tests (sonst prüft der Lauf mit TEST_DB=1 nichts)", () => {
  const dokuDir = path.join(root, "doku");
  const found = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".test.js") && /\bfreshDb\s*\(/.test(fs.readFileSync(full, "utf8"))) found.push(full);
    }
  })(dokuDir);
  assert.ok(found.length >= 40, `nur ${found.length} Dateien mit freshDb() gefunden`);
});
