// Umwandler des Modellkatalogs (scripts/build-racks-catalog.js): Regeln an kleinen erfundenen und nachgebauten Gerätetypen. Die Sammlung
// selbst braucht der Test nicht.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const B = require("./scripts/build-racks-catalog");
const { CATEGORIES, ID_PATTERN } = require("./public/racks-library");

const many = (n, name, type, more = {}, from = 1) => Array.from({ length: n }, (_, i) => ({ name: name.replace("#", i + from), type, ...more }));
const device = (over) => ({ manufacturer: "Cisco", model: "Catalyst 9200L-24P-4G", slug: "cisco-c9200l-24p-4g", part_number: "C9200L-24P-4G", u_height: 1, is_full_depth: true, ...over });
const row = (folder, d) => {
  const res = B.convert(folder, device(d));
  assert.ok(res.row, res.reason);
  return res.row;
};
const reason = (folder, d) => B.convert(folder, device(d)).reason;

test("Switch: Nummern am Gerät, Verwaltung hinter den Anschlüssen, SFP, Netzteile, Konsole und PoE", () => {
  const r = row("Cisco", {
    interfaces: [
      ...many(24, "GigabitEthernet1/0/#", "1000base-t", { poe_mode: "pse" }), ...many(4, "GigabitEthernet1/1/#", "1000base-x-sfp"),
      { name: "GigabitEthernet0/0", type: "1000base-t", mgmt_only: true }, { name: "StackPort1", type: "cisco-stackwise" },
    ],
    "console-ports": [{ name: "con 0", type: "rj-45" }, { name: "usb", type: "usb-mini-b" }],
    "module-bays": [{ name: "PS-A" }, { name: "PS-B" }, { name: "Fan 1" }],
  });
  assert.deepEqual(
    [r.id, r.vendor, r.name, r.article, r.category, r.height_u, r.poe, r.both],
    ["nb-cisco-c9200l-24p-4g", "Cisco", "Catalyst 9200L-24P-4G", "C9200L-24P-4G", "switch", 1, true, false]
  );
  assert.deepEqual([r.rj45.length, r.rj45[0], r.rj45[23], r.mgmt, r.sfp], [24, "1", "24", ["MGMT"], ["1", "2", "3", "4"]]);
  assert.deepEqual(r.power.map((p) => [p.shape, p.name]), [["c14", "Netzteil 1"], ["c14", "Netzteil 2"]]);
  assert.deepEqual(r.extra.map((x) => x.name), ["Konsole", "Konsole (USB)"]);
});

test("Anschlussnamen: gekürzt wie aufgedruckt, eigene Wörter bleiben, jeder Name nur einmal", () => {
  const nr = (raw) => B.parseName(raw).path;
  assert.deepEqual(nr("GigabitEthernet1/0/7"), [1, 0, 7]);
  assert.deepEqual(nr("Port 9 (PoE+)"), [9]);
  assert.deepEqual(nr("wan1"), []);
  for (const [raw, shown] of [["wan1", "WAN 1"], ["LAN3", "LAN 3"], ["dmz", "DMZ"], ["internal2", "Internal 2"], ["X0", "X0"], ["a", "A"]]) assert.equal(B.pretty(raw), shown, raw);
  const forti = row("Fortinet", {
    manufacturer: "Fortinet", model: "FortiGate 60F", slug: "fortinet-fg-60f", part_number: "FG-60F",
    interfaces: [...many(5, "internal#", "1000base-t", { label: "" }), { name: "a", type: "1000base-t" }, { name: "b", type: "1000base-t" }, { name: "dmz", type: "1000base-t" }, ...many(2, "wan#", "1000base-t")],
  });
  assert.equal(forti.category, "firewall");
  assert.deepEqual(forti.rj45.slice(5), ["A", "B", "DMZ", "WAN 1", "WAN 2"]);
  assert.equal(new Set(forti.rj45).size, 10);
});

test("40G und 100G zählen als SFP; gleiche Nummern bekommen ihre Bauform davor", () => {
  const r = row("Dell", {
    manufacturer: "Dell", model: "PowerSwitch S4148F-ON", slug: "dell-s4148f-on", part_number: "S4148F-ON",
    interfaces: [...many(48, "ethernet 1/1/#", "10gbase-x-sfpp"), ...many(2, "qsfp #", "40gbase-x-qsfpp"), { name: "mgmt 1/1/1", type: "1000base-t", mgmt_only: true }],
  });
  assert.equal(r.sfp.length, 50);
  assert.deepEqual(r.sfp.slice(47), ["48", "QSFP 1", "QSFP 2"]);
  assert.deepEqual([r.rj45, r.mgmt], [[], ["MGMT"]]);
});

