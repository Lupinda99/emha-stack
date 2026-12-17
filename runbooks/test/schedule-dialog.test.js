"use strict";
// Schlussreview Design-Welle 2: der Zeitplan-Dialog prüft mit reportValidity(). Felder in ausgeblendeten
// Zeilen (Tag im Monat beim Wochen-Takt usw.) müssen disabled sein, sonst blockiert ein ungültiger Wert
// dort das Speichern, und die Meldung landet unsichtbar im versteckten Feld.
// syncIntervalRows steht in openScheduleDialog (public/app.js, ohne DOM nicht ladbar) — herausgelöst und
// gegen eine Attrappe des Overlays ausgeführt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

function load() {
  const m = SOURCE.match(/const syncIntervalRows = \(value\) => \{[\s\S]*?\n  \};/);
  assert.ok(m, "syncIntervalRows fehlt in runbooks/public/app.js");
  const els = {};
  for (const id of ["sd-weekday-row", "sd-weekday", "sd-day-row", "sd-day", "sd-month-wrap", "sd-month"]) els[id] = { hidden: false, disabled: false };
  const overlay = { querySelector: (sel) => els[sel.slice(1)] };
  const sync = new Function("overlay", `${m[0]}\nreturn syncIntervalRows;`)(overlay);
  return { sync, els };
}

test("Zeitplan: ausgeblendete Felder sind disabled, sichtbare nicht", () => {
  const { sync, els } = load();
  const expect = (shown) => {
    for (const [row, input] of [["sd-weekday-row", "sd-weekday"], ["sd-day-row", "sd-day"], ["sd-month-wrap", "sd-month"]]) {
      const on = shown.includes(input);
      assert.equal(els[row].hidden, !on, `${row} hidden`);
      assert.equal(els[input].disabled, !on, `${input} disabled`);
    }
  };
  sync("woechentlich");
  expect(["sd-weekday"]);
  sync("monatlich");
  expect(["sd-day"]);
  sync("jaehrlich");
  expect(["sd-day", "sd-month"]);
});

test("Zeitplan: Zustand wird schon beim Öffnen gesetzt, nicht erst beim Umschalten", () => {
  assert.match(SOURCE, /syncIntervalRows\(overlay\.querySelector\("#sd-interval"\)\.value\);/);
});
