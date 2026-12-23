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

// Filter hinter einem Knopf (data-filter-fold, 2026-12-23)
test("activeFilters: gezählt wird, was von der Vorgabe abweicht – Auswahl, Kästchen, Chips", () => {
  const { activeFilters } = loadStackMobile();
  const select = (value, options, base) => ({ value, options: options.map((v) => ({ value: v })), dataset: base === undefined ? {} : { default: base } });
  const box = ({ selects = [], checked = 0, pressed = 0 }) => ({ querySelectorAll: (sel) => (sel === "select" ? selects : Array(sel.includes("checkbox") ? checked : pressed).fill({})) });
  assert.equal(activeFilters(box({ selects: [select("", ["", "Server"])] })), 0);
  assert.equal(activeFilters(box({ selects: [select("Server", ["", "Server"])], checked: 1, pressed: 2 })), 4);
  // Eine Vorgabe, die nicht der erste Eintrag ist („Nächste 90 Tage“), zählt nicht als gesetzter Filter.
  assert.equal(activeFilters(box({ selects: [select("90", ["30", "90"], "90")] })), 0);
  assert.equal(activeFilters(box({ selects: [select("30", ["30", "90"], "90")] })), 1);
  assert.equal(activeFilters(box({ selects: [select("", [])] })), 0);
});

test("foldItems: Umschalter und reine Beschriftungen bleiben stehen, Felder und Chipgruppen werden eingeklappt", () => {
  const { foldItems } = loadStackMobile();
  const el = (name, { is = [], has = [] } = {}) => ({ name, matches: (sel) => is.some((s) => sel.split(", ").includes(s)), querySelector: (sel) => (has.some((s) => sel.split(", ").includes(s)) ? {} : null) });
  const children = [
    el("segmente", { is: [".segmented"] }), el("umschalter-hülle", { has: [".segmented"] }), el("beschriftung"),
    el("auswahl", { is: ["select"] }), el("kästchen", { has: ["input"] }), el("chips", { has: [".chip"] }),
  ];
  assert.deepEqual([...foldItems({ children })].map((c) => c.name), ["auswahl", "kästchen", "chips"]);
});

test("Wischreihen (Reiter, Chips) halten absolut stehenden Vorlesetext fest, sonst wird die Seite so breit wie die Reihe", () => {
  const css = fs.readFileSync(path.join(__dirname, "tokens.css"), "utf8");
  const rule = /\.tabs:not\(\.is-pills\),\s+\.tabs\.is-pills\.is-sub,\s+\.scroll-row \{([^}]*)\}/.exec(css);
  assert.ok(rule, "Regel der Wischreihen gefunden");
  assert.match(rule[1], /overflow-x: auto/);
  assert.match(rule[1], /position: relative/);
});