test("Zählung ab 0 bleibt bei Switches stehen, beim Server zählt das Gerät ab 1", () => {
  const ex = row("Juniper", {
    manufacturer: "Juniper", model: "EX2300-24T", slug: "juniper-ex2300-24t", part_number: "EX2300-24T",
    // Derselbe SFP-Platz steht bei Juniper je Tempo einmal da: eine Buchse.
    interfaces: [...many(24, "ge-0/0/#", "1000base-t", {}, 0), ...many(4, "ge-0/1/#", "1000base-x-sfp", {}, 0), ...many(4, "xe-0/1/#", "10gbase-x-sfpp", {}, 0)],
  });
  assert.deepEqual([ex.rj45[0], ex.rj45[23], ex.sfp], ["0", "23", ["0", "1", "2", "3"]]);
  const nas = row("QNAP", { manufacturer: "QNAP", model: "TS-453D", slug: "qnap-ts-453d", part_number: "", u_height: 0, interfaces: many(2, "eth#", "2.5gbase-t", {}, 0) });
  assert.deepEqual([nas.category, nas.height_u, nas.rj45], ["nas", 0, ["1", "2"]]);
});

test("Lücke in der Reihe und durcheinander aufgezählte Buchsen werden gerichtet", () => {
  const gap = row("LANCOM", { manufacturer: "LANCOM", model: "GS-3152X", slug: "lancom-gs-3152x", part_number: "", interfaces: many(48, "Port #", "1000base-t").filter((i) => i.name !== "Port 33") });
  assert.deepEqual([gap.rj45.length, gap.rj45[32]], [48, "33"]);
  const er = row("TP-Link", { manufacturer: "TP-Link", model: "ER605", slug: "tp-link-er605", part_number: "", interfaces: ["LAN 4", "LAN 5", "WAN 1", "WAN/LAN 2", "WAN/LAN 3"].map((name) => ({ name, type: "1000base-t" })) });
  assert.deepEqual(er.rj45, ["WAN 1", "WAN/LAN 2", "WAN/LAN 3", "LAN 4", "LAN 5"]);
});

test("USV und Leisten: Dosen mit Namen, dann der Eingang; keine Leistung, keine fremden Stecker, keine senkrechten Leisten", () => {
  const usv = row("APC", {
    manufacturer: "APC", model: "SMT1500RMI2U", slug: "apc-smt1500rmi2u", part_number: "SMT1500RMI2U", u_height: 2,
    "power-ports": [{ name: "Input", type: "iec-60320-c14", maximum_draw: 1000 }], "power-outlets": many(4, "Outlet #", "iec-60320-c13"),
    "console-ports": [{ name: "Serial", type: "rj-45" }, { name: "USB", type: "usb-b" }],
  });
  assert.deepEqual([usv.category, usv.power.map((p) => p.name), usv.watts], ["usv", ["1", "2", "3", "4", "AC-Eingang"], null]);
  assert.deepEqual(usv.extra.map((x) => x.name), ["Seriell", "USB"]);
  const pdu = { manufacturer: "APC", model: "AP7921", slug: "apc-ap7921", part_number: "AP7921", "power-ports": [{ name: "Input", type: "iec-60320-c14" }], "power-outlets": many(8, "Outlet #", "iec-60320-c13") };
  assert.equal(row("APC", pdu).category, "pdu");
  assert.match(reason("APC", { ...pdu, "power-outlets": many(8, "Outlet #", "nema-5-15r") }), /anderer Länder/);
  assert.match(reason("APC", { ...pdu, u_height: 0 }), /senkrecht/);
});

test("Patchfelder: Kupfer als RJ45, Glasfaser als SFP mit Bauform", () => {
  const copper = row("Belden", { manufacturer: "Belden", model: "RV6PPF1U24BK", slug: "belden-rv6ppf1u24bk", part_number: "", "front-ports": many(24, "Port #", "8p8c") });
  assert.deepEqual([copper.category, copper.rj45.length, copper.sfp.length], ["patchpanel", 24, 0]);
  const fibre = row("CommScope", { manufacturer: "CommScope", model: "FMS-K2BI-L1A1-12-SP", slug: "commscope-fms-12", part_number: "", "front-ports": many(12, "Port #", "lc-upc") });
  assert.deepEqual([fibre.rj45.length, fibre.sfp[0], fibre.sfp[11]], [0, "LC 1", "LC 12"]);
});

test("Weggelassen statt geraten: Funk, Kameras, leere Gehäuse, Einschübe, zu viele Anschlüsse", () => {
  const ports = { interfaces: many(4, "Port #", "1000base-t") };
  assert.ok(!B.classify("Ubiquiti", "UniFi 6 Lite").category);
  assert.ok(!B.classify("Cisco", "Catalyst 9120AXI").category);
  assert.ok(!B.classify("Axis", "P3245-V").category, "unbekannter Hersteller");
  assert.match(reason("Cisco", { interfaces: [{ name: "GigabitEthernet0", type: "1000base-t", mgmt_only: true }] }), /ohne passende Anschlüsse/);
  assert.match(reason("Cisco", { interfaces: many(100, "GigabitEthernet1/0/#", "1000base-t") }), /mehr Anschlüsse/);
  assert.match(reason("Cisco", { ...ports, u_height: 13 }), /Einschüben/);
  assert.match(reason("Supermicro", { manufacturer: "Supermicro", model: "SYS-220BT-HNTR", slug: "supermicro-sys-220bt", u_height: 0, subdevice_role: "child", ...ports }), /Einschub/);
});

