// Zufriedenheit (CSAT), P16 csat. Das Kundenportal bewertet schon seit der Tiefe-Runde portal-inhalte
// (Tabelle ticket_ratings, Route POST /api/internal/portal/tickets/:ref/rating in portal-internal.js).
// Diese Datei ergänzt die Lücken -- reine Berechnung und Entscheidungen, keine Express-Abhängigkeit,
// deshalb direkt testbar (test/csat.test.js):
//   * Anstoß der Abfrage-Mail nach Abschluss: tryReserveRequest() prüft Schalter, Kontakt und die zwei
//     Bremsen (höchstens eine Abfrage je Ticket, höchstens eine je Kontakt in 7 Tagen) und reserviert
//     atomar; bei einem Versandfehler gibt releaseRequest() sie wieder frei.
//   * Auswertung: summary() mit Durchschnitt, Verteilung, Antwortquote und Zeile je Techniker --
//     dieselbe Funktion bedient GET /api/csat/summary, die Kachel der Kundenakte (summaryItem) und
//     den Monatsbericht (P10).
//   * Schlechte Bewertungen (1 oder 2 von 5) für die Attention Queue (badRatings, lib/console.js).
//
// Papierkorb: jede Zahl lässt Datensätze von Kunden mit active = 0 weg (lib/visibility.js).
// Zeitraum: `from`/`to` als ISO-Tage, UTC wie lib/reports.js; für andere Zonen (Monatsbericht in
// Europe/Berlin) gibt es summary() mit Millisekunden-Grenzen [startMs, endMs).
"use strict";

const { activeCustomerSql } = require("./visibility");
const { rangeMs, validateRange } = require("./reports");

const DAY_MS = 24 * 3600 * 1000;
// Kommentar im Portal: höchstens 500 Zeichen (vorher 1000).
const COMMENT_MAX = 500;
// „Schlecht“ = 1 oder 2 von 5. Dazu steht in der Attention Queue ein Eintrag, 14 Tage lang.
const BAD_MAX_SCORE = 2;
const ATTENTION_DAYS = 14;
// Höchstens eine Abfrage-Mail je Kontakt in diesem Fenster (und höchstens eine je Ticket, nie erneut).
const REQUEST_CONTACT_WINDOW_MS = 7 * DAY_MS;
// Zeitraum der Kachel in der Kundenakte.
const TILE_DAYS = 90;
const TILE_MIN_FOR_WARNING = 3;
const TILE_WARNING_BELOW = 3;

// Zahl und Wort: Status nie nur per Farbe oder Stern.
const SCORE_WORDS = Object.freeze({ 1: "gar nicht zufrieden", 2: "wenig zufrieden", 3: "teils, teils", 4: "zufrieden", 5: "sehr zufrieden" });
const SCORES = [1, 2, 3, 4, 5];

function isBad(score) {
  return Number(score) <= BAD_MAX_SCORE;
}

function round(value, digits) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

// 3,5 statt 3.5 -- die Kundenakte ist deutsch.
function decimalDe(value) {
  return String(value).replace(".", ",");
}

// --- Anstoß der Abfrage-Mail ------------------------------------------------------------------------

function deny(reason) {
  return { ok: false, reason };
}

// ticket: Zeile aus tickets (status, id, contact_central_id); customer: Zeile aus customers
// (csat_enabled); contact: der aufgelöste Portal-Kontakt ({ id, email, portalNotify }) oder null.
// Reihenfolge der Prüfung = Reihenfolge der Gründe unten; was nichts kostet, kommt zuerst.
function tryReserveRequest(db, { ticket, customer, contact, now = Date.now() } = {}) {
  if (!customer || !customer.csat_enabled) return deny("abgeschaltet");
  if (!ticket || ticket.status !== "geschlossen") return deny("nicht-geschlossen");
  if (!contact || !contact.id || !String(contact.email || "").trim()) return deny("kein-kontakt");
  // „Mein Profil“ im Portal: Benachrichtigungen per Mail aus -> auch keine Abfrage.
  if (contact.portalNotify === false) return deny("benachrichtigung-aus");
  return db.transaction(() => {
    if (db.prepare("SELECT 1 FROM ticket_ratings WHERE ticket_id = ?").get(ticket.id)) return deny("schon-bewertet");
    if (db.prepare("SELECT 1 FROM csat_requests WHERE ticket_id = ?").get(ticket.id)) return deny("schon-angefragt");
    if (db.prepare("SELECT 1 FROM csat_requests WHERE contact_central_id = ? AND sent_at > ?").get(String(contact.id), now - REQUEST_CONTACT_WINDOW_MS)) return deny("kontakt-gesperrt");
    db.prepare("INSERT INTO csat_requests (ticket_id, contact_central_id, sent_at) VALUES (?, ?, ?)").run(ticket.id, String(contact.id), now);
    return { ok: true };
  })();
}

// Versand gescheitert (settings nicht erreichbar, Mail abgeschaltet): Reservierung zurück, damit ein
// späterer Abschluss desselben Tickets noch einmal anfragen darf.
function releaseRequest(db, ticketId) {
  db.prepare("DELETE FROM csat_requests WHERE ticket_id = ?").run(ticketId);
}

// --- Auswertung -------------------------------------------------------------------------------------

