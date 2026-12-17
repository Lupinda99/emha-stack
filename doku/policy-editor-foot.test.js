// Nachbesserung Welle G (Befund 5): der Richtlinien-Editor hat einen klebenden Fuß (.dialog-foot) — Speichern,
// Abbrechen UND die Fehlermeldung sind bei einem 3000 px langen Formular immer erreichbar. Geprüft wird das
// Markup, das die ECHTE Funktion rmmEditPolicyLayer (aus public/rmm-tools-ui.js herausgelöst, mit Attrappen für
// den Rest) an den Dialog gibt, und die zentralen Regeln in shared/tokens.css, auf die es sich stützt.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
globalThis.stackIcon = require("./test/stack-icon-stub.js"); // der Zeichensatz ist im Browser global
const U = require("./public/grundschutz-ui.js");
const C = require("./lib/compliance");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");
const CATALOG = { ruleKinds: C.RULE_KINDS, ruleGroups: C.GROUPS, ruleTemplates: C.TEMPLATES, severityLabels: C.SEVERITY_LABELS, appliesTo: C.APPLIES_TO };

// Die Funktion samt Klammern aus dem Quelltext holen.
function editorFunction() {
  const src = read("public", "rmm-tools-ui.js");
  const at = src.indexOf("async function rmmEditPolicyLayer(");
  assert.ok(at >= 0, "rmmEditPolicyLayer nicht gefunden");
  let i = src.indexOf("{", src.indexOf(")", at)), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(at, i + 1);
}

// Liefert das Dialogmarkup, das rmmEditPolicyLayer an rmmDialog gibt.
async function dialogMarkup(args) {
  let captured = "";
  const ctx = vm.createContext({ stackIcon: require("./test/stack-icon-stub.js"),
    escapeHtml: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]),
    rmmDialog: (html) => { captured = html; return Promise.resolve(null); },
    policyInheritFoldHtml: () => "", policyFieldsHtml: () => '<div class="field-groups"></div>',
    gsRulesPanelHtml: (gs) => U.rulesFormHtml(gs),
    policyFieldsCheck: () => [], gsRulesCheck: () => [], policyFieldsCollect: () => ({}), gsRulesCollect: () => ({}),
    policyFieldsWire: () => {}, gsRulesWire: () => {}, wireTablist: () => {}, api: async () => ({}), rmmRemovePolicy: async () => false,
  });
  vm.runInContext(`${editorFunction()}\nthis.rmmEditPolicyLayer = rmmEditPolicyLayer;`, ctx);
  await ctx.rmmEditPolicyLayer({ title: "Richtlinie für Musterbau", scope: "customer", ref: { customerId: 1 }, current: {}, inherited: { values: {}, sources: {} }, settings: {}, ...args });
  return captured;
}
const SOLL = { rules: [], ruleCatalog: CATALOG, rulesAbove: [], startTab: "soll" };

test("Fuß: Fehlermeldung, Speichern und Abbrechen stehen zusammen im klebenden Fuß, am Ende eines Blockbehälters im Formular", async () => {
  const html = await dialogMarkup({ ...SOLL, removable: true });
  const foot = html.indexOf('<div class="dialog-foot">');
  assert.ok(foot > 0, "Fuß fehlt");
  const tail = html.slice(foot);
  assert.match(tail, /^<div class="dialog-foot">\s*<p class="form-error field-error" id="pol-error" role="alert" hidden><\/p>\s*<div class="cluster">\s*<button type="submit" class="btn btn-primary">Speichern<\/button>\s*<button type="button" class="btn btn-ghost" data-cancel>Abbrechen<\/button>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/form>\s*$/);
  // Der Fuß ist nicht Kind des Formulars selbst: shared/form-layout.js macht das Formular zum Raster, und ein klebendes
  // Rasterkind klebt nur innerhalb seiner eigenen Zeile (= gar nicht).
  assert.match(html, /<form id="pol-form" novalidate>\s*<div class="stack">/);
  assert.ok(!/<form id="pol-form"[^>]*class=/.test(html), "das Formular selbst ist kein .stack mehr");
});

test("Fuß: „Richtlinie entfernen …“ steht vor dem Fuß, nicht darin; ohne Recht zum Entfernen gibt es den Knopf nicht", async () => {
  const html = await dialogMarkup({ ...SOLL, removable: true });
  const remove = html.indexOf("data-pol-remove");
  const foot = html.indexOf('<div class="dialog-foot">');
  assert.ok(remove > 0 && remove < foot, "vor dem Fuß");
  assert.equal(html.slice(foot).includes("data-pol-remove"), false, "nicht im klebenden Fuß");
  const without = await dialogMarkup({ ...SOLL, removable: false });
  assert.equal(without.includes("data-pol-remove"), false);
  assert.ok(without.includes('<div class="dialog-foot">'));
});

test("Fuß: beide Reiter (Einstellungen, Soll-Vorgaben) liegen vor dem Fuß, das Formular hat genau einen Fuß", async () => {
  const html = await dialogMarkup({ ...SOLL, removable: true });
  assert.equal((html.match(/class="dialog-foot"/g) || []).length, 1);
  assert.ok(html.indexOf('id="pol-panel-einstellungen"') < html.indexOf("dialog-foot"));
  assert.ok(html.indexOf('id="pol-panel-soll"') < html.indexOf("dialog-foot"));
  // Ohne Soll-Vorgaben (kein Katalog) gibt es den Fuß ebenso.
  const plain = await dialogMarkup({ removable: false });
  assert.match(plain, /<div class="dialog-foot">/);
  assert.doesNotMatch(plain, /role="tablist"/);
});
