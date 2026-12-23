"use strict";
// Schrank Stufe 3, 3D: Rechenteil public/racks-3d-layout.js (Maße, Quader, Port-Punkte, Kabelwege,
// Kameraposen, Texturbeschreibung) — rein, ohne three.js und ohne DOM.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Lay = require("./public/racks-3d-layout.js");
const Lib = require("./public/racks-library.js");
const M = require("./public/racks-model.js");

const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

let nextPort = 1;
function dev(id, over = {}) {
  const d = { id, name: `Gerät ${id}`, type: "switch", position_u: 1, height_u: 1, port_count: 8, sfp_port_count: 0, power_port_count: 0, mount_side: "front", depth_mm: null, power_w: null, library_model: null, ports: [], ...over };
  if (!over.ports) {
    for (let i = 1; i <= d.port_count; i++) d.ports.push({ id: nextPort++, port_number: i, kind: "rj45", label: "" });
    for (let i = 1; i <= d.sfp_port_count; i++) d.ports.push({ id: nextPort++, port_number: d.port_count + i, kind: "sfp", label: "" });
    for (let i = 1; i <= d.power_port_count; i++) d.ports.push({ id: nextPort++, port_number: d.port_count + d.sfp_port_count + i, kind: "power", label: "" });
  }
  return d;
}
const conn = (id, a, b, over = {}) => ({ id, port_a_id: a, port_b_id: b, purpose: "", ...over });
const rack = { id: 1, name: "R1", height_u: 12, depth_mm: 1000 };

test("rackFrame: Maße, HE-Skala, Schienenebenen, unbekannte Tiefe mit Vorgabe", () => {
  const f = Lay.rackFrame(rack);
  near(f.heightMm, 12 * 44.45 + 80);
  assert.equal(f.depthMm, 1000);
  assert.equal(f.depthKnown, true);
  assert.equal(f.marks.length, 12);
  assert.equal(f.marks[0].u, 1);
  // HE 1 ist oben (wie in 2D): die Marke von HE 1 liegt am höchsten, HE 12 unten.
  near(f.marks[0].y, 40 + 11 * 44.45 + 44.45 / 2);
  near(f.marks[11].y, 40 + 44.45 / 2);
  near(f.marks[10].y - f.marks[11].y, 44.45);
  assert.equal(f.railFrontZ, 470);
  assert.equal(f.railRearZ, -470);
  const g = Lay.rackFrame({ height_u: 4, depth_mm: null });
  assert.equal(g.depthMm, Lay.DEFAULT_RACK_DEPTH_MM);
  assert.equal(g.depthKnown, false);
  // unsinnige Eingaben brechen nichts
  assert.equal(Lay.rackFrame({}).heightU, 1);
});

test("deviceBox: Höhe nach HE, Tiefe, Einbauseite, halbe Breite, Kürzung", () => {
  const f = Lay.rackFrame(rack);
  const a = Lay.deviceBox(dev(1, { position_u: 3, height_u: 2, depth_mm: 400 }), f);
  // HE 3–4 von oben in einem 12-HE-Schrank: Unterkante = Unterkante von HE 4 (8 HE darunter).
  near(a.yMin, 40 + 8 * 44.45 + 0.5);
  near(a.yMax - a.yMin, 2 * 44.45 - 1);
  assert.equal(a.depthMm, 400);
  assert.equal(a.depthKnown, true);
  assert.equal(a.zMax, f.railFrontZ, "vorn eingebaut: Blende in der vorderen Schienenebene");
  near(a.zMin, f.railFrontZ - 400);
  assert.equal(a.faceZ.front, a.zMax);
  assert.equal(a.faceZ.rear, a.zMin);
  near(a.widthMm, 482.6);
  assert.equal(a.half, false);
  assert.equal(a.positionU, 3);

  const r = Lay.deviceBox(dev(2, { mount_side: "rear", depth_mm: 300 }), f);
  assert.equal(r.zMin, f.railRearZ, "hinten eingebaut: Blende in der hinteren Schienenebene");
  near(r.zMax, f.railRearZ + 300);
  assert.equal(r.side, "rear");

  const unknown = Lay.deviceBox(dev(3), f);
  assert.equal(unknown.depthMm, Lay.DEFAULT_DEVICE_DEPTH_MM);
  assert.equal(unknown.depthKnown, false);

  const fromModel = Lay.deviceBox(dev(4, { library_model: "generic-server-1u" }), f);
  assert.equal(fromModel.depthMm, Lib.findModel("generic-server-1u").depth_mm, "Tiefe aus dem Bibliotheksmodell");
  assert.equal(fromModel.depthKnown, true);

  const half = Lay.deviceBox(dev(5, { library_model: "generic-switch-8-half" }), f);
  assert.equal(half.half, true);
  near(half.widthMm, 241.3);

  const tooDeep = Lay.deviceBox(dev(6, { depth_mm: 1900 }), f);
  assert.equal(tooDeep.clamped, true);
  assert.ok(tooDeep.zMin > -f.depthMm / 2, "bleibt im Schrank");
});

test("deviceBox: zwei Geräte vorn und hinten auf derselben HE überschneiden sich nicht, wenn die Tiefen passen", () => {
  const f = Lay.rackFrame(rack);
  const v = Lay.deviceBox(dev(1, { depth_mm: 400 }), f);
  const h = Lay.deviceBox(dev(2, { mount_side: "rear", depth_mm: 400 }), f);
  assert.ok(v.zMin >= h.zMax, `${v.zMin} >= ${h.zMax}`);
});

