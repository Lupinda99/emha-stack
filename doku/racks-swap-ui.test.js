"use strict";
// Gerät tauschen, Oberfläche (2026-12-24, public/racks-swap-ui.js, racks-quickadd.js) in der Browser-Attrappe: Menü am Gerät,
// Leiste über dem Schrank, Zeilen der Umsteckliste, Auswahl eines schon eingebauten Geräts.
const test = require("node:test");
const assert = require("node:assert/strict");
const Q = require("./public/racks-quickadd.js");
const { sample, open } = require("./test/rack-sample.js");

const swap = (over) => ({ id: 7, rack_id: 1, status: "geplant", device_id: 12, old_device_id: 12, old_name: "Switch links", new_name: "Aruba", steps: 5, steps_done: 2, can_undo: false, ...over });
const labels = (ui, s, device, swaps) => [...ui.run("rackSwaps = __s; rackSwapMenuItems(__d, { id: 1 }, [], { ctx: {} }).map((x) => x.label)", { __s: swaps, __d: device })];

test("Menü: tauschen, vorbereiteten Tausch fortsetzen, ausgeführten zurücknehmen – je nach Stand und Recht", () => {
  const s = sample();
  const ui = open(s);
  assert.deepEqual(labels(ui, s, s.sw, []), ["Gerät tauschen …"]);
  assert.deepEqual(labels(ui, s, s.sw, [swap()]), ["Umsteckliste (2 von 5 erledigt) …", "Vorbereiteten Tausch ändern …"]);
  const done = swap({ status: "fertig", can_undo: true });
  assert.deepEqual(labels(ui, s, s.sw, [done]), ["Gerät tauschen …", "Umsteckliste vom letzten Tausch", "Tausch zurücknehmen …"]);
  assert.deepEqual(labels(ui, s, s.sw, [{ ...done, can_undo: false }]), ["Gerät tauschen …"], "liegt das alte nicht mehr im Papierkorb, gibt es kein Zurück");
  assert.deepEqual(labels(ui, s, s.srv, [done]), ["Gerät tauschen …"], "der Eintrag gehört zum getauschten Gerät");
  // Ein Fachboden hat nichts umzustecken.
  assert.deepEqual(labels(ui, s, { ...s.srv, library_model: "generic-fachboden-1u-400" }, []), []);
  const read = open(s, { canWrite: false });
  assert.deepEqual(labels(read, s, s.sw, []), []);
  assert.deepEqual(labels(read, s, s.sw, [swap()]), ["Umsteckliste (2 von 5 erledigt) …"], "Lesende sehen den Stand");
});

test("Leiste: vorbereitet mit Stand und Umsteckliste; eben getauscht mit Rückweg; fremde Schränke nicht", () => {
  const ui = open(sample());
  const bar = (swaps, just, racks = [1]) => ui.run("rackSwaps = __s; rackSwapJust = __j; rackSwapBarHtml(__r)", { __s: swaps, __j: just, __r: racks });
  const plan = bar([swap()], null);
  assert.match(plan, /Tausch vorbereitet:<\/strong> „Switch links“ gegen „Aruba“ <span class="muted">· 2 von 5 umgesteckt/);
  assert.match(plan, /href="#\/schrank\/1\?umstecken=7">Umsteckliste</);
  assert.equal(bar([swap()], null, [2]), "");
  const done = swap({ status: "fertig", can_undo: true });
  assert.equal(bar([done], null), "", "später steht der Tausch nur noch im Menü des Geräts");
  assert.match(bar([done], 7), /Getauscht:.*noch 3 Kabel umzustecken.*data-swap-undo="7">Zurücknehmen.*data-swap-hide/s);
  assert.match(bar([{ ...done, steps_done: 4 }], 7), /noch ein Kabel umzustecken/);
  assert.match(bar([{ ...done, steps_done: 5 }], 7), /alles umgesteckt/);
  assert.doesNotMatch(bar([{ ...done, steps: 0, steps_done: 0 }], 7), /Umsteckliste|umgesteckt/);
  ui.run("can = () => false");
  assert.doesNotMatch(bar([done], 7), /data-swap-undo/);
});

test("Umsteckliste: alter → neuer Anschluss, Gegenstelle, Merkmale; abgehakt mit Person; nicht übernommen heißt abziehen", () => {
  const ui = open(sample());
  ui.run("meState.user = 'moritz@firma.test'");
  const row = (m) => ui.run("swapStepHtml(__m)", { __m: { port_id: 3, to: 9, from: "Port 7", dest: "Port 9", peer: "PF, Port 7", peer_rack: "Etage", rear: "", facts: "Blau · 1 m", ...m } });
  assert.match(row({}), /swap-way">Port 7 → Port 9</);
  assert.match(row({}), /zu PF, Port 7 \(Schrank Etage\) · Blau · 1 m/);
  assert.doesNotMatch(row({}), /checked/);
  assert.match(row({ to: null, dest: "" }), /swap-way">Port 7 abziehen</);
  assert.match(row({ peer: "", rear: "Dose 2.01, Büro", facts: "" }), /hinten: Dose 2\.01, Büro/);
  assert.match(row({ done_at: "2026-12-24T09:05:00Z", done_by: "anna@firma.test" }), /is-done.*checked.*✓ anna, 24\.12\./s);
  assert.match(row({ done_at: "2026-12-24T09:05:00Z", done_by: "moritz@firma.test" }), /✓ du, /);
  const read = open(sample(), { canWrite: false });
  assert.match(read.run("swapStepHtml(__m)", { __m: { port_id: 3, to: 9, from: "a", dest: "b" } }), /disabled/);
});

test("Auswahl: Geräte, die schon im Schrank stecken, stehen nach dem Inventar und sagen, wo sie stecken", () => {
  const sources = {
    inventory: [{ id: 1, name: "SW-Reserve", geraetetyp: "Switch", ip_adresse: "" }], templates: [],
    mounted: [{ id: 9, name: "SW-Parallel", type: "switch", position_u: 8, free: 20 }, { id: 10, name: "SRV", type: "server", position_u: 9, free: 2 }],
  };
  const hits = Q.candidates(sources, "", 10, { category: "switch" });
  assert.deepEqual(hits.map((h) => [h.kind, h.name]), [["inventory", "SW-Reserve"], ["mounted", "SW-Parallel"]]);
  assert.equal(hits[1].sub, "Steckt schon in diesem Schrank · Switch · HE 8 · 20 freie Anschlüsse");
  assert.deepEqual(Q.candidates({ inventory: [], templates: [] }, ""), [], "beim Einbauen gibt es diese Einträge nicht");
});
