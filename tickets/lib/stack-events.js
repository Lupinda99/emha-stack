// stack-events — Client-Bibliothek für die zentrale Ereignisbasis `stack.event/1`.
//
// KANONISCHE FASSUNG: customers/client/stack-events.js. Jede anbindende App hält eine
// BYTE-IDENTISCHE Kopie unter <app>/lib/stack-events.js (getrennte Images, kein geteiltes
// Dateisystem). customers/test/client-copies.test.js vergleicht die Kopien mit dieser Datei —
// wer hier etwas ändert, kopiert sie in jede angebundene App, sonst bricht die CI.
//
// Keine npm-Abhängigkeit, nur Node-20-Standard (fetch, AbortController, crypto.randomUUID).
//
// Modell: transaktionale Outbox. `emit()` schreibt das Ereignis SYNCHRON in die lokale Tabelle
// `event_outbox` (bei SQLite also in dieselbe Transaktion wie die Fachänderung) und kehrt sofort
// zurück. Ein Ereignis darf eine Ticketanlage nie scheitern lassen; umgekehrt darf ein Ereignis
// nie ohne die Fachänderung existieren. Der Versand läuft im Hintergrund alle `intervalMs` im
// Batch gegen `POST <baseUrl>/api/internal/events`; `event_id` ist der Idempotenzschlüssel, ein
// doppelt zugestelltes Ereignis ist dort ein No-Op.
//
// Backoff 15 s → 1 min → 5 min → 30 min, nach MAX_ATTEMPTS Versuchen wird `dead_at` gesetzt.
// Tote Einträge werden NICHT gelöscht: sie sind ein Befund für das Abgleich-Dashboard des
// Kundenstamms (`reconcile_findings`, kind `sync-fehler`).
//
// Geheimnisse haben in einem Ereignis nichts verloren — ein Dead-Letter-Eintrag lebt lange.
// `validateEvent()` weist `data`-Schlüssel ab, die auf password|secret|token|key|credential
// passen, begrenzt `data` auf 4 KB und Tiefe 3 und prüft `type` gegen den festen Katalog.
//
// Benutzung:
//
//   const { createEventEmitter, sqliteOutbox } = require("./lib/stack-events");
//   const events = createEventEmitter({
//     app: "tickets",
//     baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
//     secret: process.env.CUSTOMERS_INTERNAL_SECRET,
//     adapter: sqliteOutbox(db),
//   });
//   await events.start();
//   db.transaction(() => { insertTicket(); events.emit({ type: "ticket.created", … }); })();
"use strict";

const crypto = require("crypto");
// Dienst-Token für den Kundenstamm (Paket service-auth); Kopie von service-auth.js liegt daneben.
const { serviceHeaders } = require("./service-auth");

const SCHEMA = "stack.event/1";
const DEFAULT_INTERVAL_MS = 15000;
const DEFAULT_TIMEOUT_MS = 3000;
const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 8;
// Nach dem letzten Wert wird der letzte Abstand wiederholt, bis MAX_ATTEMPTS erreicht ist.
const BACKOFF_MS = [15000, 60000, 300000, 1800000];

const MAX_DATA_BYTES = 4096;
const MAX_DATA_DEPTH = 3;
const MAX_STRING = 300;
const MAX_URL = 500;

// Fester Katalog. Ohne ihn wird die Ereignisbasis zum Ablagefach; ein unbekannter Typ ist ein
// Fehler des Aufrufers, kein Grund, ihn stillschweigend zu speichern.
const EVENT_TYPES = [
  "customer.created",
  "customer.updated",
  "customer.merged",
  "customer.deleted",
  "customer.restored",
  "customer.purged",
  "ticket.created",
  "ticket.closed",
  "ticket.sla_at_risk",
  "monitor.failed",
  "monitor.recovered",
  "backup.heartbeat.missed",
];

