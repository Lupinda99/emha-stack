// Fachböden und Tischgeräte (2026-12-20): Prüfregeln ohne Datenbank (public/racks-shelf.js), Anbindung in Route,
// Papierkorb, Oberfläche, 3D und Druck als Quelltext-Prüfung. Die Datenbankseite steht in rack-boden-db.test.js.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const SH = require("./public/racks-shelf.js");
const M = require("./public/racks-model.js");
const Q = require("./public/racks-quickadd.js");
const L = require("./public/racks-library.js");
const Lay = require("./public/racks-3d-layout.js");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
const shelf = (over = {}) => ({ id: 1, name: "Boden", library_model: "generic-fachboden-1u-600", position_u: 5, height_u: 2, mount_side: "front", depth_mm: null, ...over });
const fritz = (over = {}) => ({ id: 10, name: "FRITZ!Box", library_model: "fritzbox-7690", shelf_id: 1, shelf_x_mm: 0, ...over });

test("Boden: Maße — Nutzbreite, Freiraum über der Platte, Tiefe aus Boden, Modell oder Schrank", () => {
  const g = SH.shelfGeometry(shelf());
  assert.equal(g.widthMm, 450);
  assert.equal(g.clearMm, Math.round(2 * 44.45 - SH.PLATE_MM));
  assert.equal(g.depthMm, 600);
  assert.equal(SH.shelfGeometry(shelf({ depth_mm: 300 })).depthMm, 300);
  assert.equal(SH.shelfGeometry(shelf({ library_model: null }), 800).depthMm, 800);
  assert.equal(SH.shelfUnitsFor(63), 2);
  assert.equal(SH.shelfUnitsFor(165), 4);
  assert.equal(SH.shelfUnitsFor(0), 1);
  assert.ok(SH.isShelf(shelf()) && !SH.isShelf(fritz()) && SH.isDesk(fritz()) && !SH.isDesk(shelf()));
});

test("Tischgerät: Maße aus dem Gerät, sonst aus dem Modell", () => {
  assert.deepEqual(SH.deskDims(fritz()), { w: 254, h: 63, d: 191 });
  assert.deepEqual(SH.deskDims(fritz({ width_mm: 200, height_mm: 30, depth_mm: 100 })), { w: 200, h: 30, d: 100 });
  assert.deepEqual(SH.deskDims({ name: "x" }), { w: null, h: null, d: null });
});

