// Der eine Kundenbericht (P10 monatsbericht): ergänzt den Ticket-/SLA-/Zeiten-Bericht
// (lib/monthly-report.js) um Verfügbarkeit (status), RMM-Kennzahlen (doku), Fristen (doku + eigene
// Verträge) und Zufriedenheit (CSAT) und liefert daraus die flachen Kennzahlen für Zusammenfassung und
// die Management-CSV über alle Kunden. Die Datenquellen kommen als Funktionen herein
// (lib/report-sources.js im Betrieb, Attrappen im Test): eine ausgefallene Quelle wird zu
// { available: false, reason } und der Bericht entsteht trotzdem.
"use strict";
const MR = require("./monthly-report");
const { csvCell } = require("./report");

const DEADLINE_DAYS = 90;

const pad2 = (n) => String(n).padStart(2, "0");

// Heute in Ortszeit (Europe/Berlin) als ISO-Tag — „in 90 Tagen“ zählt ab dem Berichtsdatum.
function berlinToday(now) {
  const p = MR.localParts(now);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}
function dayDiff(toIso, fromIso) {
  const t = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  return Math.round((t(toIso) - t(fromIso)) / 86400000);
}
function severityFor(daysLeft) {
  return daysLeft <= 7 ? "critical" : daysLeft <= 30 ? "warning" : "info";
}

// Vertragsabläufe aus dem eigenen Bestand (report.contracts): aktive Verträge, deren Ablauf in den
// nächsten `days` Tagen liegt oder schon verstrichen ist. Beendete (inaktive) Verträge fallen weg.
function contractDeadlines(contracts, today, days = DEADLINE_DAYS) {
  const out = [];
  for (const c of contracts || []) {
    if (!c.active || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.renewsAt || ""))) continue;
    const daysLeft = dayDiff(c.renewsAt, today);
    if (daysLeft > days) continue;
    out.push({ kind: "contract", title: c.name, due: c.renewsAt, daysLeft, url: null, severity: severityFor(daysLeft) });
  }
  return out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.title.localeCompare(b.title, "de")));
}

// Hat der Kunde im Monat irgendetwas bewegt (Ticket neu/gelöst/in der Liste oder erfasste Zeit)? Ohne
// Berührung bekäme er ein leeres PDF — ZIP und Versand lassen ihn aus.
function hasActivity(report) {
  return report.tickets.new > 0 || report.tickets.closed > 0 || report.tickets.list.length > 0 || report.activities.totals.entries > 0;
}

// Reihenfolge-erhaltendes Abarbeiten mit höchstens `limit` gleichzeitigen Aufgaben — die Quellen
// (status, doku) bekommen bei vielen Kunden nie mehr als eine Handvoll Anfragen gleichzeitig.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const REASON_WORDS = {
  "keine-central-id": "der Kunde ist nicht mit dem Kundenstamm verknüpft",
  "nicht-gefunden": "die Quelle kennt den Kunden nicht oder bietet die Auswertung noch nicht an",
  "kein-secret": "die Verbindung zur Quelle ist nicht eingerichtet",
};
function reasonText(reason) {
  return REASON_WORDS[reason] || "die Quelle war bei der Berichtserstellung nicht erreichbar";
}

