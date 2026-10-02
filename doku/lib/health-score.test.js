// Gesundheitsscore (Paket D1, 2026-10-01): die reine Berechnung aus lib/health-score.js — jede Regel
// einzeln, ihre Grenzen, der Deckel der Alarme, Untergrenze 0, Stufen als Wort, Kundenmittel, Trend,
// Unterschreitung und die Tagesrechnung in deutscher Ortszeit. Ohne Datenbank, ohne node_modules.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const hs = require("./health-score");

const NOW = Date.parse("2026-10-01T10:00:00Z");
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();
// Ein gesundes Gerät: gerade gemeldet, nichts offen.
const healthy = (over = {}) => ({ lastSeenAt: hoursAgo(0.1), ...over });
const score = (input) => hs.computeScore(input, { now: NOW });
const keys = (r) => r.reasons.map((x) => x.key);
const points = (r, key) => (r.reasons.find((x) => x.key === key) || { points: 0 }).points;

test("ohne Befund: 100, Stufe „gut“ mit ✓, keine Gründe", () => {
  const r = score(healthy());
  assert.equal(r.score, 100);
  assert.equal(r.level, "gut");
  assert.equal(r.word, "gut");
  assert.equal(r.sign, "✓");
  assert.deepEqual(r.reasons, []);
});

test("Gewichte stehen als Konstanten fest (Spec D1)", () => {
  const w = hs.WEIGHTS;
  assert.deepEqual(
    [w.offline, w.offlineShare, w.patchesOld, w.patchesAging, w.patchesFailed, w.avMissing, w.avThreat, w.avSignatures,
      w.backupFailed, w.backupStale, w.diskCritical, w.diskLow, w.alertHigh, w.alertMedium, w.alertsMax, w.rebootPending],
    [30, 10, 20, 10, 10, 20, 25, 10, 20, 15, 15, 5, 15, 5, 25, 5]);
  assert.ok(Object.isFrozen(w));
});

// --- Erreichbarkeit -----------------------------------------------------------------------------
test("offline: über 24 h −30, genau 24 h noch nicht; nie gemeldet zählt als offline", () => {
  assert.equal(points(score(healthy({ lastSeenAt: hoursAgo(24) })), "offline"), 0);
  const r = score(healthy({ lastSeenAt: hoursAgo(24.1) }));
  assert.equal(points(r, "offline"), 30);
  assert.equal(r.score, 70);
  assert.match(r.reasons[0].text, /^Offline seit/);
  assert.match(score(healthy({ lastSeenAt: hoursAgo(80) })).reasons[0].text, /3 Tagen/);
  const never = score({ lastSeenAt: null });
  assert.equal(points(never, "offline"), 30);
  assert.match(never.reasons[0].text, /noch nie gemeldet/);
});

test("offline-Anteil der letzten 7 Tage: über 20 % −10, genau 20 % nicht, ohne Messung keine Aussage", () => {
  assert.equal(points(score(healthy({ offlineShare7d: 0.2 })), "offlineShare"), 0);
  const r = score(healthy({ offlineShare7d: 0.35 }));
  assert.equal(points(r, "offlineShare"), 10);
  assert.match(r.reasons[0].text, /35 %/);
  assert.equal(points(score(healthy({ offlineShare7d: null })), "offlineShare"), 0);
});

test("Wartungsmodus: Erreichbarkeit zählt nicht", () => {
  const r = score({ lastSeenAt: hoursAgo(50), offlineShare7d: 0.6, inMaintenance: true });
  assert.equal(r.score, 100);
});

// --- Patches ------------------------------------------------------------------------------------
test("Patches: kritisch/wichtig ausstehend > 30 Tage −20, sonst > 7 Tage −10 (nicht beides)", () => {
  const old = score(healthy({ patches: { highOver30: 2, highOver7: 3 } }));
  assert.equal(points(old, "patchesOld"), 20);
  assert.equal(points(old, "patchesAging"), 0);
  assert.match(old.reasons[0].text, /^2 Patches offen > 30 Tage/);
  const aging = score(healthy({ patches: { highOver30: 0, highOver7: 1 } }));
  assert.equal(points(aging, "patchesAging"), 10);
  assert.match(aging.reasons[0].text, /^1 Patch offen > 7 Tage/);
  assert.equal(score(healthy({ patches: { highOver30: 0, highOver7: 0 } })).score, 100);
});

