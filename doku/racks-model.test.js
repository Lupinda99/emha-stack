"use strict";
// Schrank- und Kabelverwaltung Stufe 1: reine Regeln aus public/racks-model.js — Einbauseite,
// Tiefe, Leistung, Kabelzweck, Platzkonflikte vorn/hinten, Stromsumme.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("./public/racks-model.js");

test("deviceExtrasFrom: Vorgaben, Grenzen, unverändert beim Ändern", () => {
  assert.deepEqual(M.deviceExtrasFrom({}), { mount_side: "front", depth_mm: null, power_w: null, power_port_count: 0 });
  assert.deepEqual(M.deviceExtrasFrom({ mount_side: "rear", depth_mm: "600", power_w: 250, power_port_count: "2" }),
    { mount_side: "rear", depth_mm: 600, power_w: 250, power_port_count: 2 });
  assert.match(M.deviceExtrasFrom({ mount_side: "links" }).error, /vorn oder hinten/);
  assert.match(M.deviceExtrasFrom({ depth_mm: 5 }).error, /Einbautiefe/);
  assert.match(M.deviceExtrasFrom({ depth_mm: "12.5" }).error, /ganze Zahl/);
  assert.match(M.deviceExtrasFrom({ power_w: -1 }).error, /Leistung/);
  assert.match(M.deviceExtrasFrom({ power_port_count: 97 }).error, /Stromanschlüsse/);
  assert.equal(M.deviceExtrasFrom({ power_w: "" }).power_w, null, "leer heißt ohne Angabe");
  assert.equal(M.deviceExtrasFrom({ power_port_count: "" }).power_port_count, 0);
  const current = { mount_side: "rear", depth_mm: 450, power_w: 90, power_port_count: 8 };
  assert.deepEqual(M.deviceExtrasFrom({}, current), current, "fehlende Felder bleiben");
  assert.equal(M.deviceExtrasFrom({ depth_mm: null }, current).depth_mm, null, "null löscht die Angabe");
});

test("Grenzen in Migration und Modul stimmen überein", () => {
  const dir = path.join(__dirname, "migrations");
  const sql = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith("_schrank_seiten_kabelzweck.sql"))), "utf8");
  assert.match(sql, new RegExp(`racks ADD COLUMN IF NOT EXISTS depth_mm INTEGER\\s+CHECK \\(depth_mm IS NULL OR depth_mm BETWEEN ${M.LIMITS.rackDepth.join(" AND ")}\\)`));
  assert.match(sql, new RegExp(`devices ADD COLUMN IF NOT EXISTS depth_mm INTEGER\\s+CHECK \\(depth_mm IS NULL OR depth_mm BETWEEN ${M.LIMITS.deviceDepth.join(" AND ")}\\)`));
  assert.match(sql, new RegExp(`power_w BETWEEN ${M.LIMITS.powerW.join(" AND ")}`));
  assert.match(sql, new RegExp(`power_port_count BETWEEN ${M.LIMITS.powerPorts.join(" AND ")}`));
  assert.match(sql, new RegExp(`length_cm BETWEEN ${M.LIMITS.lengthCm.join(" AND ")}`));
  const allowed = /purpose IN \(([^)]*)\)/.exec(sql)[1].split(",").map((s) => s.trim().replace(/'/g, ""));
  assert.deepEqual(allowed, ["", ...M.CABLE_PURPOSES]);
  // Nur additiv und wiederholbar.
  assert.doesNotMatch(sql, /\bDROP\b|\bRENAME\b|ALTER COLUMN/i);
  for (const line of sql.split("\n").filter((l) => /ADD COLUMN/.test(l))) assert.match(line, /ADD COLUMN IF NOT EXISTS/);
});

