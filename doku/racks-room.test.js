// Räume mit mehreren Schränken (2026-12-20): Regeln, Kennzahlen und Zeichnung aus public/racks-room.js ohne Browser.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const R = require("./public/racks-room");

const dev = (id, over = {}) => ({ id, name: `Gerät ${id}`, type: "switch", position_u: 1, height_u: 1, port_count: 0, sfp_port_count: 0, mount_side: "front", ports: [], ...over });
const port = (id, n = 1, kind = "rj45") => ({ id, port_number: n, kind, label: "" });

test("roomFieldsFrom: Name Pflicht, Grenzen, Reihen aus Liste oder Anzahl", () => {
  assert.match(R.roomFieldsFrom({ name: "  " }).error, /Name fehlt/);
  assert.match(R.roomFieldsFrom({ name: "x".repeat(121) }).error, /länger/);
  assert.match(R.roomFieldsFrom({ name: "Raum", notes: "x".repeat(4001) }).error, /Notiz/);
  assert.deepEqual(R.roomFieldsFrom({ name: " Serverraum " }).value, { name: "Serverraum", notes: "", row_names: ["Reihe 1"] });
  assert.deepEqual(R.roomFieldsFrom({ name: "R", row_names: ["A", " B "] }).value.row_names, ["A", "B"]);
  assert.match(R.roomFieldsFrom({ name: "R", row_names: [] }).error, /1 bis 12/);
  assert.match(R.roomFieldsFrom({ name: "R", row_names: ["A", ""] }).error, /Reihe 2/);
  assert.match(R.roomFieldsFrom({ name: "R", row_names: Array(13).fill("x") }).error, /1 bis 12/);
  // Anzahl: vorhandene Namen bleiben, neue heißen „Reihe n“
  assert.deepEqual(R.roomFieldsFrom({ row_count: 3 }, { name: "R", notes: "n", row_names: ["Gang A"] }).value, { name: "R", notes: "n", row_names: ["Gang A", "Reihe 2", "Reihe 3"] });
  assert.match(R.roomFieldsFrom({ name: "R", row_count: "0" }).error, /1 bis 12/);
});

test("placementFrom: ohne Raum, Raum mit Reihe/Platz, ungültige Werte abgelehnt", () => {
  assert.deepEqual(R.placementFrom({ room_id: null }).value, { room_id: null, row: null, pos: null });
  assert.deepEqual(R.placementFrom({ room_id: "4", row: "2", pos: "3" }).value, { room_id: 4, row: 2, pos: 3 });
  assert.deepEqual(R.placementFrom({ room_id: 4 }).value, { room_id: 4, row: 1, pos: null });
  assert.ok(R.placementFrom({ room_id: "x" }).error);
  assert.ok(R.placementFrom({ room_id: 4, row: 13 }).error);
  assert.ok(R.placementFrom({ room_id: 4, pos: 0 }).error);
  assert.ok(R.placementFrom({ room_id: 4, pos: 1.5 }).error);
});

test("insertOrder: einsortieren, ans Ende, ohne Doppel", () => {
  assert.deepEqual(R.insertOrder([1, 2, 3], 9, 2), [1, 9, 2, 3]);
  assert.deepEqual(R.insertOrder([1, 2, 3], 9, null), [1, 2, 3, 9]);
  assert.deepEqual(R.insertOrder([1, 2, 3], 9, 99), [1, 2, 3, 9]);
  assert.deepEqual(R.insertOrder([1, 2, 3], 2, 1), [2, 1, 3]);
  assert.deepEqual(R.insertOrder([], 5, 3), [5]);
});

test("Reihenfolge: von hinten gespiegelt, Nachbarn links/rechts, Standortwechsel", () => {
  const racks = [{ id: 3, room_id: 1, room_row: 1, room_pos: 2 }, { id: 1, room_id: 1, room_row: 1, room_pos: 1 }, { id: 7, room_id: 1, room_row: 1, room_pos: 3 }];
  assert.deepEqual(R.viewOrder(racks).map((r) => r.id), [1, 3, 7]);
  assert.deepEqual(R.viewOrder(racks, "rear").map((r) => r.id), [7, 3, 1]);
  const nb = R.neighbours(racks[0], racks);
  assert.equal(nb.left.id, 1);
  assert.equal(nb.right.id, 7);
  assert.deepEqual(R.neighbours({ id: 9, room_id: null }, racks), { left: null, right: null });
  const rows = R.rowsOf({ id: 1, row_names: ["A", "B"] }, [...racks, { id: 8, room_id: 1, room_row: 2, room_pos: 1 }, { id: 9, room_id: 2, room_row: 1, room_pos: 1 }]);
  assert.deepEqual(rows.map((r) => [r.name, r.racks.map((x) => x.id)]), [["A", [1, 3, 7]], ["B", [8]]]);
  assert.equal(R.locationChange({ location_id: 2 }, { location_id: 5 }), 5);
  assert.equal(R.locationChange({ location_id: 5 }, { location_id: 5 }), null);
  assert.equal(R.locationChange({ location_id: 5 }, { location_id: null }), null);
});

