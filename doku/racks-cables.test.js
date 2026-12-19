"use strict";
// Schrank Stufe 1, Kabel in 2D: reiner Teil public/racks-cables.js (Kabelwege, Spuren, Stummel,
// Kabelliste, Legende) und die Verdrahtung in der Oberfläche (Quelltext).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("./public/racks-cables.js");
const M = require("./public/racks-model.js");

const pt = (x, y) => ({ x, y, yRoute: y + 10 });

test("layoutCables: Seite nach Lage, eigene Spur bei Überschneidung, Pfad entlang der Kante", () => {
  const out = C.layoutCables(
    [
      { id: 1, purpose: "daten", a: pt(20, 10), b: pt(40, 100) },
      { id: 2, purpose: "uplink", a: pt(30, 50), b: pt(50, 150) },
      { id: 3, purpose: "management", a: pt(260, 10), b: pt(280, 30) },
      { id: 4, purpose: "daten", a: pt(25, 200), b: pt(35, 260) },
    ],
    { bodyWidth: 300 }
  );
  const by = Object.fromEntries(out.cables.map((c) => [c.id, c]));
  assert.equal(by[1].lane, "left");
  assert.equal(by[3].lane, "right");
  assert.equal(by[1].track, 0);
  assert.equal(by[2].track, 1, "überschneidet sich mit 1");
  assert.equal(by[4].track, 0, "beginnt nach dem Ende von 1, Spur wieder frei");
  assert.equal(by[1].laneX, -8);
  assert.equal(by[2].laneX, -13);
  assert.equal(by[3].laneX, 308);
  assert.equal(by[1].d, "M20 10V20H-8V110H40V100");
  assert.equal(by[1].ends.length, 2);
  assert.equal(out.leftWidth, 8 * 2 + 5);
  assert.equal(out.rightWidth, 16);
  assert.equal(out.labelWidth, 0);
});

test("layoutCables: lange Zielangabe wird auf die Textspalte gekürzt, die volle bleibt erhalten", () => {
  const long = "→ Demo-Schrank 3D Gegenstelle (Test) / Patchfeld extern, Port 1";
  const out = C.layoutCables([{ id: 1, purpose: "uplink", a: { x: 10, y: 20, yRoute: 40 }, b: null, target: { text: long, group: 1, top: 0, bottom: 46 } }], { bodyWidth: 300 });
  const label = out.cables[0].label;
  assert.equal(label.full, long);
  assert.ok(label.text.length <= 33 && label.text.endsWith("…"), label.text);
});

test("layoutCables: Stummel nach außerhalb mit Ziel, Überlauf als „+n weitere“", () => {
  const target = (text) => ({ text, group: 7, top: 0, bottom: 46 });
  const out = C.layoutCables(
    [
      { id: 1, purpose: "uplink", a: pt(10, 20), b: null, target: target("→ Schrank B / Core, Port 1") },
      { id: 2, purpose: "daten", a: pt(30, 20), b: null, target: target("→ hinten: PDU, Strom 1") },
      { id: 3, purpose: "daten", a: pt(50, 20), b: null, target: target("→ X") },
      { id: 4, purpose: "daten", a: pt(70, 20), b: null, target: target("→ Y") },
    ],
    { bodyWidth: 200 }
  );
  assert.ok(out.cables.every((c) => c.external && c.lane === "right"));
  const labels = out.cables.map((c) => c.label && c.label.text);
  // 46 px Höhe, 3 px Rand oben und unten, 12 px je Zeile: drei Zeilen, die letzte fasst zusammen.
  assert.deepEqual(labels, ["→ Schrank B / Core, Port 1", "→ hinten: PDU, Strom 1", "+2 weitere", null]);
  assert.equal(out.labelWidth, 190);
  assert.match(out.cables[0].d, /^M10 20V30H208V9H\d/);
});

test("layoutCables: ohne Kabel leer, Kabel ohne Ende im Schrank wird ausgelassen", () => {
  assert.deepEqual(C.layoutCables([], { bodyWidth: 100 }), { cables: [], leftWidth: 0, rightWidth: 0, labelWidth: 0 });
  assert.equal(C.layoutCables([{ id: 1, purpose: "daten", a: null, b: null }], { bodyWidth: 100 }).cables.length, 0);
});

