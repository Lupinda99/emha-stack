// Kundengruppen aus dem Kundenstamm spiegeln (Paket rl-sms-kundengruppen, Migration 074).
//
// Quelle ist customers (Tabelle customer_groups dort). Der Kundenstamm liefert in der Antwort von
// GET /api/internal/customers?since=<n> zusätzlich `groups` am Kunden ([{ id, name, color }], die
// KOMPLETTE Zugehörigkeit) und den ganzen Katalog (`groups` der Antwort). Die gemeinsame Bibliothek
// customers-sync.js (byte-identische Kopie in jeder App) kennt das Feld nicht und bleibt unverändert;
// doku holt die Gruppen deshalb mit einem eigenen, schlanken Abgleich:
//
//   - eigener Zeiger customer_groups_sync.version (höchste verarbeitete Kundenstamm-Version),
//   - je gelieferter Kunde wird seine Zugehörigkeit ERSETZT (nie ergänzt), also wirken auch Entfernen
//     und Umbenennen,
//   - ein Kunde, den doku (noch) nicht kennt, hält den Zeiger zurück: er wird beim nächsten Lauf
//     erneut geliefert, sobald der Abgleich der Kunden selbst ihn angelegt hat. Nicht halten
//     (Review rl-w1, Befund 8 — sonst holte jeder Lauf ab ihm neu, für immer): Kunden im Papierkorb
//     des Kundenstamms (die legt customers-sync.js nie an, „if (!active) continue") und Kunden, deren
//     letzte Änderung länger als HOLD_MAX_MS zurückliegt — der Kunden-Abgleich läuft jede Minute, was
//     bis dahin fehlt, kommt nicht von selbst. Wird so ein Kunde später doch angelegt oder aus dem
//     Papierkorb geholt, liefert ihn seine nächste Änderung (neue Version) mit den Gruppen,
//   - Endgültig gelöschte und zusammengeführte Kunden verlieren ihre Zuordnung.
// doku ändert Gruppen nie selbst. Fehler bleiben im Log, der Cache bleibt stehen.
"use strict";

const { serviceHeaders } = require("@emha/stack-core/service-auth");

const COLORS = ["grau", "blau", "gruen", "gelb", "rot"];
const NAME_MAX = 60;
const TIMEOUT_MS = 8000;
const HOLD_MAX_MS = 60 * 60 * 1000;

function cleanGroup(g, sort) {
  if (!g || typeof g.id !== "string" || !g.id || g.id.length > 64) return null;
  const name = String(g.name == null ? "" : g.name).replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  if (!name) return null;
  return { id: g.id, name, color: COLORS.includes(g.color) ? g.color : "grau", sort: Number.isInteger(g.sort) ? g.sort : sort };
}

async function upsertGroup(db, g) {
  await db.query(
    `INSERT INTO customer_groups (id, name, color, sort, synced_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color, sort = EXCLUDED.sort, synced_at = now()`,
    [g.id, g.name, g.color, g.sort]);
}

// Antwort des Kundenstamms in die Tabellen schreiben. db: Client mit query() (in einer Transaktion).
// Rückgabe: { cursor, customers, groups, held } — cursor ist der neue Zeiger.
async function apply(db, payload, { cursor = 0, now = Date.now() } = {}) {
  const customers = Array.isArray(payload && payload.customers) ? payload.customers : [];
  const catalog = Array.isArray(payload && payload.groups) ? payload.groups : null;
  let groupCount = 0;
  if (catalog) {
    for (const raw of catalog) {
      const g = cleanGroup(raw, 0);
      if (!g) continue;
      await upsertGroup(db, g);
      groupCount++;
    }
  }
  let max = cursor;
  let heldAt = null;
  let applied = 0;
  for (const c of customers) {
    if (!c || typeof c.id !== "string" || !c.id) continue;
    const version = Number(c.version);
    const local = (await db.query(`SELECT id FROM customers WHERE central_id = $1`, [c.id])).rows[0];
    const gone = Boolean(c.purgedAt || c.mergedInto);
    if (!local) {
      // Noch nicht angelegt (der Abgleich der Kunden folgt) — nicht darüber hinwegzählen. Ein Kunde, der schon weg ist,
      // im Papierkorb liegt oder seit über einer Stunde fehlt, hält nichts (siehe Kopf).
      const updated = Number(c.updatedAt);
      const stale = c.updatedAt != null && Number.isFinite(updated) && now - updated > HOLD_MAX_MS;
      if (!gone && !c.deletedAt && !stale && Number.isFinite(version)) heldAt = heldAt === null ? version : Math.min(heldAt, version);
      continue;
    }
    await db.query(`DELETE FROM customer_group_members WHERE customer_id = $1`, [local.id]);
    if (!gone) {
      const groups = Array.isArray(c.groups) ? c.groups : [];
      const seen = new Set();
      for (const raw of groups) {
        const g = cleanGroup(raw, 0);
        if (!g || seen.has(g.id)) continue;
        seen.add(g.id);
        // Auch ohne Katalogeintrag anlegen (Katalog und Kunde kommen aus einer Antwort, aber nie ohne Gruppe mitschreiben).
        if (!catalog) await upsertGroup(db, g);
        await db.query(
          `INSERT INTO customer_group_members (customer_id, group_id) SELECT $1, id FROM customer_groups WHERE id = $2 ON CONFLICT DO NOTHING`,
          [local.id, g.id]);
      }
    }
    applied++;
    if (Number.isFinite(version) && version > max) max = version;
  }
  // Gelöschte Gruppen verschwinden mit dem Katalog (Mitgliedschaften folgen per ON DELETE CASCADE).
  if (catalog) {
    const ids = catalog.map((g) => g && g.id).filter((id) => typeof id === "string");
    await db.query(`DELETE FROM customer_groups WHERE NOT (id = ANY($1::text[]))`, [ids]);
  }
  if (heldAt !== null && max >= heldAt) max = heldAt - 1;
  return { cursor: Math.max(cursor, max), customers: applied, groups: groupCount, held: heldAt !== null };
}

function createGroupsSync({ pool, baseUrl, secret, app = "doku", fetchImpl, log = console } = {}) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  let running = null;

  async function pull() {
    if (running) return running;
    running = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const since = (await pool.query(`SELECT version FROM customer_groups_sync WHERE id = 1`)).rows[0];
        const cursor = since ? Number(since.version) || 0 : 0;
        const headers = serviceHeaders("customers", { legacySecret: secret, iss: app, headers: { accept: "application/json" } });
        const res = await doFetch(`${root}/api/internal/customers?since=${cursor}`, { headers, signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const r = await apply(client, data, { cursor });
          await client.query(
            `INSERT INTO customer_groups_sync (id, version, synced_at) VALUES (1, $1, now())
             ON CONFLICT (id) DO UPDATE SET version = GREATEST(customer_groups_sync.version, EXCLUDED.version), synced_at = now()`,
            [r.cursor]);
          await client.query("COMMIT");
          return { ok: true, ...r };
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      } catch (err) {
        if (log && typeof log.warn === "function") log.warn(`customer-groups-sync (${app}): Abgleich der Kundengruppen fehlgeschlagen: ${(err && err.message) || err}`);
        return { ok: false, error: String((err && err.message) || err) };
      } finally {
        clearTimeout(timer);
        running = null;
      }
    })();
    return running;
  }

  return { pull };
}

module.exports = { apply, createGroupsSync, cleanGroup, COLORS, HOLD_MAX_MS };
