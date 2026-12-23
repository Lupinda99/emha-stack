"use strict";
// Raum auf einen Blick und Schränke nebeneinander (2026-12-21): reine Rechnungen aus public/racks-canvas.js plus
// Quelltext-Prüfungen der Verdrahtung. Größe und Zeichnung der Schrankansicht: racks-stage.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("./public/racks-canvas.js");
const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");

test("Einpassen: Bühne passt in Breite und Höhe, mittig", () => {
  const t = C.fit({ w: 2000, h: 1000 }, { w: 1000, h: 800 });
  assert.ok(2000 * t.scale <= 1000 - 24 + 0.5 && 1000 * t.scale <= 800);
  assert.equal(t.scale, 0.488);
  assert.ok(Math.abs(t.x - (1000 - 2000 * t.scale) / 2) < 0.2);
  // kleine Bühne wird höchstens bis max vergrößert
  assert.equal(C.fit({ w: 100, h: 100 }, { w: 1000, h: 1000 }, { max: 2 }).scale, 2);
});

test("Zoomen um den Zeiger: der Punkt darunter bleibt stehen", () => {
  const t = { scale: 0.5, x: 30, y: -40 };
  const p = { x: 400, y: 300 };
  const before = C.toStage(t, p);
  const t2 = C.zoomAt(t, C.STEP, p);
  const after = C.toScreen(t2, before);
  assert.ok(Math.abs(after.x - p.x) < 0.2 && Math.abs(after.y - p.y) < 0.2);
  assert.equal(C.zoomAt(t, 1000, p).scale, C.LIMITS.max);
  assert.equal(C.zoomAt(t, 0.0001, p).scale, C.LIMITS.min);
});

test("Verschieben bleibt begrenzt: immer ein Rand der Bühne im Fenster", () => {
  const vp = { w: 800, h: 600 };
  const big = C.clampPan({ scale: 1, x: 5000, y: -9000 }, { w: 2000, h: 2000 }, vp);
  assert.equal(big.x, 40);
  assert.equal(big.y, 600 - 2000 - 40);
  const small = C.clampPan({ scale: 1, x: -50, y: 900 }, { w: 100, h: 100 }, vp);
  assert.deepEqual([small.x, small.y], [0, 500]);
});

test("Beschriftung erst ab lesbarer Größe", () => {
  assert.equal(C.detail(1, 12), "near");
  assert.equal(C.detail(0.5, 12), "mid");
  assert.equal(C.detail(0.2, 12), "far");
});

test("Kabel zwischen Schränken nebeneinander: Bogen von Anschluss zu Anschluss", () => {
  const ends = new Map([[1, { x: 10, y: 50 }], [2, { x: 300, y: 80 }]]);
  const block = new Map([[1, 0], [2, 1], [3, 1], [4, 0]]);
  const r = C.crossCables(
    [
      { id: 7, port_a_id: 2, port_b_id: 1 },
      { id: 7, port_a_id: 2, port_b_id: 1 }, // doppelt geliefert
      { id: 8, port_a_id: 2, port_b_id: 3 }, // im selben Schrank: zeichnet die Schrankansicht
      { id: 9, port_a_id: 1, port_b_id: 4 }, // im selben Schrank
      { id: 10, port_a_id: 3, port_b_id: 1 }, // Ende auf der nicht gezeigten Seite
      { id: 11, port_a_id: 1, port_b_id: 99 }, // fremder Anschluss
    ],
    ends,
    block,
  );
  assert.equal(r.cables.length, 1);
  assert.equal(r.hidden, 1);
  assert.match(r.cables[0].d, /^M10 50C/);
  assert.deepEqual(r.cables[0].ends, [{ x: 10, y: 50 }, { x: 300, y: 80 }]);
});

