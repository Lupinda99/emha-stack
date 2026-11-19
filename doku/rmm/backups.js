"use strict";
// Backup-Überwachung als Integration (Welle 2, 2026-09-30) — die reinen Regeln, ohne Datenbank.
// Datenbankseite: backup-engine.js, Routen: backup-routes.js, Parser: lib/backup-parse.js.
//
// Ampel je Job (immer mit Wort, nie nur Farbe):
//   Erfolgreich · Warnung · Fehler · Überfällig · Unbekannt (+ „Nicht überwacht" für Jobs, die man
//   bewusst herausgenommen hat, deren Zeitplan im Sicherungsprogramm aus ist oder die nicht mehr
//   gemeldet werden).
// Reihenfolge der Prüfung: Fehler vor Überfällig vor Warnung. „Letzte erfolgreiche Sicherung"
// zählt auch Läufe mit Warnung — Veeam legt dabei einen Wiederherstellungspunkt an; Warnungen
// alarmieren gesondert, wenn sie sich wiederholen (backupWarnAfter).
// Alle Zeitvergleiche in absoluten Millisekunden: die Zeitumstellung verschiebt nichts (ein
// täglicher Lauf um 22 Uhr liegt im Herbst 25 h auseinander — die Vorgabe 26 h trägt das).
const parse = require("../lib/backup-parse");

const STATUS = {
  ok:      { label: "Erfolgreich", kind: "ok", order: 4 },
  warning: { label: "Warnung", kind: "warn", order: 2 },
  failed:  { label: "Fehler", kind: "danger", order: 0 },
  overdue: { label: "Überfällig", kind: "danger", order: 1 },
  unknown: { label: "Unbekannt", kind: "info", order: 3 },
  off:     { label: "Nicht überwacht", kind: "info", order: 5 },
};
const RESULT_LABELS = { success: "erfolgreich", warning: "mit Warnung", failed: "fehlgeschlagen", running: "läuft", none: "noch kein Lauf" };
const PRODUCT_STATE_LABELS = {
  ok: "gefunden", not_installed: "nicht installiert", not_configured: "installiert, kein Sicherungsplan",
  error: "nicht lesbar", unknown: "unbekannt",
};
// Jobarten aus Veeam (JobType) und dem Skript, in Worten.
const JOB_TYPE_LABELS = {
  backup: "Sicherung", replica: "Replikation", backupsync: "Sicherungskopie", backupcopy: "Sicherungskopie",
  simplebackupcopypolicy: "Sicherungskopie", simplebackupcopyworker: "Sicherungskopie",
  endpointbackup: "Agent-Sicherung", epagentbackup: "Agent-Sicherung", epagentpolicy: "Agent-Sicherung", epagentmanagement: "Agent-Sicherung",
  nasbackup: "Dateifreigaben", nasbackupcopy: "Dateifreigaben (Kopie)", vmtapebackup: "Band", filetapebackup: "Band",
  zeitplan: "Sicherungsplan",
};
// Die ältere Check-Vorlage „Backup-Überwachung Server" (checks.js CHECK_TEMPLATES.backup,
// rmm_checks.template_key 'backup'). Überwacht die Datensicherung ein Gerät schon, schweigt sie dort:
// ihr Urteil wird „in Ordnung" mit diesem Wert (sichtbar am Check-Zustand), ein offener Alarm
// schließt sich — so gibt es je Sicherungsproblem genau einen Alarm, auch wenn niemand die Vorlage
// entfernt.
// rmm_checks.template_key trägt je Check den Schlüssel des VORLAGENEINTRAGS (rmm-routes.js, etwa
// „bak-wsb-failed"), nicht die Vorlagen-ID — bis 2026-09-30 wurde hier „backup" verglichen, und die
// Unterdrückung griff bei echten Vorlagen-Checks nie. Die Schlüssel kommen aus der Definition.
const LEGACY_TEMPLATE = "backup";
const LEGACY_KEYS = new Set(require("./checks").CHECK_TEMPLATES[LEGACY_TEMPLATE].checks.map((c) => c.key));
const SUPERSEDED_VALUE = "unterdrückt: die Datensicherung (RMM › Datensicherung) überwacht dieses Gerät — die Check-Vorlage ist hier entbehrlich";
function supersedes(check, deviceId, covered) {
  return Boolean(check && LEGACY_KEYS.has(check.template_key) && covered && covered.has(deviceId));
}
function supersededVerdict(now = new Date()) {
  return { failed: false, value: SUPERSEDED_VALUE, sampleAt: now };
}

