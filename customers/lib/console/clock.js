// Wanduhr der Betriebs-Zeitzone für „Heute" und „Zurückstellen".
//
// Die Container laufen in UTC (keine TZ im Compose). „Morgen 8 Uhr" und „bis Ende des Tages"
// meinen aber die Uhr im Büro — deshalb rechnet dieses Modul ausdrücklich in STACK_TZ
// (Rückfall Europe/Berlin) statt mit `new Date(y, m, d)`, das die Zeitzone des Prozesses nähme.
// Nur Intl aus der Node-Standardbibliothek, keine Abhängigkeit.
"use strict";

const DEFAULT_TZ = "Europe/Berlin";
const HOUR_MS = 60 * 60 * 1000;
const WEEKDAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function zoneOf(env = process.env) {
  const tz = String(env.STACK_TZ || "").trim() || DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

const formatters = new Map();
function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", weekday: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return formatters.get(tz);
}

// Wanduhr-Bestandteile eines Zeitpunkts in der Zone.
function wall(ms, tz) {
  const p = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) p[part.type] = part.value;
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second),
    isoWeekday: WEEKDAYS[p.weekday] || 1,
  };
}

function offsetMs(ms, tz) {
  const w = wall(ms, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - (ms - (((ms % 1000) + 1000) % 1000));
}

// Wanduhrzeit (Monat 1-basiert; Tag darf überlaufen, Date.UTC rechnet das um) → Zeitpunkt.
// Zweimal messen, weil die Umstellung auf Sommer-/Winterzeit zwischen Schätzung und Ergebnis liegen kann.
function fromWall(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const first = offsetMs(guess, tz);
  let result = guess - first;
  const second = offsetMs(result, tz);
  if (second !== first) result = guess - second;
  return result;
}

function startOfDay(ms, tz) {
  const w = wall(ms, tz);
  return fromWall(w.year, w.month, w.day, 0, 0, tz);
}

function endOfDay(ms, tz) {
  const w = wall(ms, tz);
  return fromWall(w.year, w.month, w.day + 1, 0, 0, tz) - 1;
}

// Vorgaben für „Zurückstellen": eine Stunde, morgen 8 Uhr, nächste Woche (Montag 8 Uhr).
const SNOOZE_PRESETS = ["1h", "tomorrow", "week"];

function snoozeUntil(preset, now, tz) {
  const w = wall(now, tz);
  if (preset === "1h") return now + HOUR_MS;
  if (preset === "tomorrow") return fromWall(w.year, w.month, w.day + 1, 8, 0, tz);
  if (preset === "week") {
    const days = (8 - w.isoWeekday) % 7 || 7;
    return fromWall(w.year, w.month, w.day + days, 8, 0, tz);
  }
  return null;
}

module.exports = { zoneOf, wall, fromWall, startOfDay, endOfDay, snoozeUntil, SNOOZE_PRESETS, DEFAULT_TZ, HOUR_MS };
