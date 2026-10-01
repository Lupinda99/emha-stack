// rmm-monthly-report.js — RMM-Monatsbericht (Ausbau-Playbook 2026-09-24, Paket E, Nachlieferung
// „rmm-bericht2"): reine Bausteine ohne Datenbank — Monatsrechnung, Bewertung von Geräten/Platten,
// Sammelmail-Aufteilung, Mailtext, Dateiname. Die Datenbankabfragen und der PDF-Aufbau stehen in
// ../rmm-monthly-report-routes.js, der Cron-Versand ebenda (createMonthlyReportJob).
"use strict";

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];
const SEVERITY_LABEL = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
const SEVERITY_ORDER = ["critical", "error", "warning", "info"];

// Grenzen der Sammelmail — MÜSSEN mit settings/lib/validate.js' parseAttachments() übereinstimmen
// (MAX_ATTACHMENT_TOTAL, die feste Grenze 20 Anhänge). doku hat zur Laufzeit keinen Zugriff auf
// das settings-Modul (eigener Container), deshalb hier als eigene Konstanten dupliziert, wie schon
// ONLINE_THRESHOLD_MIN/DISK_*_PCT weiter unten dieselben Schwellen wie rmm-report.js dupliziert.
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 20;

// Zeichen je Status — dieselben wie network-plan.js' statusSign() (✓/✕), "–" statt "?" für
// unbekannt, damit ein Statuswort nie allein von der Farbe abhängt (Bauregel 20).
const STATUS_GLYPH = { ok: "✓", fail: "✕", unknown: "–" };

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

