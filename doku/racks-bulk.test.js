// Viele Kabel auf einmal (2026-12-22): Liste lesen, Namen auflösen, prüfen, schnelle Reihe. Reines Modell
// (public/racks-bulk.js), ohne DOM und Datenbank.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("./public/racks-patch");
const B = require("./public/racks-bulk");

const port = (id, nr, kind = "rj45", label = "") => ({ id, port_number: nr, kind, label });
const dev = (id, name, type, rackId, ports) => ({ id, name, type, rack_id: rackId, library_model: null, ports });
const series = (base, n, kind) => Array.from({ length: n }, (_, i) => port(base + i + 1, i + 1, kind));

function graph(connections = []) {
  return P.buildGraph({
    racks: [{ id: 1, name: "Schrank Links" }, { id: 2, name: "Schrank Rechts" }],
    devices: [
      dev(10, "Patchfeld A", "patchpanel", 1, series(100, 24)),
      dev(11, "Switch 1", "switch", 1, [...series(200, 24), port(225, 25, "sfp"), port(226, 26, "sfp"), port(227, 27, "power")]),
      dev(12, "Switch 1", "switch", 2, series(300, 8)),
      dev(13, "USV", "ups", 2, [port(401, 1, "power"), port(402, 2, "power")]),
      dev(14, "Ablage", "shelf", 2, []),
    ],
    connections,
  });
}

test("CSV: Trennzeichen erkennen, Anführungszeichen, leere Zeilen, BOM", () => {
  assert.equal(B.detectDelimiter("a;b,c"), ";");
  assert.equal(B.detectDelimiter("a\tb,c"), "\t");
  assert.equal(B.detectDelimiter('"a;b",c'), ",");
  const rows = B.parseCsv('\ufeffA;"B;1";C\r\n\r\n"x ""y""";2;\n  \nq;"mehr\nzeilig";z');
  assert.deepEqual(rows.map((r) => r.cells), [["A", "B;1", "C"], ['x "y"', "2", ""], ["q", "mehr\nzeilig", "z"]]);
  assert.deepEqual(rows.map((r) => r.line), [1, 3, 5]);
});

test("Liste: Kopfzeile in beliebiger Reihenfolge, ohne Kopfzeile vier oder sechs Spalten, zu wenig Spalten lehnt ab", () => {
  const t = B.readTable("Nach Port;Nach Gerät;Von Port;Von Gerät;Länge (m);Farbe\n3;Switch 1;1;Patchfeld A;2;Blau");
  assert.equal(t.error, "");
  assert.equal(t.header, true);
  assert.deepEqual({ ...t.rows[0] }, { line: 2, fromRack: "", fromDev: "Patchfeld A", fromPort: "1", toRack: "", toDev: "Switch 1", toPort: "3", purpose: "", color: "Blau", type: "", lengthM: "2", lengthCm: "", length: "", vlan: "", note: "", no: "" });
  const four = B.readTable("Patchfeld A,1,Switch 1,1\nPatchfeld A,2,Switch 1,2");
  assert.equal(four.header, false);
  assert.equal(four.rows.length, 2);
  assert.equal(four.rows[1].toPort, "2");
  const six = B.readTable("Schrank Links\tPatchfeld A\t1\tSchrank Rechts\tSwitch 1\t1\tUplink");
  assert.equal(six.rows[0].toRack, "Schrank Rechts");
  assert.equal(six.rows[0].purpose, "Uplink");
  assert.match(B.readTable("a;b;c").error, /mindestens vier Spalten/);
  assert.equal(B.readTable("").rows.length, 0);
  const many = ["Von Gerät;Von Port;Nach Gerät;Nach Port", ...Array.from({ length: B.MAX_ROWS + 1 }, () => "a;1;b;1")].join("\n");
  assert.match(B.readTable(many).error, /Höchstens/);
});

