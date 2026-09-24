// doku kopiert seine Server-Dateien per AUFGEZÄHLTER COPY-Liste ins Image (Dockerfile), nicht per
// Wildcard. Jede neue *.js auf oberster Ebene, die per require("./x") geladen wird, muss dort
// stehen — sonst startet der Container mit MODULE_NOT_FOUND (passiert 2026-09-24 zweimal:
// rmm-monthly-report-routes.js, device-file-routes.js). Diese Prüfung fängt das in der CI ab.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = __dirname;
const dockerfile = fs.readFileSync(path.join(dir, "Dockerfile"), "utf8");
const copied = new Set(
  dockerfile
    .split("\n")
    .filter((l) => /^COPY\s/.test(l))
    .flatMap((l) => l.replace(/^COPY\s+/, "").split(/\s+/).slice(0, -1))
);

function requiredTopLevel(file, seen) {
  if (seen.has(file)) return;
  seen.add(file);
  const src = fs.readFileSync(path.join(dir, file), "utf8");
  for (const m of src.matchAll(/require\(\s*["']\.\/([A-Za-z0-9._-]+?)(?:\.js)?["']\s*\)/g)) {
    const name = `${m[1]}.js`;
    if (fs.existsSync(path.join(dir, name))) requiredTopLevel(name, seen);
  }
}

test("jede per require geladene Datei auf oberster Ebene steht in der COPY-Liste des Dockerfiles", () => {
  const seen = new Set();
  requiredTopLevel("server.js", seen);
  const missing = [...seen].filter((f) => !copied.has(f));
  assert.deepEqual(missing, [], `fehlt im Dockerfile: ${missing.join(", ")}`);
});
