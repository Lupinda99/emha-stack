// Auswertungen für die Seite „Berichte": Tickets je Kunde und Monat, Durchlaufzeit (Median),
// SLA-Quote, Auslastung je Techniker, Tätigkeiten nach Zeitart (gesamt, je Mitarbeiter, je Kunde),
// Top-Kategorien. Reine Berechnung aus der Datenbank, keine
// Express-Abhängigkeit — deshalb direkt testbar.
//
// Zeitraum: `from`/`to` sind ISO-Tage ("JJJJ-MM-TT"). Zeiteinträge tragen selbst einen ISO-Tag
// (`worked_on`) und werden als Text verglichen; Tickets tragen Millisekunden und werden gegen das
// Fenster [from 00:00 UTC, to 24:00 UTC) gestellt. UTC und nicht Ortszeit, damit eine Auswertung
// auf jedem Rechner dieselbe Zahl ergibt — die Container laufen ohnehin auf UTC.
//
// Papierkorb: JEDE Auswertung lässt Datensätze von Kunden mit `active = 0` weg —
// ein im Kundenstamm gelöschter Kunde darf in keiner Zahl mehr auftauchen (lib/visibility.js).
const { ticketSla } = require("./sla");
const settings = require("./settings");
const { isIsoDay } = require("./contracts");
const { activeCustomerSql } = require("./visibility");
const { csvCell } = require("./report");
const AT = require("./activity-types");

const DAY_MS = 24 * 3600 * 1000;
// Kundenkreis (Spec 2026-12-07): jede Auswertung bekommt ihn als Pflichtargument `scope`
// (req.scope im Bericht, SYSTEM im Monatsversand) — Zähler und Summen enthalten nur Kunden im Kreis.
const ACTIVE_CUSTOMER = (scope) => activeCustomerSql("t.customer_id", scope);
const ACTIVE_CUSTOMER_TIME = (scope) => activeCustomerSql("e.customer_id", scope);

function rangeMs(from, to) {
  return { start: Date.parse(`${from}T00:00:00.000Z`), end: Date.parse(`${to}T00:00:00.000Z`) + DAY_MS };
}

function validateRange(from, to) {
  if (!isIsoDay(from) || !isIsoDay(to)) return "Zeitraum from/to als JJJJ-MM-TT angeben";
  if (to < from) return "Ende liegt vor dem Anfang";
  return null;
}

