// Patch-Notbremse und Gesundheits-Tor, reiner Teil (Tiefen-Audit A8, P1-3, Szenario 4 „Patch legt
// Geräte lahm"). Die Datenbankseite prüft patch-gate-db.test.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const patches = require("./patches");

const now = new Date("2026-09-26T12:00:00Z");
const ago = (min) => new Date(now.getTime() - min * 60000);

test("Szenario 4: drei von fünf Testgeräten nach dem Update offline → Tor hält an", () => {
  const rows = [
    { agent_id: 1, status: "installed", at: ago(180), last_contact: ago(175) },   // danach still
    { agent_id: 2, status: "reboot_required", at: ago(170), last_contact: ago(168) },
    { agent_id: 3, status: "installed", at: ago(160), last_contact: ago(150) },
    { agent_id: 4, status: "installed", at: ago(150), last_contact: ago(1) },     // gesund
    { agent_id: 5, status: "installed", at: ago(140), last_contact: ago(2) },
  ];
  const s = patches.gateStats(rows, now);
  assert.equal(s.considered, 5);
  assert.equal(s.bad, 3);
  assert.equal(s.offline, 3);
  assert.ok(patches.gateTripped(s));
  assert.match(patches.gateText(s), /3 von 5 Geräten auffällig.*3 Geräte danach offline/);
});

test("Gesundheits-Tor: Fehlschlag und neuer Fehler-Alarm zählen, ein Gerät nur einmal", () => {
  const rows = [
    { agent_id: 1, status: "failed", at: ago(60), last_contact: ago(1) },
    { agent_id: 2, status: "installed", at: ago(60), last_contact: ago(1), alert_times: [ago(30)] },      // Bluescreen-Check schlägt an
    { agent_id: 3, status: "installed", at: ago(60), last_contact: ago(50), alert_times: [ago(40)] },     // offline UND Alarm
    { agent_id: 4, status: "installed", at: ago(60), last_contact: ago(1), alert_times: [ago(120)] },     // Alarm VOR der Installation
  ];
  const s = patches.gateStats(rows, now);
  assert.deepEqual({ bad: s.bad, failed: s.failed, offline: s.offline, alerts: s.alerts }, { bad: 3, failed: 1, offline: 1, alerts: 2 });
  assert.deepEqual(s.devices.find((d) => d.agentId === 3).reasons, ["offline", "alerts"]);
});

test("Gesundheits-Tor: schon vorher stilles Gerät, alte Installation und Aufheben zählen nicht", () => {
  const rows = [
    { agent_id: 1, status: "installed", at: ago(60), last_contact: ago(600) },          // war schon vorher weg
    { agent_id: 2, status: "installed", at: ago(60 * 60), last_contact: ago(60 * 59) }, // außerhalb von 48 h
    { agent_id: 3, status: "installed", at: ago(90), last_contact: ago(85) },
  ];
  const s = patches.gateStats(rows, now);
  assert.equal(s.considered, 2);
  assert.equal(s.bad, 1);
  // Nach dem Aufheben eines Tor-Halts zählen nur Installationen danach.
  assert.equal(patches.gateStats(rows, now, { since: ago(80) }).considered, 1);
  assert.equal(patches.gateStats(rows, now, { since: ago(50) }).considered, 0);
});

test("gateTripped: Grenze 10 % UND mindestens 3 Geräte", () => {
  assert.equal(patches.gateTripped({ bad: 2, considered: 2 }), false, "zwei Geräte reichen nicht");
  assert.equal(patches.gateTripped({ bad: 3, considered: 40 }), false, "3 von 40 sind unter 10 %");
  assert.equal(patches.gateTripped({ bad: 4, considered: 40 }), true);
  assert.equal(patches.gateTripped({ bad: 3, considered: 30 }), true);
  assert.equal(patches.gateTripped({ bad: 1, considered: 1 }, { ...patches.GATE, minDevices: 1 }), true);
});

