// Gerätezustand für die RMM-Automationen in tickets (lib/rmm-status-internal.js): die Nutzlast je
// Gerät ohne Datenbank — Rolle/Server, Offline-Minuten, Festplatten, Checks, Alarme.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { shapeDevice, diskList } = require("./lib/rmm-status-internal");

const NOW = Date.parse("2026-09-29T10:00:00Z");

test("Server aus der RMM-Rolle, Offline-Minuten aus dem letzten Kontakt", () => {
  const d = shapeDevice({
    id: 7, name: "SRV-01", kind: "Server", customer_central_id: "c-1", customer_name: "Muster",
    role: "domain-controller", seen: "2026-09-29T09:35:00Z", in_maintenance: false, shutdown_at: null,
    enrolled_at: "2026-01-01T00:00:00Z", mem_percent: 71.4, disks: [{ drive: "C:", freeGb: 10, totalGb: 100 }],
  }, { failed: [{ check_id: 3, name: "Dienst", type: "service_running", severity: "error" }], alerts: [{ id: 9, severity: "critical", title: "Dienst aus", kind: "" }] }, NOW);
  assert.equal(d.key, "g7");
  assert.equal(d.role, "domain-controller");
  assert.equal(d.server, true);
  assert.equal(d.offlineMinutes, 25);
  assert.equal(d.memPercent, 71);
  assert.deepEqual(d.disks, [{ drive: "C:", freeGb: 10, totalGb: 100, freePercent: 10 }]);
  assert.deepEqual(d.failedChecks, [{ checkId: 3, name: "Dienst", type: "service_running", severity: "error" }]);
  assert.equal(d.openAlerts[0].severity, "critical");
});

test("Arbeitsplatz ohne Kontakt: offlineMinutes null, kein Server", () => {
  const d = shapeDevice({ id: 8, name: "PC", os: "Windows 11 Pro", seen: null }, {}, NOW);
  assert.equal(d.server, false);
  assert.equal(d.offlineMinutes, null);
  assert.deepEqual(d.failedChecks, []);
});

test("Festplatten: kaputte Einträge fallen weg, freier Anteil in Prozent", () => {
  assert.deepEqual(diskList([{ drive: "D:", freeGb: 5, totalGb: 0 }, null, { drive: "E:", freeGb: 50, totalGb: 200 }]), [{ drive: "E:", freeGb: 50, totalGb: 200, freePercent: 25 }]);
});
