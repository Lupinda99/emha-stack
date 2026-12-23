"use strict";
// Eigene Gerätefronten und „Anschlüsse immer vorn“ (public/racks-fronts.js, 2026-12-23). Wunsch des Nutzers: allgemeine Geräte so
// sauber gezeichnet wie die Herstellermodelle, Aruba und andere gute Zeichnungen unverändert, Portplätze bleiben, und niemand muss
// für den Netzwerkstecker einer Firewall auf die Rückseite wechseln.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const F = require("./public/racks-fronts.js");
const L = require("./public/racks-library.js");
const P = require("./public/racks-panel.js");

const DATA = ["rj45", "sfp"];
let id = 1;
function deviceOf(m, over = {}) {
  const c = L.modelCounts(m);
  const ports = [];
  const add = (kind, n, from = ports.length + 1) => { for (let i = 0; i < n; i++) ports.push({ id: id++, port_number: from + i, kind, label: "" }); };
  add("rj45", c.port_count); add("sfp", c.sfp_port_count); add("power", c.power_port_count);
  L.extraPorts(m).forEach((x, i) => ports.push({ id: id++, port_number: L.EXTRA_BASE + i, kind: x.kind, label: x.label }));
  return { id: id++, name: m.name, type: m.type, height_u: m.height_u, library_model: m.id, mount_side: "front", ports, port_count: c.port_count, sfp_port_count: c.sfp_port_count, power_port_count: c.power_port_count, ...(m.mount === "desk" ? { shelf_id: 1 } : {}), ...over };
}

test("Netzwerkanschlüsse stehen bei jedem Modell vorn, auf der Platte und ohne sich zu überlappen", () => {
  for (const m of L.MODELS) {
    const lay = L.portPositions(deviceOf(m));
    for (const p of lay.ports) {
      if (DATA.includes(p.kind)) assert.equal(p.face, "front", `${m.id}: ${p.kind} ${p.portNumber} hinten`);
      assert.ok(p.x - p.w / 2 > -0.001 && p.x + p.w / 2 < 1.001 && p.y - p.h / 2 > -0.001 && p.y + p.h / 2 < 1.001, `${m.id}: Port ${p.portNumber} ragt über die Platte`);
    }
    for (const face of ["front", "rear"]) {
      const list = lay.ports.filter((p) => p.face === face);
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i], list[j]];
        const over = Math.abs(a.x - b.x) * lay.widthMm < ((a.w + b.w) / 2) * lay.widthMm - 0.05 && Math.abs(a.y - b.y) * lay.heightMm < ((a.h + b.h) / 2) * lay.heightMm - 0.05;
        assert.ok(!over, `${m.id} (${face}): Ports ${a.portNumber} und ${b.portNumber} überlappen`);
      }
    }
  }
});

test("Modelle, die ihre Anschlüsse schon vorn haben, bleiben, wie sie sind (Aruba, HP, STARFACE)", () => {
  const same = L.MODELS.filter((m) => /^(aruba|hp|hpe|starface)-/.test(m.id));
  assert.ok(same.length > 25);
  for (const m of same) {
    const raw = m.mount === "desk" ? m.desk : m.panel;
    const lay = L.portPositions(deviceOf(m));
    assert.equal(lay.panel, raw, m.id);
    assert.equal(lay.generic, false);
  }
});

test("Firewall und Router zeigen vorn die Anschlussseite, ihre Lämpchen stehen hinten; die Winkel bleiben am Schrank", () => {
  const m = L.findModel("securepoint-rc100-g5-rev2");
  const { panel } = L.portPositions(deviceOf(m));
  const kinds = (f) => panel[f].items.map((it) => it.t);
  assert.deepEqual(panel.front.items.filter((it) => it.t === "p" && it.k === "rj45").map((it) => it.n), ["A0", "A1", "A2", "A3"]);
  assert.equal(kinds("front").filter((t) => t === "ear").length, 4, "Winkel und Halter vorn");
  assert.ok(kinds("front").indexOf("ear") < kinds("front").indexOf("p"));
  assert.ok(kinds("rear").includes("led") && !kinds("rear").includes("ear") && !kinds("rear").includes("p"));
  // Portplätze genau wie in der Vorlage
  const raw = m.panel.rear.items.find((it) => it.n === "A2");
  const shown = panel.front.items.find((it) => it.n === "A2");
  assert.deepEqual([shown.x, shown.y, shown.w, shown.h], [raw.x, raw.y, raw.w, raw.h]);
  const box = L.portPositions(deviceOf(L.findModel("fritzbox-7690")));
  assert.ok(box.ports.every((p) => p.face === "front"), "auch DSL, WAN und Telefon");
});

