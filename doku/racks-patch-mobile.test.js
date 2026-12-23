// Patchen am Handy (2026-12-22): Zeilen der Geräte- und Anschlussliste (public/racks-patch-mobile.js, ohne DOM) und
// Quelltext-Prüfungen der Einbindung — die Liste erscheint nur unter 640 px, am Rechner bleibt die Zeichnung.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("./public/racks-patch");
const PM = require("./public/racks-patch-mobile");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
const port = (id, nr, kind = "rj45", label = "") => ({ id, port_number: nr, kind, label });
const dev = (id, name, type, rackId, u, ports, extra = {}) => ({ id, name, type, rack_id: rackId, library_model: null, position_u: u, height_u: 1, mount_side: "front", shelf_id: null, ports, ...extra });

function graph() {
  return P.buildGraph({
    racks: [{ id: 1, name: "EG-01" }, { id: 2, name: "OG-01" }, { id: 3, name: "Leer" }],
    devices: [
      dev(10, "SW1", "switch", 1, 3, [port(101, 1), port(102, 2), port(103, 3), port(190, 49, "power")]),
      dev(11, "PF1", "patchpanel", 1, 1, [port(111, 1, "rj45", "Empfang"), port(112, 2)]),
      dev(12, "Boden", "shelf", 1, 8, []),
      dev(13, "Router", "router", 1, null, [port(131, 1)], { shelf_id: 12 }),
      dev(14, "USV", "ups", 1, 20, [port(141, 1, "power")], { height_u: 2, mount_side: "rear" }),
      dev(20, "SW-OG", "switch", 2, 5, [port(201, 1)]),
      dev(30, "Blende", "blank", 3, 1, []),
    ],
    connections: [
      { id: 1, port_a_id: 101, port_b_id: 111, purpose: "" },
      { id: 2, port_a_id: 102, port_b_id: 201, purpose: "uplink" },
    ],
    outlets: [
      { port_id: 111, label: "2.14", room: "Büro 2", location_name: "", peer_port_id: null },
      { port_id: 112, label: "2.15", room: "", location_name: "", peer_port_id: null },
    ],
  });
}

test("Geräteliste: von oben nach unten, nur Geräte mit Anschlüssen, Tischgerät nach seinem Boden, Belegung gezählt", () => {
  const rows = PM.deviceRows(graph(), 1);
  assert.deepEqual(rows.map((r) => r.name), ["PF1", "SW1", "Router", "USV"]);
  const sw = rows.find((r) => r.name === "SW1");
  assert.deepEqual([sw.busy, sw.total, sw.free, sw.place], [2, 4, 2, "HE 3"]);
  assert.equal(rows.find((r) => r.name === "Router").place, "HE 8, auf Fachboden");
  const usv = rows.find((r) => r.name === "USV");
  assert.equal(usv.place, "HE 20–21");
  assert.equal(usv.rear, true);
  assert.deepEqual(PM.deviceRows(null, 1), []);
});

test("Andere Schränke: nur solche mit Anschlüssen, der eigene fehlt", () => {
  const others = PM.otherRacks(graph(), 1);
  assert.deepEqual(others.map((r) => r.name), ["OG-01"]);
  assert.equal(others[0].devices[0].name, "SW-OG");
});

test("Anschlüsse: Nummer, Gegenstelle und ganzer Weg; Strom in eigener Gruppe; Zähler ungefiltert", () => {
  const g = graph();
  const all = PM.portRows(g, 10);
  assert.deepEqual(all.data.map((r) => r.name), ["1", "2", "3"]);
  assert.deepEqual(all.power.map((r) => r.kind), ["power"]);
  assert.deepEqual(all.counts, { alle: 4, frei: 2, belegt: 2 });
  const p1 = all.data[0];
  assert.equal(p1.busy, true);
  assert.equal(p1.peer, "PF1/1");
  assert.match(p1.path, /Dose 2\.14 \(Büro 2\)/, "der Weg reicht über das Patchfeld bis zur Dose");
  assert.match(p1.path, /SW1\/1/);
  assert.match(all.data[1].path, /\[OG-01\] SW-OG\/1/, "Schrankwechsel steht im Weg");
  assert.equal(all.data[2].busy, false);
  assert.equal(all.data[2].path, "");
});