// Median einer Zahlenliste. Bei gerader Anzahl das Mittel der beiden mittleren Werte; die leere
// Liste hat keinen Median (null), nicht 0 — "keine Daten" und "null Stunden" sind verschieden.
function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Perzentil einer Zahlenliste (lineare Interpolation zwischen den beiden nächsten Rängen, wie
// Excel/NumPy Standard, "R-7"). Für p=50 identisch mit median() oben. Leere Liste: kein Wert
// (null), nicht 0 — wie bei median() ist "keine Daten" etwas anderes als "null Stunden".
function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = (Math.max(0, Math.min(100, p)) / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  const frac = rank - lower;
  return sorted[lower] + frac * (sorted[upper] - sorted[lower]);
}

function monthKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

// --- Tickets je Kunde und Monat -----------------------------------------------------------------
// Gezählt wird nach Anlagezeitpunkt. Die Monatsspalten stehen getrennt daneben, damit die Tabelle
// im Frontend eine echte Kreuztabelle sein kann und die CSV dieselben Spalten hat.
function ticketsByCustomerMonth(db, { start, end }, scope) {
  const rows = db
    .prepare(
      `SELECT t.customer_id AS customerId, c.name AS customerName, t.created_at AS createdAt
         FROM tickets t JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL AND t.created_at >= ? AND t.created_at < ? AND ${ACTIVE_CUSTOMER(scope)}`
    )
    .all(start, end);
  const months = new Set();
  const byCustomer = new Map();
  for (const r of rows) {
    const m = monthKey(r.createdAt);
    months.add(m);
    let entry = byCustomer.get(r.customerId);
    if (!entry) {
      entry = { customerId: r.customerId, customerName: r.customerName, total: 0, months: {} };
      byCustomer.set(r.customerId, entry);
    }
    entry.total += 1;
    entry.months[m] = (entry.months[m] || 0) + 1;
  }
  return {
    months: [...months].sort(),
    rows: [...byCustomer.values()].sort((a, b) => b.total - a.total || a.customerName.localeCompare(b.customerName, "de")),
    total: rows.length,
  };
}

// --- Durchlaufzeit ------------------------------------------------------------------------------
// Gezählt werden Tickets, die IM Zeitraum gelöst wurden (nicht die im Zeitraum angelegten): sonst
// wäre die Zahl für den laufenden Monat immer zu gut, weil die langen Fälle noch offen sind.
// `customerId` (optional) schränkt auf einen Kunden ein — für den Monatsbericht (lib/monthly-report.js);
// ohne Angabe unverändert wie bisher über alle Kunden.
function cycleTime(db, { start, end }, customerId, scope) {
  const rows = db
    .prepare(
      `SELECT t.priority, t.created_at AS createdAt, COALESCE(t.resolved_at, t.closed_at) AS doneAt
         FROM tickets t
        WHERE t.deleted_at IS NULL AND COALESCE(t.resolved_at, t.closed_at) IS NOT NULL
          AND COALESCE(t.resolved_at, t.closed_at) >= ? AND COALESCE(t.resolved_at, t.closed_at) < ?
          AND ${ACTIVE_CUSTOMER(scope)}${customerId ? " AND t.customer_id = ?" : ""}`
    )
    .all(...(customerId ? [start, end, customerId] : [start, end]));
  const all = rows.map((r) => r.doneAt - r.createdAt);
  const byPriority = {};
  for (const r of rows) {
    if (!byPriority[r.priority]) byPriority[r.priority] = [];
    byPriority[r.priority].push(r.doneAt - r.createdAt);
  }
  const asHours = (ms) => (ms == null ? null : round1(ms / 3600000));
  const medianAll = median(all);
  return {
    count: rows.length,
    medianMs: medianAll,
    medianHours: asHours(medianAll),
    // 90.-Perzentil zusätzlich zum Median (Monatsbericht, lib/monthly-report.js) — der Median
    // allein verdeckt einzelne sehr langsame Fälle, die dem Kunden trotzdem aufgefallen sind.
    p90Hours: asHours(percentile(all, 90)),
    byPriority: Object.fromEntries(
      Object.entries(byPriority).map(([p, list]) => [p, { count: list.length, medianHours: asHours(median(list)) }])
    ),
  };
}

// --- Reaktionszeit --------------------------------------------------------------------------------
// Wie cycleTime() oben (im Zeitraum gelöste Tickets), aber die Zeit bis zur ERSTEN öffentlichen
// Antwort (first_response_at), nicht bis zur Lösung. Ein Ticket ohne first_response_at (nie
// beantwortet, direkt gelöst) fließt nicht ein — „keine Reaktion nötig" ist keine Reaktionszeit.
function responseTime(db, { start, end }, customerId, scope) {
  const rows = db
    .prepare(
      `SELECT t.created_at AS createdAt, t.first_response_at AS firstResponseAt
         FROM tickets t
        WHERE t.deleted_at IS NULL AND COALESCE(t.resolved_at, t.closed_at) IS NOT NULL
          AND COALESCE(t.resolved_at, t.closed_at) >= ? AND COALESCE(t.resolved_at, t.closed_at) < ?
          AND t.first_response_at IS NOT NULL
          AND ${ACTIVE_CUSTOMER(scope)}${customerId ? " AND t.customer_id = ?" : ""}`
    )
    .all(...(customerId ? [start, end, customerId] : [start, end]));
  const all = rows.map((r) => r.firstResponseAt - r.createdAt);
  const asHours = (ms) => (ms == null ? null : round1(ms / 3600000));
  const medianAll = median(all);
  return { count: all.length, medianHours: asHours(medianAll), p90Hours: asHours(percentile(all, 90)) };
}

// --- SLA-Quote ----------------------------------------------------------------------------------
// Quote = eingehalten / entschieden. „Entschieden" heißt: die Frist ist entweder erfüllt oder
// verletzt. Ein noch laufendes Ticket, dessen Frist weder erreicht noch überschritten ist, zählt
// in keine der beiden Richtungen — sonst schönte jede frische Anlage die Quote.
// `customerId` (optional) wie bei cycleTime() — für den Monatsbericht.
function slaQuote(db, { start, end }, now, customerId, scope) {
  if (now == null) now = Date.now();
  const rows = db
    .prepare(`SELECT t.* FROM tickets t WHERE t.deleted_at IS NULL AND t.created_at >= ? AND t.created_at < ? AND ${ACTIVE_CUSTOMER(scope)}${customerId ? " AND t.customer_id = ?" : ""}`)
    .all(...(customerId ? [start, end, customerId] : [start, end]));
  const tally = { response: { met: 0, missed: 0 }, resolve: { met: 0, missed: 0 } };
  const calendar = settings.slaCalendar(db);
  for (const row of rows) {
    const sla = ticketSla(row, now, calendar);
    for (const key of ["response", "resolve"]) {
      const state = sla[key] && sla[key].state;
      if (state === "erfuellt") tally[key].met += 1;
      else if (state === "verletzt") tally[key].missed += 1;
    }
  }
  const percent = (t) => (t.met + t.missed === 0 ? null : round1((t.met / (t.met + t.missed)) * 100));
  return {
    tickets: rows.length,
    response: { ...tally.response, decided: tally.response.met + tally.response.missed, percent: percent(tally.response) },
    resolve: { ...tally.resolve, decided: tally.resolve.met + tally.resolve.missed, percent: percent(tally.resolve) },
  };
}

// --- Auslastung je Techniker --------------------------------------------------------------------
function utilization(db, from, to, scope) {
  const rows = db
    .prepare(
      `SELECT e.author, u.name AS authorName, e.billable, SUM(e.minutes) AS minutes, COUNT(*) AS entries
         FROM time_entries e LEFT JOIN users_seen u ON u.username = e.author
        WHERE e.worked_on >= ? AND e.worked_on <= ? AND ${ACTIVE_CUSTOMER_TIME(scope)}
        GROUP BY e.author, e.billable`
    )
    .all(from, to);
  const byUser = new Map();
  for (const r of rows) {
    let entry = byUser.get(r.author);
    if (!entry) {
      entry = { author: r.author, authorName: r.authorName || r.author, minutes: 0, billableMinutes: 0, nonBillableMinutes: 0, entries: 0 };
      byUser.set(r.author, entry);
    }
    entry.minutes += r.minutes;
    entry.entries += r.entries;
    if (r.billable) entry.billableMinutes += r.minutes;
    else entry.nonBillableMinutes += r.minutes;
  }
  const list = [...byUser.values()].sort((a, b) => b.minutes - a.minutes || a.authorName.localeCompare(b.authorName, "de"));
  for (const u of list) u.billablePercent = u.minutes > 0 ? round1((u.billableMinutes / u.minutes) * 100) : null;
  const totals = list.reduce(
    (acc, u) => ({ minutes: acc.minutes + u.minutes, billableMinutes: acc.billableMinutes + u.billableMinutes, nonBillableMinutes: acc.nonBillableMinutes + u.nonBillableMinutes }),
    { minutes: 0, billableMinutes: 0, nonBillableMinutes: 0 }
  );
  return { rows: list, totals };
}

// --- Tätigkeiten nach Zeitart ------------------------------------------------------------------
// Je Zeitart erfasste und abgerechnete Dauer (Takt + Faktor), dazu die Kreuzungen Mitarbeiter ×
// Zeitart und Kunde × Zeitart. Abgerechnet wird über AT.entryBilling — dieselbe Funktion, die der
// Leistungsnachweis benutzt; für einen Kunden und Zeitraum stimmen die Zahlen deshalb überein.
// `customerId` (optional) schränkt auf einen Kunden ein — für den Monatsbericht; ohne Angabe
// unverändert wie bisher über alle Kunden (Reiter „Berichte").
function activityBreakdown(db, from, to, customerId, scope) {
  const types = AT.typeMap(db);
  const rows = db
    .prepare(
      `SELECT e.minutes, e.billable, e.activity_type, e.author, u.name AS authorName, e.customer_id AS customerId, c.name AS customerName
         FROM time_entries e
         JOIN customers c ON c.id = e.customer_id
         LEFT JOIN users_seen u ON u.username = e.author
        WHERE e.worked_on >= ? AND e.worked_on <= ? AND ${ACTIVE_CUSTOMER_TIME(scope)}${customerId ? " AND e.customer_id = ?" : ""}`
    )
    .all(...(customerId ? [from, to, customerId] : [from, to]));
  const empty = () => ({ minutes: 0, billedMinutes: 0, entries: 0 });
  const add = (acc, m, billed) => { acc.minutes += m; acc.billedMinutes += billed; acc.entries += 1; };
  const byType = new Map();
  const byUser = new Map(); // author -> { author, authorName, types: Map(code -> sums), total }
  const byCustomer = new Map();
  const totals = { minutes: 0, billableMinutes: 0, nonBillableMinutes: 0, billedMinutes: 0, entries: 0 };
  for (const r of rows) {
    const b = AT.entryBilling(r, types);
    if (!byType.has(b.code)) {
      byType.set(b.code, { code: b.code, label: b.label, billable: b.billable, sort: b.type ? b.type.sort : 9999, ...empty() });
    }
    add(byType.get(b.code), r.minutes, b.billed);
    for (const [map, key, base] of [
      [byUser, r.author, { author: r.author, authorName: r.authorName || r.author }],
      [byCustomer, r.customerId, { customerId: r.customerId, customerName: r.customerName }],
    ]) {
      if (!map.has(key)) map.set(key, { ...base, types: {}, ...empty() });
      const row = map.get(key);
      if (!row.types[b.code]) row.types[b.code] = empty();
      add(row.types[b.code], r.minutes, b.billed);
      add(row, r.minutes, b.billed);
    }
    totals.minutes += r.minutes;
    totals.billedMinutes += b.billed;
    totals.entries += 1;
    if (b.billable) totals.billableMinutes += r.minutes;
    else totals.nonBillableMinutes += r.minutes;
  }
  const typeList = [...byType.values()].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code));
  return {
    types: typeList.map(({ sort, ...t }) => t),
    codes: typeList.map((t) => t.code),
    byUser: [...byUser.values()].sort((a, b) => b.minutes - a.minutes || a.authorName.localeCompare(b.authorName, "de")),
    byCustomer: [...byCustomer.values()].sort((a, b) => b.minutes - a.minutes || a.customerName.localeCompare(b.customerName, "de")),
    totals,
  };
}

