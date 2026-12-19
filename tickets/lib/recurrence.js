// Wiederkehrende Störungen erkennen (Paket D2 wiederkehrend, 2026-10-01) — Problem-Management light.
//
// Zwei Arten von Mustern, beide in `ticket_recurrences` (Migration 53) fortgeschrieben:
//   • „Alarm wiederholt“ (kind alarm): derselbe Alarmschlüssel (source + external_id, z. B. doku
//     `check:<id>:device:<id>`) ist in ALARM_WINDOW_DAYS mindestens MIN_COUNT-mal ausgelöst worden.
//     Ein Vorkommen ist eine neue Alarmzeile (neues Ticket oder Sammelticket) oder ein „erneut
//     ausgelöst“ nach einer Erholung (Ereignis alarm_erneut). Wiederholungen des Senders ohne
//     Erholung dazwischen (fire_count ohne Ereignis) zählen NICHT — sonst wäre jeder gesprächige
//     Monitor sofort ein Muster.
//   • „Anfrage wiederholt“ (kind anfrage): gleicher Kunde, gleiche Kategorie, ähnlicher Titel
//     (normalizeTitle + similarity ≥ SIMILARITY_MIN) mindestens MIN_COUNT-mal in DESK_WINDOW_DAYS.
//     Alarm-Tickets (eigene Art), Problem-Tickets selbst, zusammengeführte Dubletten und der
//     Sammelkunde „Unzugeordnet“ zählen nicht.
//
// Fortschreiben ist idempotent: ein zweiter Lauf mit denselben Daten ändert keine Zeile. Ein
// ignoriertes Muster (dismissed_at) bleibt ignoriert, auch wenn neue Vorkommen dazukommen — die
// Zahlen laufen still weiter, der Marker erscheint nicht wieder.
//
// Eltern/Kind (tickets.parent_id, ebenfalls Migration 53): genau eine Ebene wie bei HaloPSA — ein
// Problem-Ticket hat Einzelfälle, ein Einzelfall hat genau ein Problem-Ticket, ein Problem-Ticket
// ist nie selbst Einzelfall. Damit sind Zyklen ausgeschlossen; checkParent prüft trotzdem den Weg
// nach oben, falls Altbestand einmal anders aussieht.
"use strict";

const { UNASSIGNED_CUSTOMER } = require("./db");
const { activeCustomerSql, SYSTEM } = require("./visibility");

const DAY = 86400000;
const ALARM_WINDOW_DAYS = 30;
const DESK_WINDOW_DAYS = 60;
const MIN_COUNT = 3;
const SIMILARITY_MIN = 0.6;
const PROBLEM_CATEGORY = "Problem";
const KINDS = ["alarm", "anfrage"];
const KIND_WORDS = { alarm: "Alarm wiederholt", anfrage: "Anfrage wiederholt" };
const CLOSED = ["geloest", "geschlossen"];
const MAX_IDS = 100;
const LIMITS = { reason: 500, title: 200 };

// Füllwörter tragen nichts zur Bedeutung bei, blähen aber die Wortmenge auf („im“, „der“ …).
const STOPWORDS = new Set([
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer", "und", "oder", "im", "in", "am", "an",
  "auf", "bei", "mit", "von", "vom", "zu", "zum", "zur", "für", "ist", "sind", "wird", "beim", "aus", "bitte", "seit", "mehr",
]);

// --- Normalisierung und Ähnlichkeit ---------------------------------------------------------------

