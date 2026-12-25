// Patchen (2026-12-21): Verträglichkeit, Prüfung, Länge schätzen, Reihe patchen, Dosen-Reihe, Weg über mehrere
// Patchfelder, Patchliste und Beschriftung. Reines Modell (public/racks-patch.js), ohne DOM und Datenbank.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("./public/racks-patch");
const M = require("./public/racks-model");

const port = (id, nr, kind = "rj45") => ({ id, port_number: nr, kind, label: "" });
const dev = (id, name, type, rackId, ports) => ({ id, name, type, rack_id: rackId, library_model: null, ports });

test("Verträglichkeit: gleiche Art passt, Strom nur mit Strom, RJ45↔SFP als Warnung, Patchfeld leitet Kupfer durch", () => {
  assert.equal(P.compat({ kind: "rj45" }, { kind: "rj45" }).level, "ok");
  assert.equal(P.compat({ kind: "power" }, { kind: "rj45" }).level, "error");
  assert.equal(P.compat({ kind: "rj45" }, { kind: "power" }).level, "error");
  assert.equal(P.compat({ kind: "power" }, { kind: "power" }).level, "ok");
  const w = P.compat({ kind: "rj45" }, { kind: "sfp" });
  assert.equal(w.level, "warn");
  assert.match(w.text, /SFP/);
  assert.equal(P.compat({ kind: "sfp" }, { kind: "fiber" }).level, "ok");
  assert.equal(P.compat({ kind: "rj45" }, { kind: "tae" }).level, "warn");
  assert.equal(P.compat({ kind: "rj45", patch: true }, { kind: "tae" }).level, "ok");
  assert.equal(P.compat({ kind: "dsl" }, { kind: "rj45", patch: true }).level, "ok");
  // Nicht genannt: Warnung statt Verbot.
  assert.equal(P.compat({ kind: "usb" }, { kind: "rj45" }).level, "warn");
  assert.equal(P.compat({ kind: "" }, { kind: undefined }).level, "ok");
});

test("Prüfung eines Kabels: belegt, gleiches Gerät, gleicher Port, anderer Kunde lehnen ab", () => {
  const a = { portId: 1, deviceId: 10, kind: "rj45", customerId: 5, busy: "" };
  const b = { portId: 2, deviceId: 11, kind: "rj45", customerId: 5, busy: "" };
  assert.deepEqual(P.checkConnect(a, b), { errors: [], warnings: [] });
  assert.match(P.checkConnect(a, { ...b, deviceId: 10 }).errors[0], /selben Gerät/);
  assert.match(P.checkConnect(a, { ...a }).errors[0], /sich selbst/);
  assert.match(P.checkConnect(a, { ...b, customerId: 6 }).errors.join(" "), /Kunden/);
  assert.deepEqual(P.checkConnect(a, { ...b, busy: "Port 2 ist schon belegt." }).errors, ["Port 2 ist schon belegt."]);
  const sfp = P.checkConnect(a, { ...b, kind: "sfp" });
  assert.equal(sfp.errors.length, 0);
  assert.equal(sfp.warnings.length, 1);
  assert.equal(P.checkConnect(a, { ...b, kind: "power" }).errors.length, 1);
});

test("Vorgaben: unbekannte Farbe wird abgelehnt", () => {
  assert.deepEqual(P.cableDefaultsFrom({ cable_color: "gelb", cable_type: "Cat6a" }), { cable_color: "gelb", cable_type: "Cat6a" });
  assert.ok(P.cableDefaultsFrom({ cable_color: "lila-blau" }).error);
  assert.deepEqual(P.cableDefaultsFrom({}), { cable_color: "", cable_type: "" });
  assert.equal(P.colorLabel("gruen"), "Grün");
});