function emptyDistribution() {
  return { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
}

// [startMs, endMs): Bewertungen nach created_at, Abfragen nach sent_at. customerId (lokale Id) optional.
// names: Map username -> Anzeigename (aus users_seen), optional.
// scope: Kundenkreis (Pflicht; req.scope oder SYSTEM).
function summary(db, { customerId = null, startMs, endMs, names = new Map(), scope } = {}) {
  const customerSql = customerId != null ? " AND t.customer_id = ?" : "";
  const customerParams = customerId != null ? [customerId] : [];
  const ratings = db
    .prepare(
      `SELECT r.score, r.assignee
         FROM ticket_ratings r JOIN tickets t ON t.id = r.ticket_id AND t.deleted_at IS NULL
        WHERE r.created_at >= ? AND r.created_at < ? AND ${activeCustomerSql("t.customer_id", scope)}${customerSql}`
    )
    .all(startMs, endMs, ...customerParams);

  const distribution = emptyDistribution();
  const perUser = new Map();
  let sum = 0;
  for (const row of ratings) {
    distribution[row.score] += 1;
    sum += row.score;
    const key = row.assignee || "";
    const entry = perUser.get(key) || { count: 0, sum: 0 };
    entry.count += 1;
    entry.sum += row.score;
    perUser.set(key, entry);
  }

  const technicians = [...perUser.entries()]
    .map(([username, e]) => ({
      username: username || null,
      name: username ? names.get(username) || username : "Nicht zugewiesen",
      count: e.count,
      average: round(e.sum / e.count, 2),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "de"));

  const asked = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM ticket_ratings r WHERE r.ticket_id = q.ticket_id) THEN 1 ELSE 0 END), 0) AS answered
         FROM csat_requests q JOIN tickets t ON t.id = q.ticket_id AND t.deleted_at IS NULL
        WHERE q.sent_at >= ? AND q.sent_at < ? AND ${activeCustomerSql("t.customer_id", scope)}${customerSql}`
    )
    .get(startMs, endMs, ...customerParams);

  return {
    ratings: ratings.length,
    average: ratings.length ? round(sum / ratings.length, 2) : null,
    distribution,
    bad: distribution[1] + distribution[2],
    requests: asked.requests,
    answered: asked.answered,
    responseRate: asked.requests ? round(asked.answered / asked.requests, 3) : null,
    technicians,
  };
}

// Dieselbe Auswertung für ISO-Tage (UTC, wie lib/reports.js). Liefert { summary } oder { error }.
function summaryForDays(db, { customerId = null, from, to, names, scope } = {}) {
  const rangeError = validateRange(from, to);
  if (rangeError) return { error: rangeError };
  const { start, end } = rangeMs(from, to);
  return { summary: { from, to, customerId, ...summary(db, { customerId, startMs: start, endMs: end, names, scope }) } };
}

// --- Kachel in der Kundenakte -----------------------------------------------------------------------

// Ein Element für den Summary-Fan-out (customers-Cockpit): kind "count", Wert mit Zahl UND Wort,
// meta.csat = Durchschnitt (Zahl). Nichts, solange der Kunde weder Bewertungen noch die Abfrage hat.
function summaryItem(db, customer, { now = Date.now(), url = null, scope } = {}) {
  const s = summary(db, { customerId: customer.id, startMs: now - TILE_DAYS * DAY_MS, endMs: now + 1, scope });
  const label = `Zufriedenheit (${TILE_DAYS} Tage)`;
  if (!s.ratings) {
    if (!customer.csat_enabled) return null;
    return { kind: "count", label, value: "noch keine Bewertung", url };
  }
  const low = s.average < TILE_WARNING_BELOW && s.ratings >= TILE_MIN_FOR_WARNING;
  const meta = { csat: s.average, ratings: s.ratings, bad: s.bad };
  if (s.responseRate != null) meta.responseRate = s.responseRate;
  const item = {
    kind: "count",
    label,
    value: `${decimalDe(s.average)} von 5 · ${s.ratings} ${s.ratings === 1 ? "Bewertung" : "Bewertungen"}${low ? " · niedrig" : ""}`,
    url,
    meta,
  };
  if (low) item.severity = "warning";
  return item;
}

// --- Attention --------------------------------------------------------------------------------------

// Schlechte Bewertungen der letzten ATTENTION_DAYS Tage, neueste zuerst, nur aktive Kunden. Der
// Kommentar des Kunden bleibt im Ticket (interne Notiz) und geht nie in die Console.
function badRatings(db, { now = Date.now(), limit = 50, scope } = {}) {
  return db
    .prepare(
      `SELECT r.id AS rating_id, r.ticket_id, r.score, r.created_at,
              t.number, t.title, t.assignee,
              c.name AS customer_name, c.central_id AS customer_central_id
         FROM ticket_ratings r
         JOIN tickets t ON t.id = r.ticket_id AND t.deleted_at IS NULL
         JOIN customers c ON c.id = t.customer_id
        WHERE r.score <= ? AND r.created_at >= ? AND ${activeCustomerSql("t.customer_id", scope)}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ?`
    )
    .all(BAD_MAX_SCORE, now - ATTENTION_DAYS * DAY_MS, limit);
}

module.exports = {
  COMMENT_MAX, BAD_MAX_SCORE, ATTENTION_DAYS, REQUEST_CONTACT_WINDOW_MS, TILE_DAYS, SCORE_WORDS, SCORES,
  isBad, tryReserveRequest, releaseRequest, summary, summaryForDays, summaryItem, badRatings, decimalDe,
};