test("suggestGroups: nur Schränke ohne Raum, je Standort ab zwei, größte Gruppe zuerst", () => {
  const racks = [
    { id: 1, name: "B", location_id: 10, room_id: null },
    { id: 2, name: "A", location_id: 10, room_id: null },
    { id: 3, name: "C", location_id: 10, room_id: 5 },
    { id: 4, name: "D", location_id: 11, room_id: null },
    { id: 5, name: "E", location_id: 12, room_id: null },
    { id: 6, name: "F", location_id: 12, room_id: null },
    { id: 7, name: "G", location_id: 12, room_id: null },
  ];
  const g = R.suggestGroups(racks, [{ id: 10, name: "Zentrale" }, { id: 12, name: "Lager" }]);
  assert.deepEqual(g.map((x) => [x.locationName, x.racks.map((r) => r.id)]), [["Lager", [5, 6, 7]], ["Zentrale", [2, 1]]]);
  assert.equal(R.defaultRoomName("Lager"), "Serverraum Lager");
  assert.equal(R.defaultRoomName(""), "Serverraum");
});

function sampleRoom() {
  // Zwei Schränke nebeneinander, ein Kabel dazwischen, eines nach draußen, eines im Schrank.
  const a = { id: 1, name: "Schrank A", height_u: 12, room_id: 1, room_row: 1, room_pos: 1, devices: [
    dev(11, { position_u: 1, port_count: 2, power_w: 40, ports: [port(101, 1), port(102, 2)] }),
    dev(12, { position_u: 3, port_count: 1, type: "patchpanel", ports: [port(103, 1)] }),
  ] };
  const b = { id: 2, name: "Schrank B", height_u: 24, room_id: 1, room_row: 1, room_pos: 2, devices: [
    dev(21, { position_u: 5, height_u: 2, type: "server", port_count: 1, power_w: 200, ports: [port(201, 1)] }),
  ] };
  const connections = [
    { id: 1, port_a_id: 101, port_b_id: 201, purpose: "uplink", length_cm: 300, cable_type: "Cat6a" },
    { id: 2, port_a_id: 102, port_b_id: 999, purpose: "" },
    { id: 3, port_a_id: 103, port_b_id: 102, purpose: "daten" },
  ];
  return { racks: [a, b], connections };
}

test("classify + metrics: zwischen, außen, innen; HE und Leistung je Schrank und gesamt", () => {
  const { racks, connections } = sampleRoom();
  const c = R.classify(racks, connections);
  assert.deepEqual([c.inside.length, c.between.length, c.outside.length], [1, 1, 1]);
  const m = R.metrics(racks, connections);
  assert.deepEqual(m.racks.map((x) => [x.id, x.usedU, x.freeU, x.powerW]), [[1, 2, 10, 40], [2, 2, 22, 200]]);
  assert.equal(m.total.racks, 2);
  assert.equal(m.total.heightU, 36);
  assert.equal(m.total.usedU, 4);
  assert.equal(m.total.powerW, 240);
  assert.equal(m.total.cablesBetween, 1);
  assert.equal(m.total.cablesOut, 1);
});

test("betweenRows: Liste der Kabel zwischen Schränken mit Port-Anzeige, Zweck und Länge", () => {
  const { racks, connections } = sampleRoom();
  const rows = R.betweenRows(racks, connections);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].from.rack, "Schrank A");
  assert.equal(rows[0].to.rack, "Schrank B");
  assert.equal(rows[0].purposeLabel, "Uplink");
  assert.equal(rows[0].mark, "U");
  assert.equal(rows[0].length, "3 m");
  assert.match(rows[0].from.port, /1/);
});

test("rowDrawing: gleicher Maßstab, HE-bündig am Boden, Kabel über die Trasse, Stummel, Rückseite gespiegelt", () => {
  const { racks, connections } = sampleRoom();
  const d = R.rowDrawing(racks, connections, { unitPx: 10 });
  assert.equal(d.racks.length, 2);
  const [A, B] = d.racks;
  assert.ok(A.x < B.x, "Platz 1 links");
  // HE-bündig am Boden: Unterkanten gleich, der kleinere Schrank beginnt tiefer
  assert.equal(A.y + A.h, B.y + B.h);
  assert.ok(A.y > B.y);
  assert.equal(A.w, B.w);
  const between = d.cables.find((k) => k.id === 1);
  const stub = d.cables.find((k) => k.id === 2);
  assert.ok(between && !between.stub);
  assert.ok(stub && stub.stub);
  assert.equal(d.cables.some((k) => k.id === 3), false, "Kabel im selben Schrank gehören in die Schrankansicht");
  // Trasse liegt über beiden Schränken
  assert.ok(between.mark.y < B.y);
  assert.match(between.d, /^M[\d.]+ [\d.]+V/);
  const rear = R.rowDrawing(racks, connections, { unitPx: 10, side: "rear" });
  assert.deepEqual(rear.racks.map((r) => r.id), [2, 1]);
  // Ports der Vorderseite sind von hinten nicht zu sehen: kein Kabel, aber gezählt
  assert.equal(rear.cables.length, 0);
  assert.ok(rear.hiddenOtherSide >= 1);
  // Größerer Maßstab = größere Zeichnung
  assert.ok(R.rowDrawing(racks, connections, { unitPx: 18 }).width > d.width);
});

