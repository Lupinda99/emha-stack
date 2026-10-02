// Q1 (Live-Check tickets 2026-10-01, Hinweis N4): auf der Übersicht #/datenpflege stand über der Überschrift
// zusätzlich ein unterstrichener Ein-Wort-Pfad „Datenpflege“ — dieselbe Seite zweimal. Der Kopf-Krümel
// „Datenpflege / <Seite>“ (ensureDatenpflegeCrumb in public/app.js) gehört nur auf die Unterseiten.
// public/app.js ist kein Modul; die Funktion wird aus dem Quelltext gezogen und mit einem kleinen Ersatz
// für das DOM ausgeführt.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "public", "app.js"), "utf8");
const fnSource = (source.match(/function ensureDatenpflegeCrumb\(\) \{[\s\S]*?\n\}\n/) || [])[0];

const PAGES = [{ key: "papierkorb", label: "Papierkorb" }, { key: "verlauf", label: "Änderungsverlauf" }];

// Was die Selektoren der Funktion in einer vorhandenen Krümelzeile finden (nach dem href-Anfang).
const FINDS = { 'a[href="#/datenpflege"]': 'href="#/datenpflege"', 'a[href^="#/datenpflege/"]': 'href="#/datenpflege/', 'a[href^="#/kunden/"]': 'href="#/kunden/' };

// Führt ensureDatenpflegeCrumb() für den Zustand `active` (datenpflegeActive) und die vorhandene Krümelzeile aus.
function run({ active, hash = "#/datenpflege", crumbHtml = null }) {
  assert.ok(fnSource, "ensureDatenpflegeCrumb nicht in public/app.js gefunden");
  const inserted = [];
  const h1 = { insertAdjacentHTML: (where, html) => inserted.push({ where, html }) };
  const crumb = crumbHtml === null ? null : {
    attrs: {},
    querySelector: (sel) => (FINDS[sel] && crumbHtml.includes(FINDS[sel]) ? { outerHTML: "" } : null),
    setAttribute(name, value) { this.attrs[name] = value; },
    insertAdjacentHTML(where, html) { inserted.push({ where: `crumb:${where}`, html }); },
  };
  const head = { querySelector: (sel) => (sel === "[data-dp-crumb]" ? null : sel === ".crumb" ? crumb : sel === "h1" ? h1 : null) };
  const view = { querySelector: () => head };
  const fn = new Function("view", "window", "DATENPFLEGE_PAGES", "escapeHtml", "datenpflegeActive", `${fnSource}\nreturn ensureDatenpflegeCrumb;`)(
    view, { location: { hash } }, PAGES, (s) => String(s), active
  );
  fn();
  inserted.crumb = crumb;
  return inserted;
}

test("Übersicht #/datenpflege (Schlüssel leer): kein zweiter Krümel über der Überschrift", () => {
  assert.deepEqual([...run({ active: "" })], []);
});

test("ohne aktive Datenpflege-Seite (null) oder außerhalb von #/datenpflege passiert nichts", () => {
  assert.deepEqual([...run({ active: null })], []);
  assert.deepEqual([...run({ active: "papierkorb", hash: "#/kunden" })], []);
});

test("Unterseite (z. B. Papierkorb): Datenpflege steht als Krümel vor der Überschrift", () => {
  const inserted = run({ active: "papierkorb", hash: "#/datenpflege/papierkorb" });
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].where, "beforebegin");
  assert.match(inserted[0].html, /<a href="#\/datenpflege">Datenpflege<\/a>/);
});

test("Unterseite mit eigener Krümelzeile: Datenpflege wird davorgesetzt, keine zweite Zeile", () => {
  const inserted = run({ active: "verlauf", hash: "#/datenpflege/verlauf", crumbHtml: '<a href="#/datenpflege/verlauf">Änderungsverlauf</a>' });
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].where, "crumb:afterbegin");
  assert.equal(inserted[0].html, '<a href="#/datenpflege">Datenpflege</a> / ');
  assert.equal(inserted.crumb.attrs["data-dp-crumb"], "");
});

test("Krümelzeile mit Datenpflege-Link ist schon da: nichts wird ergänzt", () => {
  const inserted = run({ active: "papierkorb", hash: "#/datenpflege/papierkorb", crumbHtml: '<a href="#/datenpflege">Datenpflege</a> / Papierkorb' });
  assert.equal(inserted.length, 0);
  assert.equal(inserted.crumb.attrs["data-dp-crumb"], "");
});
