// Availability math and retention/compaction. Kept separate from the scheduler so the percentage
// calculation can be unit-tested against a fixed set of rows without touching a real clock or DB
// file (see test/availability.test.js).
//
// Zwei Tabellen, eine Grenze: `checks_hourly` enthält jede volle Stunde VOR dem Wasserstand
// `meta.compacted_until` genau einmal, `checks_raw` ist ab dem Wasserstand maßgeblich. Jede Rechnung
// (Fenster, Tagesbalken, Listen) trennt an diesem Wasserstand — nie an „jetzt minus 30 Tage" und
// schon gar nicht an „Ende des Zeitraums minus 30 Tage": Rohzeilen VOR dem Wasserstand stehen zwar
// bis zu 30 Tage noch in checks_raw, sind aber schon in checks_hourly enthalten und würden sonst
// doppelt zählen. (Audit A6: compact() addierte stündlich alle Rohzeilen der letzten 30 Tage erneut
// auf, und ein SLA-Bericht für einen vergangenen Monat las nur die noch vorhandenen Rohzeilen.)
const RAW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const HOURLY_RETENTION_MS = 366 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Ticks können sich überlappen: eine langsame Prüfung aus dem vorigen Tick schreibt ihre Rohzeile
// mit dessen Zeitstempel erst später. Verdichtet wird deshalb nur eine Stunde, die seit mindestens
// dieser Zeit vorbei ist — sonst läge die späte Zeile unter dem Wasserstand und zählte nirgends.
const COMPACT_GRACE_MS = 10 * 60 * 1000;
const WATERMARK_KEY = "compacted_until";

const floorHour = (ts) => Math.floor(ts / HOUR_MS) * HOUR_MS;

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

function ensureMeta(db) {
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
}

// Wasserstand der Verdichtung. Fehlt er (Datenbank, auf der compact() noch nie lief, z. B. in
// Tests), gilt die frühere Grenze „jetzt minus Rohaufbewahrung" — relativ zu `now`, nie zu einem
// Zeitraumende.
function getWatermark(db, now = Date.now()) {
  ensureMeta(db);
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(WATERMARK_KEY);
  const value = row ? Number(row.value) : NaN;
  return Number.isFinite(value) ? value : floorHour(now - RAW_RETENTION_MS);
}

function setWatermark(db, ts) {
  ensureMeta(db);
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(WATERMARK_KEY, String(ts));
}

// Die Zeilen eines Fensters, getrennt am Wasserstand (siehe Kopfkommentar) — gemeinsame Grundlage
// für Prozent und Zählwerte, damit beide nie auseinanderlaufen.
function windowRows(db, monitorId, sinceTs, untilTs, now = Date.now()) {
  const watermark = getWatermark(db, now);
  const hourlyRows = db
    .prepare("SELECT up_count as upCount, total_count as totalCount FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ? AND hour_ts < ?")
    .all(monitorId, sinceTs, Math.min(watermark, untilTs));
  const rawRows = db
    .prepare("SELECT up, counted FROM checks_raw WHERE monitor_id = ? AND ts >= ? AND ts <= ?")
    .all(monitorId, Math.max(sinceTs, watermark), untilTs);
  return { rawRows, hourlyRows };
}

function windowAvailability(db, monitorId, sinceTs, untilTs, now = Date.now()) {
  const { rawRows, hourlyRows } = windowRows(db, monitorId, sinceTs, untilTs, now);
  return percentFromRows(rawRows, hourlyRows);
}

// Gezählte Prüfungen im Fenster ({ up, total }) — für den Gesamtwert mehrerer Monitore im
// Monatsbericht, der nach Prüfungen gewichtet wird statt Prozentwerte zu mitteln.
function windowCounts(db, monitorId, sinceTs, untilTs, now = Date.now()) {
  const { rawRows, hourlyRows } = windowRows(db, monitorId, sinceTs, untilTs, now);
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
  return { up, total };
}

const SUMMARY_WINDOWS = { h24: DAY_MS, d7: 7 * DAY_MS, d30: 30 * DAY_MS, d90: 90 * DAY_MS };

