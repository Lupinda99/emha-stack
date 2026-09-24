// rmm-monthly-report.js — RMM-Monatsbericht (Ausbau-Playbook 2026-09-24, Paket E): reine
// Bausteine ohne Datenbank — Monatsrechnung, Bewertung von Geräten/Platten, Mailtext, Dateiname.
// Die Datenbankabfragen und der PDF-Aufbau stehen in ../rmm-monthly-report-routes.js, der
// Cron-Versand ebenda (createMonthlyReportJob), nach demselben Muster wie deadline-digest.js.
"use strict";

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];
const SEVERITY_LABEL = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
const SEVERITY_ORDER = ["critical", "error", "warning", "info"];

// Wie der Standard-Check "Agent seit 30 min offline" (migrations/011_checks_alerts.sql) und die
// Offline-Kachel der RMM-Übersicht (/api/rmm/overview): ein Gerät gilt hier als online, wenn es
// sich innerhalb dieser Frist gemeldet hat.
const ONLINE_THRESHOLD_MIN = 30;
// Wie assess() in rmm-report.js (Compliance-Bericht): unter 5 % frei ist ein Verstoß, unter 15 %
// eine Warnung — dieselben Schwellen, damit ein Gerät im Monatsbericht nicht anders bewertet wird
// als im Compliance-Bericht.
const DISK_FAIL_PCT = 5;
const DISK_WARN_PCT = 15;

function berlinParts(now) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), hour: Number(get("hour")), minute: Number(get("minute")) };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function parseMonthKey(key) {
  const m = MONTH_RE.exec(String(key || "").trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]) };
}

function monthKeyOf(now = Date.now()) {
  const p = berlinParts(now);
  return `${p.year}-${pad2(p.month)}`;
}

// Vormonat, in Berliner Ortszeit gerechnet — die Vorgabe, wenn kein Monat gewählt wurde
// (Auftrag: "Vormonat als Vorgabe").
function previousMonthKey(now = Date.now()) {
  const p = berlinParts(now);
  const month = p.month === 1 ? 12 : p.month - 1;
  const year = p.month === 1 ? p.year - 1 : p.year;
  return `${year}-${pad2(month)}`;
}

function monthLabel(key) {
  const p = parseMonthKey(key);
  if (!p) return String(key || "");
  return `${MONTH_NAMES[p.month - 1]} ${p.year}`;
}

// Grenzen als UTC-Zeitpunkte — die Datenbankspalten sind TIMESTAMPTZ-Zeitpunkte, kein Kalendertag
// in Berliner Zeit. Auf einen Monat gerundet ist der Unterschied zur exakten Berliner Mitternacht
// nie mehr als eine Stunde (Sommer-/Winterzeit) — für einen Monatsbericht unerheblich.
function monthBounds(key) {
  const p = parseMonthKey(key);
  if (!p) return null;
  const start = new Date(Date.UTC(p.year, p.month - 1, 1));
  const end = new Date(Date.UTC(p.month === 12 ? p.year + 1 : p.year, p.month === 12 ? 0 : p.month, 1));
  return { start, end };
}

// "in der Zukunft" heißt: der Monat liegt nach dem laufenden Berliner Monat.
function isFutureMonth(key, now = Date.now()) {
  const p = parseMonthKey(key);
  if (!p) return false;
  const cur = berlinParts(now);
  return p.year > cur.year || (p.year === cur.year && p.month > cur.month);
}

function classifyOnline(lastContactIso, now = Date.now()) {
  if (!lastContactIso) return { state: "unknown", label: "nie gemeldet" };
  const ms = new Date(now).getTime() - new Date(lastContactIso).getTime();
  if (ms < 0) return { state: "online", label: "online" };
  const minutes = ms / 60000;
  if (minutes <= ONLINE_THRESHOLD_MIN) return { state: "online", label: "online" };
  const hours = minutes / 60;
  const label = hours < 48 ? `zuletzt vor ${Math.round(hours)} h` : `zuletzt vor ${Math.round(hours / 24)} Tagen`;
  return { state: "offline", label };
}

