// Monatsbericht je Kunde (Paket Q, Ausbau-Runde 2026-09-24): SLA-/Leistungskennzahlen,
// Ticketliste und Tätigkeiten-Summen für einen Kalendermonat. Baut auf den vorhandenen Bausteinen
// auf statt sie zu verdoppeln: lib/reports.js (Median/Perzentil, SLA-Quote, Durchlaufzeit,
// Reaktionszeit, Tätigkeiten je Mitarbeiter/Zeitart — alle jetzt mit optionalem `customerId`) und
// lib/contracts.js (Kontingentverbrauch, Ablauf). Nur die Ticketliste und die Monatsrechnung
// selbst sind neu.
//
// Monatsgrenzen: Ticket-Zeitstempel (angelegt/gelöst) sind Unix-Millisekunden — "neu im August"
// heißt im Betrieb "neu im August nach Ortszeit", nicht nach UTC. monthBounds() rechnet deshalb
// echte Europe/Berlin-Mitternacht (Sommer-/Winterzeit inbegriffen), nicht nur UTC ± 1 h. Die
// Zeitart-Tage (worked_on, wie im Leistungsnachweis) sind reiner Text ("JJJJ-MM-TT") ohne
// Zeitzonenbezug — dafür genügt reine Kalenderrechnung (isoDayRangeOfMonth()).
"use strict";
const R = require("./reports");
const { requireScope } = require("./visibility");
const CT = require("./contracts");
const PRICING = require("./pricing");

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const TZ = process.env.TICKETS_TZ || "Europe/Berlin";
const OPEN_STATES = ["geloest", "geschlossen"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function parseMonthKey(key) {
  const m = MONTH_RE.exec(String(key || "").trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]) };
}

// Ortszeit-Anteile (Jahr/Monat/Tag/Stunde/Minute) einer UTC-Millisekundenzahl in der Zone `TZ`.
function localParts(utcMs, timeZone = TZ) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(utcMs));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), hour: Number(get("hour")), minute: Number(get("minute")), second: Number(get("second")) };
}

// UTC-Millisekunden für Mitternacht (00:00) am gegebenen Kalendertag in der Zone `TZ`. Zwei
// Durchläufe reichen: die Zeitverschiebung ist stückweise konstant (60 oder 120 Minuten für
// Berlin) und ändert sich nur an den beiden Umstellterminen im März/Oktober — nie am 1. eines
// Monats um Mitternacht, dem einzigen Tag, den monthBounds() hier braucht.
function localMidnightUtcMs(year, month1to12, day, timeZone = TZ) {
  let guess = Date.UTC(year, month1to12 - 1, day, 0, 0, 0);
  for (let i = 0; i < 3; i += 1) {
    const p = localParts(guess, timeZone);
    const asUtcIfLocal = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = asUtcIfLocal - Date.UTC(year, month1to12 - 1, day, 0, 0, 0);
    guess -= diff;
  }
  return guess;
}

function monthKeyOf(now = Date.now()) {
  const p = localParts(now);
  return `${p.year}-${pad2(p.month)}`;
}

// Vormonat in Ortszeit — die Vorgabe, wenn kein Monat gewählt wurde (Auftrag: "Vorgabe Vormonat").
function previousMonthKey(now = Date.now()) {
  const p = localParts(now);
  const month = p.month === 1 ? 12 : p.month - 1;
  const year = p.month === 1 ? p.year - 1 : p.year;
  return `${year}-${pad2(month)}`;
}

function monthLabel(key) {
  const p = parseMonthKey(key);
  if (!p) return String(key || "");
  return `${MONTH_NAMES[p.month - 1]} ${p.year}`;
}

// { start, end } als UTC-Millisekunden: echte Ortszeit-Mitternacht des 1. und des 1. Folgemonats
// (end exklusiv) — siehe Kopfkommentar.
function monthBounds(key) {
  const p = parseMonthKey(key);
  if (!p) return null;
  const nextMonth = p.month === 12 ? 1 : p.month + 1;
  const nextYear = p.month === 12 ? p.year + 1 : p.year;
  return { start: localMidnightUtcMs(p.year, p.month, 1), end: localMidnightUtcMs(nextYear, nextMonth, 1) };
}

// Reiner Kalendertag-Bereich desselben Monats als ISO-Text ("JJJJ-MM-TT"), für die Zeitart-Tabellen
// (worked_on, wie im Leistungsnachweis) — die brauchen keine Zeitzonenumrechnung, nur den
// Kalendermonat.
function isoDayRangeOfMonth(key) {
  const p = parseMonthKey(key);
  if (!p) return null;
  const nextMonth = p.month === 12 ? 1 : p.month + 1;
  const nextYear = p.month === 12 ? p.year + 1 : p.year;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth - 1, 0)).getUTCDate();
  return {
    fromDay: `${p.year}-${pad2(p.month)}-01`,
    toDayExcl: `${nextYear}-${pad2(nextMonth)}-01`,
    toDayInclusive: `${p.year}-${pad2(p.month)}-${pad2(lastDay)}`,
  };
}

