// dockerfile-copy.test.js prüft nur, dass per require() geladene *.js-Dateien in der COPY-Liste
// des Dockerfiles stehen — die Skriptbibliothek (data/script-library/index.json + *.ps1) wird nie
// per require() geladen (script-library.js liest sie zur Laufzeit von der Platte), fällt also
// durch dieses Netz. Diese Datei prüft stattdessen, dass das Dockerfile das ganze data/-
// Verzeichnis kopiert — sonst startet der Container zwar (script-library.js wirft den Fehler erst
// beim ersten Aufruf einer Route), aber die Bibliothek ist im Image schlicht leer/fehlt.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = __dirname;
const dockerfile = fs.readFileSync(path.join(dir, "Dockerfile"), "utf8");

test("Dockerfile kopiert data/ (und damit data/script-library) unverändert ins Image", () => {
  assert.match(
    dockerfile,
    /^COPY data \.\/data$/m,
    "COPY data ./data fehlt oder wurde umbenannt — ohne diese Zeile bliebe die Skriptbibliothek aus dem Image draußen"
  );
});

test("data/script-library liegt tatsächlich unter data/ (nicht an einem anderen Ort, der nicht kopiert würde)", () => {
  const dataDir = path.join(dir, "data");
  const libDir = path.join(dir, "data", "script-library");
  assert.ok(fs.existsSync(libDir), "data/script-library fehlt im Repo");
  const rel = path.relative(dataDir, libDir);
  assert.ok(!rel.startsWith(".."), "data/script-library liegt außerhalb von data/");
  assert.ok(fs.existsSync(path.join(libDir, "index.json")), "data/script-library/index.json fehlt");
});
