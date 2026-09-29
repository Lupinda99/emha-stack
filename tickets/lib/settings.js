// Einstellungen der Verwaltung: SLA-Standardwerte je Priorität und die Signatur unter
// Antwortmails. Alles liegt als Text in der Tabelle `settings`; strukturierte Werte als JSON,
// das hier — und nur hier — geparst wird. Fehlt oder bricht ein Wert, gilt der eingebaute
// Standard: eine kaputte Zeile darf den Service Desk nicht lahmlegen.
const { DEFAULT_SLA } = require("./sla");
const BC = require("./business-calendar");

const KEYS = {
  slaResponse: "sla_default_response",
  slaResolve: "sla_default_resolve",
  signature: "mail_signature",
  reportMonthlyAuto: "report_monthly_auto",
  reopenWindowDays: "reopen_window_days",
  slaCalendar: "sla_calendar",
};

const SIGNATURE_MAX = 1000;

// Kompilierter Kalender je Datenbank, kurz zwischengespeichert: ticketRow() fragt ihn je Zeile einer
// Liste ab. Jedes Schreiben (writeRaw) leert den Speicher, eine Änderung gilt also sofort.
const calendarCache = new WeakMap();
const CALENDAR_TTL_MS = 3000;

function readRaw(db, key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : null;
}

function writeRaw(db, key, value, actor) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(key, value, Date.now(), actor || null);
  calendarCache.delete(db);
}

// JSON aus der Datenbank kann alt, halb oder von Hand verbogen sein — deshalb eigener try/catch
// mit Rückfall auf den Standard statt einer Ausnahme mitten in einer Ticketanlage.
function readTable(db, key, fallback) {
  const raw = readRaw(db, key);
  if (!raw) return { ...fallback };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...fallback };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...fallback };
  const out = { ...fallback };
  for (const prio of Object.keys(fallback)) {
    const n = Number(parsed[prio]);
    if (Number.isFinite(n) && n > 0 && n <= 8760) out[prio] = n;
  }
  return out;
}

// Geschäftszeiten-Kalender der SLA-Uhr (Speicherform, wie die Verwaltung ihn bearbeitet): Zeiten je
// Wochentag, Bundesland (Vorgabe Baden-Württemberg), eigene freie Tage und der Kalender für Tickets
// OHNE Vertrag (Vorgabe 24/7 — nichts ändert sich still). Ist nichts gespeichert oder der Wert
// kaputt, gilt Mo–Fr 08:00–17:00 in BW.
function slaCalendarInput(db) {
  const raw = readRaw(db, KEYS.slaCalendar);
  if (raw) {
    try {
      const parsed = BC.parseCalendarInput(JSON.parse(raw));
      if (!parsed.error) return parsed.value;
    } catch {
      // kaputter Wert: Vorgabe
    }
  }
  return BC.defaultInput();
}

// Kompilierte Form für lib/sla.js (computeDueDates, ticketSla).
function slaCalendar(db) {
  const hit = calendarCache.get(db);
  if (hit && Date.now() - hit.at < CALENDAR_TTL_MS) return hit.cal;
  const cal = BC.compileCalendar(slaCalendarInput(db));
  calendarCache.set(db, { at: Date.now(), cal });
  return cal;
}

function setSlaCalendar(db, value, actor) {
  writeRaw(db, KEYS.slaCalendar, JSON.stringify(value), actor);
}

// Standard-SLA, wie ihn die Verwaltung gesetzt hat (Vertragswerte gehen weiterhin vor). `calendar`
// ist der Geschäftszeiten-Kalender (kompiliert) — computeDueDates() liest ihn aus dem Standard.
function slaDefaults(db) {
  return {
    response: readTable(db, KEYS.slaResponse, DEFAULT_SLA.response),
    resolve: readTable(db, KEYS.slaResolve, DEFAULT_SLA.resolve),
    calendar: slaCalendar(db),
  };
}

function setSlaDefaults(db, { response, resolve }, actor) {
  if (response) writeRaw(db, KEYS.slaResponse, JSON.stringify(response), actor);
  if (resolve) writeRaw(db, KEYS.slaResolve, JSON.stringify(resolve), actor);
}

function signature(db) {
  const raw = readRaw(db, KEYS.signature);
  return raw == null ? "" : String(raw).slice(0, SIGNATURE_MAX);
}

function setSignature(db, text, actor) {
  writeRaw(db, KEYS.signature, String(text == null ? "" : text).slice(0, SIGNATURE_MAX), actor);
}

// Monatlicher Versand des Monatsberichts an tool-tickets (Paket Q, Ausbau-Runde 2026-09-24) —
// Vorgabe: aus, wie beim RMM-Monatsbericht in doku (Muster createMonthlyReportJob).
function reportMonthlyAuto(db) {
  return readRaw(db, KEYS.reportMonthlyAuto) === "1";
}

function setReportMonthlyAuto(db, enabled, actor) {
  writeRaw(db, KEYS.reportMonthlyAuto, enabled ? "1" : "0", actor);
}

// Kundenantwort auf ein geschlossenes Ticket (Tiefe-Audit A3, Paket 4): bis zu so vielen Tagen
// nach dem Schließen öffnet sie es wieder, danach entsteht ein verknüpfter Folgevorgang.
// Vorgabe 14, 0 = immer Folgevorgang. Kaputter Wert → Vorgabe.
const REOPEN_WINDOW_DEFAULT = 14;
const REOPEN_WINDOW_MAX = 365;
function reopenWindowDays(db) {
  const raw = readRaw(db, KEYS.reopenWindowDays);
  const n = raw == null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= REOPEN_WINDOW_MAX ? n : REOPEN_WINDOW_DEFAULT;
}

function setReopenWindowDays(db, days, actor) {
  writeRaw(db, KEYS.reopenWindowDays, String(days), actor);
}

// Portal-Kategorien (Kundenportal Schritt 3, Spec §8): welche der internen Kategorien im
// Portal-Formular zur Wahl stehen, pflegt der Reiter „Kategorien“ jetzt je Zeile mit einem
// zusätzlichen Schalter (categories.portal_visible, Migration 16) — die Liste selbst braucht daher
// keinen eigenen Settings-Schlüssel, sie liest direkt aus der Tabelle.
function portalCategories(db) {
  return db.prepare("SELECT name FROM categories WHERE active = 1 AND portal_visible = 1 ORDER BY sort_order ASC, name COLLATE NOCASE ASC").all().map((r) => r.name);
}

module.exports = {
  KEYS, SIGNATURE_MAX, slaDefaults, slaCalendar, slaCalendarInput, setSlaCalendar, setSlaDefaults, signature, setSignature, reportMonthlyAuto, setReportMonthlyAuto, readRaw, writeRaw,
  portalCategories, reopenWindowDays, setReopenWindowDays, REOPEN_WINDOW_DEFAULT, REOPEN_WINDOW_MAX,
};