// "in der Zukunft" heißt: der Monat liegt nach dem laufenden Ortszeit-Monat.
function isFutureMonth(key, now = Date.now()) {
  const p = parseMonthKey(key);
  if (!p) return false;
  const cur = localParts(now);
  return p.year > cur.year || (p.year === cur.year && p.month > cur.month);
}

// Zeitfenster für den automatischen Versand (Ortszeit): der 1. jedes Monats, 06:00-07:59 — vor
// dem Arbeitsbeginn, nach der Nachtruhe. Gleiches Muster wie der RMM-Monatsbericht in doku
// (rmm-monthly-report-routes.js inSendWindow).
function inSendWindow(now = Date.now()) {
  const p = localParts(now);
  return p.day === 1 && p.hour >= 6 && p.hour < 8;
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
  return `Monatsbericht_${sanitizeFilePart(customerName)}_${monthKey}.pdf`;
}

// --- Ticketliste ----------------------------------------------------------------------------------
// Jedes Ticket, das im Monat entweder angelegt oder gelöst wurde, ODER eine Tätigkeit im Monat
// hat (z. B. weiter gearbeitet an einem älteren Ticket). Je Ticket die im Monat erfasste und
// abrechenbare Dauer — nicht die Gesamtdauer des Tickets über seine ganze Lebenszeit.
function ticketList(db, customerId, bounds, days) {
  const rows = db
    .prepare(
      `SELECT t.id, t.number, t.title, t.category, t.priority, t.status,
              t.created_at AS createdAt, t.resolved_at AS resolvedAt, t.closed_at AS closedAt,
              COALESCE(m.minutes, 0) AS minutes, COALESCE(m.billableMinutes, 0) AS billableMinutes
         FROM tickets t
         LEFT JOIN (
           SELECT ticket_id, SUM(minutes) AS minutes, SUM(CASE WHEN billable THEN minutes ELSE 0 END) AS billableMinutes
             FROM time_entries WHERE customer_id = ? AND worked_on >= ? AND worked_on < ? GROUP BY ticket_id
         ) m ON m.ticket_id = t.id
        WHERE t.customer_id = ? AND t.deleted_at IS NULL
          AND ((t.created_at >= ? AND t.created_at < ?)
            OR (COALESCE(t.resolved_at, t.closed_at) >= ? AND COALESCE(t.resolved_at, t.closed_at) < ?)
            OR m.ticket_id IS NOT NULL)
        ORDER BY t.number ASC`
    )
    .all(customerId, days.fromDay, days.toDayExcl, customerId, bounds.start, bounds.end, bounds.start, bounds.end);
  return rows.map((r) => ({
    ticketId: r.id, number: r.number, title: r.title, category: r.category || null, priority: r.priority, status: r.status,
    createdInMonth: r.createdAt >= bounds.start && r.createdAt < bounds.end,
    doneInMonth: !!(r.resolvedAt || r.closedAt) && (r.resolvedAt || r.closedAt) >= bounds.start && (r.resolvedAt || r.closedAt) < bounds.end,
    minutes: r.minutes, billableMinutes: r.billableMinutes,
  }));
}

