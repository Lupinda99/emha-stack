"use strict";
// Raum auf einen Blick / Schränke nebeneinander / Höchstgröße der Schrankansicht (2026-12-21): reine Rechnungen aus
// public/racks-canvas.js plus Quelltext-Prüfungen der Verdrahtung.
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

test("Auf ein Gerät zoomen: mittig, Maßstab wählbar", () => {
  const vp = { w: 1000, h: 600 };
  const t = C.zoomToBox({ x: 100, y: 200, w: 50, h: 10 }, vp, { scale: 2 });
  const c = C.toScreen(t, { x: 125, y: 205 });
  assert.equal(t.scale, 2);
  assert.ok(Math.abs(c.x - 500) < 0.2 && Math.abs(c.y - 300) < 0.2);
});

test("Anschlüsse erst ab klickbarer Größe; Beschriftung erst ab lesbarer Größe", () => {
  assert.equal(C.typicalPortPx([{ w: 4, h: 3 }, { w: 5, h: 4 }, { w: 1, h: 1 }]), 3);
  assert.equal(C.portsLive(1, 3), false);
  assert.equal(C.portsLive(3, 3), true);
  assert.equal(C.portsLive(3, 3, "coarse"), false);
  assert.ok(C.portsLive(C.scaleForPorts(3), 3));
  assert.ok(C.portsLive(C.scaleForPorts(3, "coarse"), 3, "coarse"));
  assert.equal(C.portsLive(10, 0), false);
  assert.equal(C.detail(1, 12), "near");
  assert.equal(C.detail(0.5, 12), "mid");
  assert.equal(C.detail(0.2, 12), "far");
});