// Verfügbarkeit 24 h / 7 / 30 / 90 Tage für VIELE Monitore mit genau zwei gruppierten Abfragen
// (statt acht je Monitor — Audit A6: bei 400+ Monitoren blockierte jede Listenansicht den
// Scheduler). `ids` = null heißt: alle Monitore. Liefert Map<monitorId, {h24,d7,d30,d90}>; ein
// Monitor ohne gezählte Prüfung bekommt überall null.
function summarizeMonitors(db, ids, now = Date.now()) {
  const out = new Map();
  if (Array.isArray(ids) && ids.length === 0) return out;
  const watermark = getWatermark(db, now);
  const keys = Object.keys(SUMMARY_WINDOWS);
  const since = Object.fromEntries(keys.map((k) => [k, now - SUMMARY_WINDOWS[k]]));
  const sums = (tsCol, upCol, totalExpr) =>
    keys.map((k) => `SUM(CASE WHEN ${tsCol} >= ${since[k]} THEN ${upCol} ELSE 0 END) AS up_${k}, SUM(CASE WHEN ${tsCol} >= ${since[k]} THEN ${totalExpr} ELSE 0 END) AS total_${k}`).join(", ");
  const idFilter = Array.isArray(ids) ? `AND monitor_id IN (${ids.map(() => "?").join(",")})` : "";
  const idArgs = Array.isArray(ids) ? ids : [];
  const hourly = db
    .prepare(`SELECT monitor_id, ${sums("hour_ts", "up_count", "total_count")} FROM checks_hourly WHERE hour_ts >= ? AND hour_ts < ? ${idFilter} GROUP BY monitor_id`)
    .all(since.d90, Math.min(watermark, now), ...idArgs);
  const raw = db
    .prepare(`SELECT monitor_id, ${sums("ts", "up", "1")} FROM checks_raw WHERE counted = 1 AND ts >= ? AND ts <= ? ${idFilter} GROUP BY monitor_id`)
    .all(Math.max(since.d90, watermark), now, ...idArgs);
  const acc = new Map();
  for (const row of [...hourly, ...raw]) {
    const a = acc.get(row.monitor_id) || Object.fromEntries(keys.map((k) => [k, { up: 0, total: 0 }]));
    for (const k of keys) {
      a[k].up += row[`up_${k}`] || 0;
      a[k].total += row[`total_${k}`] || 0;
    }
    acc.set(row.monitor_id, a);
  }
  const all = Array.isArray(ids) ? ids : [...acc.keys()];
  for (const id of all) {
    const a = acc.get(id);
    out.set(id, Object.fromEntries(keys.map((k) => [k, a && a[k].total > 0 ? (a[k].up / a[k].total) * 100 : null])));
  }
  return out;
}

function summarizeMonitor(db, monitorId, now = Date.now()) {
  return summarizeMonitors(db, [monitorId], now).get(monitorId);
}

// Verdichtet jede volle Stunde zwischen Wasserstand und aktueller (unvollständiger) Stunde genau
// einmal nach checks_hourly, setzt den Wasserstand weiter und kürzt beide Tabellen auf ihre
// Aufbewahrung. Idempotent: ein zweiter Lauf in derselben Stunde findet nichts Neues, und selbst
// ein doppelt verdichteter Stundenwert würde ersetzt, nicht addiert.
function compact(db, now = Date.now()) {
  const currentHourStart = floorHour(now - COMPACT_GRACE_MS);
  ensureMeta(db);
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(WATERMARK_KEY);
  const from = row && Number.isFinite(Number(row.value)) ? Number(row.value) : 0;
  const tx = db.transaction(() => {
    if (from < currentHourStart) {
      db.prepare(
        `INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count, avg_latency_ms)
         SELECT monitor_id, (ts / ${HOUR_MS}) * ${HOUR_MS} AS hour_ts, SUM(up), COUNT(*), CAST(ROUND(AVG(latency_ms)) AS INTEGER)
           FROM checks_raw WHERE counted = 1 AND ts >= ? AND ts < ?
          GROUP BY monitor_id, hour_ts
         ON CONFLICT(monitor_id, hour_ts) DO UPDATE SET
           up_count = excluded.up_count, total_count = excluded.total_count, avg_latency_ms = excluded.avg_latency_ms`
      ).run(from, currentHourStart);
      setWatermark(db, currentHourStart);
    }
    db.prepare("DELETE FROM checks_raw WHERE ts < ?").run(now - RAW_RETENTION_MS);
    db.prepare("DELETE FROM checks_hourly WHERE hour_ts < ?").run(now - HOURLY_RETENTION_MS);
  });
  tx();
}