test("Patches: fehlgeschlagene −10, zusätzlich zum Alter", () => {
  const r = score(healthy({ patches: { highOver30: 1, highOver7: 1, failed: 3 } }));
  assert.equal(points(r, "patchesFailed"), 10);
  assert.equal(r.score, 70);
  assert.ok(r.reasons.some((x) => /3 Patches fehlgeschlagen/.test(x.text)));
});

// --- Virenschutz ----------------------------------------------------------------------------------
test("Virenschutz: kein wirksamer Schutz −20, Echtzeitschutz aus −20, Fund offen −25", () => {
  assert.equal(points(score(healthy({ av: { status: "none" } })), "avMissing"), 20);
  const rtp = score(healthy({ av: { status: "rtp_off" } }));
  assert.equal(points(rtp, "avMissing"), 20);
  assert.match(rtp.reasons[0].text, /Echtzeitschutz/);
  const threat = score(healthy({ av: { status: "ok", threatsOpen: 2 } }));
  assert.equal(points(threat, "avThreat"), 25);
  assert.match(threat.reasons[0].text, /2 Funde/);
});

test("Virenschutz: Signaturen älter als 7 Tage −10, genau 7 nicht; „veraltet“ ohne Alter zählt", () => {
  assert.equal(points(score(healthy({ av: { status: "ok", sigAgeDays: 7 } })), "avSignatures"), 0);
  const r = score(healthy({ av: { status: "outdated", sigAgeDays: 9 } }));
  assert.equal(points(r, "avSignatures"), 10);
  assert.match(r.reasons[0].text, /9 Tage/);
  assert.equal(points(score(healthy({ av: { status: "outdated", sigAgeDays: null } })), "avSignatures"), 10);
  // Richtlinie strenger als 7 Tage (z. B. 3): „veraltet“ mit Alter 5 ist kein Abzug dieser Regel.
  assert.equal(points(score(healthy({ av: { status: "outdated", sigAgeDays: 5 } })), "avSignatures"), 0);
});

test("Virenschutz: Überwachung aus oder noch kein Ergebnis — kein Abzug", () => {
  assert.equal(score(healthy({ av: { status: "off" } })).score, 100);
  assert.equal(score(healthy({ av: { status: "unknown" } })).score, 100);
  assert.equal(score(healthy({ av: null })).score, 100);
});

// --- Datensicherung -----------------------------------------------------------------------------
test("Datensicherung nur mit Auftrag: fehlgeschlagen −20, kein Erfolg > 3 Tage −15", () => {
  assert.equal(score(healthy({ backup: { jobs: 0, failed: 1, staleDays: 9 } })).score, 100);
  const failed = score(healthy({ backup: { jobs: 1, failed: 1, staleDays: 1 } }));
  assert.equal(points(failed, "backupFailed"), 20);
  assert.equal(points(failed, "backupStale"), 0);
  const stale = score(healthy({ backup: { jobs: 2, failed: 0, staleDays: 3.5 } }));
  assert.equal(points(stale, "backupStale"), 15);
  assert.match(stale.reasons[0].text, /3 Tagen/);
  assert.equal(points(score(healthy({ backup: { jobs: 1, failed: 0, staleDays: 3 } })), "backupStale"), 0);
});

// --- Speicher -------------------------------------------------------------------------------------
test("Systemlaufwerk: unter 10 % frei −15, unter 20 % −5, genau 20 % nicht", () => {
  const crit = score(healthy({ systemDisk: { drive: "C:", freePercent: 6.2 } }));
  assert.equal(points(crit, "diskCritical"), 15);
  assert.match(crit.reasons[0].text, /C: nur noch 6 % frei/);
  assert.equal(points(score(healthy({ systemDisk: { drive: "C:", freePercent: 10 } })), "diskLow"), 5);
  assert.equal(points(score(healthy({ systemDisk: { drive: "C:", freePercent: 19.9 } })), "diskLow"), 5);
  assert.equal(score(healthy({ systemDisk: { drive: "C:", freePercent: 20 } })).score, 100);
});