const ACTOR_KINDS = ["user", "system", "agent"];
const FORBIDDEN_KEY_RE = /password|secret|token|key|credential/i;
// Erlaubte Felder des Schemas. Alles andere wird ABGEWIESEN, nicht ignoriert (Allowlist).
const EVENT_FIELDS = ["schema", "event_id", "type", "ts", "customer_id", "actor", "subject", "data"];
const ACTOR_FIELDS = ["kind", "name"];
const SUBJECT_FIELDS = ["type", "id", "label", "url"];

// --- Validierung -----------------------------------------------------------------------------------
function line(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

function extraKeys(obj, allowed) {
  return Object.keys(obj || {}).filter((k) => !allowed.includes(k));
}

function httpUrl(value) {
  if (typeof value !== "string" || !value || value.length > MAX_URL) return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

// Tiefe zählt das Wurzelobjekt als 1. { a: { b: { c: 1 } } } hat Tiefe 3.
function depthOf(value, level = 1) {
  if (!value || typeof value !== "object") return level - 1;
  let max = level;
  for (const v of Array.isArray(value) ? value : Object.values(value)) {
    if (v && typeof v === "object") max = Math.max(max, depthOf(v, level + 1));
  }
  return max;
}

function forbiddenKey(value) {
  if (!value || typeof value !== "object") return null;
  for (const [k, v] of Object.entries(value)) {
    if (!Array.isArray(value) && FORBIDDEN_KEY_RE.test(k)) return k;
    const deeper = forbiddenKey(v);
    if (deeper) return deeper;
  }
  return null;
}

// Liefert { error } ODER { value } — nie beides. `value` ist das vollständige, normalisierte
// Ereignis; der Aufrufer darf nichts mehr ergänzen.
function validateEvent(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Ereignis fehlt" };
  const unknown = extraKeys(raw, EVENT_FIELDS);
  if (unknown.length) return { error: `Unbekanntes Feld: ${unknown[0]}` };
  if (raw.schema != null && raw.schema !== SCHEMA) return { error: `Unbekanntes Schema: ${String(raw.schema).slice(0, 40)}` };

  const type = line(raw.type, 60);
  if (!EVENT_TYPES.includes(type)) return { error: `Unbekannter Ereignistyp: ${type || "(leer)"}` };

  let eventId = typeof raw.event_id === "string" ? raw.event_id.trim() : "";
  if (!eventId) eventId = crypto.randomUUID();
  if (eventId.length > 64 || !/^[A-Za-z0-9_.:-]+$/.test(eventId)) return { error: "event_id ist keine gültige Kennung" };

  let ts = typeof raw.ts === "string" ? raw.ts.trim() : "";
  if (!ts) ts = new Date().toISOString();
  const tsMs = Date.parse(ts);
  if (!Number.isFinite(tsMs)) return { error: "ts ist kein gültiger Zeitstempel" };
  ts = new Date(tsMs).toISOString();

  const customerId = raw.customer_id == null ? null : line(raw.customer_id, 64) || null;

  const actorRaw = raw.actor == null ? {} : raw.actor;
  if (typeof actorRaw !== "object" || Array.isArray(actorRaw)) return { error: "actor muss ein Objekt sein" };
  const actorUnknown = extraKeys(actorRaw, ACTOR_FIELDS);
  if (actorUnknown.length) return { error: `Unbekanntes Feld in actor: ${actorUnknown[0]}` };
  const actorKind = line(actorRaw.kind, 20) || "system";
  if (!ACTOR_KINDS.includes(actorKind)) return { error: `Unbekannte actor.kind: ${actorKind}` };
  const actorName = line(actorRaw.name, 150) || null;

  const subjectRaw = raw.subject == null ? {} : raw.subject;
  if (typeof subjectRaw !== "object" || Array.isArray(subjectRaw)) return { error: "subject muss ein Objekt sein" };
  const subjectUnknown = extraKeys(subjectRaw, SUBJECT_FIELDS);
  if (subjectUnknown.length) return { error: `Unbekanntes Feld in subject: ${subjectUnknown[0]}` };
  const subject = {
    type: line(subjectRaw.type, 40) || null,
    id: line(subjectRaw.id, 64) || null,
    label: line(subjectRaw.label, MAX_STRING) || null,
    url: httpUrl(subjectRaw.url),
  };

  const data = raw.data == null ? {} : raw.data;
  if (typeof data !== "object" || Array.isArray(data)) return { error: "data muss ein Objekt sein" };
  const bad = forbiddenKey(data);
  if (bad) return { error: `data darf kein Feld „${bad}“ enthalten (mögliches Geheimnis)` };
  if (depthOf(data) > MAX_DATA_DEPTH) return { error: `data ist tiefer als ${MAX_DATA_DEPTH} Ebenen verschachtelt` };
  let dataJson;
  try {
    dataJson = JSON.stringify(data);
  } catch {
    return { error: "data ist nicht serialisierbar" };
  }
  if (Buffer.byteLength(dataJson, "utf8") > MAX_DATA_BYTES) return { error: `data ist größer als ${MAX_DATA_BYTES} Byte` };

  return {
    value: {
      schema: SCHEMA,
      event_id: eventId,
      type,
      ts,
      customer_id: customerId,
      actor: { kind: actorKind, name: actorName },
      subject,
      data,
    },
  };
}

function backoffFor(attempts) {
  const i = Math.max(0, Math.min(attempts - 1, BACKOFF_MS.length - 1));
  return BACKOFF_MS[i];
}

// --- Outbox-Adapter ---------------------------------------------------------------------------------
// Ein Adapter kapselt die lokale Tabelle `event_outbox`. Methoden dürfen synchron ODER
// Promise-basiert sein; die Bibliothek awaitet grundsätzlich — außer bei `enqueue`, das bei SQLite
// synchron in der Transaktion des Aufrufers laufen MUSS.
//
//   init()                      -> Tabelle anlegen (idempotent)
//   enqueue(row)                -> { event_id, payload_json, next_try_at }
//   due(now, limit)             -> [{ event_id, payload_json, attempts }]
//   remove(eventIds)            -> void  (erfolgreich zugestellt)
//   fail(eventIds, patch)       -> void  ({ attempts, next_try_at, dead_at, last_error })
//   counts()                    -> { pending, dead }

function quoteIdent(name) {
  const s = String(name);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) throw new Error(`Ungültiger Bezeichner: ${s}`);
  return `"${s}"`;
}

function sqliteOutbox(db, { table = "event_outbox" } = {}) {
  const t = quoteIdent(table);
  return {
    kind: "sqlite",
    init() {
      db.exec(`CREATE TABLE IF NOT EXISTS ${t} (
  event_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at INTEGER NOT NULL,
  dead_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_${table}_due ON ${table}(dead_at, next_try_at);`);
    },
    enqueue(row) {
      db.prepare(
        `INSERT INTO ${t} (event_id, payload_json, attempts, next_try_at, created_at)
         VALUES (?, ?, 0, ?, ?) ON CONFLICT(event_id) DO NOTHING`
      ).run(row.event_id, row.payload_json, row.next_try_at, row.created_at);
      return row;
    },
    due(now, limit) {
      return db
        .prepare(`SELECT event_id, payload_json, attempts FROM ${t} WHERE dead_at IS NULL AND next_try_at <= ? ORDER BY created_at ASC LIMIT ?`)
        .all(now, limit);
    },
    remove(eventIds) {
      const stmt = db.prepare(`DELETE FROM ${t} WHERE event_id = ?`);
      db.transaction(() => { for (const id of eventIds) stmt.run(id); })();
    },
    fail(eventIds, patch) {
      const stmt = db.prepare(`UPDATE ${t} SET attempts = ?, next_try_at = ?, dead_at = ?, last_error = ? WHERE event_id = ?`);
      db.transaction(() => {
        for (const id of eventIds) stmt.run(patch.attempts, patch.next_try_at, patch.dead_at || null, patch.last_error || null, id);
      })();
    },
    counts() {
      const pending = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE dead_at IS NULL`).get().n;
      const dead = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE dead_at IS NOT NULL`).get().n;
      return { pending, dead };
    },
    // Für das Abgleich-Dashboard: tote Einträge bleiben stehen und werden gemeldet, nie gelöscht.
    deadLetters(limit = 50) {
      return db.prepare(`SELECT event_id, attempts, dead_at, last_error FROM ${t} WHERE dead_at IS NOT NULL ORDER BY dead_at DESC LIMIT ?`).all(limit);
    },
  };
}