test("soakAllows: Ring 1 wartet, bis Ring 0 das Update seit patchGateHours hat", () => {
  const info = new Map([[0, { devices: 2, firstInstalledAt: ago(10 * 60) }]]);
  assert.equal(patches.soakAllows(0, info, 24, now).ok, true, "Ring 0 wartet nie");
  const r = patches.soakAllows(1, info, 24, now);
  assert.equal(r.ok, false);
  assert.match(r.reason, /Ring 0 beobachtet noch \(14 h\)/);
  assert.equal(patches.soakAllows(1, info, 8, now).ok, true);
  assert.equal(patches.soakAllows(1, info, 0, now).ok, true, "0 = Tor aus");
});

test("soakAllows: Testring hat noch gar nicht installiert → warten; kein Testring → nur die Zeit", () => {
  const notYet = new Map([[0, { devices: 3, firstInstalledAt: null }]]);
  assert.match(patches.soakAllows(2, notYet, 24, now).reason, /Ring 0 hat es noch nicht installiert/);
  assert.equal(patches.soakAllows(2, new Map(), 24, now).ok, true);
  // Ring 3 schaut auf den nächstniedrigeren Ring MIT Geräten (hier Ring 1).
  const info = new Map([[0, { devices: 1, firstInstalledAt: ago(100 * 60) }], [1, { devices: 5, firstInstalledAt: ago(60) }]]);
  assert.equal(patches.soakAllows(3, info, 24, now).ok, false);
  assert.equal(patches.soakAllows(3, info, 1, now).ok, true);
});

test("ringInfoByUpdate: verstaubte Geräte (nicht in der Ring-Karte) zählen nicht", () => {
  const ringOf = new Map([[1, 0], [2, 0], [3, 1]]);
  const m = patches.ringInfoByUpdate([
    { agent_id: 1, update_id: "u", status: "installed", installed_at: ago(300) },
    { agent_id: 2, update_id: "u", status: "installed", installed_at: ago(200) },
    { agent_id: 3, update_id: "u", status: "detected", installed_at: null },
    { agent_id: 9, update_id: "u", status: "installed", installed_at: ago(9000) },
  ], ringOf);
  assert.deepEqual(m.get("u").get(0), { devices: 2, firstInstalledAt: ago(300) });
  assert.deepEqual(m.get("u").get(1), { devices: 1, firstInstalledAt: null });
});

test("heldFor: globaler Halt gilt für jeden Kunden, Kundenhalt nur für ihn", () => {
  const holds = [{ update_id: "a", customer_id: null }, { update_id: "b", customer_id: 7 }];
  assert.ok(patches.heldFor(holds, "a", 1));
  assert.ok(patches.heldFor(holds, "b", 7));
  assert.equal(patches.heldFor(holds, "b", 8), null);
  assert.equal(patches.heldFor(holds, "c", 7), null);
});

test("Notbremse: PATCH_INSTALL hängt am Flag patch_rollout, das wie der Notaus als Veto wirkt", () => {
  const cs = require("./command-state");
  const ff = require("./feature-flags");
  assert.equal(cs.commandDef("PATCH_INSTALL").flag, "patch_rollout");
  assert.equal(cs.commandDef("PATCH_SCAN").flag, undefined, "Suchen laufen weiter");
  const def = ff.FLAGS.patch_rollout;
  assert.ok(def.defaultEnabled && def.killSwitch);
  const opts = { fallback: true, veto: true };
  assert.equal(ff.resolve([], { customerId: 1 }, opts), true, "ohne Zeile an");
  assert.equal(ff.resolve([{ scope: "global", enabled: false }], { customerId: 1 }, opts), false);
  assert.equal(ff.resolve([{ scope: "global", enabled: false }, { scope: "customer", scope_id: 1, enabled: true }], { customerId: 1 }, opts), false, "Kunden-AN überstimmt die globale Bremse nicht");
  assert.equal(ff.resolve([{ scope: "customer", scope_id: 2, enabled: false }], { customerId: 1 }, opts), true);
});

test("Richtlinie patchGateHours: nur Server, Vorgabe 24 Stunden", () => {
  const policies = require("./policies");
  const def = policies.SETTINGS.patchGateHours;
  assert.equal(def.default, 24);
  assert.ok(!def.agent, "geht nicht an den Agenten");
  assert.equal(policies.agentView({ ...policies.effectivePolicy([]).values }).patchGateHours, undefined);
});