test("devicePortPoints: alle Ports auf der Fläche, Seite und Spiegelung nach Blickrichtung", () => {
  const f = Lay.rackFrame(rack);
  const sw = dev(1, { library_model: "generic-switch-24", port_count: 24, position_u: 5 });
  const box = Lay.deviceBox(sw, f);
  const pts = Lay.devicePortPoints(sw, box);
  assert.equal(pts.length, sw.ports.length);
  for (const p of pts) {
    assert.ok(p.x >= box.xMin - 0.01 && p.x <= box.xMax + 0.01, "x innerhalb der Blende");
    assert.ok(p.y >= box.yMin - 0.01 && p.y <= box.yMax + 0.01, "y innerhalb der Höhe");
    assert.equal(p.z, box.faceZ[p.rackFace]);
    assert.equal(p.normalZ, p.rackFace === "front" ? 1 : -1);
  }
  const front = pts.filter((p) => p.rackFace === "front").sort((a, b) => a.portNumber - b.portNumber);
  assert.ok(front.length >= 24, "Netzwerkports vorn");
  assert.ok(front[0].x < front[front.length - 1].x || front[0].y !== front[front.length - 1].y, "Port 1 links von Port 24 (von vorn gesehen)");
  const p1 = front[0];
  assert.ok(p1.x < 0, "Port 1 links der Mitte");

  // Hinten eingebaut: die Blende zeigt nach hinten, links beim Blick von hinten ist +x
  const rearSw = dev(2, { library_model: "generic-switch-24", port_count: 24, mount_side: "rear" });
  const rb = Lay.deviceBox(rearSw, f);
  const rp = Lay.devicePortPoints(rearSw, rb);
  const same = rp.filter((p) => p.rackFace === "rear").sort((a, b) => a.portNumber - b.portNumber)[0];
  const sameFront = pts.filter((p) => p.rackFace === "front" && p.portNumber === same.portNumber)[0];
  near(same.x, sameFront ? -sameFront.x : same.x, 0.05);
  assert.equal(same.z, rb.faceZ.rear);
});

test("devicePortPoints: Server mit Bibliotheksmodell, LAN-Ports auf der Gegenseite der Blende", () => {
  const f = Lay.rackFrame(rack);
  const srv = dev(1, { library_model: "generic-server-1u", port_count: 4, power_port_count: 2, height_u: 1 });
  const box = Lay.deviceBox(srv, f);
  const pts = Lay.devicePortPoints(srv, box);
  const rear = pts.filter((p) => p.rackFace === "rear");
  assert.ok(rear.length > 0, "Anschlüsse zeigen nach hinten");
  for (const p of rear) assert.equal(p.z, box.zMin);
});

test("simplify/polylineLength/assignLanes", () => {
  const p = (x, y, z) => ({ x, y, z });
  const out = Lay.simplify([p(0, 0, 0), p(0, 0, 0), p(10, 0, 0), p(20, 0, 0), p(20, 5, 0), p(20, 5, 7)]);
  assert.deepEqual(out, [p(0, 0, 0), p(20, 0, 0), p(20, 5, 0), p(20, 5, 7)]);
  assert.equal(Lay.polylineLength(out), 32);
  assert.deepEqual(Lay.simplify([p(1, 1, 1)]), [p(1, 1, 1)]);
  const items = [
    { id: 1, y1: 0, y2: 50 },
    { id: 2, y1: 20, y2: 80 },
    { id: 3, y1: 100, y2: 120 },
  ];
  assert.equal(Lay.assignLanes(items, 4), 2);
  assert.equal(items[0].lane, 0);
  assert.equal(items[1].lane, 1);
  assert.equal(items[2].lane, 0, "nach dem Ende von 1 wieder frei");
});

function scene3() {
  const sw = dev(1, { name: "SW", position_u: 10, library_model: "generic-switch-24", port_count: 24 });
  const srv = dev(2, { name: "SRV", position_u: 3, library_model: "generic-server-1u", port_count: 4, power_port_count: 2, depth_mm: 600 });
  const nas = dev(3, { name: "NAS", position_u: 5, mount_side: "rear", port_count: 4 });
  const devices = [sw, srv, nas];
  const lanPort = (d, n) => d.ports.find((p) => p.kind === "rj45" && p.port_number === n).id;
  const connections = [
    conn(1, lanPort(sw, 1), lanPort(srv, 1), { purpose: "daten" }),
    conn(2, lanPort(sw, 2), lanPort(srv, 2), { purpose: "storage" }),
    conn(3, lanPort(sw, 24), lanPort(nas, 1), { purpose: "uplink" }),
    conn(4, lanPort(sw, 23), 99999, { purpose: "management" }), // Gegenstelle in anderem Schrank
    conn(5, 88888, 99999, {}), // gehört nicht in diesen Schrank
  ];
  return { sw, srv, nas, devices, connections, scene: Lay.buildScene(rack, devices, connections) };
}

test("buildScene: Kabel zwischen Ports, Stummel nach außen, fremde Verbindungen fehlen", () => {
  const { scene, connections } = scene3();
  assert.equal(scene.boxes.length, 3);
  assert.equal(scene.cables.length, 4, "Verbindung 5 hat kein Ende im Schrank");
  const by = Object.fromEntries(scene.cables.map((c) => [c.id, c]));
  assert.equal(by[1].external, false);
  assert.equal(by[4].external, true);
  assert.ok(by[4].stub);
  assert.ok(Math.abs(by[4].stub.x) >= scene.frame.widthMm / 2 + 50, "Stummel ragt über die Außenwand");
  assert.equal(by[4].portB, null);
  assert.deepEqual(scene.cables.map((c) => c.purpose), ["daten", "storage", "uplink", "management"]);
  assert.equal(scene.connectedPorts.get(connections[0].port_a_id), "daten");
  assert.equal(scene.connectedPorts.get(connections[3].port_a_id), "management");
  assert.equal(scene.connectedPorts.has(99999), false);
});

test("Kabelwege: Anfang und Ende am Port, nur rechtwinklige Strecken, Lead senkrecht zur Fläche", () => {
  const { scene } = scene3();
  const portAt = new Map(scene.ports.map((p) => [p.portId, p]));
  for (const k of scene.cables) {
    const first = k.points[0];
    const a = portAt.get(k.portA);
    assert.deepEqual([first.x, first.y, first.z], [a.x, a.y, a.z]);
    if (k.portB !== null) {
      const last = k.points[k.points.length - 1];
      const b = portAt.get(k.portB);
      assert.deepEqual([last.x, last.y, last.z], [b.x, b.y, b.z]);
    }
    // zweiter Punkt: senkrecht aus der Fläche
    const lead = k.points[1];
    assert.equal(lead.x, a.x);
    assert.equal(lead.y, a.y);
    near(Math.abs(lead.z - a.z), Lay.LEAD_MM);
    assert.equal(Math.sign(lead.z - a.z), a.normalZ);
    for (let i = 1; i < k.points.length; i++) {
      const p = k.points[i - 1], q = k.points[i];
      const changed = ["x", "y", "z"].filter((c) => Math.abs(p[c] - q[c]) > 1e-6).length;
      assert.equal(changed, 1, `Kabel ${k.id} Strecke ${i} ist achsparallel`);
    }
    near(k.lengthMm, Lay.polylineLength(k.points), 0.5);
  }
});

