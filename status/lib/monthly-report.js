// Verfügbarkeit eines Kunden für einen Kalendermonat — Datenquelle des Kundenberichts im Service Desk
// (P10 monatsbericht, interne Route GET /api/internal/report/monthly in server.js). Rechnet mit den
// vorhandenen Bausteinen (lib/availability.js windowCounts/windowAvailability, Tabelle incidents)
// und nimmt nur Monitor-Arten, die „erreichbar oder nicht“ messen: Domain-Ablauf, Blacklist,
// Mail-Sicherheit, DNS-Änderung, DMARC, Heartbeat (Backup) und TLS-Zertifikat sind Hygiene- oder
// Fristprüfungen, kein Verfügbarkeitswert, und würden die Prozentzahl verfälschen.
//
// Monatsgrenzen: echte Europe/Berlin-Mitternacht (Sommer-/Winterzeit), nicht UTC — die Prüfdaten
// sind Unix-Millisekunden, und „im September“ heißt für den Kunden September nach Ortszeit.
"use strict";
const { windowCounts } = require("./availability");
const { monitorDisplayName } = require("./display-name");

const TZ = "Europe/Berlin";
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MINUTE = 60 * 1000;
// Ping, HTTP, TCP-Port, DNS-Auflösung, SMTP-Erreichbarkeit.
const AVAILABILITY_KINDS = ["http", "tcp", "ping", "dns", "smtp"];

function parseMonthKey(key) {
  const m = MONTH_RE.exec(String(key || "").trim());
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

function localParts(utcMs) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(utcMs));
  const get = (t) => Number((parts.find((p) => p.type === t) || {}).value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

// UTC-Millisekunden für Mitternacht am gegebenen Kalendertag in Berlin. Die Verschiebung ist
// stückweise konstant; ein paar Annäherungsschritte reichen für den 1. eines Monats (die Umstellung
// liegt nie um Mitternacht eines Monatsersten).
function localMidnightUtcMs(year, month, day) {
  let guess = Date.UTC(year, month - 1, day, 0, 0, 0);
  for (let i = 0; i < 3; i += 1) {
    const p = localParts(guess);
    const diff = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Date.UTC(year, month - 1, day, 0, 0, 0);
    guess -= diff;
  }
  return guess;
}

// { start, end } in UTC-Millisekunden, end exklusiv; null bei ungültigem Schlüssel.
function berlinMonthBounds(key) {
  const p = parseMonthKey(key);
  if (!p) return null;
  const nextMonth = p.month === 12 ? 1 : p.month + 1;
  const nextYear = p.month === 12 ? p.year + 1 : p.year;
  return { start: localMidnightUtcMs(p.year, p.month, 1), end: localMidnightUtcMs(nextYear, nextMonth, 1) };
}

// Vormonat in Berliner Ortszeit als Schlüssel (JJJJ-MM) — Vorgabe des Berichts und des Demo-Verlaufs.
function previousMonthKey(now = Date.now()) {
  const p = localParts(now);
  const month = p.month === 1 ? 12 : p.month - 1;
  const year = p.month === 1 ? p.year - 1 : p.year;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function isFutureMonth(key, now = Date.now()) {
  const p = parseMonthKey(key);
  if (!p) return false;
  const cur = localParts(now);
  return p.year > cur.year || (p.year === cur.year && p.month > cur.month);
}

// Störungen, die den Monat berühren, mit der im Monat liegenden Dauer (an den Monatsgrenzen
// gekappt; eine noch offene Störung zählt bis Monatsende bzw. bis jetzt).
function incidentStats(db, monitorId, bounds, now) {
  const rows = db
    .prepare("SELECT started_at AS startedAt, resolved_at AS resolvedAt FROM incidents WHERE monitor_id = ? AND started_at < ? AND (resolved_at IS NULL OR resolved_at > ?)")
    .all(monitorId, bounds.end, bounds.start);
  let totalMs = 0;
  let longestMs = 0;
  for (const r of rows) {
    const from = Math.max(r.startedAt, bounds.start);
    const to = Math.min(r.resolvedAt == null ? now : r.resolvedAt, bounds.end);
    const ms = Math.max(0, to - from);
    totalMs += ms;
    longestMs = Math.max(longestMs, ms);
  }
  return { count: rows.length, downMinutes: Math.round(totalMs / MINUTE), longestMinutes: Math.round(longestMs / MINUTE) };
}

function buildMonthlyAvailability(db, customer, monthKey, { now = Date.now() } = {}) {
  const bounds = berlinMonthBounds(monthKey);
  if (!bounds) return null;
  const monitorRows = db
    .prepare(`SELECT id, name, kind FROM monitors WHERE customer_id = ? AND kind IN (${AVAILABILITY_KINDS.map(() => "?").join(",")}) ORDER BY name COLLATE NOCASE, id`)
    .all(customer.id, ...AVAILABILITY_KINDS);

  const monitors = [];
  let up = 0;
  let total = 0;
  let incidents = 0;
  let downMinutes = 0;
  for (const m of monitorRows) {
    const c = windowCounts(db, m.id, bounds.start, bounds.end - 1, now);
    const inc = incidentStats(db, m.id, bounds, now);
    // Ein Monitor ohne gezählte Prüfung und ohne Störung im Monat (angelegt nach dem Monat,
    // pausiert) sagt nichts über diesen Monat und bleibt aus dem Bericht.
    if (c.total === 0 && inc.count === 0) continue;
    monitors.push({
      id: m.id, name: monitorDisplayName(m.kind, m.name), kind: m.kind,
      availabilityPercent: c.total > 0 ? (c.up / c.total) * 100 : null,
      incidents: inc.count, downMinutes: inc.downMinutes, longestMinutes: inc.longestMinutes,
    });
    up += c.up;
    total += c.total;
    incidents += inc.count;
    downMinutes += inc.downMinutes;
  }
  return {
    customer: { centralId: customer.central_id || null, name: customer.name },
    month: monthKey,
    from: new Date(bounds.start).toISOString(),
    to: new Date(bounds.end).toISOString(),
    monitors,
    // Nach gezählten Prüfungen gewichtet: ein Monitor mit mehr Prüfungen zählt entsprechend mehr,
    // statt dass Prozentwerte verschieden dichter Monitore gemittelt werden.
    total: { monitors: monitors.length, availabilityPercent: total > 0 ? (up / total) * 100 : null, incidents, downMinutes },
    generatedAt: new Date(now).toISOString(),
  };
}

module.exports = { AVAILABILITY_KINDS, parseMonthKey, berlinMonthBounds, previousMonthKey, isFutureMonth, incidentStats, buildMonthlyAvailability };
