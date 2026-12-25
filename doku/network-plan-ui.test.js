"use strict";
// Live-Check 2026-09-29 (M1): buildNetplanSvg wies der const-Schleifenvariablen `g` neu zu —
// sobald keine Standortbeschriftung gezeigt wird (ein Standort oder Standort gewählt), warf der
// Netzwerkplan „Assignment to constant variable" und blieb in IT-Doku › Netzwerk leer.
// public/network-plan-ui.js ist eine Browser-Datei ohne Exporte: im vm-Kontext mit einem
// minimalen SVG-Dokument geladen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function fakeEl(name) {
  return {
    name, attrs: {}, children: [], textContent: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener() {},
    classList: { add() {} },
  };
}
const src = fs.readFileSync(path.join(__dirname, "public", "network-plan-ui.js"), "utf8");
const ctx = vm.createContext({ document: { createElementNS: (ns, n) => fakeEl(n) }, window: {} });
vm.runInContext(`${src}\nthis.buildNetplanSvg = buildNetplanSvg; this.netplanFitTexts = netplanFitTexts;`, ctx);

const layout = { groups: [{ x: 0, y: 0, width: 100, height: 50, name: "Zentrale" }], edges: [], nodes: [] };
const labels = (svg) => svg.children[0].children[0].children.filter((c) => c.name === "text").map((c) => c.textContent);

test("Netzwerkplan ohne Standortbeschriftung wirft nicht und zeigt keine Beschriftung", () => {
  const svg = ctx.buildNetplanSvg(1, layout, { showLocationLabels: false });
  assert.deepEqual(labels(svg), []);
  assert.equal(layout.groups[0].name, "Zentrale", "Eingabe bleibt unverändert");
});
test("Netzwerkplan mit Standortbeschriftung", () => {
  assert.deepEqual(labels(ctx.buildNetplanSvg(1, layout, { showLocationLabels: true })), ["Standort: Zentrale"]);
});

test("Zu lange Zeilen eines Kästchens werden auf seine Breite gekürzt, passende bleiben", () => {
  const text = (value, max) => ({ textContent: value, getAttribute: () => String(max), getComputedTextLength() { return this.textContent.length * 6; } });
  const [long, short] = [text("Switch Verwaltung Obergeschoss links", 120), text("SW-01", 120)];
  ctx.netplanFitTexts({ querySelectorAll: () => [long, short] });
  assert.ok(long.textContent.endsWith("…") && long.getComputedTextLength() <= 120, long.textContent);
  assert.ok(long.textContent.length > 15, "nicht mehr weg als nötig");
  assert.equal(short.textContent, "SW-01");
});