test("Länge schätzen: Schrank, Vorder-/Rückseite, Raum, unbekannt", () => {
  const base = { rackId: 1, u: 2, x: 0.2, side: "front", rackHeightU: 42, rackDepthMm: 800, room: null };
  // 1 HE Abstand, gleiche Seite: kurz → 50 cm
  assert.equal(P.estimateLengthCm(base, { ...base, u: 3, x: 0.25 }), 50);
  // Weiter auseinander, quer: aufgerundet auf Standardlänge
  assert.ok(P.STANDARD_LENGTHS_CM.includes(P.estimateLengthCm(base, { ...base, u: 20, x: 0.9 })));
  // Gegenseite: Tiefe kommt dazu
  assert.ok(P.estimateLengthCm(base, { ...base, side: "rear" }) > P.estimateLengthCm(base, { ...base }));
  // Nachbarschrank im Raum
  const r1 = { ...base, room: { id: 7, row: 1, pos: 1 } };
  const r2 = { ...base, rackId: 2, room: { id: 7, row: 1, pos: 2 } };
  const near = P.estimateLengthCm(r1, r2);
  const far = P.estimateLengthCm(r1, { ...r2, room: { id: 7, row: 2, pos: 4 } });
  assert.ok(near >= 100 && far > near);
  // Anderer Raum / ohne Raum: keine Schätzung
  assert.equal(P.estimateLengthCm(r1, { ...r2, room: { id: 8, row: 1, pos: 1 } }), null);
  assert.equal(P.estimateLengthCm({ ...base }, { ...base, rackId: 3 }), null);
  assert.equal(P.roundUpLength(5100), 5500);
});

test("Reihe patchen: Paare der Reihe nach, Schrittweite, Konflikte vorher, Ports gehen aus", () => {
  const pf = Array.from({ length: 24 }, (_, i) => port(100 + i, i + 1));
  const sw = Array.from({ length: 24 }, (_, i) => port(200 + i, i + 1));
  const info = (p) => ({ kind: p.kind, deviceId: p.id < 200 ? 1 : 2, patch: p.id < 200 });
  const busy = new Set([205]);
  const plan = P.rowPlan(
    { fromPorts: pf, toPorts: sw, fromStart: 100, toStart: 200, count: 12, fromStep: 1, toStep: 2 },
    { busyText: (id) => (busy.has(id) ? `Port ${id} belegt` : ""), info }
  );
  assert.equal(plan.pairs.length, 12);
  assert.deepEqual(plan.pairs.slice(0, 3).map((x) => [x.a.port_number, x.b.port_number]), [[1, 1], [2, 3], [3, 5]]);
  assert.equal(plan.pairs.filter((x) => x.errors.length).length, 0);
  assert.equal(plan.short, "");
  const plan2 = P.rowPlan(
    { fromPorts: pf, toPorts: sw, fromStart: 100, toStart: 200, count: 24, toStep: 1 },
    { busyText: (id) => (busy.has(id) ? `Port ${id} belegt` : ""), info }
  );
  assert.deepEqual(plan2.pairs.filter((x) => x.errors.length).map((x) => x.index), [6]);
  // Zu viele: am Switch gehen die Ports aus (Schrittweite 2 ab 13 → 13,15,…,23 = 6)
  const plan3 = P.rowPlan({ fromPorts: pf, toPorts: sw, fromStart: 100, toStart: 212, count: 10, toStep: 2 }, { busyText: () => "", info });
  assert.equal(plan3.pairs.length, 6);
  assert.match(plan3.short, /zweiten Gerät/);
});

test("Dosen: Reihe fortlaufend mit Nullen, Feldprüfung", () => {
  assert.deepEqual(P.outletSeries("2.01", 3), ["2.01", "2.02", "2.03"]);
  assert.deepEqual(P.outletSeries("2.09", 2), ["2.09", "2.10"]);
  assert.deepEqual(P.outletSeries("A-9b", 2), ["A-9b", "A-10b"]);
  assert.deepEqual(P.outletSeries("Flur", 2), ["Flur-1", "Flur-2"]);
  assert.ok(P.outletFieldsFrom({ label: "" }).error);
  assert.ok(P.outletFieldsFrom({ label: "x".repeat(41) }).error);
  assert.ok(P.outletFieldsFrom({ label: "1", location_id: "abc" }).error);
  assert.deepEqual(P.outletFieldsFrom({ label: " 2.14 ", room: "Büro 2", location_id: "3" }), { label: "2.14", room: "Büro 2", location_id: 3, note: "" });
});

