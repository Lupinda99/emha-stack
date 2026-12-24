// Gerät außerhalb des Schranks (2026-12-24): Rechenteil und Texte. Ein Kabel ohne zweiten Anschluss (port_b_id leer) bekommt im Graphen
// ein gedachtes Gerät am anderen Ende – Weg, Listen, Tausch, „Was hängt daran?“ und Netzwerkplan rechnen damit wie mit jedem anderen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("./public/racks-patch.js");
const C = require("./public/racks-cables.js");
const S = require("./public/racks-swap.js");
const I = require("./public/racks-impact.js");
const netplan = require("./network-plan.js");
const { sample, open } = require("./test/rack-sample.js");

// Am linken Switch: Anschluss 7 → PC aus dem Inventar, 8 → Drucker von Hand, 9 → zweite Karte desselben PCs.
function outside() {
  const s = sample();
  const base = { port_b_id: null, purpose: "", cable_type: "Cat6a" };
  s.connections.push(
    { id: 7, port_a_id: s.sw.ports[6].id, ...base, vlan: 10, end_device_id: 40, end_name: "PC Empfang", end_room: "Büro 2" },
    { id: 8, port_a_id: s.sw.ports[7].id, ...base, end_device_id: null, end_name: "Drucker", end_room: "" },
    { id: 9, port_a_id: s.sw.ports[8].id, ...base, end_device_id: 40, end_name: "PC Empfang", end_room: "Büro 2" }
  );
  const g = P.buildGraph(s.graph);
  return { ...s, g };
}

test("Angaben prüfen: Inventargerät oder Name, Grenzen, unsinnige Kennung", () => {
  assert.deepEqual(P.outsideEndFrom({ name: " PC 1 ", room: " Büro " }), { end_device_id: null, end_name: "PC 1", end_room: "Büro" });
  assert.deepEqual(P.outsideEndFrom({ device_id: "12", room: "" }), { end_device_id: 12, end_name: "", end_room: "" });
  assert.match(P.outsideEndFrom({ name: "  " }).error, /Gerät wählen oder einen Namen/);
  assert.match(P.outsideEndFrom(null).error, /Gerät wählen/);
  for (const id of ["abc", -1, 0, 1.5, 3e9]) assert.match(P.outsideEndFrom({ device_id: id }).error, /Ungültig/);
  assert.match(P.outsideEndFrom({ name: "x".repeat(201) }).error, /höchstens 200/);
  assert.match(P.outsideEndFrom({ name: "x", room: "y".repeat(121) }).error, /höchstens 120/);
});

test("Weg und Namen: das Gerät außerhalb steht vorn, mit Raum; der Anschluss gilt als belegt", () => {
  const { g, sw, connections } = outside();
  const way = P.tracePath(g, sw.ports[6].id);
  assert.equal(P.pathText(g, way), "PC Empfang (Büro 2) → Switch links/7");
  assert.deepEqual(way.connIds, [7]);
  assert.equal(P.isOpen(g, sw.ports[6].id), false);
  const far = g.connByPort.get(sw.ports[7].id).port_b_id;
  assert.ok(far < -1000, "gedachte Kennung liegt nie bei denen eines geplanten Geräts");
  assert.equal(P.hopPortText(g, far), "Drucker");
  assert.equal(P.portText(g, sw.ports[7].id), "Switch links, Port 8");
  // Dasselbe Inventargerät an zwei Kabeln ist ein Gerät mit zwei Anschlüssen.
  const devs = [...g.devices.values()].filter((d) => d.outside);
  assert.deepEqual(devs.map((d) => [d.name, d.ports.length, d.inventory_id]), [["PC Empfang", 2, 40], ["Drucker", 1, null]]);
  // Die Ausgangsdaten bleiben, wie sie waren.
  assert.equal(connections.find((c) => c.id === 7).port_b_id, null);
  const label = P.labelRows(g, [7])[0];
  assert.deepEqual([label.endA.here, label.endA.there], ["Switch links/7", "PC Empfang (Büro 2)"]);
});

test("Patchliste: eine Zeile je Kabel, der Switch ist das aktive Ende", () => {
  const { g } = outside();
  const rows = P.patchRows(g, [1], "switch").filter((r) => /PC Empfang|Drucker/.test(r.path));
  assert.deepEqual(rows.map((r) => [r.active.text, r.other.text]), [["Switch links/7", "PC Empfang (Büro 2)"], ["Switch links/8", "Drucker"], ["Switch links/9", "PC Empfang (Büro 2)"]]);
});