test("Anschlüsse: Filter frei/belegt, Beschriftung und Rückseite eines freien Patchfeld-Ports", () => {
  const g = graph();
  assert.deepEqual(PM.portRows(g, 10, "frei").data.map((r) => r.name), ["3"]);
  assert.deepEqual(PM.portRows(g, 10, "belegt").data.map((r) => r.name), ["1", "2"]);
  assert.equal(PM.portRows(g, 10, "frei").counts.alle, 4);
  assert.deepEqual(PM.portRows(g, 10, "unsinn").data.length, 3, "unbekannter Filter zeigt alles");
  const pf = PM.portRows(g, 11);
  assert.equal(pf.data[0].label, "Empfang");
  assert.equal(pf.data[1].busy, false);
  assert.match(pf.data[1].rear, /Dose 2\.15/);
  assert.deepEqual(PM.portRows(g, 999).counts, { alle: 0, frei: 0, belegt: 0 });
});

test("Neu begonnener Schritt und Meldungen ohne Tastenhinweise", () => {
  assert.equal(PM.startKey({}), "");
  assert.equal(PM.startKey({ pending: { portId: 7 } }), "p7");
  assert.equal(PM.startKey({ pending: { portId: 7 }, moving: { connId: 3 } }), "m3");
  assert.equal(PM.statusForTouch("Gesteckt: A → B (2 m). Strg+Z nimmt es zurück."), "Gesteckt: A → B (2 m).");
  assert.equal(PM.statusForTouch("Getrennt: A ↔ B (liegt im Papierkorb). Strg+Z steckt es wieder."), "Getrennt: A ↔ B (liegt im Papierkorb).");
  assert.equal(PM.statusForTouch(""), "");
  assert.equal(PM.withoutRack("Gesteckt: EG-01 › SW1, Port 3 → EG-01 › PF1, Port 3.", "EG-01"), "Gesteckt: SW1, Port 3 → PF1, Port 3.");
  assert.equal(PM.withoutRack("EG-01 › SW1 → OG-01 › SW2", "EG-01"), "SW1 → OG-01 › SW2", "ein anderer Schrank bleibt stehen");
  assert.equal(PM.withoutRack("EG-01 › SW1", ""), "EG-01 › SW1");
});

test("Einbindung: Liste nur unter 640 px und nur im Patch-Modus, gesteckt wird über dieselben Funktionen wie am Rechner", () => {
  const racks = read("public/app-racks.js");
  assert.match(racks, /if \(patchUi\.on && !rackView3d && patchMobileNarrow\(\)\) return renderRackPatchMobile\(/);
  const ui = read("public/racks-patch-mobile-ui.js");
  assert.match(ui, /PATCH_MOBILE_QUERY = "\(max-width: 640px\)"/);
  assert.match(ui, /patchClick\(Number\(b\.dataset\.pmPort\), portCtx\)/);
  assert.match(ui, /patchWireBar\(container, ctx\)/, "Rückgängig, Abbrechen, Fertig wie in der Vorgabeleiste");
  assert.doesNotMatch(ui, /api\(/, "die Handy-Ansicht schreibt nie selbst");
  // Zustand als Zeichen UND Wort.
  assert.match(ui, /patch-key pt pt-\$\{st\.state\}/);
  assert.match(ui, /st\.state === "frei" \? rackMarkHtml\(row\.mark/, "frei steht nur als Wort (das leere Kästchen sähe wie ein Ankreuzfeld aus), reserviert und defekt mit ihrem Zeichen");
  assert.match(ui, /PATCH_MOBILE_WORDS/);
  // Lesende: freie Anschlüsse sind keine Schaltfläche.
  assert.match(ui, /!meState\.canWrite && !row\.busy/);
  const html = read("public/index.html");
  const order = ["racks-patch-ui.js", "racks-patch-mobile.js", "racks-patch-mobile-ui.js", "app-racks.js"].map((f) => html.indexOf(`/${f}?v=__BUILD__`));
  assert.ok(order.every((i) => i > 0) && order.every((v, i) => i === 0 || v > order[i - 1]), "Ladereihenfolge");
  const app = read("public/app.js");
  assert.match(app, /const patchList = patchMobileNarrow\(\) && seite !== "3d";/, "Lesende öffnen die Liste, auch mit mehreren Schränken");
  assert.match(app, /modus"\) === "patchen" && \(meState\.canWrite \|\| patchList\)/);
  // Der Wechsel über die 640-px-Grenze zeichnet nur neu, solange die Schrankansicht offen ist.
  assert.match(ui, /document\.querySelector\(ev\.matches \? "#view \.patch-strip" : "#view \.patch-m"\)/);
  assert.match(ui, /patchMobile\.filter = "alle"; \/\/ das Ziel/);
});

test("Stile: Einstiegsknopf nur unter 640 px sichtbar, Zeilen mindestens 48 px hoch", () => {
  const css = read("public/styles.css");
  assert.match(css, /\.patch-m-entry \{ display: none; \}\s*@media \(max-width: 640px\) \{\s*\.patch-m-entry \{ display: block;/);
  assert.match(css, /\.patch-m-row \{[^}]*min-height: 48px;/);
});
