// Abonnenten des Ereignis-Rückgrats (2026-10-01).
//
// customers nimmt Ereignisse aller Apps an (events.js) und reicht sie an Abonnenten weiter — Apps,
// die auf Ereignisse ANDERER Apps reagieren wollen, ohne jede einzelne anzufragen. Erster
// Abonnent: tickets (`POST /api/internal/events/ingest`), der daraus seine externen Webhooks
// bedient (tickets/lib/webhooks.js).
//
// Ablauf:
//   - Abonnements stehen im Code (SUBSCRIPTIONS) und werden beim Start in `event_subscriptions`
//     gesät. Kein UI: ein neuer Abonnent ist eine Code-Änderung samt Test.
//   - Beim Speichern eines NEUEN Ereignisses entsteht je passendem Abonnement eine Zeile in
//     `event_deliveries` (dieselbe Transaktion wie das Ereignis).
//   - Der Dispatcher (alle 5 s) schickt je Abonnement höchstens 50 fällige Ereignisse als
//     `{ events: [...] }` per POST an http://<consumer>:3000<path>, mit dem Aufrufweg der
//     Console-Fan-outs (fanout.postModule). 2xx = zugestellt (außer den in `rejectedIds`
//     genannten — die sind tot: der Abonnent wird sie nie annehmen). Sonst Backoff 15 s → 1 min →
//     5 min → 30 min, nach 8 Versuchen tot. Tote zählen in der Karte „Ereignisse" (settings) und
//     lassen sich dort erneut zustellen.
//   - Idempotenz trägt der Abonnent: dasselbe event_id zweimal ist dort ein No-op.
"use strict";

const { postModule } = require("./fanout");

const BATCH = 50;
const MAX_ATTEMPTS = 8;
const BACKOFF_MS = [15000, 60000, 300000, 1800000];
const INTERVAL_MS = 5000;
const KEEP_DELIVERED_MS = 30 * 24 * 60 * 60 * 1000;

const SUBSCRIPTIONS = [
  { consumer_app: "tickets", types: ["*"], path: "/api/internal/events/ingest" },
];

function backoffFor(attempts) {
  return BACKOFF_MS[Math.max(0, Math.min(attempts - 1, BACKOFF_MS.length - 1))];
}

