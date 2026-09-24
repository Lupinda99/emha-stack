// Tests für checks.js — Auswertung und Fehlerschwellen (Kap. 66/68).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { evaluateCheck, nextState, validateCheck } = require("./checks");
const now = new Date("2026-09-16T12:00:00Z");

test("Disk-Check schlägt fehl, wenn C: unter der Schwelle liegt", () => {
  const check = { type: "disk_free_percent", params: { drive: "C:", lessThan: 10 } };
  const snap = { metrics: { disks: [{ drive: "C:", freeGb: 5, totalGb: 100 }] }, agent: null, now };
  assert.deepEqual(evaluateCheck(check, snap), { failed: true, value: "5 %" });
  assert.equal(evaluateCheck(check, { metrics: { disks: [{ drive: "C:", freeGb: 50, totalGb: 100 }] }, agent: null, now }).failed, false);
  assert.equal(evaluateCheck(check, { metrics: { disks: [{ drive: "D:", freeGb: 1, totalGb: 100 }] }, agent: null, now }).failed, false);
});

test("Offline-Check nutzt Heartbeat im Dienst-Modus, sonst den letzten Kontakt", () => {
  const check = { type: "agent_offline_minutes", params: { greaterThan: 30 } };
  const svc = { status: "active", service_mode: true, last_heartbeat_at: "2026-09-16T11:00:00Z", last_seen_at: "2026-09-16T11:55:00Z" };
  assert.equal(evaluateCheck(check, { metrics: null, agent: svc, now }).failed, true);
  const task = { status: "active", service_mode: false, last_seen_at: "2026-09-16T11:50:00Z" };
  assert.equal(evaluateCheck(check, { metrics: null, agent: task, now }).failed, false);
  assert.equal(evaluateCheck(check, { metrics: null, agent: { ...svc, status: "revoked" }, now }).failed, false);
});

test("ohne Messwerte kein Fehlschlag — unbekannt ist nicht kaputt", () => {
  assert.equal(evaluateCheck({ type: "cpu_percent", params: { greaterThan: 95 } }, { metrics: null, agent: null, now }).failed, false);
  assert.equal(evaluateCheck({ type: "defender_off", params: {} }, { metrics: { defender_ok: null }, agent: null, now }).failed, false);
});

// Skriptbibliothekskonvention: Exitcode 1 = Warnung, kein Fehler (docs/module/doku.md). Eine
// Warnung löst am script_check keinen Fehler-Alarm aus — nur "failed" zählt.
test("script_check: eine Warnung ist kein Fehlschlag, nur 'failed' zählt gegen die Schwelle", () => {
  const check = { type: "script_check", params: { versionId: 1, intervalMinutes: 60 } };
  assert.equal(evaluateCheck(check, { scriptResult: { status: "success", exit_code: 0, output: "ok" } }).failed, false);
  assert.equal(evaluateCheck(check, { scriptResult: { status: "warning", exit_code: 1, output: "Details: Speicher knapp" } }).failed, false);
  assert.equal(evaluateCheck(check, { scriptResult: { status: "failed", exit_code: 2, output: "Details: Dienst fehlt" } }).failed, true);
  // Ohne fertiges Ergebnis kein Urteil.
  assert.deepEqual(evaluateCheck(check, { scriptResult: null }), { failed: false, value: "", pending: true });
  // Der Exitcode bleibt im Wert sichtbar, auch bei einer Warnung.
  assert.match(evaluateCheck(check, { scriptResult: { status: "warning", exit_code: 1, output: "Details: Speicher knapp" } }).value, /Exit 1/);
});

test("Sicherheits-Checks", () => {
  assert.equal(evaluateCheck({ type: "defender_off", params: {} }, { metrics: { defender_ok: false }, agent: null, now }).failed, true);
  assert.equal(evaluateCheck({ type: "pending_reboot", params: {} }, { metrics: { pending_reboot: true }, agent: null, now }).failed, true);
});

test("Alert erst nach threshold aufeinanderfolgenden Fehlern (Kap. 68)", () => {
  assert.deepEqual(nextState(0, true, 3), { failures: 1, openAlert: false, resolveAlert: false });
  assert.deepEqual(nextState(2, true, 3), { failures: 3, openAlert: true, resolveAlert: false });
  assert.deepEqual(nextState(3, true, 3), { failures: 4, openAlert: false, resolveAlert: false });
  assert.deepEqual(nextState(3, false, 3), { failures: 0, openAlert: false, resolveAlert: true });
  assert.deepEqual(nextState(1, false, 3), { failures: 0, openAlert: false, resolveAlert: false });
  assert.deepEqual(nextState(0, true, 1), { failures: 1, openAlert: true, resolveAlert: false });
});

test("validateCheck lehnt Unsinn ab und nimmt Gültiges an", () => {
  assert.equal(validateCheck({ type: "cpu_percent", name: "CPU", severity: "warning", params: { greaterThan: 90 }, failure_threshold: 3 }), null);
  assert.match(validateCheck({ type: "shell", name: "x", severity: "warning", failure_threshold: 1 }), /Unbekannter/);
  assert.match(validateCheck({ type: "cpu_percent", name: "x", severity: "loud", params: { greaterThan: 1 }, failure_threshold: 1 }), /Schwere/);
  assert.match(validateCheck({ type: "cpu_percent", name: "x", severity: "info", params: { greaterThan: "viel" }, failure_threshold: 1 }), /Zahl/);
  assert.match(validateCheck({ type: "cpu_percent", name: "x", severity: "info", params: { greaterThan: 1 }, failure_threshold: 0 }), /Fehlerschwelle/);
});