// --- Top-Kategorien -----------------------------------------------------------------------------
function topCategories(db, { start, end }, limit, scope) {
  if (limit == null) limit = 10;
  const rows = db
    .prepare(
      `SELECT COALESCE(t.category, '') AS category, COUNT(*) AS count
         FROM tickets t WHERE t.deleted_at IS NULL AND t.created_at >= ? AND t.created_at < ? AND ${ACTIVE_CUSTOMER(scope)}
        GROUP BY COALESCE(t.category, '') ORDER BY count DESC, category ASC`
    )
    .all(start, end);
  const total = rows.reduce((s, r) => s + r.count, 0);
  return {
    total,
    rows: rows.slice(0, limit).map((r) => ({
      category: r.category || "ohne Kategorie",
      count: r.count,
      percent: total > 0 ? round1((r.count / total) * 100) : null,
    })),
  };
}

function overview(db, { from, to, now = Date.now(), topLimit = 10, scope }) {
  const window = rangeMs(from, to);
  return {
    from,
    to,
    generatedAt: now,
    byCustomerMonth: ticketsByCustomerMonth(db, window, scope),
    cycleTime: cycleTime(db, window, null, scope),
    sla: slaQuote(db, window, now, null, scope),
    utilization: utilization(db, from, to, scope),
    activities: activityBreakdown(db, from, to, null, scope),
    topCategories: topCategories(db, window, topLimit, scope),
  };
}

