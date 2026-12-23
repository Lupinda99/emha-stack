"use strict";
// Zwei Beispielschränke für die Tests der Schrank-Oberfläche: links Patchfeld, Switch und Server, rechts ein Switch; ein Kabel
// im linken Schrank, eines hinüber. Die Geräte tragen echte Bibliotheksmodelle, die Anschlüsse fortlaufende Kennungen.
const L = require("../public/racks-library.js");
const { loadRacksUi } = require("./racks-ui.js");

let nextId = 100;
function device(id, name, modelId, over = {}) {
  const model = L.findModel(modelId);
  const c = L.modelCounts(model);
  const ports = [];
  let nr = 1;
  for (const [kind, n] of [["rj45", c.port_count], ["sfp", c.sfp_port_count], ["power", c.power_port_count]]) for (let i = 0; i < n; i++) ports.push({ id: nextId++, port_number: nr++, kind, label: "" });
  return { id, name, type: model.type, rack_id: 1, position_u: 1, height_u: model.height_u, mount_side: "front", shelf_id: null, library_model: model.id, power_w: null, ...c, ports, ...over };
}
// Zwei Schränke: Patchfeld + Switch + Server links, Switch rechts. Ein Kabel im linken Schrank, eines hinüber.
function sample() {
  const pf = device(11, "Patchfeld A", "generic-patch-24", { position_u: 2 });
  const sw = device(12, "Switch links", "generic-switch-24", { position_u: 3 });
  const srv = device(13, "Server", "generic-server-2u", { position_u: 8 });
  const other = device(21, "Switch rechts", "generic-switch-24", { rack_id: 2, position_u: 1 });
  const connections = [
    { id: 1, port_a_id: pf.ports[0].id, port_b_id: sw.ports[4].id, purpose: "", cable_type: "Cat7", length_cm: 50 },
    { id: 2, port_a_id: sw.ports[23].id, port_b_id: other.ports[23].id, purpose: "uplink" },
  ];
  const racks = [{ id: 1, name: "links", height_u: 42, customer_id: 5 }, { id: 2, name: "rechts", height_u: 42, customer_id: 5 }];
  const left = { rack: racks[0], devices: [pf, sw, srv], side: "front" };
  const right = { rack: racks[1], devices: [other], side: "front" };
  const ws = (units) => ({ units, devices: units.flatMap((u) => u.devices), connections, customerId: 5, ctx: {} });
  return { pf, sw, srv, other, racks, connections, one: ws([left]), pair: ws([left, right]), graph: { racks, devices: [pf, sw, srv, other], connections, outlets: [] } };
}
function open(s, opts) {
  const ui = loadRacksUi(opts);
  ui.run("patchUi.graph = window.dokuRackPatch.buildGraph(__g)", { __g: s.graph });
  return ui;
}

module.exports = { device, sample, open };
