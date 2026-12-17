"use strict";
// Signale und Wörter (Design-Welle 3, doku-b): Doku-Lücken sind keine Alarme (DK-04/ID-05), die Kundenliste trennt dokumentierte
// Geräte von Agenten (DK-05). Die Browserskripte laufen in einem vm-Kontext mit den wenigen Globals, die sie brauchen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PUBLIC = path.join(__dirname, "..", "public");
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

function load(files, extra = {}) {
  const ctx = vm.createContext({ escapeHtml: esc, stackText: { LOADING: "Lädt …" }, ...extra });
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(PUBLIC, f), "utf8"), ctx, { filename: f });
  return ctx;
}

test("Reifegrad: Lücken sind gelb (Warnung), nie rot; gut gepflegt ist leise", () => {
  const ctx = load(["completeness-ui.js"]);
  const lv = (n) => vm.runInContext(`completenessLevel(${n})`, ctx);
  assert.equal(lv(10).word, "lückenhaft");
  assert.match(lv(10).cls, /st-warn/);
  assert.doesNotMatch(lv(10).cls, /st-crit/);
  assert.match(lv(70).cls, /st-none/);
  assert.match(lv(90).cls, /st-ok is-quiet/);
  for (const n of [0, 59, 60, 84, 85, 100]) assert.doesNotMatch(lv(n).cls, /st-crit/, `Reifegrad ${n} % ist nie rot`);
});

test("Kunde › Überblick: drei Lücken offen, Rest in der Prüfliste; offen = „○ offen“, nie „✗“", async () => {
  const checks = [
    ...Array.from({ length: 2 }, (_, i) => ({ key: "ok" + i, label: "Erfüllt " + i, ok: true })),
    ...Array.from({ length: 6 }, (_, i) => ({ key: "lk" + i, label: "Lücke " + i, ok: false, hint: "Hinweis", tab: "users" })),
  ];
  const box = { innerHTML: "", querySelector: () => ({ addEventListener() {}, querySelector: () => ({}) }) };
  const meta = { innerHTML: "" };
  const doc = { getElementById: (id) => (id === "co-completeness" ? box : id === "co-docu-level" ? meta : null) };
  const ctx = load(["completeness-ui.js", "customer-overview-ui.js"], {
    document: doc, api: async () => ({ score: 25, checks }), dpRouteMoved: () => false, meState: {}, AUDIT_ENTITY_LABELS: {}, AUDIT_ACTION_LABELS: {},
  });
  await vm.runInContext(`coMountCompleteness(5, 1)`, ctx);
  const html = box.innerHTML;
  const [offen, voll] = html.split("<details");
  assert.equal((offen.match(/reifegrad-item/g) || []).length, 3, "nur drei Lücken stehen offen da");
  assert.equal((voll.match(/<li class="reifegrad-item/g) || []).length, 8, "die Prüfliste dahinter zeigt alle Prüfungen");
  assert.match(text(html), /Alle 8 Prüfungen anzeigen \(3 weitere Lücken\)/);
  assert.doesNotMatch(html, /✗/);
  assert.doesNotMatch(html, /reifegrad-mark st-text st-crit/);
  assert.match(html, /st-none" aria-hidden="true">○ offen</);
  assert.match(meta.innerHTML, /st-warn/);
});

test("Kundenliste: Geräte nennt dokumentierte Geräte und Agenten getrennt (DK-05)", () => {
  const ctx = load(["app-customers.js"]);
  const cell = (risk) => text(vm.runInContext(`kundenDevicesCell(${JSON.stringify(risk)})`, ctx));
  assert.equal(cell({ devicesTotal: 40, agentsTotal: 0, agentsOffline: 0 }), "40 Geräte · kein Agent", "40 dokumentierte Geräte ohne Agent sehen nicht aus wie keine Geräte");
  assert.equal(cell({ devicesTotal: 12, agentsTotal: 10, agentsOffline: 0 }), "12 Geräte · ✓ 10 Agenten erreichbar");
  assert.equal(cell({ devicesTotal: 12, agentsTotal: 10, agentsOffline: 2 }), "12 Geräte · ✕ 2 von 10 Agenten offline");
  assert.equal(cell({ devicesTotal: 1, agentsTotal: 1, agentsOffline: 0 }), "1 Gerät · ✓ 1 Agent erreichbar");
  assert.equal(cell({ devicesTotal: 0, agentsTotal: 0, agentsOffline: 0 }), "keine Geräte");
  const quiet = vm.runInContext(`kundenDevicesCell({devicesTotal:3,agentsTotal:3,agentsOffline:0})`, ctx);
  assert.match(quiet, /st-ok is-quiet/, "gesund ist leise");
});