test("Ausschnitt in der Adresse: hin und zurück, ohne andere Abfragen zu verlieren", () => {
  const vp = { w: 1000, h: 600 };
  const t = { scale: 1.5, x: -200, y: 40 };
  const v = C.parseViewParam(C.viewParam(t, vp));
  const back = C.fromViewParam(v, vp);
  assert.equal(back.scale, 1.5);
  assert.ok(Math.abs(back.x - t.x) < 2 && Math.abs(back.y - t.y) < 2);
  assert.equal(C.parseViewParam("9999,1,1"), null);
  assert.equal(C.parseViewParam("abc"), null);
  assert.equal(C.withViewParam("#/raum/3?modus=patchen", "150,10,20"), "#/raum/3?modus=patchen&ausschnitt=150,10,20");
  assert.equal(C.withViewParam("#/raum/3?modus=patchen&ausschnitt=150,10,20", ""), "#/raum/3?modus=patchen");
  assert.equal(C.withViewParam("#/raum/3", ""), "#/raum/3");
});

test("Zwei-Schrank-Adresse: hin und zurück, doppelte und ungültige Ids fallen weg, höchstens 12", () => {
  assert.equal(C.sideBySideHash([4, 9]), "#/schrank/4?neben=9");
  assert.equal(C.sideBySideHash([4, 9, 4, "x", 0], { sides: ["front", "rear"], patch: true }), "#/schrank/4?neben=9&seiten=vorn,hinten&modus=patchen");
  const q = new URLSearchParams("neben=9,4,12&seiten=vorn,hinten");
  assert.deepEqual(C.parseSideBySide("4", q), { ids: [4, 9, 12], sides: ["front", "rear", "front"] });
  assert.equal(C.parseSideBySide("4", new URLSearchParams("neben=4")), null);
  assert.equal(C.parseSideBySide("4", new URLSearchParams("modus=patchen")), null);
  const many = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(C.uniqueIds(many).length, C.MAX_SIDE_BY_SIDE);
  const h = C.sideBySideHash([5, 6], { sides: ["rear", "rear"] });
  const p = C.parseSideBySide("5", new URLSearchParams(h.split("?")[1]));
  assert.deepEqual(p, { ids: [5, 6], sides: ["rear", "rear"] });
});

test("Auswahl daneben: Reihen-Nachbarn zuerst, nie fremde Kunden", () => {
  const me = { id: 1, name: "A", customer_id: 1, location_id: 1, room_id: 1, room_row: 1, room_pos: 2 };
  const racks = [
    me,
    { id: 2, name: "Z weit", customer_id: 1, location_id: 1, room_id: 1, room_row: 1, room_pos: 5 },
    { id: 3, name: "B nah", customer_id: 1, location_id: 1, room_id: 1, room_row: 1, room_pos: 3 },
    { id: 4, name: "Reihe 2", customer_id: 1, location_id: 1, room_id: 1, room_row: 2, room_pos: 1 },
    { id: 5, name: "Standort", customer_id: 1, location_id: 1, room_id: null },
    { id: 6, name: "Anderswo", customer_id: 1, location_id: 2, room_id: null },
    { id: 7, name: "Fremd", customer_id: 2, location_id: 1, room_id: 1, room_row: 1, room_pos: 1 },
  ];
  const o = C.neighbourOrder(me, racks);
  assert.deepEqual(o.map((r) => r.id), [3, 2, 4, 5, 6]);
  assert.deepEqual([...new Set(o.map((r) => r.group))], ["Nachbarn in der Reihe", "Im selben Raum", "Am selben Standort", "Weitere Schränke"]);
  assert.deepEqual(C.byName([{ id: 1, name: "Rack 10" }, { id: 2, name: "Rack 2" }]).map((r) => r.id), [2, 1]);
});

