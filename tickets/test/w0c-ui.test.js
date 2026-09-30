// Live-Test 2026-09-30, B8: das Auge an Schlüssel-/Passwortfeldern schaltet zurück. Nur Quelltext-Prüfung
// (kein Browser im Test): aria-pressed und die Beschriftung "… verbergen" gehören in wireMaskedFields.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const tcx = fs.readFileSync(path.join(__dirname, "..", "public", "threecx.js"), "utf8");

test("wireMaskedFields: aria-pressed und wechselnde Beschriftung (anzeigen/verbergen)", () => {
  const fn = app.slice(app.indexOf("function wireMaskedFields"), app.indexOf("// --- Beschriftungen und Etiketten"));
  assert.match(fn, /setAttribute\("aria-pressed", "false"\)/);
  assert.match(fn, /setAttribute\("aria-pressed", showing \? "false" : "true"\)/);
  assert.match(fn, /replace\(\/anzeigen\/, "verbergen"\)/);
  assert.match(fn, /setAttribute\("aria-label", showing \? showLabel : hideLabel\)/);
});

test("Der 3CX-Schlüsseldialog nutzt dieselbe Verdrahtung (Auge mit „anzeigen“ im Namen)", () => {
  assert.match(tcx, /aria-label="API-Schlüssel anzeigen"/);
  assert.match(tcx, /wireMaskedFields\(overlay\)/);
});

test("Das Auge schaltet im Ablauf zurück (kleine DOM-Attrappe)", () => {
  const fn = app.slice(app.indexOf("function wireMaskedFields"), app.indexOf("// --- Beschriftungen und Etiketten"));
  const input = { type: "password" };
  const attrs = { "aria-label": "API-Schlüssel anzeigen" };
  let click = null;
  const btn = {
    dataset: { target: "k" }, title: "Anzeigen", classList: { toggle() {} },
    getAttribute: (k) => attrs[k], setAttribute: (k, v) => { attrs[k] = v; },
    addEventListener: (ev, cb) => { if (ev === "click") click = cb; },
  };
  const scope = { querySelectorAll: (sel) => (sel === ".reveal-btn" ? [btn] : []) };
  const make = new Function("document", "CHECK_ICON", "COPY_ICON", "navigator", `${fn}; return wireMaskedFields;`);
  make({ getElementById: () => input }, "", "", {})(scope);
  assert.equal(attrs["aria-pressed"], "false");
  click();
  assert.equal(input.type, "text");
  assert.equal(attrs["aria-pressed"], "true");
  assert.equal(attrs["aria-label"], "API-Schlüssel verbergen");
  click();
  assert.equal(input.type, "password");
  assert.equal(attrs["aria-pressed"], "false");
  assert.equal(attrs["aria-label"], "API-Schlüssel anzeigen");
});
