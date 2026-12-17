"use strict";
// Schlussreview Design-Welle 2: formDialog prüft seit e454e545 mit reportValidity(). Die Stundenfelder
// trugen step="0.5" bzw. step="1" — damit lehnte der Browser 0,25 h oder 1,5 h ab (stepMismatch, ohne
// Grund), obwohl der Server (lib/validate.js optionalNumber) jede Dezimalzahl zwischen 0 und 8760 annimmt.
// Die Felder müssen deshalb step="any" tragen, sonst lässt sich ein gespeicherter Wert nicht mehr ändern.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const HOURS = ["sf-rto", "sf-rpo", "sf-interval", "pf-mtpd", "pf-rto", "pf-rpo", "pr-deadline", "du-hours"];

test("Stundenfelder nehmen beliebige Dezimalzahlen an (step=any wie der Server)", () => {
  for (const id of HOURS) {
    const m = SOURCE.match(new RegExp(`<input id="${id}"[^>]*>`));
    assert.ok(m, `${id} fehlt in emergency/public/app.js`);
    assert.match(m[0], /type="number"/, id);
    assert.match(m[0], /step="any"/, `${id}: step="any" erwartet, sonst blockiert reportValidity() Werte wie 0,25`);
  }
});
