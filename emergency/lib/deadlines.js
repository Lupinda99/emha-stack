// Fristen des Notfallhandbuchs (Paket P17 fristen): was sich für einen Kunden in diesem Modul
// wiederholt oder abläuft, in der Normalform {kind, title, due, daysLeft, url, severity} für die
// Fristen-Zentrale der Kundenakte (customers) und den Monatsbericht (tickets).
//   review    jährliche Prüfung der Notfallkarte: „Letzte Prüfung" + 12 Monate (lib/reminders.js)
//   validity  „Gültig bis" des Handbuchs (handbook_meta.valid_until)
//   exercise  jährliche Notfallübung bzw. die geplante erste (lib/exercises.js), nur wenn das
//             Handbuch in Gebrauch ist (mindestens ein Szenario)
// Nie geprüft / nie geübt hat KEINE Frist (kein Datum) — das steht weiter in der Attention Queue
// (kind „pruefung"), die Liste hier zeigt nur Termine. Meldefristen offener Vorfälle (Stunden, kein
// Kalendertag) bleiben ebenfalls dort. Keine Kontakte, keine Nummern, keine Inhalte.
"use strict";

const { STALE_REVIEW_MS } = require("./reminders");
const { exerciseStatus } = require("./exercises");

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function berlinDay(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function berlinToday(now = Date.now()) {
  return berlinDay(now);
}

function dayNumber(isoDay) {
  const m = DAY_RE.exec(isoDay);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

function isRealDay(isoDay) {
  const m = DAY_RE.exec(String(isoDay || ""));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

function addDays(isoDay, days) {
  const m = DAY_RE.exec(isoDay);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
}

// Wie in den anderen Apps: <= 7 Tage und überfällig kritisch, <= 30 Warnung, sonst Hinweis.
function severityFor(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "info";
  if (daysLeft <= 7) return "critical";
  if (daysLeft <= 30) return "warning";
  return "info";
}

// customer: Zeile aus `customers` (name, central_id); data: Ergebnis von loadAll (meta, scenarios,
// exercises). Liefert alle Fristen innerhalb von `days` (überfällige eingeschlossen).
function deadlineItems({ customer, data, now = Date.now(), baseUrl = "", days = 90 }) {
  const today = berlinToday(now);
  const url = `${baseUrl}/#/kunden?customer=${customer.central_id}`;
  const ref = { id: customer.central_id, name: customer.name };
  const out = [];
  const push = (kind, title, due) => {
    if (!isRealDay(due)) return;
    const daysLeft = dayNumber(due) - dayNumber(today);
    if (daysLeft > days) return;
    out.push({ kind, title, due, daysLeft, url, severity: severityFor(daysLeft), customer: ref });
  };

  const meta = (data && data.meta) || {};
  if (meta.last_reviewed_at) push("review", "Notfallkarte: jährliche Prüfung", berlinDay(Number(meta.last_reviewed_at) + STALE_REVIEW_MS));
  if (meta.valid_until) push("validity", "Notfallhandbuch: gültig bis", String(meta.valid_until).trim());
  if (data && Array.isArray(data.scenarios) && data.scenarios.length > 0) {
    const st = exerciseStatus(data.exercises || [], data.scenarios, now);
    const due = st.state === "never" ? st.planned : st.nextDue;
    if (due) push("exercise", st.state === "never" ? "Notfallübung: geplant" : "Notfallübung: jährlich", due);
  }
  return out;
}

module.exports = { berlinToday, addDays, severityFor, deadlineItems, STALE_REVIEW_MS, DAY_MS };
