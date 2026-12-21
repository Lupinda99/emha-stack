// Korrekturen nach der Live-Prüfung Patchen (2026-12-21): Luft zwischen zwei Anschlussreihen (alle Modelle), Reihe patchen mit
// Konflikten zuerst, Rückseite eines Anschlusses (Dose/Strecke), Patchliste mit beiden Enden einer Strecke, Zoom-Vorgabe am Handy,
// einmalige Ablehnung Strom↔Daten. Ohne Datenbank und Browser.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const L = require("./public/racks-library");
const P = require("./public/racks-patch");

function deviceOf(model) {
  const c = L.modelCounts(model);
  const ports = [];
  let id = 100;
  let nr = 1;
  for (let i = 0; i < c.port_count; i++) ports.push({ id: id++, port_number: nr++, kind: "rj45" });
  for (let i = 0; i < c.sfp_port_count; i++) ports.push({ id: id++, port_number: nr++, kind: "sfp" });
  for (let i = 0; i < c.power_port_count; i++) ports.push({ id: id++, port_number: nr++, kind: "power" });
  return { id: 1, type: model.type, height_u: model.height_u, ...c, mount_side: "front", library_model: model.id, ports };
}

// Kleinster senkrechter Abstand (mm) zwischen zwei übereinanderliegenden Anschlüssen derselben Seite; 99 = es gibt kein Paar.
function minRowGapMm(layout) {
  let min = 99;
  for (const a of layout.ports) {
    for (const b of layout.ports) {
      if (a === b || a.face !== b.face || b.y <= a.y) continue;
      if (Math.abs(a.x - b.x) >= Math.max(a.w, b.w) * 0.5) continue; // nicht in derselben Spalte
      min = Math.min(min, ((b.y - a.y) - (a.h + b.h) / 2) * layout.heightMm);
    }
  }
  return min;
}

test("Alle Modelle: übereinanderliegende Anschlüsse haben Luft (generische mindestens 3 mm, Hersteller mindestens 1,5 mm), nichts überlappt", () => {
  let checked = 0;
  for (const m of L.MODELS) {
    const lay = L.portPositions(deviceOf(m));
    // keine überlappenden Rechtecke je Seite
    for (let i = 0; i < lay.ports.length; i++) {
      for (let j = i + 1; j < lay.ports.length; j++) {
        const a = lay.ports[i];
        const b = lay.ports[j];
        if (a.face !== b.face) continue;
        const ox = Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 1e-9;
        const oy = Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 1e-9;
        assert.ok(!(ox && oy), `${m.id}: Port ${a.portNumber} und ${b.portNumber} überlappen`);
      }
    }
    const gap = minRowGapMm(lay);
    if (gap === 99) continue;
    checked++;
    assert.ok(gap >= (m.vendor === L.VENDOR ? 3 : 1.5), `${m.id}: nur ${gap.toFixed(2)} mm zwischen zwei Reihen`);
  }
  assert.ok(checked >= 30, `nur ${checked} Modelle mit zwei Reihen geprüft`);
});

test("Generischer Switch 24 Port, 1 HE: zwei Reihen, Nummern laufen je Spalte (oben ungerade), jeder Port weiß, dass er mehrreihig sitzt", () => {
  const lay = L.portPositions(deviceOf(L.findModel("generic-switch-24")));
  const rj = lay.ports.filter((p) => p.kind === "rj45");
  assert.equal(rj.length, 24);
  assert.ok(rj.every((p) => p.multi === true), "multi fehlt");
  const top = rj.filter((p) => p.row === 0).map((p) => p.portNumber);
  const bottom = rj.filter((p) => p.row === 1).map((p) => p.portNumber);
  assert.deepEqual(top, [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23]);
  assert.deepEqual(bottom, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24]);
  // Eine Reihe hat kein multi (die Mindesthöhe der Kästchen bleibt dort).
  const one = L.portPositions(deviceOf(L.findModel("generic-switch-8"))).ports.filter((p) => p.kind === "rj45");
  assert.ok(one.every((p) => p.multi === false));
});

