// Bedenkzeit (Härtung Welle 3): reine Teile von lib/rmm-hold.js — Klassifizierung, Dauer, Rechte.
// Die Datenbank-Aussagen (gehalten ≠ zugestellt usw.) stehen in rmm-hold-db.test.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const hold = require("./rmm-hold");

test("Dauer: Standard 10 min, Env in den Grenzen 1–60, Unsinn → Standard", () => {
  assert.equal(hold.holdMinutes({}), 10);
  assert.equal(hold.holdMinutes({ RMM_HOLD_MINUTES: "15" }), 15);
  assert.equal(hold.holdMinutes({ RMM_HOLD_MINUTES: "0" }), 1);
  assert.equal(hold.holdMinutes({ RMM_HOLD_MINUTES: "500" }), 60);
  assert.equal(hold.holdMinutes({ RMM_HOLD_MINUTES: "abc" }), 10);
});

test("Klassifizierung: PowerShell/CMD/Terminal und Neustart/Herunterfahren nur auf Servern riskant", () => {
  for (const type of ["RUN_POWERSHELL", "RUN_CMD", "TERMINAL_OPEN"]) {
    assert.equal(hold.classifyCommand({ type, server: true }).riskClass, "adhoc-server", type);
    assert.equal(hold.classifyCommand({ type, server: false }), null, `${type} am Arbeitsplatz`);
  }
  for (const type of ["REBOOT", "SHUTDOWN"]) {
    assert.equal(hold.classifyCommand({ type, server: true }).riskClass, "power-server", type);
    assert.equal(hold.classifyCommand({ type, server: false }), null, `${type} am Arbeitsplatz`);
  }
  assert.equal(hold.classifyCommand({ type: "RUN_INVENTORY", server: true }), null);
  assert.equal(hold.classifyCommand({ type: "PROCESS_KILL", server: true }), null);
});

test("Klassifizierung: neue Skriptversion riskant, bekannte nicht; Deinstallation immer", () => {
  assert.equal(hold.classifyCommand({ type: "RUN_SCRIPT", scriptKnown: false }).riskClass, "new-script");
  assert.equal(hold.classifyCommand({ type: "RUN_SCRIPT", scriptKnown: true }), null);
  assert.equal(hold.classifyCommand({ type: "UNINSTALL_AGENT", server: false }).riskClass, "agent-remove");
});

test("Klassifizierung: Automatik (source ≠ manual) ist nie riskant", () => {
  for (const source of ["job", "check", "automation", "patch", "onboarding", "reboot"]) {
    assert.equal(hold.classifyCommand({ type: "REBOOT", server: true, source }), null, source);
    assert.equal(hold.classifyCommand({ type: "RUN_SCRIPT", scriptKnown: false, source }), null, source);
  }
});

test("Masse: 20 Ziele harmlos, 21 riskant", () => {
  const ws = (n) => Array.from({ length: n }, () => ({ customerId: 1, server: false }));
  const steps = [{ type: "RUN_INVENTORY" }];
  assert.equal(hold.classifyBatch({ steps, targets: ws(20) }), null);
  const r = hold.classifyBatch({ steps, targets: ws(21) });
  assert.equal(r.riskClass, "mass");
  assert.equal(r.count, 21);
});

test("Masse: ein Server unter wenigen Zielen reicht für PowerShell, nicht für Inventar", () => {
  const targets = [{ customerId: 1, server: false }, { customerId: 1, server: true }];
  assert.equal(hold.classifyBatch({ steps: [{ type: "RUN_POWERSHELL" }], targets }).riskClass, "adhoc-server");
  assert.equal(hold.classifyBatch({ steps: [{ type: "RUN_INVENTORY" }], targets }), null);
});

test("Masse: Skriptversion gilt je Kunde — bekannt bei A, neu bei B", () => {
  const steps = [{ type: "RUN_SCRIPT", knownFor: new Set([1]) }];
  assert.equal(hold.classifyBatch({ steps, targets: [{ customerId: 1, server: false }] }), null);
  assert.equal(hold.classifyBatch({ steps, targets: [{ customerId: 1 }, { customerId: 2 }] }).riskClass, "new-script");
});

test("Abbrechen: Recht der Aktion selbst", () => {
  assert.equal(hold.cancelPermission({ kind: "command" }, "REBOOT"), "rmm.command.reboot");
  assert.equal(hold.cancelPermission({ kind: "command" }, "RUN_POWERSHELL"), "rmm.terminal.powershell");
  assert.equal(hold.cancelPermission({ kind: "job_run" }), "rmm.jobs.edit");
  assert.equal(hold.cancelPermission({ kind: "job" }), "rmm.jobs.edit");
  assert.equal(hold.cancelPermission({ kind: "agent_revoke" }), "rmm.agent.revoke");
  assert.equal(hold.cancelPermission({ kind: "setting_off" }), "rmm.flags.edit");
});

test("Update-Installation: nur mit Neustart und nur auf Servern riskant", () => {
  assert.equal(hold.classifyCommand({ type: "PATCH_INSTALL", params: { reboot: "window" }, server: true }).riskClass, "power-server");
  assert.equal(hold.classifyCommand({ type: "PATCH_INSTALL", params: { reboot: "notify" }, server: true }), null);
  assert.equal(hold.classifyCommand({ type: "PATCH_INSTALL", params: { reboot: "window" }, server: false }), null);
});
