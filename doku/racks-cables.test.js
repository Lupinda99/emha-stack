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
});

test("layoutCables: lange Zielangabe wird auf den Platz neben dem Schrank gekürzt, unter neun Zeichen bleibt der Pfeil", () => {
  const long = "→ Demo-Schrank 3D Gegenstelle (Test) / Patchfeld extern, Port 1";
  const cable = { id: 1, purpose: "uplink", a: { x: 10, y: 20, yRoute: 40 }, b: null, target: { text: long, group: 1, top: 0, bottom: 46 } };
  const text = (labelRoom) => C.layoutCables([cable], { bodyWidth: 300, labelRoom }).cables[0].label.text;
  assert.deepEqual([text(Infinity).length, text(2000).length], [37, 37]);
  const { label } = C.layoutCables([cable], { bodyWidth: 300, labelRoom: 160 }).cables[0];
  assert.ok(label.text.endsWith("…") && label.x + label.text.length * 6.2 <= 300 + 160, label.text);
  assert.equal(text(80), "→ Demo-S…");
  assert.equal(text(70), "→");
  assert.equal(text(-20), "→");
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
  assert.match(out.cables[0].d, /^M10 20V30H208V9H\d/);
});

test("layoutCables: ohne Kabel leer, Kabel ohne Ende im Schrank wird ausgelassen", () => {
  assert.deepEqual(C.layoutCables([], { bodyWidth: 100 }), { cables: [], leftWidth: 0, rightWidth: 0 });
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

// ---------------------------------------------------------------- Kabelübersicht (2026-12-23)

const rj = (id, n, label = "") => ({ id, port_number: n, kind: "rj45", label });
const UNITS = [
  {
    rack: { id: 1, name: "links" },
    devices: [
      { id: 10, name: "Aruba 1960", type: "switch", position_u: 2, mount_side: "front", ports: [rj(101, 1), rj(102, 2), { id: 149, port_number: 49, kind: "sfp" }] },
      { id: 11, name: "A", type: "patchpanel", position_u: 5, mount_side: "front", ports: [rj(111, 1, "Dose 1.01"), rj(115, 15)] },
      { id: 12, name: "B", type: "patchpanel", position_u: 6, mount_side: "front", ports: [rj(121, 1)] },
    ],
  },
  { rack: { id: 2, name: "rechts" }, devices: [{ id: 20, name: "NAS01", type: "server", position_u: 1, mount_side: "front", ports: [rj(201, 1)] }] },
];
const CONNS = [
  { id: 1, port_a_id: 101, port_b_id: 115, purpose: "", cable_type: "Cat7", length_cm: 100, vlan: 10 },
  { id: 2, port_a_id: 111, port_b_id: 102, purpose: "" },
  { id: 3, port_a_id: 201, port_b_id: 121, purpose: "storage", note: "iSCSI" },
  { id: 4, port_a_id: 900, port_b_id: 149, purpose: "uplink" },
  { id: 4, port_a_id: 900, port_b_id: 149, purpose: "uplink" },
  { id: 5, port_a_id: 901, port_b_id: 902, purpose: "" },
];
const PEER = (id) => (id === 149 ? { id: 900, rack: "Halle", device: "SW Halle", port: 8, portText: "Port 8", label: "" } : null);

test("cableGroups: nach Gerätepaaren, Patchfeld zuerst, Abschnitte zwischen / im Schrank / nach außen", () => {
  const s = C.cableGroups(UNITS, CONNS, PEER);
  assert.deepEqual(s.map((x) => [x.key, x.title, x.count]), [["between", "Zwischen den Schränken", 1], ["rack:1", "In links", 2], ["out:Halle", "Nach Halle", 1]]);
  const [g] = s[1].groups;
  assert.equal(s[1].groups.length, 1, "beide Kabel A ↔ Aruba in einer Gruppe, gleich in welcher Richtung sie gespeichert sind");
  assert.deepEqual([g.a.name, g.b.name], ["A", "Aruba 1960"], "das Patchfeld steht vorn, obwohl der Switch weiter oben hängt");
  assert.deepEqual(g.cables.map((k) => [k.id, k.from.short, k.to.short]), [[2, "1", "2"], [1, "15", "1"]], "nach Anschluss am Patchfeld");
  assert.equal(g.cables[0].from.label, "Dose 1.01");
  assert.deepEqual([g.cables[1].cableType, g.cables[1].length, g.cables[1].vlan, g.cables[1].purposeLabel], ["Cat7", "1 m", "VLAN 10", "Daten"]);
  assert.deepEqual([s[0].groups[0].a.name, s[0].groups[0].b.name, s[0].groups[0].b.rack], ["B", "NAS01", "rechts"]);
  const out = s[2].groups[0];
  assert.deepEqual([out.a.name, out.b.rack, out.b.name, out.b.deviceId], ["Aruba 1960", "Halle", "SW Halle", null]);
  assert.deepEqual([out.cables[0].from.short, out.cables[0].to.short, out.cables[0].to.portId], ["SFP 1", "8", 900]);
  assert.equal(out.cables.length, 1, "dasselbe Kabel aus zwei Schrankantworten zählt einmal");
});

test("cableGroups: ein Schrank heißt „In diesem Schrank“, unbekannte Gegenstelle bleibt sichtbar", () => {
  const s = C.cableGroups([UNITS[0]], CONNS, () => null);
  assert.deepEqual(s.map((x) => x.title), ["In diesem Schrank", "Zu einem anderen Schrank"]);
  assert.deepEqual(s[1].groups.map((g) => g.b.name), ["anderer Schrank", "anderer Schrank"]);
  assert.equal(s[1].groups[0].cables[0].to.short, "?");
  assert.deepEqual(C.cableGroups([], CONNS, null), []);
  assert.deepEqual(C.cableGroups(UNITS, [], null), []);
});

test("filterCableGroups: Gerät und Anschlussnummer, ganze Nummern, Angaben", () => {
  const s = C.cableGroups(UNITS, CONNS, PEER);
  const ids = (q) => C.filterCableGroups(s, q).flatMap((x) => x.groups.flatMap((g) => g.cables.map((k) => k.id)));
  assert.deepEqual(ids("a 15"), [1]);
  assert.deepEqual(ids("aruba"), [2, 1, 4], "Gerätename zeigt alle Kabel des Paars");
  assert.deepEqual(ids("19"), [], "19 ist nicht 1960");
  assert.deepEqual(ids("iscsi"), [3]);
  assert.deepEqual(ids("vlan 10"), [1]);
  assert.deepEqual(ids("dose 1.01"), [2]);
  assert.deepEqual(ids("halle"), [4]);
  assert.equal(C.filterCableGroups(s, "  "), s, "leere Suche ändert nichts");
  // So, wie es in der Zeile steht, und so, wie man es sagt.
  const numbered = C.cableGroups(UNITS, CONNS.map((c) => (c.id === 3 ? { ...c, cable_no: "107" } : c)), PEER);
  const find = (q) => C.filterCableGroups(numbered, q).flatMap((x) => x.groups.flatMap((g) => g.cables.map((k) => k.id)));
  for (const q of ["107", "Nr. 107", "nr 107", "Kabel 107", "Kabel Nr. 107"]) assert.deepEqual(find(q), [3], q);
  assert.deepEqual(find("nr. 10"), [], "10 ist nicht 107");
});

test("layoutCables: ohne Platz für Worte bleiben Pfeil und Zahl", () => {
  const out = (id, y) => ({ id, purpose: "daten", a: { x: 10 * id, y, yRoute: 38 }, b: null, target: { text: "→ Verteiler 2: SW, Port 7", group: 1, top: 0, bottom: 40 } });
  const cables = [1, 2, 3, 4, 5].map((id) => out(id, 20));
  const texts = (opts) => C.layoutCables(cables, { bodyWidth: 300, ...opts }).cables.map((k) => k.label && k.label.text);
  assert.deepEqual(texts({}), ["→ Verteiler 2: SW, Port 7", "+4 weitere", null, null, null]);
  assert.deepEqual(texts({ labelRoom: 60 }), ["→", "+4", null, null, null]);
});

test("layoutCables: viele Kabel rücken zusammen, wenn der Kabelweg begrenzt ist (laneMax)", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, purpose: "daten", a: pt(20, 10 + i), b: pt(40, 400 - i) }));
  assert.equal(C.layoutCables(many, { bodyWidth: 300 }).leftWidth, 16 + 29 * 5);
  const tight = C.layoutCables(many, { bodyWidth: 300, laneMax: 64 });
  assert.ok(tight.leftWidth <= 64 + 0.01, String(tight.leftWidth));
  assert.equal(new Set(tight.cables.map((c) => c.laneX)).size > 20, true, "die Spuren bleiben unterscheidbar");
});