test("connectionExtrasFrom: Zweck, Länge, Strom nur zwischen Stromanschlüssen", () => {
  assert.deepEqual(M.connectionExtrasFrom({}, {}, ["rj45", "rj45"]), { purpose: "", length_cm: null });
  assert.deepEqual(M.connectionExtrasFrom({ purpose: "uplink", length_cm: 150 }, {}, ["sfp", "sfp"]), { purpose: "uplink", length_cm: 150 });
  assert.match(M.connectionExtrasFrom({ purpose: "rot" }).error, /Unbekannter Kabelzweck/);
  assert.match(M.connectionExtrasFrom({ length_cm: 0 }).error, /Kabellänge/);
  assert.match(M.connectionExtrasFrom({ purpose: "strom_a" }, {}, ["rj45", "power"]).error, /nur mit einem Stromanschluss/);
  assert.match(M.connectionExtrasFrom({ purpose: "" }, {}, ["power", "power"]).error, /Strom A, Strom B oder Sonstiges/);
  assert.match(M.connectionExtrasFrom({ purpose: "daten" }, {}, ["power", "power"]).error, /Strom A/);
  assert.equal(M.connectionExtrasFrom({ purpose: "strom_b" }, {}, ["power", "power"]).purpose, "strom_b");
  assert.match(M.connectionExtrasFrom({ purpose: "strom_a" }, {}, ["rj45", "rj45"]).error, /nur zwischen zwei Stromanschlüssen/);
  assert.deepEqual(M.connectionExtrasFrom({ note: "x" }, { purpose: "ha", length_cm: 30 }, ["rj45", "rj45"]), { purpose: "ha", length_cm: 30 });
  assert.equal(M.effectivePurpose({ purpose: "" }), "daten", "leer wird als Daten angezeigt");
  assert.equal(M.effectivePurpose({ purpose: "storage" }), "storage");
  assert.equal(M.metersToCm("1,5"), 150);
  assert.equal(M.metersToCm(""), null);
  assert.ok(Number.isNaN(M.metersToCm("lang")));
});

test("jeder Zweck hat Wort, Zeichen und Strichmuster (nie nur Farbe)", () => {
  for (const p of M.CABLE_PURPOSES) {
    assert.ok(M.PURPOSE_LABELS[p], p);
    assert.ok(M.PURPOSE_MARKS[p], p);
    assert.ok(typeof M.PURPOSE_DASH[p] === "string", p);
  }
  assert.equal(new Set(Object.values(M.PURPOSE_MARKS)).size, M.CABLE_PURPOSES.length, "Kurzzeichen eindeutig");
  assert.equal(new Set(Object.values(M.PURPOSE_DASH)).size, M.CABLE_PURPOSES.length, "Strichmuster eindeutig");
});

test("slotConflict: dieselbe HE nur vorn + hinten, und nur wenn die Tiefen passen", () => {
  const server = { id: 1, name: "srv", position_u: 10, height_u: 2, mount_side: "front", depth_mm: 600 };
  const others = [server];
  const at = (o) => ({ position_u: 11, height_u: 1, ...o });
  assert.equal(M.slotConflict(at({ mount_side: "front" }), others, 1000).reason, "same-side");
  assert.equal(M.slotConflict(at({}), others, 1000).reason, "same-side", "ohne Seite = vorn");
  assert.equal(M.slotConflict(at({ mount_side: "rear", depth_mm: 300 }), others, 1000), null);
  assert.equal(M.slotConflict(at({ mount_side: "rear", depth_mm: 450 }), others, 1000).reason, "depth");
  assert.equal(M.slotConflict(at({ mount_side: "rear", depth_mm: 450 }), others, null), null, "Schranktiefe unbekannt: kein Tiefenkonflikt");
  assert.equal(M.slotConflict(at({ mount_side: "rear" }), others, 1000), null, "eigene Tiefe unbekannt");
  assert.equal(M.slotConflict({ position_u: 12, height_u: 1, mount_side: "front" }, others, null), null, "unter dem Server frei");
  assert.equal(M.slotConflict({ id: 1, position_u: 11, height_u: 2 }, others, null), null, "das Gerät selbst zählt nicht");
  const msg = M.conflictMessage(M.slotConflict(at({ mount_side: "rear", depth_mm: 450 }), others, 1000), { depth_mm: 450 }, 1000);
  assert.match(msg, /„srv“ \(vorn\)/);
  assert.match(msg, /450 \+ 600 mm/);
});

