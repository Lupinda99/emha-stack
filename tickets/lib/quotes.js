"use strict";
// Angebote (Migration 42): Kunde, Ansprechpartner, Positionen, Gültig bis, Texte, Versionen,
// Annahme (Portal oder intern) und Übergang in Ticket/Material.
//
// Grundsätze
//   - Nummernkreis AN-JJJJ-#### je Jahr, lückenlos: die Nummer wird erst beim ERSTEN Versand vergeben,
//     in derselben Transaktion wie das Festschreiben (BEGIN IMMEDIATE). Ein Entwurf trägt bis dahin
//     einen internen Platzhalter (ENTWURF-<uuid>, nie sichtbar; Anzeige „Entwurf"), damit gelöschte
//     oder stornierte Entwürfe keine Lücken reißen. Versendete Angebote werden nie gelöscht — nur
//     storniert (GoBD). Entwürfe verlassener Kunden gehen beim endgültigen Löschen (purgeDraftsOf).
//   - Eine Version ist ab dem Versand unveränderlich (Trigger in der Migration). Eine Änderung danach
//     ist eine NEUE Version; die alten bleiben lesbar.
//   - Geld immer in Cent (ganze Zahlen). Menge in Tausendsteln, Rabatt und Steuersatz in Basispunkten.
//     Zeilenbeträge werden kaufmännisch auf Cent gerundet, die Steuer je Steuersatz aus der Netto-Summe.
//   - Alles, was Sie-Form braucht (Portal, Mail, PDF), steht in den Routen bzw. im PDF; diese Datei
//     enthält nur die Fachlogik und wirft nie für erwartbare Fehler ({ error, status }).
const crypto = require("crypto");
const VIS = require("./visibility");

const TZ = process.env.TICKETS_TZ || "Europe/Berlin";
const STATUSES = ["entwurf", "versendet", "angenommen", "abgelehnt", "abgelaufen", "storniert"];
const STATUS_WORDS = { entwurf: "Entwurf", versendet: "Versendet", angenommen: "Angenommen", abgelehnt: "Abgelehnt", abgelaufen: "Abgelaufen", storniert: "Storniert" };
const OPEN_STATUSES = ["entwurf", "versendet"];
const PROCUREMENT = ["offen", "bestellt", "geliefert"];
const PROCUREMENT_WORDS = { offen: "offen", bestellt: "bestellt", geliefert: "geliefert" };
// Dieselbe Einheitenpalette wie beim Material am Ticket (lib/validate.js), damit die Positionen
// nach der Annahme ohne Umrechnung als Material übernommen werden können.
const UNITS = ["Stk", "m", "h", "Pausch.", "kg", "l", "Pkg."];
const DEFAULT_TAX_BP = 1900;
const MAX_ITEMS = 200;
const MAX_UNIT_PRICE_CENTS = 100000000; // 1.000.000 €
const MAX_QUANTITY = 1000000;
const VALID_DAYS_DEFAULT = 30;
const SUBJECT_MAX = 200;
const TEXT_MAX = 4000;
const NAME_MAX = 200;
const DESCRIPTION_MAX = 1000;
const ARTICLE_MAX = 100;

const DEFAULT_INTRO = "vielen Dank für Ihre Anfrage. Gern unterbreiten wir Ihnen das folgende Angebot.";
const DEFAULT_CLOSING = "Wir freuen uns auf Ihre Rückmeldung. Bei Fragen stehen wir Ihnen jederzeit gern zur Verfügung.";

// ---------------------------------------------------------------------------------------------------
// Migration 42 (rein additiv). db.js ruft migrate() auf; angewendete Migrationen werden nie geändert.
// ---------------------------------------------------------------------------------------------------
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quote_counters (
      year INTEGER PRIMARY KEY,
      last INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      portal_ref TEXT NOT NULL UNIQUE,
      customer_ref INTEGER NOT NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf','versendet','angenommen','abgelehnt','abgelaufen','storniert')),
      current_version INTEGER NOT NULL DEFAULT 1,
      sent_version INTEGER,
      revision_from TEXT,
      demo INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT,
      sent_at INTEGER,
      sent_by TEXT,
      sent_to TEXT,
      decided_at INTEGER,
      decided_by TEXT,
      decided_channel TEXT,
      decided_ip TEXT,
      decided_contact TEXT,
      decided_version INTEGER,
      decided_note TEXT,
      accepted_optional_json TEXT NOT NULL DEFAULT '[]',
      order_ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      order_error TEXT,
      cancelled_at INTEGER,
      cancelled_by TEXT,
      cancel_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_quotes_customer ON quotes(customer_ref, status);
    CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_quotes_ticket ON quotes(ticket_id);
    CREATE TABLE IF NOT EXISTS quote_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      contact_central_id TEXT,
      contact_name TEXT,
      contact_email TEXT,
      intro_text TEXT NOT NULL DEFAULT '',
      closing_text TEXT NOT NULL DEFAULT '',
      valid_until TEXT,
      items_json TEXT NOT NULL DEFAULT '[]',
      company_json TEXT,
      content_sha256 TEXT,
      locked_at INTEGER,
      locked_by TEXT,
      created_at INTEGER NOT NULL,
      created_by TEXT,
      updated_at INTEGER NOT NULL,
      UNIQUE (quote_id, version)
    );
    CREATE TABLE IF NOT EXISTS quote_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      version INTEGER,
      kind TEXT NOT NULL,
      actor TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quote_events_quote ON quote_events(quote_id, id);
    CREATE TABLE IF NOT EXISTS quote_lines (
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      item_key TEXT NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      material_id INTEGER,
      ticket_id INTEGER,
      procurement TEXT NOT NULL DEFAULT 'offen' CHECK (procurement IN ('offen','bestellt','geliefert')),
      procurement_by TEXT,
      procurement_at INTEGER,
      PRIMARY KEY (quote_id, item_key)
    );
    CREATE TRIGGER IF NOT EXISTS quote_versions_locked_update BEFORE UPDATE ON quote_versions
      WHEN OLD.locked_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'Angebotsversion ist versendet und unveränderlich'); END;
    CREATE TRIGGER IF NOT EXISTS quote_versions_locked_delete BEFORE DELETE ON quote_versions
      WHEN OLD.locked_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'Angebotsversion ist versendet und unveränderlich'); END;
    CREATE TRIGGER IF NOT EXISTS quotes_number_fixed BEFORE UPDATE OF number ON quotes
      WHEN NEW.number <> OLD.number
      BEGIN SELECT RAISE(ABORT, 'Die Angebotsnummer ist unveränderlich'); END;
  `);
}

// Migration 45: Nummer erst beim ersten Versand. Der Platzhalter eines Entwurfs darf GENAU einmal
// durch eine echte Nummer ersetzt werden; eine vergebene Nummer bleibt unveränderlich.
const DRAFT_PREFIX = "ENTWURF-";
function migrate45(db) {
  db.exec(`
    DROP TRIGGER IF EXISTS quotes_number_fixed;
    CREATE TRIGGER quotes_number_fixed BEFORE UPDATE OF number ON quotes
      WHEN NEW.number <> OLD.number AND (OLD.number NOT LIKE '${DRAFT_PREFIX}%' OR NEW.number LIKE '${DRAFT_PREFIX}%')
      BEGIN SELECT RAISE(ABORT, 'Die Angebotsnummer ist unveränderlich'); END;
  `);
}

function hasNumber(row) {
  return !!(row && row.number && !String(row.number).startsWith(DRAFT_PREFIX));
}
// Sichtbare Nummer: die echte oder „Entwurf" (noch nie versendet).
function numberLabel(row) {
  return hasNumber(row) ? row.number : "Entwurf";
}
// Dateiname ohne vergebene Nummer: eindeutig über die interne ID.
function fileBase(row) {
  return hasNumber(row) ? row.number : `Angebotsentwurf-${row.id}`;
}

// ---------------------------------------------------------------------------------------------------
// Datum, Zahlen, Text
// ---------------------------------------------------------------------------------------------------
function dayIso(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}
function isIsoDay(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function fmtDay(iso) {
  return iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "";
}
function euro(cents) {
  return `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}