test("Verdrahtung: Route, Skripte, Schrankansicht, Druck", () => {
  const app = pub("app.js");
  assert.match(app, /parseSideBySide\(parts\[1\], query\)/);
  assert.match(app, /renderRackPair\(pair\.ids/);
  const html = pub("index.html");
  const at = (f) => html.indexOf(`/${f}?v=`);
  for (const f of ["racks-canvas.js", "racks-canvas-ui.js", "racks-pair-ui.js"]) assert.ok(at(f) > 0, f);
  assert.ok(at("racks-canvas.js") < at("racks-canvas-ui.js") && at("racks-canvas-ui.js") < at("racks-room-ui.js"));
  assert.ok(at("racks-patch-ui.js") < at("racks-pair-ui.js"));
  // Raum: keine eigenen Maßstab-Knöpfe mehr, eine Fläche; gepatcht wird in der Schrankansicht
  const room = pub("racks-room-ui.js");
  assert.doesNotMatch(room, /data-room-scale/);
  assert.match(room, /rackCanvasHtml\(`raum:/);
  assert.match(app, /openRoomPatch\(/);
  // Schrankliste: „Alle nebeneinander“
  assert.match(pub("app-itdoku-tabs.js"), /Schränke nebeneinander/);
});

test("Raumzeichnung liefert Anschlüsse mit Lage und Größe (für direktes Patchen)", () => {
  const Room = require("./public/racks-room.js");
  const dev = (id, over) => ({ id, name: `Gerät ${id}`, type: "switch", position_u: 1, height_u: 1, port_count: 0, sfp_port_count: 0, mount_side: "front", ports: [], ...over });
  const port = (id, n) => ({ id, port_number: n, kind: "rj45", label: "" });
  const racks = [
    { id: 1, name: "A", height_u: 12, room_id: 1, room_row: 1, room_pos: 1, devices: [dev(11, { port_count: 2, ports: [port(101, 1), port(102, 2)] })] },
    { id: 2, name: "B", height_u: 12, room_id: 1, room_row: 1, room_pos: 2, devices: [dev(21, { port_count: 1, ports: [port(201, 1)] })] },
  ];
  const d = Room.rowDrawing(racks, [], { unitPx: 16 });
  const all = d.racks.flatMap((r) => r.ports);
  assert.deepEqual(all.map((p) => p.portId).sort(), [101, 102, 201]);
  for (const p of all) assert.ok(p.w > 0 && p.h > 0 && Number.isFinite(p.x) && Number.isFinite(p.y) && p.deviceId);
  const b = all.find((p) => p.portId === 201);
  assert.ok(b.x > d.racks[0].x + d.racks[0].w, "Anschluss des zweiten Schranks liegt rechts vom ersten");
});

test("Ziehen: verschieben oder Schrank umstellen (Review W3)", () => {
  const I = (o) => C.dragIntent(o);
  // nicht am Griff: immer verschieben, auch mit der Maus
  assert.equal(I({ pointerType: "touch", onGrip: false, movedPx: 30, heldMs: 2000 }), "pan");
  assert.equal(I({ pointerType: "mouse", onGrip: false, movedPx: 30 }), "pan");
  // Maus/Stift am Griff: erst ab Mindestweg umstellen, ein Klick stellt nichts um
  assert.equal(I({ pointerType: "mouse", onGrip: true, movedPx: 3 }), "pending");
  assert.equal(I({ pointerType: "mouse", onGrip: true, movedPx: C.MIN_DRAG_PX }), "move");
  assert.equal(I({ pointerType: "pen", onGrip: true, movedPx: 20 }), "move");
  // Finger am Griff: wischen vor dem langen Druck verschiebt, nach dem langen Druck stellt um
  assert.equal(I({ pointerType: "touch", onGrip: true, movedPx: 20, heldMs: 100 }), "pan");
  assert.equal(I({ pointerType: "touch", onGrip: true, movedPx: 2, heldMs: 100 }), "pending");
  assert.equal(I({ pointerType: "touch", onGrip: true, movedPx: 2, heldMs: C.LONG_PRESS_MS }), "pending");
  assert.equal(I({ pointerType: "touch", onGrip: true, movedPx: 20, heldMs: C.LONG_PRESS_MS }), "move");
  // Raumansicht: Schränke selbst halten die Fläche nicht mehr fest, gezogen wird nur am Griff
  const room = pub("racks-room-ui.js");
  assert.doesNotMatch(room, /data-rc-nopan/);
  assert.match(room, /data-rc-grip/);
  assert.match(room, /dragIntent\(/);
  assert.match(pub("racks-canvas-ui.js"), /cancelPan\(pointerId\)/);
});

test("Flächen räumen abgehängte Vorgänger beim Anlegen weg (Review K4)", () => {
  const ui = pub("racks-canvas-ui.js");
  const at = ui.indexOf("rcHandles.add(handle)");
  assert.ok(at > 0);
  assert.match(ui.slice(Math.max(0, at - 300), at), /if \(!h\.root\.isConnected\) rcHandles\.delete\(h\)/);
});

test("Nächster Anschluss gewinnt (unsichtbar vergrößerte Trefferfläche)", () => {
  const rects = [
    { id: 1, left: 0, right: 10, top: 0, bottom: 8 },
    { id: 2, left: 12, right: 22, top: 0, bottom: 8 },
  ];
  assert.equal(C.nearestPort(rects, { x: 5, y: 4 }, 10).id, 1); // darin
  assert.equal(C.nearestPort(rects, { x: 11.5, y: 4 }, 10).id, 2); // dazwischen: der nähere Rand
  assert.equal(C.nearestPort(rects, { x: 17, y: 14 }, 10).id, 2); // knapp darunter
  assert.equal(C.nearestPort(rects, { x: 60, y: 60 }, 10), null); // zu weit weg
  assert.ok(C.HIT_PX.fine >= 8 && C.HIT_PX.coarse >= C.HIT_PX.fine);
});

test("Live-Befund f6: Raumfläche nimmt Tasten ohne Fokus, Vektoren bleiben scharf", () => {
  assert.match(pub("racks-canvas-ui.js"), /document\.addEventListener\("keydown"/);
  assert.doesNotMatch(pub("styles.css"), /\.rc-stage \{[^}]*will-change/);
});

test("Schranknamen bleiben unterscheidbar (Live-Befund n7)", () => {
  const fit = (n, m) => (n.length <= m ? n : `${n.slice(0, m - 1).trimEnd()}…`);
  const names = ["Demo-Schrank 3D (Test)", "Demo-Schrank 3D Gegenstelle (Test)", "Rack A"];
  const out = C.distinctNames(names, [14, 14, 14], fit);
  assert.equal(new Set(out).size, 3, out.join(" / "));
  assert.equal(out[0], "Demo…(Test)");
  assert.match(out[1], /^Demo…Gegenste/);
  assert.equal(out[2], "Rack A");
  for (let i = 0; i < 2; i++) assert.ok(out[i].length <= 14);
  // Gleiche Namen bleiben gleich, ohne Kollision bleibt die einfache Kürzung
  assert.deepEqual(C.distinctNames(["A", "A"], [5, 5], fit), ["A", "A"]);
  assert.deepEqual(C.distinctNames(["Rack A Rechenzentrum", "Rack B Rechenzentrum"], [12, 12], fit), ["Rack A Rech…", "Rack B Rech…"]);
});

test("Live-Befund n7: Raum zeigt Patchfelder ohne Herstellerzeichnung mit Buchsen und Nummern", () => {
  const room = pub("racks-room-ui.js");
  assert.match(room, /function rrSocketSvg\(p\)/);
  assert.match(room, /function rrPortNrSvg\(p\)/);
  assert.match(room, /const sockets = plainPorts\.map\(rrSocketSvg\)/);
  assert.match(room, /const numbers = plainPorts\.map\(rrPortNrSvg\)/);
});
