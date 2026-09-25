// Tiefe-Runde 2026-09-26 (Audit A6, Paket 1): Verdichtung mit Wasserstand, Rechnung für
// vergangene Zeiträume, Reparatur-Migration, gesammelte Verfügbarkeit für die Monitorliste.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-availability-"));
const Database = require("better-sqlite3");
const { migrate } = require("../lib/db");
const {
  compact, windowAvailability, summarizeMonitor, summarizeMonitors, repairHourly, dailySeries, getWatermark, RAW_RETENTION_MS,
} = require("../lib/availability");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function freshDb() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
  migrate(db);
  // Migration 10 setzt den Wasserstand auf die echte aktuelle Stunde — die Tests rechnen mit
  // festen Zeitpunkten und beginnen deshalb ohne Wasserstand.
  db.prepare("DELETE FROM meta WHERE key = 'compacted_until'").run();
  return db;
}
function addMonitor(db, interval = 300) {
  return db
    .prepare("INSERT INTO monitors (kind, name, target, interval_seconds, created_at, updated_at) VALUES ('http', 'm', 'example.org', ?, 0, 0)")
    .run(interval).lastInsertRowid;
}
function addChecks(db, monitorId, fromTs, toTs, stepMs, upFn) {
  const ins = db.prepare("INSERT INTO checks_raw (monitor_id, ts, up, latency_ms, counted) VALUES (?, ?, ?, ?, 1)");
  for (let ts = fromTs; ts < toTs; ts += stepMs) ins.run(monitorId, ts, upFn(ts) ? 1 : 0, 100);
}

test("compact: zweimal in derselben Stunde verdoppelt nichts, der Wasserstand steht auf der aktuellen Stunde", () => {
  const db = freshDb();
  const id = addMonitor(db);
  const now = Date.UTC(2026, 8, 25, 12, 30);
  addChecks(db, id, now - 5 * HOUR, now, 5 * 60 * 1000, () => true);
  compact(db, now);
  const first = db.prepare("SELECT SUM(total_count) AS n FROM checks_hourly WHERE monitor_id = ?").get(id).n;
  compact(db, now + 10 * 60 * 1000);
  compact(db, now + 20 * 60 * 1000);
  const again = db.prepare("SELECT SUM(total_count) AS n FROM checks_hourly WHERE monitor_id = ?").get(id).n;
  assert.equal(first, 4 * 12 + 6, "4 volle Stunden à 12 plus die halbe Stunde vor 08:00 → 54 (die laufende Stunde bleibt roh)");
  assert.equal(again, first);
  assert.equal(getWatermark(db, now), Date.UTC(2026, 8, 25, 12, 0));
});

test("compact über viele Stunden: stündlich wiederholt bleibt jede Stunde einfach gezählt", () => {
  const db = freshDb();
  const id = addMonitor(db);
  const start = Date.UTC(2026, 8, 1, 0, 0);
  addChecks(db, id, start, start + 48 * HOUR, 5 * 60 * 1000, (ts) => ts % (60 * 60 * 1000) !== 0);
  // Verdichtet wird erst 10 min nach Stundenende (späte Rohzeilen überlappender Ticks).
  for (let t = start + HOUR; t <= start + 48 * HOUR; t += HOUR) compact(db, t + 15 * 60 * 1000);
  const rows = db.prepare("SELECT total_count, up_count FROM checks_hourly WHERE monitor_id = ?").all(id);
  assert.equal(rows.length, 48);
  for (const r of rows) {
    assert.equal(r.total_count, 12);
    assert.equal(r.up_count, 11);
  }
  // Rohzeilen vor dem Wasserstand dürfen die Verfügbarkeit nicht doppelt zählen.
  const pct = windowAvailability(db, id, start, start + 48 * HOUR, start + 48 * HOUR);
  assert.equal(pct, (11 / 12) * 100);
});

test("vergangener Zeitraum (August, erstellt Ende September): Stundenwerte zählen, auch ohne Rohzeilen", () => {
  const db = freshDb();
  const id = addMonitor(db);
  const aug1 = Date.UTC(2026, 7, 1);
  const sep1 = Date.UTC(2026, 8, 1);
  // Der ganze August als Stundenwerte: 12 Prüfungen je Stunde, eine Stunde am 10.08. komplett down.
  const ins = db.prepare("INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count) VALUES (?, ?, ?, 12)");
  for (let h = aug1; h < sep1; h += HOUR) ins.run(id, h, h === Date.UTC(2026, 7, 10, 3) ? 0 : 12);
  const now = Date.UTC(2026, 8, 25, 10, 0);
  compact(db, now); // Wasserstand setzen, Rohdaten des Augusts gibt es nicht mehr
  const hours = (sep1 - aug1) / HOUR;
  const pct = windowAvailability(db, id, aug1, sep1, now);
  assert.ok(Math.abs(pct - ((hours - 1) / hours) * 100) < 1e-9, `erwartet ${((hours - 1) / hours) * 100}, bekommen ${pct}`);
});

