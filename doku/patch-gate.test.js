// Patch-Notbremse und Gesundheits-Tor, reiner Teil (Tiefen-Audit A8, P1-3, Szenario 4 „Patch legt
// Geräte lahm"). Die Datenbankseite prüft patch-gate-db.test.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const patches = require("./rmm/patches");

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

test("gateTripped: Grenze 10 % UND mindestens 2 Geräte (je Kunde)", () => {
  assert.equal(patches.gateTripped({ bad: 1, considered: 1 }), false, "ein Gerät reicht nicht");
  assert.equal(patches.gateTripped({ bad: 2, considered: 2 }), true);
  assert.equal(patches.gateTripped({ bad: 3, considered: 40 }), false, "3 von 40 sind unter 10 %");
  assert.equal(patches.gateTripped({ bad: 4, considered: 40 }), true);
  assert.equal(patches.gateTripped({ bad: 1, considered: 1 }, { ...patches.GATE, minDevices: 1 }), true);
});

test("Feierabend: Arbeitsplätze, die sich nach dem Update noch meldeten und abends ausgingen, zählen nicht", () => {
  // 16:00 installiert, bis 17:30 gemeldet, jetzt (19:00) still — ganz normal.
  const t0 = new Date("2026-09-26T19:00:00Z");
  const at = new Date("2026-09-26T16:00:00Z");
  const rows = [1, 2, 3, 4].map((id) => ({ agent_id: id, status: "installed", at, last_contact: new Date("2026-09-26T17:30:00Z"), always_on: false }));
  const s = patches.gateStats(rows, t0);
  assert.equal(s.considered, 4);
  assert.equal(s.bad, 0);
  assert.equal(patches.gateTripped(s), false);
  // Ein Server, der dasselbe tut, ist ein Befund: der soll immer an sein.
  const srv = patches.gateStats(rows.map((r) => ({ ...r, always_on: true })), t0);
  assert.equal(srv.offline, 4);
  // Arbeitsplätze, die sich seit der Installation NIE wieder gemeldet haben (Bluescreen beim Neustart), schon.
  const never = patches.gateStats(rows.map((r) => ({ ...r, last_contact: new Date("2026-09-26T16:02:00Z") })), t0);
  assert.equal(never.offline, 4);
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

test("soakAllows: höchstens 72 h warten, danach freigeben mit Hinweis", () => {
  const notYet = new Map([[0, { devices: 3, firstInstalledAt: null }]]);
  assert.equal(patches.soakAllows(1, notYet, 24, now, { readySince: ago(71 * 60) }).ok, false);
  const r = patches.soakAllows(1, notYet, 24, now, { readySince: ago(73 * 60) });
  assert.equal(r.ok, true);
  assert.equal(r.forced, true);
  assert.match(r.reason, /nach 72 h Wartezeit trotzdem freigegeben/);
  assert.equal(patches.ringReadyAt(1, "2026-09-20T00:00:00Z").toISOString(), "2026-09-22T00:00:00.000Z", "Ring 1: 2 Tage nach der Freigabe");
});

test("ringInfoByCustomer: je Kunde; wer nicht installieren KANN oder verstaubt ist, blockiert nicht", () => {
  const can = (ok) => () => ok;
  const agents = new Map([
    [1, { customer_id: 10, ring: 0, canInstall: can(true) }],
    [2, { customer_id: 10, ring: 0, canInstall: can(false) }],         // abgelehnt/keine Freigabe
    [3, { customer_id: 10, ring: 1, canInstall: can(true) }],
    [4, { customer_id: 20, ring: 0, canInstall: can(true) }],          // anderer Kunde
    [5, { customer_id: 10, ring: 0, canInstall: can(true), stale: true }],
  ]);
  const m = patches.ringInfoByCustomer([
    { agent_id: 1, update_id: "u", status: "installed", installed_at: ago(300) },
    { agent_id: 2, update_id: "u", status: "detected", installed_at: null },
    { agent_id: 3, update_id: "u", status: "detected", installed_at: null },
    { agent_id: 4, update_id: "u", status: "installed", installed_at: ago(9000) },
    { agent_id: 5, update_id: "u", status: "detected", installed_at: null },
    { agent_id: 9, update_id: "u", status: "installed", installed_at: ago(9000) },
  ], agents);
  assert.deepEqual(m.get("10|u").get(0), { devices: 1, firstInstalledAt: ago(300) });
  assert.deepEqual(m.get("10|u").get(1), { devices: 1, firstInstalledAt: null });
  assert.deepEqual(m.get("20|u").get(0), { devices: 1, firstInstalledAt: ago(9000) });
  // Ring 0 bei Kunde 10 besteht nur aus Geräten, die nicht können → blockiert nicht.
  const only = patches.ringInfoByCustomer([{ agent_id: 2, update_id: "u", status: "detected" }], agents);
  assert.equal(only.get("10|u"), undefined);
});

test("canInstall: abgelehnt, ohne Freigabe, Richtlinie aus, endgültig gescheitert, zurückgehalten → nein", () => {
  const values = { patchMode: "approve", patchAutoApprove: "none" };
  const approved = [{ update_id: "u", customer_id: null, decision: "approved", decided_at: ago(10) }];
  const row = { update_id: "u", status: "detected", attempts: 0 };
  const base = { values, approvals: approved, holds: [], customerId: 1, now, allowsInstall: true };
  assert.equal(patches.canInstall(row, base), true);
  assert.equal(patches.canInstall(row, { ...base, approvals: [] }), false, "keine Freigabe");
  assert.equal(patches.canInstall(row, { ...base, approvals: [{ ...approved[0], decision: "declined" }] }), false);
  assert.equal(patches.canInstall(row, { ...base, allowsInstall: false }), false);
  assert.equal(patches.canInstall({ ...row, status: "failed", attempts: 3 }, base), false);
  assert.equal(patches.canInstall(row, { ...base, holds: [{ update_id: "u", customer_id: 1 }] }), false);
});

test("heldFor: globaler Halt gilt für jeden Kunden, Kundenhalt nur für ihn", () => {
  const holds = [{ update_id: "a", customer_id: null }, { update_id: "b", customer_id: 7 }];
  assert.ok(patches.heldFor(holds, "a", 1));
  assert.ok(patches.heldFor(holds, "b", 7));
  assert.equal(patches.heldFor(holds, "b", 8), null);
  assert.equal(patches.heldFor(holds, "c", 7), null);
});

test("Notbremse: PATCH_INSTALL hängt am Flag patch_rollout, das wie der Notaus als Veto wirkt", () => {
  const cs = require("./rmm/command-state");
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
  const policies = require("./rmm/policies");
  const def = policies.SETTINGS.patchGateHours;
  assert.equal(def.default, 24);
  assert.ok(!def.agent, "geht nicht an den Agenten");
  assert.equal(policies.agentView({ ...policies.effectivePolicy([]).values }).patchGateHours, undefined);
});

// --- Re-Audit R1, N5/N6 ---------------------------------------------------------------------------
test("N6/B6: in Wartung zählt der Check-Zustand statt des Alarms — ohne Messung kein Urteil, nicht im Nenner", () => {
  const maint = [{ from: ago(200), to: ago(-60) }];
  const measured = (failing) => ({ failing, lastEvaluatedAt: ago(5) });
  const rows = [
    { agent_id: 1, status: "failed", at: ago(120), last_contact: ago(1), maintenance: maint },   // gescheitert zählt weiter
    { agent_id: 2, status: "failed", at: ago(120), last_contact: ago(1) },
    ...Array.from({ length: 20 }, (_, i) => ({ agent_id: 10 + i, status: "installed", at: ago(120), last_contact: ago(1), maintenance: maint,
      alert_times: i < 3 ? [ago(60)] : [], check_signal: measured(0) })),
  ];
  const s = patches.gateStats(rows, now);
  assert.deepEqual([s.considered, s.bad, s.alerts, s.unknown], [22, 2, 0, 0], "2 von 22, Alarme in Wartung zählen nicht, gemessen gesund");
  assert.equal(patches.gateTripped(s), false);
  // Checks über der Schwelle im Fenster zählen wie ein Alarm.
  const failing = patches.gateStats(rows.map((r, i) => (i >= 2 && i < 5 ? { ...r, check_signal: measured(1) } : r)), now);
  assert.deepEqual([failing.considered, failing.bad, failing.alerts], [22, 5, 3]);
  assert.equal(patches.gateTripped(failing), true);
  // Ohne Messung nach der Installation: kein Urteil — die Wartungsgeräte verdünnen die Schwelle nicht.
  const blind = patches.gateStats(rows.map((r) => (r.check_signal ? { ...r, check_signal: { failing: 0, lastEvaluatedAt: ago(300) } } : r)), now);
  assert.deepEqual([blind.considered, blind.bad, blind.unknown, blind.maintenance], [2, 2, 20, 20]);
  assert.equal(patches.gateTripped(blind), true, "2 von 2 beurteilten Geräten gescheitert");
  assert.match(patches.gateText(blind), /20 ohne Urteil: 20 in Wartung ohne Messung/);
  assert.equal(patches.gateStats(rows.map((r) => ({ ...r, check_signal: null })), now).maintenance, 20);
  // Ohne Wartung zählen dieselben Alarme: 5 von 22.
  const plain = patches.gateStats(rows.map((r) => ({ ...r, maintenance: [] })), now);
  assert.deepEqual([plain.considered, plain.bad, plain.alerts], [22, 5, 3]);
  assert.equal(patches.gateTripped(plain), true);
  // Offline eines Servers in Wartung zählt weiter.
  const srv = patches.gateStats([{ agent_id: 1, status: "installed", at: ago(120), last_contact: ago(115), always_on: true, maintenance: maint }], now);
  assert.equal(srv.offline, 1);
  // Ein Fenster, das VOR der Installation endete, neutralisiert nichts.
  const before = patches.gateStats([{ agent_id: 1, status: "installed", at: ago(120), last_contact: ago(1), alert_times: [ago(60)], maintenance: [{ from: ago(300), to: ago(200) }] }], now);
  assert.equal(before.alerts, 1);
});

test("N5: Offline zählt erst ab „wir hören wieder zu“; stiller Standort: kurz nach der Installation auffällig, sonst unbekannt", () => {
  const row = { agent_id: 1, status: "installed", at: ago(175), last_contact: ago(170), always_on: true };
  assert.equal(patches.gateStats([row], now).offline, 1, "ohne Schutz: offline");
  const since = patches.gateStats([{ ...row, offline_guard: { since: ago(20) } }], now);
  assert.deepEqual([since.offline, since.considered, since.unknown], [0, 1, 0], "erst 20 min zugehört");
  assert.equal(patches.gateStats([{ ...row, offline_guard: { since: ago(40) } }], now).offline, 1, "nach 40 min zählt es wieder");
  // Standort verstummte 5 min nach der Installation: Patch-Verdacht.
  const suspect = patches.gateStats([{ ...row, offline_guard: { hold: "site", siteKey: "1:0", siteSince: ago(170) } }], now);
  assert.deepEqual([suspect.offline, suspect.considered, suspect.bad, suspect.unknown], [1, 1, 1, 0]);
  // Standort verstummte 5 h nach der Installation (Strom): unbekannt.
  const late = { agent_id: 2, status: "installed", at: ago(600), last_contact: ago(290), always_on: true, offline_guard: { hold: "site", siteKey: "1:0", siteSince: ago(295) } };
  const power = patches.gateStats([late], now);
  assert.deepEqual([power.offline, power.considered, power.unknown], [0, 0, 1]);
  assert.match(patches.gateText({ ...power, bad: 0 }), /\(1 ohne Urteil: Standort still\)/);
  // Gescheitert bleibt gescheitert, auch bei stillem Standort.
  assert.equal(patches.gateStats([{ ...late, status: "failed", at: ago(600) }], now).bad, 1);
});