test("Kabelwege: Kanal links/rechts nach Lage, eigene Spuren, im Rahmen", () => {
  const { scene } = scene3();
  const f = scene.frame;
  for (const k of scene.cables) {
    if (k.external) continue;
    const xs = k.points.map((p) => p.x);
    const channel = k.side === "left" ? Math.min(...xs) : Math.max(...xs);
    assert.ok(Math.abs(channel) > f.innerWidthMm / 2, "Kanal liegt außerhalb der 19\"-Ebene");
    assert.ok(Math.abs(channel) < f.widthMm / 2, "Kanal liegt innerhalb der Schrankwand");
    for (const p of k.points) {
      assert.ok(p.z > -f.depthMm / 2 && p.z < f.depthMm / 2 + 1, "z im Schrank");
      assert.ok(p.y > 0 && p.y < f.heightMm, "y im Schrank");
    }
  }
});

test("Kabelwege: zwei überlappende Kabel derselben Seite laufen in verschiedenen Spuren", () => {
  const sw = dev(1, { position_u: 8, port_count: 4 });
  const s1 = dev(2, { position_u: 2, port_count: 4 });
  const s2 = dev(3, { position_u: 3, port_count: 4 });
  const scene = Lay.buildScene(rack, [sw, s1, s2], [conn(1, sw.ports[0].id, s1.ports[0].id), conn(2, sw.ports[1].id, s2.ports[0].id)]);
  const [k1, k2] = scene.cables;
  assert.equal(k1.side, k2.side);
  assert.notEqual(k1.lane, k2.lane);
  const chan = (k) => k.points.map((p) => p.x).reduce((m, x) => (Math.abs(x) > Math.abs(m) ? x : m), 0);
  assert.notEqual(chan(k1), chan(k2), "andere Spur = anderer Abstand zur Wand");
  assert.ok(Math.abs(chan(k1) - chan(k2)) >= 4, "mindestens eine Spurbreite Abstand");
});

test("Kabelwege: viele Kabel am selben Gerät haben verschiedene Bündelhöhen und Spuren, Kanal bleibt in der Wand", () => {
  const sw = dev(1, { position_u: 6, port_count: 24, library_model: "generic-switch-24" });
  const srvs = [];
  for (let i = 0; i < 12; i++) srvs.push(dev(10 + i, { position_u: 1 + (i % 4), port_count: 1, mount_side: i % 2 ? "rear" : "front" }));
  // ein Kabel je Server (nicht alle können an Position 1..4 vorn sitzen — die Rechenfunktion prüft das nicht)
  const connections = srvs.map((s, i) => conn(i + 1, sw.ports[i].id, s.ports[0].id, { purpose: "daten" }));
  const scene = Lay.buildScene(rack, [sw, ...srvs], connections);
  assert.equal(scene.cables.length, 12);
  const f = scene.frame;
  for (const k of scene.cables) {
    const xs = k.points.map((p) => Math.abs(p.x));
    assert.ok(Math.max(...xs) < f.widthMm / 2, `Kabel ${k.id} im Schrank`);
  }
  const lanesBySide = {};
  for (const k of scene.cables) (lanesBySide[k.side] ||= []).push(k.lane);
  for (const list of Object.values(lanesBySide)) assert.ok(Math.max(...list) >= 1, "bei Überschneidung mehr als eine Spur");
});

test("Kabel zwischen Vorder- und Rückseite laufen über beide Kanalebenen", () => {
  const { scene } = scene3();
  const k = scene.cables.find((c) => c.id === 3);
  const zs = new Set(k.points.map((p) => p.z));
  assert.ok([...zs].some((z) => z > 0) && [...zs].some((z) => z < 0), "Strecke reicht von vorn nach hinten");
});

test("cableBoxes: Vollstrich deckt den Weg lückenlos, Strichmuster lässt Lücken, Muster läuft über Ecken", () => {
  const p = (x, y, z) => ({ x, y, z });
  const path = [p(0, 0, 0), p(100, 0, 0), p(100, 50, 0)];
  const solid = Lay.cableBoxes(path, 4, "");
  assert.equal(solid.length, 2);
  assert.deepEqual(solid[0].min, { x: -4, y: -4, z: -4 });
  assert.deepEqual(solid[0].max, { x: 104, y: 4, z: 4 });
  assert.deepEqual(solid[1].min, { x: 96, y: -4, z: -4 });
  assert.deepEqual(solid[1].max, { x: 104, y: 54, z: 4 });
  assert.deepEqual(Lay.parseDash("8 3 2"), [8, 3, 2, 8, 3, 2], "ungerade Muster wird wiederholt");
  assert.deepEqual(Lay.parseDash(""), []);
  // "2 3" bei Einheit 10: 20 an, 30 aus → auf 100 mm: an 0–20, 50–70, 100…
  const dashed = Lay.cableBoxes([p(0, 0, 0), p(100, 0, 0)], 2, "2 3", 10);
  const spans = dashed.map((b) => [b.min.x, b.max.x]);
  assert.deepEqual(spans[0], [-2, 20]);
  assert.deepEqual(spans[1], [50, 70]);
  assert.equal(spans.length, 2, "danach beginnt die nächste Lücke erst bei 70 und endet bei 100 = Wegende");
  for (const [a, b] of spans.slice(1)) assert.ok(b > a);
  // Muster läuft über die Ecke weiter: nach 20 an/30 aus bei 100 mm Länge beginnt in der zweiten Strecke an
  const corner = Lay.cableBoxes([p(0, 0, 0), p(40, 0, 0), p(40, 100, 0)], 2, "2 3", 10);
  assert.ok(corner.some((b) => b.max.y > 40), "Stücke auch nach der Ecke");
  assert.ok(Lay.cableBoxes(path, 4, "").every((b) => b.max.x - b.min.x >= 8 && b.max.y - b.min.y >= 8));
  assert.deepEqual(Lay.cableBoxes([p(0, 0, 0)], 4, ""), [], "ein Punkt ist kein Weg");
});

