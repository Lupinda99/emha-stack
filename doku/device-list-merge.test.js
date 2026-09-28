"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mergeDeviceRows, filterRows } = require("./public/device-list-merge.js");
const devices = [{ id: 1, name: "SRV01" }, { id: 2, name: "NAS" }];
const agents = [
  { id: 10, general_device_id: 1, state: "online" },
  { id: 11, general_device_id: null, hostname: "PC-LAGER", state: "pending" },
];
test("jedes Gerät genau einmal, Agent ohne Gerät als eigene Zeile", () => {
  const rows = mergeDeviceRows(devices, agents);
  assert.deepEqual(rows.map((r) => [r.name, r.agentState]), [["NAS", "none"], ["PC-LAGER", "pending"], ["SRV01", "online"]]);
});
test("Filter", () => {
  const rows = mergeDeviceRows(devices, agents);
  assert.equal(filterRows(rows, "agent").length, 2);
  assert.equal(filterRows(rows, "ohne").length, 1);
  assert.equal(filterRows(rows, "probleme").map((r) => r.name).join(), "PC-LAGER");
  assert.equal(filterRows(rows, "quatsch").length, 3);
});

// Fix-Runde 1 (I4): gesperrte/deinstallierte Agenten OHNE Gerät bleiben sonst für immer als tote
// "Probleme"-Zeile stehen.
test("gesperrter/deinstallierter Agent ohne Gerät erscheint nicht als Zeile", () => {
  const rows = mergeDeviceRows(devices, [
    { id: 20, general_device_id: null, hostname: "ALT-PC", state: "offline", retired: true },
    { id: 21, general_device_id: null, hostname: "NEU-PC", state: "offline", retired: false },
  ]);
  assert.deepEqual(rows.map((r) => r.name), ["NAS", "NEU-PC", "SRV01"]);
});

// Fix-Runde 1 (I4): mehrere Agenten an einem Gerät ergeben deterministisch den besten Zustand
// (online > warn > pending > offline > none), unabhängig von der Reihenfolge im Array — nicht den
// zuletzt gesehenen.
test("mehrere Agenten je Gerät: bester Zustand gewinnt, unabhängig von der Reihenfolge", () => {
  const rowsOldFirst = mergeDeviceRows(devices, [
    { id: 30, general_device_id: 1, state: "offline" },
    { id: 31, general_device_id: 1, state: "online" },
  ]);
  const srvOldFirst = rowsOldFirst.find((r) => r.name === "SRV01");
  assert.equal(srvOldFirst.agentState, "online");
  assert.equal(srvOldFirst.agentId, 31);

  const rowsNewFirst = mergeDeviceRows(devices, [
    { id: 31, general_device_id: 1, state: "online" },
    { id: 30, general_device_id: 1, state: "offline" },
  ]);
  const srvNewFirst = rowsNewFirst.find((r) => r.name === "SRV01");
  assert.equal(srvNewFirst.agentState, "online");
  assert.equal(srvNewFirst.agentId, 31);

  // Drei Stufen zur Sicherheit: warn schlägt pending, pending schlägt offline.
  const rowsThree = mergeDeviceRows(devices, [
    { id: 40, general_device_id: 2, state: "offline" },
    { id: 41, general_device_id: 2, state: "pending" },
    { id: 42, general_device_id: 2, state: "warn" },
  ]);
  assert.equal(rowsThree.find((r) => r.name === "NAS").agentState, "warn");
});
