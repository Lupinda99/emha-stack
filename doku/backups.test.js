// Regeln der Backup-Überwachung (backups.js): Ampel je Job, Überfällig inkl. Zeitumstellung,
// Frische, Alarmentscheidung, Zusammenfassung der Läufe, Abfrageintervall, Monatszahlen. Rein.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const b = require("./rmm/backups");
const policies = require("./rmm/policies");

const H = 3600000;
const at = (iso) => new Date(iso);
const job = (x = {}) => ({
  id: 1, name: "Server täglich", product: "veeam_br", monitored: true, missing: false, schedule_enabled: true,
  last_result: "success", last_success_at: null, fail_streak: 0, warn_streak: 0, max_age_hours: null,
  first_seen_at: "2026-09-01T00:00:00Z", alert_state: "", last_message: "", ...x,
});
const fresh = (now) => new Date(now.getTime() - 10 * 60000);

test("Ampel: Erfolgreich, Warnung, Fehler, Überfällig, Unbekannt, Nicht überwacht — immer mit Wort", () => {
  const now = at("2026-09-30T08:00:00Z");
  const ev = (x, ctx = {}) => b.evaluate(job(x), { now, lastResultAt: fresh(now), ...ctx });
  const ok = ev({ last_success_at: "2026-09-29T20:40:00Z" });
  assert.equal(ok.status, "ok");
  assert.equal(ok.label, "Erfolgreich");
  assert.equal(ok.alert, null);
  const warn = ev({ last_result: "warning", warn_streak: 1, last_success_at: "2026-09-29T20:40:00Z" });
  assert.equal(warn.label, "Warnung");
  assert.equal(warn.alert, null, "eine Warnung allein alarmiert nicht");
  const warn3 = ev({ last_result: "warning", warn_streak: 3, last_success_at: "2026-09-29T20:40:00Z" });
  assert.deepEqual(warn3.alert, { type: "warning", severity: "warning" });
  assert.match(warn3.reason, /3× in Folge/);
  const failed = ev({ last_result: "failed", fail_streak: 2, last_message: "Repository voll", last_success_at: "2026-09-29T20:40:00Z" });
  assert.equal(failed.label, "Fehler");
  assert.deepEqual(failed.alert, { type: "failed", severity: "error" });
  assert.match(failed.reason, /2× in Folge\): Repository voll/);
  const overdue = ev({ last_success_at: "2026-09-28T20:00:00Z" });
  assert.equal(overdue.label, "Überfällig");
  assert.deepEqual(overdue.alert, { type: "overdue", severity: "error" });
  assert.match(overdue.reason, /vor 36 h \(erlaubt: 26 h\)/);
  assert.equal(ev({ monitored: false }).label, "Nicht überwacht");
  assert.equal(ev({ missing: true }).status, "off");
  assert.equal(ev({ schedule_enabled: false, last_success_at: "2026-09-01T00:00:00Z" }).status, "off", "Zeitplan aus: kein Überfällig");
  assert.equal(ev({ schedule_enabled: false, last_result: "failed" }).status, "failed", "Fehler zeigt er trotzdem");
  for (const v of [ok, warn, failed, overdue]) assert.ok(b.STATUS[v.status].label && ["ok", "warn", "danger", "info"].includes(v.kind));
});

test("Überfällig: Fehler geht vor, Warnungen zählen als Sicherung, eigene Schwelle je Job, neuer Job wartet", () => {
  const now = at("2026-09-30T08:00:00Z");
  const ev = (x, values = {}) => b.evaluate(job(x), { now, values, lastResultAt: fresh(now) });
  assert.equal(ev({ last_result: "failed", last_success_at: "2026-09-20T00:00:00Z" }).status, "failed");
  assert.equal(ev({ last_result: "warning", warn_streak: 1, last_success_at: "2026-09-29T20:00:00Z" }).status, "warning");
  assert.equal(ev({ last_success_at: "2026-09-28T20:00:00Z", max_age_hours: 48 }).status, "ok", "eigene Schwelle 48 h");
  assert.equal(ev({ last_success_at: "2026-09-28T20:00:00Z" }, { backupMaxAgeHours: 48 }).status, "ok", "Schwelle aus der Richtlinie");
  assert.equal(ev({ last_success_at: "2026-09-29T20:00:00Z", max_age_hours: 6 }).status, "overdue");
  // Noch nie erfolgreich: erst Unbekannt (ohne Alarm), nach der Schwelle ab Erstsichtung Überfällig.
  const young = ev({ last_result: "none", first_seen_at: "2026-09-30T02:00:00Z" });
  assert.equal(young.status, "unknown");
  assert.equal(young.hold, true);
  const never = ev({ last_result: "none", first_seen_at: "2026-09-28T02:00:00Z" });
  assert.equal(never.status, "overdue");
  assert.match(never.reason, /keine erfolgreiche Sicherung gemeldet/);
});