test("cableBoxes: jeder Weg der Beispielszene ist von Balken abgedeckt, jedes Muster ergibt Stücke", () => {
  const { scene } = scene3();
  for (const k of scene.cables) {
    for (const dash of Object.values(M.PURPOSE_DASH)) {
      const boxes = Lay.cableBoxes(k.points, Lay.CABLE_R_MM, dash, Lay.DASH_UNIT_MM);
      assert.ok(boxes.length >= 1, `Kabel ${k.id} (${dash || "durchgezogen"}) hat Stücke`);
      for (const b of boxes) assert.ok(b.max.x > b.min.x && b.max.y > b.min.y && b.max.z > b.min.z);
    }
    const solid = Lay.cableBoxes(k.points, Lay.CABLE_R_MM, "");
    assert.equal(solid.length, k.points.length - 1);
    // erster und letzter Punkt liegen in einem Balken
    const inBox = (pnt) => solid.some((b) => pnt.x >= b.min.x && pnt.x <= b.max.x && pnt.y >= b.min.y && pnt.y <= b.max.y && pnt.z >= b.min.z && pnt.z <= b.max.z);
    assert.ok(inBox(k.points[0]) && inBox(k.points[k.points.length - 1]));
  }
});

test("boxesToMesh: Normalen zeigen nach außen, Indizes im Bereich", () => {
  const mesh = Lay.boxesToMesh([{ min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 4, z: 6 } }, { min: { x: 10, y: 10, z: 10 }, max: { x: 11, y: 11, z: 11 } }]);
  assert.equal(mesh.positions.length, 2 * 24 * 3);
  assert.equal(mesh.normals.length, mesh.positions.length);
  assert.equal(mesh.indices.length, 2 * 36);
  assert.ok(Math.max(...mesh.indices) < 48);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [i, j, k] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    const v = (n) => [mesh.positions[n * 3], mesh.positions[n * 3 + 1], mesh.positions[n * 3 + 2]];
    const a = v(i), b = v(j), c = v(k);
    const e1 = b.map((x, n) => x - a[n]), e2 = c.map((x, n) => x - a[n]);
    const cross = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const nrm = [mesh.normals[i * 3], mesh.normals[i * 3 + 1], mesh.normals[i * 3 + 2]];
    assert.ok(cross[0] * nrm[0] + cross[1] * nrm[1] + cross[2] * nrm[2] > 0, "Dreieck dreht sich um die Normale (Vorderseite außen)");
  }
  assert.deepEqual(Lay.boxesToMesh([]).indices.length, 0);
});

test("bounds und Kameraposen: jede Ansicht blickt auf die Mitte, Richtung stimmt", () => {
  const { scene } = scene3();
  const { min, max, center } = scene.bounds;
  assert.ok(max.x - min.x >= 600 && max.y - min.y >= scene.frame.heightMm);
  for (const aspect of [0.5, 1, 1.6, 2.4]) {
    const poses = Object.fromEntries(Lay.VIEWS.map((v) => [v.key, Lay.cameraPose(v.key, scene, { aspect })]));
    for (const pose of Object.values(poses)) {
      assert.deepEqual(pose.target, center);
      assert.ok(Math.hypot(pose.position.x - center.x, pose.position.y - center.y, pose.position.z - center.z) > 500, "weit genug weg");
    }
    assert.ok(poses.front.position.z > max.z);
    assert.ok(poses.rear.position.z < min.z);
    assert.ok(poses.side.position.x > max.x);
    assert.ok(poses.top.position.y > max.y);
    assert.deepEqual(poses.top.up, { x: 0, y: 0, z: -1 });
    assert.deepEqual(poses.front.up, { x: 0, y: 1, z: 0 });
    assert.ok(poses.iso.position.x > center.x && poses.iso.position.y > center.y && poses.iso.position.z > center.z);
  }
  // schmalere Fenster brauchen mehr Abstand (Vorderansicht passt sich der Breite an)
  const wide = Lay.cameraPose("front", scene, { aspect: 2 }).position.z;
  const narrow = Lay.cameraPose("front", scene, { aspect: 0.3 }).position.z;
  assert.ok(narrow > wide);
  assert.equal(Lay.cameraPose("unbekannt", scene).view, "iso", "unbekannte Ansicht fällt auf Iso");
});

test("Ansicht passt in das Bild: Rahmen liegt bei den Standardansichten innerhalb des Sichtfelds", () => {
  const { scene } = scene3();
  const fov = 38;
  for (const aspect of [0.6, 1.5]) {
    const pose = Lay.cameraPose("front", scene, { aspect, fov });
    const dist = pose.position.z - scene.bounds.max.z;
    const halfH = Math.tan((fov * Math.PI) / 360) * (pose.position.z - scene.bounds.min.z);
    const halfW = halfH * aspect;
    const f = scene.frame;
    assert.ok(f.heightMm / 2 <= Math.tan((fov * Math.PI) / 360) * pose.position.z + 1, `Höhe passt (${aspect})`);
    assert.ok(f.widthMm / 2 <= halfW + 1, `Breite passt (${aspect})`);
    assert.ok(dist > 0);
  }
});

