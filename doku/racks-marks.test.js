"use strict";
// Anschlüsse markieren (2026-12-24): Regeln in public/racks-patch.js, was Vorschläge und Prüfungen daraus machen
// (racks-bulk.js, racks-patch-mobile.js) und was die Oberfläche zeigt (racks-marks-ui.js). Routen: rack-marks-db.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./public/racks-patch.js");
const B = require("./public/racks-bulk.js");
const PM = require("./public/racks-patch-mobile.js");
const { sample, open } = require("./test/rack-sample.js");

// Beispielschrank mit Markierungen: Switch 2 reserviert, 3 defekt, 5 (belegt) defekt.
function marked() {
  const s = sample();
  Object.assign(s.sw.ports[1], { mark: "reserviert", mark_note: "Kamera Halle" });
  Object.assign(s.sw.ports[2], { mark: "defekt", mark_note: "" });
  Object.assign(s.sw.ports[4], { mark: "defekt", mark_note: "Buchse wackelt" });
  return { ...s, g: P.buildGraph(s.graph) };
}

test("Markierung prüfen und benennen", () => {
  assert.deepEqual(P.markFieldsFrom({ mark: "reserviert", note: "  Kamera  " }), { mark: "reserviert", note: "Kamera" });
  assert.deepEqual(P.markFieldsFrom({ mark: "", note: "egal" }), { mark: "", note: "" }, "aufheben nimmt den Grund mit");
  assert.deepEqual(P.markFieldsFrom(undefined), { mark: "", note: "" });
  assert.ok(P.markFieldsFrom({ mark: "kaputt" }).error);
  assert.ok(P.markFieldsFrom({ mark: "defekt", note: "x".repeat(P.LIMITS.markNote + 1) }).error);
  assert.equal(P.markText({ mark: "reserviert", mark_note: "Kamera" }), "reserviert: Kamera");
  assert.equal(P.markText({ mark: "defekt", mark_note: "" }), "defekt");
  assert.equal(P.markText({ mark: "", mark_note: "" }), "");
  assert.equal(P.markText(undefined), "");
});

test("Stecken: defekt ist ein Fehler, reserviert ein Hinweis, jeweils mit Grund", () => {
  const a = { portId: 1, deviceId: 1, kind: "rj45" };
  const b = { portId: 2, deviceId: 2, kind: "rj45", text: "„SW1“, Port 3" };
  assert.deepEqual(P.checkConnect(a, { ...b, mark: "defekt", markNote: "Kontakt lose" }), { errors: ["„SW1“, Port 3 ist defekt (Kontakt lose)."], warnings: [] });
  assert.deepEqual(P.checkConnect(a, { ...b, mark: "reserviert", markNote: "" }), { errors: [], warnings: ["„SW1“, Port 3 ist reserviert."] });
  assert.deepEqual(P.checkConnect(a, b), { errors: [], warnings: [] });
});

test("Vorschläge überspringen markierte Anschlüsse: nächster freier, Auffüllen, Vorlage, Zahl der freien", () => {
  const { g, sw, pf } = marked();
  const open_ = sw.ports.filter((p) => P.isOpen(g, p.id)).map((p) => p.port_number);
  assert.deepEqual(open_.slice(0, 3), [1, 4, 6], "2 reserviert, 3 defekt, 5 belegt");
  const taken = (id) => !P.isOpen(g, id);
  assert.equal(B.nextFree(sw, sw.ports[0].id, taken), sw.ports[3].id);
  assert.deepEqual(B.fillPairs(pf, sw, pf.ports[1].id, sw.ports[0].id, taken, 3).map((x) => g.ports.get(x.b).port.port_number), [1, 4, 6]);
  const row = B.deviceRows(g).find((r) => r.id === sw.id);
  assert.equal(row.free, B.dataPorts(sw).length - 4, "Kabel an 5 und 24, dazu 2 und 3");
  // Von Hand gewählt: reserviert geht mit Hinweis, defekt nicht.
  const [res, bad] = B.checkItems(g, [{ a: pf.ports[1].id, b: sw.ports[1].id }, { a: pf.ports[2].id, b: sw.ports[2].id }]);
  assert.ok(res.op && /reserviert \(Kamera Halle\)/.test(res.warnings[0]));
  assert.ok(!bad.op && /defekt/.test(bad.errors[0]));
});

test("Handy-Liste: „Frei“ zeigt nur, wo man stecken kann; markierte stehen unter „Alle“ mit ihrem Grund", () => {
  const { g, sw } = marked();
  const alle = PM.portRows(g, sw.id);
  assert.equal(alle.counts.alle, sw.ports.length);
  assert.equal(alle.counts.frei + alle.counts.belegt, sw.ports.length - 2);
  assert.deepEqual(PM.portRows(g, sw.id, "frei").data.slice(0, 2).map((r) => r.name), ["1", "4"]);
  assert.equal(alle.data[1].markText, "reserviert: Kamera Halle");
  assert.ok(PM.portRows(g, sw.id, "belegt").data.some((r) => r.markText === "defekt: Buchse wackelt"));
});