function pgOutbox(pool, { table = "event_outbox" } = {}) {
  const t = quoteIdent(table);
  return {
    kind: "pg",
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${t} (
  event_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at BIGINT NOT NULL,
  dead_at BIGINT,
  last_error TEXT,
  created_at BIGINT NOT NULL
)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${table}_due ON ${table} (dead_at, next_try_at)`);
    },
    // Postgres kennt keine synchrone Einfügung — der Aufrufer reicht seinen Transaktions-Client
    // über `client` herein, damit das Ereignis in derselben Transaktion wie die Fachänderung landet.
    enqueue(row, { client } = {}) {
      const target = client || pool;
      return target.query(
        `INSERT INTO ${t} (event_id, payload_json, attempts, next_try_at, created_at)
         VALUES ($1, $2, 0, $3, $4) ON CONFLICT (event_id) DO NOTHING`,
        [row.event_id, row.payload_json, row.next_try_at, row.created_at]
      );
    },
    async due(now, limit) {
      const r = await pool.query(
        `SELECT event_id, payload_json, attempts FROM ${t} WHERE dead_at IS NULL AND next_try_at <= $1 ORDER BY created_at ASC LIMIT $2`,
        [now, limit]
      );
      return r.rows;
    },
    async remove(eventIds) {
      await pool.query(`DELETE FROM ${t} WHERE event_id = ANY($1::text[])`, [eventIds]);
    },
    async fail(eventIds, patch) {
      await pool.query(
        `UPDATE ${t} SET attempts = $1, next_try_at = $2, dead_at = $3, last_error = $4 WHERE event_id = ANY($5::text[])`,
        [patch.attempts, patch.next_try_at, patch.dead_at || null, patch.last_error || null, eventIds]
      );
    },
    async counts() {
      const r = await pool.query(`SELECT COUNT(*) FILTER (WHERE dead_at IS NULL) AS pending, COUNT(*) FILTER (WHERE dead_at IS NOT NULL) AS dead FROM ${t}`);
      return { pending: Number(r.rows[0].pending) || 0, dead: Number(r.rows[0].dead) || 0 };
    },
    async deadLetters(limit = 50) {
      const r = await pool.query(`SELECT event_id, attempts, dead_at, last_error FROM ${t} WHERE dead_at IS NOT NULL ORDER BY dead_at DESC LIMIT $1`, [limit]);
      return r.rows;
    },
  };
}

// --- Emitter ------------------------------------------------------------------------------------------
function createEventEmitter({
  app,
  baseUrl = "http://customers:3000",
  secret,
  adapter,
  intervalMs = DEFAULT_INTERVAL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  batchSize = BATCH_SIZE,
  fetchImpl,
  log = console,
  now = () => Date.now(),
} = {}) {
  if (!app) throw new Error("stack-events: app fehlt");
  if (!adapter) throw new Error("stack-events: adapter fehlt");
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  const state = { lastSendAt: 0, lastError: null, sent: 0, dropped: 0, dead: 0 };
  let timer = null;
  let sending = null;
  const writes = new Set();

  // Ein Promise aus einem asynchronen Adapter (pg) darf weder verloren gehen noch den Aufrufer
  // aufhalten: es wird hier gemerkt, damit flush()/start() darauf warten können.
  function track(result) {
    if (!result || typeof result.then !== "function") return;
    const p = Promise.resolve(result).catch((err) => {
      state.lastError = String((err && err.message) || err);
      if (log && typeof log.error === "function") log.error(`stack-events (${app}): Outbox-Schreibfehler: ${state.lastError}`);
    }).finally(() => writes.delete(p));
    writes.add(p);
  }

  // Schreibt SYNCHRON in die Outbox (SQLite) und liefert die event_id zurück. Ein ungültiges
  // Ereignis wird NICHT geworfen — eine Fachänderung darf an einem Ereignis nie scheitern —,
  // sondern protokolliert und verworfen (`status().dropped`).
  function emit(event, options = {}) {
    const v = validateEvent(event);
    if (v.error) {
      state.dropped += 1;
      state.lastError = v.error;
      if (log && typeof log.warn === "function") log.warn(`stack-events (${app}): Ereignis verworfen — ${v.error}`);
      return null;
    }
    const ts = now();
    try {
      track(adapter.enqueue({
        event_id: v.value.event_id,
        payload_json: JSON.stringify(v.value),
        next_try_at: ts,
        created_at: ts,
      }, options));
    } catch (err) {
      state.dropped += 1;
      state.lastError = String((err && err.message) || err);
      if (log && typeof log.error === "function") log.error(`stack-events (${app}): Outbox-Schreibfehler: ${state.lastError}`);
      return null;
    }
    return v.value.event_id;
  }

  async function postBatch(rows) {
    const events = [];
    // Als tot markierte Zeilen dürfen im selben Lauf NICHT gelöscht werden — sie sind der Befund
    // für das Abgleich-Dashboard. Sie reisen deshalb getrennt zurück (Review 1, Befund 8).
    const deadIds = [];
    for (const row of rows) {
      try {
        events.push(JSON.parse(row.payload_json));
      } catch {
        // Kaputter Rumpf wird nie gut: sofort als Dead-Letter kennzeichnen.
        await adapter.fail([row.event_id], { attempts: MAX_ATTEMPTS, next_try_at: now(), dead_at: now(), last_error: "payload_json nicht lesbar" });
        deadIds.push(row.event_id);
      }
    }
    if (!events.length) return { ok: true, sent: 0, deadIds };
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${root}/api/internal/events`, {
        method: "POST",
        headers: serviceHeaders("customers", {
          legacySecret: secret,
          iss: app,
          headers: { "content-type": "application/json", accept: "application/json" },
        }),
        body: JSON.stringify({ events }),
        signal: controller.signal,
      });
      if (res.ok) {
        // Der Kundenstamm nimmt je Ereignis an oder ab (`rejected`) und nennt die Kennungen der
        // abgewiesenen. Die werden NICHT gelöscht, sondern bleiben mit `dead_at` liegen — sonst
        // verschwände genau der Versionsversatz spurlos, für den die Einzelprüfung gebaut wurde
        // (ein `console.warn` im Containerprotokoll sieht das Abgleich-Dashboard nicht).
        let body = null;
        try {
          body = await res.json();
        } catch { /* leerer Rumpf ist in Ordnung */ }
        const rejectedIds = body && Array.isArray(body.rejectedIds) ? body.rejectedIds.filter((id) => typeof id === "string") : [];
        if (body && Number(body.rejected) > 0 && log && typeof log.warn === "function") {
          log.warn(`stack-events (${app}): ${body.rejected} Ereignis(se) vom Kundenstamm abgewiesen${body.errors ? ` — ${JSON.stringify(body.errors).slice(0, 300)}` : ""}`);
        }
        if (rejectedIds.length) {
          const ts = now();
          await adapter.fail(rejectedIds, { attempts: MAX_ATTEMPTS, next_try_at: ts, dead_at: ts, last_error: String((body && body.errors && body.errors[0]) || "vom Kundenstamm abgewiesen").slice(0, 300) });
          deadIds.push(...rejectedIds);
        }
        return { ok: true, sent: Math.max(0, events.length - rejectedIds.length), deadIds };
      }
      // 4xx außer 408/429 heißt: der Kundenstamm wird diesen Batch nie annehmen (falsches Secret,
      // unbekannte Herkunfts-App, kaputter Rumpf). Erneutes Senden würde nur die Schlange
      // blockieren — also direkt ins Dead-Letter.
      const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      return { ok: false, permanent, error: `HTTP ${res.status}`, deadIds };
    } catch (err) {
      return { ok: false, permanent: false, error: String((err && err.message) || err), deadIds };
    } finally {
      clearTimeout(timerId);
    }
  }

  // Ein Versandlauf. Läuft nie doppelt (sending) und wirft nie — ein nicht erreichbarer
  // Kundenstamm ist ein normaler Betriebszustand, kein Fehler der App.
  async function flush() {
    if (sending) return sending;
    sending = (async () => {
      if (writes.size) await Promise.all([...writes]);
      const ts = now();
      let rows;
      try {
        rows = (await adapter.due(ts, batchSize)) || [];
      } catch (err) {
        state.lastError = String((err && err.message) || err);
        return { sent: 0, failed: 0 };
      }
      if (!rows.length) return { sent: 0, failed: 0 };
      const result = await postBatch(rows);
      const dead = new Set(result.deadIds || []);
      if (dead.size) state.dead += dead.size;
      // Tote Zeilen bleiben stehen; nur der Rest wird zugestellt bzw. neu terminiert.
      rows = rows.filter((r) => !dead.has(r.event_id));
      const ids = rows.map((r) => r.event_id);
      if (result.ok) {
        if (ids.length) await adapter.remove(ids);
        state.sent += result.sent;
        state.lastSendAt = now();
        state.lastError = null;
        return { sent: result.sent, failed: 0 };
      }
      if (!ids.length) return { sent: 0, failed: 0 };
      // Alle Zeilen des Batches teilen sich die Versuchszahl der ältesten — genau genommen zählt
      // jede für sich, deshalb wird nach `attempts` gruppiert.
      const byAttempts = new Map();
      for (const row of rows) {
        const next = Number(row.attempts || 0) + 1;
        if (!byAttempts.has(next)) byAttempts.set(next, []);
        byAttempts.get(next).push(row.event_id);
      }
      for (const [attempts, group] of byAttempts) {
        const dead = result.permanent || attempts >= MAX_ATTEMPTS;
        await adapter.fail(group, {
          attempts,
          next_try_at: now() + backoffFor(attempts),
          dead_at: dead ? now() : null,
          last_error: String(result.error || "").slice(0, 300),
        });
        if (dead) state.dead += group.length;
      }
      state.lastError = result.error || null;
      if (log && typeof log.warn === "function") log.warn(`stack-events (${app}): Versand fehlgeschlagen (${state.lastError})`);
      return { sent: 0, failed: rows.length };
    })().finally(() => { sending = null; });
    return sending;
  }

  return {
    async start() {
      await adapter.init();
      await flush();
      if (!timer) {
        timer = setInterval(() => { flush(); }, intervalMs);
        // unref(): der Timer darf den Prozess nicht am Leben halten (Tests, Shutdown).
        if (typeof timer.unref === "function") timer.unref();
      }
      return this.status();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    emit,
    flush,

    async status() {
      let counts = { pending: 0, dead: 0 };
      try {
        counts = (await adapter.counts()) || counts;
      } catch { /* Zähler sind Beiwerk — ein Fehler hier darf status() nicht kippen. */ }
      return {
        app,
        pending: counts.pending,
        dead: counts.dead,
        sent: state.sent,
        dropped: state.dropped,
        lastSendAt: state.lastSendAt,
        lastError: state.lastError,
      };
    },

    async deadLetters(limit) {
      return adapter.deadLetters ? adapter.deadLetters(limit) : [];
    },
  };
}

module.exports = {
  createEventEmitter, sqliteOutbox, pgOutbox, validateEvent,
  SCHEMA, EVENT_TYPES, ACTOR_KINDS, MAX_ATTEMPTS, BACKOFF_MS, BATCH_SIZE,
  MAX_DATA_BYTES, MAX_DATA_DEPTH, FORBIDDEN_KEY_RE,
};