test("vergangener Zeitraum mit teils noch vorhandenen Rohzeilen: keine Rohzeile vor dem Wasserstand zählt doppelt", () => {
  const db = freshDb();
  const id = addMonitor(db);
  const now = Date.UTC(2026, 8, 25, 10, 0);
  const from = now - 20 * DAY;
  const to = now - 10 * DAY;
  addChecks(db, id, now - RAW_RETENTION_MS + HOUR, now, 15 * 60 * 1000, (ts) => ts < from || ts >= from + DAY); // ein Tag down
  compact(db, now);
  const pct = windowAvailability(db, id, from, to, now);
  assert.ok(Math.abs(pct - 90) < 1e-9, `erwartet 90 %, bekommen ${pct}`);
});

test("summarizeMonitors = summarizeMonitor je Monitor, mit zwei Abfragen für alle", () => {
  const db = freshDb();
  const a = addMonitor(db);
  const b = addMonitor(db);
  const c = addMonitor(db); // ohne Prüfungen
  const now = Date.UTC(2026, 8, 25, 10, 17);
  addChecks(db, a, now - 40 * DAY, now, 60 * 60 * 1000, (ts) => new Date(ts).getUTCHours() !== 3);
  addChecks(db, b, now - 3 * DAY, now, 30 * 60 * 1000, () => true);
  compact(db, now - 2 * HOUR);
  const all = summarizeMonitors(db, [a, b, c], now);
  assert.deepEqual(all.get(a), summarizeMonitor(db, a, now));
  for (const [key, ms] of Object.entries({ h24: DAY, d7: 7 * DAY, d30: 30 * DAY, d90: 90 * DAY })) {
    assert.ok(Math.abs(all.get(a)[key] - windowAvailability(db, a, now - ms, now, now)) < 1e-9, key);
  }
  assert.ok(all.get(a).d30 < 100);
  assert.deepEqual(all.get(b), { h24: 100, d7: 100, d30: 100, d90: 100 });
  assert.deepEqual(all.get(c), { h24: null, d7: null, d30: null, d90: null });
  assert.equal(summarizeMonitors(db, [], now).size, 0);
});

test("dailySeries zählt Rohzeilen vor dem Wasserstand nicht doppelt", () => {
  const db = freshDb();
  const id = addMonitor(db);
  const now = Date.UTC(2026, 8, 25, 12, 0);
  addChecks(db, id, Date.UTC(2026, 8, 24), now, 60 * 60 * 1000, (ts) => ts < Date.UTC(2026, 8, 24, 12));
  compact(db, now);
  const bars = dailySeries(db, id, 2, now);
  assert.equal(bars[0].percent, 50);
});

test("repairHourly baut mehrfach aufaddierte Stunden aus Rohzeilen neu auf und normiert ältere", () => {
  const db = freshDb();
  const id = addMonitor(db, 300); // höchstens 12 Prüfungen je Stunde
  const now = Date.UTC(2026, 8, 25, 12, 0);
  // Alte Stunde ohne Rohzeilen, 720-fach aufgebläht (Verhältnis 11/12 bleibt).
  const old = now - 40 * DAY;
  db.prepare("INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count) VALUES (?, ?, ?, ?)").run(id, old, 11 * 720, 12 * 720);
  // Stunden mit Rohzeilen, ebenfalls aufgebläht in checks_hourly.
  const rawStart = now - 5 * HOUR;
  addChecks(db, id, rawStart, now, 5 * 60 * 1000, () => true);
  for (let h = rawStart; h < now; h += HOUR) {
    db.prepare("INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count) VALUES (?, ?, 1000, 1000)").run(id, h);
  }
  repairHourly(db, now);
  const oldRow = db.prepare("SELECT up_count, total_count FROM checks_hourly WHERE monitor_id = ? AND hour_ts = ?").get(id, old);
  assert.deepEqual(oldRow, { up_count: 11, total_count: 12 });
  const recent = db.prepare("SELECT total_count FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ?").all(id, rawStart);
  assert.equal(recent.length, 5);
  for (const r of recent) assert.equal(r.total_count, 12);
  assert.equal(getWatermark(db, now), now);
});

test("Migration 10 und 11 laufen auf einer frischen Datenbank durch", () => {
  const db = freshDb();
  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  assert.ok(versions.includes(10) && versions.includes(11));
  const cols = db.prepare("PRAGMA table_info(maintenance_windows)").all().map((c) => c.name);
  assert.ok(cols.includes("tz"));
});
