"use strict";

// Geräte-Lagebild (lib/rmm-fleet.js) ohne Datenbank: Zustand und Befunde je Gerät.
const test = require("node:test");
const assert = require("node:assert");
const fleet = require("./lib/rmm-fleet");

const NOW = Date.parse("2026-09-28T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const base = { name: "PC", seen: ago(1), open_alerts: 0, patches_open: 0, disks: [{ drive: "C:", totalGb: 100, freeGb: 50 }], cpu_percent: 10, mem_percent: 40, defender_ok: true, firewall_ok: true };

test("gesundes Gerät: ok, keine Befunde, online", () => {
  const v = fleet.classify(base, NOW);
  assert.equal(v.state, "ok");
  assert.deepStrictEqual(v.issues, []);
  assert.equal(v.online, true);
  assert.equal(v.disk.percent, 50);
});

test("offline schlägt alles, alte Messwerte erzeugen keine Befunde", () => {
  const v = fleet.classify({ ...base, seen: ago(180), disks: [{ drive: "C:", totalGb: 100, freeGb: 1 }] }, NOW);
  assert.equal(v.state, "offline");
  assert.deepStrictEqual(v.issues.map((i) => i.text), ["offline seit 3 h"]);
});

test("volle Platte kritisch, Updates und Neustart als Warnung", () => {
  const v = fleet.classify({ ...base, disks: [{ drive: "D:", totalGb: 100, freeGb: 5 }], patches_open: 3, pending_reboot: true }, NOW);
  assert.equal(v.state, "critical");
  assert.deepStrictEqual(v.issues.map((i) => i.text), ["Laufwerk D: 95 % voll", "3 Updates offen", "Neustart ausstehend"]);
});

test("Warnungs-Alarm nur Warnung, Fehler-Alarm kritisch; Virenschutz aus kritisch", () => {
  assert.equal(fleet.classify({ ...base, open_alerts: 1, worst_severity: "warning" }, NOW).state, "warning");
  assert.equal(fleet.classify({ ...base, open_alerts: 2, worst_severity: "error" }, NOW).state, "critical");
  assert.equal(fleet.classify({ ...base, defender_ok: false }, NOW).issues[0].text, "Virenschutz aus");
});

test("Sortierung: kritisch, Warnung, offline, ok; Filter und Zähler", () => {
  const items = [
    { name: "B", ...fleet.classify(base, NOW) },
    { name: "A", ...fleet.classify({ ...base, patches_open: 1 }, NOW) },
    { name: "C", ...fleet.classify({ ...base, seen: null }, NOW) },
    { name: "D", ...fleet.classify({ ...base, firewall_ok: false }, NOW) },
  ].sort(fleet.compareFleet);
  assert.deepStrictEqual(items.map((i) => i.name), ["D", "A", "C", "B"], "das Gerät mit Hinweis steht vor dem ausgeschalteten");
  const p = fleet.pageFleet(items, { state: "problems" });
  assert.equal(p.total, 3);
  assert.deepStrictEqual(p.counts, { all: 4, problems: 3, offline: 1, critical: 1, warning: 1, ok: 1 });
  assert.equal(fleet.pageFleet(items, { q: "d" }).total, 1);
});

test("pageFleet: device holt genau die Zeile eines Geräts, unabhängig von Name und Suche (Review B, L5)", () => {
  const base = { cpu_percent: 5, mem_percent: 10, disks: [], defender_ok: true, firewall_ok: true, patches_open: 0, seen: new Date(NOW - 60000) };
  // Kunde „SRV Service GmbH“ enthält den Gerätenamen „SRV“ — die Namenssuche träfe alle.
  const items = [1, 2, 3].map((id) => ({ id, name: id === 3 ? "SRV" : `PC-${id}`, customerName: "SRV Service GmbH", ...fleet.classify(base, NOW) }));
  assert.equal(fleet.pageFleet(items, { q: "SRV" }).total, 3);
  const one = fleet.pageFleet(items, { device: "3" });
  assert.deepStrictEqual(one.items.map((i) => i.id), [3]);
  assert.equal(one.total, 1);
  assert.equal(fleet.pageFleet(items, { device: "x" }).total, 3, "ungültige ID filtert nicht");
});
