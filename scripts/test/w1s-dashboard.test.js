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

// Durchklick 2026-12-08, F2: die Kopfleiste liest den aktiven Kunden erst bei DOMContentLoaded aus dem
// Sitzungsspeicher. Das Dashboard lud vorher schon einmal ohne Kunden und nach der Meldung ein zweites Mal mit
// Kunden: je Seitenaufruf zwei Abrufe von my-tickets und deadlines, bei 30 je Minute nach 15 Aufrufen 429.
test("Erstladen wartet auf den Start der Kopfleiste: ein Abruf je Seitenaufruf, auch mit aktivem Kunden", () => {
  assert.doesNotMatch(js, /loadNav\(\);\r?\n  loadAttention\(\);\r?\n\}\)\(\);/, "kein sofortiger Abruf am Skriptende");
  assert.match(js, /const firstAttention = \(\) => \{ if \(!attentionStarted\) loadAttention\(\); \};/);
  assert.match(js, /document\.addEventListener\("DOMContentLoaded", firstAttention\)/);
  const first = /async function loadAttention\(\) \{\r?\n([^\n]*)\n/.exec(js);
  assert.ok(first && /attentionStarted = true;/.test(first[1]), "loadAttention merkt sich den Start als Erstes");
  // Reihenfolge im Dokument: app-shell.js meldet sich zuerst für DOMContentLoaded an, danach das Dashboard.
  const shellAt = html.indexOf('src="/shared/app-shell.js"');
  const appAt = html.indexOf('src="/app.js');
  assert.ok(shellAt > 0 && appAt > shellAt, "app-shell.js steht vor app.js");
});