test("faceTexture: Ports in Bildpunkten, Beschriftung in der größten Lücke, Gegenseite markiert", () => {
  const f = Lay.rackFrame(rack);
  const sw = dev(1, { name: "Core-Switch", library_model: "generic-switch-24", port_count: 24 });
  const box = Lay.deviceBox(sw, f);
  const pts = Lay.devicePortPoints(sw, box);
  const connected = new Map([[sw.ports[0].id, "daten"]]);
  const tex = Lay.faceTexture(box, sw, pts, "front", connected, 2);
  assert.equal(tex.width, Math.round(482.6 * 2));
  assert.ok(tex.height >= 16);
  assert.ok(tex.ports.length >= 24);
  for (const p of tex.ports) {
    assert.ok(p.x >= -1 && p.x + p.w <= tex.width + 1 && p.y >= -1 && p.y + p.h <= tex.height + 1, "Port liegt auf der Fläche");
    assert.ok(p.w >= 7 && p.h >= 7);
  }
  assert.equal(tex.ports.find((p) => p.portId === sw.ports[0].id).purpose, "daten");
  assert.equal(tex.mounted, true);
  assert.equal(tex.label.text, "Core-Switch");
  assert.ok(tex.label.fontPx >= 12 && tex.label.fontPx <= 34);
  // Beschriftung kollidiert nicht mit Ports, solange sie in einer Lücke steht
  if (!tex.label.overlay) {
    for (const p of tex.ports) {
      const overlap = tex.label.x < p.x + p.w && tex.label.x + tex.label.maxWidth > p.x;
      assert.equal(overlap, false, "Beschriftung überdeckt keinen Port");
    }
  }
  const back = Lay.faceTexture(box, sw, pts, "rear", new Map(), 2);
  assert.equal(back.mounted, false);
  assert.match(back.label.text, /Gegenseite/);
  // Fläche ohne Ports: Beschriftung über die ganze Breite
  const empty = Lay.faceTexture(Lay.deviceBox(dev(9, { port_count: 0, ports: [] }), f), dev(9, { port_count: 0, ports: [] }), [], "front", null);
  assert.equal(empty.ports.length, 0);
  assert.equal(empty.label.overlay, false);
  assert.ok(empty.label.maxWidth > 300);
});

test("largestGap", () => {
  assert.deepEqual(Lay.largestGap([], 100, 0), { x0: 0, x1: 100 });
  assert.deepEqual(Lay.largestGap([{ x0: 10, x1: 20 }, { x0: 60, x1: 70 }], 100, 0), { x0: 20, x1: 60 });
  assert.deepEqual(Lay.largestGap([{ x0: 0, x1: 100 }], 100, 0), null);
  assert.deepEqual(Lay.largestGap([{ x0: 10, x1: 40 }], 100, 5), { x0: 45, x1: 100 });
});

test("deviceList und Texte: von oben nach unten, vorn vor hinten", () => {
  const { devices, scene } = scene3();
  const list = Lay.deviceList(devices, scene.boxes, { switch: "Switch", server: "Server" });
  assert.deepEqual(list.map((x) => x.name), ["SRV", "NAS", "SW"], "oben (kleine HE-Nummer) zuerst");
  assert.equal(list[0].meta, "HE 3 · vorn");
  assert.match(list[0].summary, /^Switch · HE 3 · vorn · \d+ mm tief/);
  assert.match(list[1].summary, /hinten/);
  const srvBox = scene.boxes.find((b) => b.name === "SRV");
  assert.match(Lay.deviceSummary({ ...devices[1], power_w: 120 }, srvBox, {}), /120 W/);
  const twoU = Lay.deviceBox(dev(7, { position_u: 4, height_u: 2 }), scene.frame);
  assert.equal(Lay.hePart(twoU), "HE 4–5");
  assert.equal(Lay.cableSummary(null), "");
  assert.equal(Lay.cableSummary({ purposeLabel: "Daten", from: { text: "A, Port 1" }, to: { text: "B, Port 2" }, length: "2 m" }), "Daten: A, Port 1 → B, Port 2 · 2 m");
});

test("buildScene ist deterministisch und verändert die Eingaben nicht", () => {
  const { devices, connections } = scene3();
  const before = JSON.stringify([devices, connections]);
  const a = JSON.stringify(Lay.buildScene(rack, devices, connections), (k, v) => (v instanceof Map ? [...v] : k === "layout" ? undefined : v));
  const b = JSON.stringify(Lay.buildScene(rack, devices, connections), (k, v) => (v instanceof Map ? [...v] : k === "layout" ? undefined : v));
  assert.equal(a, b);
  assert.equal(JSON.stringify([devices, connections]), before);
  // leerer Schrank
  const empty = Lay.buildScene({ height_u: 6 }, [], []);
  assert.equal(empty.boxes.length, 0);
  assert.equal(empty.cables.length, 0);
  assert.ok(Lay.cameraPose("iso", empty).position.x > 0);
});