test("Zeitumstellung: täglicher Lauf um 22 Uhr liegt im Herbst 25 h, im Frühjahr 23 h auseinander", () => {
  // 24.10.2026 22:00 Sommerzeit (20:00Z) → 25.10.2026 22:00 Winterzeit (21:00Z): 25 h.
  const lastOk = "2026-10-24T20:00:00Z";
  const nowAutumn = at("2026-10-25T21:30:00Z"); // 22:30 Ortszeit, der Lauf von heute ist noch nicht gemeldet
  const autumn = b.evaluate(job({ last_success_at: lastOk }), { now: nowAutumn, lastResultAt: fresh(nowAutumn) });
  assert.equal(autumn.status, "ok", "26 h Vorgabe tragen die 25-h-Nacht");
  assert.equal(b.evaluate(job({ last_success_at: lastOk, max_age_hours: 24 }), { now: nowAutumn, lastResultAt: fresh(nowAutumn) }).status, "overdue",
    "mit 24 h schlüge dieselbe Nacht fälschlich an — deshalb die Vorgabe 26 h");
  // Frühjahr: 28.03.2026 22:00 Winterzeit (21:00Z) → 29.03.2026 22:00 Sommerzeit (20:00Z): 23 h.
  const nowSpring = at("2026-03-30T00:30:00Z"); // 02:30 Ortszeit am Montag, 27,5 h nach dem Samstagslauf
  const spring = b.evaluate(job({ last_success_at: "2026-03-28T21:00:00Z" }), { now: nowSpring, lastResultAt: fresh(nowSpring) });
  assert.equal(spring.status, "overdue", "Sonntagslauf fehlt: nach 27,5 h überfällig, unabhängig von der Umstellung");
  const springOk = b.evaluate(job({ last_success_at: "2026-03-29T20:00:00Z" }), { now: nowSpring, lastResultAt: fresh(nowSpring) });
  assert.equal(springOk.status, "ok");
});

test("Frische: ohne neues Ergebnis wird Erfolgreich/Warnung zu Unbekannt (hold), Fehler/Überfällig bleiben", () => {
  const now = at("2026-09-30T08:00:00Z");
  const old = new Date(now.getTime() - 7 * H); // 3 × 120 min + 15 = 6,25 h
  const ok = b.evaluate(job({ last_success_at: "2026-09-29T20:40:00Z" }), { now, lastResultAt: old });
  assert.equal(ok.status, "unknown");
  assert.equal(ok.hold, true);
  assert.match(ok.reason, /kein aktuelles Ergebnis vom Gerät seit 7 h/);
  assert.equal(b.evaluate(job({ last_success_at: "2026-09-29T20:40:00Z" }), { now, lastResultAt: new Date(now.getTime() - 5 * H) }).status, "ok");
  assert.equal(b.evaluate(job({ last_success_at: "2026-09-29T20:40:00Z" }), { now, lastResultAt: old, values: { backupIntervalMinutes: 240 } }).status, "ok", "längeres Intervall, längere Frist");
  assert.equal(b.evaluate(job({ last_result: "failed", last_success_at: "2026-09-29T20:40:00Z" }), { now, lastResultAt: old }).status, "failed");
  assert.equal(b.evaluate(job({ last_success_at: "2026-09-27T20:40:00Z" }), { now, lastResultAt: old }).status, "overdue");
  assert.equal(b.evaluate(job({ last_success_at: "2026-09-29T20:40:00Z" }), { now, lastResultAt: null }).status, "unknown");
});

