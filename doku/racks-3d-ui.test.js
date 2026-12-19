"use strict";
// Schrank Stufe 3, 3D: die Oberfläche (public/racks-3d-ui.js) in einer vm-Attrappe — Panel-Markup, Auswahlleiste,
// Verdrahtung (Liste → Auswahl, Legende, Ansichtsknöpfe), Hinweis bei Ladefehler/ohne WebGL — plus die
// Anbindung in app-racks.js, app.js und styles.css (Quelltext).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const Lay = require("./public/racks-3d-layout.js");
const Cables = require("./public/racks-cables.js");
const Lib = require("./public/racks-library.js");
const M = require("./public/racks-model.js");

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function dev(id, over) {
  const d = { id, name: `Gerät ${id}`, type: "switch", position_u: id, height_u: 1, port_count: 4, sfp_port_count: 0, power_port_count: 0, mount_side: "front", depth_mm: 300, library_model: null, ports: [], ...over };
  for (let i = 1; i <= d.port_count; i++) d.ports.push({ id: id * 100 + i, port_number: i, kind: "rj45", label: "" });
  return d;
}
const devices = [dev(1, { name: "Core <1>" }), dev(2, { type: "server" })];
const connections = [
  { id: 7, port_a_id: 101, port_b_id: 201, purpose: "daten" },
  { id: 8, port_a_id: 102, port_b_id: 999, purpose: "uplink" },
];
const rack = { id: 5, name: "R", height_u: 6, depth_mm: null };

// Ein sehr kleines Element: Attribute, Ereignisse, innerHTML
function el(attrs = {}) {
  const handlers = {};
  const node = {
    dataset: attrs.dataset || {},
    attrs: {},
    hidden: false,
    title: "",
    innerHTML: "",
    classes: new Set(),
    handlers,
    addEventListener: (t, fn) => (handlers[t] = fn),
    setAttribute(k, v) { node.attrs[k] = v; },
    classList: { toggle(c, on) { on ? node.classes.add(c) : node.classes.delete(c); } },
    querySelector: () => null,
    focus() { node.focused = true; },
    remove() { node.removed = true; },
    click() { handlers.click && handlers.click(); },
  };
  return node;
}

function load() {
  const state = { replaced: [] };
  const window = { dokuRack3dLayout: Lay, dokuRackCables: Cables, dokuRackLibrary: Lib, dokuRackModel: M, location: { hash: "#/schrank/5?seite=3d" } };
  const ctx = vm.createContext({
    window,
    console: { error() {}, log() {} },
    document: {},
    history: { replaceState: (_a, _b, h) => { state.replaced.push(h); window.location.hash = h; } },
    escapeHtml,
    TYPE_LABELS: { switch: "Switch", server: "Server" },
    rackPeerFor: () => null,
  });
  vm.runInContext("const rackHiddenPurposes = new Set();", ctx);
  vm.runInContext(read("racks-3d-ui.js") + "\n;globalThis.__api = { rack3dClose, rack3dViewFrom, rack3dHash, rack3dPanelHtml, rack3dInfoHtml, rack3dNoticeHtml, wireRack3d, rack3dSyncLegend, get sel() { return rack3dSelection; }, set sel(v) { rack3dSelection = v; }, get viewKey() { return rack3dViewKey; }, set viewKey(v) { rack3dViewKey = v; }, hidden: rackHiddenPurposes };", ctx, { filename: "racks-3d-ui.js" });
  return { api: ctx.__api, state, window };
}

test("rack3dViewFrom/rack3dHash: nur bekannte Blickrichtungen, Adresse nennt die Ansicht", () => {
  const { api } = load();
  assert.equal(api.rack3dViewFrom("top"), "top");
  assert.equal(api.rack3dViewFrom("quatsch"), "iso");
  assert.equal(api.rack3dViewFrom(undefined), "iso");
  assert.equal(api.rack3dHash(rack), "#/schrank/5?seite=3d");
  api.viewKey = "side";
  assert.equal(api.rack3dHash(rack), "#/schrank/5?seite=3d&blick=side");
});

