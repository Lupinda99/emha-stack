// Planliste (2026-12-25): was geplant ist, was abgehakt wurde, welche Patchkabel mitmüssen. Reines Modell (public/racks-plan.js), ohne
// DOM und Datenbank.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("./public/racks-patch");
const L = require("./public/racks-plan");

const NOW = new Date("2026-12-25T12:00:00Z").getTime();
const days = (n) => new Date(NOW - n * 86400000).toISOString();
const ports = (from, n, kind = "rj45") => Array.from({ length: n }, (_, i) => ({ id: from + i, port_number: i + 1, kind, label: "" }));
const dev = (id, name, type, rack, u, list, more = {}) => ({ id, name, type, rack_id: rack, position_u: u, height_u: 1, mount_side: "front", library_model: null, planned: false, ports: list, ...more });
const cable = (id, a, b, more = {}) => ({ id, port_a_id: a, port_b_id: b, planned: true, cable_type: "Cat6a", length_cm: 100, cable_color: "blau", purpose: "", cable_no: "", ...more });
const g = P.buildGraph({
  racks: [{ id: 1, name: "Verteiler 2" }, { id: 2, name: "Verteiler 10" }],
  devices: [
    dev(11, "PF1", "patchpanel", 1, 1, ports(100, 8)), dev(12, "SW1", "switch", 1, 2, [...ports(200, 8), ...ports(250, 1, "power").map((p) => ({ ...p, port_number: 9 }))]),
    dev(13, "Neu", "switch", 1, 5, ports(300, 8), { planned: true, plan_note: "Januar", height_u: 2 }), dev(14, "Fertig", "router", 1, 9, [], { plan_done_at: days(3), plan_done_by: "anna@firma.test" }),
    dev(15, "Früher", "router", 1, 10, [], { plan_done_at: days(20) }), dev(21, "PF9", "patchpanel", 2, 1, ports(400, 8)),
  ],
  connections: [
    cable(1, 300, 101), cable(2, 100, 301, { cable_no: "7" }), cable(3, 200, 400, { length_cm: 300, cable_color: "" }), cable(4, 201, null, { end_name: "PC", end_room: "Büro", length_cm: null }),
    cable(5, 102, 202, { planned: false, plan_done_at: days(1), plan_done_by: "x" }), cable(6, 103, 203, { planned: false }), cable(7, 401, 402),
  ],
});

test("Liste eines Schranks: offene und kürzlich erledigte, Patchfeld vorn, Schrank nur bei Kabeln über zwei", () => {
  const plan = L.planOf(g, [1], NOW);
  assert.deepEqual(plan.devices.map((d) => [d.name, d.place, d.note, d.done]), [["Neu", "HE 5–6", "Januar", false], ["Fertig", "HE 9", "", true]]);
  assert.deepEqual(plan.cables.map((c) => [c.id, c.from, c.to, c.done]), [
    [2, "PF1, Port 1", "Neu, Port 2", false], [1, "PF1, Port 2", "Neu, Port 1", false], [5, "PF1, Port 3", "SW1, Port 3", true], [4, "SW1, Port 2", "PC (Büro)", false], [3, "PF9, Port 1 (Verteiler 10)", "SW1, Port 1 (Verteiler 2)", false],
  ]);
  assert.deepEqual([plan.open, plan.done], [{ devices: 1, cables: 4 }, 2]);
  assert.equal(L.itemsText(plan.open), "1 Gerät und 4 Kabel");
  assert.deepEqual(L.openOf(g, [1]), { devices: 1, cables: 4 });
});

test("alle Schränke des Kunden, und was nicht dazugehört", () => {
  const all = L.planOf(g, null, NOW);
  assert.deepEqual(all.cables.map((c) => c.id).sort(), [1, 2, 3, 4, 5, 7]);
  assert.deepEqual(L.planOf(g, [2], NOW).cables.map((c) => c.id), [3, 7]);
  assert.equal(L.itemsText({ devices: 0, cables: 0 }), "");
});

test("Kabel zum Mitnehmen: gleiche zusammen, nur offene, ohne Länge am Ende", () => {
  const { material } = L.planOf(g, [1], NOW);
  assert.deepEqual(material.map((m) => [m.count, m.kind, m.length, m.color]), [[2, "Cat6a", "1 m", "Blau"], [1, "Cat6a", "3 m", ""], [1, "Cat6a", "", "Blau"]]);
  assert.equal(L.materialOf([{ kind: "Stromkabel", lengthCm: 100, length: "1 m", color: "" }])[0].kind, "Stromkabel");
});

test("Was mit einem Gerät als geplant gälte: seine gesteckten Kabel, beim Fachboden auch, was darauf steht", () => {
  const n = P.buildGraph({
    racks: [{ id: 1, name: "V" }],
    devices: [dev(1, "SW", "switch", 1, 1, ports(10, 4)), dev(2, "Boden", "other", 1, 5, []), dev(3, "Router", "router", 1, 5, ports(30, 4), { shelf_id: 2 }), dev(4, "Neu", "router", 1, 5, ports(40, 4), { shelf_id: 2, planned: true })],
    connections: [cable(1, 10, 30, { planned: false }), cable(2, 11, 12), cable(3, 13, 40)],
  });
  assert.deepEqual([1, 2, 3].map((id) => L.boundTo(n, n.devices.get(id))), [{ devices: 0, cables: 1 }, { devices: 1, cables: 1 }, { devices: 0, cables: 1 }]);
  assert.deepEqual([[0, 0], [0, 1], [0, 12], [1, 0], [2, 1]].map(([devices, cables]) => L.boundText({ devices, cables })), [
    "", "So lange gilt auch sein Kabel als geplant.", "So lange gelten auch seine 12 Kabel als geplant.", "So lange gilt auch 1 Gerät darauf als geplant.", "So lange gelten auch 2 Geräte darauf und ein Kabel als geplant.",
  ]);
});

test("Was ein Haken sonst noch geändert hat, steht als Satz dabei", () => {
  const change = (devices, cables) => ({ devices: devices.map((id) => ({ id })), cables: cables.map((id) => ({ id })) });
  const say = (devices, cables, own, done) => L.alsoText(g, change(devices, cables), { devices: [], cables: [], ...own }, done);
  assert.equal(say([], [1], { cables: [1] }, true), "");
  assert.equal(say([13], [1], { cables: [1] }, true), "Damit ist auch „Neu“ eingebaut.");
  assert.equal(say([13, 14], [1, 2], { cables: [1] }, true), "Damit sind auch „Neu“, „Fertig“ eingebaut, ein Kabel steckt wieder.");
  assert.equal(say([13], [1, 2], { devices: [13] }, true), "Damit stecken auch 2 Kabel wieder.");
  assert.equal(say([13], [1], { devices: [13] }, false), "Damit gilt auch ein Kabel wieder als geplant.");
  assert.equal(say([13, 14], [1, 2, 3], { devices: [13] }, false), "Damit gelten auch „Fertig“ und 3 Kabel wieder als geplant.");
});

test("CSV: Geräte und Kabel untereinander, Stand als Wort", () => {
  const lines = L.planCsv(L.planOf(g, [1], NOW)).split("\r\n");
  assert.match(lines[1], /^"Gerät";"";"Verteiler 2";"Neu";"HE 5–6";.*"Januar";"offen"$/);
  assert.match(lines[3], /^"Kabel";"7";"Verteiler 2";"PF1, Port 1";"Neu, Port 2";"Cat6a";"1 m";"Blau";"Daten";"";"";"offen"$/);
  assert.match(lines[2], /"erledigt 22\.12\.2026"$/);
});