// Echte Europe/Berlin-Mitternacht des 1. des Monats und des Folgemonats (Sommer-/Winterzeit
// inbegriffen), end exklusiv — für den Kundenbericht im Service Desk, der Monatsgrenzen wie die
// Ticket-Zahlen in Ortszeit braucht. monthBounds() oben bleibt bewusst bei UTC (RMM-Bericht, Test
// pinnt es); die Verschiebung ist für Kennzahlen eines ganzen Monats sonst unerheblich.
// Die Verschiebung ist stückweise konstant (60/120 min) und wechselt nie um Mitternacht eines
// Monatsersten, daher genügen wenige Annäherungsschritte.
function berlinMidnightUtc(year, month1to12) {
  const target = Date.UTC(year, month1to12 - 1, 1, 0, 0);
  let guess = target;
  for (let i = 0; i < 3; i += 1) {
    const p = berlinParts(guess);
    guess -= Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - target;
  }
  return guess;
}
function berlinMonthBounds(key) {
  const p = parseMonthKey(key);
  if (!p) return null;
  const nextYear = p.month === 12 ? p.year + 1 : p.year;
  const nextMonth = p.month === 12 ? 1 : p.month + 1;
  return { start: new Date(berlinMidnightUtc(p.year, p.month)), end: new Date(berlinMidnightUtc(nextYear, nextMonth)) };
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

// Windows-Firewall (Entscheidung Betreiber, rmm-bericht2): der Agent meldet dafür nur EIN Bit —
// true, wenn ALLE DREI Profile (Domäne, Privat, Öffentlich) an sind (agent/Emha.Collector/
// Collectors/MetricsCollector.cs, "Firewall: alle drei Profile müssen an sein, sonst ist die
// Aussage 'Firewall an' irreführend"). Eine Aufschlüsselung je Profil liefert die Datenbank nicht
// (rmm_device_metrics.firewall_ok ist eine einzelne Spalte, Migration 003) — der Bericht zeigt
// deshalb nur diesen einen zusammengefassten Stand statt erfundener Einzelwerte, "unbekannt" ohne
// Daten (nie geraten).
function firewallStatus(value) {
  if (value === true) return { state: "ok", label: "aktiv" };
  if (value === false) return { state: "fail", label: "nicht aktiv" };
  return { state: "unknown", label: "unbekannt" };
}

// Zeichen + Wort in einer Zelle (Entscheidung Betreiber für die Firewall-Spalte).
function statusCell(status) {
  const s = status || { state: "unknown", label: "unbekannt" };
  return `${STATUS_GLYPH[s.state] || STATUS_GLYPH.unknown} ${s.label}`;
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

// Eine Zeile Übersicht je Kunde (Entscheidung Betreiber, rmm-bericht2: "Geräte, offline, Patches
// offen, Speicher knapp" — bewusst knapper als der frühere Volltext je Kunde, weil die Sammelmail
// mehrere Kunden auf einmal zeigt). Keine Gerätenamen, keine Einzelalarme — die stehen im PDF.
function customerOverviewLine(report) {
  const d = report.devices;
  const diskCount = report.disk.count;
  return `${report.customer.name}: ${d.total} Gerät${d.total === 1 ? "" : "e"} (${d.offline} offline), `
    + `${report.patching.openTotal} Patch${report.patching.openTotal === 1 ? "" : "es"} offen, `
    + `${diskCount} Laufwerk${diskCount === 1 ? "" : "e"} knapp.`;
}

// Betreff der Sammelmail — mit Teilnummer, sobald mehr als ein Teil nötig ist (Grenzen der
// Benachrichtigungs-Anhänge, siehe packReportsByLimit).
function collectiveMailSubject(month, { partIndex = 1, totalParts = 1 } = {}) {
  const suffix = totalParts > 1 ? ` — Teil ${partIndex}/${totalParts}` : "";
  return `RMM-Monatsbericht ${monthLabel(month)}${suffix}`;
}

// Text der Sammelmail (Vertrag Einstellungen 5.3, `doku.rmm_report_monthly`, Entscheidung
// Betreiber rmm-bericht2: EINE Mail an die Abonnenten statt einer je Kunde). `reports` ist bereits
// der Teil, der in dieser Mail steckt (siehe packReportsByLimit) — alphabetisch nach Kundenname,
// damit die Sortierung unabhängig von der internen Verarbeitungsreihenfolge ist.
function buildCollectiveMailText(reports, { baseUrl, month, partIndex = 1, totalParts = 1 } = {}) {
  const sorted = reports.slice().sort((a, b) => a.customer.name.localeCompare(b.customer.name, "de"));
  const totalDevices = sorted.reduce((s, r) => s + r.devices.total, 0);
  const offlineDevices = sorted.reduce((s, r) => s + r.devices.offline, 0);
  const partNote = totalParts > 1 ? ` (Teil ${partIndex}/${totalParts}, wegen der Anzahl/Größe der PDFs aufgeteilt)` : "";
  const lines = [
    `RMM-Monatsbericht ${monthLabel(month)}${partNote}: ${sorted.length} Kunde${sorted.length === 1 ? "" : "n"}, `
      + `${totalDevices} Geräte gesamt (${offlineDevices} offline). Je Kunde ein PDF im Anhang.`,
    "",
  ];
  for (const r of sorted) lines.push(`- ${customerOverviewLine(r)}`);
  if (baseUrl) lines.push("", `Übersicht: ${baseUrl}/#/rmm`);
  return lines.join("\n");
}

// Kunden-PDFs auf Mailteile verteilen ("Teil 1/2 …" statt still Kunden wegzulassen), wenn Anzahl
// oder Gesamtgröße der Anhänge die settings-Grenzen sprengen würden (parseAttachments in
// settings/lib/validate.js: höchstens 20 Anhänge, zusammen höchstens 10 MB). `items` ist eine
// Liste von { ...beliebige Felder, pdfBytes: Zahl }, in der Reihenfolge, in der sie einsortiert
// werden sollen (der Aufrufer sortiert nach Kundenname). Ein einzelnes PDF über der Bytegrenze
// bekommt trotzdem einen eigenen Teil, statt den Kunden ganz zu überspringen — reine Funktion,
// keine Ahnung von Mailversand.
function packReportsByLimit(items, { maxBytes = MAX_ATTACHMENT_BYTES, maxAttachments = MAX_ATTACHMENTS } = {}) {
  const parts = [];
  let current = [];
  let currentBytes = 0;
  for (const item of items) {
    const size = Number(item.pdfBytes) || 0;
    const tooManyAttachments = current.length + 1 > maxAttachments;
    const tooManyBytes = current.length > 0 && currentBytes + size > maxBytes;
    if (current.length && (tooManyAttachments || tooManyBytes)) {
      parts.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += size;
  }
  if (current.length) parts.push(current);
  return parts;
}

module.exports = {
  MONTH_RE, SEVERITY_LABEL, SEVERITY_ORDER, ONLINE_THRESHOLD_MIN, DISK_FAIL_PCT, DISK_WARN_PCT,
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, STATUS_GLYPH,
  berlinParts, parseMonthKey, monthKeyOf, previousMonthKey, monthLabel, monthBounds, berlinMonthBounds, isFutureMonth,
  classifyOnline, diskWarnings, bitlockerStatus, boolStatus, firewallStatus, statusCell,
  sanitizeFilePart, reportFileName, customerOverviewLine, collectiveMailSubject, buildCollectiveMailText,
  packReportsByLimit,
};