// Laufwerke unter der Warnschwelle, am knappsten zuerst. `disks` ist das JSONB-Feld aus
// rmm_device_metrics: [{ drive, freeGb, totalGb }].
function diskWarnings(disks) {
  const list = Array.isArray(disks) ? disks : [];
  const out = [];
  for (const d of list) {
    const total = Number(d && d.totalGb);
    const free = Number(d && d.freeGb);
    if (!(total > 0) || !Number.isFinite(free)) continue;
    const pct = (free / total) * 100;
    if (pct >= DISK_WARN_PCT) continue;
    out.push({ drive: (d && d.drive) || "?", freeGb: free, totalGb: total, pct, status: pct < DISK_FAIL_PCT ? "fail" : "warn" });
  }
  return out.sort((a, b) => a.pct - b.pct);
}

// BitLocker meldet einen Klartext-Status vom Agenten (z. B. "Aktiviert", "Deaktiviert",
// "TeilweiseVerschlüsselt") — wie assess() in rmm-report.js: nur "Aktiviert" gilt als in Ordnung.
function bitlockerStatus(text) {
  const v = String(text || "");
  if (!v) return { state: "unknown", label: "keine Daten" };
  return v === "Aktiviert" ? { state: "ok", label: v } : { state: "warn", label: v };
}

function boolStatus(value, yes, no) {
  if (value === true) return { state: "ok", label: yes };
  if (value === false) return { state: "fail", label: no };
  return { state: "unknown", label: "keine Daten" };
}

function sanitizeFilePart(s) {
  const cleaned = String(s || "")
    .replace(/[^\p{L}\p{N} _-]+/gu, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return cleaned || "Bericht";
}

function reportFileName(customerName, monthKey) {
  return `RMM-Monatsbericht_${sanitizeFilePart(customerName)}_${monthKey}.pdf`;
}

// Text der Mail (Vertrag Einstellungen 5.3, `doku.rmm_report_monthly`) — der Anhang ist das PDF,
// der Text bleibt eine kurze Zusammenfassung ohne Details (keine Gerätenamen, keine Einzelalarme
// — die stehen im PDF).
function buildMailText(report, { baseUrl } = {}) {
  const bySeverity = SEVERITY_ORDER.filter((s) => report.alerts.byMonthSeverity[s])
    .map((s) => `${report.alerts.byMonthSeverity[s]} ${SEVERITY_LABEL[s]}`)
    .join(", ");
  const lines = [
    `RMM-Monatsbericht für ${report.customer.name} — ${monthLabel(report.month)}.`,
    "",
    `Geräte: ${report.devices.total} (${report.devices.online} online, ${report.devices.offline} offline).`,
    `Updates installiert im Monat: ${report.patching.installedTotal}.`,
    `Alarme im Monat: ${report.alerts.monthTotal}${bySeverity ? ` (${bySeverity})` : ""}, davon ${report.alerts.openNow} noch offen.`,
    `Speicherplatz knapp: ${report.disk.count} Laufwerk${report.disk.count === 1 ? "" : "e"}.`,
  ];
  if (baseUrl) lines.push("", `Ansehen: ${baseUrl}/#/kunden/${report.customer.id}/bericht`);
  return lines.join("\n");
}

module.exports = {
  MONTH_RE, SEVERITY_LABEL, SEVERITY_ORDER, ONLINE_THRESHOLD_MIN, DISK_FAIL_PCT, DISK_WARN_PCT,
  berlinParts, parseMonthKey, monthKeyOf, previousMonthKey, monthLabel, monthBounds, isFutureMonth,
  classifyOnline, diskWarnings, bitlockerStatus, boolStatus, sanitizeFilePart, reportFileName, buildMailText,
};