test("layoutCables: Kurzzeichen laufen nicht ineinander; gewähltes Kabel und seltener Zweck behalten ihres", () => {
  const cable = (id, purpose) => ({ id, purpose, a: { x: 10, y: 10, yRoute: 20 }, b: { x: 12, y: 90, yRoute: 100 } });
  const cables = [...Array.from({ length: 12 }, (_, i) => cable(i + 1, "daten")), cable(99, "uplink")];
  const near = (a, b) => a !== b && Math.abs(a.mark.x - b.mark.x) < 8 && Math.abs(a.mark.y - b.mark.y) < 11;
  const plain = C.layoutCables(cables, { bodyWidth: 400, laneMax: 30 }).cables;
  const shown = plain.filter((k) => k.mark);
  assert.ok(shown.length >= 2 && shown.length < 13, String(shown.length));
  assert.ok(!shown.some((a) => shown.some((b) => near(a, b))));
  assert.ok(plain.find((k) => k.id === 99).mark, "der einzige Uplink trägt sein U");
  assert.ok(C.layoutCables(cables, { bodyWidth: 400, laneMax: 30, keep: (id) => id === 7 }).cables.find((k) => k.id === 7).mark);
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

test("Oberfläche: Schalter und Kabelzeilen per Tastatur, Zeichen am Kabel, Dialog mit Zweck", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  const html = read("public/index.html");
  const i = (f) => html.indexOf(`/${f}?v=__BUILD__`);
  assert.ok(i("racks-model.js") > 0 && i("racks-model.js") < i("racks-cables.js") && i("racks-cables.js") < i("racks-cables-ui.js") && i("racks-cables-ui.js") < i("app-racks.js"));
  const racks = read("public/app-racks.js");
  assert.match(racks, /rackCableLegendHtml\(ws\.connections\)/, "in 2D und 3D dieselben Schalter mit demselben Zustand");
  assert.match(racks, /rackConnPurposeFieldsHtml\("conn", null, \{ power: aPower \}\)/);
  assert.match(racks, /method: "PATCH", body: JSON\.stringify\(values\)/);
  const ui = read("public/racks-cables-ui.js");
  assert.match(ui, /data-cable-purpose="\$\{purpose\}" aria-pressed="\$\{shown\(purpose\)\}"/);
  assert.match(read("public/racks-side-ui.js"), /<button type="button" class="rack-link/);
  assert.match(read("public/racks-stage-ui.js"), /class="rack-cable-mark"[^`]*PURPOSE_MARKS\[purpose\]/, "Kurzzeichen am Kabel, nicht nur Farbe");
  assert.doesNotMatch(ui, /onclick=|<script/i);
});