test("Zeichnung und Hinweis: Zeichen am Anschluss, Wort und Grund im aria-label; belegte nennen Kabel und Markierung", () => {
  const s = marked();
  const ui = open(s);
  const html = ui.run("patchUi.on = false; rackUnitHtml(rackUnitModel(__unit, false), { u: 36, faceW: window.dokuRackStage.faceWidth(36), tagW: 160, lane: 10, simple: false, connections: __c })", {
    __unit: s.one.units[0], __c: new Map(s.connections.flatMap((c) => [[c.port_a_id, c], [c.port_b_id, c]])),
  });
  const btn = (p) => html.match(new RegExp(`<button[^>]*data-port-id="${p.id}".*?</button>`))[0];
  assert.match(btn(s.sw.ports[1]), /aria-label="Port 2 — reserviert: Kamera Halle"/);
  assert.match(btn(s.sw.ports[1]), /<i class="port-mark is-reserviert" aria-hidden="true"><\/i>/);
  assert.match(btn(s.sw.ports[2]), /aria-label="Port 3 — defekt"/);
  assert.match(btn(s.sw.ports[4]), /aria-label="Port 5 — verbunden[^"]*, defekt: Buchse wackelt"/);
  assert.doesNotMatch(btn(s.sw.ports[0]), /port-mark|data-free/);
  // Hinweis: Zustand rechts oben, darunter der Grund
  const tip = ui.run("rackPortTipHtml(__id)", { __id: s.sw.ports[1].id });
  assert.match(tip, /rack-tip-state">reserviert</);
  assert.match(tip, /Kamera Halle/);
  assert.doesNotMatch(tip, /Klick beginnt ein Kabel/, "der Klick öffnet erst das Fenster mit dem Grund");
});

test("Patch-Modus: ohne Startpunkt nennt das Wort die Markierung, mit Startpunkt ist defekt kein Ziel und reserviert eines mit Hinweis", () => {
  const s = marked();
  const ui = open(s);
  const state = (p, pending) => ui.run("patchUi.pending = __p ? { portId: __p } : null; patchPortState(__id)", { __p: pending ? pending.id : null, __id: p.id });
  assert.deepEqual({ ...state(s.sw.ports[1]) }, { state: "frei", word: "reserviert: Kamera Halle" });
  assert.equal(state(s.sw.ports[2], s.pf.ports[9]).state, "unpassend");
  assert.equal(state(s.sw.ports[1], s.pf.ports[9]).state, "hinweis");
  // Startet man selbst an einem reservierten, färbt das nicht jedes Ziel als „mit Hinweis“.
  assert.equal(state(s.pf.ports[9], s.sw.ports[1]).state, "passend");
  assert.match(state(s.sw.ports[4]).word, /^belegt → Patchfeld A\/1, defekt: Buchse wackelt$/);
});

test("Menü am Anschluss: frei, belegt, markiert, Patchfeld – ohne Löschrecht kein Umstecken", () => {
  const s = marked();
  const labels = (ui, p) => [...ui.run("rackPortMenuItems(__id, { ctx: {} }).map((x) => x.label)", { __id: p.id })];
  const ui = open(s);
  assert.deepEqual(labels(ui, s.sw.ports[0]), ["Kabel hier beginnen", "Gerät außerhalb anschließen …", "Reservieren …", "Als defekt markieren …"]);
  assert.deepEqual(labels(ui, s.sw.ports[1]), ["Kabel hier beginnen", "Gerät außerhalb anschließen …", "Markierung ändern …", "Markierung aufheben"]);
  assert.deepEqual(labels(ui, s.sw.ports[2]), ["Markierung ändern …", "Markierung aufheben"], "an einem defekten beginnt kein Kabel");
  assert.deepEqual(labels(ui, s.pf.ports[0]), ["Verbindung bearbeiten …", "Umstecken", "Als defekt markieren …", "Dosen und Rückseite …"]);
  ui.run("can = () => false");
  assert.deepEqual(labels(ui, s.pf.ports[0]), ["Verbindung bearbeiten …", "Als defekt markieren …", "Dosen und Rückseite …"]);
});

test("Zeichenerklärung nennt Markierungen nur, wenn es in den gezeigten Schränken welche gibt", () => {
  const s = marked();
  const ui = open(s);
  const key = (ws) => ui.run("rackSide.ws = __ws; rackSideKeyHtml()", { __ws: ws });
  assert.match(key(s.one), /port-mark is-reserviert is-key"[^>]*><\/i> reserviert \(1\)/);
  assert.match(key(s.one), /port-mark is-defekt is-key"[^>]*><\/i> defekt \(2\)/);
  const right = { ...s.pair, units: [s.pair.units[1]], devices: [s.other] };
  assert.doesNotMatch(key(right), /port-mark/);
});