test("Reihe patchen: Konflikte zuerst, dann Hinweise, dann die sauberen Zeilen; die Nummern der Reihe bleiben", () => {
  const pairs = [
    { index: 1, errors: [], warnings: [] },
    { index: 2, errors: ["belegt"], warnings: [] },
    { index: 3, errors: [], warnings: ["Hinweis"] },
    { index: 4, errors: [], warnings: [] },
    { index: 5, errors: ["belegt"], warnings: [] },
  ];
  const out = P.conflictsFirst(pairs);
  assert.deepEqual(out.map((x) => x.index), [2, 5, 3, 1, 4]);
  assert.deepEqual(pairs.map((x) => x.index), [1, 2, 3, 4, 5], "Eingabe bleibt unverändert");
  assert.deepEqual(P.conflictsFirst([]), []);
});

const port = (id, nr, kind = "rj45") => ({ id, port_number: nr, kind, label: "" });
const dev = (id, name, type, rackId, ports) => ({ id, name, type, rack_id: rackId, library_model: null, ports });

// Zwei Patchfelder (Etagen- und Hauptverteiler) mit Strecke, an jedem ein Switch; Patchfeld 1 hat eine Dose, Port 2 hat nichts.
function trunkSample() {
  return {
    racks: [{ id: 10, name: "Etage" }, { id: 20, name: "Haupt" }],
    devices: [
      dev(1, "PF Etage", "patchpanel", 10, [port(101, 1), port(102, 2), port(103, 3)]),
      dev(2, "SW Etage", "switch", 10, [port(201, 1), port(202, 2)]),
      dev(3, "PF Haupt", "patchpanel", 20, [port(301, 1), port(302, 2)]),
      dev(4, "SW Haupt", "switch", 20, [port(401, 1)]),
    ],
    connections: [
      { id: 900, port_a_id: 201, port_b_id: 101, purpose: "" },
      { id: 901, port_a_id: 301, port_b_id: 401, purpose: "" },
    ],
    outlets: [
      { id: 1, port_id: 101, label: "", room: "", location_name: "", peer_port_id: 301 },
      { id: 2, port_id: 301, label: "", room: "", location_name: "", peer_port_id: 101 },
      { id: 3, port_id: 102, label: "2.05", room: "Büro 2", location_name: "", peer_port_id: null },
    ],
  };
}

test("Rückseite eines Anschlusses: Dose und Strecke als Wort mit Ort bzw. Gegenstelle, sonst nichts", () => {
  const g = P.buildGraph(trunkSample());
  assert.deepEqual(P.rearOf(g, 102), { kind: "dose", text: "Dose 2.05, Büro 2" });
  assert.deepEqual(P.rearOf(g, 101), { kind: "strecke", text: "Strecke → PF Haupt/1" });
  assert.deepEqual(P.rearOf(g, 301), { kind: "strecke", text: "Strecke → PF Etage/1" });
  assert.equal(P.rearOf(g, 103), null, "ein Port ohne Rückseite bleibt ohne Zeichen");
  assert.equal(P.rearOf(g, 999), null);
  assert.equal(P.rearOf(null, 1), null);
});

test("Patchliste: eine Strecke zeigt beide Patchfeld-Anschlüsse und beide aktiven Enden", () => {
  const g = P.buildGraph(trunkSample());
  const rows = P.patchRows(g, [10, 20]);
  const via = rows.find((r) => r.panels.length === 2);
  assert.ok(via, "Zeile mit Strecke fehlt");
  assert.deepEqual(via.panels.map((x) => x.text).sort(), ["PF Etage/1", "PF Haupt/1"]);
  assert.deepEqual(via.actives.map((x) => x.text).sort(), ["SW Etage/1", "SW Haupt/1"]);
  // Die bisherigen Felder bleiben (Sortierung, andere Aufrufer).
  assert.ok(via.panel, "panel bleibt gefüllt");
  // Ein Weg ohne Strecke: ein Patchfeld-Anschluss, ein aktives Ende.
  const simple = rows.find((r) => r.outletLabel === "2.05");
  assert.deepEqual(simple.panels.map((x) => x.text), ["PF Etage/2"]);
  assert.deepEqual(simple.actives, []);
});

// --- Oberfläche in einer vm: Zoom-Vorgabe, Rückseitenzeichen ------------------------------------------------------------------