test("Alarmentscheidung: öffnen bei neuem Grund, halten bei Unbekannt, schließen bei Erholung — kein Wiederöffnen je Takt", () => {
  const V = (status, alert = null, hold = false) => ({ status, alert, hold });
  const failed = V("failed", { type: "failed", severity: "error" });
  assert.deepEqual(b.alarmDecision({ alert_state: "" }, failed), { action: "open", state: "failed", severity: "error" });
  assert.deepEqual(b.alarmDecision({ alert_state: "failed" }, failed), { action: "none", state: "failed" }, "von Hand aufgelöst: nicht wieder öffnen");
  assert.deepEqual(b.alarmDecision({ alert_state: "failed" }, V("overdue", { type: "overdue", severity: "error" })), { action: "open", state: "overdue", severity: "error" });
  assert.deepEqual(b.alarmDecision({ alert_state: "overdue" }, V("unknown", null, true)), { action: "none", state: "overdue" });
  assert.deepEqual(b.alarmDecision({ alert_state: "overdue" }, V("ok")), { action: "resolve", state: "" });
  assert.deepEqual(b.alarmDecision({ alert_state: "warning" }, V("warning")), { action: "resolve", state: "" }, "Warnung unter der Schwelle");
  assert.deepEqual(b.alarmDecision({ alert_state: "failed" }, V("off")), { action: "resolve", state: "" });
  assert.deepEqual(b.alarmDecision({ alert_state: "" }, V("ok")), { action: "none", state: "" });
});

test("summarize: letzter Lauf, Serien, letzte erfolgreiche (Warnung zählt, Hinweis aus dem Produkt), läuft gerade", () => {
  const runs = [
    { started_at: "2026-09-27T20:00:00Z", ended_at: "2026-09-27T20:30:00Z", result: "success", duration_seconds: 1800, size_bytes: 10 },
    { started_at: "2026-09-28T20:00:00Z", ended_at: "2026-09-28T20:30:00Z", result: "warning", duration_seconds: 1800, size_bytes: 11 },
    { started_at: "2026-09-29T20:00:00Z", ended_at: "2026-09-29T20:05:00Z", result: "failed", duration_seconds: 300, size_bytes: null, message: "Ziel voll" },
    { started_at: "2026-09-30T07:30:00Z", ended_at: null, result: "running" },
  ];
  const s = b.summarize(runs);
  assert.equal(s.lastResult, "failed");
  assert.equal(s.failStreak, 1);
  assert.equal(s.warnStreak, 0);
  assert.equal(s.lastSuccessAt.toISOString(), "2026-09-28T20:30:00.000Z");
  assert.equal(s.lastMessage, "Ziel voll");
  assert.equal(s.running, true);
  assert.equal(b.summarize(runs, { lsHint: "2026-09-29T21:00:00Z" }).lastSuccessAt.toISOString(), "2026-09-29T21:00:00.000Z");
  assert.equal(b.summarize([], { prevLastSuccess: "2026-09-01T00:00:00Z" }).lastSuccessAt.toISOString(), "2026-09-01T00:00:00.000Z", "alte Läufe gelöscht: Wert bleibt");
  assert.equal(b.summarize([]).lastResult, "none");
  const w = b.summarize([{ started_at: "2026-09-29T00:00:00Z", result: "warning" }, { started_at: "2026-09-28T00:00:00Z", result: "warning" }, { started_at: "2026-09-27T00:00:00Z", result: "success" }]);
  assert.equal(w.warnStreak, 2);
});

test("Laufleiste: höchstens 14, ältester links, Zeichen und Wort je Zelle", () => {
  const runs = Array.from({ length: 20 }, (_, i) => ({ started_at: new Date(Date.UTC(2026, 8, 1 + i, 20)).toISOString(), result: i === 19 ? "failed" : i === 18 ? "warning" : "success" }));
  const s = b.strip(runs);
  assert.equal(s.length, 14);
  assert.equal(s[0].at, "2026-09-07T20:00:00.000Z");
  assert.deepEqual(s.slice(-2).map((x) => [x.sign, x.label]), [["!", "mit Warnung"], ["✕", "fehlgeschlagen"]]);
});