function ticketCounts(db, customerId, bounds) {
  const newCount = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND created_at >= ? AND created_at < ?").get(customerId, bounds.start, bounds.end).n;
  const closedCount = db
    .prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND COALESCE(resolved_at, closed_at) >= ? AND COALESCE(resolved_at, closed_at) < ?")
    .get(customerId, bounds.start, bounds.end).n;
  // "Offen" ist ein Schnappschuss zum Erstellungszeitpunkt des Berichts (Stand: jetzt), kein
  // Monatswert — ein rückwirkender Bericht kann den Ticketbestand an einem vergangenen Tag nicht
  // rekonstruieren, ohne eine eigene Statushistorie zu führen (die es hier nicht gibt).
  const openNow = db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND status NOT IN (${OPEN_STATES.map(() => "?").join(",")})`).get(customerId, ...OPEN_STATES).n;
  return { new: newCount, closed: closedCount, openNow };
}

// --- Verträge und Kontingent ------------------------------------------------------------------------
function contractsSummary(db, customerId, days, today) {
  const rows = db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY active DESC, id ASC").all(customerId);
  return rows.map((c) => {
    const minutesUsed = CT.minutesInWindow(db, c.id, { start: days.fromDay, end: days.toDayExcl });
    const usage = CT.usageFromMinutes(c, minutesUsed);
    const m = PRICING.money(c);
    const amountInMonthCents = c.kind === "einzelabrechnung" && m.hourlyRateCents ? PRICING.centsFor(minutesUsed, m.hourlyRateCents) : null;
    const amountInMonth = PRICING.euro(amountInMonthCents);
    return {
      id: c.id, name: c.name, kind: c.kind, active: !!c.active,
      hoursIncluded: c.hours_included, hourlyRate: PRICING.euro(m.hourlyRateCents), amountInMonthCents,
      renewsAt: c.renews_at, renewalState: CT.renewalState(c, today),
      usageInMonth: usage, amountInMonth,
    };
  });
}

// --- Gesamtbild -------------------------------------------------------------------------------------
function buildMonthlyReport(db, customerId, monthKey, { now = Date.now(), scope } = {}) {
  // Kundenkreis: Pflicht (req.scope im Bericht, SYSTEM im automatischen Versand).
  requireScope(scope, "buildMonthlyReport");
  if (!scope.has(customerId)) return null;
  const customer = db.prepare("SELECT id, name, contact_name, contact_email, central_id FROM customers WHERE id = ?").get(customerId);
  if (!customer) return null;
  const bounds = monthBounds(monthKey);
  if (!bounds) return null;
  const days = isoDayRangeOfMonth(monthKey);
  const today = CT.todayIso(now);

  const counts = ticketCounts(db, customerId, bounds);
  const tickets = ticketList(db, customerId, bounds, days);
  const cycle = R.cycleTime(db, bounds, customerId, scope);
  const response = R.responseTime(db, bounds, customerId, scope);
  const sla = R.slaQuote(db, bounds, now, customerId, scope);
  const activities = R.activityBreakdown(db, days.fromDay, days.toDayInclusive, customerId, scope);
  const contracts = contractsSummary(db, customerId, days, today);

  return {
    customer: { id: customer.id, name: customer.name, contactName: customer.contact_name, contactEmail: customer.contact_email, centralId: customer.central_id || null },
    month: monthKey, monthLabel: monthLabel(monthKey), from: days.fromDay, to: days.toDayInclusive, generatedAt: now,
    tickets: { ...counts, list: tickets },
    responseTime: response,
    resolutionTime: cycle,
    sla,
    activities,
    contracts,
  };
}

// Portal-Fassung des Monatsberichts (Tiefe-Runde portal-inhalte, Sicherheitsreview): der Kunde sieht
// Vorgänge, die im Portal nicht sichtbar sind (verborgen oder vor dem Stichtag und nicht einzeln
// freigegeben), NICHT einzeln -- nur als Sammelzeile „N vertrauliche/interne Vorgänge, X Min.“. Die
// Minuten bleiben in allen Summen. Technikernamen nur mit `showTechnicians`, sonst eine Zeile
// „Unser Team“ mit denselben Summen je Zeitart. `withheldIds`: Set der Ticket-Ids, die nicht einzeln
// erscheinen dürfen. Liefert eine Kopie; der interne Bericht bleibt unverändert.
function portalVersion(report, { withheldIds = new Set(), showTechnicians = false } = {}) {
  const list = report.tickets.list.filter((t) => !withheldIds.has(t.ticketId));
  const hidden = report.tickets.list.filter((t) => withheldIds.has(t.ticketId));
  const withheld = {
    count: hidden.length,
    minutes: hidden.reduce((s, t) => s + (t.minutes || 0), 0),
    billableMinutes: hidden.reduce((s, t) => s + (t.billableMinutes || 0), 0),
  };
  let byUser = report.activities.byUser;
  if (!showTechnicians && byUser.length) {
    const team = { authorName: "Unser Team", minutes: 0, billedMinutes: 0, types: {} };
    for (const u of byUser) {
      team.minutes += u.minutes || 0;
      team.billedMinutes += u.billedMinutes || 0;
      for (const [code, cell] of Object.entries(u.types || {})) {
        const t = team.types[code] || (team.types[code] = { minutes: 0, billedMinutes: 0 });
        t.minutes += cell.minutes || 0;
        t.billedMinutes += cell.billedMinutes || 0;
      }
    }
    byUser = [team];
  }
  return { ...report, tickets: { ...report.tickets, list, withheld }, activities: { ...report.activities, byUser } };
}

module.exports = {
  portalVersion,
  MONTH_RE, MONTH_NAMES, localParts, parseMonthKey, monthKeyOf, previousMonthKey, monthLabel, monthBounds, isoDayRangeOfMonth, isFutureMonth,
  inSendWindow, sanitizeFilePart, reportFileName, buildMonthlyReport, ticketList, ticketCounts, contractsSummary,
};
