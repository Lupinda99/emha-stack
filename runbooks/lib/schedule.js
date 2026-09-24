// Terminberechnung für Zeitpläne (Paket J, Ausbau-Runde 2026-09-24): monatlich (Tag), wöchentlich
// (Wochentag), quartalsweise, jährlich (Tag) — je Vorlage. Reine Funktionen, kein I/O.
//
// Dieselbe geprüfte Logik wie tickets/lib/recurring.js (dort für Wartungspläne), nur ohne die
// Ticket-spezifische Sichtbarkeitsabfrage: due() liefert hier reine Zeitplan-Zeilen, welche Kunden
// dazu aktiv sind, klärt server.js separat (schedule_customers JOIN customers WHERE active = 1).
//
// Absichtlich in festen UTC-Stunden statt Europe/Berlin-Ortszeit gerechnet: ein täglicher Job
// braucht keine Wanduhrzeit auf die Minute, nur einen stabilen Kalendertag. Ortszeit-Arithmetik
// (Sommer-/Winterzeit, Zeitzonendatenbank) wäre hier zusätzliche Komplexität ohne Nutzen — der Job
// läuft alle paar Minuten nach (siehe server.js SCHEDULE_CHECK_INTERVAL_MS) und holt eine Fälligkeit
// notfalls beim nächsten Lauf nach. RUN_HOUR_UTC = 5 liegt so früh, dass Berlin (UTC+1/+2) den
// Kalendertag so gut wie nie vor dem Lauf schon gewechselt hat.
const RUN_HOUR_UTC = 5;
const DAY_MS = 24 * 3600 * 1000;

const INTERVALS = ["woechentlich", "monatlich", "quartal", "jaehrlich"];
const INTERVAL_MONTHS = { monatlich: 1, quartal: 3, jaehrlich: 12 };
const WEEKDAY_NAMES = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };
const MONTH_NAMES = { 1: "Januar", 2: "Februar", 3: "März", 4: "April", 5: "Mai", 6: "Juni", 7: "Juli", 8: "August", 9: "September", 10: "Oktober", 11: "November", 12: "Dezember" };

function daysInMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function atRunHour(year, monthIndex, day) {
  return Date.UTC(year, monthIndex, day, RUN_HOUR_UTC, 0, 0, 0);
}

// ISO-Wochentag (1 = Montag … 7 = Sonntag) aus einem Date.
function isoWeekday(date) {
  const d = date.getUTCDay();
  return d === 0 ? 7 : d;
}

// Erster Termin ab `fromMs` (einschließlich). Für "monatlich"/"quartal" zählt nur der Tag im
// Monat (der Abstand zum übernächsten Termin kommt aus advance()). "jährlich" braucht zusätzlich
// den Monat selbst ("Datum" statt nur "Tag", Auftrag Z1) — sonst würde der erste Termin auf den
// nächstgelegenen Kalendertag mit dieser Zahl fallen, egal in welchem Monat.
function firstRunAt({ interval, weekday, dayOfMonth, month }, fromMs = Date.now()) {
  if (!INTERVALS.includes(interval)) return null;
  const from = new Date(fromMs);
  if (interval === "woechentlich") {
    const target = Number(weekday);
    if (!Number.isInteger(target) || target < 1 || target > 7) return null;
    let candidate = atRunHour(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
    for (let i = 0; i < 8; i += 1) {
      if (candidate >= fromMs && isoWeekday(new Date(candidate)) === target) return candidate;
      candidate += DAY_MS;
    }
    return null;
  }
  const day = Number(dayOfMonth);
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  if (interval === "jaehrlich") {
    const targetMonth = Number(month);
    if (!Number.isInteger(targetMonth) || targetMonth < 1 || targetMonth > 12) return null;
    const monthIndex = targetMonth - 1;
    let year = from.getUTCFullYear();
    for (let i = 0; i < 3; i += 1) {
      const candidate = atRunHour(year, monthIndex, Math.min(day, daysInMonth(year, monthIndex)));
      if (candidate >= fromMs) return candidate;
      year += 1;
    }
    return null;
  }
  let year = from.getUTCFullYear();
  let monthIndex = from.getUTCMonth();
  for (let i = 0; i < 24; i += 1) {
    const candidate = atRunHour(year, monthIndex, Math.min(day, daysInMonth(year, monthIndex)));
    if (candidate >= fromMs) return candidate;
    monthIndex += 1;
    if (monthIndex > 11) { monthIndex = 0; year += 1; }
  }
  return null;
}

// Der Termin NACH `currentMs`. Vom bisherigen Termin aus gerechnet, nicht von „jetzt“: ein Lauf,
// der einen Tag zu spät kommt (Neustart, Wartungsfenster), verschiebt damit nicht den ganzen Takt.
// Der Tag im Monat wird auf die Monatslänge geklemmt (31. Januar → 28./29. Februar; Schaltjahr
// entscheidet daysInMonth()).
function advance(currentMs, { interval, dayOfMonth }) {
  if (interval === "woechentlich") return currentMs + 7 * DAY_MS;
  const months = INTERVAL_MONTHS[interval];
  if (!months) return null;
  const d = new Date(currentMs);
  const wanted = Number.isInteger(Number(dayOfMonth)) ? Number(dayOfMonth) : d.getUTCDate();
  const total = d.getUTCMonth() + months;
  const year = d.getUTCFullYear() + Math.floor(total / 12);
  const monthIndex = ((total % 12) + 12) % 12;
  return atRunHour(year, monthIndex, Math.min(wanted, daysInMonth(year, monthIndex)));
}

// Nächster Termin in der Zukunft, ausgehend vom bisherigen. Deckelt die Schleife, damit ein
// verkorkster Wert (Termin weit in der Vergangenheit, Dienst war lange aus) nicht zur Endlosschleife
// wird — ein Zeitplan, der eine Woche aus war, holt trotzdem nur EINEN Durchlauf je Kunde nach
// (server.js erzeugt genau einen, bevor advance() hier weiterschaltet).
function catchUp(currentMs, plan, now = Date.now()) {
  let next = advance(currentMs, plan);
  for (let i = 0; next != null && next <= now && i < 500; i += 1) next = advance(next, plan);
  return next;
}

function describe({ interval, weekday, dayOfMonth, month }) {
  if (interval === "woechentlich") return `jeden ${WEEKDAY_NAMES[weekday] || "Tag"}`;
  if (interval === "monatlich") return `monatlich am ${dayOfMonth}.`;
  if (interval === "quartal") return `alle drei Monate am ${dayOfMonth}.`;
  if (interval === "jaehrlich") return `jährlich am ${dayOfMonth}. ${MONTH_NAMES[month] || ""}`.trim();
  return "";
}

// Alle fälligen, aktiven Zeitpläne.
function due(db, now = Date.now()) {
  return db.prepare(`SELECT * FROM schedules WHERE active = 1 AND next_run_at <= ? ORDER BY next_run_at ASC, id ASC`).all(now);
}

module.exports = { INTERVALS, RUN_HOUR_UTC, DAY_MS, WEEKDAY_NAMES, MONTH_NAMES, firstRunAt, advance, catchUp, due, describe, isoWeekday };
