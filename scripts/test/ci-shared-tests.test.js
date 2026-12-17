"use strict";
// Schlussreview Design-Welle 2: ci.sh nannte die shared-Tests einzeln, neue Dateien (icons, copy,
// tablist, theme, app-shell-views …) liefen dadurch nie. Der modulübergreifende Lauf nimmt sie jetzt
// per Muster mit — diese Prüfung hält das fest.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ci = fs.readFileSync(path.join(__dirname, "..", "ci.sh"), "utf8");

test("ci.sh: shared-Tests per Muster, nicht als Liste", () => {
  assert.match(ci, /^\s*shared\/\*\.test\.js \\$/m);
  assert.doesNotMatch(ci, /shared\/[a-z-]+\.test\.js/, "keine einzeln genannten shared-Tests mehr");
});

test("shared-Tests brauchen nur Node-Bordmittel und Dateien aus shared/", () => {
  const dir = path.join(__dirname, "..", "..", "shared");
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".test.js"))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    for (const [, mod] of src.matchAll(/require\("([^"]+)"\)/g)) {
      assert.ok(/^node:|^(fs|path|vm|assert|util)$|^\.\/[\w.-]+$/.test(mod), `${f}: require("${mod}") läuft im CI-Container ohne node_modules nicht`);
    }
  }
});