test("Werte: Länge mit und ohne Einheit, Zweck, Farbe, VLAN", () => {
  assert.equal(B.parseLength("2 m").value, 200);
  assert.equal(B.parseLength("2,5m").value, 250);
  assert.equal(B.parseLength("150 cm").value, 150);
  assert.equal(B.parseLength("3").value, 300);
  assert.equal(B.parseLength("0.5").value, 50);
  assert.equal(B.parseLength("200").value, 200);
  assert.equal(B.parseLength("200", "m").value, 20000);
  assert.equal(B.parseLength("").value, null);
  assert.match(B.parseLength("lang").error, /nicht lesbar/);
  assert.match(B.parseLength("0").error, /größer als null/);
  assert.equal(B.parsePurpose("uplink").value, "uplink");
  assert.equal(B.parsePurpose("Strom A").value, "strom_a");
  assert.equal(B.parsePurpose("").value, null);
  assert.match(B.parsePurpose("Quatsch").error, /unbekannt/);
  assert.equal(B.parseColor("Grün").value, "gruen");
  assert.equal(B.parseColor("GRUEN").value, "gruen");
  assert.match(B.parseColor("kariert").error, /unbekannt/);
  assert.equal(B.parseVlan("20").value, 20);
  assert.match(B.parseVlan("5000").error, /1 und 4094/);
});

test("Namen: Gerät ohne Rücksicht auf Schreibweise, doppelter Name braucht den Schrank, Geräte ohne Anschlüsse zählen nicht", () => {
  const g = graph();
  assert.equal(B.findDevice(g, " patchfeld a ").device.id, 10);
  assert.match(B.findDevice(g, "Switch 1").error, /mehrfach .*Schrank Links, Schrank Rechts.*Schrank angeben/);
  assert.equal(B.findDevice(g, "Switch 1", "schrank rechts").device.id, 12);
  assert.match(B.findDevice(g, "Patchfeld A", "Schrank Rechts").error, /nicht im Schrank/);
  assert.match(B.findDevice(g, "Gibtsnicht").error, /nicht gefunden/);
  assert.match(B.findDevice(g, "Ablage").error, /nicht gefunden/);
  assert.match(B.findDevice(g, "").error, /fehlt/);
});

test("Anschluss: Nummer, „Port 3“, SFP nach Namen, Strom nach Namen, unbekannt lehnt ab", () => {
  const g = graph();
  const sw = g.devices.get(11);
  assert.equal(B.findPort(sw, "3").port.id, 203);
  assert.equal(B.findPort(sw, "Port 3").port.id, 203);
  assert.equal(B.findPort(sw, "sfp 2").port.id, 226);
  assert.equal(B.findPort(sw, "SFP1").port.id, 225);
  assert.equal(B.findPort(g.devices.get(13), "2").port.id, 402);
  assert.match(B.findPort(sw, "99").error, /gibt es an „Switch 1“ nicht/);
  assert.match(B.findPort(sw, "").error, /fehlt/);
});