// Kleinbuchstaben, ohne Antwortpräfixe (AW:/RE:/WG:/FW:), Ticketnummern (T-1043, Ticket 12, #4711),
// Zahlen und Satzzeichen; Mehrfach-Leerzeichen zusammengezogen.
function normalizeTitle(raw) {
  let s = String(raw == null ? "" : raw).normalize("NFC").toLowerCase();
  s = s.replace(/^(\s*(?:aw|re|wg|fw|fwd)\s*:\s*)+/u, "");
  s = s.replace(/(?:\bticket\s*|\bt-\s*|#)\d+/gu, " ");
  s = s.replace(/\d+/gu, " ");
  s = s.replace(/[^\p{L}\s]/gu, " ");
  return s.replace(/\s+/gu, " ").trim();
}

function wordSet(norm) {
  return new Set(norm.split(" ").filter((w) => w.length >= 2 && !STOPWORDS.has(w)));
}
function trigramSet(norm) {
  const s = ` ${norm} `;
  const out = new Set();
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
  return out;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// Ähnlichkeit zweier Titel (roh oder normalisiert) zwischen 0 und 1: das Maximum aus Wortmengen-
// und Trigramm-Jaccard. Die Wortmenge trägt Umstellungen („Büro: Drucker druckt nicht“), die
// Trigramme Beugungen und Tippfehler („druckt“/„druckte“).
function similarity(a, b) {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  return Math.max(jaccard(wordSet(na), wordSet(nb)), jaccard(trigramSet(na), trigramSet(nb)));
}

// --- Hilfen -----------------------------------------------------------------------------------------

function parseIds(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}
// Aufsteigend, ohne Doppel, höchstens MAX_IDS (die jüngsten bleiben).
function mergeIds(...lists) {
  const all = [...new Set(lists.flat().map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((x, y) => x - y);
  return all.slice(-MAX_IDS);
}
function deviceKeyOf(json) {
  if (!json) return null;
  try {
    const d = JSON.parse(json);
    if (!d || typeof d !== "object") return null;
    const key = d.key ? String(d.key) : d.deviceId != null ? `g${d.deviceId}` : "";
    return /^[gr][1-9][0-9]*$/.test(key) ? key : null;
  } catch {
    return null;
  }
}
function unassignedId(db) {
  const row = db.prepare("SELECT id FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER);
  return row ? row.id : 0;
}

// ISO-8601-Kalenderwoche „JJJJ-Www“ (UTC) — Teil des dedupeKey der Attention.
function isoWeek(ms) {
  const d = new Date(ms);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = (new Date(day).getUTCDay() + 6) % 7; // Montag = 0
  const thursday = new Date(day - dow * DAY + 3 * DAY);
  const year = thursday.getUTCFullYear();
  const week = 1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

// --- Erkennung: Alarm wiederholt --------------------------------------------------------------------

function detectAlarmPatterns(db, { now = Date.now(), source = null, externalId = null } = {}) {
  const since = now - ALARM_WINDOW_DAYS * DAY;
  const one = source != null && externalId != null;
  const rows = db
    .prepare(
      `SELECT a.source AS source, a.external_id AS externalId, a.ticket_id AS ticketId, a.first_at AS at
         FROM ticket_alerts a
        WHERE a.source <> 'sammel' AND a.first_at >= ?${one ? " AND a.source = ? AND a.external_id = ?" : ""}
       UNION ALL
       SELECT json_extract(e.payload, '$.quelle'), json_extract(e.payload, '$.alarm'), e.ticket_id, e.created_at
         FROM ticket_events e
        WHERE e.kind = 'alarm_erneut' AND e.created_at >= ?${one ? " AND json_extract(e.payload, '$.quelle') = ? AND json_extract(e.payload, '$.alarm') = ?" : ""}`
    )
    .all(...(one ? [since, source, externalId, since, source, externalId] : [since, since]));
  const ticketQ = db.prepare(`SELECT id, customer_id, device_ref_json FROM tickets t WHERE t.deleted_at IS NULL AND id = ? AND ${activeCustomerSql("t.customer_id", SYSTEM)}`); // Erkennung = Hintergrundarbeit (System)
  const titleQ = db.prepare("SELECT title FROM ticket_alerts WHERE source = ? AND external_id = ? ORDER BY id DESC LIMIT 1");
  const skip = unassignedId(db);
  const ticketCache = new Map();
  const ticketOf = (id) => {
    if (!ticketCache.has(id)) ticketCache.set(id, ticketQ.get(id) || null);
    return ticketCache.get(id);
  };
  // Je Kunde des Tickets gruppiert (Review Welle D): derselbe Alarmschlüssel bei zwei Kunden oder ein
  // umgehängtes Ticket ergibt nie ein gemeinsames Muster — sonst stünden Vorfälle eines fremden Kunden
  // in der Liste. Vorfälle im Papierkorb oder bei „Nicht zugeordnet“ zählen nicht.
  const groups = new Map();
  for (const r of rows) {
    if (!r.source || !r.externalId) continue;
    const t = ticketOf(r.ticketId);
    if (!t || t.customer_id === skip) continue;
    const k = `${t.customer_id}|${r.source}|${r.externalId}`;
    if (!groups.has(k)) groups.set(k, { customerId: t.customer_id, source: r.source, externalId: r.externalId, items: [] });
    groups.get(k).items.push(r);
  }
  const out = [];
  for (const g of groups.values()) {
    if (g.items.length < MIN_COUNT) continue;
    g.items.sort((x, y) => x.at - y.at || x.ticketId - y.ticketId);
    const ticketIds = mergeIds(g.items.map((i) => i.ticketId));
    // Gerät vom jüngsten Vorkommen, das eines hat.
    let deviceKey = null;
    for (let i = g.items.length - 1; i >= 0 && !deviceKey; i--) deviceKey = deviceKeyOf(ticketOf(g.items[i].ticketId).device_ref_json);
    out.push({
      kind: "alarm", customerId: g.customerId, key: `${g.source}|${g.externalId}`, title: ((titleQ.get(g.source, g.externalId) || {}).title || g.externalId).slice(0, LIMITS.title),
      category: null, deviceKey, count: g.items.length, windowDays: ALARM_WINDOW_DAYS,
      firstAt: g.items[0].at, lastAt: g.items[g.items.length - 1].at, ticketIds,
    });
  }
  return out;
}

// --- Erkennung: Anfrage wiederholt ------------------------------------------------------------------

function detectDeskPatterns(db, { now = Date.now(), customerId = null, category = undefined } = {}) {
  const since = now - DESK_WINDOW_DAYS * DAY;
  const where = ["t.created_at >= ?", "t.source <> 'monitoring'", "COALESCE(t.category, '') <> ?", activeCustomerSql("t.customer_id", SYSTEM), "t.customer_id <> ?",
    "NOT EXISTS (SELECT 1 FROM ticket_links l WHERE l.a_id = t.id AND l.kind = 'duplikat')"];
  const params = [since, PROBLEM_CATEGORY, unassignedId(db)];
  if (customerId != null) { where.push("t.customer_id = ?"); params.push(customerId); }
  if (category !== undefined) { where.push("COALESCE(t.category, '') = ?"); params.push(category || ""); }
  const rows = db
    .prepare(
      `SELECT t.id, t.customer_id, COALESCE(t.category, '') AS category, t.title, t.created_at, t.device_ref_json FROM tickets t
        WHERE t.deleted_at IS NULL AND ${where.join(" AND ")} ORDER BY t.customer_id, category, t.created_at, t.id`
    )
    .all(...params);
  // Je Kunde und Kategorie: der Reihe nach in Gruppen, deren erstes Ticket der Vergleichstitel ist.
  // Bewusst ohne Kettenbildung (A~B, B~C, aber A≁C bliebe sonst ein Muster aus zwei Themen).
  const buckets = new Map();
  for (const r of rows) {
    const norm = normalizeTitle(r.title);
    if (!norm) continue;
    const k = `${r.customer_id}|${r.category}`;
    if (!buckets.has(k)) buckets.set(k, []);
    const clusters = buckets.get(k);
    const hit = clusters.find((c) => similarity(c.norm, norm) >= SIMILARITY_MIN);
    if (hit) hit.rows.push(r);
    else clusters.push({ norm, rows: [r] });
  }
  const out = [];
  for (const clusters of buckets.values()) {
    for (const c of clusters) {
      if (c.rows.length < MIN_COUNT) continue;
      const first = c.rows[0];
      const last = c.rows[c.rows.length - 1];
      let deviceKey = null;
      for (let i = c.rows.length - 1; i >= 0 && !deviceKey; i--) deviceKey = deviceKeyOf(c.rows[i].device_ref_json);
      out.push({
        kind: "anfrage", customerId: first.customer_id, key: `${first.category}|${c.norm}`, title: String(first.title).slice(0, LIMITS.title),
        category: first.category || null, deviceKey, count: c.rows.length, windowDays: DESK_WINDOW_DAYS,
        firstAt: first.created_at, lastAt: last.created_at, ticketIds: mergeIds(c.rows.map((r) => r.id)),
      });
    }
  }
  return out;
}

// --- Fortschreiben ----------------------------------------------------------------------------------

// Bestehende Zeile zu einem gefundenen Muster: Alarm über den Schlüssel; Anfrage über gemeinsame
// Vorfälle, sonst über einen ähnlichen Titel (die Gruppe verschiebt sich mit dem Zeitfenster —
// ihr erstes Ticket ist morgen vielleicht ein anderes).
function findExisting(db, p) {
  if (p.kind === "alarm") return db.prepare("SELECT * FROM ticket_recurrences WHERE customer_id = ? AND kind = 'alarm' AND key = ? ORDER BY id LIMIT 1").get(p.customerId, p.key) || null;
  const rows = db.prepare("SELECT * FROM ticket_recurrences WHERE customer_id = ? AND kind = 'anfrage' AND COALESCE(category, '') = ? ORDER BY id").all(p.customerId, p.category || "");
  const ids = new Set(p.ticketIds);
  return rows.find((r) => parseIds(r.ticket_ids_json).some((id) => ids.has(id))) || rows.find((r) => similarity(r.title, p.title) >= SIMILARITY_MIN) || null;
}

function upsertPattern(db, p, { now = Date.now() } = {}) {
  const row = findExisting(db, p);
  if (!row) {
    const id = db
      .prepare(
        `INSERT INTO ticket_recurrences (customer_id, kind, key, title, category, device_key, count, window_days, first_at, last_at, ticket_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(p.customerId, p.kind, p.key, p.title, p.category, p.deviceKey, p.count, p.windowDays, p.firstAt, p.lastAt, JSON.stringify(p.ticketIds), now, now).lastInsertRowid;
    return { row: getRecurrence(db, id), created: true, changed: true };
  }
  const ids = JSON.stringify(mergeIds(parseIds(row.ticket_ids_json), p.ticketIds));
  const next = {
    count: p.count,
    last_at: Math.max(row.last_at, p.lastAt),
    first_at: Math.min(row.first_at, p.firstAt),
    ticket_ids_json: ids,
    device_key: p.deviceKey || row.device_key,
  };
  const changed = Object.keys(next).some((k) => next[k] !== row[k]);
  if (changed) {
    db.prepare("UPDATE ticket_recurrences SET count = ?, last_at = ?, first_at = ?, ticket_ids_json = ?, device_key = ?, updated_at = ? WHERE id = ?")
      .run(next.count, next.last_at, next.first_at, next.ticket_ids_json, next.device_key, now, row.id);
  }
  return { row: changed ? getRecurrence(db, row.id) : row, created: false, changed };
}

// Ein Durchlauf über die gefundenen Muster in EINER Transaktion; onCreated(row) für jedes neue
// Muster (Ereignis ticket.recurrence_detected) — in derselben Transaktion wie die Zeile.
function apply(db, patterns, { now = Date.now(), onCreated } = {}) {
  return db.transaction(() => {
    let created = 0;
    let changed = 0;
    for (const p of patterns) {
      const r = upsertPattern(db, p, { now });
      if (r.created) {
        created++;
        if (typeof onCreated === "function") onCreated(r.row);
      } else if (r.changed) changed++;
    }
    return { created, changed };
  })();
}

function runAll(db, opts = {}) {
  const now = opts.now || Date.now();
  return apply(db, [...detectAlarmPatterns(db, { now }), ...detectDeskPatterns(db, { now })], { ...opts, now });
}

// Beim Anlegen eines Tickets: nur Kunde + Kategorie dieses Tickets. Alarm-Tickets laufen über
// checkAlarm (die Alarmzeile entsteht erst nach dem Ticket).
function checkTicket(db, ticketId, opts = {}) {
  const t = db.prepare("SELECT id, customer_id, category, source FROM tickets WHERE deleted_at IS NULL AND id = ?").get(ticketId);
  if (!t || t.source === "monitoring" || (t.category || "") === PROBLEM_CATEGORY) return { created: 0, changed: 0 };
  const now = opts.now || Date.now();
  return apply(db, detectDeskPatterns(db, { now, customerId: t.customer_id, category: t.category || "" }), { ...opts, now });
}

function checkAlarm(db, source, externalId, opts = {}) {
  if (!source || !externalId || source === "sammel") return { created: 0, changed: 0 };
  const now = opts.now || Date.now();
  return apply(db, detectAlarmPatterns(db, { now, source, externalId }), { ...opts, now });
}

// --- Lesen ------------------------------------------------------------------------------------------

function getRecurrence(db, id) {
  return db.prepare("SELECT * FROM ticket_recurrences WHERE id = ?").get(id) || null;
}

// Das (jüngste, nicht ignorierte) Muster, zu dem ein Ticket als Vorfall gehört.
function recurrenceForTicket(db, ticketId) {
  return db
    .prepare(
      `SELECT r.* FROM ticket_recurrences r
        WHERE r.dismissed_at IS NULL AND EXISTS (SELECT 1 FROM json_each(r.ticket_ids_json) j WHERE j.value = ?)
        ORDER BY r.last_at DESC, r.id DESC LIMIT 1`
    )
    .get(Number(ticketId)) || null;
}

// filter: { customerId, kind, dismissed (true = ignorierte mit anzeigen) }
// scope: Kundenkreis (Pflicht; req.scope in der Übersicht, SYSTEM in Dienstpfaden).
function listRecurrences(db, { customerId = null, kind = null, dismissed = false, scope } = {}) {
  const where = [activeCustomerSql("r.customer_id", scope)];
  const params = [];
  if (!dismissed) where.push("r.dismissed_at IS NULL");
  if (customerId != null) { where.push("r.customer_id = ?"); params.push(customerId); }
  if (kind) { where.push("r.kind = ?"); params.push(kind); }
  return db.prepare(`SELECT r.* FROM ticket_recurrences r WHERE ${where.join(" AND ")} ORDER BY r.last_at DESC, r.id DESC LIMIT 500`).all(...params);
}

// Muster eines Kunden, die gerade zählen (Cockpit-Zahl): nicht ignoriert, letztes Vorkommen im Fenster.
function activeCount(db, customerId, { now = Date.now() } = {}) {
  return db
    .prepare("SELECT COUNT(*) AS n FROM ticket_recurrences WHERE customer_id = ? AND dismissed_at IS NULL AND last_at >= ? - window_days * ?")
    .get(customerId, now, DAY).n;
}

function problemWordOf(status) {
  if (!status) return "–";
  return CLOSED.includes(status) ? "gelöst" : "offen";
}

// Anzeigeform für API und Oberfläche. ctx: { ticketLabel(number), statusWord(status), visible(ticketRow) }
// — visible filtert die Vorfälle nach der Sichtbarkeit des Aufrufers (ohne: alle).
function viewRecurrence(db, row, ctx = {}) {
  if (!row) return null;
  const label = ctx.ticketLabel || ((n) => `T-${n}`);
  const word = ctx.statusWord || ((s) => s);
  const ids = parseIds(row.ticket_ids_json);
  const incidents = (ids.length
    // Nur Vorfälle beim Kunden des Musters (ein Ticket kann inzwischen umgehängt worden sein).
    ? db.prepare(`SELECT id, number, title, status, created_at, parent_id, assignee, created_by FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at DESC, id DESC`).all(row.customer_id, ...ids)
    : []).filter((t) => typeof ctx.visible !== "function" || ctx.visible(t));
  const problemRow = row.problem_ticket_id ? db.prepare("SELECT id, number, title, status FROM tickets WHERE deleted_at IS NULL AND id = ?").get(row.problem_ticket_id) : null;
  const customer = db.prepare("SELECT name, central_id FROM customers WHERE id = ?").get(row.customer_id) || {};
  return {
    id: row.id, kind: row.kind, kindWord: KIND_WORDS[row.kind] || row.kind, title: row.title, normalizedTitle: normalizeTitle(row.title),
    customerId: row.customer_id, customerName: customer.name || null, customerCentralId: customer.central_id || null,
    category: row.category || null, deviceKey: row.device_key || null,
    count: row.count, windowDays: row.window_days, countText: `${row.count}× in ${row.window_days} Tagen`,
    firstAt: row.first_at, lastAt: row.last_at,
    incidents: incidents.map((t) => ({ id: t.id, number: t.number, label: label(t.number), title: t.title, status: t.status, statusWord: word(t.status), createdAt: t.created_at, parentId: t.parent_id || null })),
    problem: problemRow ? { id: problemRow.id, label: label(problemRow.number), title: problemRow.title, status: problemRow.status, statusWord: word(problemRow.status), word: problemWordOf(problemRow.status) } : null,
    problemWord: problemWordOf(problemRow && problemRow.status),
    dismissed: !!row.dismissed_at, dismissedAt: row.dismissed_at || null, dismissedBy: row.dismissed_by || null, dismissReason: row.dismiss_reason || null,
  };
}

// --- Ignorieren ---------------------------------------------------------------------------------------

function validateDismiss(body) {
  const reason = typeof (body || {}).reason === "string" ? body.reason.trim() : "";
  if (!reason) return { error: "Bitte einen Grund angeben, warum das Muster ignoriert wird" };
  if (reason.length > LIMITS.reason) return { error: `Der Grund darf höchstens ${LIMITS.reason} Zeichen haben` };
  return { value: { reason } };
}
function dismiss(db, id, { reason, actor = null, now = Date.now() }) {
  return db.prepare("UPDATE ticket_recurrences SET dismissed_at = ?, dismissed_by = ?, dismiss_reason = ?, updated_at = ? WHERE id = ?").run(now, actor, reason, now, id).changes;
}
function restore(db, id, { now = Date.now() } = {}) {
  return db.prepare("UPDATE ticket_recurrences SET dismissed_at = NULL, dismissed_by = NULL, dismiss_reason = NULL, updated_at = ? WHERE id = ?").run(now, id).changes;
}

// --- Eltern/Kind -------------------------------------------------------------------------------------

function childrenOf(db, parentId) {
  return db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND parent_id = ? ORDER BY created_at ASC, id ASC").all(parentId);
}

// Darf `child` Einzelfall von `parent` werden? { ok: true } oder { error, status }.
function checkParent(db, child, parent) {
  if (!child) return { error: "Ticket nicht gefunden", status: 404 };
  if (!parent) return { error: "Problem-Ticket nicht gefunden", status: 404 };
  if (child.id === parent.id) return { error: "Ein Ticket kann nicht selbst sein Problem-Ticket sein", status: 400 };
  if (child.customer_id !== parent.customer_id) return { error: "Problem-Ticket und Einzelfall müssen zum selben Kunden gehören", status: 400 };
  if (child.parent_id === parent.id) return { ok: true };
  if (parent.parent_id) return { error: `T-${parent.number} ist selbst ein Einzelfall und kann kein Problem-Ticket sein`, status: 400 };
  if (db.prepare("SELECT 1 FROM tickets WHERE deleted_at IS NULL AND parent_id = ? LIMIT 1").get(child.id)) {
    return { error: `T-${child.number} hat selbst Einzelfälle und kann kein Einzelfall werden`, status: 400 };
  }
  // Weg nach oben (Altbestand): käme der Einzelfall dort vor, entstünde ein Zyklus.
  const up = db.prepare("SELECT id, parent_id FROM tickets WHERE deleted_at IS NULL AND id = ?");
  let cur = parent;
  for (let depth = 0; cur && cur.parent_id && depth < 50; depth++) {
    if (cur.parent_id === child.id) return { error: "Das ergäbe einen Kreis aus Problem-Tickets", status: 400 };
    cur = up.get(cur.parent_id);
  }
  if (CLOSED.includes(parent.status)) return { error: `Das Problem-Ticket T-${parent.number} ist schon gelöst`, status: 409 };
  return { ok: true };
}

// Offene Problem-Tickets eines Kunden (Auswahl „Zu Problem hinzufügen“): Kategorie Problem oder
// schon mit Einzelfällen, selbst kein Einzelfall.
function problemChoices(db, customerId) {
  return db
    .prepare(
      `SELECT t.* FROM tickets t
        WHERE t.deleted_at IS NULL AND t.customer_id = ? AND t.parent_id IS NULL AND t.status NOT IN ('geloest', 'geschlossen')
          AND (COALESCE(t.category, '') = ? OR EXISTS (SELECT 1 FROM tickets k WHERE k.parent_id = t.id))
        ORDER BY t.updated_at DESC LIMIT 100`
    )
    .all(customerId, PROBLEM_CATEGORY);
}

// --- Attention ----------------------------------------------------------------------------------------

// „Wiederkehrende Störung bei <Kunde>“ für Muster ohne Problem-Ticket, deren letztes Vorkommen
// höchstens sieben Tage zurückliegt. dedupeKey mit Kalenderwoche: läuft das Muster weiter, sieht
// die Console jede Woche einen neuen Eintrag. ticketIds (Vorfälle) braucht server.js für die
// Sichtbarkeitsprüfung und nimmt sie vor der Antwort wieder heraus.
const ATTENTION_MAX_AGE = 7 * DAY;
function attentionItems(db, { now = Date.now(), baseUrl = "", scope } = {}) {
  const rows = db
    .prepare(
      `SELECT r.*, c.name AS customer_name, c.central_id AS customer_central_id FROM ticket_recurrences r JOIN customers c ON c.id = r.customer_id
        WHERE r.dismissed_at IS NULL AND r.problem_ticket_id IS NULL AND r.last_at >= ? AND ${activeCustomerSql("r.customer_id", scope)}
        ORDER BY r.last_at DESC LIMIT 50`
    )
    .all(now - ATTENTION_MAX_AGE);
  const week = isoWeek(now);
  return rows.map((r) => {
    const key = `tickets:wiederkehrend:${r.customer_central_id || `kunde-${r.customer_id}`}:${r.id}:${week}`;
    const query = `?id=${r.id}${r.customer_central_id ? `&customer=${encodeURIComponent(r.customer_central_id)}` : ""}`;
    const url = `${baseUrl}/#/wiederkehrend${query}`;
    return {
      id: key,
      dedupeKey: key,
      severity: "info",
      module: "tickets",
      customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
      object: { type: "recurrence", label: `${KIND_WORDS[r.kind] || r.kind}: ${r.title}`, url },
      problem: `Wiederkehrende Störung bei ${r.customer_name}`,
      since: new Date(r.first_at).toISOString(),
      impact: `${r.count}× in ${r.window_days} Tagen, noch kein Problem-Ticket`,
      owner: null,
      ownerName: null,
      action: { label: "Muster ansehen", url },
      ticketIds: parseIds(r.ticket_ids_json),
    };
  });
}

module.exports = {
  ALARM_WINDOW_DAYS, DESK_WINDOW_DAYS, MIN_COUNT, SIMILARITY_MIN, PROBLEM_CATEGORY, KINDS, KIND_WORDS, LIMITS,
  normalizeTitle, similarity, isoWeek, parseIds,
  detectAlarmPatterns, detectDeskPatterns, upsertPattern, runAll, checkTicket, checkAlarm,
  getRecurrence, recurrenceForTicket, listRecurrences, activeCount, viewRecurrence, problemWordOf,
  validateDismiss, dismiss, restore,
  childrenOf, checkParent, problemChoices,
  attentionItems,
};
