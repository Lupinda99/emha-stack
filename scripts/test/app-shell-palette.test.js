"use strict";
// shared/app-shell.js (Befehlspalette/Kürzel, Design-Runde 3): einzelne Funktionen aus der
// Browser-Datei herauslösen und im vm-Kontext prüfen — die Datei selbst ist ein IIFE ohne Exporte.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "app-shell.js"), "utf8");

// Quelltext einer Funktion bzw. Konstante samt passender Klammern.
function extract(name) {
  const fn = SRC.indexOf(`function ${name}(`);
  if (fn >= 0) {
    let i = SRC.indexOf("{", fn), depth = 0;
    for (; i < SRC.length; i++) {
      if (SRC[i] === "{") depth++;
      else if (SRC[i] === "}" && --depth === 0) break;
    }
    return SRC.slice(fn, i + 1);
  }
  const m = new RegExp(`const ${name} = [^\\n]*;`).exec(SRC);
  assert.ok(m, `${name} nicht gefunden`);
  return m[0];
}

function load(names, globals = {}) {
  const ctx = vm.createContext({ ...globals });
  vm.runInContext(names.map(extract).join("\n") + `\nthis.__out = { ${names.filter((n) => SRC.includes(`function ${n}(`)).join(", ")} };`, ctx);
  return ctx.__out;
}

// Minimaler DOM-Ersatz: querySelectorAll liefert nur Knoten, die zum Selektor passen — ein
// `[data-shortcut="new"]` im Selektor verlangt das Attribut, sonst reicht die Klasse btn-primary.
function fakeDocument(nodes) {
  const main = {
    querySelectorAll(sel) {
      return nodes.filter((n) => (sel.includes('[data-shortcut="new"]') ? n.shortcut === "new" : /btn-primary/.test(sel) && n.primary));
    },
  };
  return { querySelector: (s) => (s === "main" ? main : null) };
}
const node = (label, opts) => ({ label, disabled: false, closest: () => null, getClientRects: () => [1], ...opts });

test("Kürzel n / ?neu=1: ein .btn-primary ohne data-shortcut wird NICHT ausgelöst", () => {
  const run = node("Jetzt ausführen", { primary: true });
  const { primaryAction } = load(["SHORTCUT_NEW", "isVisible", "primaryAction"], { document: fakeDocument([run]) });
  assert.equal(primaryAction(), null);
});

test("Kürzel n: der sichtbare Anlegen-Knopf mit data-shortcut=\"new\" wird gewählt", () => {
  const hidden = node("Kunde anlegen", { primary: true, shortcut: "new", getClientRects: () => [] });
  const create = node("Ticket anlegen", { primary: true, shortcut: "new" });
  const { primaryAction } = load(["SHORTCUT_NEW", "isVisible", "primaryAction"], { document: fakeDocument([hidden, create]) });
  assert.equal(primaryAction().label, "Ticket anlegen");
});

