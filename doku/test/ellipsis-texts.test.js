"use strict";
// TX-14: Lade-, Such- und Platzhaltertexte enden auf „ …“ (ein Zeichen), nicht auf drei Punkten,
// und das Ladewort der Scan-Zeile kommt aus stackText.LOADING. Die Sperrklinke ladetext in
// scripts/test/ui-ratchet-lib.js sieht nur Texte ohne eigenen Wortlaut („Lädt..."); diese Prüfung
// deckt die mit Wortlaut („Lädt Kundenliste...") ab.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PUBLIC = path.join(__dirname, "..", "public");

test("kein sichtbarer Text in public/*.js endet auf drei Punkte", () => {
  const hits = [];
  for (const f of fs.readdirSync(PUBLIC).filter((n) => n.endsWith(".js"))) {
    fs.readFileSync(path.join(PUBLIC, f), "utf8").split("\n").forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/[A-Za-zÄÖÜäöüß]\.\.\.["'`]/.test(line)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], `„…“ statt „...“: ${hits.join(", ")}`);
});

test("Scan-Dateizeile nutzt stackText.LOADING", () => {
  const src = fs.readFileSync(path.join(PUBLIC, "app-import.js"), "utf8");
  assert.match(src, /scan-filename"\)\.textContent = `\$\{file\.name\} — \$\{stackText\.LOADING\}`/);
});