function patchUiContext({ touch, saved }) {
  const store = new Map(saved ? [["doku_patch_defaults", JSON.stringify(saved)]] : []);
  const win = {
    matchMedia: () => ({ matches: !!touch }),
    dokuRackPatch: P, dokuRackModel: require("./public/racks-model"), dokuRackLibrary: L, dokuRackCables: { lengthText: (c) => `${c} cm` },
  };
  const ctx = vm.createContext({
    window: win, document: { addEventListener() {}, querySelector: () => null }, location: { hash: "" }, history: { replaceState() {} },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
    crypto: { getRandomValues: (a) => a }, URLSearchParams, escapeHtml: (s) => String(s ?? ""), meState: { canWrite: true }, can: () => true, console,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public/racks-patch-ui.js"), "utf8"), ctx, { filename: "racks-patch-ui.js" });
  return { ctx, store };
}

// Seit 2026-12-21 gibt es einen Zoom für die Schrankansicht (racks-canvas.js rackZoomFrom, gemerkt in doku_rack_zoom);
// der Patch-Modus hat keinen eigenen mehr. Am Handy startet er weiter mit mindestens 2×.
test("Patch-Modus: Zoom kommt aus dem gemeinsamen Schrank-Zoom (Handy ≥ 2×, gemerkte Wahl gewinnt); Vorgabeleiste am Handy zu", () => {
  const C = require("./public/racks-canvas");
  const phone = patchUiContext({ touch: true });
  assert.equal(vm.runInContext("typeof patchZoom", phone.ctx), "undefined", "kein zweiter Zoom-Mechanismus");
  assert.equal(vm.runInContext("patchBarDefaultOpen()", phone.ctx), false, "Vorgabeleiste am Handy zu");
  const desk = patchUiContext({ touch: false });
  assert.equal(vm.runInContext("patchBarDefaultOpen()", desk.ctx), true);
  assert.equal(C.rackZoomFrom("fit", { fitZoom: 0.4, patching: true, touch: true }), 2);
  assert.equal(C.rackZoomFrom("fit", { fitZoom: 0.4, patching: true, touch: false }), 0.4);
  assert.equal(C.rackZoomFrom(1, { fitZoom: 0.4, patching: true, touch: true }), 1, "gemerkte Wahl gewinnt");
  assert.equal(C.parseRackZoomChoice("7"), "auto", "Unbekanntes wird ignoriert");
  // ein alter zoom-Eintrag in den Patch-Vorgaben stört nicht, andere Vorgaben bleiben
  const old = patchUiContext({ touch: true, saved: { zoom: 3, purpose: "uplink" } });
  assert.equal(vm.runInContext("patchDefaults().purpose", old.ctx), "uplink");
  vm.runInContext('patchSaveDefaults({ ...patchDefaults(), purpose: "daten" })', phone.ctx);
  assert.equal(vm.runInContext("patchDefaults().purpose", phone.ctx), "daten");
});

test("Weg ausblenden: nimmt weg= aus der Adresse, lässt Modus und Seite stehen", () => {
  const calls = [];
  const { ctx } = patchUiContext({ touch: false });
  ctx.location = { hash: "#/schrank/4?seite=hinten&modus=patchen&weg=17", pathname: "/", search: "" };
  ctx.history = { replaceState: (...a) => calls.push(a) };
  vm.runInContext("patchDropWegParam()", ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], "/#/schrank/4?seite=hinten&modus=patchen");
  // ohne weg= bleibt die Adresse unberührt
  const none = patchUiContext({ touch: false });
  none.ctx.location = { hash: "#/schrank/4?modus=patchen", pathname: "/", search: "" };
  none.ctx.history = { replaceState: (...a) => calls.push(a) };
  vm.runInContext("patchDropWegParam()", none.ctx);
  assert.equal(calls.length, 1);
  // nur weg=: keine übrig gebliebene „?"
  const only = patchUiContext({ touch: false });
  only.ctx.location = { hash: "#/raum/1?weg=5", pathname: "/", search: "" };
  only.ctx.history = { replaceState: (...a) => calls.push(a) };
  vm.runInContext("patchDropWegParam()", only.ctx);
  assert.equal(calls[1][2], "/#/raum/1");
});

test("Anschlusswahl im Raum: Strom steht in einer eigenen Gruppe mit Überschrift, Daten davor", () => {
  const { ctx } = patchUiContext({ touch: false });
  const g = P.buildGraph({
    racks: [{ id: 1, name: "R" }],
    devices: [dev(1, "Server", "server", 1, [port(1, 1), port(2, 2, "sfp"), port(3, 3, "power"), port(4, 4, "power")])],
    connections: [], outlets: [],
  });
  vm.runInContext("patchUi.graph = null", ctx);
  ctx.__g = g;
  vm.runInContext("patchUi.graph = __g", ctx);
  ctx.__d = g.devices.get(1);
  const html = vm.runInContext("pickGroupsHtml(__d.ports, __d)", ctx);
  const iData = html.indexOf(">Daten<");
  const iPower = html.indexOf(">Strom<");
  assert.ok(iData >= 0 && iPower > iData, "Überschriften Daten, dann Strom");
  const powerPart = html.slice(iPower);
  assert.equal((powerPart.match(/data-pick="/g) || []).length, 2);
  assert.ok(/data-pick="3"/.test(powerPart) && /data-pick="4"/.test(powerPart));
  assert.ok(!/data-pick="3"/.test(html.slice(0, iPower)), "Strom nicht in der Datengruppe");
  // Gerät ohne Strom: eine Gruppe ohne Überschriften
  ctx.__d2 = dev(2, "Switch", "switch", 1, [port(7, 1)]);
  const plain = vm.runInContext("pickGroupsHtml(__d2.ports, __d2)", ctx);
  assert.ok(!/patch-pick-head/.test(plain));
});

test("Rückseitenzeichen: Dose und Strecke bekommen Form und Wort im Tooltip, im Patch-Modus und danach", () => {
  const { ctx } = patchUiContext({ touch: false });
  ctx.__g = P.buildGraph(trunkSample());
  vm.runInContext("patchUi.graph = __g; patchUi.on = false", ctx);
  const attrs = {};
  const makeBtn = (id, label) => {
    const btn = {
      dataset: { portId: String(id) }, classList: { add() {}, remove() {} }, title: label, inserted: "", attrs,
      querySelector: () => ({ remove() { btn.inserted = ""; } }),
      getAttribute: (k) => (k === "aria-label" ? btn.aria : null), setAttribute: (k, v) => { if (k === "aria-label") btn.aria = v; },
      insertAdjacentHTML: (_, h) => { btn.inserted = h; },
    };
    btn.aria = label;
    return btn;
  };
  const b102 = makeBtn(102, "Port 2 — frei");
  const b101 = makeBtn(101, "Port 1 — frei");
  const b103 = makeBtn(103, "Port 3 — frei");
  ctx.__c = { querySelectorAll: () => [b102, b101, b103] };
  vm.runInContext("patchMarkRear(__c); patchMarkRear(__c)", ctx); // zweimal: nichts doppelt
  assert.match(b102.inserted, /port-rear is-dose/);
  assert.equal(b102.aria, "Port 2 — frei · hinten: Dose 2.05, Büro 2");
  assert.equal(b102.title, b102.aria);
  assert.match(b101.inserted, /port-rear is-strecke/);
  assert.equal(b101.aria, "Port 1 — frei · hinten: Strecke → PF Haupt/1");
  assert.equal(b103.inserted, "");
  assert.equal(b103.aria, "Port 3 — frei");
  // Legende nennt Anzahl je Art
  const legend = vm.runInContext("patchRearLegendHtml([10])", ctx);
  assert.match(legend, /Dose \(1\)/);
  assert.match(legend, /Strecke \(1\)/);
  assert.equal(vm.runInContext("patchRearLegendHtml([999])", ctx), "");
  // 3D-Infozeile
  ctx.__dev = P.buildGraph(trunkSample()).devices.get(1);
  const info = vm.runInContext("patchRearInfoHtml(__dev)", ctx);
  assert.match(info, /Hinten aufgelegt \(2\)/);
  assert.match(info, /Dose 2\.05, Büro 2/);
  assert.equal(vm.runInContext("patchRearInfoHtml(__dev2)", Object.assign(ctx, { __dev2: P.buildGraph(trunkSample()).devices.get(2) })), "");
});

test("Ablehnung Strom↔Daten steht einmal: die Route behält die Zusatzprüfung nur, wenn die Hauptprüfung nichts gefunden hat", () => {
  const src = fs.readFileSync(path.join(__dirname, "rack-patch-routes.js"), "utf8");
  assert.match(src, /if \(extras\.error\) \{ if \(!res\.errors\.length\) res\.errors\.push\(extras\.error\); \}/);
  const power = P.checkConnect({ portId: 1, deviceId: 1, kind: "power" }, { portId: 2, deviceId: 2, kind: "rj45" });
  assert.deepEqual(power.errors, ["Strom lässt sich nur mit Strom verbinden."]);
});
