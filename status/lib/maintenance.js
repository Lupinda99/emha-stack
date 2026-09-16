// Whether a monitor is currently inside a maintenance window — checks during this window count
// neither toward availability nor trigger alerts. Pure matching function first (testable without
// a DB or a real clock), then a thin DB-backed wrapper used by the scheduler.

function windowIsActive(win, now) {
  if (win.kind === "once") {
    return win.startTs != null && win.endTs != null && now >= win.startTs && now < win.endTs;
  }
  if (win.kind === "weekly") {
    const d = new Date(now);
    const weekday = d.getUTCDay();
    const minuteOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (weekday !== win.weekday) return false;
    const start = win.startMinute;
    const end = win.startMinute + win.durationMinutes;
    return minuteOfDay >= start && minuteOfDay < end;
  }
  return false;
}

// windows: array of {monitorId|null, customerId|null, kind, startTs, endTs, weekday, startMinute, durationMinutes}
function isInMaintenance(windows, monitorId, monitorCustomerId, now) {
  return windows.some((w) => {
    const scopeMatches = w.monitorId === monitorId || (w.monitorId == null && w.customerId != null && w.customerId === monitorCustomerId);
    if (!scopeMatches) return false;
    return windowIsActive(w, now);
  });
}

function loadActiveWindows(db) {
  return db
    .prepare("SELECT id, monitor_id as monitorId, customer_id as customerId, kind, start_ts as startTs, end_ts as endTs, weekday, start_minute as startMinute, duration_minutes as durationMinutes FROM maintenance_windows")
    .all();
}

function isMonitorInMaintenance(db, monitorId, monitorCustomerId, now = Date.now()) {
  return isInMaintenance(loadActiveWindows(db), monitorId, monitorCustomerId, now);
}

module.exports = { windowIsActive, isInMaintenance, loadActiveWindows, isMonitorInMaintenance };
