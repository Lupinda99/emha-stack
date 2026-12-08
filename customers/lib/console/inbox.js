// Posteingang der Glocke: persönliche Meldungen je Nutzer, gelesen/ungelesen (Heute-Runde 2026-09-26).
//
// WER SCHREIBT: ausschließlich settings, über `POST /api/internal/inbox`. settings ist die eine
// Stelle für Benachrichtigungs-Vorgaben (Ereigniskatalog, Vorgabe je Ereignis, persönliche Wahl
// je Kanal). Eine App meldet wie bisher an `/api/internal/notify`; settings löst die Empfänger auf,
// filtert nach dem Kanal „In-App" und reicht die übrig gebliebenen Anmeldenamen hierher. Hier wird
// nichts mehr entschieden außer Form, Länge und Rechten.
//
// RECHTE: gelesen wird nur, was aus einem Modul stammt, das der Nutzer JETZT sehen darf
// (`allowedSlugs(groups)`, dieselbe Regel wie der Fan-out). Verliert jemand den Zugriff auf eine
// App, verschwinden deren Meldungen aus seiner Glocke, ohne dass etwas gelöscht werden muss.
//
// INHALT: Betreff, eine Zeile Text und ein Link — dieselben Angaben, die die Mail ohnehin trägt.
// Alles wird als Text gerendert, nie als HTML; Links nur http(s).
//
// KUNDENKREIS (Befund O5, 2026-12-08): settings gibt `customerId` mit (zentrale Kennung = lokale ID
// im Kundenstamm, oder ausdrücklich null = Meldung ohne Kunden). Steht der Schlüssel im Rumpf, wird
// die Zeile mit `scoped = 1` gespeichert; fehlt er (alte settings-Version), bleibt `scoped = 0`.
// Beim Lesen sehen beschränkte Konten (req.scope, Modus „on") nur `scoped = 1` UND (ohne Kunden ODER
// Kunde im Kreis); alte Zeilen sind für sie unsichtbar, niemand weiß, zu welchem Kunden sie gehören.
// Bei „log" filtert scope.sqlOrGlobal nicht, meldet aber „würde verweigern (log-sql)". Auch markRead
// trifft nur sichtbare Zeilen: `changed` verrät nichts über unsichtbare.
//
// AUFBEWAHRUNG: 90 Tage, im täglichen Lauf von schedulePurge. Die Tabelle ist Anzeige, kein Protokoll.
//
// VERTRAG dedupeKey: je (app, event) muss ein dedupeKey über die ganze Aufbewahrung (90 Tage)
// eindeutig für GENAU EINE Meldung stehen. Derselbe Schlüssel innerhalb dieser Zeit ist „dieselbe
// Meldung noch einmal" und wird je Empfänger verschluckt — ein Schlüssel wie „ticket:42" würde
// also die zweite Zuweisung desselben Tickets unterdrücken. Einen Zeitanteil hineinnehmen
// (tickets: `…:${now}` bzw. 10-Minuten-Fenster). Ohne dedupeKey wird nie entdoppelt.
"use strict";

const crypto = require("crypto");
const { bySlug } = require("./modules");
const { text, httpUrl } = require("./fanout");

const PAGE_SIZE = 30;
const MAX_USERS = 500;
const RETENTION_DAYS = 90;
const EVENT_RE = /^[a-z][a-z0-9_.-]{1,79}$/;
const USER_RE = /^[^\s|]{1,150}$/;
// Form der zentralen Kundenkennung wie im Kundenkreis (stack-scope, idType "text"): eine Kennung
// in anderer Form könnte nie im Kreis liegen.
const CUSTOMER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

// Kunde der Meldung: { has } = Schlüssel vorhanden (neuer Vertrag), { error } = ungültig.
function customerOf(b) {
  if (!Object.prototype.hasOwnProperty.call(b, "customerId")) return { has: false, value: null };
  if (b.customerId === null) return { has: true, value: null };
  if (typeof b.customerId === "string" && CUSTOMER_ID_RE.test(b.customerId)) return { has: true, value: b.customerId };
  return { error: "customerId muss null oder eine Kundenkennung sein" };
}

function validatePush(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return { error: "Objekt erwartet" };
  const customer = customerOf(b);
  if (customer.error) return { error: customer.error };
  const app = typeof b.app === "string" ? b.app.trim() : "";
  if (!bySlug(app)) return { error: "Unbekannte App" };
  const event = typeof b.event === "string" ? b.event.trim() : "";
  if (!EVENT_RE.test(event)) return { error: "event ist ungültig" };
  const title = text(b.title, 200);
  if (!title) return { error: "title fehlt" };
  if (!Array.isArray(b.users) || b.users.length === 0) return { error: "users fehlt" };
  const users = [...new Set(b.users.filter((u) => typeof u === "string").map((u) => u.trim()).filter((u) => USER_RE.test(u)))];
  if (users.length === 0) return { error: "users enthält keinen gültigen Anmeldenamen" };
  if (users.length > MAX_USERS) return { error: `Höchstens ${MAX_USERS} Empfänger` };
  if (b.url != null && b.url !== "" && !httpUrl(b.url)) return { error: "url muss mit http(s):// beginnen" };
  const dedupeKey = b.dedupeKey == null ? null : text(b.dedupeKey, 200);
  return {
    value: {
      app,
      event,
      label: text(b.label, 80),
      title,
      body: text(b.text, 300),
      url: httpUrl(b.url),
      users,
      dedupe: dedupeKey ? crypto.createHash("sha256").update(`${app}|${event}|${dedupeKey}`).digest("hex") : null,
      customerId: customer.value,
      scoped: customer.has,
    },
  };
}