// Kleiner Kunde: Dose 2.14 → PF1/14 (hinten) ; PF1/14 vorn → PF2/3 vorn (Rangierung); PF2/3 hinten → Strecke → PF3/3 hinten;
// PF3/3 vorn → SW1/7. Zweiter Schrank für PF3 und SW1.
function sample() {
  const pf1 = dev(1, "PF1", "patchpanel", 10, [port(114, 14)]);
  const pf2 = dev(2, "PF2", "patchpanel", 10, [port(203, 3)]);
  const pf3 = dev(3, "PF3", "patchpanel", 20, [port(303, 3)]);
  const sw1 = dev(4, "SW1", "switch", 20, [port(407, 7), port(408, 8)]);
  const srv = dev(5, "SRV", "server", 20, [port(501, 1)]);
  return {
    racks: [{ id: 10, name: "Etage 2" }, { id: 20, name: "Server" }],
    devices: [pf1, pf2, pf3, sw1, srv],
    connections: [
      { id: 900, port_a_id: 114, port_b_id: 203, purpose: "daten", cable_color: "gelb", length_cm: 50 },
      { id: 901, port_a_id: 407, port_b_id: 303, purpose: "", cable_color: "", length_cm: 150 },
      { id: 902, port_a_id: 408, port_b_id: 501, purpose: "uplink" },
    ],
    outlets: [
      { id: 1, port_id: 114, label: "2.14", room: "Büro 2", location_name: "", peer_port_id: null },
      { id: 2, port_id: 203, label: "", room: "", peer_port_id: 303 },
      { id: 3, port_id: 303, label: "", room: "", peer_port_id: 203 },
    ],
  };
}

test("Weg über mehrere Patchfelder: von jedem Port aus derselbe Weg, Dose vorn", () => {
  const g = P.buildGraph(sample());
  const expect = "Dose 2.14 (Büro 2) → PF1/14 → PF2/3 → [Server] PF3/3 → SW1/7";
  for (const start of [114, 203, 303, 407]) {
    const path = P.tracePath(g, start);
    assert.equal(P.pathText(g, path), expect, `Start ${start}`);
    assert.deepEqual([...path.connIds].sort(), [900, 901]);
    assert.deepEqual(path.outletPortIds, [114]);
    assert.equal(path.crossesPatch, true);
  }
  // Direktes Kabel ohne Patchfeld: zwei Enden, kein Weg durch Patchfelder.
  const direct = P.tracePath(g, 408);
  assert.equal(direct.hops.length, 2);
  assert.equal(direct.crossesPatch, false);
  // Unbekannter Port: leer
  assert.deepEqual(P.tracePath(g, 999).hops, []);
});

test("Weg: Kreis über eine Strecke bricht ab statt endlos zu laufen", () => {
  const d = sample();
  d.connections.push({ id: 903, port_a_id: 114, port_b_id: 303 }); // unsinnig, aber möglich: Kreis
  d.connections = d.connections.filter((c) => c.id !== 900);
  const g = P.buildGraph(d);
  const path = P.tracePath(g, 114);
  assert.ok(path.hops.length <= 6);
});

test("Patchliste: eine Zeile je Weg, sortierbar nach Patchfeld oder Switch; Beschriftung beider Enden", () => {
  const g = P.buildGraph(sample());
  const rows = P.patchRows(g, [10, 20], "patchfeld");
  assert.equal(rows.length, 2);
  const viaPanel = rows.find((r) => r.panel);
  assert.equal(viaPanel.outletLabel, "2.14");
  assert.equal(viaPanel.panel.text, "PF1/14");
  assert.equal(viaPanel.active.text, "SW1/7");
  const bySwitch = P.patchRows(g, [10, 20], "switch");
  assert.deepEqual(bySwitch.map((r) => r.active.text), ["SRV/1", "SW1/7"]);
  // nur Schrank 10: der Weg durch PF1 erscheint trotzdem ganz
  assert.equal(P.patchRows(g, [10]).length, 1);
  const labels = P.labelRows(g, [900]);
  assert.equal(labels[0].endA.here, "PF1/14");
  assert.equal(labels[0].endA.there, "PF2/3");
  assert.equal(labels[0].endB.there, "PF1/14");
  assert.equal(labels[0].extra, "Gelb · 50 cm");
});

test("CSV-Zelle: Anführungszeichen verdoppelt, Formel-Anfang entschärft", () => {
  assert.equal(P.csvCell('a"b'), '"a""b"');
  assert.equal(P.csvCell("=SUMME(1)"), `"'=SUMME(1)"`);
  assert.equal(P.csvCell(null), '""');
});

