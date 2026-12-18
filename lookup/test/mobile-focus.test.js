"use strict";
// Live-Prüfung Welle 3: bei 375 px sprang der Fokus beim Laden ins Hostfeld und scrollte den Kopf aus dem Bild.
// Am Handy kein autofocus, am Rechner unverändert. Die Funktion steht im Browserskript; hier wird sie herausgelöst.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const fn = /function hostAutofocus\(\) \{[\s\S]*?\n\}\n/.exec(src);

function run(matches) {
  const ctx = { window: { matchMedia: (q) => ({ matches: matches(q) }) } };
  vm.createContext(ctx);
  vm.runInContext(`${fn[0]}; this.out = hostAutofocus();`, ctx);
  return ctx.out;
}

test("Hostfeld: am Handy kein autofocus, am Rechner schon", () => {
  assert.ok(fn, "hostAutofocus steht in public/app.js");
  assert.equal(run(() => true), "");
  assert.equal(run(() => false), " autofocus");
});

test("Hostfeld: das Markup trägt autofocus nur über hostAutofocus()", () => {
  assert.doesNotMatch(src, /autofocus>/);
  assert.match(src, /\$\{hostAutofocus\(\)\}>/);
});
