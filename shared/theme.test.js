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

test("Vorschau ID-R3: ?chrome=cable setzt Cookie und <html data-chrome>, ?chrome=off löscht; ohne Angabe nichts", () => {
  function load(search, cookie = "") {
    const window = {};
    const dataset = {};
    // Cookie-Topf: jede Zuweisung legt einen Eintrag an oder löscht ihn (max-age=0), Lesen gibt „a=b; c=d“.
    const jar = new Map(cookie ? [["stack_chrome", "cable"]] : []);
    const writes = [];
    const document = {
      get cookie() { return [...jar].map(([k, v]) => k + "=" + v).join("; "); },
      set cookie(v) {
        writes.push(v);
        const [pair, ...attrs] = v.split("; ");
        const [k, val] = pair.split("=");
        if (attrs.includes("max-age=0")) jar.delete(k);
        else jar.set(k, val);
      },
      readyState: "complete",
      documentElement: { dataset, hasAttribute: () => false },
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ setAttribute() {}, addEventListener() {} }),
      head: { appendChild() {} },
      addEventListener() {},
      dispatchEvent() {},
    };
    vm.runInNewContext(src, { window, document, location: { hostname: "app.example.test", search }, localStorage: { getItem: () => null }, CustomEvent: class {} });
    return { dataset, document, writes };
  }
  const plain = load("");
  assert.equal(plain.dataset.chrome, undefined, "ohne Angabe bleibt alles wie es ist");
  const on = load("?x=1&chrome=cable");
  assert.equal(on.dataset.chrome, "cable");
  assert.match(on.document.cookie, /stack_chrome=cable/);
  const later = load("", true);
  assert.equal(later.dataset.chrome, "cable", "das Cookie hält die Vorschau über Seiten hinweg");
  const off = load("?chrome=off", true);
  assert.equal(off.dataset.chrome, undefined);
  assert.ok(off.writes.some((w) => /^stack_chrome=; path=\/; max-age=0/.test(w)));
  assert.doesNotMatch(off.document.cookie, /stack_chrome/);
});

test("WZ-14: <html data-theme-auto> folgt ohne Wahl der Systemeinstellung, schreibt sie nie als Wahl ins Cookie, ein Klick gilt dauerhaft", () => {
  function load({ auto, dark, cookie = null }) {
    const window = {};
    const dataset = {};
    const listeners = [];
    let mediaDark = dark;
    const writes = [];
    const document = {
      get cookie() { return cookie ? "emha_theme=" + cookie : ""; },
      set cookie(v) { writes.push(v); const m = /^emha_theme=(\w+)/.exec(v); if (m) cookie = m[1]; },
      readyState: "complete",
      documentElement: { dataset, hasAttribute: (n) => n === "data-theme-auto" && auto },
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ setAttribute() {}, addEventListener() {} }),
      head: { appendChild() {} },
      addEventListener() {},
      dispatchEvent() {},
    };
    const matchMedia = () => ({ get matches() { return mediaDark; }, addEventListener: (_t, f) => listeners.push(f) });
    vm.runInNewContext(src, { window, document, matchMedia, location: { hostname: "app.example.test", search: "" }, localStorage: { getItem: () => null }, CustomEvent: class {} });
    return { window, dataset, writes, listeners, setSystem: (v) => { mediaDark = v; listeners.forEach((f) => f()); } };
  }
  const sys = load({ auto: true, dark: true });
  assert.equal(sys.dataset.theme, "dark", "System dunkel, keine Wahl: dunkel");
  assert.equal(sys.writes.filter((w) => w.startsWith("emha_theme")).length, 0, "die Systemvorgabe wird nicht als Wahl gespeichert");
  sys.setSystem(false);
  assert.equal(sys.dataset.theme, undefined, "folgt dem Wechsel des Systems");
  sys.window.stackTheme.set("dark");
  assert.equal(sys.dataset.theme, "dark");
  sys.setSystem(false);
  assert.equal(sys.dataset.theme, "dark", "nach einer Wahl nicht mehr dem System");
  assert.ok(sys.writes.some((w) => w.startsWith("emha_theme=dark")));

  assert.equal(load({ auto: true, dark: true, cookie: "light" }).dataset.theme, undefined, "gespeicherte Wahl schlägt das System");
  assert.equal(load({ auto: false, dark: true }).dataset.theme, undefined, "ohne data-theme-auto bleibt es hell");
  assert.equal(load({ auto: true, dark: false }).dataset.theme, undefined);
});
