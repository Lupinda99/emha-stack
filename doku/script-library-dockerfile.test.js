// Die Skriptbibliothek (data/script-library/index.json + *.ps1) wird nie per require() geladen
// (script-library.js liest sie zur Laufzeit von der Platte) — fehlte sie im Image, startete der
// Container zwar, aber die Bibliothek wäre leer. Seit 2026-11-18 kopiert das Dockerfile den ganzen
// Ordner (`COPY . .`, Architektur-Review S3); diese Datei prüft, dass .dockerignore data/ nicht
// ausschließt. Die allgemeine Prüfung aller Apps steht in scripts/test/dockerfiles.test.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = __dirname;

test("Dockerfile kopiert den ganzen Ordner, .dockerignore lässt data/ (und damit data/script-library) drin", () => {
  assert.match(fs.readFileSync(path.join(dir, "Dockerfile"), "utf8"), /^COPY \. \.$/m, "COPY . . fehlt");
  const ignore = fs
    .readFileSync(path.join(dir, ".dockerignore"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const hits = ignore.filter((l) => /^(\*\*\/)?\/?data(\/.*)?$/.test(l) || /^(\*\*\/)?\*\.(ps1|json)$/.test(l));
  assert.deepEqual(hits, [], ".dockerignore schließt data/ oder die Bibliotheksdateien aus");
});

test("data/script-library liegt tatsächlich unter data/ (nicht an einem anderen Ort, der nicht kopiert würde)", () => {
  const dataDir = path.join(dir, "data");
  const libDir = path.join(dir, "data", "script-library");
  assert.ok(fs.existsSync(libDir), "data/script-library fehlt im Repo");
  const rel = path.relative(dataDir, libDir);
  assert.ok(!rel.startsWith(".."), "data/script-library liegt außerhalb von data/");
  assert.ok(fs.existsSync(path.join(libDir, "index.json")), "data/script-library/index.json fehlt");
});