function qtyText(q) {
  return Number(q).toLocaleString("de-DE", { maximumFractionDigits: 3 });
}

// Kaufmännisch gerundetes a*b/d für nichtnegative ganze Zahlen; BigInt, weil Menge (Tausendstel) mal
// Preis (Cent) die 2^53 überschreiten kann.
function mulDivRound(a, b, d) {
  const den = BigInt(d);
  return Number((BigInt(a) * BigInt(b) * 2n + den) / (2n * den));
}

function lineAmounts(item) {
  const qtyMilli = Math.round(Number(item.quantity) * 1000);
  const grossCents = mulDivRound(qtyMilli, item.unitPriceCents || 0, 1000);
  const discountCents = mulDivRound(grossCents, item.discountBp || 0, 10000);
  return { qtyMilli, grossCents, discountCents, netCents: grossCents - discountCents };
}

// selected: Schlüssel der optionalen Positionen, die der Kunde mitnimmt (Annahme). Optionale
// Positionen ohne Auswahl zählen nicht zur Summe; ihr Netto steht separat in optionalNetCents.
function computeTotals(items, { selected = null } = {}) {
  const chosen = selected instanceof Set ? selected : new Set(selected || []);
  const byRate = new Map();
  const lines = [];
  let optionalNetCents = 0;
  for (const item of items) {
    const a = lineAmounts(item);
    const included = !item.optional || chosen.has(item.key);
    lines.push({ key: item.key, lineGrossCents: a.grossCents, discountCents: a.discountCents, lineNetCents: a.netCents, optional: !!item.optional, included });
    if (included) byRate.set(item.taxRateBp, (byRate.get(item.taxRateBp) || 0) + a.netCents);
    else optionalNetCents += a.netCents;
  }
  const taxLines = [...byRate.entries()].sort((x, y) => x[0] - y[0]).map(([rateBp, netCents]) => ({ rateBp, netCents, taxCents: mulDivRound(netCents, rateBp, 10000) }));
  const netCents = taxLines.reduce((s, t) => s + t.netCents, 0);
  const taxCents = taxLines.reduce((s, t) => s + t.taxCents, 0);
  return { lines, taxLines, netCents, taxCents, grossCents: netCents + taxCents, optionalNetCents };
}

function cleanText(value, max, { multiline = false } = {}) {
  if (value == null) return "";
  let s = String(value).replace(/\r\n?/g, "\n");
  s = multiline ? s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "") : s.replace(/[\u0000-\u001f\u007f]/g, " ");
  return s.trim().slice(0, max + 1);
}

// ---------------------------------------------------------------------------------------------------
// Prüfschritte (eigener, ablehnender Schritt vor dem Speichern)
// ---------------------------------------------------------------------------------------------------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY_RE = /^[A-Za-z0-9_-]{6,40}$/;

function validateItems(list) {
  if (!Array.isArray(list)) return { error: "Positionen müssen eine Liste sein" };
  if (list.length > MAX_ITEMS) return { error: `Höchstens ${MAX_ITEMS} Positionen` };
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i] && typeof list[i] === "object" ? list[i] : {};
    const where = `Position ${i + 1}`;
    const name = cleanText(raw.name, NAME_MAX);
    if (!name) return { error: `${where}: Bezeichnung erforderlich` };
    if (name.length > NAME_MAX) return { error: `${where}: Bezeichnung höchstens ${NAME_MAX} Zeichen` };
    const description = cleanText(raw.description, DESCRIPTION_MAX, { multiline: true });
    if (description.length > DESCRIPTION_MAX) return { error: `${where}: Beschreibung höchstens ${DESCRIPTION_MAX} Zeichen` };
    const articleNo = cleanText(raw.articleNo, ARTICLE_MAX) || null;
    if (articleNo && articleNo.length > ARTICLE_MAX) return { error: `${where}: Artikelnummer höchstens ${ARTICLE_MAX} Zeichen` };
    const qn = Number(raw.quantity);
    if (raw.quantity == null || raw.quantity === "" || !Number.isFinite(qn) || qn <= 0) return { error: `${where}: Menge muss größer als 0 sein` };
    const quantity = Math.round(qn * 1000) / 1000;
    if (Math.abs(quantity - qn) > 1e-9) return { error: `${where}: Menge höchstens 3 Nachkommastellen` };
    if (quantity > MAX_QUANTITY) return { error: `${where}: Menge ist zu groß` };
    const unit = raw.unit == null || raw.unit === "" ? "Stk" : String(raw.unit).trim();
    if (!UNITS.includes(unit)) return { error: `${where}: Einheit muss eine von ${UNITS.join(", ")} sein` };
    const price = raw.unitPriceCents;
    if (price == null || price === "" || !Number.isInteger(Number(price)) || Number(price) < 0 || Number(price) > MAX_UNIT_PRICE_CENTS) {
      return { error: `${where}: Einzelpreis muss zwischen 0 und 1.000.000 € liegen` };
    }
    const discountBp = raw.discountBp == null || raw.discountBp === "" ? 0 : Number(raw.discountBp);
    if (!Number.isInteger(discountBp) || discountBp < 0 || discountBp > 10000) return { error: `${where}: Rabatt muss zwischen 0 und 100 % liegen` };
    const taxRateBp = raw.taxRateBp == null || raw.taxRateBp === "" ? DEFAULT_TAX_BP : Number(raw.taxRateBp);
    if (!Number.isInteger(taxRateBp) || taxRateBp < 0 || taxRateBp > 3000) return { error: `${where}: Steuersatz muss zwischen 0 und 30 % liegen` };
    let key = typeof raw.key === "string" && KEY_RE.test(raw.key) ? raw.key : crypto.randomUUID();
    if (seen.has(key)) return { error: `${where}: Schlüssel doppelt vergeben` };
    seen.add(key);
    out.push({
      key, kind: articleNo ? "artikel" : "frei", articleNo, name, description, quantity, unit,
      unitPriceCents: Number(price), discountBp, taxRateBp, optional: raw.optional === true || raw.optional === 1,
    });
  }
  return { value: out };
}

