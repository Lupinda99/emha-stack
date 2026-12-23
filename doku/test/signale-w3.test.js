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
  // Ohne „RMM ansehen“ schickt der Server null: kein „kein Agent“ behaupten.
  assert.equal(cell({ devicesTotal: 12, agentsTotal: null, agentsOffline: null }), "12 Geräte");
  const quiet = vm.runInContext(`kundenDevicesCell({devicesTotal:3,agentsTotal:3,agentsOffline:0})`, ctx);
  assert.match(quiet, /st-ok is-quiet/, "gesund ist leise");
});

// --- DK-07: leere Flotte, Nullzeilen eingeklappt --------------------------------------------------------------------------------
function loadFleet() {
  const H = require("../public/rmm-health-map.js");
  const ctx = load(["rmm-fleet-ui.js", "rmm-dashboard-ui.js"], {
    window: { dokuRmmHealth: H }, can: () => true, rmmIcon: () => "", rmmClock: () => "12:00", RMM_PLURAL_DEVICES: (n) => `${n} Geräte`,
    rmmCustomerStripe: () => "", rmmCountLinksHtml: () => "", document: {}, stackIcon: { svg: () => "" },
  });
  return { ctx, H };
}
// Jede Zeile des Katalogs hat in der Antwort des Servers eine Zahl (auch 0); die übergebenen Werte überschreiben sie.
const ZERO_VALUES = Object.fromEntries(require("../public/rmm-health-map.js").ROWS.filter((r) => r.kind !== "config").map((r) => [r.key, 0]));
const SUM = (values, buckets = { ok: 9, warning: 2, critical: 0, offline: 1 }) => ({
  generatedAt: "2026-12-17T10:00:00Z", devices: 12, agentDevices: 12, agents: { total: 12 }, buckets, counts: {}, values: { ...ZERO_VALUES, ...values }, available: { backup: false, av: false, sw: true }, customers: [],
});

test("Gerätegesundheit: nur Zeilen mit Wert stehen offen, die Nullzeilen eingeklappt dahinter", () => {
  const { ctx } = loadFleet();
  ctx.__sum = SUM({ "alarme-warnung": 2, offline: 1, updates: 3 });
  const html = vm.runInContext(`rmmProblemCardHtml(__sum, { scope: "global", extra: {} })`, ctx);
  const [offen, zu] = html.split('<details class="fold is-plain problem-zero">');
  assert.ok(zu, "es gibt eine eingeklappte Gruppe");
  assert.match(offen, /Warnungen/);
  assert.doesNotMatch(offen, /Server offline/, "eine Nullzeile steht nicht offen da");
  assert.doesNotMatch(offen, /problem-group">✕ Fehlerhaft/, "eine Gruppe ohne Wert hat keine Überschrift");
  assert.match(zu, /Server offline/);
  assert.match(text(zu), /^\d+ Prüfungen ohne Befund/);
});

test("Gerätegesundheit: ohne jeden Befund steht „Nichts auffällig“ und alle Zeilen eingeklappt, nie grün", () => {
  const { ctx } = loadFleet();
  ctx.__sum = SUM({});
  const html = vm.runInContext(`rmmProblemCardHtml(__sum, { scope: "global", extra: {} })`, ctx);
  assert.match(html, /Nichts auffällig/);
  assert.doesNotMatch(html, /st-ok/);
  assert.match(html, /<details class="fold is-plain problem-zero">/);
});

test("RMM-Dashboard: leere Flotte = eine Einstiegskarte mit dem einen Hauptknopf; Suche erst ab sechs Kunden", () => {
  const { ctx } = loadFleet();
  ctx.__empty = SUM({}, { ok: 0, warning: 0, critical: 0, offline: 0 });
  assert.equal(vm.runInContext(`rmmFleetEmpty(__empty)`, ctx), true);
  assert.equal(vm.runInContext(`rmmFleetEmpty(${JSON.stringify(SUM({}))})`, ctx), false);
  const card = vm.runInContext(`rmmFirstAgentCardHtml()`, ctx);
  assert.equal((card.match(/btn-primary/g) || []).length, 1, "genau ein Hauptknopf");
  assert.match(card, /href="#\/kunden"/);
  const cust = (n) => ({ customers: Array.from({ length: n }, (_, i) => ({ id: i + 1, name: "K" + i, devices: 1, agentDevices: 1, agents: { online: 1 }, buckets: { ok: 1, warning: 0, critical: 0, offline: 0 } })) });
  ctx.__c5 = cust(5); ctx.__c6 = cust(6);
  assert.doesNotMatch(vm.runInContext(`rmmCustomerListCardHtml(__c5)`, ctx), /rmm-cust-q/, "bis fünf Kunden kein Suchfeld");
  assert.match(vm.runInContext(`rmmCustomerListCardHtml(__c6)`, ctx), /rmm-cust-q/);
});

test("Kundenliste (SQL): devices_total zählt dieselben Zeilen wie der Reiter Geräte (customer-tab-counts.js)", () => {
  // DB-Tests laufen lokal nicht (kein Postgres): die Bedingungen stehen in beiden Abfragen gleich da, Tabellen und Spalten gibt es
  // in migrations/ (racks.customer_id, devices.rack_id, general_devices.linked_device_id TEXT, rmm_agents.general_device_id).
  const risks = fs.readFileSync(path.join(__dirname, "..", "routes", "customers.js"), "utf8");
  const tabs = fs.readFileSync(path.join(__dirname, "..", "customer-tab-counts.js"), "utf8");
  const sel = /AS devices_total/.exec(risks);
  assert.ok(sel, "devices_total fehlt");
  const block = risks.slice(risks.lastIndexOf("-- Dieselbe Zahl", sel.index), sel.index);
  assert.match(block, /FROM general_devices g WHERE g\.customer_id = c\.id/, "Doku-Geräte");
  assert.match(block, /FROM devices d JOIN racks r ON r\.id = d\.rack_id[\s\S]*gd2\.linked_device_id = d\.id::text/, "Schrankgeräte ohne Doku-Datensatz");
  assert.match(block, /FROM rmm_agents a2[\s\S]*a2\.general_device_id IS NULL AND a2\.status NOT IN \('revoked', 'disabled'\)/, "Agenten ohne Gerät");
  // Agenten ohne Gerät nur mit rmm.view, wie am Reiter (includeAlarme): Schlussreview W3.
  assert.match(risks, /const withAgents = [^\n]*hasPermission\(req, "rmm\.view"\)/);
  assert.match(block, /\$\{withAgents \? `\+ \(SELECT count\(\*\)::int FROM rmm_agents a2/);
  assert.match(tabs, /\$\{includeAlarme \? `, \(SELECT count\(\*\)::int FROM rmm_agents a WHERE/);
  for (const frag of ["gd2.linked_device_id = d.id::text", "a.general_device_id IS NULL", "a.status NOT IN ('revoked', 'disabled')"]) {
    assert.ok(tabs.includes(frag), `customer-tab-counts.js: ${frag}`);
  }
});