test("Schränke nebeneinander/untereinander und Kabel zwischen ihnen", () => {
  const s = C.stack([{ w: 100, h: 300 }, { w: 120, h: 200 }], { gap: 50 });
  assert.deepEqual(s.offsets, [{ x: 0, y: 0 }, { x: 150, y: 0 }]);
  assert.deepEqual([s.w, s.h], [270, 300]);
  const col = C.stack([{ w: 100, h: 300 }, { w: 120, h: 200 }], { direction: "column", gap: 10 });
  assert.deepEqual([col.w, col.h, col.offsets[1].y], [120, 510, 310]);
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

test("Einpassen: 42 HE passt auf Notebook-Höhen, kleine Schränke werden nicht aufgeblasen", () => {
  for (const availH of [768 - 64 - 40, 864 - 64 - 40]) {
    const z = C.rackFitZoom({ heightU: 42, unitPx: 76, availH });
    assert.ok(42 * 76 * z <= availH, `42 HE passt in ${availH}px`);
  }
  // 12 HE auf großem Monitor: gedeckelt auf HE_MAX_PX je HE
  const z12 = C.rackFitZoom({ heightU: 12, unitPx: 76, availH: 1300 });
  assert.ok(Math.abs(76 * z12 - C.HE_MAX_PX) < 0.1);
  const z6 = C.rackFitZoom({ heightU: 6, unitPx: 44, availH: 2000 });
  assert.ok(44 * z6 <= C.HE_MAX_PX + 0.1);
  // Wahl merken: Zahl gilt, „fit“ folgt dem Fenster; Patch am Finger mindestens 2×
  assert.equal(C.rackZoomFrom(1, { fitZoom: 0.3 }), 1);
  assert.equal(C.rackZoomFrom("fit", { fitZoom: 0.3 }), 0.3);
  assert.equal(C.rackZoomFrom("fit", { fitZoom: 0.3, patching: true, touch: true }), 2);
  assert.equal(C.rackZoomFrom("fit", { fitZoom: 0.3, patching: true, touch: false }), 0.3);
  assert.equal(C.parseRackZoomChoice("0.75"), 0.75);
  assert.equal(C.parseRackZoomChoice("99"), "auto");
  assert.equal(C.parseRackZoomChoice(null), "auto");
  assert.equal(C.parseRackZoomChoice("fit"), "fit");
  assert.equal(C.rackZoomStep(0.63, 1), 0.75);
  assert.equal(C.rackZoomStep(0.63, -1), 0.6);
  assert.equal(C.rackZoomStep(3, 1), 3);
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
  const racks = pub("app-racks.js");
  assert.match(racks, /rackViewZoom\(rack\.height_u\)/);
  assert.match(racks, /--rack-zoom:/);
  assert.doesNotMatch(pub("racks-patch-ui.js"), /function patchZoom/);
  const css = pub("styles.css");
  assert.match(css, /\.rack-elevation \{ zoom: var\(--rack-zoom, 1\); \}/);
  assert.match(css, /@media print \{ \.rack-elevation \{ zoom: 1; \} \}/);
  // Raum: keine eigenen Maßstab-Knöpfe mehr, eine Fläche
  const room = pub("racks-room-ui.js");
  assert.doesNotMatch(room, /data-room-scale/);
  assert.match(room, /rackCanvasHtml\(`raum:/);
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

test("Vorgabe beim Öffnen: Einpass-Höhe je HE, aber 32 bis 40 px; gemerkte Wahl gewinnt", () => {
  assert.deepEqual(C.HE_DEFAULT, { min: 32, max: 40 });
  const he = (z, u = 76) => Math.round(z * u * 10) / 10;
  // Notebook: 42 HE bekäme ~15 px je HE eingepasst → 32 px (senkrecht scrollen)
  assert.equal(he(C.rackDefaultZoom({ heightU: 42, unitPx: 76, availH: 768 - 64 - 100 })), 32);
  // großer Monitor: 42 HE bei 1440 px Höhe → ~30 px → 32; 2160 px → 40 (Deckel)
  assert.equal(he(C.rackDefaultZoom({ heightU: 42, unitPx: 76, availH: 2160 })), 40);
  // dazwischen: dem Fenster folgen
  const mid = he(C.rackDefaultZoom({ heightU: 42, unitPx: 76, availH: 42 * 36 + 4 }));
  assert.ok(mid > 35.5 && mid < 36.5, String(mid));
  // kleiner Schrank (6 und 12 HE): höchstens 40 px je HE, auch kompakt (44 px Grundgröße)
  assert.equal(he(C.rackDefaultZoom({ heightU: 12, unitPx: 76, availH: 1300 })), 40);
  assert.equal(he(C.rackDefaultZoom({ heightU: 6, unitPx: 44, availH: 1300 }), 44), 40);
  // Wahl: auto → Vorgabe, fit → Einpassen, Zahl gewinnt; Patch am Finger mindestens 2×
  const geo = { fitZoom: 0.2, defaultZoom: 0.42 };
  assert.equal(C.rackZoomFrom("auto", geo), 0.42);
  assert.equal(C.rackZoomFrom("fit", geo), 0.2);
  assert.equal(C.rackZoomFrom(0.75, geo), 0.75);
  assert.equal(C.rackZoomFrom("auto", { ...geo, patching: true, touch: true }), 2);
  assert.equal(C.rackZoomFrom(0.5, { ...geo, patching: true, touch: true }), 0.5);
  // Schränke nebeneinander (16 px je HE gezeichnet): gleiche Grenzen
  assert.equal(C.hePxScale(0.5, 16), 2);
  assert.equal(C.hePxScale(4, 16), 2.5);
  assert.equal(C.hePxScale(2.2, 16), 2.2);
});

test("Ziehen: verschieben oder Schrank umstellen (Review W3)", () => {
  const I = (o) => C.dragIntent(o);
  // nicht am Griff oder im Patch-Modus: immer verschieben, auch mit der Maus
  assert.equal(I({ pointerType: "touch", onGrip: false, movedPx: 30, heldMs: 2000 }), "pan");
  assert.equal(I({ pointerType: "mouse", onGrip: false, movedPx: 30 }), "pan");
  assert.equal(I({ pointerType: "mouse", onGrip: true, patching: true, movedPx: 30 }), "pan");
  assert.equal(I({ pointerType: "touch", onGrip: true, patching: true, movedPx: 30, heldMs: 2000 }), "pan");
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

test("Nebeneinander (Live-Befund f6): Vorgabe füllt die Breite, 32 bis 56 px je HE", () => {
  assert.deepEqual(C.PAIR_HE, { min: 32, max: 56 });
  assert.equal(C.pageScale(1, 16), 2); // 16 px je HE in voller Breite → Untergrenze 32 px
  assert.equal(C.pageScale(2.5, 16), 2.5); // 40 px je HE passt → genau die Breite
  assert.equal(C.pageScale(10, 16), 3.5); // viel Platz → Obergrenze 56 px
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

test("Live-Befund f6: Seite rollt, Tasten ohne Fokus, scharfe Vektoren, Kabel unter Anschlüssen", () => {
  const ui = pub("racks-canvas-ui.js");
  assert.match(ui, /const pageScroll = !!opts\.pageScroll/);
  assert.match(ui, /document\.addEventListener\("keydown"/);
  assert.match(ui, /fitBtn\?\.addEventListener\("click", \(\) => fitNow\(false, true\)\)/); // nicht fitNow(ev) = „first“
  assert.match(pub("racks-pair-ui.js"), /pageScroll: true/);
  const css = pub("styles.css");
  assert.doesNotMatch(css, /\.rc-stage \{[^}]*will-change/);
  assert.match(css, /\.rc\.is-patching \.rack-cable \{ pointer-events: none; \}/);
  assert.match(css, /\.patch-bar\.is-compact \{ position: sticky;/);
  // Portnummern je Anschlussfeld ganz oder gar nicht
  assert.match(pub("racks-library-ui.js"), /const allNumbers = over\.some\(numbered\)/);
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

test("Live-Befund n7: Patchfelder ohne Herstellerzeichnung mit Buchsen und Nummern; Nummern am Handy kleiner statt weg", () => {
  const room = pub("racks-room-ui.js");
  assert.match(room, /function rrSocketSvg\(p\)/);
  assert.match(room, /function rrPortNrSvg\(p\)/);
  assert.match(room, /const sockets = patching \? "" : plainPorts\.map\(rrSocketSvg\)/);
  assert.match(room, /const numbers = plainPorts\.map\(rrPortNrSvg\)/); // in beiden Modi
  const lib = pub("racks-library-ui.js");
  assert.match(lib, /const PORT_NR_MIN_PX = 5;/);
  assert.match(lib, /--port-nr-fit/);
  assert.match(pub("styles.css"), /\* var\(--port-nr-fit, 1\)\)/);
  // Rollziel nach der tatsächlichen Unterkante der klebenden Leisten
  assert.match(pub("racks-canvas-ui.js"), /function rcStickyBottom\(\)/);
});
