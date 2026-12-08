// Abgleich des Kundenstamms: sichtbar machen, wo Zuordnungen auseinanderlaufen.
//
// Drei Quellen (Architektur Z2):
//   Push  — jede App meldet ihren Sync-Zustand über `POST /api/internal/sync-status`
//           (aus `customers-sync.js` am Ende von safePull()): Fehler und nicht übernommene Zeilen.
//   Lokal — stündlicher Lauf über die eigenen Namen: fast gleiche Schreibweisen (Levenshtein ≤ 2
//           auf `name_norm`) sind ein VORSCHLAG, nie eine Aktion.
//   Migration — schon vorhandene Namensdubletten aus `ensureNameUniqueIndex()` (lib/db.js).
//
// KEIN AUTO-MERGE. Die Namensheuristik ist zu grob und jeder Merge ist für bereits umgebogene
// Fremdschlüssel unumkehrbar. Der einzige Weg bleibt die bestehende Merge-Vorschau.
"use strict";

const crypto = require("crypto");
const { plural } = require("@emha/stack-core/plural");
const { upsertFinding } = require("./db");

const KINDS = ["dubletten-verdacht", "kontakt-dublette", "debitor-konflikt", "sync-fehler", "merge-nicht-nachgezogen", "unadoptiert", "waise"];
const KIND_LABELS = {
  "dubletten-verdacht": "Dubletten-Verdacht",
  "kontakt-dublette": "Doppelter Ansprechpartner",
  "debitor-konflikt": "Debitor doppelt vergeben",
  "sync-fehler": "Syncfehler",
  "merge-nicht-nachgezogen": "Zusammenführung nicht nachgezogen",
  unadoptiert: "Nicht übernommen",
  waise: "Ohne Gegenstück",
};
const MAX_NAMES = 2000;
const DISTANCE_THRESHOLD = 2;
const HOUR_MS = 60 * 60 * 1000;

// Levenshtein mit früher Abbruchgrenze: zwei Zeilen genügen, mehr als `max` interessiert nicht.
function distance(a, b, max = DISTANCE_THRESHOLD) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let best = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[b.length];
}

function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

// Lokaler Lauf: fast gleiche Namen finden. Reiner Vorschlag — der Befund nennt beide Kunden und
// führt in der Oberfläche in die Merge-Vorschau.
function findSimilarNames(db, { now = Date.now(), threshold = DISTANCE_THRESHOLD } = {}) {
  const rows = db
    .prepare("SELECT id, name, name_norm, number FROM customers WHERE deleted_at IS NULL AND merged_into IS NULL AND purged_at IS NULL ORDER BY name_norm ASC LIMIT ?")
    .all(MAX_NAMES);
  let found = 0;
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i];
      const b = rows[j];
      if (Math.abs(a.name_norm.length - b.name_norm.length) > threshold) continue;
      const d = distance(a.name_norm, b.name_norm, threshold);
      if (d === 0 || d > threshold) continue;
      upsertFinding(db, {
        kind: "dubletten-verdacht",
        app: "customers",
        subjectId: pairKey(a.id, b.id),
        subjectLabel: `${a.name} ↔ ${b.name}`,
        customerId: a.id,
        detail: {
          reason: `Namen unterscheiden sich in ${d} Zeichen`,
          distance: d,
          candidates: [
            { id: a.id, name: a.name, number: a.number },
            { id: b.id, name: b.name, number: b.number },
          ],
        },
        now,
      });
      found++;
    }
  }
  return { found, compared: rows.length };
}