// Ergänzt `report` (Ergebnis von MR.buildMonthlyReport) um availability, security, deadlines, csat
// und notes. `sources`: { availability(central, month), security(central, month), deadlines(central,
// days), csat({ customerId, from, to }) }; jede darf null/{available:false} liefern oder werfen.
// csat === null heißt „Route gibt es nicht“: der Abschnitt entfällt ganz.
async function enrich(report, sources, { now = Date.now(), days = DEADLINE_DAYS } = {}) {
  const central = report.customer.centralId || null;
  const guarded = async (fn) => {
    try {
      return await fn();
    } catch {
      return { available: false, reason: "fehler" };
    }
  };
  const needsCentral = (fn) => (central ? guarded(fn) : Promise.resolve({ available: false, reason: "keine-central-id" }));
  const [availability, security, dokuDeadlines, csat] = await Promise.all([
    needsCentral(() => sources.availability(central, report.month)),
    needsCentral(() => sources.security(central, report.month)),
    needsCentral(() => sources.deadlines(central, days)),
    guarded(() => sources.csat({ customerId: report.customer.id, from: report.from, to: report.to })),
  ]);

  const today = berlinToday(now);
  const contractItems = contractDeadlines(report.contracts, today, days);
  const dokuOk = !!(dokuDeadlines && dokuDeadlines.available);
  const items = [...contractItems, ...(dokuOk ? dokuDeadlines.items || [] : [])].sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.title.localeCompare(b.title, "de")));

  report.availability = availability || { available: false, reason: "fehler" };
  report.security = security || { available: false, reason: "fehler" };
  report.deadlines = {
    available: dokuOk || contractItems.length > 0,
    days,
    today,
    items: dokuOk || contractItems.length > 0 ? items : [],
    sources: {
      tickets: { available: true },
      doku: dokuOk ? { available: true } : { available: false, reason: (dokuDeadlines && dokuDeadlines.reason) || "fehler" },
    },
  };
  report.csat = csat === null || csat === undefined ? null : csat;

  const notes = [];
  if (!report.availability.available) notes.push(`Verfügbarkeit: keine Daten verfügbar (${reasonText(report.availability.reason)}).`);
  if (!report.security.available) notes.push(`Geräte und Sicherheit: keine Daten verfügbar (${reasonText(report.security.reason)}).`);
  if (!dokuOk) notes.push(`Fristen aus der Dokumentation: keine Daten verfügbar (${reasonText(report.deadlines.sources.doku.reason)}); die Vertragsfristen stehen vollständig im Bericht.`);
  if (report.csat && !report.csat.available) notes.push(`Zufriedenheit: keine Daten verfügbar (${reasonText(report.csat.reason)}).`);
  notes.push("Verfügbarkeit: Anteil erfolgreicher Prüfungen der überwachten Dienste (Erreichbarkeit), gewichtet nach der Zahl der Prüfungen; Monatsgrenzen in Ortszeit.");
  notes.push("Geräte, Patch-Stand, Online-Zahlen und offene Tickets: Stand der Berichtserstellung, kein Monatswert. Patch-Stand = Anteil der Geräte ohne ausstehende Updates.");
  notes.push(`Fristen: die nächsten ${days} Tage ab dem Berichtsdatum, bereits verstrichene Fristen eingeschlossen.`);
  report.notes = notes;
  return report;
}

// --- Flache Kennzahlen (Zusammenfassung im PDF, Zeile der Management-CSV) -------------------------------
function summaryKpis(report) {
  const av = report.availability && report.availability.available ? report.availability : null;
  const sec = report.security && report.security.available ? report.security : null;
  const dl = report.deadlines && report.deadlines.available ? report.deadlines : null;
  const cs = report.csat && report.csat.available ? report.csat : null;
  const b = sec && sec.backups && sec.backups.jobs > 0 ? sec.backups : null;
  const missing = [];
  if (report.availability && !av) missing.push("ohne Verfügbarkeit");
  if (report.security && !sec) missing.push("ohne Geräte und Sicherheit");
  if (report.deadlines && !dl) missing.push("ohne Fristen");
  if (report.csat && !cs) missing.push("ohne Zufriedenheit");
  const t = report.activities.totals;
  return {
    ticketsNew: report.tickets.new,
    ticketsClosed: report.tickets.closed,
    ticketsOpenNow: report.tickets.openNow,
    slaResponsePercent: report.sla.response.percent,
    slaResolvePercent: report.sla.resolve.percent,
    responseMedianHours: report.responseTime.medianHours,
    resolutionMedianHours: report.resolutionTime.medianHours,
    minutes: t.minutes,
    billableMinutes: t.billableMinutes,
    availabilityPercent: av ? av.total.availabilityPercent : null,
    incidents: av ? av.total.incidents : null,
    downMinutes: av ? av.total.downMinutes : null,
    devicesTotal: sec ? sec.devices.total : null,
    devicesWithAgent: sec ? sec.devices.withAgent : null,
    patchCompliancePercent: sec ? sec.patching.complianceRate : null,
    patchesFailed: sec ? sec.patching.failed : null,
    backupRuns: b ? b.runs : null,
    backupOk: b ? b.ok : null,
    backupFailed: b ? b.failed : null,
    avThreats: sec && sec.antivirus ? sec.antivirus.threatsMonth : null,
    alertsOpenAtEnd: sec ? sec.alerts.openAtMonthEnd : null,
    deadlinesCount: dl ? dl.items.length : null,
    deadlinesOverdue: dl ? dl.items.filter((i) => i.daysLeft < 0).length : null,
    deadlinesWithin30: dl ? dl.items.filter((i) => i.daysLeft >= 0 && i.daysLeft <= 30).length : null,
    csatAverage: cs ? cs.average : null,
    csatAnswered: cs ? cs.answered : null,
    dataNote: missing.length ? missing.join(", ") : "vollständig",
  };
}