test("Kabelübersicht und Kabelliste: eigener Abschnitt, je Schrankgerät eine Gruppe, Name und Raum findbar", () => {
  const { one, sw, connections } = outside();
  const peers = new Map(connections.filter(P.isOutside).map((c) => [c.port_a_id, { id: null, outside: true, rack: "", device: c.end_name, room: c.end_room }]));
  const peerFor = (id) => peers.get(id) || { rack: "rechts", device: "Switch rechts", port: 24, portText: "Port 24" };
  const conns = P.withOutsideEnds(connections);
  const sections = C.cableGroups(one.units, conns, peerFor);
  assert.deepEqual(sections.map((s) => [s.key, s.count]), [["rack:1", 1], ["outside", 3], ["out:rechts", 1]]);
  const [group] = sections[1].groups;
  assert.deepEqual([group.a.name, group.kind, group.cables.map((k) => `${k.from.short}→${k.to.short}|${k.to.label}`)], ["Switch links", "outside", ["7→PC Empfang|Büro 2", "8→Drucker|", "9→PC Empfang|Büro 2"]]);
  assert.equal(C.filterCableGroups(sections, "büro").reduce((n, s) => n + s.count, 0), 2);
  const row = C.cableRows([sw], conns, peerFor).find((r) => r.id === 7);
  assert.deepEqual([row.to.text, row.to.port, row.external], ["PC Empfang (Büro 2)", "", true]);
});

test("Tauschen: das Kabel zieht mit um, die Umsteckliste nennt das Gerät – auch bei einem geplanten Gerät mit vielen Anschlüssen", () => {
  const { g, sw } = outside();
  const neu = S.plannedDevice({ name: "Neu", type: "switch", port_count: 48, sfp_port_count: 4 });
  const items = S.itemsOf(g, g.devices.get(sw.id));
  const map = S.suggest(g, sw, neu, items);
  assert.equal(map.get(sw.ports[6].id), 7);
  const checked = S.check(g, sw, neu, items, map);
  assert.equal(checked.find((x) => x.item.portId === sw.ports[6].id).state, "ok");
  const step = S.stepsOf(g, sw, neu, checked).find((x) => x.port_id === sw.ports[6].id);
  assert.deepEqual([step.peer, step.peer_rack, step.dest], ["PC Empfang (Büro 2)", "", "Port 7"]);
});

test("Was hängt daran?: der PC fehlt nicht, zwei Kabel zählen einmal", () => {
  const { g, sw } = outside();
  const r = I.impactOf(g, sw.id);
  const lost = r.offline.filter((x) => x.type === "outside");
  assert.deepEqual(lost.map((x) => [x.name, x.via, x.rack]), [["Drucker", "Port 8", ""], ["PC Empfang", "Port 7, Port 9", ""]]);
  assert.ok(r.inventory.some((x) => x.inventoryId === 40));
});

test("Netzwerkplan: Kante zum Inventargerät, ein Gerät ohne Inventar bekommt einen eigenen Knoten", () => {
  const t = netplan.buildTopology({
    locations: [{ id: 1, name: "Zentrale" }], racks: [{ id: 1, name: "R", location_id: 1 }], devices: [{ id: 5, rack_id: 1, name: "SW", type: "switch" }],
    ports: [{ id: 51, device_id: 5, port_number: 1, kind: "rj45", label: "" }, { id: 52, device_id: 5, port_number: 2, kind: "rj45", label: "" }, { id: 53, device_id: 5, port_number: 3, kind: "power", label: "" }],
    connections: [
      { id: 1, port_a_id: 51, port_b_id: null, end_device_id: 40, end_name: "PC", end_room: "" },
      { id: 2, port_a_id: 52, port_b_id: null, end_device_id: null, end_name: "Drucker", end_room: "Flur" },
      { id: 3, port_a_id: 53, port_b_id: null, end_device_id: null, end_name: "Monitor", end_room: "" },
    ],
    generalDevices: [{ id: 40, name: "PC Empfang", geraetetyp: "PC", ip_adresse: "", location_id: 1, linked_device_id: "" }], agents: [], networkOverviews: [],
  });
  assert.deepEqual(t.edges.filter((e) => e.kind === "cable").map((e) => [e.from, e.to]), [["r5", "g40"], ["r5", "k2"]]);
  assert.equal(t.nodes.find((n) => n.id === "g40").unwired, false);
  assert.deepEqual([t.nodes.find((n) => n.id === "k2").name, t.nodes.find((n) => n.id === "k2").typeLabel], ["Drucker", "Flur"]);
  assert.doesNotThrow(() => netplan.renderSvgDocument(netplan.layoutTopology(t)));
});

test("Oberfläche: Hinweis am Anschluss, Zustand beim Patchen, Knopf nur, wo er etwas bringt", () => {
  const s = outside();
  const ui = open(s);
  const tip = ui.run("rackPortTipHtml(__id)", { __id: s.sw.ports[6].id });
  assert.match(tip, /<strong>PC Empfang<\/strong> <span class="muted">Büro 2 · nicht im Schrank/);
  assert.match(tip, /VLAN 10/);
  assert.equal(ui.run("patchPortState(__id).word", { __id: s.sw.ports[7].id }), "belegt → Drucker");
  assert.match(ui.run("rackOutsideButtonHtml(__id)", { __id: s.sw.ports[0].id }), /data-rack-outside/);
  assert.equal(ui.run("rackOutsideButtonHtml(__id)", { __id: s.pf.ports[3].id }), "", "am Patchfeld gehört das hinten hin");
});