function parseTypes(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function ensureSubscriptions(db, list = SUBSCRIPTIONS) {
  const stmt = db.prepare(
    `INSERT INTO event_subscriptions (consumer_app, types_json, path, active) VALUES (?, ?, ?, 1)
     ON CONFLICT(consumer_app, path) DO UPDATE SET types_json = excluded.types_json, active = 1`
  );
  db.transaction(() => { for (const s of list) stmt.run(s.consumer_app, JSON.stringify(s.types), s.path); })();
}

function activeSubscriptions(db) {
  try {
    return db.prepare("SELECT * FROM event_subscriptions WHERE active = 1 ORDER BY id").all()
      .map((s) => ({ ...s, types: parseTypes(s.types_json) }));
  } catch {
    return [];
  }
}

function matches(sub, type) {
  return sub.types.includes("*") || sub.types.includes(type);
}

// Für frisch gespeicherte Ereignisse: [{ event_id, type }]. Läuft in der Transaktion des Aufrufers.
function createDeliveries(db, events, { now = Date.now(), subscriptions } = {}) {
  const subs = subscriptions || activeSubscriptions(db);
  if (!subs.length || !events.length) return 0;
  const stmt = db.prepare("INSERT OR IGNORE INTO event_deliveries (event_id, subscription_id, attempts, next_at, created_at) VALUES (?, ?, 0, ?, ?)");
  let n = 0;
  for (const e of events) {
    for (const s of subs) if (matches(s, e.type)) n += stmt.run(e.event_id, s.id, now, now).changes;
  }
  return n;
}

function eventPayload(row) {
  let data = {};
  try { data = JSON.parse(row.data_json || "{}"); } catch { data = {}; }
  const subject = { type: row.subject_type, id: row.subject_id, label: row.subject_label, url: row.subject_url };
  if (row.subject_ref) subject.ref = row.subject_ref;
  return {
    schema: "stack.event/1",
    event_id: row.event_id,
    type: row.type,
    ts: row.ts,
    customer_id: row.customer_id,
    actor: { kind: row.actor_kind || "system", name: row.actor_name || null },
    subject,
    data,
  };
}

function createDispatcher({ db, secret, fetchImpl, now = () => Date.now(), intervalMs = INTERVAL_MS, log = console, post = postModule } = {}) {
  let timer = null;
  let running = null;

  function due(sub, t) {
    return db.prepare(
      `SELECT d.event_id, d.attempts, e.* FROM event_deliveries d JOIN events e ON e.event_id = d.event_id
        WHERE d.subscription_id = ? AND d.delivered_at IS NULL AND d.dead_at IS NULL AND d.next_at <= ?
        ORDER BY d.created_at, e.id LIMIT ?`
    ).all(sub.id, t, BATCH);
  }

  function markDelivered(sub, ids, t) {
    const stmt = db.prepare("UPDATE event_deliveries SET delivered_at = ?, last_error = NULL WHERE event_id = ? AND subscription_id = ?");
    db.transaction(() => { for (const id of ids) stmt.run(t, id, sub.id); })();
  }

  function markFailed(sub, rows, error, t, { dead = false } = {}) {
    const stmt = db.prepare("UPDATE event_deliveries SET attempts = ?, next_at = ?, dead_at = ?, last_error = ? WHERE event_id = ? AND subscription_id = ?");
    let died = 0;
    db.transaction(() => {
      for (const r of rows) {
        const attempts = dead ? MAX_ATTEMPTS : Number(r.attempts || 0) + 1;
        const isDead = dead || attempts >= MAX_ATTEMPTS;
        if (isDead) died++;
        stmt.run(attempts, t + backoffFor(attempts), isDead ? t : null, String(error || "").slice(0, 300), r.event_id, sub.id);
      }
    })();
    return died;
  }

  async function runOnce() {
    const t = now();
    const out = { delivered: 0, failed: 0, dead: 0 };
    for (const sub of activeSubscriptions(db)) {
      const rows = due(sub, t);
      if (!rows.length) continue;
      const r = await post(sub.consumer_app, sub.path, { events: rows.map(eventPayload) }, { secret, fetchImpl });
      if (r.ok) {
        const rejected = new Set(r.data && Array.isArray(r.data.rejectedIds) ? r.data.rejectedIds.map(String) : []);
        const good = rows.filter((x) => !rejected.has(x.event_id)).map((x) => x.event_id);
        markDelivered(sub, good, now());
        out.delivered += good.length;
        if (rejected.size) out.dead += markFailed(sub, rows.filter((x) => rejected.has(x.event_id)), "vom Abonnenten abgewiesen", now(), { dead: true });
      } else {
        out.failed += rows.length;
        out.dead += markFailed(sub, rows, r.status ? `HTTP ${r.status}` : r.reason || "nicht erreichbar", now());
        if (log && typeof log.warn === "function") log.warn(`customers: Ereignisse an ${sub.consumer_app} nicht zugestellt (${r.status ? `HTTP ${r.status}` : r.reason})`);
      }
    }
    return out;
  }

  function tick() {
    if (running) return running;
    running = runOnce().catch((err) => {
      if (log && typeof log.error === "function") log.error("customers: Ereignis-Dispatcher:", err && err.message);
      return { delivered: 0, failed: 0, dead: 0 };
    }).finally(() => { running = null; });
    return running;
  }

  return {
    tick,
    start() {
      if (!timer) {
        timer = setInterval(() => { tick(); }, intervalMs);
        if (typeof timer.unref === "function") timer.unref();
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

// Zähler je Abonnent für die Karte „Ereignisse".
function subscriptionStatus(db) {
  try {
    return db.prepare(
      `SELECT s.consumer_app AS consumer, s.path,
              SUM(CASE WHEN d.delivered_at IS NULL AND d.dead_at IS NULL THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN d.dead_at IS NOT NULL THEN 1 ELSE 0 END) AS dead,
              MAX(d.dead_at) AS last_dead_at,
              (SELECT last_error FROM event_deliveries x WHERE x.subscription_id = s.id AND x.last_error IS NOT NULL
                 ORDER BY COALESCE(x.dead_at, x.next_at) DESC LIMIT 1) AS last_error
         FROM event_subscriptions s LEFT JOIN event_deliveries d ON d.subscription_id = s.id
        WHERE s.active = 1 GROUP BY s.id ORDER BY s.consumer_app`
    ).all().map((r) => ({
      consumer: r.consumer, path: r.path, pending: r.pending || 0, dead: r.dead || 0,
      lastDeadAt: r.last_dead_at || null, lastError: r.last_error || null,
    }));
  } catch {
    return [];
  }
}

// „Erneut zustellen" für die Abonnenten: tote Zustellungen wieder fällig.
function reviveDeliveries(db, { now = Date.now() } = {}) {
  return db.prepare("UPDATE event_deliveries SET attempts = 0, next_at = ?, dead_at = NULL WHERE dead_at IS NOT NULL").run(now).changes;
}

function purgeDeliveries(db, { now = Date.now() } = {}) {
  const a = db.prepare("DELETE FROM event_deliveries WHERE delivered_at IS NOT NULL AND delivered_at < ?").run(now - KEEP_DELIVERED_MS).changes;
  const b = db.prepare("DELETE FROM event_deliveries WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.event_id = event_deliveries.event_id)").run().changes;
  return { purged: a + b };
}

module.exports = {
  SUBSCRIPTIONS, BATCH, MAX_ATTEMPTS, BACKOFF_MS, INTERVAL_MS,
  ensureSubscriptions, activeSubscriptions, createDeliveries, createDispatcher, subscriptionStatus,
  reviveDeliveries, purgeDeliveries, eventPayload, backoffFor,
};
