// W1-S (Audit 2026-11-13): Dashboard ohne Profil/Einstellungen im App-Raster, Zähler stimmen,
// Nullkacheln werden zu einer Ruhe-Zeile. Rein statisch (kein Browser).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8");
const html = read("dashboard/index.html");
const js = read("dashboard/app.js");

test("App-Raster: keine Kacheln für Profil und Einstellungen (sie bleiben im Kontomenü)", () => {
  assert.doesNotMatch(html, /data-slug="profile"|data-slug="settings"/);
  assert.doesNotMatch(html, /data-favorite="profile"|data-favorite="settings"/);
  // Kontomenü hat beide weiterhin.
  assert.match(html, /data-link="profile">Profil bearbeiten/);
  assert.match(html, /data-link="app:settings">Einstellungen/);
});

test("Filter „Werkzeuge 8“ gegen Menü „Werkzeuge“ mit 11: der Filter heißt anders und zählt nur Kacheln, die es gibt", () => {
  assert.doesNotMatch(html, /data-filter="tools"[^>]*>Werkzeuge/);
  assert.match(html, /data-filter="tools"[^>]*>Hilfsmittel/);
  assert.match(js, /tools: "Hilfsmittel"/);
  const tools = html.split('<article class="app-card"').slice(1).filter((a) => /data-group="tools"/.test(a.slice(0, 80)));
  assert.equal(tools.length, 6, "share, convert, speak, go, labels, sites");
});

test("Alles ruhig: eine Zeile statt Nullkacheln, nur wenn jede Quelle erreichbar und leer ist", () => {
  assert.match(html, /id="kpi-calm"[^>]*hidden/);
  assert.match(html, /id="mine-calm"[^>]*hidden/);
  const fn = /function renderCalm\(\) \{[\s\S]*?\n  \}\n/.exec(js)[0];
  assert.match(fn, /queue\.loaded && queue\.available && queue\.degraded\.length === 0/);
  assert.match(fn, /deadlines\.loaded && deadlines\.available && deadlines\.degraded\.length === 0/);
  assert.match(fn, /"✓ Alles ruhig: "/, "Zeichen und Wort");
  assert.match(fn, /myTickets\.loaded && myTickets\.available && !myTickets\.assigned && !myTickets\.groups/);
});