test("Abfrageintervall: aus, Server, Arbeitsplatz ohne/mit Sicherungsprogramm, alle Geräte", () => {
  assert.equal(b.pollInterval({ backupMonitor: "off" }, { role: "windows-server" }), null);
  assert.equal(b.pollInterval({}, { role: "domain-controller" }), 120);
  assert.equal(b.pollInterval({ backupIntervalMinutes: 60 }, { role: "hyper-v-host" }), 60);
  assert.equal(b.pollInterval({}, { role: "windows-workstation" }), 24 * 60, "Arbeitsplatz: einmal am Tag suchen");
  assert.equal(b.pollInterval({}, { role: "windows-notebook", products: { veeam_agent: { state: "ok" } } }), 120);
  assert.equal(b.pollInterval({ backupMonitor: "on" }, { role: "windows-workstation" }), 120);
  assert.equal(b.monitoringLabel({}, { role: "windows-workstation" }), "sucht einmal am Tag nach Sicherungsprogrammen");
  assert.equal(b.monitoringLabel({}, { role: "windows-server" }), "alle 2 h");
});

test("Richtlinie: Schlüssel im Katalog, Vorgaben 26 h / 3 Warnungen / 120 min, Prüfung der Grenzen", () => {
  const s = policies.SETTINGS;
  for (const k of ["backupMonitor", "backupIntervalMinutes", "backupMaxAgeHours", "backupWarnAfter", "backupTicket"]) {
    assert.ok(s[k], k);
    assert.equal(s[k].group, "Datensicherung");
    assert.ok(!s[k].agent, `${k} bleibt auf dem Server`);
  }
  assert.equal(s.backupMaxAgeHours.default, 26);
  assert.equal(s.backupWarnAfter.default, 3);
  assert.equal(s.backupIntervalMinutes.default, 120);
  assert.equal(s.backupMonitor.default, "auto");
  assert.equal(policies.validateLayer({ backupMonitor: "on", backupMaxAgeHours: 48 }).error, undefined);
  assert.ok(policies.validateLayer({ backupMaxAgeHours: 0 }).error);
  assert.ok(policies.validateLayer({ backupIntervalMinutes: 5 }).error);
  assert.ok(policies.validateLayer({ backupMonitor: "immer" }).error);
  const d = b.settingsFrom({});
  assert.deepEqual(d, { mode: "auto", intervalMinutes: 120, maxAgeHours: 26, warnAfter: 3, ticket: true });
});

