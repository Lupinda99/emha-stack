"use strict";
// Schrank-Oberfläche in einer Browser-Attrappe: lädt die klassischen Skripte in der Reihenfolge der index.html in EINEN
// Kontext — wie im Browser teilen sie sich den globalen Bereich, ein doppelt vergebener Name oder ein Zugriff vor der
// Deklaration fällt hier auf. Es gibt kein echtes DOM: geprüft wird das erzeugte Markup.
//   const ui = loadRacksUi({ canWrite: true }); ui.run("rackSideHtml(__ws)", { __ws: ws })
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PUB = path.join(__dirname, "..", "public");
const read = (f) => fs.readFileSync(path.join(PUB, f), "utf8");
// Aus der index.html: alles, was zur Schrankansicht gehört.
const scripts = () => [...read("index.html").matchAll(/<script src="\/((?:racks?-[\w-]+|app-racks)\.js)/g)].map((m) => m[1]);

const TYPE_LABELS = { switch: "Switch", router: "Router", firewall: "Firewall", server: "Server", patchpanel: "Patchfeld", ups: "USV", other: "Sonstiges" };

function loadRacksUi({ canWrite = true, storage = {}, width = 1600 } = {}) {
  const store = new Map(Object.entries(storage));
  const none = { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null };
  const win = { addEventListener() {}, innerWidth: width, innerHeight: 900, scrollY: 0, matchMedia: () => ({ matches: width <= 640, addEventListener() {} }), location: { hash: "" } };
  win.window = win;
  const ctx = vm.createContext({
    window: win, console, setTimeout, clearTimeout, URLSearchParams, location: win.location,
    document: { ...none, body: { appendChild() {} }, documentElement: {}, createElement: () => ({ ...none, dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } }) },
    history: { pushState() {}, replaceState() {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
    crypto: { getRandomValues: (a) => a },
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    stackIcon: () => "<svg></svg>",
    view: none, routeTurn: 0, meState: { canWrite, isAdmin: canWrite }, can: () => canWrite, TYPE_LABELS, CABLE_TYPES: ["Cat6a", "Cat7"],
  });
  for (const f of scripts()) vm.runInContext(read(f).replace('typeof window !== "undefined" ? window : globalThis', "window"), ctx, { filename: f });
  const run = (code, vars = {}) => {
    Object.assign(ctx, vars);
    return vm.runInContext(code, ctx);
  };
  return { ctx, win, store, run };
}

module.exports = { loadRacksUi, racksScripts: scripts };