test("Tischgerät oder Schrankgerät: 0 HE steht nur auf dem Boden, ein kleines Gerät mit einer HE kann beides", () => {
  const box = { manufacturer: "Netgear", model: "GS108E", slug: "netgear-gs108e", part_number: "", interfaces: many(8, "Port #", "1000base-t") };
  assert.deepEqual([row("Netgear", { ...box, u_height: 0 }).height_u, row("Netgear", { ...box, u_height: 0 }).both], [0, false]);
  assert.equal(row("Netgear", { ...box, u_height: 1, weight: 0.5, weight_unit: "kg" }).both, true);
  assert.equal(row("Netgear", { ...box, u_height: 1, weight: 6, weight_unit: "kg" }).both, false, "schwer = Schrankgerät");
  assert.equal(row("Netgear", { ...box, interfaces: many(24, "Port #", "1000base-t") }).both, false);
});

test("Leistung nur, wenn sie stimmen kann", () => {
  const sw = { interfaces: many(24, "GigabitEthernet1/0/#", "1000base-t") };
  const watts = (draw, more = {}) => row("Cisco", { ...sw, ...more, "power-ports": [{ name: "PSU", type: "iec-60320-c14", ...draw }] }).watts;
  assert.equal(watts({ allocated_draw: 42, maximum_draw: 60 }), 42);
  assert.equal(watts({ maximum_draw: 60 }), 60);
  assert.equal(watts({}), null);
  assert.equal(watts({ maximum_draw: 350 }), null, "runder Wert = Nennleistung des Netzteils");
});

test("Kennung: fest, eindeutig und kurz genug für die Datenbank", () => {
  assert.equal(B.idFor("cisco-c9200l-24p-4g"), "nb-cisco-c9200l-24p-4g");
  const long = `hersteller-${"sehr-lange-bezeichnung-".repeat(4)}`;
  const [a, b] = [B.idFor(`${long}a`), B.idFor(`${long}b`)];
  assert.ok(ID_PATTERN.test(a) && a.length <= 64 && a !== b && a === B.idFor(`${long}a`));
});

test("Fremde Texte: Steuerzeichen, Trennzeichen und spitze Klammern fallen weg, Überlänge wird gekürzt", () => {
  const r = row("Cisco", {
    model: `Catalyst 1300-8T <img src=x onerror=1>;|~=\u202e ${"x".repeat(200)}`, slug: "cisco-boese", part_number: "<b>A\u0000B</b>",
    interfaces: [...many(8, "Port #", "1000base-t"), { name: "Uplink <script>alert(1)</script>", type: "1000base-t" }],
  });
  for (const text of [r.name, r.article, ...r.rj45]) {
    assert.doesNotMatch(text, /[<>;|~=\u0000-\u001f\u202e]/, text);
    assert.ok(text.length <= 80, text);
  }
});

test("Katalog: Bekanntes fehlt, Verschwundenes bleibt mit Zeichen, widersprüchliche Artikelnummern sind leer, sortiert", () => {
  const sw = (model, more = {}) => ({ folder: "Cisco", device: device({ model, slug: `cisco-${model.toLowerCase().replace(/ /g, "-")}`, part_number: "", interfaces: many(8, "Port #", "1000base-t"), ...more }) });
  const first = B.buildCatalog([sw("Catalyst 1300-8T-E-2G"), sw("Catalyst 1300-24T-4G"), sw("Catalyst 1300-16T-2G", { part_number: "SW1" })], {
    vendorModels: [{ name: "Cisco Schwester (SW1A)", article: ["SW1"] }],
  });
  assert.deepEqual(first.rows.map((r) => r[2]), ["Catalyst 1300-8T-E-2G", "Catalyst 1300-24T-4G"], "8 vor 24, SW1 gibt es schon mit Zeichnung");
  assert.match(first.dropped[0].reason, /Zeichnung/);
  const second = B.buildCatalog([sw("Catalyst 1300-24T-4G")], { previous: first.rows });
  assert.deepEqual(second.rows.map((r) => [r[2], r[10].includes("x")]), [["Catalyst 1300-8T-E-2G", true], ["Catalyst 1300-24T-4G", false]], "die Kennung bleibt vergeben");
  const third = B.buildCatalog([sw("Catalyst 1300-24T-4G")], { previous: second.rows });
  assert.equal(third.rows[0][10].match(/x/g).length, 1, "nur einmal gekennzeichnet");
  const both = B.buildCatalog([sw("Catalyst 1300-8T-E-2G", { part_number: "C1" }), sw("Catalyst 1300-24T-4G", { part_number: "C1", interfaces: many(24, "Port #", "1000base-t") })]);
  assert.deepEqual(both.rows.map((r) => r[3]), ["", ""]);
});

test("Hersteller-Tabelle: jede Regel nennt eine Art der Bibliothek", () => {
  const known = new Set(CATEGORIES.map((c) => c.id));
  for (const [folder, v] of Object.entries(B.VENDORS)) for (const [re, category] of v.rules) {
    assert.ok(re instanceof RegExp, folder);
    assert.ok(category === null || known.has(category), `${folder}: ${category}`);
  }
});
