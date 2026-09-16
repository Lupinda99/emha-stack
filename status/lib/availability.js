// Availability math and retention/compaction. Kept separate from the scheduler so the percentage
// calculation can be unit-tested against a fixed set of rows without touching a real clock or DB
// file (see test/availability.test.js).
const RAW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const HOURLY_RETENTION_MS = 366 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

// Pure function: given raw rows ({ts, up, counted}) and hourly rows ({hourTs, upCount, totalCount})
// covering a window, returns the percentage (or null if there's nothing counted at all).
function percentFromRows(rawRows, hourlyRows) {
  let up = 0;
  let total = 0;
  for (const r of hourlyRows) {
    up += r.upCount;
    total += r.totalCount;
  }
  for (const r of rawRows) {
    if (!r.counted) continue;
    total += 1;
    if (r.up) up += 1;
  }
  if (total === 0) return null;
  return (up / total) * 100;
}

function windowAvailability(db, monitorId, sinceTs, untilTs) {
  const rawCutoff = untilTs - RAW_RETENTION_MS;
  const hourlyBoundary = Math.max(sinceTs, rawCutoff);
  const hourlyRows = db
    .prepare("SELECT up_count as upCount, total_count as totalCount FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ? AND hour_ts < ?")
    .all(monitorId, sinceTs, Math.min(hourlyBoundary, untilTs));
  const rawRows = db
    .prepare("SELECT up, counted FROM checks_raw WHERE monitor_id = ? AND ts >= ? AND ts <= ?")
    .all(monitorId, Math.max(sinceTs, hourlyBoundary), untilTs);
  return percentFromRows(rawRows, hourlyRows);
}

function summarizeMonitor(db, monitorId, now = Date.now()) {
  const windows = { h24: 24 * 60 * 60 * 1000, d7: 7 * 24 * 60 * 60 * 1000, d30: 30 * 24 * 60 * 60 * 1000, d90: 90 * 24 * 60 * 60 * 1000 };
  const out = {};
  for (const [key, ms] of Object.entries(windows)) {
    out[key] = windowAvailability(db, monitorId, now - ms, now);
  }
  return out;
}

// Rolls up any checks_raw row older than the current (incomplete) hour into checks_hourly, then
// trims both tables to their retention windows. Idempotent — safe to run every cycle.
function compact(db, now = Date.now()) {
  const currentHourStart = Math.floor(now / HOUR_MS) * HOUR_MS;
  const rows = db
    .prepare("SELECT monitor_id, ts, up, latency_ms FROM checks_raw WHERE ts < ? AND counted = 1")
    .all(currentHourStart);
  const buckets = new Map();
  for (const r of rows) {
    const hourTs = Math.floor(r.ts / HOUR_MS) * HOUR_MS;
    const key = `${r.monitor_id}:${hourTs}`;
    if (!buckets.has(key)) buckets.set(key, { monitorId: r.monitor_id, hourTs, up: 0, total: 0, latencySum: 0, latencyCount: 0 });
    const b = buckets.get(key);
    b.total += 1;
    if (r.up) b.up += 1;
    if (r.latency_ms != null) { b.latencySum += r.latency_ms; b.latencyCount += 1; }
  }
  const upsert = db.prepare(`
    INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count, avg_latency_ms)
    VALUES (@monitorId, @hourTs, @up, @total, @avgLatency)
    ON CONFLICT(monitor_id, hour_ts) DO UPDATE SET
      up_count = up_count + excluded.up_count,
      total_count = total_count + excluded.total_count,
      avg_latency_ms = CASE WHEN excluded.avg_latency_ms IS NULL THEN avg_latency_ms ELSE
        (COALESCE(avg_latency_ms,0) * total_count + excluded.avg_latency_ms * excluded.total_count) / (total_count + excluded.total_count) END
  `);
  const tx = db.transaction((list) => {
    for (const b of list) {
      upsert.run({ monitorId: b.monitorId, hourTs: b.hourTs, up: b.up, total: b.total, avgLatency: b.latencyCount ? Math.round(b.latencySum / b.latencyCount) : null });
    }
  });
  tx([...buckets.values()]);

  db.prepare("DELETE FROM checks_raw WHERE ts < ?").run(now - RAW_RETENTION_MS);
  db.prepare("DELETE FROM checks_hourly WHERE hour_ts < ?").run(now - HOURLY_RETENTION_MS);
}

// One bucket per calendar day (UTC) for the last `days` days — the public status page's uptime
// bar. Built from the same two tables as windowAvailability, just bucketed by day instead of
// summed over the whole window.
const DAY_MS = 24 * 60 * 60 * 1000;
function dailySeries(db, monitorId, days = 90, now = Date.now()) {
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const sinceTs = todayStart - (days - 1) * DAY_MS;
  const hourlyRows = db.prepare("SELECT hour_ts as hourTs, up_count as upCount, total_count as totalCount FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ?").all(monitorId, sinceTs);
  const rawRows = db.prepare("SELECT ts, up, counted FROM checks_raw WHERE monitor_id = ? AND ts >= ? AND counted = 1").all(monitorId, sinceTs);
  const buckets = new Map();
  for (const r of hourlyRows) {
    const day = Math.floor(r.hourTs / DAY_MS) * DAY_MS;
    if (!buckets.has(day)) buckets.set(day, { up: 0, total: 0 });
    const b = buckets.get(day);
    b.up += r.upCount;
    b.total += r.totalCount;
  }
  for (const r of rawRows) {
    const day = Math.floor(r.ts / DAY_MS) * DAY_MS;
    if (!buckets.has(day)) buckets.set(day, { up: 0, total: 0 });
    const b = buckets.get(day);
    b.total += 1;
    if (r.up) b.up += 1;
  }
  const out = [];
  for (let day = sinceTs; day <= todayStart; day += DAY_MS) {
    const b = buckets.get(day);
    out.push({ dayStart: day, percent: b && b.total > 0 ? (b.up / b.total) * 100 : null });
  }
  return out;
}

module.exports = { windowAvailability, summarizeMonitor, percentFromRows, compact, dailySeries, RAW_RETENTION_MS, HOURLY_RETENTION_MS };
