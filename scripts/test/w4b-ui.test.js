"use strict";
// Nachbesserungen aus dem Live-Test 2026-09-30 (Welle 4b), soweit sie App-übergreifend oder in Apps
// ohne eigenes Testverzeichnis liegen (labels, doku-Oberfläche, zentrales CSS).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");

test("F16: legend.sr-only behält 1px trotz .field-group > legend { width: 100% }", () => {
  const css = read("shared", "tokens.css");
  const rule = css.match(/\.field-group > legend\.sr-only,\s*legend\.sr-only \{([^}]*)\}/);
  assert.ok(rule, "Regel fehlt");
  assert.match(rule[1], /width: 1px;/);
  assert.match(rule[1], /height: 1px;/);
  // Die Regel muss NACH der breiten Legende stehen oder höhere Spezifität haben: (0,2,1) > (0,1,1).
  assert.ok(css.indexOf(".field-group > legend.sr-only") > css.indexOf(".field-group > legend {"));
});

test("F15: labels nennt den Grund für gesperrte Vorlagen-Knöpfe sichtbar und per aria-describedby", () => {
  const html = read("labels", "public", "index.html");
  const js = read("labels", "public", "app.js");
  assert.match(html, /id="template-needs-hint" class="hint hidden" role="status"/);
  assert.match(js, /setAttribute\("aria-describedby", "template-needs-hint"\)/);
  assert.match(js, /hintEl\.textContent = reasons\.join\(" "\)/);
  assert.match(js, /window\.stackPerms\.init\(me\); syncTemplateButtons\(\);/, "nach der Rechte-Antwort neu abgleichen");
});

test("F9: doku zeigt für den Schnellscan bei Demo-Kunden einen gesperrten Knopf mit sichtbarem Grund", () => {
  const js = read("doku", "public", "rmm-av-ui.js");
  const fn = js.slice(js.indexOf("function avScanButtonHtml"), js.indexOf("function avTableHtml"));
  assert.match(fn, /if \(!can\("rmm\.command\.service"\)\) return "";/);
  assert.match(fn, /Im Demo-Kunden nicht möglich/);
  assert.match(fn, /disabled aria-describedby="\$\{id\}"/);
  assert.match(fn, /class="text-xs muted" id="\$\{id\}"/);
});

test("F14: leerer Hash mit ?customer= öffnet in doku den Kunden", () => {
  const { planDeepLink } = require(path.join(ROOT, "doku", "public", "deep-link.js"));
  const uuid = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
  const plan = planDeepLink("/", `?customer=${uuid}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(7, ""), "/kunden/7");
});

test("F8: doku unterscheidet fehlenden App-Zugang von einer Störung", () => {
  const js = read("doku", "public", "app.js");
  assert.match(js, /async function noAppAccessHtml\(err\)/);
  assert.match(js, /accessOrMissingHtml\(err\) \|\| \(await noAppAccessHtml\(err\)\)/);
  assert.match(js, /opaqueredirect/);
});