test("Kabelnummern: Format, die nächste, Reihenfolge beim Nummerieren und in Listen", () => {
  assert.deepEqual(P.cableNoFrom("  K  12 "), { value: "K 12" });
  assert.ok(P.cableNoFrom("1".repeat(21)).error);
  assert.deepEqual(["101", "K-009", "7a", "ohne", "9".repeat(20)].map(P.nextCableNo), ["102", "K-010", "8a", "", ""]);
  // Längere Zahlen, als JavaScript genau kann: sie zählen trotzdem um eins weiter.
  assert.equal(P.nextCableNo("1234567890123456789"), "1234567890123456790");
  assert.deepEqual(P.inNumberOrder([{ cable_no: "" }, { cable_no: "10" }, { cable_no: "9" }]).map((c) => c.cable_no), ["9", "10", ""]);
  // In Meldungen: nur was wirklich hintereinander liegt, steht als „von bis“.
  assert.equal(P.cableNoRanges(["133", "9001", "", "132"]), "132 bis 133, 9001");
  assert.equal(P.cableNoRanges(["K-009", "K-010", "K-012"]), "K-009 bis K-010, K-012");
  assert.equal(P.cableNoRanges(["1", "3", "5", "7"]), "1, 3, 5 …");
  assert.equal(P.cableNoRanges(["", null]), "");
  const plain = [{ cable_no: "" }, { cable_no: "" }];
  assert.equal(P.inNumberOrder(plain), plain);
  const g = P.buildGraph({
    racks: [{ id: 1, name: "Verteiler 10" }, { id: 2, name: "Verteiler 2" }],
    devices: [
      { ...dev(12, "SW", "switch", 1, [port(5, 1), port(6, 2)]), position_u: 2 }, { ...dev(11, "PF", "patchpanel", 1, [port(3, 1), port(4, 2)]), position_u: 1 },
      { ...dev(21, "X", "switch", 2, [port(1, 1), port(2, 2), port(7, 3), port(8, 4)]), position_u: 1 },
    ],
    connections: [
      { id: 90, port_a_id: 5, port_b_id: 4 }, { id: 91, port_a_id: 3, port_b_id: 6 }, { id: 92, port_a_id: 1, port_b_id: 2 }, { id: 93, port_a_id: 7, port_b_id: null, end_name: "PC" }, { id: 94, port_a_id: 8, port_b_id: null, end_name: "Drucker", cable_no: "5" },
    ],
  });
  assert.deepEqual(P.numberingOrder(g), [92, 93, 91, 90]);
});

test("Weg als Folge von Stationen: Dose, Patchfeld, Gerät; dazwischen das Kabel oder „fest verlegt“", () => {
  const g = P.buildGraph({
    racks: [{ id: 1, name: "V" }], devices: [dev(1, "PF1", "patchpanel", 1, [port(11, 14)]), dev(2, "SW1", "switch", 1, [port(21, 3), port(22, 4)])],
    connections: [{ id: 5, port_a_id: 21, port_b_id: 11, cable_no: "107" }, { id: 6, port_a_id: 22, port_b_id: null, end_name: "PC", end_room: "Büro" }], outlets: [{ id: 1, port_id: 11, label: "2.14", room: "Büro 2" }],
  });
  const way = P.wayOf(g, P.tracePath(g, 21));
  assert.deepEqual(way.map((x) => (x.type === "leg" ? (x.conn ? x.conn.id : "fest") : `${x.kind}:${x.portId}`)), ["dose:null", "fest", "panel:11", 5, "device:21"]);
  assert.deepEqual(P.wayOf(g, P.tracePath(g, 22)).map((x) => (x.type === "leg" ? x.conn.id : x.kind)), ["outside", 6, "device"]);
  assert.deepEqual(P.wayOf(g, P.tracePath(g, 999)), []);
});