test("rackDepthProblem: Gerät tiefer als der Schrank, Paar zu tief", () => {
  const devs = [
    { id: 1, name: "a", position_u: 1, height_u: 1, mount_side: "front", depth_mm: 500 },
    { id: 2, name: "b", position_u: 1, height_u: 1, mount_side: "rear", depth_mm: 400 },
  ];
  assert.equal(M.rackDepthProblem(devs, 1000), "");
  assert.match(M.rackDepthProblem(devs, 800), /zusammen/);
  assert.match(M.rackDepthProblem(devs, 450), /tiefer als der Schrank/);
  assert.equal(M.rackDepthProblem(devs, null), "");
});

test("rackDepthProblems: alle betroffenen Geräte mit Namen, nichts bei passender oder fehlender Tiefe", () => {
  const devs = [
    { id: 1, name: "Server 1", position_u: 1, height_u: 2, mount_side: "front", depth_mm: 600 },
    { id: 2, name: "Patch hinten", position_u: 2, height_u: 1, mount_side: "rear", depth_mm: 120 },
    { id: 3, name: "Riese", position_u: 10, height_u: 2, mount_side: "front", depth_mm: 900 },
  ];
  assert.deepEqual(M.rackDepthProblems(devs, 1000), []);
  assert.deepEqual(M.rackDepthProblems(devs, null), []);
  const eng = M.rackDepthProblems(devs, 700);
  assert.equal(eng.length, 2, "ein zu tiefes Gerät und ein Paar");
  assert.match(eng[0], /„Riese“ ist mit 900 mm tiefer als der Schrank \(700 mm\)/);
  assert.match(eng[1], /„Server 1“ \(vorn, 600 mm\) und „Patch hinten“ \(hinten, 120 mm\)/);
  assert.match(eng[1], /700 mm/);
});

test("nextFreeSlot / freeUnits je Seite", () => {
  const devs = [
    { id: 1, position_u: 1, height_u: 2, mount_side: "front" },
    { id: 2, position_u: 4, height_u: 1, mount_side: "rear" },
  ];
  assert.equal(M.nextFreeSlot(devs, 1, 6, "front"), 3);
  assert.equal(M.nextFreeSlot(devs, 2, 6, "rear"), 1);
  assert.equal(M.nextFreeSlot(devs, 6, 6, "front"), null);
  assert.deepEqual(M.freeUnits(devs, 6, "front"), [3, 4, 5, 6]);
  assert.deepEqual(M.freeUnits(devs, 6, "rear"), [1, 2, 3, 5, 6]);
});

test("powerSummary: Summe, ohne Angabe, Kreise A/B (redundant zählt doppelt)", () => {
  const port = (id, kind = "power") => ({ id, kind });
  const devices = [
    { id: 1, name: "srv1", type: "server", power_w: 300, power_port_count: 2, ports: [port(11), port(12)] },
    { id: 2, name: "srv2", type: "server", power_w: null, power_port_count: 1, ports: [port(21)] },
    { id: 3, name: "sw", type: "switch", power_w: 60, ports: [port(31, "rj45")] },
    { id: 4, name: "pp", type: "patchpanel", power_w: null, ports: [] },
    { id: 5, name: "PDU A", type: "other", power_w: null, power_port_count: 8, ports: [port(51), port(52)] },
    { id: 6, name: "PDU B", type: "other", power_w: null, power_port_count: 8, ports: [port(61)] },
  ];
  const connections = [
    { port_a_id: 11, port_b_id: 51, purpose: "strom_a" },
    { port_a_id: 21, port_b_id: 52, purpose: "strom_a" },
    { port_a_id: 12, port_b_id: 61, purpose: "strom_b" },
    { port_a_id: 31, port_b_id: 999, purpose: "" },
  ];
  const s = M.powerSummary(devices, connections);
  assert.equal(s.totalW, 360);
  assert.equal(s.withPower, 2);
  assert.equal(s.withoutPower, 1, "nur srv2 — Patchfeld und Steckdosenleisten brauchen keine Angabe");
  assert.equal(s.hasCircuits, true);
  assert.deepEqual(s.circuitA, { w: 300, devices: 2, withoutPower: 1 });
  assert.deepEqual(s.circuitB, { w: 300, devices: 1, withoutPower: 0 });
  assert.equal(M.powerSummary([], []).hasCircuits, false);
});

