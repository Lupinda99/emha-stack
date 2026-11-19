// Sammler des zentralen Protokolls (P12 „protokoll"): holt jede Minute aus jeder App
// GET /api/internal/audit-export?since=<cursor>&limit=500 (client/audit-export.js), prüft jede
// Zeile (ablehnender Schritt, verworfene werden gezählt), normalisiert den Akteur auf den Username
// (Nutzerliste aus Authentik, die settings für Benutzer & Rechte ohnehin hat) und hängt an die
// Hash-Kette an (lib/audit-central.js). Cursor je App in audit_cursors, im selben Schritt wie die
// Zeilen gespeichert. Danach die Tagesjobs: Tagesanker, Aufbewahrung (zählt; löscht nur mit
// Schalter audit_central_delete_enabled, per Vorgabe an seit Paket H1 — nicht gesetzt = an).
//
// Aufruf settings → App über serviceFetch (Dienst-Token, Paket service-auth): die Route lässt nur den
// Absender settings zu (req.serviceCaller). Im Übergang zusätzlich das Geheimnis, das die Route heute
// prüft (CUSTOMERS_INTERNAL_SECRET wie die übrigen Fan-out-Routen; portal: PORTAL_AUDIT_SECRET) und
// der eigene Name; der Aufruf an customers läuft über den installierten Wrapper
// lib/customers-caller.js, der ihn mit CUSTOMERS_CALLER_SECRET umstempelt.
"use strict";
const L = require("@emha/stack-core/audit-export");
const AC = require("./audit-central");
const { kvGet, kvSet } = require("./db");
const { serviceFetch } = require("@emha/stack-core/service-auth");