test("Browser-Ladeprobe: ohne module, nur window.dokuRack3dLayout", () => {
  const window = {};
  const ctx = vm.createContext({ window, console });
  for (const f of ["racks-model.js", "racks-fronts.js", "racks-library.js", "racks-stage.js", "racks-3d-layout.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "public", f), "utf8"), ctx, { filename: f });
  }
  assert.equal(typeof window.dokuRack3dLayout.buildScene, "function");
  const s = window.dokuRack3dLayout.buildScene(rack, [dev(1)], []);
  assert.equal(s.boxes.length, 1);
});

test("Quelltext: kein three.js, kein DOM, kein Zufall", () => {
  const src = fs.readFileSync(path.join(__dirname, "public", "racks-3d-layout.js"), "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\bTHREE\b|from "three"|\bdocument\b|getComputedStyle|Math\.random|Date\.now|\bimport\b/);
  assert.match(src, /module\.exports/);
});

// ---------------------------------------------------------------- Schliff: Töne, Röhren, Fasen, Einpassen

test("deviceTones: Blende dunkler als Gehäuse, Schrift lesbar (WCAG 4,5), in hell und dunkel für jede Geräteart", () => {
  const types = { switch: "#2f8f5b", patchpanel: "#6b7280", firewall: "#c2410c", router: "#7c3aed", server: "#0891b2", ups: "#b45309", other: "#6b7280" };
  for (const pal of [{ muted: "#586573" }, { muted: "#9aa5b0" }]) {
    for (const dark of [false, true]) {
      for (const [name, hex] of Object.entries(types)) {
        const t = Lay.deviceTones(hex, pal, dark);
        assert.ok(Lay.luminance(t.front) < Lay.luminance(t.chassis), `${name}: Blende dunkler als Gehäuse`);
        assert.ok(Lay.contrast(t.ink, t.front) >= 4.5, `${name}: Schrift lesbar (${Lay.contrast(t.ink, t.front).toFixed(1)})`);
        assert.ok(Lay.luminance(t.hole) <= Lay.luminance(t.front), `${name}: Mulde dunkler als Blende`);
      }
    }
  }
  // gedeckt, aber unterscheidbar: die sieben Arten ergeben verschiedene Blenden
  const fronts = new Set(Object.values(types).map((h) => Lay.deviceTones(h, { muted: "#586573" }, false).front));
  assert.ok(fronts.size >= 6);
  assert.equal(Lay.mixHex("#000000", "#ffffff", 0.5), "#808080");
  near(Lay.luminance("#ffffff"), 1, 0.001);
  near(Lay.contrast("#000000", "#ffffff"), 21, 0.01);
});

test("roundPath: Anfang und Ende bleiben, Ecken werden gebogen, nichts verlässt den Quader des Wegs", () => {
  const pts = [pt3(0, 0, 0), pt3(100, 0, 0), pt3(100, 100, 0), pt3(100, 100, 80)];
  const out = Lay.roundPath(pts, 16, 5);
  assert.deepEqual(out[0], pts[0]);
  assert.deepEqual(out[out.length - 1], pts[3]);
  assert.ok(out.length > pts.length + 8, "Bögen haben Zwischenpunkte");
  for (const c of [pts[1], pts[2]]) assert.ok(!out.some((p) => p.x === c.x && p.y === c.y && p.z === c.z), "scharfe Ecke ist weg");
  for (const p of out) assert.ok(p.x >= -0.01 && p.x <= 100.01 && p.y >= -0.01 && p.y <= 100.01 && p.z >= -0.01 && p.z <= 80.01);
  const len = (l) => l.reduce((s, p, i) => (i ? s + Math.hypot(p.x - l[i - 1].x, p.y - l[i - 1].y, p.z - l[i - 1].z) : 0), 0);
  assert.ok(len(out) < len(pts) && len(out) > len(pts) - 30, "kürzer, aber nur um die Rundung");
  // kurze Strecken: Biegung höchstens ein Drittel der Strecke
  const tiny = Lay.roundPath([pt3(0, 0, 0), pt3(6, 0, 0), pt3(6, 6, 0)], 16, 4);
  for (const p of tiny) assert.ok(p.x >= -0.01 && p.x <= 6.01 && p.y >= -0.01 && p.y <= 6.01);
  assert.deepEqual(Lay.roundPath([pt3(0, 0, 0), pt3(5, 5, 5)], 16), [pt3(0, 0, 0), pt3(5, 5, 5)]);
});
function pt3(x, y, z) { return { x, y, z }; }

test("dashRuns: ohne Muster ein Stück, mit Muster an/aus im richtigen Verhältnis über Ecken hinweg", () => {
  const path = [pt3(0, 0, 0), pt3(100, 0, 0), pt3(100, 100, 0)];
  assert.equal(Lay.dashRuns(path, "", 8).length, 1);
  const runs = Lay.dashRuns(path, "2 3", 10); // 20 an, 30 aus
  const len = (r) => r.reduce((s, p, i) => (i ? s + Math.hypot(p.x - r[i - 1].x, p.y - r[i - 1].y, p.z - r[i - 1].z) : 0), 0);
  assert.ok(runs.length >= 4 && runs.length <= 5);
  near(len(runs[0]), 20, 0.01);
  near(runs[1][0].x, 50, 0.01);
  const on = runs.reduce((s, r) => s + len(r), 0);
  assert.ok(on > 70 && on < 90, `ungefähr 40 % von 200 = 80 (${on})`);
  // ein Stück läuft über die Ecke
  const corner = Lay.dashRuns(path, "30 1", 10); // 300 an
  assert.equal(corner.length, 1);
  assert.equal(corner[0].length, 3);
});

test("tubeMesh: runder Querschnitt, Normalen nach außen, Kappen, Indizes im Bereich", () => {
  const R = 8;
  const m = Lay.tubeMesh([pt3(0, 0, 0), pt3(0, 50, 0), pt3(40, 50, 0)], 3, R);
  const nv = m.positions.length / 3;
  assert.equal(nv, 3 * R + 2 * (R + 1));
  assert.equal(m.normals.length, m.positions.length);
  assert.equal(m.indices.length, 2 * R * 6 + 2 * R * 3);
  for (const i of m.indices) assert.ok(i >= 0 && i < nv);
  // Ring am geraden Anfang: Abstand zur Achse = Radius, Normale zeigt von der Achse weg
  for (let k = 0; k < R; k++) {
    const [x, y, z] = [m.positions[k * 3], m.positions[k * 3 + 1], m.positions[k * 3 + 2]];
    near(Math.hypot(x, z), 3, 0.001);
    near(y, 0, 0.001);
    near(m.normals[k * 3] * x + m.normals[k * 3 + 2] * z, 3, 0.001);
    near(Math.hypot(m.normals[k * 3], m.normals[k * 3 + 1], m.normals[k * 3 + 2]), 1, 0.001);
  }
  // Dreiecke stehen nach außen: Normale der Fläche zeigt wie die Eckpunkt-Normale
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i], m.indices[i + 1], m.indices[i + 2]].map((v) => [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]);
    const e1 = b.map((v, j) => v - a[j]);
    const e2 = c.map((v, j) => v - a[j]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const vn = [m.normals[m.indices[i] * 3], m.normals[m.indices[i] * 3 + 1], m.normals[m.indices[i] * 3 + 2]];
    assert.ok(n[0] * vn[0] + n[1] * vn[1] + n[2] * vn[2] >= -1e-6, "Dreieck zeigt nach außen");
  }
  assert.equal(Lay.tubeMesh([pt3(0, 0, 0)], 3).indices.length, 0, "ein Punkt ergibt nichts");
});