// --- Management-CSV: eine Zeile je Kunde ------------------------------------------------------------------
const dec = (maxDigits) => (v) => (v == null ? "" : Number(v).toLocaleString("de-DE", { maximumFractionDigits: maxDigits, useGrouping: false }));
const int = dec(0);
const one = dec(1);
const two = dec(2);
const hours = (minutes) => (minutes == null ? "" : one(Math.round((minutes / 60) * 100) / 100));

// key: Kennzahl aus summaryKpis (oder Sonderspalte), fmt: Darstellung. Keine Beträge — die
// Übersicht braucht nur das Recht „Berichte sehen“, nicht „Preise sehen“.
const CSV_COLUMNS = [
  { key: "customer", label: "Kunde", get: (r) => r.customer.name },
  { key: "month", label: "Monat", get: (r) => r.month },
  { key: "ticketsNew", label: "Tickets neu", fmt: int },
  { key: "ticketsClosed", label: "Tickets gelöst", fmt: int },
  { key: "ticketsOpenNow", label: "Tickets offen (Stand Erstellung)", fmt: int },
  { key: "slaResponsePercent", label: "SLA Reaktion (%)", fmt: one },
  { key: "slaResolvePercent", label: "SLA Lösung (%)", fmt: one },
  { key: "responseMedianHours", label: "Reaktionszeit Median (h)", fmt: one },
  { key: "resolutionMedianHours", label: "Lösungszeit Median (h)", fmt: one },
  { key: "minutesHours", label: "Erfasste Zeit (h)", get: (r, k) => hours(k.minutes) },
  { key: "billableHours", label: "davon abrechenbar (h)", get: (r, k) => hours(k.billableMinutes) },
  { key: "availabilityPercent", label: "Verfügbarkeit (%)", fmt: two },
  { key: "incidents", label: "Störungen", fmt: int },
  { key: "downMinutes", label: "Ausfallzeit (Min.)", fmt: int },
  { key: "devicesTotal", label: "Geräte gesamt", fmt: int },
  { key: "devicesWithAgent", label: "Geräte mit Agent", fmt: int },
  { key: "patchCompliancePercent", label: "Patch-Compliance (%)", fmt: one },
  { key: "patchesFailed", label: "Updates fehlgeschlagen", fmt: int },
  { key: "backupRuns", label: "Sicherungsläufe", fmt: int },
  { key: "backupOk", label: "Sicherungen erfolgreich", fmt: int },
  { key: "backupFailed", label: "Sicherungen fehlgeschlagen", fmt: int },
  { key: "avThreats", label: "Virenschutz-Funde", fmt: int },
  { key: "alertsOpenAtEnd", label: "Offene Alarme am Monatsende", fmt: int },
  { key: "deadlinesCount", label: "Fristen (90 Tage)", fmt: int },
  { key: "deadlinesOverdue", label: "davon überfällig", fmt: int },
  { key: "deadlinesWithin30", label: "davon in 30 Tagen", fmt: int },
  { key: "csatAverage", label: "Zufriedenheit Durchschnitt", fmt: one },
  { key: "csatAnswered", label: "Bewertungen", fmt: int },
  { key: "dataNote", label: "Datenstand" },
];

// BOM, Semikolon, CRLF — wie der Leistungsnachweis (lib/report.js toCsv); Zellen über csvCell
// (Schutz gegen Formelinjektion). Fehlende Daten sind eine leere Zelle, nie 0.
function monatsuebersichtCsv(reports) {
  const lines = [CSV_COLUMNS.map((c) => c.label)];
  for (const report of reports) {
    const k = summaryKpis(report);
    lines.push(CSV_COLUMNS.map((c) => {
      if (c.get) return c.get(report, k);
      const v = k[c.key];
      return c.fmt ? c.fmt(v) : v == null ? "" : v;
    }));
  }
  return "﻿" + lines.map((line) => line.map(csvCell).join(";")).join("\r\n") + "\r\n";
}

module.exports = { DEADLINE_DAYS, berlinToday, contractDeadlines, hasActivity, mapLimit, enrich, summaryKpis, monatsuebersichtCsv, CSV_COLUMNS, REASON_WORDS, reasonText };