const DEFAULT_SOURCES = [
  { app: "doku", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "customers", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "tickets", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "runbooks", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "know", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "portal", secretEnv: "PORTAL_AUDIT_SECRET" },
  { app: "lookup", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "status", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  { app: "emergency", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
  // pass: kein Prüfprotokoll vorhanden (pass/lib/db.js kennt nur die Geheimnisse) — bewusst nicht dabei.
];
const LOCAL_APP = "settings";
const USERS_CACHE_MS = 10 * 60 * 1000;

function createCollector({
  db, env = process.env, fetch: fetchImpl = null, usersDirectory = null, sources = DEFAULT_SOURCES,
  now = () => Date.now(), timeoutMs = 10000, maxBatches = 20, log = console,
} = {}) {
  const f = fetchImpl || ((...a) => globalThis.fetch(...a));
  const dir = () => usersDirectory || require("./authentik").getDirectory();
  let users = { at: 0, map: new Map() };
  let running = false;
  let timer = null;

  const getCursor = db.prepare("SELECT cursor FROM audit_cursors WHERE app = ?");
  const upsert = db.prepare(
    `INSERT INTO audit_cursors (app, cursor, last_run_at, last_ok_at, last_error, imported, rejected)
     VALUES (@app, @cursor, @at, @ok, @error, @imported, @rejected)
     ON CONFLICT(app) DO UPDATE SET cursor = excluded.cursor, last_run_at = excluded.last_run_at,
       last_ok_at = COALESCE(excluded.last_ok_at, audit_cursors.last_ok_at), last_error = excluded.last_error,
       imported = audit_cursors.imported + excluded.imported, rejected = audit_cursors.rejected + excluded.rejected`
  );
  const cursorOf = (app) => (getCursor.get(app) || {}).cursor || "";
  const record = (app, { cursor = cursorOf(app), ok = false, error = null, imported = 0, rejected = 0 }) =>
    upsert.run({ app, cursor, at: now(), ok: ok ? now() : null, error, imported, rejected });

  // E-Mail oder Username → Username (Groß/klein egal). Unbekannt → null, actorRaw bleibt.
  async function resolver() {
    if (now() - users.at > USERS_CACHE_MS) {
      try {
        const list = await dir().listUsers({ includeInternal: false });
        const map = new Map();
        for (const u of list || []) {
          if (!u || !u.username) continue;
          map.set(String(u.username).toLowerCase(), u.username);
          if (u.email) map.set(String(u.email).toLowerCase(), u.username);
        }
        users = { at: now(), map };
      } catch (err) {
        log.error(`audit-collector: Nutzerliste nicht abrufbar (${err && err.message}) — Akteure bleiben roh.`);
        users = { at: now(), map: users.map };
      }
    }
    const map = users.map;
    return (raw) => map.get(String(raw || "").trim().toLowerCase()) || null;
  }

  function baseUrl(app) {
    const key = `${app.toUpperCase().replace(/-/g, "_")}_URL`;
    return String(env[key] || `http://${app}:3000`).replace(/\/+$/, "");
  }

  // Antwort prüfen (ablehnender Schritt): Form, App-Kennung, Mengen. Liefert Fehlertext oder null.
  function badResponse(body, app) {
    if (!body || typeof body !== "object") return "Antwort ungültig";
    if (body.app !== app) return "Antwort ungültig (falsche App)";
    if (!Array.isArray(body.entries) || body.entries.length > L.MAX_LIMIT) return "Antwort ungültig (Einträge)";
    if (typeof body.cursor !== "string" || body.cursor.length > 2000) return "Antwort ungültig (Cursor)";
    return null;
  }

  async function collectApp(src) {
    const { app } = src;
    const secret = env[src.secretEnv] || "";
    if (!secret) {
      record(app, { error: `nicht angebunden (${src.secretEnv} fehlt bei settings)` });
      return { imported: 0, skipped: 0, rejected: 0, error: "nicht-angebunden" };
    }
    const resolve = await resolver();
    let cursor = cursorOf(app);
    const total = { imported: 0, skipped: 0, rejected: 0, error: null };
    for (let i = 0; i < maxBatches; i++) {
      const url = `${baseUrl(app)}/api/internal/audit-export?limit=${L.MAX_LIMIT}${cursor ? `&since=${encodeURIComponent(cursor)}` : ""}`;
      let res;
      try {
        res = await serviceFetch(app, url, {
          fetch: f,
          iss: LOCAL_APP,
          legacySecret: secret,
          headers: { accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        total.error = "nicht erreichbar";
        break;
      }
      if (res.status !== 200) {
        total.error = `HTTP ${res.status}`;
        break;
      }
      const body = await res.json().catch(() => null);
      const bad = badResponse(body, app);
      if (bad) {
        total.error = bad;
        break;
      }
      const good = [];
      for (const e of body.entries) {
        if (L.validateEntry(e, app)) total.rejected++;
        else good.push({ ...e, detail: L.cleanDetail(e.detail) });
      }
      const nextCursor = body.cursor;
      const r = db.transaction(() => {
        const out = AC.append(db, app, good, { resolveActor: resolve, now: now() });
        record(app, { cursor: nextCursor, ok: true, imported: out.inserted, rejected: body.entries.length - good.length });
        return out;
      })();
      total.imported += r.inserted;
      total.skipped += r.skipped;
      cursor = nextCursor;
      if (!body.hasMore) break;
    }
    if (total.error) {
      record(app, { error: total.error });
      log.error(`audit-collector: ${app}: ${total.error}`);
    }
    return total;
  }

  // settings selbst: das eigene Protokoll (Tabelle audit) direkt, ohne HTTP. Vorher/Nachher-Werte
  // bleiben in settings — zentral nur, WELCHE Felder sich geändert haben.
  async function collectLocal() {
    const resolve = await resolver();
    const after = Number(cursorOf(LOCAL_APP)) || 0;
    const rows = db.prepare("SELECT * FROM audit WHERE id > ? ORDER BY id LIMIT ?").all(after, 5000);
    if (!rows.length) {
      // Nichts Neues, aber der Lauf gelang: „zuletzt abgeholt“ rückt im Minutentakt mit, wie bei den
      // anderen Apps (sonst stand settings bei 01:30, alle anderen bei 01:33 — sah nach Ausfall aus).
      record(LOCAL_APP, { ok: true });
      return { imported: 0, skipped: 0, rejected: 0, error: null };
    }
    const keys = (s) => {
      try {
        const o = JSON.parse(s || "null");
        return o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : [];
      } catch {
        return [];
      }
    };
    const entries = rows.map((r) =>
      L.normalizeEntry({
        sourceId: `audit:${r.id}`, ts: r.ts, actorRaw: r.actor, entityType: String(r.action).split(".")[0], entityId: r.target, action: r.action,
        detail: { ziel: r.target, felder: [...new Set([...keys(r.before_json), ...keys(r.after_json)])].filter((k) => !L.isSecretField(k)).sort() },
      }, { app: LOCAL_APP })
    );
    return db.transaction(() => {
      const out = AC.append(db, LOCAL_APP, entries, { resolveActor: resolve, now: now() });
      record(LOCAL_APP, { cursor: String(rows[rows.length - 1].id), ok: true, imported: out.inserted });
      return { imported: out.inserted, skipped: out.skipped, rejected: 0, error: null };
    })();
  }

  function dailyJobs() {
    AC.writeDailyAnchor(db, { now: now() });
    const day = AC.berlinDay(now());
    if (kvGet(db, "audit_central.retention_day", null) === day) return;
    const s = AC.retentionSettings(db);
    AC.runRetention(db, { now: now(), days: s.days, deleteEnabled: s.deleteEnabled });
    kvSet(db, "audit_central.retention_day", day, "system:protokoll");
  }

  async function runOnce() {
    if (running) return { skipped: true };
    running = true;
    const result = {};
    try {
      for (const src of sources) {
        try {
          result[src.app] = await collectApp(src);
        } catch (err) {
          log.error(`audit-collector: ${src.app}: ${err && err.message}`);
          result[src.app] = { imported: 0, skipped: 0, rejected: 0, error: "Fehler beim Speichern" };
          record(src.app, { error: "Fehler beim Speichern" });
        }
      }
      try {
        result[LOCAL_APP] = await collectLocal();
      } catch (err) {
        log.error(`audit-collector: settings: ${err && err.message}`);
        record(LOCAL_APP, { error: "Fehler beim Lesen" });
      }
      dailyJobs();
      return result;
    } finally {
      running = false;
    }
  }

  function status() {
    const rows = new Map(db.prepare("SELECT * FROM audit_cursors").all().map((r) => [r.app, r]));
    const list = [...sources.map((s) => ({ app: s.app, configured: !!env[s.secretEnv] })), { app: LOCAL_APP, configured: true }];
    return {
      sources: list.map((s) => {
        const r = rows.get(s.app) || {};
        return {
          app: s.app, configured: s.configured, lastRunAt: r.last_run_at || null, lastOkAt: r.last_ok_at || null,
          lastError: r.last_error || null, imported: r.imported || 0, rejected: r.rejected || 0,
        };
      }),
    };
  }

  function start({ intervalMs = 60 * 1000, firstDelayMs = 15 * 1000 } = {}) {
    const tick = () => runOnce().catch((err) => log.error(`audit-collector: ${err && err.message}`));
    setTimeout(tick, firstDelayMs).unref();
    timer = setInterval(tick, intervalMs);
    timer.unref();
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { runOnce, collectApp, status, start, stop };
}

module.exports = { createCollector, DEFAULT_SOURCES };