test("Monatszahlen: nur Läufe im Monat, laufende nicht, Quote mit Warnungen", () => {
  const runs = [
    { started_at: "2026-08-31T20:00:00Z", result: "failed" },
    { started_at: "2026-09-01T20:00:00Z", result: "success" },
    { started_at: "2026-09-02T20:00:00Z", result: "warning" },
    { started_at: "2026-09-03T20:00:00Z", result: "failed" },
    { started_at: "2026-09-30T20:00:00Z", result: "running" },
    { started_at: "2026-10-01T00:00:00Z", result: "success" },
  ];
  assert.deepEqual(b.monthStats(runs, { from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z" }), { total: 3, success: 1, warning: 1, failed: 1, rate: 67 });
  assert.equal(b.monthStats([], { from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z" }).rate, null);
});

test("Alarmtext: Titel stabil je Job, Text mit Grund, Produkt, Ziel, Gerät", () => {
  const j = job({ name: "Exchange und SQL", target: "NAS", last_success_at: "2026-09-29T20:00:00Z" });
  assert.equal(b.alertTitle(j), "Datensicherung: Exchange und SQL");
  const txt = b.alertDetail(j, { status: "overdue", reason: "letzte erfolgreiche Sicherung vor 36 h (erlaubt: 26 h)" }, { hostname: "HV-01" });
  assert.match(txt, /^Überfällig: letzte erfolgreiche Sicherung vor 36 h/);
  assert.match(txt, /Veeam Backup & Replication, Ziel NAS, Gerät HV-01/);
  assert.equal(b.jobTypeLabel("BackupSync"), "Sicherungskopie");
  assert.equal(b.jobTypeLabel("EpAgentBackup"), "Agent-Sicherung");
  assert.equal(b.jobTypeLabel("Unbekannt42"), "Unbekannt42");
});

test("doppelt überwacht: nur Checks der Vorlage „Backup-Überwachung Server“ auf überwachten Geräten schweigen", () => {
  const covered = new Set([7]);
  // Echte Schlüssel aus der Vorlage (so legt rmm-routes.js die Checks an), nicht die Vorlagen-ID.
  const keys = require("./rmm/checks").CHECK_TEMPLATES.backup.checks.map((c) => c.key);
  assert.ok(keys.length >= 1);
  for (const key of keys) assert.equal(b.supersedes({ template_key: key }, 7, covered), true, key);
  assert.equal(b.supersedes({ template_key: keys[0] }, 8, covered), false, "Gerät ohne Datensicherung: alter Check alarmiert weiter");
  assert.equal(b.supersedes({ template_key: "backup" }, 7, covered), false, "die Vorlagen-ID steht nie an einem Check");
  assert.equal(b.supersedes({ template_key: "sec-defender-threat" }, 7, covered), false);
  assert.equal(b.supersedes({ template_key: "security" }, 7, covered), false);
  assert.equal(b.supersedes({ template_key: "" }, 7, covered), false, "eigene Checks bleiben unberührt");
  const v = b.supersededVerdict(new Date("2026-09-30T08:00:00Z"));
  assert.equal(v.failed, false);
  assert.match(v.value, /^unterdrückt: /);
  assert.equal(v.sampleAt.toISOString(), "2026-09-30T08:00:00.000Z");
  assert.equal(require("./rmm/checks").CHECK_TEMPLATES[b.LEGACY_TEMPLATE].label, "Backup-Überwachung Server");
});

test("Letzte erfolgreiche Sicherung = Start des letzten Erfolgs; Warnungen stehen getrennt (B7)", () => {
  const b = require("./rmm/backups");
  // Drei Warnungen nach dem letzten Erfolg: Erfolg bleibt der ältere, die Warnung wird gemeldet.
  const v = b.successView({ clean: "2026-09-26T19:30:00Z", warn: "2026-09-29T19:00:00Z" }, "2026-09-29T19:22:00Z");
  assert.equal(v.lastSuccessAt.toISOString(), "2026-09-26T19:30:00.000Z");
  assert.equal(v.lastWarningAt.toISOString(), "2026-09-29T19:00:00.000Z");
  assert.equal(v.warningAfterSuccess, true);
  // Erfolg nach der Warnung: keine Warnhinweis-Zeile.
  const ok = b.successView({ clean: "2026-09-29T19:30:00Z", warn: "2026-09-28T19:00:00Z" }, null);
  assert.equal(ok.warningAfterSuccess, false);
  // Nur Warnungen, nie ein Erfolg: keine "erfolgreiche" Zeit, der Programmwert (Warnung) zählt nicht.
  const onlyWarn = b.successView({ clean: null, warn: "2026-09-29T19:00:00Z" }, "2026-09-29T19:22:00Z");
  assert.equal(onlyWarn.lastSuccessAt, null);
  assert.equal(onlyWarn.warningAfterSuccess, true);
  // Ohne jeden Lauf im Verlauf (Windows-Server-Sicherung): Wert des Programms.
  const wsb = b.successView(undefined, "2026-09-29T19:18:07Z");
  assert.equal(wsb.lastSuccessAt.toISOString(), "2026-09-29T19:18:07.000Z");
  assert.equal(wsb.lastWarningAt, null);
  // Die Überfällig-Prüfung bleibt bei last_success_at (Warnung zählt als durchgeführt).
  const now = at("2026-09-30T08:00:00Z");
  const warnRun = b.evaluate(job({ last_result: "warning", warn_streak: 1, last_success_at: "2026-09-30T07:00:00Z" }), { now, lastResultAt: fresh(now) });
  assert.equal(warnRun.status, "warning");
});

test("Oberfläche: Spalte heißt „Letzte erfolgreiche Sicherung“, Warnung getrennt, Kacheln haben Abstand zur Tabelle (B6/B7)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "public", "rmm-backup-ui.js"), "utf8");
  assert.match(src, /<th scope="col">Letzte erfolgreiche Sicherung<\/th>/);
  assert.match(src, /danach nur Warnung/);
  assert.match(src, /<dt>Letzte Warnung<\/dt>/);
  assert.match(src, /return `<dl class="facts mt-3">/, "zentrale Abstandsklasse statt Inline-Style");
  assert.doesNotMatch(src, /Letzte erfolgreiche<\/th>/);
});
