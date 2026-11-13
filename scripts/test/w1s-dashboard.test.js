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

test("Filter „Werkzeuge“ und Menü „Werkzeuge“ zeigen dieselbe Menge (eine Quelle: TOOLBOX in app-shell.js)", () => {
  const shell = read("shared/app-shell.js");
  const box = /const TOOLBOX = \[([\s\S]*?)\n  \];/.exec(shell)[1];
  const account = JSON.parse(/const ACCOUNT_APPS = (\[[^\]]*\])/.exec(shell)[1]);
  const menu = [...box.matchAll(/slug: "([a-z]+)"/g)].map((m) => m[1]).filter((s) => !account.includes(s)).sort();
  const tools = html.split('<article class="app-card"').slice(1)
    .map((a) => /data-slug="([a-z]+)" data-group="([a-z]+)"/.exec(a.slice(0, 120)))
    .filter((m) => m && m[2] === "tools").map((m) => m[1]).sort();
  assert.deepEqual(tools, menu);
  assert.match(html, /data-filter="tools"[^>]*>Werkzeuge/);
  assert.match(js, /tools: "Werkzeuge"/);
  // Zur Laufzeit gruppiert das Dashboard nach stackShell.toolboxSlugs() (auch Apps, die nur der Server kennt).
  assert.match(js, /window\.stackShell\.toolboxSlugs\(\)/);
  assert.match(shell, /toolboxSlugs: function \(\)/);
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
