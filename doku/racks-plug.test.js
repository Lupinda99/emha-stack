"use strict";
// Dose anschließen (2026-12-24, public/racks-plug.js): wo endet eine Dose, welcher Switch-Port ist der nächste freie?
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("./public/racks-plug.js");
const { net } = require("./test/rack-net.js");

// Zwei Verteiler in einem Raum, ein dritter woanders. PFE (Etage) führt mit einer Strecke in den Hauptverteiler auf PF.
const house = (more = {}) => net({
  racks: [{ id: 1, name: "Haupt", room_id: 5 }, { id: 2, name: "Neben", room_id: 5 }, { id: 3, name: "Etage", room_id: null }],
  devices: { PF: ["patchpanel", 12], SW: ["switch", 8, 2], POE: ["switch", 8], FAR: ["switch", 8], PFE: ["patchpanel", 12], FW: ["firewall", 4] },
  cables: ["PF:1-SW:1"], outlets: { "PF:1": ["2.01", "Büro 1"], "PF:2": ["2.02", "Büro 2"], "PFE:1": ["3.10", "Lager"], "PFE:2": ["3.2", "Lager"] },
  trunks: ["PFE:12-PF:12"],
  more: { SW: { position_u: 9 }, POE: { rack_id: 2, poe: true }, FAR: { rack_id: 3 }, PFE: { rack_id: 3 }, FW: { position_u: 2 }, ...more },
});

test("Dosen: freie zuerst, darin nach Bezeichnung (3.2 vor 3.10); Suche in Bezeichnung, Raum und Patchfeld", () => {
  const n = house();
  assert.deepEqual(D.outletRows(n.g).map((r) => [r.outlet.label, r.connected]), [["2.02", false], ["3.2", false], ["3.10", false], ["2.01", true]]);
  assert.deepEqual(D.outletRows(n.g, "lager").map((r) => r.outlet.label), ["3.2", "3.10"]);
  assert.equal(D.outletRows(n.g, "büro 2")[0].outlet.label, "2.02", "jedes Wort zählt für sich, die freie steht vorn");
  assert.deepEqual(D.outletRows(n.g, "gibtsnicht"), []);
  assert.deepEqual(D.outletRows(n.g, "pfe/1").map((r) => r.outlet.label), ["3.10"]);
  assert.equal(D.outletRows(n.g, "2.01")[0].at, "SW/1");
});

test("Ende einer Dose: am Gerät, am eigenen Patchfeld oder hinter Kabel und Strecke im anderen Verteiler", () => {
  const n = house();
  const end = (g, ref) => D.outletEnd(g, g.outletByPort.get(n.port(ref)));
  assert.deepEqual(end(n.g, "PF:1"), { portId: n.port("SW:1"), connected: true, blocked: false, other: null, planned: false });
  assert.deepEqual(end(n.g, "PF:2"), { portId: n.port("PF:2"), connected: false, blocked: false, other: null, planned: false });
  n.g.connByPort.get(n.port("PF:1")).planned = true;
  assert.deepEqual([D.outletRows(n.g, "2.01")[0].connected, D.outletRows(n.g, "2.01")[0].planned], [true, true], "das Kabel dorthin ist nur geplant");
  // Vorn von PFE/1 auf PFE/12 gesteckt: die Strecke bringt sie auf PF/12, dort gehört das nächste Kabel hinein.
  const c = { id: 99, port_a_id: n.port("PFE:1"), port_b_id: n.port("PFE:12"), purpose: "" };
  n.g.conns.set(99, c);
  n.g.connByPort.set(c.port_a_id, c).set(c.port_b_id, c);
  assert.deepEqual(end(n.g, "PFE:1"), { portId: n.port("PF:12"), connected: false, blocked: false, other: null, planned: false });
  assert.equal(D.plannedPath(n.g, n.g.outletByPort.get(n.port("PFE:1")), n.port("SW:2")), "Dose 3.10 (Lager) → PFE/1 → PFE/12 → [Haupt] PF/12 → SW/2");
});

test("Das Kabel einer Dose endet an einem Patchfeld, hinter dem nichts eingetragen ist: nicht frei, steht hinter den freien", () => {
  const n = net({ devices: { "PFA": ["patchpanel", 4], "PFB": ["patchpanel", 4], SW: ["switch", 4] }, cables: ["PFA:1-PFB:4"], outlets: { "PFA:1": ["1.01", ""], "PFA:2": ["1.02", ""] } });
  assert.deepEqual(D.outletRows(n.g).map((r) => [r.outlet.label, r.connected, r.blocked, r.at]), [["1.02", false, false, "PFA/2"], ["1.01", false, true, "PFB/4"]]);
  // Dose auf Dose rangiert: das andere Ende ist eine Dose, keine fehlende Strecke.
  const pair = net({ devices: { PF: ["patchpanel", 4] }, cables: ["PF:1-PF:3"], outlets: { "PF:1": ["1.01", ""], "PF:3": ["2.02", "Lager"] } });
  assert.deepEqual(D.outletRows(pair.g).map((r) => [r.outlet.label, r.blocked, r.other && r.other.label, r.at]), [["1.01", true, "2.02", "Dose 2.02 (Lager)"], ["2.02", true, "1.01", "Dose 1.01"]]);
});

test("Vorschlag: Switch im selben Schrank, dann im selben Raum, dann woanders; Router nur, wenn es keinen Switch gibt", () => {
  const n = house();
  const t = D.targets(n.g, n.port("PF:2"));
  assert.deepEqual(t.map((x) => [x.device.name, x.where]), [["SW", ""], ["POE", "gleicher Raum"], ["FAR", "anderer Schrank"]]);
  assert.equal(t[0].ports[0].port_number, 2, "Port 1 ist belegt");
  assert.ok(t[0].ports.every((p) => p.kind === "rj45"), "Kupfer kommt nicht auf SFP");
  n.dev("SW").planned = true;
  assert.deepEqual(D.targets(n.g, n.port("PF:2")).map((x) => x.device.name), ["POE", "FAR", "SW"], "nur Geplantes steht hinten");
  const only = net({ devices: { PF: ["patchpanel", 4], FW: ["firewall", 4] }, outlets: { "PF:1": ["1", ""] } });
  assert.deepEqual(D.targets(only.g, only.port("PF:1")).map((x) => x.device.name), ["FW"]);
  assert.deepEqual(D.targets(n.g, 99999), []);
});

test("Nur PoE; reservierte und defekte Anschlüsse werden übersprungen, volle Switches fallen weg", () => {
  const n = house();
  assert.deepEqual(D.targets(n.g, n.port("PF:2"), { poe: true }).map((x) => x.device.name), ["POE"]);
  n.dev("SW").ports[1].mark = "reserviert";
  n.dev("SW").ports[2].mark = "defekt";
  assert.equal(D.targets(n.g, n.port("PF:2"))[0].ports[0].port_number, 4);
  n.dev("SW").ports.forEach((p) => (p.mark = "reserviert"));
  assert.equal(D.targets(n.g, n.port("PF:2"))[0].device.name, "POE");
});

test("Zwei Switches im selben Schrank: der nähere zum Patchfeld gewinnt", () => {
  const n = net({ devices: { PF: ["patchpanel", 4], OBEN: ["switch", 4], UNTEN: ["switch", 4] }, outlets: { "PF:1": ["1", ""] }, more: { PF: { position_u: 10 }, OBEN: { position_u: 1 }, UNTEN: { position_u: 11 } } });
  assert.deepEqual(D.targets(n.g, n.port("PF:1")).map((x) => x.device.name), ["UNTEN", "OBEN"]);
});
