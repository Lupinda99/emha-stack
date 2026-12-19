// Outlook-Abgleich ohne M365-Registrierung: pro Techniker ein privater Kalender-Abo-Link (ICS,
// webcal://) mit seinen Terminen. Outlook, Apple Kalender, Google Kalender und Thunderbird
// abonnieren die Adresse und holen sie in eigenem Takt neu — nur lesend, in eine Richtung.
//
// Zwei Dinge in dieser Datei:
//   1. Der Schlüssel: 256 Bit Zufall im Link, in der Datenbank nur der SHA-256-Hash (wie beim
//      3CX-Schlüssel). Neu erzeugen ersetzt den alten (der sofort ungültig ist), widerrufen löscht ihn.
//   2. Das ICS-Format nach RFC 5545: CRLF-Zeilenenden, Zeilen auf 75 Oktette gefaltet (nie mitten in
//      einem UTF-8-Zeichen), Text maskiert (\\ \; \, und Zeilenumbruch), Zeitzone Europe/Berlin mit
//      VTIMEZONE (Sommer-/Winterzeit als Regel, damit auch Termine im nächsten Jahr stimmen).
//
// Inhalt eines Termins im Feed: Ticketnummer, Titel, Kunde, Ort (vor Ort/remote) und Ticketlink.
// NIE die Notiz des Termins (steht dort ein Zugangscode) und keine Beschreibung des Tickets.
"use strict";

const crypto = require("crypto");
const { activeCustomerSql } = require("./visibility");
const { normUid } = require("./api-keys");

const KEY_PREFIX = "ics_";
const KEY_RE = /^ics_[A-Za-z0-9_-]{43}$/;
const TZ = "Europe/Berlin";
const PAST_DAYS = 14;
const FUTURE_DAYS = 180;
const DAY_MS = 24 * 3600 * 1000;

// --- Schlüssel ------------------------------------------------------------------------------------
function newKey() {
  return KEY_PREFIX + crypto.randomBytes(32).toString("base64url");
}
function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}
function keyHint(key) {
  return `${key.slice(0, KEY_PREFIX.length + 3)}…${key.slice(-3)}`;
}
// „<schlüssel>.ics" oder „<schlüssel>" → Schlüssel, sonst null. Falsch geformtes erreicht die
// Datenbank gar nicht erst.
function keyFromParam(param) {
  const s = String(param || "").replace(/\.ics$/i, "");
  return KEY_RE.test(s) ? s : null;
}

// `uid` (optional): Authentik-uid des Fragenden. Gehört der Link zu einer ANDEREN uid (der Name wurde
// neu vergeben), gilt er für den Fragenden als nicht vorhanden. `bound`: der Link trägt eine uid
// (Altlinks ohne uid müssen vom Besitzer erneuert werden).
function feedStatus(db, username, uid) {
  const r = db.prepare("SELECT key_hint, created_at, last_used_at, owner_uid FROM ical_feeds WHERE username = ?").get(username);
  if (!r) return { exists: false };
  const want = normUid(uid);
  if (want && r.owner_uid && r.owner_uid !== want) return { exists: false };
  return { exists: true, hint: r.key_hint, createdAt: r.created_at, lastUsedAt: r.last_used_at || null, bound: !!r.owner_uid };
}
// Erzeugt (oder ersetzt) den Schlüssel; der Klartext geht nur an den Aufrufer zurück. `ownerUid`: Authentik-uid
// des Besitzers (X-Authentik-Uid) — der Link gilt nur für dieses Konto, nicht für eine spätere Person mit
// demselben Benutzernamen. Ohne gültige uid bleibt der Link ungebunden (gilt bei durchgesetztem Kreis nicht).
function createFeed(db, username, now = Date.now(), ownerUid = null) {
  const key = newKey();
  db.prepare(
    `INSERT INTO ical_feeds (username, key_hash, key_hint, created_at, last_used_at, owner_uid) VALUES (?, ?, ?, ?, NULL, ?)
     ON CONFLICT(username) DO UPDATE SET key_hash = excluded.key_hash, key_hint = excluded.key_hint, created_at = excluded.created_at, last_used_at = NULL, owner_uid = excluded.owner_uid`
  ).run(username, hashKey(key), keyHint(key), now, normUid(ownerUid));
  return key;
}
function revokeFeed(db, username) {
  return db.prepare("DELETE FROM ical_feeds WHERE username = ?").run(username).changes > 0;
}
// Person zum Schlüssel oder null. Vergleich über den eindeutigen Index auf dem Hash.
function usernameForKey(db, key) {
  if (!key) return null;
  const r = db.prepare("SELECT username FROM ical_feeds WHERE key_hash = ?").get(hashKey(key));
  return r ? r.username : null;
}
// Person und gebundene uid zum Schlüssel oder null.
function ownerForKey(db, key) {
  if (!key) return null;
  const r = db.prepare("SELECT username, owner_uid FROM ical_feeds WHERE key_hash = ?").get(hashKey(key));
  return r ? { username: r.username, ownerUid: r.owner_uid || null } : null;
}
function touchFeed(db, username, now) {
  db.prepare("UPDATE ical_feeds SET last_used_at = ? WHERE username = ? AND (last_used_at IS NULL OR last_used_at < ?)").run(now, username, now - 60 * 1000);
}