test("NAS und USV behalten ihre Front und bekommen einen schmalen Anschlussblock; hinten bleibt der Strom", () => {
  const rs = L.portPositions(deviceOf(L.findModel("synology-rs822p")));
  const front = rs.panel.front.items;
  assert.equal(front.filter((it) => it.t === "bay").length, 4, "alle vier Einschübe");
  assert.equal(front.filter((it) => it.t === "p" && it.k === "rj45").length, 4);
  const right = Math.max(...front.filter((it) => it.t === "bay").map((it) => it.x + it.w));
  assert.ok(front.filter((it) => it.t === "p").every((it) => it.x > right), "neben den Einschüben, nicht darauf");
  assert.ok(!rs.panel.rear.items.some((it) => it.t === "p" && DATA.includes(it.k)));
  assert.ok(!rs.panel.rear.items.some((it) => it.t === "tx" && it.v === "LAN 1"), "keine Aufschrift ohne Buchse");
  assert.ok(rs.ports.some((p) => p.kind === "power" && p.face === "rear"));
  // Schmales Tischgerät: Block unten
  const ds = L.portPositions(deviceOf(L.findModel("synology-ds224p")));
  const low = Math.max(...ds.panel.front.items.filter((it) => it.t === "bay").map((it) => it.y + it.h));
  assert.ok(ds.panel.front.items.filter((it) => it.t === "p" && it.k === "rj45").every((it) => it.y > low));
});

test("Eigene Fronten: jede Art hat ihr Gesicht, die Zeichnung behauptet keinen Zustand", () => {
  const face = (mid) => L.portPositions(deviceOf(L.findModel(mid)));
  const has = (lay, t) => lay.panel.front.items.filter((it) => it.t === t).length;
  assert.equal(has(face("generic-patch-24"), "lab"), 24, "ein Beschriftungsstreifen je Port");
  assert.equal(has(face("generic-server-1u"), "bay"), 4);
  assert.equal(has(face("generic-server-2u"), "bay"), 8);
  assert.equal(has(face("generic-nas-2u-12bay"), "bay"), 12);
  assert.equal(has(face("generic-usv-2u-1500"), "lcd"), 1);
  assert.equal(has(face("generic-pdu-8-schuko"), "rk"), 1);
  assert.equal(has(face("generic-kabelfuehrung-1u"), "ring"), 5);
  assert.equal(has(face("generic-kabelfuehrung-2u"), "brush"), 1);
  for (const m of L.MODELS.filter((x) => x.vendor === "Generisch")) {
    const lay = L.portPositions(deviceOf(m));
    if (m.category === "fachboden") { assert.equal(lay.panel, null, "ein Fachboden hat keine Front"); continue; }
    assert.equal(lay.generic, true, m.id);
    assert.equal(has(lay, "scr"), 4, `${m.id}: vier Schrauben`);
    assert.equal(has(lay, "led"), 0, `${m.id}: keine Lämpchen – die Zeichnung kennt den Zustand nicht`);
    for (const f of ["front", "rear"]) assert.ok(P.svg(lay.panel[f], { tone: lay.tone }).includes("is-own"));
  }
});