// Nur die im Rumpf enthaltenen Felder werden geprüft und zurückgegeben (Teil-Änderung beim Autosave).
function validateHeader(body, { forCreate = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const has = (k) => b[k] !== undefined;
  const v = {};
  if (has("subject") || forCreate) {
    const subject = cleanText(b.subject, SUBJECT_MAX);
    if (subject.length > SUBJECT_MAX) return { error: `Betreff höchstens ${SUBJECT_MAX} Zeichen` };
    v.subject = subject;
  }
  if (has("contactCentralId")) {
    const id = cleanText(b.contactCentralId, 64);
    if (id.length > 64) return { error: "Ansprechpartner-Kennung zu lang" };
    v.contactCentralId = id || null;
  }
  if (has("contactName")) {
    const n = cleanText(b.contactName, NAME_MAX);
    if (n.length > NAME_MAX) return { error: `Name des Ansprechpartners höchstens ${NAME_MAX} Zeichen` };
    v.contactName = n || null;
  }
  if (has("contactEmail")) {
    const e = cleanText(b.contactEmail, 254);
    if (e && (e.length > 254 || !EMAIL_RE.test(e))) return { error: "Bitte eine gültige E-Mail-Adresse angeben" };
    v.contactEmail = e || null;
  }
  for (const [key, label] of [["introText", "Einleitung"], ["closingText", "Schlusstext"]]) {
    if (has(key)) {
      const t = cleanText(b[key], TEXT_MAX, { multiline: true });
      if (t.length > TEXT_MAX) return { error: `${label} höchstens ${TEXT_MAX} Zeichen` };
      v[key] = t;
    }
  }
  if (has("validUntil")) {
    if (b.validUntil === null || b.validUntil === "") v.validUntil = null;
    else if (!isIsoDay(b.validUntil)) return { error: "Gültig bis muss ein Datum (JJJJ-MM-TT) sein" };
    else v.validUntil = b.validUntil;
  }
  return { value: v };
}

// Fachliche Bedingungen für den Versand (zusätzlich zur Formprüfung oben).
function sendProblems(version, items, { today = dayIso() } = {}) {
  const problems = [];
  if (!version.subject) problems.push("Betreff fehlt");
  if (!items.some((i) => !i.optional)) problems.push("Mindestens eine Position ohne „optional“ ist nötig");
  if (!version.valid_until) problems.push("„Gültig bis“ fehlt");
  else if (version.valid_until < today) problems.push("„Gültig bis“ liegt in der Vergangenheit");
  return problems;
}

// ---------------------------------------------------------------------------------------------------
// Lesen
// ---------------------------------------------------------------------------------------------------
const q1 = (db, sql, ...args) => db.prepare(sql).get(...args);

function parseItems(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function parseJsonObject(json) {
  try {
    const v = JSON.parse(json || "null");
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function getQuote(db, id) {
  return q1(db, "SELECT * FROM quotes WHERE id = ?", Number(id) || 0) || null;
}
function getVersion(db, quoteId, version) {
  return q1(db, "SELECT * FROM quote_versions WHERE quote_id = ? AND version = ?", quoteId, version) || null;
}

function itemsOut(items, totals) {
  const byKey = new Map(totals.lines.map((l) => [l.key, l]));
  return items.map((it, i) => ({ ...it, position: i + 1, ...(byKey.get(it.key) || {}) }));
}

function versionOut(row, { selected = null } = {}) {
  const items = parseItems(row.items_json);
  const totals = computeTotals(items, { selected });
  return {
    version: row.version,
    locked: row.locked_at != null,
    lockedAt: row.locked_at,
    lockedBy: row.locked_by,
    subject: row.subject,
    contactCentralId: row.contact_central_id,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    introText: row.intro_text,
    closingText: row.closing_text,
    validUntil: row.valid_until,
    contentSha256: row.content_sha256,
    createdAt: row.created_at,
    items: itemsOut(items, totals),
    totals: { netCents: totals.netCents, taxCents: totals.taxCents, grossCents: totals.grossCents, taxLines: totals.taxLines, optionalNetCents: totals.optionalNetCents },
  };
}

function statusOf(row, today) {
  return row.status === "versendet" && row.valid_until && row.valid_until < today ? "abgelaufen" : row.status;
}

function eventsOf(db, quoteId, limit = 200) {
  return db.prepare("SELECT * FROM quote_events WHERE quote_id = ? ORDER BY id DESC LIMIT ?").all(quoteId, limit).map((e) => ({
    id: e.id, version: e.version, kind: e.kind, actor: e.actor, createdAt: e.created_at, payload: parseJsonObject(e.payload_json) || {},
  }));
}

function addQuoteEvent(db, quoteId, version, kind, actor, payload, now) {
  db.prepare("INSERT INTO quote_events (quote_id, version, kind, actor, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(quoteId, version == null ? null : version, kind, actor || null, JSON.stringify(payload || {}), now);
}

// Vollständige Sicht für die Akte. `version` wählt eine ältere Version zum Ansehen.
function quoteOut(db, row, { names = new Map(), customerName = () => "", version = null, now = Date.now() } = {}) {
  const today = dayIso(now);
  const wanted = version != null ? Number(version) : row.current_version;
  const vrow = getVersion(db, row.id, wanted) || getVersion(db, row.id, row.current_version);
  const selected = new Set(parseItems(row.accepted_optional_json));
  const shown = versionOut(vrow, { selected: row.status === "angenommen" && row.decided_version === vrow.version ? selected : null });
  const versions = db.prepare("SELECT version, locked_at, locked_by, valid_until, items_json, created_at FROM quote_versions WHERE quote_id = ? ORDER BY version DESC").all(row.id)
    .map((v) => ({ version: v.version, locked: v.locked_at != null, lockedAt: v.locked_at, lockedBy: v.locked_by, validUntil: v.valid_until, createdAt: v.created_at, grossCents: computeTotals(parseItems(v.items_json)).grossCents }));
  const sent = row.sent_version != null ? getVersion(db, row.id, row.sent_version) : null;
  const lines = db.prepare("SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY position").all(row.id).map((l) => ({
    itemKey: l.item_key, position: l.position, name: l.name, materialId: l.material_id, ticketId: l.ticket_id, procurement: l.procurement, procurementWord: PROCUREMENT_WORDS[l.procurement], procurementBy: l.procurement_by, procurementAt: l.procurement_at,
  }));
  const decided = row.decided_at ? {
    at: row.decided_at, by: row.decided_by, channel: row.decided_channel, ip: row.decided_ip, contact: row.decided_contact, version: row.decided_version, note: row.decided_note, optionalKeys: parseItems(row.accepted_optional_json),
  } : null;
  return {
    id: row.id,
    number: hasNumber(row) ? row.number : null,
    label: numberLabel(row),
    status: statusOf({ ...row, valid_until: sent ? sent.valid_until : null }, today),
    statusWord: STATUS_WORDS[statusOf({ ...row, valid_until: sent ? sent.valid_until : null }, today)],
    customerId: row.customer_ref,
    customerName: customerName(row.customer_ref),
    ticketId: row.ticket_id,
    currentVersion: row.current_version,
    sentVersion: row.sent_version,
    revisionFrom: row.revision_from,
    createdBy: row.created_by,
    createdByName: row.created_by ? names.get(row.created_by) || row.created_by : "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
    sentBy: row.sent_by,
    sentTo: row.sent_to,
    decided,
    orderTicketId: row.order_ticket_id,
    orderError: row.order_error,
    cancelled: row.cancelled_at ? { at: row.cancelled_at, by: row.cancelled_by, reason: row.cancel_reason } : null,
    demo: !!row.demo,
    editable: row.status === "entwurf" && !shown.locked,
    version: shown,
    versions,
    lines,
    events: eventsOf(db, row.id),
  };
}

// Listenzeile: ohne Positionen, aber mit Summe der aktuellen Version.
// scope: Kundenkreis (Pflicht; req.scope).
function listQuotes(db, { status = "", customerId = null, ticketId = null, q = "", limit = 200, offset = 0, scope, customerName = () => "", now = Date.now() } = {}) {
  const today = dayIso(now);
  const where = [];
  const args = [];
  where.push(VIS.activeCustomerSql("q.customer_ref", scope));
  if (customerId) { where.push("q.customer_ref = ?"); args.push(Number(customerId)); }
  if (ticketId) { where.push("(q.ticket_id = ? OR q.order_ticket_id = ?)"); args.push(Number(ticketId), Number(ticketId)); }
  const term = String(q || "").trim();
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(`((q.number NOT LIKE '${DRAFT_PREFIX}%' AND q.number LIKE ? ESCAPE '\\') OR v.subject LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM customers c WHERE c.id = q.customer_ref AND c.name LIKE ? ESCAPE '\\'))`);
    args.push(like, like, like);
  }
  const base = `FROM quotes q JOIN quote_versions v ON v.quote_id = q.id AND v.version = q.current_version LEFT JOIN quote_versions sv ON sv.quote_id = q.id AND sv.version = q.sent_version${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  const rows = db.prepare(`SELECT q.*, v.subject AS v_subject, v.valid_until AS v_valid_until, v.items_json AS v_items, v.contact_name AS v_contact_name, sv.valid_until AS sent_valid_until ${base} ORDER BY q.created_at DESC, q.id DESC LIMIT 2000`).all(...args);
  const counts = { alle: 0, offen: 0 };
  for (const s of STATUSES) counts[s] = 0;
  const out = [];
  for (const r of rows) {
    const st = statusOf({ status: r.status, valid_until: r.sent_valid_until }, today);
    counts.alle += 1;
    counts[st] += 1;
    if (OPEN_STATUSES.includes(st)) counts.offen += 1;
    const matches = !status || status === "alle" || status === st || (status === "offen" && OPEN_STATUSES.includes(st));
    if (!matches) continue;
    const totals = computeTotals(parseItems(r.v_items), st === "angenommen" ? { selected: new Set(parseItems(r.accepted_optional_json)) } : {});
    out.push({
      id: r.id, number: hasNumber(r) ? r.number : null, label: numberLabel(r), status: st, statusWord: STATUS_WORDS[st], customerId: r.customer_ref, customerName: customerName(r.customer_ref),
      subject: r.v_subject, contactName: r.v_contact_name, validUntil: r.v_valid_until, currentVersion: r.current_version, sentVersion: r.sent_version,
      sentAt: r.sent_at, decidedAt: r.decided_at, createdAt: r.created_at, ticketId: r.ticket_id, orderTicketId: r.order_ticket_id, demo: !!r.demo,
      grossCents: totals.grossCents,
      netCents: totals.netCents,
    });
  }
  return { quotes: out.slice(Number(offset) || 0, (Number(offset) || 0) + Math.min(Number(limit) || 200, 500)), counts, total: out.length };
}

// ---------------------------------------------------------------------------------------------------
// Schreiben
// ---------------------------------------------------------------------------------------------------
function nextNumber(db, year) {
  db.prepare("INSERT INTO quote_counters (year, last) VALUES (?, 1) ON CONFLICT(year) DO UPDATE SET last = last + 1").run(year);
  const n = q1(db, "SELECT last FROM quote_counters WHERE year = ?", year).last;
  return `AN-${year}-${String(n).padStart(4, "0")}`;
}

// header: Ergebnis von validateHeader(forCreate); items: Ergebnis von validateItems.
// Ein Entwurf bekommt noch KEINE Nummer (siehe Kopf): nur den internen Platzhalter.
function createQuote(db, { customerId, ticketId = null, header = {}, items = [], actor = null, now = Date.now(), demo = false }) {
  const tx = db.transaction(() => {
    const number = `${DRAFT_PREFIX}${crypto.randomUUID()}`;
    const info = db.prepare(
      `INSERT INTO quotes (number, portal_ref, customer_ref, ticket_id, status, current_version, demo, created_by, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 'entwurf', 1, ?, ?, ?, ?, ?)`
    ).run(number, crypto.randomBytes(12).toString("base64url"), customerId, ticketId, demo ? 1 : 0, actor, now, now, actor);
    const id = Number(info.lastInsertRowid);
    db.prepare(
      `INSERT INTO quote_versions (quote_id, version, subject, contact_central_id, contact_name, contact_email, intro_text, closing_text, valid_until, items_json, created_at, created_by, updated_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, header.subject || "", header.contactCentralId || null, header.contactName || null, header.contactEmail || null,
      header.introText !== undefined ? header.introText : DEFAULT_INTRO, header.closingText !== undefined ? header.closingText : DEFAULT_CLOSING,
      header.validUntil !== undefined ? header.validUntil : addDays(dayIso(now), VALID_DAYS_DEFAULT), JSON.stringify(items), now, actor, now
    );
    addQuoteEvent(db, id, 1, "erstellt", actor, { ticketId }, now);
    return id;
  });
  return tx.immediate();
}

function updateDraft(db, id, { header = {}, items = null, actor = null, now = Date.now() }) {
  const quote = getQuote(db, id);
  if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
  if (quote.status !== "entwurf") return { error: "Nur Entwürfe lassen sich ändern. Für eine Änderung nach dem Versand bitte eine neue Version anlegen.", status: 409 };
  const ver = getVersion(db, id, quote.current_version);
  if (!ver || ver.locked_at != null) return { error: "Diese Version ist festgeschrieben. Bitte eine neue Version anlegen.", status: 409 };
  const cols = { subject: "subject", contactCentralId: "contact_central_id", contactName: "contact_name", contactEmail: "contact_email", introText: "intro_text", closingText: "closing_text", validUntil: "valid_until" };
  const sets = [];
  const args = [];
  for (const [k, col] of Object.entries(cols)) if (header[k] !== undefined) { sets.push(`${col} = ?`); args.push(header[k]); }
  if (items) { sets.push("items_json = ?"); args.push(JSON.stringify(items)); }
  db.transaction(() => {
    if (sets.length) db.prepare(`UPDATE quote_versions SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now, ver.id);
    db.prepare("UPDATE quotes SET updated_at = ?, updated_by = ? WHERE id = ?").run(now, actor, id);
  })();
  return { ok: true };
}

// Neue Version aus der zuletzt versendeten. Das Angebot geht zurück auf „Entwurf" und ist im Portal
// nicht mehr zu sehen, bis die neue Version verschickt wird.
function newVersion(db, id, { actor = null, now = Date.now() } = {}) {
  const tx = db.transaction(() => {
    const quote = getQuote(db, id);
    if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
    if (!["versendet", "abgelehnt", "abgelaufen"].includes(quote.status)) {
      return { error: quote.status === "entwurf" ? "Es gibt schon einen Entwurf für die nächste Version." : "Dieses Angebot lässt sich nicht mehr ändern.", status: 409 };
    }
    const cur = getVersion(db, id, quote.current_version);
    if (!cur || cur.locked_at == null) return { error: "Es gibt schon einen Entwurf für die nächste Version.", status: 409 };
    const version = quote.current_version + 1;
    db.prepare(
      `INSERT INTO quote_versions (quote_id, version, subject, contact_central_id, contact_name, contact_email, intro_text, closing_text, valid_until, items_json, created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, version, cur.subject, cur.contact_central_id, cur.contact_name, cur.contact_email, cur.intro_text, cur.closing_text,
      cur.valid_until && cur.valid_until >= dayIso(now) ? cur.valid_until : addDays(dayIso(now), VALID_DAYS_DEFAULT), cur.items_json, now, actor, now);
    db.prepare("UPDATE quotes SET status = 'entwurf', current_version = ?, revision_from = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(version, quote.status, now, actor, id);
    addQuoteEvent(db, id, version, "neue_version", actor, { von: quote.status, version }, now);
    return { ok: true, version };
  });
  return tx.immediate();
}

// Verwirft eine angefangene Überarbeitung und stellt den Stand davor wieder her.
function discardRevision(db, id, { actor = null, now = Date.now() } = {}) {
  const tx = db.transaction(() => {
    const quote = getQuote(db, id);
    if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
    const cur = getVersion(db, id, quote.current_version);
    if (quote.status !== "entwurf" || quote.current_version < 2 || !cur || cur.locked_at != null || !quote.revision_from) {
      return { error: "Es gibt keine Überarbeitung zum Verwerfen.", status: 409 };
    }
    db.prepare("DELETE FROM quote_versions WHERE id = ?").run(cur.id);
    db.prepare("UPDATE quotes SET status = ?, current_version = ?, revision_from = NULL, updated_at = ?, updated_by = ? WHERE id = ?").run(quote.revision_from, quote.current_version - 1, now, actor, id);
    addQuoteEvent(db, id, quote.current_version, "ueberarbeitung_verworfen", actor, { version: quote.current_version }, now);
    return { ok: true, status: quote.revision_from };
  });
  return tx.immediate();
}

function contentHash(ver, company) {
  const canon = JSON.stringify({ subject: ver.subject, contact: [ver.contact_central_id, ver.contact_name, ver.contact_email], intro: ver.intro_text, closing: ver.closing_text, validUntil: ver.valid_until, items: parseItems(ver.items_json), company: company || null });
  return crypto.createHash("sha256").update(canon).digest("hex");
}

// Festschreiben + „versendet". Ab hier ist die Version unveränderlich (Trigger). `company` ist der
// Firmenstand zum Versand, damit das PDF später identisch entsteht.
function lockAndMarkSent(db, id, { actor = null, to = null, company = null, now = Date.now() } = {}) {
  const tx = db.transaction(() => {
    const quote = getQuote(db, id);
    if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
    if (quote.status !== "entwurf") return { error: "Dieses Angebot ist schon versendet.", status: 409 };
    const ver = getVersion(db, id, quote.current_version);
    if (!ver || ver.locked_at != null) return { error: "Diese Version ist schon festgeschrieben.", status: 409 };
    const items = parseItems(ver.items_json);
    const problems = sendProblems(ver, items, { today: dayIso(now) });
    if (problems.length) return { error: `Das Angebot ist noch nicht versandfertig: ${problems.join("; ")}.`, status: 400, problems };
    const sha = contentHash(ver, company);
    // Erster Versand: jetzt erst die Nummer ziehen (gleiche Transaktion → lückenlos auch parallel).
    let number = quote.number;
    if (!hasNumber(quote)) {
      number = nextNumber(db, Number(dayIso(now).slice(0, 4)));
      db.prepare("UPDATE quotes SET number = ? WHERE id = ?").run(number, id);
      addQuoteEvent(db, id, ver.version, "nummer", actor, { number }, now);
    }
    db.prepare("UPDATE quote_versions SET locked_at = ?, locked_by = ?, company_json = ?, content_sha256 = ?, updated_at = ? WHERE id = ?")
      .run(now, actor, company ? JSON.stringify(company) : null, sha, now, ver.id);
    db.prepare(
      `UPDATE quotes SET status = 'versendet', sent_version = ?, revision_from = NULL, sent_at = ?, sent_by = ?, sent_to = ?, updated_at = ?, updated_by = ?,
         decided_at = NULL, decided_by = NULL, decided_channel = NULL, decided_ip = NULL, decided_contact = NULL, decided_version = NULL, decided_note = NULL, accepted_optional_json = '[]'
       WHERE id = ?`
    ).run(ver.version, now, actor, to, now, actor, id);
    addQuoteEvent(db, id, ver.version, "festgeschrieben", actor, { sha256: sha }, now);
    return { ok: true, version: ver.version, sha256: sha, number };
  });
  return tx.immediate();
}

function cancelQuote(db, id, { reason = "", actor = null, now = Date.now() } = {}) {
  const why = cleanText(reason, 500, { multiline: true });
  if (why.length > 500) return { error: "Der Grund darf höchstens 500 Zeichen lang sein.", status: 400 };
  const tx = db.transaction(() => {
    const quote = getQuote(db, id);
    if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
    if (["angenommen", "storniert"].includes(quote.status)) return { error: quote.status === "angenommen" ? "Ein angenommenes Angebot lässt sich nicht stornieren. Bitte den Auftrag am Ticket anpassen." : "Dieses Angebot ist schon storniert.", status: 409 };
    db.prepare("UPDATE quotes SET status = 'storniert', revision_from = NULL, cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(now, actor, why || null, now, actor, id);
    addQuoteEvent(db, id, quote.current_version, "storniert", actor, { grund: why || null }, now);
    return { ok: true };
  });
  return tx.immediate();
}

// Annahme/Ablehnung. channel 'portal' (Kunde) oder 'intern' (Mitarbeiter trägt sie nach). Der Portal-
// Weg ist strenger: nur „versendet" und nicht abgelaufen. Intern darf auch ein abgelaufenes Angebot
// noch angenommen werden (der Kunde hat sich telefonisch gemeldet).
function decide(db, id, { action, channel, name, contactId = null, ip = null, note = "", optionalKeys = [], version = null, actor = null, now = Date.now() }) {
  if (action !== "annehmen" && action !== "ablehnen") return { error: "Unbekannte Aktion.", status: 400 };
  const who = cleanText(name, NAME_MAX);
  if (!who) return { error: "Bitte den Namen angeben.", status: 400 };
  if (who.length > NAME_MAX) return { error: "Der Name ist zu lang.", status: 400 };
  const why = cleanText(note, 1000, { multiline: true });
  if (why.length > 1000) return { error: "Die Anmerkung darf höchstens 1000 Zeichen lang sein.", status: 400 };
  const tx = db.transaction(() => {
    const quote = getQuote(db, id);
    if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
    const sent = quote.sent_version != null ? getVersion(db, id, quote.sent_version) : null;
    const today = dayIso(now);
    const expired = !!(sent && sent.valid_until && sent.valid_until < today);
    const allowed = channel === "portal" ? quote.status === "versendet" && !expired : (quote.status === "versendet" || quote.status === "abgelaufen");
    if (!sent || !allowed) {
      const msg = quote.status === "angenommen" ? "Dieses Angebot wurde bereits angenommen."
        : quote.status === "abgelehnt" ? "Dieses Angebot wurde bereits abgelehnt."
        : quote.status === "storniert" ? "Dieses Angebot wurde zurückgezogen."
        : quote.status === "abgelaufen" || expired ? "Dieses Angebot ist abgelaufen."
        : "Dieses Angebot lässt sich gerade nicht beantworten.";
      return { error: msg, status: 409 };
    }
    if (version != null && Number(version) !== sent.version) return { error: "Das Angebot wurde inzwischen geändert. Bitte die Seite neu laden.", status: 409 };
    const items = parseItems(sent.items_json);
    const optionalKeysAll = new Set(items.filter((i) => i.optional).map((i) => i.key));
    const chosen = [...new Set(Array.isArray(optionalKeys) ? optionalKeys.map(String) : [])];
    if (chosen.some((k) => !optionalKeysAll.has(k))) return { error: "Unbekannte optionale Position.", status: 400 };
    const accepted = action === "annehmen";
    const totals = computeTotals(items, { selected: new Set(accepted ? chosen : []) });
    db.prepare(
      `UPDATE quotes SET status = ?, decided_at = ?, decided_by = ?, decided_channel = ?, decided_ip = ?, decided_contact = ?, decided_version = ?, decided_note = ?,
         accepted_optional_json = ?, updated_at = ?, updated_by = ? WHERE id = ?`
    ).run(accepted ? "angenommen" : "abgelehnt", now, who, channel, ip ? String(ip).slice(0, 64) : null, contactId, sent.version, why || null, JSON.stringify(accepted ? chosen : []), now, actor, id);
    addQuoteEvent(db, id, sent.version, accepted ? "angenommen" : "abgelehnt", actor, { name: who, channel, ip: ip || null, contactId, note: why || null, optional: accepted ? chosen : [], grossCents: totals.grossCents }, now);
    return { ok: true, status: accepted ? "angenommen" : "abgelehnt", version: sent.version };
  });
  return tx.immediate();
}

// Sendet ausgelaufene Angebote in „abgelaufen". Billig genug für jeden Lese-Aufruf.
function expireDue(db, now = Date.now()) {
  const today = dayIso(now);
  const rows = db.prepare(
    `SELECT q.id, q.sent_version FROM quotes q JOIN quote_versions v ON v.quote_id = q.id AND v.version = q.sent_version
      WHERE q.status = 'versendet' AND v.valid_until IS NOT NULL AND v.valid_until < ?`
  ).all(today);
  if (!rows.length) return 0;
  db.transaction(() => {
    for (const r of rows) {
      db.prepare("UPDATE quotes SET status = 'abgelaufen', updated_at = ? WHERE id = ? AND status = 'versendet'").run(now, r.id);
      addQuoteEvent(db, r.id, r.sent_version, "abgelaufen", null, {}, now);
    }
  })();
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------
// Annahme → Auftrag (Ticket + Material, noch nicht abgerechnet)
// ---------------------------------------------------------------------------------------------------
// Ein Rabatt lässt sich am Material nicht ausdrücken (nur Menge × Einzelpreis): die Position wird
// dann als eine Pauschale zum Netto-Zeilenbetrag übernommen, damit die Abrechnung auf den Cent stimmt.
function materialFor(item, amounts, quote) {
  const note = `Angebot ${quote.number}${item.description ? `: ${item.description}` : ""}`.slice(0, 2000);
  if (!item.discountBp) {
    return { name: item.name.slice(0, 200), articleNo: item.articleNo, quantity: item.quantity, unit: item.unit, unitPriceCents: item.unitPriceCents, serialNo: null, note, usedOn: null };
  }
  const name = `${item.name} (${qtyText(item.quantity)} ${item.unit} à ${euro(item.unitPriceCents)}, ${(item.discountBp / 100).toLocaleString("de-DE")} % Rabatt)`.slice(0, 200);
  return { name, articleNo: item.articleNo, quantity: 1, unit: "Pausch.", unitPriceCents: amounts.netCents, serialNo: null, note, usedOn: null };
}

function orderDescription(quote, ver, items, decided) {
  const lines = items.map((i) => `- ${qtyText(i.quantity)} ${i.unit} ${i.name}${i.articleNo ? ` (Art.-Nr. ${i.articleNo})` : ""}`);
  return [
    `Auftrag aus Angebot ${quote.number} (Version ${ver.version}): ${ver.subject}`,
    `Angenommen am ${fmtDay(dayIso(decided.at))} von ${decided.by}${decided.channel === "portal" ? " (Kundenportal)" : " (intern eingetragen)"}.`,
    "",
    "Positionen:",
    ...lines,
    "",
    "Die Positionen sind als Material am Ticket erfasst und noch nicht abgerechnet.",
  ].join("\n").slice(0, 19000);
}

// Idempotent: ein zweiter Aufruf legt nichts doppelt an. `createTicket`/`insertMaterial` kommen aus
// server.js (dieselben Wege wie in der Oberfläche). Bei einem Fehler bleibt das Angebot angenommen;
// der Grund steht in order_error und „Auftrag anlegen" wiederholt den Schritt.
function createOrder(db, id, { createTicket, insertMaterial, addEvent = () => {}, now = Date.now() } = {}) {
  const quote = getQuote(db, id);
  if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
  if (quote.status !== "angenommen") return { error: "Nur angenommene Angebote lassen sich in einen Auftrag überführen.", status: 409 };
  if (quote.order_ticket_id && db.prepare("SELECT 1 FROM quote_lines WHERE quote_id = ?").get(id)) return { ok: true, ticketId: quote.order_ticket_id, created: false, already: true };
  const ver = getVersion(db, id, quote.decided_version);
  const items = parseItems(ver.items_json);
  const selected = new Set(parseItems(quote.accepted_optional_json));
  const included = items.filter((i) => !i.optional || selected.has(i.key));
  const decided = { at: quote.decided_at, by: quote.decided_by, channel: quote.decided_channel };
  try {
    const result = db.transaction(() => {
      // Ticket: das Ursprungsticket, solange es offen ist und zum selben Kunden gehört; sonst ein neues.
      let ticket = quote.ticket_id ? db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(quote.ticket_id) : null;
      if (ticket && (ticket.customer_id !== quote.customer_ref || ["geloest", "geschlossen"].includes(ticket.status))) ticket = null;
      let created = false;
      if (!ticket) {
        const r = createTicket({
          value: {
            customerId: quote.customer_ref, title: `Auftrag ${quote.number}: ${ver.subject}`.slice(0, 200), description: orderDescription(quote, ver, included, decided),
            priority: "normal", category: null, assignee: quote.created_by || null, teamId: null, dueAt: null, contractId: null, templateId: null,
            reporterName: ver.contact_name || null, reporterEmail: ver.contact_email || null, contactCentralId: ver.contact_central_id || null, skipAi: true,
          },
          source: "intern", actor: null, now,
        });
        if (r.error) throw new Error(r.error);
        ticket = r.ticket;
        created = true;
      }
      const insertLine = db.prepare("INSERT INTO quote_lines (quote_id, item_key, position, name, material_id, ticket_id) VALUES (?, ?, ?, ?, ?, ?)");
      let position = 0;
      for (const item of items) {
        position += 1;
        if (!included.includes(item)) continue;
        const material = materialFor(item, lineAmounts(item), quote);
        const materialId = insertMaterial(ticket, material, { actor: quote.created_by || null, now });
        insertLine.run(id, item.key, position, item.name, Number(materialId), ticket.id);
      }
      db.prepare("UPDATE quotes SET order_ticket_id = ?, order_error = NULL WHERE id = ?").run(ticket.id, id);
      addQuoteEvent(db, id, ver.version, "auftrag", null, { ticketId: ticket.id, created, positionen: included.length }, now);
      addEvent(ticket.id, null, "quote_order", { text: `Angebot ${quote.number} angenommen: ${included.length} Position(en) als Material übernommen (noch nicht abgerechnet)`, quote: quote.number }, now);
      return { ticketId: ticket.id, created, ticket };
    })();
    return { ok: true, ticketId: result.ticketId, created: result.created, ticket: result.ticket };
  } catch (err) {
    db.prepare("UPDATE quotes SET order_error = ? WHERE id = ?").run(String((err && err.message) || err).slice(0, 500), id);
    return { error: `Der Auftrag konnte nicht angelegt werden: ${(err && err.message) || err}`, status: 500 };
  }
}

function setProcurement(db, id, { itemKey, status, actor = null, now = Date.now() }) {
  if (!PROCUREMENT.includes(status)) return { error: "Beschaffungsstatus muss offen, bestellt oder geliefert sein.", status: 400 };
  const quote = getQuote(db, id);
  if (!quote) return { error: "Angebot nicht gefunden", status: 404 };
  if (quote.status !== "angenommen") return { error: "Die Beschaffung lässt sich nur bei angenommenen Angeboten führen.", status: 409 };
  const line = db.prepare("SELECT * FROM quote_lines WHERE quote_id = ? AND item_key = ?").get(id, String(itemKey || ""));
  if (!line) return { error: "Position nicht gefunden (ist der Auftrag schon angelegt?).", status: 404 };
  db.transaction(() => {
    db.prepare("UPDATE quote_lines SET procurement = ?, procurement_by = ?, procurement_at = ? WHERE quote_id = ? AND item_key = ?").run(status, actor, now, id, line.item_key);
    addQuoteEvent(db, id, quote.decided_version, "beschaffung", actor, { position: line.position, name: line.name, von: line.procurement, nach: status }, now);
  })();
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------
// Portal (Sicht des Kunden). Nur was schon einmal versendet wurde; nie Entwürfe.
// ---------------------------------------------------------------------------------------------------
const PORTAL_STATUSES = ["versendet", "angenommen", "abgelehnt", "abgelaufen", "storniert"];

function portalVisible(row, sent, ctx) {
  if (row.sent_version == null || !sent) return false;
  if (row.status === "entwurf") return false; // in Überarbeitung
  if (ctx.scope === "all") return true;
  return !!sent.contact_central_id && String(sent.contact_central_id) === String(ctx.contactId);
}

// Portal (Kontext eines Ansprechpartners, ein Kunde): Kundenkreis SYSTEM, Filter auf ctx.localCustomerId.
function portalList(db, ctx, { now = Date.now() } = {}) {
  expireDue(db, now);
  const rows = db.prepare(
    `SELECT q.*, v.subject, v.valid_until, v.items_json, v.contact_central_id, v.contact_name FROM quotes q
       JOIN quote_versions v ON v.quote_id = q.id AND v.version = q.sent_version
      WHERE q.customer_ref = ? AND q.sent_version IS NOT NULL AND q.status IN (${PORTAL_STATUSES.map(() => "?").join(",")})
        AND ${VIS.activeCustomerSql("q.customer_ref", VIS.SYSTEM)}
      ORDER BY q.sent_at DESC, q.id DESC LIMIT 200`
  ).all(ctx.localCustomerId, ...PORTAL_STATUSES);
  const today = dayIso(now);
  return rows.filter((r) => portalVisible(r, { contact_central_id: r.contact_central_id }, ctx)).map((r) => {
    const totals = computeTotals(parseItems(r.items_json), r.status === "angenommen" ? { selected: new Set(parseItems(r.accepted_optional_json)) } : {});
    return {
      ref: r.portal_ref, number: r.number, subject: r.subject, status: r.status, statusWord: STATUS_WORDS[r.status], validUntil: r.valid_until, sentAt: r.sent_at, decidedAt: r.decided_at,
      grossCents: totals.grossCents, netCents: totals.netCents, canDecide: r.status === "versendet" && !(r.valid_until && r.valid_until < today),
    };
  });
}

function portalDetail(db, ctx, ref, { now = Date.now() } = {}) {
  expireDue(db, now);
  const row = db.prepare("SELECT * FROM quotes WHERE portal_ref = ? AND customer_ref = ?").get(String(ref || ""), ctx.localCustomerId);
  if (!row) return null;
  const sent = row.sent_version != null ? getVersion(db, row.id, row.sent_version) : null;
  if (!PORTAL_STATUSES.includes(row.status) || !portalVisible(row, sent, ctx)) return null;
  const today = dayIso(now);
  const selected = new Set(row.status === "angenommen" ? parseItems(row.accepted_optional_json) : []);
  const ver = versionOut(sent, { selected: row.status === "angenommen" ? selected : null });
  const company = parseJsonObject(sent.company_json) || {};
  return {
    ref: row.portal_ref, number: row.number, status: row.status, statusWord: STATUS_WORDS[row.status], version: ver.version,
    subject: ver.subject, contactName: ver.contactName, introText: ver.introText, closingText: ver.closingText, validUntil: ver.validUntil, sentAt: row.sent_at,
    items: ver.items.map((i) => ({ key: i.key, position: i.position, name: i.name, description: i.description, articleNo: i.articleNo, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountBp: i.discountBp, taxRateBp: i.taxRateBp, optional: i.optional, lineNetCents: i.lineNetCents, selected: i.optional ? selected.has(i.key) : true })),
    totals: ver.totals,
    company: { name: company.name || "", email: company.email || "", phone: company.phone || "" },
    canDecide: row.status === "versendet" && !(ver.validUntil && ver.validUntil < today),
    decided: row.decided_at ? { at: row.decided_at, by: row.decided_by, channel: row.decided_channel } : null,
  };
}

// Kundenakte-Kachel: offene Angebote (Entwurf oder versendet, nicht abgelaufen).
function openSummary(db, customerId, { now = Date.now() } = {}) {
  expireDue(db, now);
  const total = q1(db, "SELECT COUNT(*) AS n FROM quotes WHERE customer_ref = ?", customerId).n;
  const open = q1(db, "SELECT COUNT(*) AS n FROM quotes WHERE customer_ref = ? AND status IN ('entwurf','versendet')", customerId).n;
  return { total, open };
}

// ---------------------------------------------------------------------------------------------------
// Kundenstamm: Zusammenführen und endgültiges Löschen
// ---------------------------------------------------------------------------------------------------
function remapCustomer(db, fromId, toId) {
  db.prepare("UPDATE quotes SET customer_ref = ? WHERE customer_ref = ?").run(toId, fromId);
}
// Entwürfe (nie versendet) gehen mit dem Kunden; versendete Angebote bleiben als Geschäftsvorfall.
function purgeDraftsOf(db, customerId) {
  const ids = db.prepare("SELECT id FROM quotes WHERE customer_ref = ? AND sent_version IS NULL").all(customerId).map((r) => r.id);
  for (const id of ids) {
    db.prepare("DELETE FROM quote_events WHERE quote_id = ?").run(id);
    db.prepare("DELETE FROM quote_lines WHERE quote_id = ?").run(id);
    db.prepare("DELETE FROM quote_versions WHERE quote_id = ?").run(id);
    db.prepare("DELETE FROM quotes WHERE id = ?").run(id);
  }
  return ids.length;
}

module.exports = {
  STATUSES, STATUS_WORDS, OPEN_STATUSES, PROCUREMENT, UNITS, DEFAULT_TAX_BP, DEFAULT_INTRO, DEFAULT_CLOSING, VALID_DAYS_DEFAULT,
  DRAFT_PREFIX, migrate, migrate45, hasNumber, numberLabel, fileBase, dayIso, isIsoDay, addDays, fmtDay, euro, qtyText, mulDivRound, lineAmounts, computeTotals, cleanText,
  validateItems, validateHeader, sendProblems, parseItems, parseJsonObject,
  getQuote, getVersion, versionOut, quoteOut, listQuotes, eventsOf, addQuoteEvent, statusOf,
  nextNumber, createQuote, updateDraft, newVersion, discardRevision, lockAndMarkSent, cancelQuote, decide, expireDue,
  createOrder, materialFor, setProcurement, portalList, portalDetail, portalVisible, openSummary, remapCustomer, purgeDraftsOf, contentHash,
};