test("cableRows: von–nach je Schrank, Zweck mit Zeichen, Strom, Länge, Gegenstelle außerhalb", () => {
  const devices = [
    { id: 1, name: "Switch", type: "switch", position_u: 2, mount_side: "front", port_count: 24,
      ports: [{ id: 11, port_number: 1, kind: "rj45" }, { id: 12, port_number: 25, kind: "sfp" }, { id: 13, port_number: 26, kind: "power" }] },
    { id: 2, name: "Patchfeld", type: "patchpanel", position_u: 1, mount_side: "front", port_count: 24, ports: [{ id: 21, port_number: 1, kind: "rj45" }] },
    { id: 3, name: "PDU A", type: "other", position_u: 10, mount_side: "rear", port_count: 0, power_port_count: 8, ports: [{ id: 31, port_number: 1, kind: "power" }] },
  ];
  const conns = [
    { id: 5, port_a_id: 11, port_b_id: 21, purpose: "", cable_type: "Cat6a", length_cm: 50 },
    { id: 6, port_a_id: 13, port_b_id: 31, purpose: "strom_a", length_cm: 150 },
    { id: 7, port_a_id: 999, port_b_id: 12, purpose: "uplink", speed: "10G" },
  ];
  const rows = C.cableRows(devices, conns, (id) => (id === 12 ? { rack: "Keller", device: "Core", port: 49 } : null));
  assert.deepEqual(rows.map((r) => r.id), [5, 7, 6]);
  assert.equal(rows[0].from.text, "Patchfeld, Port 1", "das obere Ende steht vorn");
  assert.equal(rows[0].to.text, "Switch, Port 1");
  assert.equal(rows[0].purposeLabel, "Daten");
  assert.equal(rows[0].mark, "D");
  assert.equal(rows[0].length, "50 cm");
  assert.equal(rows[1].from.text, "Switch, SFP 1");
  assert.equal(rows[1].to.text, "Keller / Core, Port 49");
  assert.equal(rows[1].external, true);
  assert.equal(rows[2].from.text, "Switch, Strom 1");
  assert.equal(rows[2].to.text, "PDU A, Strom 1");
  assert.equal(rows[2].purposeLabel, "Strom A");
  assert.equal(rows[2].length, "1,5 m");
  // Gegenstelle im anderen Schrank mit Art: Strom/SFP nach ihrer Art, nicht als „Port 2"
  const ext = C.cableRows(devices, conns, (id) => (id === 12 ? { rack: "Keller", device: "PDU", port: 26, portText: "Strom 2" } : null));
  assert.equal(ext[1].to.text, "Keller / PDU, Strom 2");
  assert.equal(ext[1].to.port, "Strom 2");
  assert.equal(C.cableRows(devices, [{ id: 9, port_a_id: 11, port_b_id: 998 }], null)[0].to.text, "anderer Schrank");
});

test("purposeCounts, purposeClass, lengthText", () => {
  assert.deepEqual(C.purposeCounts([{ purpose: "" }, { purpose: "strom_b" }, {}, { purpose: "uplink" }]), [
    { purpose: "daten", count: 2 },
    { purpose: "uplink", count: 1 },
    { purpose: "strom_b", count: 1 },
  ]);
  assert.equal(C.purposeClass("strom_a"), "cable-strom-a");
  assert.equal(C.lengthText(null), "");
  assert.equal(C.lengthText(300), "3 m");
  assert.equal(C.lengthText(99), "99 cm");
});

test("CSS: jeder Zweck hat Marke und Klasse, gebaut aus vorhandenen Marken", () => {
  const css = fs.readFileSync(path.join(__dirname, "public/styles.css"), "utf8");
  for (const p of M.CABLE_PURPOSES) {
    const k = C.purposeClass(p);
    assert.match(css, new RegExp(`--${k}: var\\(--`), `Marke --${k} fehlt oder ist kein var()`);
    assert.match(css, new RegExp(`\\.${k} \\{ --cable: var\\(--${k}\\); \\}`), `Klasse .${k} fehlt`);
  }
});

test("Oberfläche: Kabel werden gezeichnet, Legende und Kabelliste per Tastatur, Dialog mit Zweck", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  const html = read("public/index.html");
  const i = (f) => html.indexOf(`/${f}?v=__BUILD__`);
  assert.ok(i("racks-model.js") > 0 && i("racks-model.js") < i("racks-cables.js") && i("racks-cables.js") < i("racks-cables-ui.js") && i("racks-cables-ui.js") < i("app-racks.js"));
  const racks = read("public/app-racks.js");
  assert.match(racks, /wireRackCables\(view, rack, devices, connections,/);
  assert.match(racks, /rackCableLegendHtml\(connections\)/);
  assert.match(racks, /rackCableListHtml\(devices, connections\)/);
  assert.match(racks, /rackConnPurposeFieldsHtml\("conn", null, \{ power: aPower \}\)/);
  assert.match(racks, /method: "PATCH", body: JSON\.stringify\(values\)/);
  const ui = read("public/racks-cables-ui.js");
  assert.match(ui, /aria-pressed="\$\{!rackHiddenPurposes\.has\(purpose\)\}"/);
  assert.match(ui, /<button type="button" class="rack-cable-row"/);
  assert.match(ui, /PURPOSE_MARKS\[k\.purpose\]/, "Kurzzeichen am Kabel, nicht nur Farbe");
  assert.doesNotMatch(ui, /onclick=|<script/i);
});
