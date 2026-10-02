"use strict";
// Nachbesserung Welle G (Befund 1): die Kennzahlen „Offene Alarme“ und „Geräte offline“ im Dashboard dürfen
// Nutzer ohne das Recht „RMM ansehen“ (rmm.view) nicht erscheinen. Die Console meldet, welche Rechte dem Nutzer
// fehlen (`restricted` in /api/console/attention); eine Kachel mit data-perm, die so ein Recht braucht, bleibt weg.
// Liegt hier, weil die Prüfung Markup UND Skript des Dashboards liest. Die Funktion renderKpis läuft echt im
// vm-Kontext (Technik wie app-shell-palette.test.js), nur der DOM ist ein Ersatz.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "dashboard", "index.html"), "utf8");
const SRC = fs.readFileSync(path.join(ROOT, "dashboard", "app.js"), "utf8");

function extractFunction(name) {
  const at = SRC.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} nicht gefunden`);
  let i = SRC.indexOf("{", at), depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}" && --depth === 0) break;
  }
  return SRC.slice(at, i + 1);
}
function extractConst(name) {
  const m = new RegExp(`const ${name} = [^\\n]*;`).exec(SRC);
  assert.ok(m, `${name} nicht gefunden`);
  return m[0];
}

// Die Kennzahlen-Zeilen so, wie das Markup sie anlegt: <li data-kpi=… data-module=… data-perm=…>
function kpiRows() {
  const grid = HTML.slice(HTML.indexOf('id="kpi-grid"'));
  const rows = [];
  for (const m of grid.matchAll(/<li data-kpi="([\w-]+)"([^>]*)>/g)) {
    const attr = (name) => (new RegExp(`${name}="([^"]*)"`).exec(m[2]) || [])[1];
    rows.push({ kpi: m[1], module: attr("data-module"), perm: attr("data-perm") });
  }
  return rows;
}

function tile() {
  const part = () => ({ textContent: "" });
  const parts = { ".kpi": null, ".kpi-value": part(), ".kpi-meta": part() };
  const kpi = { classList: { remove() {}, add() {} }, querySelector: (sel) => parts[sel] };
  parts[".kpi"] = kpi;
  return kpi;
}

// renderKpis über den echten Quelltext; `restricted` und `allowed` bestimmen, was der Nutzer sieht.
function render({ loaded = true, restricted = [], allowed = null } = {}) {
  const rows = kpiRows().map((r) => ({ dataset: { kpi: r.kpi, ...(r.module ? { module: r.module } : {}), ...(r.perm ? { perm: r.perm } : {}) }, hidden: false, _tile: tile() }));
  rows.forEach((li) => { li.querySelector = () => li._tile; });
  const queue = { loaded, available: true, mineAvailable: true, restricted, items: [], mine: [] };
  const ctx = vm.createContext({
    queue,
    document: { querySelectorAll: () => rows },
    PRESETS: { mine: { source: "mine" }, sla: {}, alarms: {}, runbooks: {}, offline: {} },
    moduleAllowed: (slug) => !slug || !allowed || allowed.has(slug),
    presetItems: () => [],
    countBy: () => ({ critical: 0, warning: 0, info: 0 }),
    kpiMeta: () => "",
  });
  vm.runInContext(`${extractConst("lacksRight")}\n${extractFunction("renderKpis")}\nthis.renderKpis = renderKpis;`, ctx);
  ctx.renderKpis();
  return Object.fromEntries(rows.map((li) => [li.dataset.kpi, !li.hidden]));
}

test("Markup: genau „Offene Alarme“ und „Geräte offline“ verlangen das Recht rmm.view", () => {
  const rows = kpiRows();
  assert.deepEqual(rows.map((r) => r.kpi), ["sla", "alarms", "runbooks", "offline"]);
  assert.deepEqual(rows.filter((r) => r.perm).map((r) => `${r.kpi}:${r.perm}`), ["alarms:rmm.view", "offline:rmm.view"]);
});

test("Nutzer MIT dem Recht (restricted leer): alle Kennzahlen sichtbar wie vorher", () => {
  assert.deepEqual(render({ restricted: [] }), { sla: true, alarms: true, runbooks: true, offline: true });
});

test("Nutzer OHNE das Recht (restricted: rmm.view): Offene Alarme und Geräte offline fehlen, die übrigen bleiben", () => {
  assert.deepEqual(render({ restricted: ["rmm.view"] }), { sla: true, alarms: false, runbooks: true, offline: false });
});

test("ein anderes fehlendes Recht verbirgt nichts; vor dem Laden (noch keine Antwort) bleibt alles sichtbar", () => {
  assert.deepEqual(render({ restricted: ["doku.secrets"] }), { sla: true, alarms: true, runbooks: true, offline: true });
  assert.deepEqual(render({ loaded: false, restricted: [] }), { sla: true, alarms: true, runbooks: true, offline: true });
});

test("fehlt der Zugang zu doku, fehlt „Geräte offline“ weiterhin (Modulregel bleibt neben der Rechteregel)", () => {
  assert.deepEqual(render({ restricted: [], allowed: new Set(["tickets", "runbooks"]) }), { sla: true, alarms: true, runbooks: true, offline: false });
});

test("das Skript übernimmt `restricted` aus der Antwort der Queue und setzt es bei einem Fehler zurück", () => {
  assert.match(SRC, /queue\.restricted = queue\.available && Array\.isArray\(data\.restricted\)/);
  assert.match(SRC, /restricted: \[\], mineOn: false/, "Fehlerfall setzt die Liste zurück");
});

test("app.js hat sich geändert: ?v= im Markup neu", () => {
  assert.doesNotMatch(HTML, /app\.js\?v=20261002-wC/);
  assert.match(HTML, /<script src="\/app\.js\?v=[\w-]+"><\/script>/);
});
