// Unit-Test für shared/mobile.js -- reines Browser-Skript (window.stackMobile), deshalb per vm mit
// einem Mini-`window`/`document` geladen. Die Handy-Grenze ist hier nie erreicht (matches: false):
// geprüft werden nur die reinen Hilfsfunktionen, die das Skript unter stackMobile._test herausgibt.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadStackMobile() {
  const src = fs.readFileSync(path.join(__dirname, "mobile.js"), "utf8");
  const sandbox = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    requestAnimationFrame: () => 0,
    getComputedStyle: () => ({}),
    MutationObserver: class { observe() {} disconnect() {} },
    document: { readyState: "complete", addEventListener() {}, querySelectorAll: () => [], body: {} },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "mobile.js" });
  assert.ok(sandbox.stackMobile && sandbox.stackMobile._test, "shared/mobile.js muss window.stackMobile._test setzen");
  return sandbox.stackMobile._test;
}

// Nachbau eines <th>: cloneNode() liefert eine Kopie mit Text und ohne aria-hidden-Kinder.
function fakeTh(text, { hasInput = false } = {}) {
  return {
    querySelector: () => (hasInput ? {} : null),
    cloneNode: () => ({ textContent: text, querySelectorAll: () => [] }),
  };
}

const { headText, hasCardRoles } = loadStackMobile();

test("headText: Leerraum wird zusammengezogen, Buchstaben bleiben (Live-Bug: /s+/ fraß jedes „s“)", () => {
  assert.equal(headText(fakeTh("  Vollständigkeit\n   %  ")), "Vollständigkeit %");
  assert.equal(headText(fakeTh("Status")), "Status");
  assert.equal(headText(fakeTh("Ansprechpartner\t\tKontakt")), "Ansprechpartner Kontakt");
});

test("headText: ein Kopf mit Eingabefeld (Alle auswählen) ist keine Beschriftung", () => {
  assert.equal(headText(fakeTh("Alle auswählen", { hasInput: true })), "");
});

test("hasCardRoles: nur Tabellen mit data-card-Zellen im Körper", () => {
  const table = (hit) => ({ tBodies: [{ querySelector: (sel) => (hit && sel.includes("[data-card]") ? {} : null) }] });
  assert.equal(hasCardRoles(table(true)), true);
  assert.equal(hasCardRoles(table(false)), false);
  assert.equal(hasCardRoles({ tBodies: [] }), false);
});

// W3 Punkt 11 (RA-12): Rand-Verlauf – welche Seite der Reihe noch etwas verbirgt.
test("scrollEdges: kein Überlauf → leer; Anfang → end; Mitte → start end; Ende → start (1 px Spiel)", () => {
  const { scrollEdges } = loadStackMobile();
  assert.equal(scrollEdges(0, 343, 343), "");
  assert.equal(scrollEdges(0, 343, 344), "", "1 px Rundung ist kein Überlauf");
  assert.equal(scrollEdges(0, 343, 378), "end");
  assert.equal(scrollEdges(130, 343, 567), "start end");
  assert.equal(scrollEdges(224, 343, 567), "start");
  assert.equal(scrollEdges(223.5, 343, 567), "start", "halbe Pixel am Ende zählen als Ende");
});
