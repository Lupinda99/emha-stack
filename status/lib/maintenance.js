// Whether a monitor is currently inside a maintenance window — checks during this window count
// neither toward availability nor trigger alerts. Pure matching function first (testable without
// a DB or a real clock), then a thin DB-backed wrapper used by the scheduler.
//
// Wöchentliche Fenster rechnen in der Zeitzone des Fensters (`tz`, Standard für neue Fenster
// Europe/Berlin) — per Intl in der App, nicht per TZ-Variable im Container. Ein Fenster ohne `tz`
// (Altbestand) bleibt in UTC. Fenster über Mitternacht bzw. über das Wochenende hinaus zählen
// modulo einer Woche weiter, statt um 24:00 abzubrechen.
const DEFAULT_TZ = "Europe/Berlin";
const WEEK_MIN = 7 * 24 * 60;
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const formatters = new Map();
function formatterFor(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  }
  return formatters.get(tz);
}

// Wochentag (0 = Sonntag) und Minute des Tages in der Zeitzone `tz`.
function localWeekMinute(now, tz) {
  if (!tz || tz === "UTC") {
    const d = new Date(now);
    return { weekday: d.getUTCDay(), minuteOfDay: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  const parts = Object.fromEntries(formatterFor(tz).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  return { weekday: WEEKDAY_INDEX[parts.weekday], minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute) };
}

function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function windowIsActive(win, now) {
  if (win.kind === "once") {
    return win.startTs != null && win.endTs != null && now >= win.startTs && now < win.endTs;
  }
  if (win.kind === "weekly") {
    const { weekday, minuteOfDay } = localWeekMinute(now, win.tz || "UTC");
    const nowMin = weekday * 1440 + minuteOfDay;
    const startMin = win.weekday * 1440 + win.startMinute;
    const sinceStart = (((nowMin - startMin) % WEEK_MIN) + WEEK_MIN) % WEEK_MIN;
    return sinceStart < Math.min(win.durationMinutes, WEEK_MIN);
  }
  return false;
}

// windows: array of {monitorId|null, customerId|null, kind, startTs, endTs, weekday, startMinute, durationMinutes, tz}
function isInMaintenance(windows, monitorId, monitorCustomerId, now) {
  return windows.some((w) => {
    const scopeMatches = w.monitorId === monitorId || (w.monitorId == null && w.customerId != null && w.customerId === monitorCustomerId);
    if (!scopeMatches) return false;
    return windowIsActive(w, now);
  });
}

function loadActiveWindows(db) {
  return db
    .prepare("SELECT id, monitor_id as monitorId, customer_id as customerId, title, kind, start_ts as startTs, end_ts as endTs, weekday, start_minute as startMinute, duration_minutes as durationMinutes, tz FROM maintenance_windows")
    .all();
}

function isMonitorInMaintenance(db, monitorId, monitorCustomerId, now = Date.now()) {
  return isInMaintenance(loadActiveWindows(db), monitorId, monitorCustomerId, now);
}

module.exports = { windowIsActive, isInMaintenance, loadActiveWindows, isMonitorInMaintenance, localWeekMinute, isValidTimeZone, DEFAULT_TZ };