// --- CSV je Tabelle -----------------------------------------------------------------------------
// Semikolon und BOM wie im Leistungsnachweis, damit Excel in deutscher Einstellung direkt passt.
// Zellen über csvCell aus lib/report.js — inklusive Schutz gegen CSV-Formelinjektion.

function buildCsv(header, rows) {
  return "﻿" + [header, ...rows].map((line) => line.map(csvCell).join(";")).join("\r\n") + "\r\n";
}

const CSV_TABLES = ["kunden", "durchlaufzeit", "sla", "auslastung", "zeitarten", "mitarbeiter-zeitart", "kunden-zeitart", "kategorien"];

function billingWord(billable) {
  return billable ? "abrechenbar" : "ohne Berechnung";
}

// Kreuztabelle Zeile × Zeitart in Langform: eine CSV-Zeile je Kombination — so lässt sie sich in
// Excel direkt als Pivot auswerten, egal wie viele Zeitarten es gibt.
function crossRows(list, nameKey, a) {
  const labelOf = new Map(a.types.map((t) => [t.code, t]));
  const out = [];
  for (const row of list) {
    for (const code of a.codes) {
      const cell = row.types[code];
      if (!cell) continue;
      const t = labelOf.get(code);
      out.push([row[nameKey], code, t.label, billingWord(t.billable), cell.entries, cell.minutes, t.billable ? cell.billedMinutes : ""]);
    }
  }
  return out;
}