test("systemDisk: C: vor anderen Laufwerken, sonst / oder das erste gültige", () => {
  assert.deepEqual(hs.systemDisk([{ drive: "D:", freeGb: 10, totalGb: 100 }, { drive: "C:", freeGb: 50, totalGb: 200 }]), { drive: "C:", freePercent: 25 });
  assert.deepEqual(hs.systemDisk([{ drive: "/data", freeGb: 1, totalGb: 10 }, { drive: "/", freeGb: 3, totalGb: 10 }]), { drive: "/", freePercent: 30 });
  assert.deepEqual(hs.systemDisk([{ drive: "E:", freeGb: 0, totalGb: 0 }, { drive: "D:", freeGb: 5, totalGb: 50 }]), { drive: "D:", freePercent: 10 });
  assert.equal(hs.systemDisk(null), null);
  assert.equal(hs.systemDisk([{ drive: "C:" }]), null);
});

// --- Alarme ---------------------------------------------------------------------------------------
test("Alarme: hoch −15, mittel −5 je Alarm, zusammen höchstens −25", () => {
  assert.equal(points(score(healthy({ alerts: { high: 1, medium: 0 } })), "alerts"), 15);
  assert.equal(points(score(healthy({ alerts: { high: 0, medium: 3 } })), "alerts"), 15);
  assert.equal(points(score(healthy({ alerts: { high: 1, medium: 2 } })), "alerts"), 25);
  const capped = score(healthy({ alerts: { high: 4, medium: 6 } }));
  assert.equal(points(capped, "alerts"), 25);
  assert.match(capped.reasons[0].text, /10 offene Alarme \(4 hoch, 6 mittel\)/);
  assert.equal(score(healthy({ alerts: { high: 0, medium: 0 } })).score, 100);
});

// --- Neustart, Garantie --------------------------------------------------------------------------
test("Neustart ausstehend: über 14 Tage −5, genau 14 nicht", () => {
  assert.equal(points(score(healthy({ pendingRebootDays: 14 })), "rebootPending"), 0);
  const r = score(healthy({ pendingRebootDays: 15.2 }));
  assert.equal(points(r, "rebootPending"), 5);
  assert.match(r.reasons[0].text, /15 Tagen/);
});

// --- Grundschutz (Paket G2) ------------------------------------------------------------------------
test("Grundschutz: verbotene Software −15, Pflicht-Software fehlt −10, Verschlüsselung fehlt −10", () => {
  assert.deepEqual([hs.WEIGHTS.forbiddenSoftware, hs.WEIGHTS.requiredSoftware, hs.WEIGHTS.diskEncryption], [15, 10, 10]);
  const r = score(healthy({ grundschutz: { forbidden: ["AnyDesk 8.0.1", "TeamViewer 15"], requiredMissing: ["Veeam Agent*"], encryptionMissing: true } }));
  assert.equal(points(r, "forbiddenSoftware"), 15);
  assert.equal(points(r, "requiredSoftware"), 10);
  assert.equal(points(r, "diskEncryption"), 10);
  assert.equal(r.score, 65);
  assert.match(r.reasons.find((x) => x.key === "forbiddenSoftware").text, /^Verbotene Software: AnyDesk 8\.0\.1, TeamViewer 15$/);
  assert.match(r.reasons.find((x) => x.key === "requiredSoftware").text, /^Pflicht-Software fehlt: Veeam Agent\*$/);
  assert.match(r.reasons.find((x) => x.key === "diskEncryption").text, /nicht verschlüsselt/);
});

test("Grundschutz: ohne Abweichung oder ohne Regel kein Abzug, Namen gekürzt", () => {
  assert.equal(score(healthy({ grundschutz: null })).score, 100);
  assert.equal(score(healthy({ grundschutz: { forbidden: [], requiredMissing: [], encryptionMissing: false } })).score, 100);
  const many = score(healthy({ grundschutz: { forbidden: ["A", "B", "C", "D"], requiredMissing: [], encryptionMissing: false } }));
  assert.equal(points(many, "forbiddenSoftware"), 15, "einmal je Gerät, nicht je Programm");
  assert.match(many.reasons[0].text, /A, B, C und 1 weiteres/);
});

test("Garantie abgelaufen: nur Hinweis, kein Abzug", () => {
  const r = score(healthy({ warrantyExpired: true }));
  assert.equal(r.score, 100);
  assert.deepEqual(r.hints.map((h) => h.key), ["warranty"]);
  assert.match(r.hints[0].text, /Garantie abgelaufen/);
});