test("rack3dPanelHtml: fünf Ansichtsknöpfe, Bühne mit Tastaturzugang, Geräte- und Kabelliste, Hinweis zur Tiefe", () => {
  const { api } = load();
  const html = api.rack3dPanelHtml(rack, devices, connections);
  assert.equal((html.match(/data-rack3d-view="/g) || []).length, 5);
  for (const [key, label] of [["iso", "Iso"], ["front", "Vorn"], ["rear", "Hinten"], ["side", "Seite"], ["top", "Oben"]]) {
    assert.match(html, new RegExp(`data-rack3d-view="${key}"[^>]*>${label}</button>`));
  }
  assert.match(html, /class="seg-btn is-active" aria-pressed="true" data-rack3d-view="iso"/);
  assert.match(html, /id="rack-3d-stage" tabindex="0" role="group"/);
  assert.match(html, /aria-describedby="rack-3d-keys"/);
  assert.match(html, /Pfeiltasten drehen, \+ und − zoomen/);
  assert.equal((html.match(/data-rack3d-device="/g) || []).length, 2, "ein Listenknopf je Gerät");
  assert.equal((html.match(/data-rack3d-cable="/g) || []).length, 2, "ein Listenknopf je Verbindung");
  assert.match(html, /Core &lt;1&gt;/, "Namen maskiert");
  assert.match(html, /Lädt 3D-Ansicht …/);
  assert.match(html, /id="rack-3d-info" role="status" aria-live="polite"/);
  assert.match(html, /nicht eingetragen: die Ansicht rechnet mit 1000 mm/);
  assert.doesNotMatch(api.rack3dPanelHtml({ ...rack, depth_mm: 800 }, devices, connections), /nicht eingetragen/);
  assert.doesNotMatch(html, /style="|onclick=|<script/);
  assert.match(api.rack3dPanelHtml(rack, [], []), /Noch keine Geräte im Schrank/);
  assert.match(api.rack3dPanelHtml(rack, [], []), /Noch keine Verbindungen/);
});

test("rack3dInfoHtml: leer, Gerät, Kabel (mit Wort, Zeichen und Aktionen), Unbekanntes", () => {
  const { api } = load();
  assert.match(api.rack3dInfoHtml(null, rack, devices, connections), /Klicke ein Gerät oder ein Kabel/);
  const dev1 = api.rack3dInfoHtml({ type: "device", id: 1 }, rack, devices, connections);
  assert.match(dev1, /<strong>Core &lt;1&gt;<\/strong>/);
  assert.match(dev1, /Switch · HE 1 · vorn · 300 mm tief/);
  assert.match(dev1, /data-rack3d-act="to2d">In 2D öffnen/);
  assert.match(dev1, /data-rack3d-act="clear"/);
  assert.doesNotMatch(dev1, /data-rack3d-act="open"/);
  const cab = api.rack3dInfoHtml({ type: "cable", id: 8 }, rack, devices, connections);
  assert.match(cab, /<strong>Uplink<\/strong>/);
  assert.match(cab, />U<\/span>/, "Kurzzeichen neben dem Wort");
  assert.match(cab, /data-rack3d-act="open">Verbindung ansehen/);
  assert.match(cab, /anderer Schrank/, "Gegenstelle außerhalb benannt");
  assert.equal(api.rack3dInfoHtml({ type: "device", id: 99 }, rack, devices, connections), "");
  assert.equal(api.rack3dInfoHtml({ type: "cable", id: 99 }, rack, devices, connections), "");
});

test("rack3dNoticeHtml: gemeinsame Hinweisleiste mit Zeichen, Grund und Weg zurück", () => {
  const { api } = load();
  const html = api.rack3dNoticeHtml("Dein Browser stellt keine WebGL-2-Grafik bereit.");
  assert.match(html, /class="hint-bar st-warn" role="status"/);
  assert.match(html, /aria-hidden="true">!<\/span> Die 3D-Ansicht ist hier nicht verfügbar/);
  assert.match(html, /keine WebGL-2-Grafik/);
  assert.match(html, /Zur 2D-Ansicht/);
});

function wired() {
  const { api, state, window } = load();
  const stage = el();
  const info = el();
  const notice = el();
  const loading = el();
  const devBtns = [1, 2].map((id) => el({ dataset: { rack3dDevice: String(id) } }));
  const cableBtns = [7, 8].map((id) => el({ dataset: { rack3dCable: String(id) } }));
  const viewBtns = ["iso", "front", "rear", "side", "top"].map((k) => el({ dataset: { rack3dView: k } }));
  const legend = ["daten", "uplink"].map((p) => el({ dataset: { cablePurpose: p } }));
  const table = {
    "#rack-3d-stage": stage, "#rack-3d-info": info, "#rack-3d-notice": notice, "#rack-3d-loading": loading,
    "[data-rack3d-device]": devBtns, "[data-rack3d-cable]": cableBtns, "[data-rack3d-view]": viewBtns, "[data-cable-purpose]": legend,
  };
  const container = {
    querySelector: (s) => (Array.isArray(table[s]) ? table[s][0] : table[s]) || null,
    querySelectorAll: (s) => (Array.isArray(table[s]) ? table[s] : []),
  };
  const calls = { to2d: [], open: [], to2dView: 0 };
  const actions = { onTo2d: (s) => calls.to2d.push(s), onOpenConnection: (id) => calls.open.push(id), onTo2dView: () => calls.to2dView++ };
  return { api, state, window, container, stage, info, notice, devBtns, cableBtns, viewBtns, legend, calls, actions };
}

test("wireRack3d: Liste wählt aus (aria-pressed, Auswahlleiste), Auswahl, die es nicht mehr gibt, verfällt", async () => {
  const w = wired();
  w.api.sel = { type: "device", id: 404 }; // gelöschtes Gerät
  await w.api.wireRack3d(w.container, rack, devices, connections, w.actions);
  assert.equal(w.api.sel, null, "veraltete Auswahl verfällt");
  assert.match(w.info.innerHTML, /Klicke ein Gerät/);
  w.devBtns[1].click();
  assert.deepEqual({ ...w.api.sel }, { type: "device", id: 2 });
  assert.match(w.info.innerHTML, /Gerät 2/);
  assert.equal(w.devBtns[1].attrs["aria-pressed"], "true");
  assert.equal(w.devBtns[0].attrs["aria-pressed"], "false");
  w.cableBtns[0].click();
  assert.deepEqual({ ...w.api.sel }, { type: "cable", id: 7 });
  assert.equal(w.cableBtns[0].attrs["aria-pressed"], "true");
  assert.equal(w.devBtns[1].attrs["aria-pressed"], "false", "genau eine Auswahl");
  assert.match(w.info.innerHTML, /<strong>Daten<\/strong>/);
});

test("wireRack3d: ohne ladbare Szene (hier: dynamischer Import in der Attrappe nicht möglich) Hinweis statt Bühne, Listen bleiben", async () => {
  const w = wired();
  await w.api.wireRack3d(w.container, rack, devices, connections, w.actions);
  assert.equal(w.stage.hidden, true, "Bühne ausgeblendet");
  assert.match(w.notice.innerHTML, /hint-bar st-warn/);
  assert.match(w.notice.innerHTML, /3D-Dateien konnten nicht geladen werden/);
  // die Listen funktionieren trotzdem
  w.devBtns[0].click();
  assert.deepEqual({ ...w.api.sel }, { type: "device", id: 1 });
});

test("wireRack3d: Legende schaltet den gemeinsamen Zustand um, Ansichtsknöpfe ohne Szene nur die Anzeige", async () => {
  const w = wired();
  await w.api.wireRack3d(w.container, rack, devices, connections, w.actions);
  assert.equal(w.legend[0].attrs["aria-pressed"], "true");
  w.legend[0].click();
  assert.ok(w.api.hidden.has("daten"));
  assert.equal(w.legend[0].attrs["aria-pressed"], "false");
  assert.match(w.legend[0].title, /^Einblenden: Daten/);
  w.legend[0].click();
  assert.equal(w.api.hidden.has("daten"), false);
  assert.match(w.legend[0].title, /^Ausblenden: Daten/);
  w.viewBtns[3].click();
  assert.equal(w.api.viewKey, "side");
  assert.equal(w.viewBtns[3].attrs["aria-pressed"], "true");
  assert.equal(w.viewBtns[0].attrs["aria-pressed"], "false");
  assert.deepEqual(w.state.replaced.pop(), "#/schrank/5?seite=3d&blick=side", "Adresse merkt die Blickrichtung");
});

test("rack3dClose ist ohne offene Szene harmlos und mehrfach aufrufbar", () => {
  const { api } = load();
  api.rack3dClose();
  api.rack3dClose();
});

test("Anbindung: Reiter 3D, Adresse, Aufräumen beim Verlassen, Legende und Kabelnetz ohne Doppelverdrahtung", () => {
  const racks = read("app-racks.js");
  const app = read("app.js");
  const view = read("racks-view-ui.js");
  assert.match(view, /data-rack-side="3d"/);
  assert.match(view, /\?seite=3d/);
  assert.match(app, /seite === "3d" \? "3d"/);
  assert.match(app, /if \(typeof rack3dClose === "function"\) rack3dClose\(\);/, "route() schließt die Szene");
  assert.ok(app.indexOf("rack3dClose()") < app.indexOf("const [rawHash, queryString]"), "vor jeder anderen Ansicht");
  assert.match(racks, /function renderRackView\(rack, devices, connections, templates\) \{\n  rack3dClose\(\);/, "jedes Neuzeichnen schließt die alte Szene");
  assert.match(racks, /rackView3d \? rack3dPanelHtml\(rack, devices, connections\)/);
  assert.match(racks, /if \(!rackView3d\) wireRackCables\(/, "Legende in 3D nur von wireRack3d verdrahtet");
  assert.match(racks, /if \(!rackView3d\) setupDragAndDrop\(rack, devices\);/);
  assert.match(racks, /wireRack3d\(view, rack, devices, connections, \{/);
  assert.match(racks, /function rackShowIn2d\(sel, rack, devices, connections, templates\)/);
  assert.match(racks, /rackView3d \? "" : rackHintHtml/, "2D-Hinweis zu Ports entfällt in 3D");
  // Reihenfolge der Skripte
  const html = read("index.html");
  const at = (f) => html.indexOf(`/${f}?v=__BUILD__`);
  assert.ok(at("racks-cables-ui.js") < at("racks-3d-layout.js") && at("racks-3d-layout.js") < at("racks-3d-ui.js") && at("racks-3d-ui.js") < at("app-racks.js"));
});

test("Oberfläche 3D: keine Emojis, keine Inline-Handler, Texte deutsch, Zustand nie nur als Farbe", () => {
  for (const f of ["racks-3d-ui.js", "racks-3d-layout.js", "racks-3d.js"]) {
    const src = read(f);
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, `${f}: keine Emojis`);
    assert.doesNotMatch(src, /\balert\(|\bconfirm\(|\bprompt\(|onclick=|style="/);
  }
  const ui = read("racks-3d-ui.js");
  assert.match(ui, /aria-pressed/);
  assert.match(ui, /role="status"/);
  assert.match(ui, /class="hint-bar st-warn"/);
});

test("styles.css: 3D-Bereich nur mit Tokens, Fokusring, Handy-Anpassung", () => {
  const css = read("styles.css");
  const block = css.slice(css.indexOf("/* 3D-Ansicht des Schranks (Stufe 3)"));
  assert.ok(block.length > 500);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, "keine Farbwerte");
  assert.match(block, /\.rack-3d-stage:focus-visible \{ outline: 2px solid var\(--accent\)/);
  assert.match(block, /@media \(max-width: 640px\)/);
  assert.match(block, /touch-action: none/);
  assert.match(block, /\.rack-3d-item\[aria-pressed="true"\]/);
});