const SERVER_ROLES = new Set(["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]);
const DISCOVERY_MINUTES = 24 * 60;
const STRIP_RUNS = 14;
const HOUR = 3600000;

const ms = (d) => (d ? new Date(d).getTime() : null);

function jobTypeLabel(type) {
  const k = String(type || "").toLowerCase().replace(/[^a-z]/g, "");
  return JOB_TYPE_LABELS[k] || String(type || "");
}

// Richtlinienwerte (policies.js, Gruppe „Datensicherung") mit Rückfall auf die Vorgaben.
function settingsFrom(values = {}) {
  const int = (v, d, lo, hi) => (Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);
  return {
    mode: ["off", "auto", "on"].includes(values.backupMonitor) ? values.backupMonitor : "auto",
    intervalMinutes: int(values.backupIntervalMinutes, 120, 30, 1440),
    maxAgeHours: int(values.backupMaxAgeHours, 26, 1, 720),
    warnAfter: int(values.backupWarnAfter, 3, 1, 10),
    ticket: values.backupTicket !== false,
  };
}

// Ohne neues Ergebnis nach drei Abfrageintervallen (+ 15 min Luft) ist der Stand nicht mehr aktuell.
function staleAfterMs(intervalMinutes) {
  return (3 * Math.max(30, Number(intervalMinutes) || 120) + 15) * 60000;
}

function hasProducts(products) {
  return Object.values(products || {}).some((p) => p && p.state === "ok");
}

// Wie oft das Gerät gefragt wird. mode auto: Server immer im Intervall, andere Geräte einmal am Tag
// (Suche), im Intervall erst, wenn dort ein Sicherungsprodukt gefunden wurde. null = gar nicht.
function pollInterval(values, { role, products } = {}) {
  const s = settingsFrom(values);
  if (s.mode === "off") return null;
  if (s.mode === "on" || SERVER_ROLES.has(role) || hasProducts(products)) return s.intervalMinutes;
  return DISCOVERY_MINUTES;
}

function monitoringLabel(values, ctx) {
  const iv = pollInterval(values, ctx);
  if (iv === null) return "aus";
  if (iv === DISCOVERY_MINUTES && settingsFrom(values).intervalMinutes !== DISCOVERY_MINUTES) return "sucht einmal am Tag nach Sicherungsprogrammen";
  return iv % 60 === 0 ? `alle ${iv / 60} h` : `alle ${iv} min`;
}

function hoursText(h) {
  if (h === null || h === undefined || !Number.isFinite(h)) return "?";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} Tagen`;
}

function verdict(status, reason, extra = {}) {
  return { status, label: STATUS[status].label, kind: STATUS[status].kind, reason, alert: null, hold: false, ...extra };
}

// Urteil über einen Job. job: Zeile aus rmm_backup_jobs. lastResultAt: wann das Gerät zuletzt ein
// auswertbares Ergebnis geliefert hat (rmm_backup_agents.last_result_at).
//   alert: null | { type: failed|overdue|warning, severity: error|warning }
//   hold: true = der Stand ist nicht aktuell — einen offenen Alarm weder öffnen noch schließen.
function evaluate(job, { values = {}, now = new Date(), lastResultAt = null } = {}) {
  const s = settingsFrom(values);
  const maxAge = Number(job.max_age_hours) || s.maxAgeHours;
  const t = now instanceof Date ? now.getTime() : Number(now);
  const base = { maxAgeHours: maxAge, ownMaxAge: Boolean(job.max_age_hours) };
  if (job.monitored === false) return verdict("off", "von Hand aus der Überwachung genommen", base);
  if (job.missing) return verdict("off", "wird vom Gerät nicht mehr gemeldet (gelöscht oder umbenannt)", base);
  if (job.schedule_enabled === false && job.last_result !== "failed") return verdict("off", "Zeitplan im Sicherungsprogramm ausgeschaltet", base);

  const lastOk = ms(job.last_success_at);
  const ageHours = lastOk === null ? null : (t - lastOk) / HOUR;
  base.ageHours = ageHours;
  const msg = job.last_message ? `: ${String(job.last_message).slice(0, 200)}` : "";
  let v;
  if (job.last_result === "failed") {
    const n = Number(job.fail_streak) || 1;
    v = verdict("failed", `letzter Lauf fehlgeschlagen${n > 1 ? ` (${n}× in Folge)` : ""}${msg}`, { ...base, alert: { type: "failed", severity: "error" } });
  } else if (lastOk === null) {
    const since = (t - (ms(job.first_seen_at) || t)) / HOUR;
    v = since >= maxAge
      ? verdict("overdue", `seit ${hoursText(since)} keine erfolgreiche Sicherung gemeldet (erlaubt: ${maxAge} h)`, { ...base, alert: { type: "overdue", severity: "error" } })
      : verdict("unknown", "noch kein abgeschlossener Lauf gemeldet", { ...base, hold: true });
  } else if (ageHours > maxAge) {
    v = verdict("overdue", `letzte erfolgreiche Sicherung vor ${hoursText(ageHours)} (erlaubt: ${maxAge} h)`, { ...base, alert: { type: "overdue", severity: "error" } });
  } else if (job.last_result === "warning") {
    const n = Number(job.warn_streak) || 1;
    v = verdict("warning", `letzter Lauf mit Warnung${n > 1 ? ` (${n}× in Folge)` : ""}${msg}`,
      { ...base, alert: n >= s.warnAfter ? { type: "warning", severity: "warning" } : null });
  } else {
    v = verdict("ok", `letzte erfolgreiche Sicherung vor ${hoursText(ageHours)}`, base);
  }
  // Nicht aktuell: „alles gut" können wir dann nicht mehr sagen. Fehler und Überfällig bleiben —
  // die Lücke ist belegt, auch wenn das Gerät gerade schweigt.
  const last = ms(lastResultAt);
  if ((v.status === "ok" || v.status === "warning") && (last === null || t - last > staleAfterMs(s.intervalMinutes))) {
    return verdict("unknown", last === null ? "noch kein Ergebnis vom Gerät" : `kein aktuelles Ergebnis vom Gerät seit ${hoursText((t - last) / HOUR)}`, { ...base, hold: true });
  }
  return v;
}

// Was mit dem Alarm des Jobs passiert: open (öffnen oder auf den neuen Grund umstellen), resolve,
// none. alert_state merkt sich den zuletzt geöffneten Grund — ein von Hand aufgelöster Alarm
// öffnet erst beim nächsten Wechsel wieder, nicht bei jedem Takt.
function alarmDecision(job, v) {
  const current = String(job.alert_state || "");
  const desired = v.alert ? v.alert.type : v.hold ? current : "";
  if (desired && desired !== current) return { action: "open", state: desired, severity: v.alert.severity };
  if (!desired && current) return { action: "resolve", state: "" };
  return { action: "none", state: current };
}

function alertTitle(job) {
  return `Datensicherung: ${job.name}`.slice(0, 200);
}

function alertDetail(job, v, { hostname = "" } = {}) {
  const product = parse.PRODUCTS[job.product] || job.product;
  const parts = [`${STATUS[v.status].label}: ${v.reason}.`, `${product}${job.target ? `, Ziel ${job.target}` : ""}${hostname ? `, Gerät ${hostname}` : ""}.`];
  if (job.last_success_at) parts.push(`Letzte erfolgreiche Sicherung: ${fmt(job.last_success_at)}.`);
  parts.push("Der Alarm schließt sich, sobald wieder eine Sicherung erfolgreich gemeldet wird.");
  return parts.join(" ").slice(0, 2000);
}

function fmt(d) {
  return d ? new Date(d).toLocaleString("de-DE", { timeZone: parse.TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "–";
}

// Aus den Läufen (neueste zuerst) den Stand des Jobs ableiten. lsHint: „letzte erfolgreiche" aus
// dem Produkt selbst (Get-WBSummary) — zählt mit, auch wenn der Lauf nicht mehr in der Liste steht.
function summarize(runs, { lsHint = null, prevLastSuccess = null } = {}) {
  const sorted = [...runs].sort((a, b) => ms(b.started_at ?? b.startedAt) - ms(a.started_at ?? a.startedAt));
  const done = sorted.filter((r) => r.result !== "running");
  const last = done[0] || null;
  const streak = (res) => { let n = 0; for (const r of done) { if (r.result !== res) break; n++; } return n; };
  let lastSuccess = null;
  for (const r of done) {
    if (r.result === "success" || r.result === "warning") {
      const at = ms(r.ended_at ?? r.endedAt) || ms(r.started_at ?? r.startedAt);
      if (lastSuccess === null || at > lastSuccess) lastSuccess = at;
    }
  }
  for (const extra of [ms(lsHint), ms(prevLastSuccess)]) if (extra !== null && (lastSuccess === null || extra > lastSuccess)) lastSuccess = extra;
  const running = sorted[0] && sorted[0].result === "running" ? sorted[0] : null;
  return {
    lastResult: last ? last.result : "none",
    lastRunAt: last ? new Date(ms(last.started_at ?? last.startedAt)) : null,
    lastDurationSeconds: last ? (last.duration_seconds ?? last.durationSeconds ?? null) : null,
    lastSizeBytes: last ? (last.size_bytes ?? last.sizeBytes ?? null) : null,
    lastMessage: last ? String(last.message || "").slice(0, 300) : "",
    lastSuccessAt: lastSuccess === null ? null : new Date(lastSuccess),
    failStreak: streak("failed"),
    warnStreak: streak("warning"),
    running: Boolean(running),
  };
}

// Anzeige „Letzte erfolgreiche Sicherung" (Live-Test 2026-09-30, B7): der Start des letzten Laufs mit
// Ergebnis Erfolg — eine Warnung ist keine erfolgreiche Sicherung und steht getrennt. `agg` kommt aus
// rmm_backup_runs: { clean: Start des letzten Erfolgs, warn: Start der letzten Warnung } (oder null).
// Ohne Lauf im Verlauf (Windows-Server-Sicherung nennt nur „zuletzt erfolgreich") gilt der Wert des
// Programms; ist er nur durch eine Warnung erklaerbar, bleibt es bei „keine". `last_success_at` in der
// Tabelle bleibt unveraendert: sie treibt die Ueberfaellig-Pruefung (Warnung zaehlt als durchgefuehrt).
function successView(agg, lastSuccessAt) {
  const clean = agg && agg.clean ? new Date(agg.clean) : null;
  const warn = agg && agg.warn ? new Date(agg.warn) : null;
  let lastSuccess = clean;
  if (!clean && !warn && lastSuccessAt) lastSuccess = new Date(lastSuccessAt);
  const warningAfter = Boolean(warn && (!lastSuccess || warn > lastSuccess));
  return { lastSuccessAt: lastSuccess, lastWarningAt: warn, warningAfterSuccess: warningAfter };
}

// Die letzten 14 Läufe als Leiste, ältester links. Jede Zelle trägt ein Zeichen und ein Wort.
const STRIP_SIGN = { success: "✓", warning: "!", failed: "✕", running: "▸" };
function strip(runs, n = STRIP_RUNS) {
  return [...runs]
    .sort((a, b) => ms(b.started_at ?? b.startedAt) - ms(a.started_at ?? a.startedAt))
    .slice(0, n)
    .reverse()
    .map((r) => ({ at: new Date(ms(r.started_at ?? r.startedAt)).toISOString(), result: r.result, sign: STRIP_SIGN[r.result] || "–", label: RESULT_LABELS[r.result] || r.result }));
}

// Monatsbericht: Läufe je Job im Zeitraum [from, to).
function monthStats(runs, { from, to }) {
  const inMonth = runs.filter((r) => { const t = ms(r.started_at ?? r.startedAt); return t >= ms(from) && t < ms(to) && r.result !== "running"; });
  const count = (res) => inMonth.filter((r) => r.result === res).length;
  const total = inMonth.length;
  const good = count("success") + count("warning");
  return { total, success: count("success"), warning: count("warning"), failed: count("failed"), rate: total ? Math.round((good / total) * 100) : null };
}

module.exports = {
  successView,
  STATUS, RESULT_LABELS, PRODUCT_STATE_LABELS, JOB_TYPE_LABELS, SERVER_ROLES, DISCOVERY_MINUTES, STRIP_RUNS,
  settingsFrom, staleAfterMs, hasProducts, pollInterval, monitoringLabel, evaluate, alarmDecision,
  alertTitle, alertDetail, summarize, strip, monthStats, jobTypeLabel, hoursText, fmt,
  LEGACY_TEMPLATE, LEGACY_KEYS, SUPERSEDED_VALUE, supersedes, supersededVerdict,
};