test("Geplantes: der Graph von heute kennt es nicht; freie Anschlüsse zählen es nicht mit; der Weg sagt es dazu", () => {
  const data = {
    racks: [{ id: 1, name: "V" }],
    devices: [
      dev(1, "PF1", "patchpanel", 1, [port(11, 1), port(12, 2), { ...port(13, 3), mark: "reserviert" }]),
      dev(2, "SW1", "switch", 1, [port(21, 1), port(22, 2), port(23, 3, "sfp"), port(24, 4, "power")]),
      { ...dev(3, "SW neu", "switch", 1, [port(31, 1)]), planned: true },
    ],
    connections: [{ id: 5, port_a_id: 11, port_b_id: 31, planned: true }, { id: 6, port_a_id: 12, port_b_id: 21 }], outlets: [{ id: 1, port_id: 11, label: "1" }],
  };
  const g = P.buildGraph(data);
  const now = P.installed(g);
  assert.deepEqual([[...now.devices.keys()], [...now.conns.keys()], now.outletByPort.has(11)], [[1, 2], [6], true]);
  assert.equal(P.installed(now), now);
  assert.equal(P.pathText(g, P.tracePath(g, 31)), "Dose 1 → PF1/1 → SW neu/1 (geplant)");
  assert.equal(P.pathText(now, P.tracePath(now, 11)), "Dose 1 → PF1/1");
  assert.deepEqual(P.openCounts(g, [1]), { panel: 0, switch: 1, sfp: 1 });
  assert.equal(P.openCountsText(P.openCounts(g, [1])), "0 am Patchfeld, 1 am Switch, 1 SFP");
  assert.equal(P.openCountsText(P.openCounts(g, [2])), "");
  assert.deepEqual([M.usedUnits([{ position_u: 1, height_u: 2 }, { position_u: 2, height_u: 2, planned: true }]), M.plannedUnits([{ position_u: 1, height_u: 2 }, { position_u: 2, height_u: 2, planned: true }])], [2, 1]);
  const power = M.powerSummary([{ id: 1, power_w: 100, ports: [] }, { id: 2, power_w: 50, planned: true, ports: [] }], []);
  assert.deepEqual([power.totalW, power.devices, power.plannedW], [100, 1, 50]);
});

test("Weg über mehrere Kabel: es steht dabei, welches noch fehlt", () => {
  const { net } = require("./test/rack-net.js");
  const n = net({ devices: { SW1: ["switch", 4], PF1: ["patchpanel", 4], PF2: ["patchpanel", 4], SW2: ["switch", 4] }, cables: ["SW1:1-PF1:1", "PF2:1-SW2:1"], trunks: ["PF1:1-PF2:1"] });
  const text = () => P.pathText(n.g, P.tracePath(n.g, n.port("PF1:1")));
  const whole = text();
  assert.match(whole, /^SW1\/1 → PF1\/1 → PF2\/1 → SW2\/1$|^SW2\/1 → PF2\/1 → PF1\/1 → SW1\/1$/);
  n.g.conns.get(2).planned = true;
  assert.equal(text().replace(" – geplant → ", " → "), whole);
  assert.match(text(), /PF2\/1 – geplant → SW2\/1|SW2\/1 – geplant → PF2\/1/);
  n.g.conns.get(1).planned = true;
  assert.equal(text(), `${whole} (geplant)`);
});

test("Kabelliste als CSV: Nummer vorn, geplant steht dabei, sortiert nach Nummer", () => {
  const row = (more) => ({ rack_a_name: "V", device_a_name: "PF1", port_a_kind: "rj45", port_a_number: 1, port_a_ordinal: 1, port_a_label: "", rack_b_name: "V", device_b_name: "SW1", port_b_kind: "rj45", port_b_number: 2, port_b_ordinal: 2, port_b_label: "", port_b_id: 9, vlan: 10, trunk: false, cable_type: "Cat6a", cable_color: "blau", length_cm: 150, note: "", purpose: "", ...more });
  const csv = P.cableListCsv([row({ cable_no: "10", planned: true }), row({ cable_no: "9", port_b_id: null, end_name: "PC", end_room: "Büro" })]);
  const [head, first, second] = csv.slice(1).split("\r\n");
  assert.ok(csv.startsWith("\ufeff"));
  assert.match(head, /^"Nummer";"Schrank A";/);
  assert.equal(first, '"9";"V";"PF1";"Port 1";"";"außerhalb";"PC";"";"Büro";"Daten";"10";"";"Cat6a";"Blau";"1,5 m";"gesteckt";""');
  assert.match(second, /^"10";.*"geplant";""$/);
});
