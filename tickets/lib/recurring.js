// Wartungspläne: wann ist ein Plan das nächste Mal fällig? Reine Datumsrechnung ohne Datenbank,
// damit sich jede Taktart mit gestellter Zeit prüfen lässt.
//
// Alle Zeitpunkte sind Millisekunden in UTC; die Fälligkeit liegt immer auf 07:00 UTC, also
// morgens vor Arbeitsbeginn — das Ticket steht da, wenn jemand den Rechner anmacht. Wochentage
// folgen ISO-8601: 1 = Montag … 7 = Sonntag.
const { activeCustomerSql, SYSTEM } = require("./visibility");

const INTERVALS = ["woechentlich", "monatlich", "quartal", "jaehrlich"];
const RUN_HOUR_UTC = 7;
const DAY_MS = 24 * 3600 * 1000;

const INTERVAL_MONTHS = { monatlich: 1, quartal: 3, jaehrlich: 12 };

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

// Erster Termin ab `fromMs` (einschließlich: liegt heute 07:00 UTC noch vor uns und passt der Tag,
// ist heute gemeint). Für Monats-/Quartals-/Jahrestakt zählt nur der Tag im Monat; der Abstand
// kommt danach aus advance().
function firstRunAt({ interval, weekday, dayOfMonth }, fromMs = Date.now()) {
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

// Der Termin NACH `currentMs`. Bewusst vom bisherigen Termin aus gerechnet, nicht von „jetzt":
// ein Lauf, der einen Tag zu spät kommt (Neustart, Wartungsfenster), verschiebt damit nicht den
// ganzen Takt. Der Tag im Monat wird auf die Monatslänge geklemmt (31. Januar → 28./29. Februar).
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

// Alle fälligen Pläne. Ein Plan, dessen Termin mehrfach überfällig ist (Dienst war lange aus),
// erzeugt trotzdem genau EIN Ticket — der Aufrufer ruft danach advance() so oft auf, bis der
// nächste Termin wieder in der Zukunft liegt (siehe catchUp).
// Pläne eines Kunden im Papierkorb (customers.active = 0) laufen NICHT mit: sonst entstünden
// weiter Tickets für einen gelöschten Kunden (siehe lib/visibility.js).
// Hintergrundjob (Wartungspläne ausführen): handelt als System, Kundenkreis SYSTEM.
function due(db, now = Date.now()) {
  return db
    .prepare(
      `SELECT r.* FROM recurring_tickets r
        WHERE r.active = 1 AND r.next_run_at <= ? AND ${activeCustomerSql("r.customer_id", SYSTEM)}
        ORDER BY r.next_run_at ASC, r.id ASC`
    )
    .all(now);
}

// Nächster Termin in der Zukunft, ausgehend vom bisherigen. Deckelt die Schleife, damit ein
// verkorkster Wert (Termin weit in der Vergangenheit) nicht zur Endlosschleife wird.
function catchUp(currentMs, plan, now = Date.now()) {
  let next = advance(currentMs, plan);
  for (let i = 0; next != null && next <= now && i < 500; i += 1) next = advance(next, plan);
  return next;
}

// Alle Termine eines Plans in [fromMs, toMs) — für den Wartungskalender (Paket Q, Ausbau-Runde
// 2026-09-24). Reine Datumsrechnung wie firstRunAt()/advance() oben, unabhängig vom in der
// Datenbank gespeicherten next_run_at: der Kalender zeigt auch vergangene und weiter entfernte
// Monate, nicht nur den je Plan nächsten Termin. `limit` deckelt die Schleife wie bei catchUp().
function occurrencesInRange(plan, fromMs, toMs, { limit = 500 } = {}) {
  const out = [];
  if (!(toMs > fromMs)) return out;
  let next = firstRunAt(plan, fromMs);
  let i = 0;
  while (next != null && next < toMs && i < limit) {
    out.push(next);
    next = advance(next, plan);
    i += 1;
  }
  return out;
}

// Beschreibung des Takts als Satz — steht so in der Verwaltung und im Verlaufseintrag.
const WEEKDAY_NAMES = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };

function describe({ interval, weekday, dayOfMonth }) {
  if (interval === "woechentlich") return `jeden ${WEEKDAY_NAMES[weekday] || "Tag"}`;
  if (interval === "monatlich") return `monatlich am ${dayOfMonth}.`;
  if (interval === "quartal") return `alle drei Monate am ${dayOfMonth}.`;
  if (interval === "jaehrlich") return `jährlich am ${dayOfMonth}.`;
  return "";
}

module.exports = { INTERVALS, RUN_HOUR_UTC, DAY_MS, WEEKDAY_NAMES, firstRunAt, advance, catchUp, due, describe, isoWeekday, occurrencesInRange };