test("Liste prüfen: passt, belegt, doppelt in der Liste, steckt schon, Strom an Daten, Vorgaben und Länge", () => {
  const g = graph([{ id: 900, port_a_id: 105, port_b_id: 205 }, { id: 901, port_a_id: 106, port_b_id: 301 }]);
  const text = [
    "Von Schrank;Von Gerät;Von Port;Nach Schrank;Nach Gerät;Nach Port;Zweck;Farbe;Kabelart;Länge;VLAN;Notiz",
    ";Patchfeld A;1;Schrank Links;Switch 1;1;;;;;;",
    ";Patchfeld A;2;Schrank Links;Switch 1;2;Uplink;Gelb;Cat7;1,5 m;20;wichtig",
    ";Patchfeld A;5;Schrank Links;Switch 1;5;;;;;;",
    ";Patchfeld A;6;Schrank Links;Switch 1;6;;;;;;",
    ";Patchfeld A;7;Schrank Links;Switch 1;1;;;;;;",
    ";Patchfeld A;8;;Switch 1;8;;;;;;",
    ";Patchfeld A;9;Schrank Rechts;USV;1;;;;;;",
    ";Patchfeld A;10;Schrank Links;Switch 1;SFP 1;;;;;;",
    ";Patchfeld A;11;Schrank Links;Switch 1;11;Strom A;;;;;",
  ].join("\n");
  const table = B.readTable(text);
  const rows = B.resolveRows(g, table.rows, { defaults: { purpose: "daten", cable_color: "blau", cable_type: "Cat6a" }, estimate: () => 100 });
  assert.deepEqual(rows[0].op, { op: "connect", port_a_id: 101, port_b_id: 201, purpose: "", cable_color: "blau", cable_type: "Cat6a", length_cm: 100 });
  assert.deepEqual(rows[1].op, { op: "connect", port_a_id: 102, port_b_id: 202, purpose: "uplink", cable_color: "gelb", cable_type: "Cat7", length_cm: 150, vlan: 20, note: "wichtig" });
  assert.equal(rows[2].exists, true);
  assert.equal(rows[2].op, null);
  assert.match(rows[3].errors.join(" "), /Patchfeld A, .*6.* ist schon belegt \(→ Schrank Rechts › Switch 1/);
  assert.match(rows[4].errors.join(" "), /kommt schon in Zeile 2 vor/);
  assert.match(rows[5].errors.join(" "), /mehrfach/);
  assert.match(rows[6].errors.join(" "), /Strom lässt sich nur mit Strom verbinden/);
  assert.ok(rows[7].op);
  assert.match(rows[7].warnings.join(" "), /SFP/);
  assert.match(rows[8].errors.join(" "), /Strom A\/B gibt es nur zwischen zwei Stromanschlüssen/);
  assert.deepEqual(B.summary(rows), { total: 9, ok: 3, warn: 1, bad: 5, exists: 1 });
  assert.equal(rows[0].aText, "Schrank Links › Patchfeld A, Port 1");
});

test("Stromkabel: Zweck wird Strom A, keine Kabelart; ausdrücklich „Daten“ an Strom lehnt ab", () => {
  const g = graph();
  const [ok, bad] = B.checkItems(g, [{ a: 227, b: 401 }, { a: 227, b: 402, fields: { purpose: "daten" } }], { defaults: { purpose: "daten", cable_type: "Cat6a" } });
  assert.equal(ok.op.purpose, "strom_a");
  assert.equal(ok.op.cable_type, "");
  assert.equal(bad.op, null);
  assert.match(bad.errors.join(" "), /kommt schon in Nr\. 1 vor|Stromkabel/);
});

test("Schnell klicken: nächster freier, der Reihe nach auffüllen überspringt belegte und vorgemerkte", () => {
  const g = graph([{ id: 900, port_a_id: 102, port_b_id: 303 }]);
  const a = g.devices.get(10);
  const b = g.devices.get(11);
  const staged = new Set([203]);
  const taken = (id) => g.connByPort.has(id) || staged.has(id);
  assert.equal(B.nextFree(a, null, taken), 101);
  assert.equal(B.nextFree(a, 101, taken), 103);
  assert.equal(B.nextFree(a, 124, taken), null);
  assert.deepEqual(B.dataPorts(b).map((p) => p.id).slice(-2), [225, 226]);
  const pairs = B.fillPairs(a, b, 101, 201, taken, 4);
  assert.deepEqual(pairs, [{ a: 101, b: 201 }, { a: 103, b: 202 }, { a: 104, b: 204 }, { a: 105, b: 205 }]);
  const all = B.fillPairs(a, g.devices.get(12), 101, 301, taken);
  assert.equal(all.length, 7);
  // Die Reihe bleibt bei der Art des ersten Anschlusses: 24 Kupferports füllen nicht in die SFP-Ports weiter.
  const free = () => false;
  const full = B.fillPairs(g.devices.get(11), a, 221, 101, free);
  assert.deepEqual(full.map((p) => p.a), [221, 222, 223, 224]);
  assert.equal(B.nextFree(b, 224, free, "rj45"), null);
  assert.equal(B.nextFree(b, 224, free, "sfp"), 225);
  assert.equal(B.nextFree(b, 224, free), 225);
  assert.equal(B.kindOfPort(b, 225), "sfp");
  assert.ok(B.checkItems(g, all).every((x) => x.op));
});

test("Vorlage: Kopfzeile und Beispielzeilen aus dem Bestand; die Vorlage liest sich fehlerfrei wieder ein", () => {
  const g = graph();
  const csv = B.templateCsv(g);
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /"Von Schrank";"Von Gerät";"Von Port";"Nach Schrank";"Nach Gerät";"Nach Port"/);
  const rows = B.resolveRows(g, B.readTable(csv).rows, { defaults: { purpose: "daten" } });
  assert.deepEqual(B.summary(rows), { total: 3, ok: 3, warn: 0, bad: 0, exists: 0 });
  assert.deepEqual(B.deviceRows(g).map((r) => `${r.rack}/${r.name}/${r.free}`), ["Schrank Links/Patchfeld A/24", "Schrank Links/Switch 1/26", "Schrank Rechts/Switch 1/8", "Schrank Rechts/USV/0"]);
});