// --- Summe, Untergrenze, Reihenfolge -------------------------------------------------------------
test("Untergrenze 0, Gründe nach Abzug sortiert, Hauptgrund ist der größte", () => {
  const r = score({
    lastSeenAt: hoursAgo(72), offlineShare7d: 0.5, patches: { highOver30: 1, highOver7: 1, failed: 1 },
    av: { status: "none", threatsOpen: 1 }, backup: { jobs: 1, failed: 1, staleDays: 9 },
    systemDisk: { drive: "C:", freePercent: 3 }, alerts: { high: 2, medium: 0 }, pendingRebootDays: 30,
  });
  assert.equal(r.score, 0);
  assert.equal(r.level, "kritisch");
  assert.equal(r.sign, "✕");
  const pts = r.reasons.map((x) => x.points);
  assert.deepEqual(pts, [...pts].sort((a, b) => b - a));
  assert.equal(hs.mainReason(r.reasons).key, "offline");
  assert.equal(hs.mainReason([]), null);
  assert.ok(keys(r).includes("rebootPending"));
});

test("Stufen: ≥ 85 gut, ≥ 60 beobachten, < 60 kritisch — Zeichen und Wort", () => {
  assert.deepEqual([100, 85, 84, 60, 59, 0].map((s) => hs.levelOf(s).key), ["gut", "gut", "beobachten", "beobachten", "kritisch", "kritisch"]);
  assert.equal(hs.levelOf(70).sign, "!");
  assert.equal(hs.levelOf(70).word, "beobachten");
  assert.equal(hs.levelOf(null), null);
});

// --- Kunde, Trend, Unterschreitung --------------------------------------------------------------
test("Kundenwert: gerundetes Mittel, Zählung je Stufe; ohne Geräte kein Wert", () => {
  const c = hs.customerScore([100, 90, 40, 55]);
  assert.equal(c.score, 71);
  assert.equal(c.devices, 4);
  assert.deepEqual(c.counts, { gut: 2, beobachten: 0, kritisch: 2 });
  assert.equal(c.level, "beobachten");
  assert.equal(hs.customerScore([]), null);
  assert.equal(hs.customerScore([null, undefined]), null);
});

test("Trend: ▲ besser, ▼ schlechter, – unverändert; ohne Vergleichswert keiner", () => {
  assert.deepEqual(hs.trendOf(80, 72), { dir: "up", delta: 8, sign: "▲", word: "besser" });
  assert.deepEqual(hs.trendOf(60, 75), { dir: "down", delta: -15, sign: "▼", word: "schlechter" });
  assert.equal(hs.trendOf(70, 70).word, "unverändert");
  assert.equal(hs.trendOf(70, null), null);
  assert.equal(hs.trendOf(null, 70), null);
});

test("Unterschreitung: nur der Schritt von ≥ 60 auf < 60 zählt", () => {
  assert.equal(hs.droppedBelow(60, 59), true);
  assert.equal(hs.droppedBelow(90, 20), true);
  assert.equal(hs.droppedBelow(59, 40), false, "war schon darunter");
  assert.equal(hs.droppedBelow(null, 40), false, "ohne Vortag kein Ereignis (kein Schwall beim ersten Lauf)");
  assert.equal(hs.droppedBelow(70, 60), false);
});

// --- Tage -----------------------------------------------------------------------------------------
test("Tag in deutscher Ortszeit, Minuten seit Mitternacht, Tage rechnen", () => {
  assert.equal(hs.berlinDay(Date.parse("2026-09-30T22:30:00Z")), "2026-10-01");
  assert.equal(hs.berlinDay(Date.parse("2026-12-31T22:59:00Z")), "2026-12-31");
  assert.equal(hs.berlinMinutes(Date.parse("2026-10-01T03:30:00Z")), 5 * 60 + 30);
  assert.equal(hs.addDays("2026-10-01", -1), "2026-09-30");
  assert.equal(hs.addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(hs.addDays("2026-10-01", 30), "2026-10-31");
});

test("Verlauf: 30 Tage bis heute, Lücken als null", () => {
  const s = hs.historySeries([{ day: "2026-09-30", score: 80 }, { day: "2026-09-02", score: 90 }, { day: "2026-08-01", score: 10 }], { today: "2026-10-01", days: 30 });
  assert.equal(s.length, 30);
  assert.deepEqual(s[0], { day: "2026-09-02", score: 90 });
  assert.deepEqual(s[28], { day: "2026-09-30", score: 80 });
  assert.deepEqual(s[29], { day: "2026-10-01", score: null });
  assert.equal(s.filter((p) => p.score !== null).length, 2);
});
