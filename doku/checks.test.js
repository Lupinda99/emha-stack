// Tests für checks.js — Auswertung und Fehlerschwellen (Kap. 66/68).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { evaluateCheck, validateCheck } = require("./rmm/checks");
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

test("validateCheck lehnt Unsinn ab und nimmt Gültiges an", () => {
  assert.equal(validateCheck({ type: "cpu_percent", name: "CPU", severity: "warning", params: { greaterThan: 90 }, failure_threshold: 3 }), null);
  assert.match(validateCheck({ type: "shell", name: "x", severity: "warning", failure_threshold: 1 }), /Unbekannter/);
  assert.match(validateCheck({ type: "cpu_percent", name: "x", severity: "loud", params: { greaterThan: 1 }, failure_threshold: 1 }), /Schwere/);
  assert.match(validateCheck({ type: "cpu_percent", name: "x", severity: "info", params: { greaterThan: "viel" }, failure_threshold: 1 }), /Zahl/);
  assert.match(validateCheck({ type: "cpu_percent", name: "x", severity: "info", params: { greaterThan: 1 }, failure_threshold: 0 }), /Fehlerschwelle/);
});

// --- Agent 2.9: Hardware-Checks aus dem täglichen Inventar, BitLocker aus den Messwerten ----------------
test("Hardware-Checks: TPM, Secure Boot, Akku — ohne Wert kein Fehlschlag", () => {
  const C = require("./rmm/checks");
  const chk = (type, params = {}) => ({ type, params });
  const hw = (over) => ({ tpm: { present: true, version: "2.0", ready: true }, secureBoot: true, battery: { present: false }, ...over });
  assert.deepEqual(C.evaluateCheck(chk("tpm_missing"), { hardware: hw({}) }), { failed: false, value: "TPM 2.0 bereit" });
  assert.deepEqual(C.evaluateCheck(chk("tpm_missing"), { hardware: hw({ tpm: { present: false } }) }), { failed: true, value: "kein TPM" });
  assert.equal(C.evaluateCheck(chk("tpm_missing"), { hardware: hw({ tpm: null }) }).failed, false);
  assert.deepEqual(C.evaluateCheck(chk("secureboot_off"), { hardware: hw({ secureBoot: false }) }), { failed: true, value: "aus" });
  assert.deepEqual(C.evaluateCheck(chk("secureboot_off"), { hardware: hw({ secureBoot: null }) }), { failed: false, value: "nicht ermittelbar" });
  const bat = (b) => C.evaluateCheck(chk("battery_health_below", { lessThan: 60 }), { hardware: hw({ battery: b }) });
  assert.deepEqual(bat({ present: true, healthPercent: 53 }), { failed: true, value: "53 %" });
  assert.deepEqual(bat({ present: true, healthPercent: 87 }), { failed: false, value: "87 %" });
  assert.deepEqual(bat({ present: false }), { failed: false, value: "kein Akku" });
  assert.equal(bat({ present: true, healthPercent: null }).failed, false);
  assert.equal(C.validateCheck({ type: "battery_health_below", name: "x", severity: "warning", failure_threshold: 1, params: { lessThan: 0 } }), "Prozent: 1 bis 100.");
  assert.equal(C.validateCheck({ type: "tpm_missing", name: "x", severity: "warning", failure_threshold: 1, params: {} }), null);
  assert.deepEqual(C.HARDWARE_TYPES.sort(), ["battery_health_below", "secureboot_off", "tpm_missing"]);
});

test("Hardware-Checks: gezählt je Inventar; nie gemeldet = kein Urteil, älter als drei Tage = unbekannt", () => {
  const C = require("./rmm/checks");
  const check = { type: "tpm_missing", params: {} };
  const t = new Date("2026-10-05T12:00:00Z");
  const fresh = C.verdict(check, { now: t, hardware: { tpm: { present: false }, collected_at: "2026-10-05T06:00:00Z" } });
  assert.equal(fresh.failed, true);
  assert.equal(fresh.sampleAt.toISOString(), "2026-10-05T06:00:00.000Z");
  const never = C.verdict(check, { now: t, hardware: null, metrics: { collected_at: t.toISOString() } });
  assert.deepEqual(never, { failed: false, value: "nicht gemeldet (ab Agent 2.9)", sampleAt: null });
  const stale = C.verdict(check, { now: t, hardware: { tpm: { present: false }, collected_at: "2026-10-01T06:00:00Z" } });
  assert.equal(stale.unknown, true);
  assert.equal(stale.failed, false);
});

test("bitlocker_off: aus den Messwerten, wie die Grundschutz-Regel", () => {
  const C = require("./rmm/checks");
  const ev = (v) => C.evaluateCheck({ type: "bitlocker_off", params: {} }, { metrics: { bitlocker: v } });
  assert.deepEqual(ev("Aktiviert"), { failed: false, value: "an" });
  assert.deepEqual(ev("Nicht aktiviert"), { failed: true, value: "aus" });
  assert.deepEqual(ev("Off"), { failed: true, value: "aus" });
  assert.deepEqual(ev("DecryptionInProgress"), { failed: true, value: "aus" });
  assert.deepEqual(ev(""), { failed: false, value: "" });
  assert.equal(ev("Gesperrt").failed, false);
  assert.match(ev("Gesperrt").value, /^unklar/);
});