test("Platz auf dem Boden: Breite, Höhe, Tiefe, Überlappung — jede Ablehnung nennt den Grund", () => {
  const s = shelf();
  assert.equal(SH.placementProblem(fritz(), s, []), "");
  assert.match(SH.placementProblem(fritz({ shelf_x_mm: 300 }), s, []), /ragt über den Fachboden hinaus \(300–554 mm, Nutzbreite 450 mm\)/);
  assert.match(SH.placementProblem(fritz({ width_mm: 500 }), s, []), /breiter als der Fachboden/);
  assert.match(SH.placementProblem(fritz(), shelf({ height_u: 1 }), []), /zu hoch für den Fachboden \(40 mm Freiraum/);
  assert.match(SH.placementProblem(fritz(), shelf({ depth_mm: 150 }), []), /zu tief für den Fachboden \(150 mm\)/);
  assert.match(SH.placementProblem(fritz({ shelf_x_mm: -1 }), s, []), /ganze Zahl ab 0/);
  assert.match(SH.placementProblem(fritz({ shelf_x_mm: 1.5 }), s, []), /ganze Zahl ab 0/);
  assert.match(SH.placementProblem({ name: "Ohne", shelf_x_mm: 0 }, s, []), /fehlen Breite und Höhe/);
  assert.match(SH.placementProblem(fritz(), { ...s, library_model: "generic-switch-24" }, []), /kein Fachboden/);
  const nas = { id: 11, name: "NAS", width_mm: 108, height_mm: 60, shelf_x_mm: 200 };
  assert.match(SH.placementProblem(fritz(), s, [nas]), /überschneidet sich mit „NAS“ \(200–308 mm\)/);
  assert.equal(SH.placementProblem(fritz(), s, [{ ...nas, shelf_x_mm: 254 }]), "", "Kante an Kante ist erlaubt");
  assert.equal(SH.placementProblem(fritz(), s, [fritz()]), "", "sich selbst ignoriert es");
});

test("Erster freier Platz: Lücken von links, sonst null", () => {
  const s = shelf();
  assert.equal(SH.nextFreeX(s, [], 254), 0);
  const a = { id: 2, width_mm: 100, height_mm: 30, shelf_x_mm: 0 };
  const b = { id: 3, width_mm: 100, height_mm: 30, shelf_x_mm: 150 };
  assert.equal(SH.nextFreeX(s, [a, b], 50), 100);
  assert.equal(SH.nextFreeX(s, [a, b], 60), 250);
  assert.equal(SH.nextFreeX(s, [a, b], 201), null);
  assert.equal(SH.nextFreeX(s, [a, b], 60, { exceptId: 3 }), 100);
  assert.equal(SH.nextFreeX(s, [], 451), null);
});

test("Felder aus dem Rumpf: ablehnend, alte Werte bleiben, leer löst vom Boden", () => {
  assert.deepEqual(SH.deskFieldsFrom({}), { shelf_id: null, shelf_x_mm: null, width_mm: null, height_mm: null });
  assert.deepEqual(SH.deskFieldsFrom({ shelf_id: "4", shelf_x_mm: "20", width_mm: "250" }), { shelf_id: 4, shelf_x_mm: 20, width_mm: 250, height_mm: null });
  assert.deepEqual(SH.deskFieldsFrom({ shelf_x_mm: 30 }, { shelf_id: 4, shelf_x_mm: 10, width_mm: 100, height_mm: 40 }), { shelf_id: 4, shelf_x_mm: 30, width_mm: 100, height_mm: 40 });
  assert.equal(SH.deskFieldsFrom({ shelf_id: "" }, { shelf_id: 4, shelf_x_mm: 10 }).shelf_id, null);
  assert.equal(SH.deskFieldsFrom({ shelf_id: "" }, { shelf_id: 4, shelf_x_mm: 10 }).shelf_x_mm, null);
  assert.match(SH.deskFieldsFrom({ shelf_id: "x" }).error, /Ungültiger Fachboden/);
  assert.match(SH.deskFieldsFrom({ shelf_id: 1, shelf_x_mm: 5000 }).error, /Lage auf dem Fachboden/);
  assert.match(SH.deskFieldsFrom({ width_mm: 3 }).error, /Breite/);
  assert.match(SH.deskFieldsFrom({ height_mm: "abc" }).error, /Höhe/);
});

test("Zeichnung: Lage als Anteil, Rückansicht gespiegelt; Liste je Boden nach Lage", () => {
  const box = SH.deskBox(fritz({ shelf_x_mm: 50 }), shelf(), "front");
  assert.ok(Math.abs(box.left - 50 / 450) < 1e-9 && Math.abs(box.width - 254 / 450) < 1e-9);
  const rear = SH.deskBox(fritz({ shelf_x_mm: 50 }), shelf(), "rear");
  assert.ok(Math.abs(rear.left - (450 - 50 - 254) / 450) < 1e-9);
  const map = SH.devicesByShelf([fritz({ id: 2, shelf_x_mm: 300 }), shelf(), fritz({ id: 3, shelf_x_mm: 0 })]);
  assert.deepEqual(map.get(1).map((d) => d.id), [3, 2]);
  assert.equal(SH.placeText(fritz({ shelf_x_mm: 12 }), shelf()), "auf Fachboden „Boden“, 12 mm von links");
});

test("HE-Regeln: Tischgeräte belegen keine HE, Tiefenprüfung des Schranks lässt sie aus", () => {
  const devs = [shelf(), fritz({ position_u: 5, height_u: 1, mount_side: "front" })];
  assert.equal(M.slotConflict({ position_u: 7, height_u: 1, mount_side: "front" }, devs, null), null);
  assert.ok(M.slotConflict({ position_u: 5, height_u: 1, mount_side: "front" }, devs, null), "der Boden selbst belegt");
  assert.ok(!M.freeUnits(devs, 12, "front").includes(5));
  assert.deepEqual(M.rackDepthProblems([shelf({ depth_mm: 600 }), fritz({ depth_mm: 900, position_u: 5, height_u: 1 })], 800), []);
});

test("Schnell-Hinzufügen: Tischgerät auf vorhandenen oder neuen Boden, gleiche Regeln wie der Server", () => {
  const lib = Q.candidates({ library: L.MODELS }, "7690")[0];
  assert.equal(lib.id, "fritzbox-7690");
  assert.ok(Q.standsOnShelf(lib) && Q.canStand(lib));
  const rackSwitch = Q.candidates({ library: L.MODELS }, "jl682a")[0];
  assert.ok(!Q.canStand(rackSwitch));
  const p = Q.deskPreviewAt(lib, { devices: [], rackHeight: 12, positionU: 3 });
  assert.equal(p.fits, true);
  assert.equal(p.shelfU, 2);
  assert.match(p.message, /neuer Fachboden mit 2 HE ab HE 3/);
  const busy = Q.deskPreviewAt(lib, { devices: [{ id: 9, name: "Switch", position_u: 4, height_u: 1, mount_side: "front" }], rackHeight: 12, positionU: 3 });
  assert.equal(busy.fits, false);
  assert.match(busy.message, /Neuer Fachboden \(2 HE\): Passt nicht/);
  const s = shelf();
  const full = Q.deskPreviewAt(lib, { devices: [s, fritz({ id: 20, shelf_x_mm: 0 })], rackHeight: 12, shelf: s });
  assert.equal(full.fits, false, "zwei FRITZ!Boxen passen nicht nebeneinander auf 450 mm");
  const ok = Q.deskPreviewAt({ ...lib, width_mm: 150 }, { devices: [s, fritz({ id: 20, shelf_x_mm: 0 })], rackHeight: 12, shelf: s });
  assert.equal(ok.fits, true);
  assert.equal(ok.x, 254);
  const body = Q.requestBody({ ...lib, width_mm: 150, height_mm: 40 }, { name: "Box", positionU: 5, side: "front", shelfId: 7, shelfX: 254 });
  assert.equal(body.shelf_id, 7);
  assert.equal(body.shelf_x_mm, 254);
  assert.equal(body.width_mm, 150);
  assert.equal(Q.requestBody(lib, { name: "Box", positionU: 5, side: "front" }).shelf_id, undefined);
  assert.deepEqual(Q.shelfRequestBody({ positionU: 3, heightU: 2, side: "rear" }).library_model, Q.SHELF_MODEL);
  assert.ok(L.isShelfModel(L.findModel(Q.SHELF_MODEL)));
});

test("3D: Boden als Platte, Tischgerät als eigener Körper darauf an der Vorderkante", () => {
  const devs = [
    { ...shelf(), type: "other", ports: [] },
    { ...fritz({ shelf_x_mm: 10 }), type: "router", position_u: 5, height_u: 1, mount_side: "front", ports: [{ id: 1, port_number: 1, kind: "rj45" }] },
  ];
  const sc = Lay.buildScene({ height_u: 12, depth_mm: 800 }, devs, []);
  const [b, d] = [sc.boxes.find((x) => x.id === 1), sc.boxes.find((x) => x.id === 10)];
  assert.equal(b.heightMm, SH.PLATE_MM);
  assert.equal(d.widthMm, 254);
  assert.equal(d.heightMm, 63);
  assert.equal(d.yMin, b.yMax, "steht auf der Platte");
  assert.equal(d.xMin, -225 + 10);
  assert.equal(d.zMax, b.zMax, "vorn bündig");
  assert.ok(Lay.faceTexture(d, devs[1], sc.ports, "front", new Map()).panel, "Textur trägt die Platte");
  assert.match(Lay.deviceList(devs, sc.boxes, {}).find((x) => x.id === 10).meta, /auf Fachboden, HE 5/);
});

test("Anbindung: Route prüft vor dem Speichern unter der Schranksperre, Papierkorb und Export kennen Böden", () => {
  const routes = read("rack-routes.js");
  assert.match(routes, /async function lockedDeskPlacement[\s\S]*FROM racks WHERE id = \$1 FOR UPDATE[\s\S]*placementProblem/);
  assert.match(routes, /AND id <> COALESCE\(\$2::int, 0\) AND shelf_id IS NULL/, "Slot-Konflikt ohne Tischgeräte");
  assert.match(routes, /FILTER \(WHERE d\.shelf_id IS NULL\)/, "belegte HE ohne Tischgeräte");
  assert.match(routes, /samt_geraeten/);
  assert.match(routes, /UPDATE devices SET position_u = \$1, mount_side = \$2 WHERE shelf_id = \$3/, "Boden zieht Geräte mit");
  assert.match(routes, /AND port_number < \$2`, \[device\.id, EXTRA_BASE\]/, "Umnummerieren lässt Sonderanschlüsse aus");
  const trash = read("trash.js");
  assert.match(trash, /column: "shelf_id", table: "devices", nullable: true/);
  assert.match(trash, /ref\.nullable && \(row\[ref\.column\] === null/);
  assert.match(trash, /ORDER BY \(shelf_id IS NOT NULL\), position_u, id/);
  assert.match(trash, /rackModel\.slotConflict\(row, others, rackDepth\)/, "dieselbe Regel wie beim Einbauen: ein Tischgerät belegt keine HE");
  assert.match(read("routes/export.js"), /auf Fachboden/);
  const sql = read("migrations/202612201000_schrank_boden.sql");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS shelf_id INTEGER REFERENCES devices\(id\);/);
  assert.doesNotMatch(sql, /UPDATE |DELETE |DROP /i, "nur additiv");
});

test("Oberfläche: Skripte in Reihenfolge, Umstellen per Dialog und Ziehen, Rückfrage beim Ausbau, nur mit Schreibrecht", () => {
  const html = read("public/index.html");
  const at = (f) => html.indexOf(`/${f}?v=__BUILD__`);
  for (const f of ["racks-vendors.js", "racks-panel.js", "racks-shelf.js", "racks-shelf-ui.js"]) assert.ok(at(f) > 0, f);
  assert.ok(at("racks-model.js") < at("racks-vendors.js") && at("racks-vendors.js") < at("racks-library.js") && at("racks-library.js") < at("racks-shelf.js") && at("racks-shelf.js") < at("racks-quickadd.js"));
  const app = read("public/app-racks.js");
  assert.match(app, /meState\.canWrite && window\.dokuRackShelf\.isDesk\(device\)[\s\S]{0,80}Auf Fachboden umstellen/);
  assert.match(app, /stackDialog\.confirm\(question, onShelf\.length \? \{ title: "Fachboden ausbauen"/);
  assert.match(read("public/racks-stage-ui.js"), /if \(window\.dokuRackShelf\.isDesk\(d\)\) return rackDeskDrop\(ev, m, d, body, stage\.u\)/);
  const ui = read("public/racks-shelf-ui.js");
  assert.doesNotMatch(ui, /\balert\(|\bconfirm\(|\bprompt\(|onclick=/);
  assert.match(ui, /✓ Passt|✕ \$\{problem\}/, "Zustand mit Zeichen und Wort");
  const qa = read("public/racks-quickadd-ui.js");
  assert.match(qa, /Auf einen neuen Fachboden ab dieser HE/);
  assert.match(read("public/racks-print-ui.js"), /darauf: /);
});
