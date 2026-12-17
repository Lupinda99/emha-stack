"use strict";
// wireSensitiveDisplays darf an einer .sensitive-wrap ohne .reveal-btn/.copy-btn (rmm-device-ui:
// Schlüssel-Reiter mit [data-reveal]/[data-copy]) nicht mit einem TypeError abbrechen, und
// vollständige Wraps im selben Bereich werden weiter verdrahtet.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { read } = require("./app-source");

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} fehlt`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("Funktionsende nicht gefunden");
}

function fakeWrap(classes, buttons) {
  const handlers = [];
  const part = (cls) => (cls === ".sensitive-value" ? {} : buttons[cls] ? { addEventListener: (_e, fn) => handlers.push(fn) } : null);
  return {
    handlers,
    dataset: { field: "sec-1" },
    classList: { contains: (c) => classes.includes(c) },
    querySelector: part,
  };
}

test("wireSensitiveDisplays überspringt Wraps ohne Auge/Kopieren-Knöpfe", () => {
  const fn = extractFunction(read("public/app.js"), "wireSensitiveDisplays");
  const revealed = [];
  const ctx = vm.createContext({
    stackReveal: (btn) => { revealed.push(btn); return { value: null }; },
    stackCopy: () => {},
    revealSecret: async () => "",
  });
  vm.runInContext(fn, ctx);
  const foreign = fakeWrap(["sensitive-wrap"], {});
  const full = fakeWrap(["sensitive-wrap"], { ".reveal-btn": true, ".copy-btn": true });
  const scope = { querySelectorAll: () => [foreign, full] };
  assert.doesNotThrow(() => ctx.wireSensitiveDisplays(scope));
  assert.equal(revealed.length, 1, "nur der vollständige Wrap wird verdrahtet");
  assert.equal(full.handlers.length, 1);
  assert.equal(foreign.handlers.length, 0);
});