// Reparatur der vor dem Wasserstand mehrfach aufaddierten Stundenwerte (Migration 10):
// - Stunden, für die noch Rohzeilen vorliegen, werden aus checks_raw exakt neu aufgebaut.
// - Ältere Stunden lassen sich nicht rekonstruieren. Sie wurden aber mit jeder Verdichtung um
//   dieselben Zählwerte erhöht, das Verhältnis up/total stimmt also noch — nur ihr Gewicht ist
//   aufgebläht. Deshalb werden sie auf die höchstens mögliche Zahl Prüfungen je Stunde
//   (3600 / Intervall) normiert, das Verhältnis bleibt erhalten.
// Danach steht der Wasserstand auf der aktuellen Stunde.
function repairHourly(db, now = Date.now()) {
  const currentHourStart = floorHour(now);
  // Normierung zuerst: höchstens eine Prüfung je Intervall und Stunde (mindestens 1, höchstens 360
  // bei 10 s). Die danach exakt aus checks_raw neu aufgebauten Stunden bleiben so unangetastet.
  db.exec(`
    UPDATE checks_hourly SET
      up_count = CAST(ROUND(CAST(up_count AS REAL) * (
        SELECT MAX(1, MIN(360, 3600 / MAX(m.interval_seconds, 10))) FROM monitors m WHERE m.id = checks_hourly.monitor_id
      ) / total_count) AS INTEGER),
      total_count = (SELECT MAX(1, MIN(360, 3600 / MAX(m.interval_seconds, 10))) FROM monitors m WHERE m.id = checks_hourly.monitor_id)
    WHERE total_count > (SELECT MAX(1, MIN(360, 3600 / MAX(m.interval_seconds, 10))) FROM monitors m WHERE m.id = checks_hourly.monitor_id)
  `);
  const firstRaw = db.prepare("SELECT monitor_id, MIN(ts) AS minTs FROM checks_raw GROUP BY monitor_id").all();
  const delHourly = db.prepare("DELETE FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ?");
  for (const r of firstRaw) {
    // Die erste Stunde mit Rohzeilen kann schon teilweise gekürzt sein — sie bleibt, wie sie war
    // (oben normiert), neu aufgebaut werden nur die vollständig vorliegenden Stunden danach.
    delHourly.run(r.monitor_id, floorHour(r.minTs) + HOUR_MS);
    db.prepare(
      `INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count, avg_latency_ms)
       SELECT monitor_id, (ts / ${HOUR_MS}) * ${HOUR_MS} AS hour_ts, SUM(up), COUNT(*), CAST(ROUND(AVG(latency_ms)) AS INTEGER)
         FROM checks_raw WHERE monitor_id = ? AND counted = 1 AND ts >= ? AND ts < ?
        GROUP BY monitor_id, hour_ts
       ON CONFLICT(monitor_id, hour_ts) DO UPDATE SET
         up_count = excluded.up_count, total_count = excluded.total_count, avg_latency_ms = excluded.avg_latency_ms`
    ).run(r.monitor_id, floorHour(r.minTs) + HOUR_MS, currentHourStart);
  }
  setWatermark(db, currentHourStart);
}

// One bucket per calendar day (UTC) for the last `days` days — the public status page's uptime
// bar. Built from the same two tables as windowAvailability, just bucketed by day instead of
// summed over the whole window — and split at the same watermark, so no check counts twice.
function dailySeries(db, monitorId, days = 90, now = Date.now()) {
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const sinceTs = todayStart - (days - 1) * DAY_MS;
  const watermark = getWatermark(db, now);
  const hourlyRows = db.prepare("SELECT hour_ts as hourTs, up_count as upCount, total_count as totalCount FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ? AND hour_ts < ?").all(monitorId, sinceTs, watermark);
  const rawRows = db.prepare("SELECT ts, up, counted FROM checks_raw WHERE monitor_id = ? AND ts >= ? AND counted = 1").all(monitorId, Math.max(sinceTs, watermark));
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

module.exports = {
  windowAvailability, windowCounts, summarizeMonitor, summarizeMonitors, percentFromRows, compact, repairHourly, dailySeries,
  getWatermark, setWatermark, RAW_RETENTION_MS, HOURLY_RETENTION_MS, WATERMARK_KEY,
};