// --- Format -----------------------------------------------------------------------------------------
// Maskierung eines TEXT-Werts (RFC 5545 3.3.11); Steuerzeichen fallen weg.
function escapeText(v) {
  return String(v == null ? "" : v)
    .replace(/\r\n|\r|\n/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

// Faltet eine Inhaltszeile auf höchstens 75 Oktette; Fortsetzungszeilen beginnen mit einem Leerzeichen.
function foldLine(line) {
  const out = [];
  let cur = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, "utf8");
    if (bytes + n > limit) {
      out.push(cur);
      cur = " ";
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n");
}

function pad(n, w = 2) { return String(n).padStart(w, "0"); }

// Offset der Zone zu UTC (ms) zum Zeitpunkt ts — Intl, damit Sommer-/Winterzeit stimmt.
function tzOffsetMs(ts) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(ts / 1000) * 1000;
}
// „20260928T090000" (Ortszeit Berlin, ohne Zone im Wert; die Zone steht im Parameter TZID).
function localStamp(ts) {
  const d = new Date(ts + tzOffsetMs(ts));
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}
function utcStamp(ts) {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

const VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  `TZID:${TZ}`,
  `X-LIC-LOCATION:${TZ}`,
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "TZNAME:CEST",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "TZNAME:CET",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

// events: [{ id, startsAt, endsAt, updatedAt, summary, location, url, description }]
// → ICS-Text (CRLF, gefaltet).
function buildCalendar({ name, events, now = Date.now(), uidDomain = "tickets" }) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//emha.app//tickets Disposition//DE",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    `X-WR-TIMEZONE:${TZ}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...VTIMEZONE,
  ];
  for (const e of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:appt-${e.id}@${uidDomain}`,
      `DTSTAMP:${utcStamp(e.updatedAt || now)}`,
      `LAST-MODIFIED:${utcStamp(e.updatedAt || now)}`,
      // Outlook ersetzt einen Termin nur, wenn SEQUENCE steigt; die Änderungszeit in Sekunden tut das.
      `SEQUENCE:${Math.floor((e.updatedAt || 0) / 1000)}`,
      `DTSTART;TZID=${TZ}:${localStamp(e.startsAt)}`,
      `DTEND;TZID=${TZ}:${localStamp(e.endsAt)}`,
      `SUMMARY:${escapeText(e.summary)}`,
    );
    if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
    if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
    if (e.url) lines.push(`URL:${e.url.replace(/[\r\n]/g, "")}`);
    lines.push("STATUS:CONFIRMED", "TRANSP:OPAQUE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

// Termine der Person für den Feed: geplante und erledigte (abgesagte fallen weg), 14 Tage zurück
// bis 180 Tage voraus, nur Tickets sichtbarer Kunden. Nur Titel, Kunde, Ort und Link.
function eventsFor(db, username, { now, ticketLabel, ticketUrl, scope }) {
  const rows = db
    .prepare(
      `SELECT a.id, a.ticket_id, a.starts_at, a.ends_at, a.location, a.updated_at, t.number, t.title, c.name AS customer_name
         FROM ticket_appointments a
         JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
         JOIN customers c ON c.id = t.customer_id
        WHERE a.username = ? AND a.status <> 'abgesagt' AND a.ends_at > ? AND a.starts_at < ? AND ${activeCustomerSql("t.customer_id", scope)}
        ORDER BY a.starts_at ASC, a.id ASC LIMIT 2000`
    )
    .all(username, now - PAST_DAYS * DAY_MS, now + FUTURE_DAYS * DAY_MS);
  return rows.map((r) => ({
    id: r.id,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    updatedAt: r.updated_at,
    summary: `${ticketLabel(r.number)} ${r.title} (${r.customer_name || "—"})`,
    location: r.location === "remote" ? "Remote" : `Vor Ort: ${r.customer_name || "—"}`,
    description: `Ticket: ${ticketUrl({ id: r.ticket_id })}`,
    url: ticketUrl({ id: r.ticket_id }),
  }));
}

// Ein einziger Hinweis-Termin für Altlinks ohne Kontobindung (kein Kunde, kein Ticket).
function renewNotice(now) {
  const start = Math.floor(now / 3600000) * 3600000;
  return {
    id: "erneuern", startsAt: start, endsAt: start + 3600000, updatedAt: start,
    summary: "Kalender-Abo bitte neu erzeugen",
    location: "",
    description: "Dieser Link ist älter als die Bindung an dein Konto und liefert deshalb keine Termine. Öffne in der Disposition \"Kalender abonnieren\" und erzeuge einen neuen Link.",
    url: "",
  };
}

module.exports = {
  renewNotice,
  KEY_PREFIX, KEY_RE, TZ,
  newKey, hashKey, keyHint, keyFromParam,
  feedStatus, createFeed, revokeFeed, usernameForKey, ownerForKey, touchFeed,
  escapeText, foldLine, localStamp, utcStamp, buildCalendar, eventsFor,
};
