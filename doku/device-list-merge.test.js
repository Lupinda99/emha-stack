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
