"use strict";
// Durchklick 2026-12-08 Nr. 8: „1 Kunden“, „1 Zeilen“, „Kunde(n)“. Der Scan hält die ganze App frei
// von Klammerpluralen; die Einzahl-Fälle der Oberfläche prüft der zweite Test am Quelltext.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const WORDS = /\b(Kunde|Zeile|Befund|Schwärzung|Zusatzfeld|Ereignis|Tag|Eintrag|Datei|Ansprechpartner|Standort|Gerät)\((n|en|e|s|se|er)\)/;
function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "test", "migrations"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(js|html)$/.test(e.name) && e.name !== "seed-demo.js") out.push(p);
  }
  return out;
}

test("customers: keine Klammer-Plurale („Kunde(n)“, „Zeile(n)“ …) in Texten", () => {
  const hits = [];
  for (const f of files(ROOT)) {
    fs.readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
      if (WORDS.test(line)) hits.push(`${path.relative(ROOT, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("customers: Zahlwörter der Oberfläche und der Protokollzeilen kennen die Einzahl", () => {
  const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
  assert.doesNotMatch(app, /\$\{data\.customers\.length\} Kunden mit Frist/);
  assert.doesNotMatch(app, /\$\{rows\.length\} Einträge —/);
  const onboarding = fs.readFileSync(path.join(ROOT, "lib", "onboarding.js"), "utf8");
  assert.doesNotMatch(onboarding, /\$\{n\} Einträge in know/);
  const server = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  assert.doesNotMatch(server, /\$\{list\.length\} Einträge\)/);
  assert.doesNotMatch(server, /\$\{result\.manifest\.dateien\.length\} Dateien,/);
  assert.doesNotMatch(server, /\$\{days\.value\} Tage gesetzt/);
});