test("cableTubes: gestrichelt = mehr Stücke als durchgezogen, Stummel mit dickerem Ende, alle Indizes gültig", () => {
  const { scene } = scene3();
  for (const k of scene.cables) {
    const solid = Lay.cableTubes(k.points, { dash: "", stub: !!k.stub });
    const dashed = Lay.cableTubes(k.points, { dash: M.PURPOSE_DASH.storage, stub: !!k.stub });
    assert.ok(solid.indices.length > 0 && dashed.indices.length > 0);
    const nv = dashed.positions.length / 3;
    for (const i of dashed.indices) assert.ok(i < nv);
    assert.ok(dashed.indices.length >= solid.indices.length || k.lengthMm < 40, "gestrichelt zerfällt in Stücke");
  }
  const stub = scene.cables.find((k) => k.stub);
  assert.ok(stub, "Beispielszene hat ein Kabel nach außerhalb");
  assert.ok(Lay.cableTubes(stub.points, { stub: true }).indices.length > Lay.cableTubes(stub.points, { stub: false }).indices.length);
});

test("bevelBoxMesh: Maße, drei Gruppen, Normalen nach außen, UV der Fronten 0..1, Fasen vorhanden", () => {
  const w = 480, h = 43, d = 300, b = Lay.BEVEL_MM;
  const m = Lay.bevelBoxMesh(w, h, d, b);
  assert.equal(m.indices.length, (6 * 2 + 12 * 2 + 8) * 3, "sechs Flächen, zwölf Streifen, acht Ecken");
  assert.equal(m.groups.reduce((s, g) => s + g.count, 0), m.indices.length);
  assert.deepEqual(m.groups.map((g) => g.materialIndex), [0, 1, 2]);
  assert.equal(m.groups[1].count, 6, "Vorderfläche: zwei Dreiecke");
  assert.equal(m.groups[2].count, 6);
  const ext = [0, 1, 2].map((a) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = a; i < m.positions.length; i += 3) { lo = Math.min(lo, m.positions[i]); hi = Math.max(hi, m.positions[i]); }
    return [lo, hi];
  });
  near(ext[0][1] - ext[0][0], w); near(ext[1][1] - ext[1][0], h); near(ext[2][1] - ext[2][0], d);
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, bb, c] = [0, 1, 2].map((j) => m.indices[i + j]).map((v) => [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]);
    const e1 = bb.map((v, j) => v - a[j]), e2 = c.map((v, j) => v - a[j]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const center = a.map((v, j) => (v + bb[j] + c[j]) / 3);
    assert.ok(n[0] * center[0] + n[1] * center[1] + n[2] * center[2] > 0, "Dreieck zeigt vom Mittelpunkt weg");
  }
  const front = m.groups[1];
  const fv = new Set(m.indices.slice(front.start, front.start + front.count));
  for (const v of fv) {
    assert.ok(m.positions[v * 3 + 2] > d / 2 - 0.01, "Vorderfläche liegt vorn");
    assert.ok(m.uvs[v * 2] >= 0 && m.uvs[v * 2] <= 1 && m.uvs[v * 2 + 1] >= 0 && m.uvs[v * 2 + 1] <= 1);
  }
  // von vorn gesehen: links = u klein
  const left = [...fv].find((v) => m.positions[v * 3] < 0);
  assert.ok(m.uvs[left * 2] < 0.1);
  const rear = m.groups[2];
  const rv = [...new Set(m.indices.slice(rear.start, rear.start + rear.count))];
  const rl = rv.find((v) => m.positions[v * 3] > 0);
  assert.ok(m.uvs[rl * 2] < 0.1, "von hinten gesehen liegt +x links");
  // ohne Fase: nur die sechs Flächen
  assert.equal(Lay.bevelBoxMesh(10, 10, 10, 0).indices.length, 6 * 2 * 3);
});

test("outlineBoxes: zwölf Kantenbalken um den Quader", () => {
  const f = Lay.rackFrame(rack);
  const box = Lay.deviceBox(dev(1, { depth_mm: 300 }), f);
  const bars = Lay.outlineBoxes(box, 3);
  assert.equal(bars.length, 12);
  for (const b of bars) {
    assert.ok(b.min.x >= box.xMin - 3.01 && b.max.x <= box.xMax + 3.01 && b.min.y >= box.yMin - 3.01 && b.max.y <= box.yMax + 3.01 && b.min.z >= box.zMin - 3.01 && b.max.z <= box.zMax + 3.01);
  }
});

test("Bestückter Bereich: nur nützlich, wenn deutlich kleiner als der Schrank; Kamera füllt ihn und zeigt alle Ecken im Bild", () => {
  const f = { id: 1, name: "R", height_u: 42, depth_mm: 1000 };
  const few = [dev(1, { position_u: 1, height_u: 1, depth_mm: 300 }), dev(2, { position_u: 3, height_u: 2, depth_mm: 400 })];
  const sc = Lay.buildScene(f, few, []);
  assert.equal(sc.focus.useful, true);
  assert.ok(sc.focus.max.y - sc.focus.min.y < sc.frame.heightMm * 0.3);
  assert.ok(sc.focus.max.z - sc.focus.min.z < 600, "Tiefe nur so weit wie die Geräte");
  const full = Lay.buildScene({ ...f, height_u: 4 }, [dev(3, { position_u: 1, height_u: 4 })], []);
  assert.equal(full.focus.useful, false);
  assert.equal(Lay.buildScene(f, [], []).focus, null);
  // großer, fast voller Schrank: Bereich ist nicht die Vorgabe (useful false), der Ausschnitt wirkt aber noch (effective) -> Knöpfe bleiben
  const bigDev = [dev(4, { position_u: 2, height_u: 40, depth_mm: 400 })];
  const big = Lay.buildScene(f, bigDev, []);
  assert.equal(big.focus.useful, false);
  assert.equal(big.focus.effective, true, "Tiefe nur bis zu den Geräten: der Ausschnitt bewirkt etwas");
  assert.equal(sc.focus.effective, true);
  // Kamera: Ziel = Mitte des Bereichs, näher als beim ganzen Schrank, jede Ecke des Bereichs im Sichtfeld
  const fov = 38;
  for (const view of ["iso", "front", "rear", "side", "top"]) {
    for (const aspect of [0.7, 1.5]) {
      const all = Lay.cameraPose(view, sc, { fov, aspect });
      const foc = Lay.cameraPose(view, sc, { fov, aspect, focus: true });
      for (const ax of ["x", "y", "z"]) near(foc.target[ax], sc.focus.center[ax], 0.02);
      const dist = (p) => Math.hypot(p.position.x - p.target.x, p.position.y - p.target.y, p.position.z - p.target.z);
      assert.ok(dist(foc) < dist(all), `${view}: näher dran`);
      // Ecken in Kamerakoordinaten
      const dir = [foc.position.x - foc.target.x, foc.position.y - foc.target.y, foc.position.z - foc.target.z];
      const dl = Math.hypot(...dir);
      const d = dir.map((v) => v / dl);
      const up = [foc.up.x, foc.up.y, foc.up.z];
      const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const right = cr(up, d); const rl = Math.hypot(...right); const rn = right.map((v) => v / rl);
      const upv = cr(d, rn);
      const tanV = Math.tan((fov * Math.PI) / 360);
      for (const x of [sc.focus.min.x, sc.focus.max.x]) for (const y of [sc.focus.min.y, sc.focus.max.y]) for (const z of [sc.focus.min.z, sc.focus.max.z]) {
        const o = [x - foc.position.x, y - foc.position.y, z - foc.position.z];
        const depth = -(o[0] * d[0] + o[1] * d[1] + o[2] * d[2]);
        assert.ok(depth > 0, "Ecke liegt vor der Kamera");
        assert.ok(Math.abs(o[0] * rn[0] + o[1] * rn[1] + o[2] * rn[2]) / depth <= tanV * aspect + 1e-6, `${view} ${aspect}: waagerecht im Bild`);
        assert.ok(Math.abs(o[0] * upv[0] + o[1] * upv[1] + o[2] * upv[2]) / depth <= tanV + 1e-6, `${view} ${aspect}: senkrecht im Bild`);
      }
    }
  }
});