test("Gerät ohne Modell: Front nach der Geräteart, so viele Buchsen wie Anschlüsse", () => {
  const plain = (type, n, over = {}) => L.portPositions({ id: id++, type, height_u: 1, library_model: null, mount_side: "front", port_count: n, sfp_port_count: 0, ports: Array.from({ length: n }, (_, i) => ({ id: id++, port_number: i + 1, kind: "rj45" })), ...over });
  const srv = plain("server", 3, { height_u: 2 });
  assert.equal(srv.panel.front.items.filter((it) => it.t === "bay").length, 8);
  assert.equal(srv.panel.front.items.filter((it) => it.t === "p").length, 3);
  assert.ok(srv.ports.every((p) => p.x > 0.8), "rechts neben den Einschüben");
  assert.equal(plain("patchpanel", 12).look, "patch");
  assert.equal(plain("other", 1).look, "other");
  assert.equal(F.lookFor(null, "quatsch"), "other");
  // Ein Feld mit weniger Anschlüssen als sein Modell zeigt nur die vorhandenen.
  const m = L.findModel("generic-patch-12");
  const half = deviceOf(m);
  half.ports = half.ports.slice(0, 6);
  assert.equal(L.portPositions(half).panel.front.items.filter((it) => it.t === "p").length, 6);
});

test("Nummern bleiben groß: die Buchse eines Patchfelds ist mindestens 14 × 17 mm", () => {
  const lay = L.portPositions(deviceOf(L.findModel("generic-patch-24")));
  for (const p of lay.ports) assert.ok(p.w * lay.widthMm >= 14 && p.h * lay.heightMm >= 17);
});

test("Dieselbe Platte wird nur einmal gebaut", () => {
  const m = L.findModel("generic-server-2u");
  assert.equal(L.portPositions(deviceOf(m)).panel, L.portPositions(deviceOf(m)).panel);
  const rc = L.findModel("securepoint-rc100-g5-rev1");
  assert.equal(L.portPositions(deviceOf(rc)).panel, L.portPositions(deviceOf(rc)).panel);
});

test("Jede Buchse trägt den Namen des Ports, der dort sitzt – auch wenn die Seiten getauscht sind (Black Dwarf: HDMI ist nicht USB 1)", () => {
  for (const m of L.MODELS) {
    const names = L.coreNames(m);
    const extra = L.extraPorts(m);
    for (const p of L.portPositions(deviceOf(m)).ports) {
      const want = p.kind in names ? names[p.kind][p.index] : extra[p.index] && extra[p.index].label;
      if (want) assert.equal(p.name, want, `${m.id}: ${p.kind} ${p.index + 1}`);
    }
  }
});

test("builtPositions: die Anschlüsse am echten Gerät – für Kabellänge, Raum und Schrankblatt", () => {
  const srv = deviceOf(L.findModel("generic-server-1u"));
  const built = L.builtPositions(srv);
  assert.ok(built.ports.every((p) => p.face === "rear"), "LAN und Strom hinten");
  assert.equal(built.panel, null, "keine eigene Front");
  assert.equal(built.generic, false);
  for (const id of ["securepoint-rc100-g5-rev2", "synology-rs822p", "fritzbox-7690", "aruba-1930-24g-poe370"]) {
    const m = L.findModel(id);
    if (!m) continue;
    const lay = L.builtPositions(deviceOf(m));
    assert.equal(lay.panel, m.mount === "desk" ? m.desk : m.panel, `${id}: die Platte der Vorlage`);
  }
  assert.ok(L.builtPositions(deviceOf(L.findModel("synology-rs822p"))).ports.filter((p) => p.kind === "rj45").every((p) => p.face === "rear"));
});

test("Sehr viele Anschlüsse ohne Modell: die Reihe rückt zusammen, statt aus dem Schrank zu ragen", () => {
  for (const n of [12, 48, 56, 96]) for (const type of ["server", "ups"]) {
    const lay = L.portPositions({ id: id++, type, height_u: 1, library_model: null, mount_side: "front", port_count: n, ports: Array.from({ length: n }, (_, i) => ({ id: id++, port_number: i + 1, kind: "rj45" })) });
    assert.ok(lay.ports.every((p) => p.x - p.w / 2 > 0.03 && p.x + p.w / 2 < 0.99), `${type} mit ${n} Anschlüssen`);
    assert.ok(lay.panel.front.items.every((it) => !(it.w < 0) && !(it.h < 0)), `${type} mit ${n}: keine negativen Maße`);
  }
});
