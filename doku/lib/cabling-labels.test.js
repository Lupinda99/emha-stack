"use strict";
// Verkabelung für den Etikettendruck (lib/cabling-labels.js), ohne Datenbank.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cablingOf } = require("./cabling-labels");

const port = (id, nr, more = {}) => ({ id, port_number: nr, kind: "rj45", label: "", ...more });
const data = {
  racks: [{ id: 2, name: "Verteiler 10" }, { id: 1, name: "Verteiler 2" }],
  devices: [
    { id: 11, name: "PF1", type: "patchpanel", rack_id: 1, position_u: 1, library_model: null, ports: [port(101, 1), port(102, 2, { label: "Kamera" }), port(103, 3), port(104, 4, { kind: "power" })] },
    { id: 12, name: "SW1", type: "switch", rack_id: 1, position_u: 2, library_model: null, ports: [port(201, 1), port(202, 2)] },
    { id: 21, name: "PF9", type: "patchpanel", rack_id: 2, position_u: 1, library_model: null, ports: [port(301, 1)] },
  ],
  connections: [
    { id: 1, port_a_id: 201, port_b_id: 101, cable_no: "107", cable_type: "Cat6a", length_cm: 50, cable_color: "blau", purpose: "", planned: false },
    { id: 2, port_a_id: 202, port_b_id: null, end_name: "PC Empfang", end_room: "Büro 2", cable_no: "9", purpose: "", planned: true },
    { id: 3, port_a_id: 103, port_b_id: 301, cable_no: "", purpose: "" },
  ],
  outlets: [{ id: 5, port_id: 101, label: "1.04", room: "Büro", location_name: "" }, { id: 6, port_id: 102, peer_port_id: 301, label: "" }, { id: 7, port_id: 301, peer_port_id: 102, label: "" }],
};

test("Kabel nach Nummer, Patchfeld zuerst, mit Schränken; auch geplante und solche nach draußen", () => {
  const { cables } = cablingOf(data);
  assert.deepEqual(cables.map((c) => c.no), ["9", "107", ""]);
  assert.deepEqual(cables[1], { id: 1, no: "107", from: "PF1/1", to: "SW1/1", fromRack: "Verteiler 2", toRack: "Verteiler 2", rackIds: [1], type: "Cat6a", length: "50 cm", color: "Blau", purpose: "Daten", planned: false });
  assert.deepEqual([cables[0].from, cables[0].to, cables[0].planned, cables[0].rackIds], ["SW1/2", "PC Empfang (Büro 2)", true, [1]]);
  assert.deepEqual(cables[2].rackIds, [1, 2]);
});

test("Dosen und Patchfelder: Aufdruck ist die Dose, sonst die Beschriftung, sonst die Nummer; Strecken und Strom fehlen", () => {
  const { racks, outlets, panels } = cablingOf(data);
  assert.deepEqual(racks.map((r) => r.name), ["Verteiler 2", "Verteiler 10"]);
  assert.deepEqual(outlets, [{ id: 5, label: "1.04", room: "Büro", panel: "PF1/1", rack: "Verteiler 2", rackId: 1 }]);
  assert.deepEqual(panels.map((p) => p.name), ["PF1", "PF9"]);
  assert.deepEqual(panels[0].ports, [{ nr: "1", text: "1.04" }, { nr: "2", text: "Kamera" }, { nr: "3", text: "3" }]);
});
