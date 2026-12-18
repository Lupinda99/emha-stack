// shared/theme.js: der Theme-Knopf bleibt nie leer, auch wenn icons.js noch fehlt oder nie ankommt.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "theme.js"), "utf8");

function run({ icons }) {
  const btnListeners = {};
  const btn = {
    innerHTML: '<svg data-static="moon"></svg>',
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(t, f) { btnListeners[t] = f; },
  };
  const scriptListeners = {};
  const script = { setAttribute() {}, addEventListener(t, f) { scriptListeners[t] = f; } };
  const window = {};
  const document = {
    cookie: "",
    readyState: "complete",
    documentElement: { dataset: {}, hasAttribute: () => false },
    getElementById: (id) => (id === "theme-toggle" ? btn : null),
    querySelector: () => null,
    createElement: () => script,
    head: { appendChild() {} },
    addEventListener() {},
    dispatchEvent() {},
  };
  if (icons) window.stackIcon = (name) => `<svg data-i="${name}"></svg>`;
  const ctx = { window, document, location: { hostname: "app.example.test" }, localStorage: { getItem: () => null }, CustomEvent: class {} };
  vm.runInNewContext(src, ctx);
  return { btn, click: () => btnListeners.click(), loadIcons: () => { window.stackIcon = (name) => `<svg data-i="${name}"></svg>`; scriptListeners.load(); } };
}

test("Klick vor dem Nachladen von icons.js lässt das statische Zeichen stehen; danach kommt das passende Zeichen", () => {
  const t = run({ icons: false });
  assert.equal(t.btn.innerHTML, '<svg data-static="moon"></svg>');
  t.click();
  assert.equal(t.btn.innerHTML, '<svg data-static="moon"></svg>', "Knopf wird nicht geleert");
  assert.equal(t.btn.attrs["aria-pressed"], "true");
  t.loadIcons();
  assert.equal(t.btn.innerHTML, '<svg data-i="sun"></svg>', "Zeichen zum aktuellen Thema (dunkel → Sonne)");
});

test("Mit geladenem Satz wechselt das Zeichen bei jedem Klick", () => {
  const t = run({ icons: true });
  assert.equal(t.btn.innerHTML, '<svg data-i="moon"></svg>');
  t.click();
  assert.equal(t.btn.innerHTML, '<svg data-i="sun"></svg>');
});

test("Theme-Schalter: deutscher fester Name, der Zustand steht in aria-pressed (Live-Prüfung Welle 3)", () => {
  const t = run({ icons: true });
  assert.equal(t.btn.attrs["aria-label"], "Dunkles Design umschalten");
  assert.equal(t.btn.attrs["aria-pressed"], "false");
  t.click();
  assert.equal(t.btn.attrs["aria-label"], "Dunkles Design umschalten", "der Name bleibt, nur der Zustand wechselt");
  assert.equal(t.btn.attrs["aria-pressed"], "true");
  t.click();
  assert.equal(t.btn.attrs["aria-pressed"], "false");
});

test("window.stackTheme: get/set/toggle, Ereignis „stack:theme“ nur bei echtem Wechsel (RA-14)", () => {
  const events = [];
  const window = {};
  const document = {
    cookie: "",
    readyState: "complete",
    documentElement: { dataset: {}, hasAttribute: () => false },
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ setAttribute() {}, addEventListener() {} }),
    head: { appendChild() {} },
    addEventListener() {},
    dispatchEvent: (ev) => events.push(ev),
  };
  const ctx = { window, document, location: { hostname: "app.example.test" }, localStorage: { getItem: () => null }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } } };
  vm.runInNewContext(src, ctx);
  const api = window.stackTheme;
  assert.equal(api.get(), "light");
  api.set("light");
  assert.equal(events.length, 0, "kein Ereignis ohne Wechsel");
  api.toggle();
  assert.equal(api.get(), "dark");
  assert.equal(document.documentElement.dataset.theme, "dark");
  assert.match(document.cookie, /emha_theme=dark/);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "stack:theme");
  assert.equal(events[0].detail.theme, "dark");
  api.set("quatsch");
  assert.equal(api.get(), "light", "unbekannter Wert fällt auf hell");
  assert.equal(document.documentElement.dataset.theme, undefined);
});