test("powerSummary: Kabelführung ohne Anschlüsse braucht keine Leistungsangabe", () => {
  const devices = [
    { id: 1, name: "Kabelführung", type: "other", power_w: null, power_port_count: 0, port_count: 0, sfp_port_count: 0, ports: [] },
    { id: 2, name: "srv", type: "server", power_w: null, power_port_count: 1, port_count: 4, ports: [{ id: 21, kind: "power" }] },
  ];
  const s = M.powerSummary(devices, []);
  assert.equal(s.withoutPower, 1, "nur der Server");
});

test("portDisplay: RJ45 mit Nummer, SFP und Strom je Art ab 1", () => {
  const dev = { ports: [{ id: 1, kind: "rj45", port_number: 1 }, { id: 2, kind: "sfp", port_number: 2 }, { id: 3, kind: "power", port_number: 3 }, { id: 4, kind: "power", port_number: 4 }] };
  assert.equal(M.portDisplay(dev.ports[0], dev), "Port 1");
  assert.equal(M.portDisplay(dev.ports[1], dev), "SFP 1");
  assert.equal(M.portDisplay(dev.ports[3], dev), "Strom 2");
  // Gegenstelle ohne bekanntes Gerät (anderer Schrank): Art, Portnummer und Nummer innerhalb der Art vom Server
  assert.equal(M.portKindText("power", 26, 2), "Strom 2");
  assert.equal(M.portKindText("sfp", 26, 2), "SFP 2");
  assert.equal(M.portKindText("rj45", 7, 7), "Port 7");
  assert.equal(M.portKindText(undefined, 7), "Port 7");
});

test("portFace: Datenports auf der Einbauseite, Netzteile gegenüber, Steckdosenleiste auf der Einbauseite", () => {
  const power = { kind: "power" };
  const rj = { kind: "rj45" };
  const server = { type: "server", mount_side: "front", port_count: 2 };
  assert.equal(M.portFace(server, rj), "front");
  assert.equal(M.portFace(server, power), "rear", "Netzteil eines vorn eingebauten Servers liegt hinten");
  assert.equal(M.portFace({ ...server, mount_side: "rear" }, power), "front");
  const pdu = { type: "other", mount_side: "rear", port_count: 0, sfp_port_count: 0, power_port_count: 8 };
  assert.equal(M.portFace(pdu, power), "rear", "Dosen einer hinten eingebauten Leiste zeigen nach hinten");
  assert.equal(M.portFace({ type: "ups", mount_side: "front", port_count: 0 }, power), "rear", "USV: Dosen hinten");
  assert.equal(M.portFace({ type: "switch" }, rj), "front", "ohne Seite = vorn");
});

test("powerSummary: redundant versorgter Server ohne Angabe ist kein Verteiler", () => {
  const p = (id) => ({ id, port_number: id, kind: "power" });
  const devices = [
    { id: 1, type: "server", power_w: null, power_port_count: 2, port_count: 4, ports: [p(11), p(12)] },
    { id: 2, type: "other", power_port_count: 8, ports: [p(21)] },
    { id: 3, type: "other", power_port_count: 8, ports: [p(31)] },
  ];
  const s = M.powerSummary(devices, [
    { port_a_id: 11, port_b_id: 21, purpose: "strom_a" },
    { port_a_id: 12, port_b_id: 31, purpose: "strom_b" },
  ]);
  assert.equal(s.withoutPower, 1);
  assert.deepEqual(s.circuitA, { w: 0, devices: 1, withoutPower: 1 });
  assert.deepEqual(s.circuitB, { w: 0, devices: 1, withoutPower: 1 });
});