test("dropPosition: Platz aus der x-Lage, von hinten gespiegelt", () => {
  const { racks } = sampleRoom();
  const third = { ...racks[1], id: 3, name: "C", room_pos: 3, devices: [] };
  const d = R.rowDrawing([...racks, third], [], { unitPx: 10 });
  const [A, B, C] = d.racks;
  assert.equal(R.dropPosition(d, A.x - 5, 3), 1);
  assert.equal(R.dropPosition(d, B.x + B.w - 2, 3), 3);
  assert.equal(R.dropPosition(d, C.x + C.w / 2 + 1, 1), 3);
  const r = R.rowDrawing([...racks, third], [], { unitPx: 10, side: "rear" });
  // von hinten: ganz links = rechtes Ende von vorn
  assert.equal(R.dropPosition(r, r.racks[0].x - 5, 99), 4);
});

test("roomPlacement + roomCablePoints: Reihen hintereinander mit Gang, Kabel über die Schränke", () => {
  const rows = [
    { row: 1, racks: [{ id: 1, room_pos: 1 }, { id: 2, room_pos: 2 }] },
    { row: 2, racks: [{ id: 3, room_pos: 1 }] },
  ];
  const p = R.roomPlacement(rows, { depthOf: () => 1000, heightOf: (r) => (r.id === 2 ? 2000 : 1000), aisleMm: 1200 });
  const at = new Map(p.racks.map((r) => [r.id, r]));
  assert.equal(at.get(2).x - at.get(1).x, 600);
  assert.equal(at.get(1).z, -500);
  assert.equal(at.get(3).z, -500 - 1000 - 1200);
  assert.ok(p.bounds.max.y >= 2000);
  const pts = R.roomCablePoints({ x: 0, y: 100, z: 400, normalZ: 1 }, { x: 600, y: 300, z: 400, normalZ: 1 }, { trayY: 2100 });
  assert.equal(Math.max(...pts.map((q) => q.y)), 2100);
  assert.deepEqual(pts[0], { x: 0, y: 100, z: 400 });
  assert.deepEqual(pts[pts.length - 1], { x: 600, y: 300, z: 400 });
});

test("Migration: additiv und idempotent, Grenzen wie LIMITS", () => {
  const sql = fs.readFileSync(path.join(__dirname, "migrations", "202612201500_schrank_raum.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS rack_rooms/);
  for (const col of ["room_id", "room_row", "room_pos"]) assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${col}`));
  assert.match(sql, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /BETWEEN 1 AND 12/);
  assert.match(sql, /BETWEEN 1 AND 200/);
  assert.match(sql, /BETWEEN 1 AND 120/);
  assert.match(sql, /<= 4000/);
  assert.deepEqual([R.LIMITS.rows, R.LIMITS.pos, R.LIMITS.name, R.LIMITS.notes], [[1, 12], [1, 200], 120, 4000]);
  const code = sql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(code, /\bUPDATE\s+\w+\s+SET\b|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b/i, "keine Datenänderung in der Migration");
});

test("seed-demo: Demo-Raum nennt vorhandene Schränke, Geräte und freie Ports", () => {
  const seed = require("./seed-demo");
  const R0 = seed.DEMO_RAUM;
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => (c.racks || []).some((r) => r.name === R0.racks[0]));
  assert.ok(musterbau, "erster Schrank stammt aus einem Demo-Kunden");
  const racks = { [R0.racks[0]]: musterbau.racks.find((r) => r.name === R0.racks[0]), [R0.racks[1]]: seed.DEMO_SCHRANK };
  const used = new Set();
  for (const rk of Object.values(racks)) for (const c of rk.connections) for (const e of [c.a, c.b]) used.add(`${rk.name}|${e[0]}|${e[1]}`);
  for (const c of R0.connections) {
    for (const [rackName, deviceName, n] of [c.a, c.b]) {
      const d = racks[rackName].devices.find((x) => x.name === deviceName);
      assert.ok(d, `${deviceName} in ${rackName}`);
      assert.ok(n >= 1 && n <= (d.port_count || 0), `Port ${n} an ${deviceName}`);
      assert.ok(!used.has(`${rackName}|${deviceName}|${n}`), `Port ${n} an ${deviceName} ist frei`);
    }
  }
  assert.match(seed.raumDemoLine(), new RegExp(R0.name));
});
