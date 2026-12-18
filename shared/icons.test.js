// shared/icons.js: der eine Icon-Satz (SY-09/ID-08).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const stackIcon = require("./icons.js");

// Was die bisherigen lokalen Tabellen führten (settings, emergency, runbooks, go, share, shared) plus
// der Mindestsatz aus dem Auftrag — jedes davon muss es im Satz geben (Name oder Alias).
const REQUIRED = [
  "eye", "eye-off", "eyeOff", "copy", "plus", "close", "check", "trash", "edit", "search", "more",
  "arrow-up", "arrow-down", "arrow-left", "arrow-right", "chevron-up", "chevron-down", "chevron-left", "chevron-right",
  "warn", "plug", "mail", "users", "user", "print", "clipboard", "phone", "book", "lock", "file", "upload", "download",
  "check-circle", "chat", "external", "merge", "link", "bell", "zap", "star", "clock", "gear", "tool", "building", "devices",
  "dashboard", "grid", "inbox", "activity", "checklist", "bulb", "moon", "sun", "menu", "panel-left", "logout", "qr", "key",
  "app-customers", "app-tickets", "app-doku", "app-know", "app-runbooks", "app-status", "app-emergency", "app-pass",
  "app-share", "app-convert", "app-lookup", "app-speak", "app-go", "app-labels", "app-sites", "app-profile", "app-settings",
];

test("Mindestsatz und alle Zeichen der lokalen Tabellen sind da", () => {
  for (const name of REQUIRED) assert.ok(stackIcon.has(name), name);
});

test("Rahmen: 24er Raster, currentColor, EINE Strichstärke, non-scaling-stroke an jeder Form", () => {
  for (const name of stackIcon.names) {
    const svg = stackIcon(name, 20);
    assert.match(svg, /^<svg class="stack-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1\.5" /, name);
    assert.match(svg, /aria-hidden="true" focusable="false">/, name);
    const shapes = svg.match(/<(path|circle|rect|line|polyline|polygon|ellipse)\b[^>]*>/g) || [];
    assert.ok(shapes.length > 0, name);
    for (const s of shapes) assert.match(s, /vector-effect="non-scaling-stroke"/, `${name}: ${s}`);
    assert.doesNotMatch(stackIcon.paths[name], /stroke-width/, `${name}: keine eigene Strichstärke`);
    assert.doesNotMatch(stackIcon.paths[name], /<svg/, name);
  }
  assert.equal(stackIcon.STROKE, "1.5");
});

test("Größe, Beschriftung, Klassen, Alias, unbekannte Namen", () => {
  assert.match(stackIcon("plus"), /width="16" height="16"/, "Standard 16 px");
  const labelled = stackIcon("warn", 18, { label: "Warnung <x>", cls: "text-warn" });
  assert.match(labelled, /role="img" aria-label="Warnung &lt;x>"/);
  assert.doesNotMatch(labelled, /aria-hidden/);
  assert.match(labelled, /class="stack-icon text-warn"/);
  assert.equal(stackIcon("eyeOff"), stackIcon("eye-off"));
  assert.equal(stackIcon("dots"), stackIcon("more"));
  const warn = console.warn;
  let warned = "";
  console.warn = (m) => { warned = m; };
  try { assert.equal(stackIcon("gibt-es-nicht"), ""); } finally { console.warn = warn; }
  assert.match(warned, /unbekanntes Zeichen/);
  assert.match(stackIcon.svg('<path d="M1 1h2"/>', 12), /<path vector-effect="non-scaling-stroke" d="M1 1h2"\/>/);
});

test("Shared stellt die eigenen Tabellen um: keine eigene Zeichnung mehr in app-shell.js und work-shell.js", () => {
  for (const f of ["app-shell.js", "work-shell.js", "bell.js", "row-menu.js", "fold.js", "related-chip.js", "assistant-widget.js", "theme.js", "dialog.js"]) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    assert.doesNotMatch(src, /stroke-width="(?!1\.5")/, `${f}: abweichende Strichstärke`);
    assert.doesNotMatch(src, /<(path|polyline|line) [^>]*d?=?"M?\d/, `${f}: eigene Pfade`);
  }
});
