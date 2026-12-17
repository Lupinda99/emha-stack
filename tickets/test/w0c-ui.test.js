// Live-Test 2026-09-30, B8: das Auge an Schlüssel-/Passwortfeldern schaltet zurück. Nur Quelltext-Prüfung
// (kein Browser im Test): aria-pressed und die Beschriftung "… verbergen" gehören in wireMaskedFields.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const tcx = fs.readFileSync(path.join(__dirname, "..", "public", "threecx.js"), "utf8");

test("wireMaskedFields: Aufdecken über stackReveal (aria-pressed, Wieder-Maskieren), Kopieren über stackCopy", () => {
  const fn = app.slice(app.indexOf("function wireMaskedFields"), app.indexOf("// --- Beschriftungen und Etiketten"));
  assert.match(fn, /stackReveal\(btn, input\)/);
  assert.match(fn, /stackCopy\(btn, /);
  assert.doesNotMatch(fn, /navigator\.clipboard/);
});

test("Der 3CX-Schlüsseldialog nutzt dieselbe Verdrahtung (Auge mit „anzeigen“ im Namen)", () => {
  assert.match(tcx, /aria-label="API-Schlüssel anzeigen"/);
  assert.match(tcx, /wireMaskedFields\(overlay\)/);
});

test("Das Auge und der Kopierknopf rufen die gemeinsamen Helfer mit dem richtigen Feld", () => {
  const fn = app.slice(app.indexOf("function wireMaskedFields"), app.indexOf("// --- Beschriftungen und Etiketten"));
  const input = { type: "password", value: "geheim" };
  const clicks = {};
  const mkBtn = (kind) => ({ dataset: { target: "k" }, addEventListener: (ev, cb) => { if (ev === "click") clicks[kind] = cb; } });
  const reveal = mkBtn("reveal");
  const copy = mkBtn("copy");
  const scope = { querySelectorAll: (sel) => (sel === ".reveal-btn" ? [reveal] : sel === ".copy-btn" ? [copy] : []) };
  const revealed = [];
  const copied = [];
  const make = new Function("document", "stackReveal", "stackCopy", `${fn}; return wireMaskedFields;`);
  make({ getElementById: () => input }, (btn, target) => revealed.push([btn, target]), (btn, value) => copied.push([btn, value]))(scope);
  assert.deepEqual(revealed, [[reveal, input]]);
  clicks.copy();
  assert.deepEqual(copied, [[copy, "geheim"]]);
});
