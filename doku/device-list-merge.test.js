"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mergeDeviceRows, filterRows, groupRows, pendingAgentsFor, URGENT_GROUP } = require("./public/device-list-merge.js");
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

// Abschluss-Fixrunde F1: Schrankgeräte ohne Doku-Datensatz — jede Maschine genau einmal.
test("Schrankgeräte ohne Doku-Datensatz als eigene Zeile, verknüpfte nicht doppelt", () => {
  const racks = [
    { id: 5, name: "Switch Keller", kind: "Switch", location: "Rack 1" },
    { id: 6, name: "SRV01 (Schrank)", kind: "Server", location: "Rack 1", linkedDeviceId: 1 },
  ];
  const rows = mergeDeviceRows(devices, agents, racks);
  assert.deepEqual(rows.map((r) => r.key), ["d2", "a11", "d1", "r5"]);
  const r5 = rows.find((r) => r.key === "r5");
  assert.equal(r5.rackDeviceId, 5);
  assert.equal(r5.deviceId, null);
  assert.equal(r5.agentId, null);
  assert.equal(filterRows(rows, "ohne").map((r) => r.key).join(), "d2,r5");
  assert.equal(filterRows(rows, "probleme").map((r) => r.key).join(), "a11");
  // Ohne Schrankliste (alte Aufrufer) unverändert.
  assert.equal(mergeDeviceRows(devices, agents).length, 3);
});
test("Typ-Filter und Typenliste", () => {
  const { filterByType, typesOf } = require("./public/device-list-merge.js");
  const rows = mergeDeviceRows([{ id: 1, name: "A", type: "Server" }, { id: 2, name: "B", type: "PC" }], [], [{ id: 9, name: "C", kind: "server" }]);
  assert.deepEqual(typesOf(rows), ["PC", "Server"]);
  assert.equal(filterByType(rows, "Server").length, 2);
  assert.equal(filterByType(rows, "").length, 3);
});
test("Gerät nur mit gesperrtem Agenten zählt nicht als „mit Agent“ (Re-Review I4)", () => {
  const rows = mergeDeviceRows([{ id: 1, name: "PC" }], [{ id: 5, general_device_id: 1, state: "offline", retired: true }]);
  assert.equal(rows[0].agentId, null);
  assert.equal(rows[0].agentState, "none");
  assert.equal(filterRows(rows, "probleme").length, 0);
});
test("Tag-Filter (Abschluss-Fixrunde 2)", () => {
  const { filterByTag } = require("./public/device-list-merge.js");
  const rows = mergeDeviceRows([{ id: 1, name: "A", tags: ["Server", "Backup"] }, { id: 2, name: "B", tags: [] }], [], [{ id: 9, name: "C" }]);
  assert.deepEqual(filterByTag(rows, "backup").map((r) => r.name), ["A"]);
  assert.equal(filterByTag(rows, "").length, 3);
});
test("Suche filtert „nur Agent“ und „nur Schrank“ immer mit (Fixrunde 3, I2)", () => {
  const { searchUnlinked } = require("./public/device-list-merge.js");
  const out = searchUnlinked(
    [{ id: 1, general_device_id: null, hostname: "PC-LAGER" }, { id: 2, general_device_id: null, hostname: "SRV-X" }, { id: 3, general_device_id: 9, hostname: "egal" }],
    [{ id: 5, name: "Switch Keller", kind: "Switch" }, { id: 6, name: "SRV-Rack", kind: "Server" }],
    "srv");
  assert.deepEqual(out.agents.map((a) => a.id), [2, 3]);   // Agent mit Gerät folgt der Gerätesuche (anderswo)
  assert.deepEqual(out.racks.map((r) => r.id), [6]);
  assert.equal(searchUnlinked([{ id: 1, hostname: "x" }], [{ id: 5, name: "y" }], "").racks.length, 1);
});

// --- Live-Check 2026-09-29 ------------------------------------------------------------------------
// N1: ein Gerät, dessen Agent auf Freigabe wartet, gehört genau zu „Mit Agent“ (und „Probleme“),
// nie zusätzlich zu „Ohne Agent“ — weder mit Doku-Gerät noch als „nur Agent“-Zeile.
test("Live-Check N1: wartender Agent nur unter „Mit Agent“, nicht unter „Ohne Agent“", () => {
  const pendingLinked = { id: 40, general_device_id: 1, state: "pending" };
  const pendingAlone = { id: 41, general_device_id: null, hostname: "NB-NEU-01", state: "pending" };
  const rows = mergeDeviceRows(devices, [pendingLinked, pendingAlone]);
  const inSeg = (seg) => filterRows(rows, seg).map((r) => r.key);
  for (const key of ["d1", "a41"]) {
    assert.ok(inSeg("agent").includes(key), key);
    assert.ok(!inSeg("ohne").includes(key), key);
    assert.ok(inSeg("probleme").includes(key), key);
  }
  // Jede Zeile in genau einem der beiden Filter „Mit Agent“/„Ohne Agent“.
  for (const r of rows) assert.equal(inSeg("agent").includes(r.key) + inSeg("ohne").includes(r.key), 1, r.key);
  // Die Hinweisleiste „wartet auf Freigabe“ erscheint unter „Ohne Agent“ nicht.
  const raw = [{ id: 40, approval_pending_at: "2026-09-29", status: "quarantined" }, { id: 42, approval_pending_at: "2026-09-29", status: "revoked" }];
  assert.deepEqual(pendingAgentsFor(raw, "ohne"), []);
  for (const seg of ["", "agent", "probleme"]) assert.deepEqual(pendingAgentsFor(raw, seg).map((a) => a.id), [40], seg);
});

// M2: Vorgabe Dringlichkeit — Befunde oben (offline vor unregelmäßig vor Freigabe), der Rest nach
// Standort; „Name“ gruppiert nur nach Standort. „Ohne Standort“ immer am Ende.
test("Live-Check M2: Sortierung Dringlichkeit (Vorgabe) und Name", () => {
  const rows = mergeDeviceRows(
    [
      { id: 1, name: "AP-01", location: "Zentrale" },
      { id: 2, name: "SRV-01", location: "Zentrale" },
      { id: 3, name: "PC-B", location: "Bauhof" },
      { id: 4, name: "NAS", location: "" },
      { id: 5, name: "PC-A", location: "Bauhof" },
    ],
    [
      { id: 10, general_device_id: 2, state: "online" },
      { id: 11, general_device_id: 3, state: "pending" },
      { id: 12, general_device_id: 5, state: "offline" },
      { id: 13, general_device_id: 1, state: "warn" },
    ]
  );
  const shape = (groups) => groups.map(([g, list]) => [g, list.map((r) => r.name)]);
  const urgent = shape(groupRows(rows));
  assert.deepEqual(urgent, [
    [URGENT_GROUP, ["PC-A", "AP-01", "PC-B"]],
    ["Zentrale", ["SRV-01"]],
    ["Ohne Standort", ["NAS"]],
  ]);
  assert.deepEqual(shape(groupRows(rows, "dringlichkeit")), urgent);
  assert.deepEqual(shape(groupRows(rows, "name")), [
    ["Bauhof", ["PC-A", "PC-B"]],
    ["Zentrale", ["AP-01", "SRV-01"]],
    ["Ohne Standort", ["NAS"]],
  ]);
  // Ohne Befund keine leere Dringlichkeitsgruppe.
  assert.deepEqual(groupRows(mergeDeviceRows(devices, [])).map(([g]) => g), ["Ohne Standort"]);
});