// „Keine Daten" bleibt in der CSV eine leere Zelle und wird nicht zu einer 0 — sonst läse sich
// ein fehlender Median wie ein gemessener Wert von null Stunden. Gebrochene Zahlen bekommen das
// deutsche Komma: Excel in deutscher Einstellung liest „66.7" sonst als Text, nicht als Zahl.
function orEmpty(value) {
  if (value == null) return "";
  return typeof value === "number" && !Number.isInteger(value) ? value.toLocaleString("de-DE", { maximumFractionDigits: 1 }) : value;
}

// Zahlen stehen in der CSV als Zahl, Zustände als Wort — nie als Farbe oder Kürzel.
function toCsv(report, table) {
  if (table === "kunden") {
    const months = report.byCustomerMonth.months;
    return buildCsv(
      ["Kunde", ...months, "Gesamt"],
      report.byCustomerMonth.rows.map((r) => [r.customerName, ...months.map((m) => r.months[m] || 0), r.total])
    );
  }
  if (table === "durchlaufzeit") {
    const c = report.cycleTime;
    const rows = [["Alle Prioritäten", c.count, orEmpty(c.medianHours)]];
    for (const [prio, v] of Object.entries(c.byPriority)) rows.push([prio, v.count, orEmpty(v.medianHours)]);
    return buildCsv(["Priorität", "Gelöste Tickets", "Durchlaufzeit Median (Stunden)"], rows);
  }
  if (table === "sla") {
    const s = report.sla;
    return buildCsv(
      ["Frist", "Eingehalten", "Verletzt", "Entschieden", "Quote in Prozent"],
      [
        ["Reaktion", s.response.met, s.response.missed, s.response.decided, orEmpty(s.response.percent)],
        ["Lösung", s.resolve.met, s.resolve.missed, s.resolve.decided, orEmpty(s.resolve.percent)],
      ]
    );
  }
  if (table === "auslastung") {
    const rows = report.utilization.rows.map((u) => [u.authorName, u.entries, u.minutes, u.billableMinutes, u.nonBillableMinutes, orEmpty(u.billablePercent)]);
    rows.push(["Summe", "", report.utilization.totals.minutes, report.utilization.totals.billableMinutes, report.utilization.totals.nonBillableMinutes, ""]);
    return buildCsv(["Mitarbeiter", "Einträge", "Minuten gesamt", "Minuten abrechenbar", "Minuten nicht abrechenbar", "Abrechenbar in Prozent"], rows);
  }
  if (table === "zeitarten") {
    const a = report.activities;
    const rows = a.types.map((t) => [t.code, t.label, billingWord(t.billable), t.entries, t.minutes, t.billable ? t.billedMinutes : ""]);
    rows.push(["Summe", "", "", a.totals.entries, a.totals.minutes, a.totals.billedMinutes]);
    rows.push(["davon abrechenbar", "", "abrechenbar", "", a.totals.billableMinutes, a.totals.billedMinutes]);
    rows.push(["davon ohne Berechnung", "", "ohne Berechnung", "", a.totals.nonBillableMinutes, ""]);
    return buildCsv(["Zeitart", "Bezeichnung", "Abrechnung", "Tätigkeiten", "Minuten erfasst", "Minuten abgerechnet"], rows);
  }
  if (table === "mitarbeiter-zeitart") {
    return buildCsv(["Mitarbeiter", "Zeitart", "Bezeichnung", "Abrechnung", "Tätigkeiten", "Minuten erfasst", "Minuten abgerechnet"], crossRows(report.activities.byUser, "authorName", report.activities));
  }
  if (table === "kunden-zeitart") {
    return buildCsv(["Kunde", "Zeitart", "Bezeichnung", "Abrechnung", "Tätigkeiten", "Minuten erfasst", "Minuten abgerechnet"], crossRows(report.activities.byCustomer, "customerName", report.activities));
  }
  if (table === "kategorien") {
    return buildCsv(
      ["Kategorie", "Tickets", "Anteil in Prozent"],
      report.topCategories.rows.map((r) => [r.category, r.count, orEmpty(r.percent)])
    );
  }
  return null;
}

module.exports = {
  rangeMs, validateRange, median, percentile, monthKey,
  ticketsByCustomerMonth, cycleTime, responseTime, slaQuote, utilization, activityBreakdown, topCategories, overview,
  toCsv, buildCsv, CSV_TABLES,
};
