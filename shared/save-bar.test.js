// shared/save-bar.js: Stand eines Formulars (ohne DOM) — wann gilt es als geändert?
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { snapshot } = require("./save-bar.js");

const input = (name, value, extra) => Object.assign({ name, type: "text", value }, extra);
const check = (name, checked) => ({ name, type: "checkbox", checked, value: "on" });

test("gleicher Stand → gleicher Schnappschuss; Textänderung und Haken ändern ihn", () => {
  const a = [input("name", "Muster"), check("closed", false)];
  const base = snapshot(a);
  assert.equal(snapshot([input("name", "Muster"), check("closed", false)]), base);
  assert.notEqual(snapshot([input("name", "Muster2"), check("closed", false)]), base);
  assert.notEqual(snapshot([input("name", "Muster"), check("closed", true)]), base);
});

test("Knöpfe und data-save-ignore zählen nicht; Geheimnisfelder schon", () => {
  const base = snapshot([input("a", "1")]);
  assert.equal(snapshot([input("a", "1"), { name: "go", type: "submit", value: "x" }, { name: "b", type: "button", value: "y" }]), base);
  assert.equal(snapshot([input("a", "1"), { id: "logo", type: "file", files: [], dataset: { saveIgnore: "" } }]), base);
  assert.notEqual(snapshot([input("a", "1"), { name: "pw", type: "password", value: "neu" }]), base);
});

test("Radio-Gruppe: Wechsel der Auswahl wird erkannt", () => {
  const r = (v, c) => ({ name: "kind", type: "radio", value: v, checked: c });
  assert.notEqual(snapshot([r("smtp", true), r("m365", false)]), snapshot([r("smtp", false), r("m365", true)]));
});

test("Felder ohne Namen und Id werden ignoriert, leere Liste ist leer", () => {
  assert.equal(snapshot([{ type: "text", value: "x" }]), "");
  assert.equal(snapshot([]), "");
  assert.equal(snapshot(undefined), "");
});

test("Während des Speicherns Getipptes bleibt ungespeichert: Grundlage ist der Stand beim Klick", () => {
  const src = require("node:fs").readFileSync(require.resolve("./save-bar.js"), "utf8");
  const save = /async function save\(ev\) \{[\s\S]*?\n    \}\n/.exec(src)[0];
  assert.ok(save.indexOf("const sent = snapshot(form.elements)") < save.indexOf("await o.onSave()"), "Stand vor onSave gemerkt");
  assert.match(save, /base = sent;/);
  assert.doesNotMatch(save, /await o\.onSave\(\);\s*base = snapshot/);
});
