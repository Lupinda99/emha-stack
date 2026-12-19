"use strict";
// Schrank Stufe 1, Vorder-/Rückansicht: Quelltext-Prüfungen der Oberfläche (Adresse, Umschalter,
// angedeutete Geräte der anderen Seite, Stromanschlüsse an der Blende).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("Adresse merkt die Ansicht: ?seite=hinten wird gelesen und beim Umschalten geschrieben", () => {
  assert.match(read("public/app.js"), /side: query\.get\("seite"\) === "hinten" \? "rear" : "front"/);
  const ui = read("public/racks-view-ui.js");
  assert.match(ui, /\?seite=hinten/);
  assert.match(ui, /history\.replaceState/);
  assert.match(ui, /class="segmented" role="group"/);
  assert.match(ui, /aria-pressed="\$\{side === s\}"/);
});

test("Schrankansicht: andere Seite angedeutet, nur zugewandte Ports, Geräte der Seite voll", () => {
  const src = read("public/app-racks.js");
  assert.match(src, /ghostDevices\.map\(\(d\) => renderDevice\(d, connections, rack, false, \{ ghost: true, ports: facing\(d\) \}\)\)/);
  assert.match(src, /shownDevices\.map\(\(d\) => renderDevice\(/);
  assert.ok(src.indexOf("ghostDevices.map(") < src.indexOf("shownDevices.map("), "angedeutete Geräte liegen unter den vollen");
  assert.match(src, /RM\.portFace\(d, p\) === side/);
  assert.match(src, /von vorn eingebaut/);
  assert.match(src, /Strom " \+ displayLabel\.slice\(1\)/, "Stromanschluss im title als Wort");
  const css = read("public/styles.css");
  assert.match(css, /\.device\.is-ghost \{[^}]*pointer-events: none/);
  assert.match(css, /\.device\.is-ghost :where\(\.device-name, \.device-more-btn, \.device-know-link, \.port\) \{ pointer-events: auto; \}/);
});
