// DMARC-Sammelberichte in status: Ablage, Abruf aus settings und Auswertung je Domain.
//
// settings holt die Berichts-Mails aus dem Postfach des Konnektors (Ordner „DMARC-Berichte") und
// legt jeden Bericht ausgewertet ab; status fragt alle 10 Minuten
//   GET http://settings:3000/api/internal/dmarc/reports?after=<letzte Kennung>
// (Dienst-Token, im Übergang SETTINGS_INTERNAL_SECRET wie für den Mailversand) und
// speichert, was neu ist. Die Monitor-Art „dmarc" (checkers/dmarc.js) wertet dann je Domain die
// letzten Tage aus: wie viele Mails DMARC bestanden haben, welche Absender durchgefallen sind.
//
// DMARC bestanden heißt: SPF ODER DKIM hat mit ausgerichteter Domain bestanden
// (policy_evaluated.dkim/spf im Bericht — die Ausrichtung hat der Berichtende schon geprüft).
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
const PULL_INTERVAL_MS = 10 * 60 * 1000;
const KEEP_MS = 180 * 24 * 60 * 60 * 1000;
const CURSOR_KEY = "dmarc.cursor";

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dmarc_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_key TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL,
      org TEXT,
      report_id TEXT,
      begin_at INTEGER,
      end_at INTEGER,
      policy TEXT NOT NULL DEFAULT '{}',
      records TEXT NOT NULL DEFAULT '[]',
      total INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      received_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dmarc_domain_end ON dmarc_reports(domain, end_at);
  `);
}

function passes(rec) {
  return rec.dkim === "pass" || rec.spf === "pass";
}

function storeReport(db, r, now = Date.now()) {
  if (!r || !r.domain) return 0;
  const records = Array.isArray(r.records) ? r.records : [];
  const total = records.reduce((n, rec) => n + (Number(rec.count) || 0), 0);
  const failed = records.reduce((n, rec) => n + (passes(rec) ? 0 : Number(rec.count) || 0), 0);
  const key = `${r.org || ""}|${r.reportId || ""}|${r.domain}|${r.begin || 0}`.slice(0, 700);
  return db
    .prepare(
      `INSERT OR IGNORE INTO dmarc_reports (report_key, domain, org, report_id, begin_at, end_at, policy, records, total, failed, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(key, String(r.domain).toLowerCase(), r.org || null, r.reportId || null, r.begin || null, r.end || r.begin || now, JSON.stringify(r.policy || {}), JSON.stringify(records), total, failed, now).changes;
}

// Auswertung einer Domain über die letzten `days` Tage (nach Berichtsende).
function summarize(db, domain, { days = 7, now = Date.now() } = {}) {
  const since = now - days * 24 * 60 * 60 * 1000;
  const rows = db
    .prepare("SELECT org, end_at, policy, records, total, failed FROM dmarc_reports WHERE domain = ? AND end_at >= ? ORDER BY end_at DESC")
    .all(String(domain || "").toLowerCase(), since);
  const bySource = new Map();
  const reporters = new Set();
  let total = 0;
  let failed = 0;
  let dkimFail = 0;
  let spfFail = 0;
  for (const row of rows) {
    total += row.total;
    failed += row.failed;
    if (row.org) reporters.add(row.org);
    let records = [];
    try {
      records = JSON.parse(row.records);
    } catch {
      records = [];
    }
    for (const rec of records) {
      const count = Number(rec.count) || 0;
      if (rec.dkim !== "pass") dkimFail += count;
      if (rec.spf !== "pass") spfFail += count;
      if (passes(rec)) continue;
      const cur = bySource.get(rec.ip) || { ip: rec.ip, count: 0, dkim: rec.dkim, spf: rec.spf, disposition: rec.disposition };
      cur.count += count;
      bySource.set(rec.ip, cur);
    }
  }
  let policy = null;
  if (rows[0]) {
    try {
      policy = JSON.parse(rows[0].policy);
    } catch {
      policy = null;
    }
  }
  const topFailing = [...bySource.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  return {
    days,
    reports: rows.length,
    total,
    failed,
    passed: total - failed,
    failPercent: total > 0 ? Math.round((failed / total) * 1000) / 10 : 0,
    dkimFail,
    spfFail,
    reporters: [...reporters].sort().slice(0, 20),
    lastReportAt: rows[0] ? rows[0].end_at : null,
    policy,
    topFailing,
  };
}

function prune(db, now = Date.now()) {
  db.prepare("DELETE FROM dmarc_reports WHERE received_at < ?").run(now - KEEP_MS);
}

function readCursor(db) {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(CURSOR_KEY);
  return row ? Number(row.value) || 0 : 0;
}
function writeCursor(db, id) {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(CURSOR_KEY, String(id));
}

// Ein Abruf. Ohne SETTINGS_INTERNAL_SECRET: nichts tun.
async function pullOnce(db, { fetchImpl, settingsUrl, secret } = {}) {
  const key = secret !== undefined ? secret : process.env.SETTINGS_INTERNAL_SECRET || "";
  if (!key) return { skipped: "kein SETTINGS_INTERNAL_SECRET" };
  const root = String(settingsUrl || process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, "");
  const f = fetchImpl || ((...a) => globalThis.fetch(...a));
  ensureSchema(db);
  prune(db);
  let after = readCursor(db);
  let added = 0;
  // Höchstens zehn Seiten je Abruf — ein großer Rückstau kommt beim nächsten Takt dran.
  for (let page = 0; page < 10; page++) {
    const res = await serviceFetch("settings", `${root}/api/internal/dmarc/reports?after=${after}&limit=200`, {
      fetch: f,
      iss: "status",
      legacySecret: key,
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`settings antwortet ${res.status}`);
    const data = await res.json();
    const reports = Array.isArray(data.reports) ? data.reports : [];
    if (reports.length === 0) break;
    const tx = db.transaction(() => {
      for (const r of reports) added += storeReport(db, r);
      after = Math.max(after, ...reports.map((r) => Number(r.id) || 0));
      writeCursor(db, after);
    });
    tx();
    if (reports.length < 200) break;
  }
  return { added, cursor: after };
}

function startPulling(db, options = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await pullOnce(db, options);
    } catch (err) {
      console.error("status: DMARC-Berichte abrufen:", err.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, options.intervalMs || PULL_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  setTimeout(tick, 30000).unref();
  return timer;
}

module.exports = { ensureSchema, storeReport, summarize, pullOnce, startPulling, passes };