// Telefonnummer für den Vergleich: nur Ziffern, Landesvorwahl +49/0049 wie eine führende 0.
// Unter 6 Ziffern (Durchwahl „-12") ist kein Vergleich sinnvoll.
function phoneKey(raw) {
  let d = String(raw || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+49")) d = "0" + d.slice(3);
  else if (d.startsWith("0049")) d = "0" + d.slice(4);
  d = d.replace(/\D/g, "");
  return d.length >= 6 ? d : null;
}

// Kontakt-Dubletten (Tiefe-Runde 2026-09-26, customers Paket 9): gleiche E-Mail-Adresse oder
// gleiche Telefonnummer bei zwei lebenden Ansprechpartnern — auch kundenübergreifend. Nur ein
// VORSCHLAG: innerhalb eines Kunden führt die Oberfläche in die Kontakt-Zusammenführung mit
// Vorschau, kundenübergreifend bleibt es ein Hinweis (Steuerbüro, Hausverwaltung …).
// Der Schlüssel enthält die Adresse bzw. Nummer nur als Hash — subject_id steht im Klartext in der
// Tabelle und soll keine personenbezogenen Daten tragen. Befunde, die dieser Lauf nicht mehr
// sieht, werden geschlossen (resolved_at), damit ein erledigter Fall nicht stehen bleibt.
function findContactDuplicates(db, { now = Date.now() } = {}) {
  const rows = db.prepare(
    `SELECT k.id, k.name, k.email, k.phone, k.mobile, k.customer_id, c.name AS customer_name, c.number AS customer_number
       FROM contacts k JOIN customers c ON c.id = k.customer_id
      WHERE k.deleted_at IS NULL AND c.deleted_at IS NULL AND c.merged_into IS NULL AND c.purged_at IS NULL
      LIMIT 20000`
  ).all();
  const groups = new Map();
  const add = (key, reason, row) => {
    if (!groups.has(key)) groups.set(key, { reason, rows: [] });
    const g = groups.get(key);
    if (!g.rows.some((r) => r.id === row.id)) g.rows.push(row);
  };
  for (const r of rows) {
    const mail = String(r.email || "").trim().toLowerCase();
    if (mail) add(`mail:${mail}`, "gleiche E-Mail-Adresse", r);
    for (const p of new Set([phoneKey(r.phone), phoneKey(r.mobile)].filter(Boolean))) add(`tel:${p}`, "gleiche Telefonnummer", r);
  }
  const seen = new Set();
  let found = 0;
  for (const [key, g] of groups) {
    if (g.rows.length < 2) continue;
    const subjectId = `${key.slice(0, key.indexOf(":"))}:${crypto.createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
    seen.add(subjectId);
    const list = g.rows.slice(0, 6);
    const sameCustomer = list.every((r) => r.customer_id === list[0].customer_id);
    upsertFinding(db, {
      kind: "kontakt-dublette",
      app: "customers",
      subjectId,
      subjectLabel: list.map((r) => r.name).join(" ↔ "),
      customerId: list[0].customer_id,
      detail: {
        reason: sameCustomer ? `${g.reason}, derselbe Kunde` : `${g.reason}, verschiedene Kunden`,
        sameCustomer,
        contacts: list.map((r) => ({ id: r.id, name: r.name, customerId: r.customer_id, customerName: r.customer_name, customerNumber: r.customer_number })),
      },
      now,
    });
    found++;
  }
  const open = db.prepare(`SELECT subject_id FROM reconcile_findings WHERE kind = 'kontakt-dublette' AND ${OPEN_WHERE}`).all();
  for (const f of open) if (!seen.has(f.subject_id)) closeFinding(db, { kind: "kontakt-dublette", app: "customers", subjectId: f.subject_id, now });
  return { found, compared: rows.length };
}

// Ein Befund, der gerade nicht mehr zutrifft, wird geschlossen. Das ist ausdrücklich KEIN
// „erledigt für immer": kommt die Ursache zurück, setzt upsertFinding() `resolved_at` wieder auf
// NULL und der Befund steht erneut in der Queue.
function closeFinding(db, { kind, app, subjectId, now = Date.now() }) {
  db.prepare("UPDATE reconcile_findings SET resolved_at = ? WHERE kind = ? AND app = ? AND subject_id = ? AND resolved_at IS NULL")
    .run(now, kind, String(app || ""), String(subjectId || ""));
}

// Push aus einer App (`POST /api/internal/sync-status`). Liefert { error } oder { value }.
function recordSyncStatus(db, body, { app, now = Date.now() } = {}) {
  const slug = String((body && body.app) || app || "").trim().slice(0, 60);
  if (!slug) return { error: "Feld app erforderlich" };
  const lastError = body && body.lastError ? String(body.lastError).slice(0, 300) : null;
  const lastPullAt = Number(body && body.lastPullAt) || null;
  const version = Number(body && body.version) || 0;
  const unadopted = Math.max(0, Math.min(100000, Number(body && body.unadopted) || 0));

  if (lastError) {
    upsertFinding(db, {
      kind: "sync-fehler", app: slug, subjectId: "pull",
      subjectLabel: `${slug}: Abgleich fehlgeschlagen`,
      detail: { lastError, lastPullAt, version }, now,
    });
  } else {
    closeFinding(db, { kind: "sync-fehler", app: slug, subjectId: "pull", now });
  }

  if (unadopted > 0) {
    upsertFinding(db, {
      kind: "unadoptiert", app: slug, subjectId: "unadopted",
      subjectLabel: `${slug}: ${plural(unadopted, "Kunde", "Kunden")} ohne Zuordnung`,
      detail: { unadopted, lastPullAt, version }, now,
    });
  } else {
    closeFinding(db, { kind: "unadoptiert", app: slug, subjectId: "unadopted", now });
  }

  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(`sync_status:${slug}`, JSON.stringify({ lastPullAt, lastError, version, unadopted, receivedAt: now }));

  return { value: { app: slug, unadopted, lastError } };
}

function syncStates(db) {
  const rows = db.prepare("SELECT key, value FROM meta WHERE key LIKE 'sync_status:%'").all();
  return rows.map((r) => {
    let value = {};
    try {
      value = JSON.parse(r.value || "{}");
    } catch { /* kaputter Eintrag zählt als unbekannt */ }
    return { app: r.key.slice("sync_status:".length), ...value };
  }).sort((a, b) => a.app.localeCompare(b.app));
}

function findingOut(row) {
  let detail = {};
  try {
    detail = JSON.parse(row.detail_json || "{}");
  } catch { /* s. o. */ }
  return {
    id: row.id,
    kind: row.kind,
    kindLabel: KIND_LABELS[row.kind] || row.kind,
    app: row.app || null,
    subjectId: row.subject_id || null,
    subjectLabel: row.subject_label || null,
    customerId: row.customer_id || null,
    detail,
    firstSeen: row.first_seen,
    lastSeen: row.last_seen,
    resolvedAt: row.resolved_at,
    ignoredAt: row.ignored_at,
  };
}

// „Offen" ist die einzige Sicht, die in der Queue und im Zähler zählt.
const OPEN_WHERE = "resolved_at IS NULL AND ignored_at IS NULL";

function listFindings(db, { includeResolved = false, limit = 200 } = {}) {
  const where = includeResolved ? "1 = 1" : OPEN_WHERE;
  const rows = db.prepare(`SELECT * FROM reconcile_findings WHERE ${where} ORDER BY (resolved_at IS NOT NULL OR ignored_at IS NOT NULL) ASC, last_seen DESC LIMIT ?`).all(limit);
  return rows.map(findingOut);
}

function countOpen(db) {
  try {
    return db.prepare(`SELECT COUNT(*) AS n FROM reconcile_findings WHERE ${OPEN_WHERE}`).get().n;
  } catch {
    return 0;
  }
}

// „Ignorieren" ist die Entscheidung eines Menschen und überlebt jeden weiteren Abgleichlauf —
// anders als closeFinding(), das nur sagt „trifft gerade nicht zu".
function resolveFinding(db, id, { now = Date.now() } = {}) {
  const row = db.prepare("SELECT * FROM reconcile_findings WHERE id = ?").get(id);
  if (!row) return { error: "Nicht gefunden" };
  db.prepare("UPDATE reconcile_findings SET ignored_at = ? WHERE id = ?").run(now, id);
  return { value: findingOut(db.prepare("SELECT * FROM reconcile_findings WHERE id = ?").get(id)) };
}

// Kunde endgültig gelöscht: seine Befunde verschwinden mit ihm (lib/trash.js ruft das auf).
function deleteFindingsOfCustomer(db, customerId) {
  return db.prepare("DELETE FROM reconcile_findings WHERE customer_id = ?").run(customerId).changes;
}

// Stündlicher Lauf. `unref()`, damit der Timer den Prozess nicht am Leben hält.
function scheduleReconcile(db, { intervalMs = HOUR_MS, log = console } = {}) {
  function run() {
    try {
      const r = findSimilarNames(db);
      if (r.found) log.log(`customers: Abgleich — ${plural(r.found, "Befund", "Befunde")} mit ähnlichen Namen`);
      const k = findContactDuplicates(db);
      if (k.found) log.log(`customers: Abgleich — ${plural(k.found, "Befund", "Befunde")} mit doppelten Ansprechpartnern`);
    } catch (err) {
      log.error("customers: Abgleich fehlgeschlagen:", err && err.message);
    }
  }
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return timer;
}

module.exports = {
  KINDS, KIND_LABELS, DISTANCE_THRESHOLD, HOUR_MS, OPEN_WHERE,
  distance, findSimilarNames, findContactDuplicates, phoneKey, recordSyncStatus, syncStates,
  listFindings, countOpen, resolveFinding, closeFinding, findingOut, scheduleReconcile,
  deleteFindingsOfCustomer,
};