test("Einbindung: Skripte in der richtigen Reihenfolge, Knopf im Patch-Modus und in den Menüs", () => {
  const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
  const html = pub("index.html");
  const at = (f) => html.indexOf(`/${f}?v=__BUILD__`);
  assert.ok(at("racks-patch-ui.js") < at("racks-bulk.js") && at("racks-bulk.js") < at("racks-bulk-ui.js"));
  assert.match(pub("racks-patch-ui.js"), /data-patch-bulk/);
  for (const [f, id] of [["app-racks.js", "rack-bulk-btn"], ["racks-room-ui.js", "room-bulk-btn"], ["racks-pair-ui.js", "pair-bulk-btn"]]) {
    assert.equal(pub(f).split(id).length - 1, 2, f);
  }
});

test("Kabelnummern: eigene Spalte, doppelte in der Liste und schon vergebene lehnen ab, „Nr.“ ist nur die laufende Zeile", () => {
  const port = (id, nr) => ({ id, port_number: nr, kind: "rj45", label: "" });
  const g = P.buildGraph({
    racks: [{ id: 1, name: "V" }],
    devices: [
      { id: 1, name: "PF", type: "patchpanel", rack_id: 1, ports: [port(11, 1), port(12, 2), port(13, 3), port(14, 4)] }, { id: 2, name: "SW", type: "switch", rack_id: 1, ports: [port(21, 1), port(22, 2), port(23, 3), port(24, 4)] },
    ],
    connections: [{ id: 5, port_a_id: 14, port_b_id: 24, cable_no: "K-1" }],
  });
  const read = (text) => B.resolveRows(g, B.readTable(text).rows, {});
  const rows = read("Nr.;Von Gerät;Von Port;Nach Gerät;Nach Port;Kabelnummer\n1;PF;1;SW;1;K-7\n2;PF;2;SW;2;k-7\n3;PF;3;SW;3;k-1");
  assert.equal(rows[0].op.cable_no, "K-7");
  assert.deepEqual([rows[1].errors, rows[2].errors], [["Die Kabelnummer k-7 gibt es schon in Zeile 2."], ["Die Kabelnummer k-1 gibt es schon an einem anderen Kabel."]]);
  assert.equal(read("Nr.;Von Gerät;Von Port;Nach Gerät;Nach Port\n1;PF;1;SW;1")[0].op.cable_no, undefined);
  assert.match(read(`Von Gerät;Von Port;Nach Gerät;Nach Port;Kabelnummer\nPF;1;SW;1;${"9".repeat(21)}`)[0].errors[0], /höchstens 20 Zeichen/);
  assert.ok(B.TEMPLATE_HEAD.includes("Kabelnummer"));
});