// Doppelte Zustellung (settings wiederholt, dieselbe dedupeKey) ist ein No-Op je Empfänger.
function push(db, value, { now = Date.now() } = {}) {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO inbox_items (username, app, event, label, title, body, url, dedupe_key, created_at, customer_id, scoped)
     VALUES (@username, @app, @event, @label, @title, @body, @url, @dedupe, @now, @customerId, @scoped)`
  );
  const row = { ...value, customerId: value.customerId == null ? null : value.customerId, scoped: value.scoped ? 1 : 0 };
  const inserted = db.transaction(() => {
    let n = 0;
    for (const username of value.users) n += stmt.run({ ...row, username, now }).changes;
    return n;
  })();
  return { inserted, ignored: value.users.length - inserted };
}

function appFilter(apps) {
  const list = (Array.isArray(apps) ? apps : []).filter((a) => typeof a === "string" && a);
  return { sql: list.length ? `app IN (${list.map(() => "?").join(",")})` : "0", params: list };
}

function rowOut(r) {
  return {
    id: r.id,
    app: r.app,
    event: r.event,
    label: r.label,
    title: r.title,
    text: r.body,
    url: r.url,
    createdAt: new Date(r.created_at).toISOString(),
    read: r.read_at != null,
  };
}

// Kundenkreis beim Lesen (parameterloser Baustein). Ohne scope (interne Aufrufer, Tests): kein Filter.
// Durchgesetzt beschränkt: nur Zeilen nach neuem Vertrag, ohne Kunden oder Kunde im Kreis. Sonst
// (unbeschränkt, off, log) liefert sqlOrGlobal TRUE — bei log mit Meldung „würde verweigern".
function scopeFilter(scope) {
  if (!scope) return "1";
  const circle = scope.sqlOrGlobal("customer_id");
  return scope.all ? circle : `scoped = 1 AND ${circle}`;
}

function list(db, username, { apps, scope = null, before = null, limit = PAGE_SIZE } = {}) {
  if (!username) return { items: [], hasMore: false };
  const f = appFilter(apps);
  const n = Math.min(Math.max(1, Number(limit) || PAGE_SIZE), 100);
  const beforeId = Number(before);
  const cursor = Number.isInteger(beforeId) && beforeId > 0 ? " AND id < ?" : "";
  const params = [username, ...f.params, ...(cursor ? [beforeId] : []), n + 1];
  const rows = db.prepare(`SELECT * FROM inbox_items WHERE username = ? AND ${f.sql} AND ${scopeFilter(scope)}${cursor} ORDER BY id DESC LIMIT ?`).all(...params);
  return { items: rows.slice(0, n).map(rowOut), hasMore: rows.length > n };
}

function unreadCount(db, username, { apps, scope = null } = {}) {
  if (!username) return 0;
  const f = appFilter(apps);
  return db.prepare(`SELECT COUNT(*) AS n FROM inbox_items WHERE username = ? AND read_at IS NULL AND ${f.sql} AND ${scopeFilter(scope)}`).get(username, ...f.params).n;
}

function validateRead(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (b.all === true) return { value: { all: true } };
  if (!Array.isArray(b.ids) || b.ids.length === 0) return { error: "ids (Liste) oder all: true erwartet" };
  const ids = b.ids.map(Number).filter((i) => Number.isInteger(i) && i > 0).slice(0, 200);
  if (ids.length === 0) return { error: "ids enthält keine gültige Kennung" };
  return { value: { ids } };
}

// Nur eigene Zeilen: der Anmeldename steht in jeder WHERE-Klausel.
// Trifft nur Zeilen, die das Konto auch sieht (scopeFilter): sonst verriete `changed` einem beschränkten
// Konto, ob es eine unsichtbare Meldung mit dieser ID gibt. Unsichtbare bleiben ungelesen und
// erscheinen nach einer Erweiterung des Kreises als neu.
function markRead(db, username, change, { now = Date.now(), scope = null } = {}) {
  if (!username) return 0;
  const visible = scopeFilter(scope);
  if (change.all) return db.prepare(`UPDATE inbox_items SET read_at = ? WHERE username = ? AND read_at IS NULL AND ${visible}`).run(now, username).changes;
  const marks = change.ids.map(() => "?").join(",");
  return db.prepare(`UPDATE inbox_items SET read_at = ? WHERE username = ? AND read_at IS NULL AND ${visible} AND id IN (${marks})`).run(now, username, ...change.ids).changes;
}

function purgeInbox(db, { now = Date.now(), days = RETENTION_DAYS } = {}) {
  const info = db.prepare("DELETE FROM inbox_items WHERE created_at < ?").run(now - days * 24 * 60 * 60 * 1000);
  return { purged: info.changes };
}

module.exports = { validatePush, push, list, unreadCount, validateRead, markRead, purgeInbox, PAGE_SIZE, RETENTION_DAYS };
