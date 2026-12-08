"use strict";
// Durchklick 2026-12-08 Nr. 8: „Datei(en)“, „läuft in 1 Tag(en) ab“. Texte für Menschen kennen
// Einzahl und Mehrzahl, keine Klammerform. Der Scan hält die ganze App sauber.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const render = require("../../lib/render");

test("formatRelativeExpiry: 1 Tag / 3 Tage, ohne Klammer", () => {
  const now = 1_000_000_000_000;
  assert.equal(render.formatRelativeExpiry(now + 24 * 3600e3, now), "läuft in 1 Tag ab");
  assert.equal(render.formatRelativeExpiry(now + 3 * 24 * 3600e3, now), "läuft in 3 Tagen ab");
});

const ROOT = path.join(__dirname, "..", "..");
const WORDS = /\b(Datei|Tag|Kunde|Freigabe|Zeile|Anfrage|Eintrag|Treffer|Download)\((n|en|e|s|se|er)\)/;
function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "test"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(js|html)$/.test(e.name) && e.name !== "seed-demo.js") out.push(p);
  }
  return out;
}

test("share: keine Klammer-Plurale („Datei(en)“, „Tag(en)“ …) in Texten", () => {
  const hits = [];
  for (const f of files(ROOT)) {
    fs.readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
      if (WORDS.test(line)) hits.push(`${path.relative(ROOT, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});