test("faceTexture: Schriftgröße folgt der Fronthöhe, schmale Lücke macht kleiner statt abzuschneiden", () => {
  const f = Lay.rackFrame(rack);
  const one = dev(1, { name: "Kurz", port_count: 0, ports: [] });
  const tall = dev(2, { name: "Kurz", port_count: 0, ports: [], height_u: 4 });
  const t1 = Lay.faceTexture(Lay.deviceBox(one, f), one, [], "front", null);
  const t4 = Lay.faceTexture(Lay.deviceBox(tall, f), tall, [], "front", null);
  assert.ok(t4.label.fontPx > t1.label.fontPx, "höhere Blende, größere Schrift");
  assert.ok(t1.label.fontPx >= 14 && t1.label.fontPx <= 60);
  assert.equal(t1.width, Math.round(482.6 * 3), "3 Bildpunkte je mm");
  const sw = dev(3, { name: "Ein sehr langer Gerätename für den Kern-Switch im Serverraum", library_model: "generic-switch-24", port_count: 24 });
  const box = Lay.deviceBox(sw, f);
  const t = Lay.faceTexture(box, sw, Lay.devicePortPoints(sw, box), "front", new Map());
  assert.ok(t.label.fontPx >= t.label.minFontPx && t.label.minFontPx >= 12);
  assert.ok(t.label.fontPx === t.label.minFontPx || t.label.text.length * t.label.fontPx * 0.6 <= t.label.maxWidth + 1, "erst kleiner, dann kürzen");
  const top = Lay.topTexture(Lay.deviceBox(dev(4, { name: "Oben", depth_mm: 500 }), f));
  assert.equal(top.depthMm, 90);
  assert.equal(top.text, "Oben");
  assert.ok(top.fontPx >= 14);
});

test("Kabelkanal: alle Spuren liegen zwischen Schiene und Holm, auch bei vielen Kabeln", () => {
  const a = dev(1, { position_u: 1, port_count: 24 });
  const b = dev(2, { position_u: 8, port_count: 24 });
  const s = Lay.buildScene(rack, [a, b], a.ports.map((p, i) => conn(i + 1, p.id, b.ports[i].id)));
  const xs = s.cables.flatMap((c) => c.points.map((p) => Math.abs(p.x))).filter((x) => x > s.frame.innerWidthMm / 2);
  assert.ok(xs.length > 20);
  const post = s.frame.widthMm / 2 - Lay.POST_MM;
  assert.ok(Math.min(...xs) - 2.6 >= s.frame.innerWidthMm / 2, "nicht in der Schiene");
  assert.ok(Math.max(...xs) + 2.6 <= post, "nicht im Holm");
});

test("Namensschilder: teilen sich vorn und hinten eine HE, trägt jede Seite nur ihres; ein Fachboden nennt seine Geräte", () => {
  const devs = [
    dev(1, { name: "Server", position_u: 1, mount_side: "front" }), dev(2, { name: "Leiste", position_u: 1, mount_side: "rear" }),
    dev(3, { name: "Switch", position_u: 3, mount_side: "front" }),
  ];
  const tags = Object.fromEntries(Lay.nameTags(devs, Lay.buildScene(rack, devs, []).boxes).map((t) => [t.lines[0], [t.front, t.rear]]));
  assert.deepEqual(tags, { Server: [true, false], Leiste: [false, true], Switch: [true, true] });
});

test("Kamera mit Namensschildern: Schilder und Geräte liegen im Bild, auch von hinten auf flache Geräte vorn", () => {
  const few = [dev(1, { position_u: 1, depth_mm: 120 }), dev(2, { position_u: 2, depth_mm: 120 })];
  const s = Lay.buildScene({ ...rack, height_u: 42 }, few, []);
  const tags = 330;
  for (const aspect of [0.9, 1.6]) for (const view of ["front", "rear"]) for (const focus of [true, false]) {
    const p = Lay.cameraPose(view, s, { fov: 38, aspect, focus, tags });
    const sign = view === "front" ? 1 : -1;
    const depth = (p.position.z - sign * (s.frame.depthMm / 2)) * sign;
    assert.ok(depth > 0, "Schild liegt vor der Kamera");
    const outer = -sign * (s.frame.widthMm / 2 + Lay.TAG_GAP_MM + tags);
    const share = Math.abs(outer - p.position.x) / (depth * Math.tan((38 * Math.PI) / 360) * aspect);
    assert.ok(share <= 1, `${view}, ${focus ? "bestückt" : "ganz"}, ${aspect}: Schild bei ${share.toFixed(2)} der halben Bildbreite`);
  }
});
