"use strict";
const P = require("../public/racks-patch.js");

// Kleines Netz aus einer Kurzform: devices { Name: [Art, Ports, SFP, Strom] }, cables ["SW1:1-PF1:3", …] (Anschluss = Nummer am
// Gerät, „S1“ = erster Stromanschluss, dahinter |Notiz|Zweck), outlets { "PF1:3": ["2.01", "Büro"] }, trunks ["PF1:12-PF2:12"],
// more { Name: { rack_id: 2, poe: true … } }. Rückgabe { g, dev(Name), id(Name), port("SW1:3") }.
function net({ devices, cables = [], outlets = {}, trunks = [], labels = {}, racks = [{ id: 1, name: "Verteiler" }], more = {} }) {
  let next = 1;
  const list = Object.entries(devices).map(([name, [type, rj45 = 0, sfp = 0, power = 0]], i) => {
    const ports = [];
    for (const [kind, n] of [["rj45", rj45], ["sfp", sfp], ["power", power]]) for (let k = 0; k < n; k++) ports.push({ id: next++, port_number: ports.length + 1, kind, label: "" });
    return { id: 100 + i, name, type, rack_id: 1, position_u: i + 1, height_u: 1, port_count: rj45, sfp_port_count: sfp, power_port_count: power, ports, poe: false, library_model: null, inventory_id: null, ...more[name] };
  });
  const port = (ref) => {
    const [name, at] = ref.split(":");
    const d = list.find((x) => x.name === name);
    return at.startsWith("S") ? d.ports.filter((p) => p.kind === "power")[Number(at.slice(1)) - 1] : d.ports[Number(at) - 1];
  };
  for (const [ref, text] of Object.entries(labels)) port(ref).label = text;
  const connections = cables.map((c, i) => {
    const [ends, note = "", purpose = ""] = c.split("|");
    const [a, b] = ends.split("-").map(port);
    return { id: i + 1, port_a_id: a.id, port_b_id: b.id, purpose: a.kind === "power" ? "strom_a" : purpose, note };
  });
  const rear = Object.entries(outlets).map(([ref, [label, room]]) => ({ port_id: port(ref).id, label, room, location_name: "", peer_port_id: null }));
  for (const t of trunks) {
    const [a, b] = t.split("-").map(port);
    rear.push({ port_id: a.id, label: "", peer_port_id: b.id }, { port_id: b.id, label: "", peer_port_id: a.id });
  }
  rear.forEach((o, i) => (o.id = 500 + i));
  const g = P.buildGraph({ racks, devices: list, connections, outlets: rear });
  const dev = (name) => list.find((d) => d.name === name);
  return { g, dev, id: (name) => dev(name).id, port: (ref) => port(ref).id };
}

module.exports = { net };
