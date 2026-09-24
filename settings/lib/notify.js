// Benachrichtigungen per Mail (Vertrag 4 und 5.3).
//
// Ablauf eines Aufrufs von /api/internal/notify:
//   1. plan():    Empfänger auflösen (Gruppen → Nutzer, Nutzer → E-Mail über Authentik) und
//                 filtern: Auslöser selbst, inaktiv, persönlich abgeschaltet, ohne Adresse,
//                 bereits innerhalb 1 h mit demselben dedupeKey benachrichtigt.
//   2. deliver(): jede Mail einzeln über den zentralen Konnektor senden.
// Die Route entscheidet dazwischen, ob sie wartet (≤ 5 Empfänger) oder sofort 202 antwortet.
"use strict";
const crypto = require("crypto");
const { EVENTS, APP_LABELS, getEvent } = require("./events");

const DEDUPE_MS = 60 * 60 * 1000;

// --- Vorgaben und persönliche Wahl ------------------------------------------------------------
function defaultsMap(db) {
  const out = {};
  for (const e of EVENTS) out[e.event] = e.mail;
  for (const row of db.prepare("SELECT event, mail FROM notification_defaults").all()) {
    if (row.event in out) out[row.event] = !!row.mail;
  }
  return out;
}

function prefsOf(db, username) {
  const out = {};
  for (const row of db.prepare("SELECT event, mail FROM notification_prefs WHERE username = ?").all(username)) out[row.event] = !!row.mail;
  return out;
}

function effectiveMail(db, username, event) {
  const row = db.prepare("SELECT mail FROM notification_prefs WHERE username = ? AND event = ?").get(username, event);
  if (row) return !!row.mail;
  return !!defaultsMap(db)[event];
}

// Liste für „Mein Konto": je Ereignis Vorgabe, eigene Wahl, wirksamer Wert.
function listForUser(db, username) {
  const defaults = defaultsMap(db);
  const prefs = prefsOf(db, username);
  return EVENTS.map((e) => ({
    event: e.event,
    app: e.app,
    appLabel: APP_LABELS[e.app] || e.app,
    label: e.label,
    audience: e.audience,
    default: defaults[e.event],
    own: e.event in prefs ? prefs[e.event] : null,
    mail: e.event in prefs ? prefs[e.event] : defaults[e.event],
  }));
}

// changes: { event: true|false|null } — null entfernt die eigene Wahl (zurück zur Vorgabe).
function setPrefs(db, username, changes) {
  const up = db.prepare(
    "INSERT INTO notification_prefs (username, event, mail, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(username, event) DO UPDATE SET mail = excluded.mail, updated_at = excluded.updated_at"
  );
  const del = db.prepare("DELETE FROM notification_prefs WHERE username = ? AND event = ?");
  db.transaction(() => {
    for (const [event, val] of Object.entries(changes)) {
      if (val === null) del.run(username, event);
      else up.run(username, event, val ? 1 : 0, Date.now());
    }
  })();
}

function setDefaults(db, changes, actor) {
  const up = db.prepare(
    "INSERT INTO notification_defaults (event, mail, updated_at, updated_by) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(event) DO UPDATE SET mail = excluded.mail, updated_at = excluded.updated_at, updated_by = excluded.updated_by"
  );
  db.transaction(() => {
    for (const [event, val] of Object.entries(changes)) up.run(event, val ? 1 : 0, Date.now(), actor);
  })();
}

// Eingaben der beiden Schalter-Routen prüfen (Bauregel 16): nur bekannte Ereignisse, nur bool/null.
function validatePrefChanges(input, { allowNull }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { errors: { body: "Objekt { event: true|false } erwartet." } };
  const value = {};
  for (const [event, val] of Object.entries(input)) {
    if (!getEvent(event)) return { errors: { [event]: "Unbekanntes Ereignis." } };
    if (val === true || val === false || (allowNull && val === null)) value[event] = val;
    else return { errors: { [event]: allowNull ? "true, false oder null." : "true oder false." } };
  }
  return { value };
}

// --- Versand ------------------------------------------------------------------------------------
function dedupeHash(n, username) {
  return crypto.createHash("sha256").update(`${n.app}|${n.event}|${n.dedupeKey}|${username}`).digest("hex");
}

// n: validateNotify().value. Liefert { targets:[{username,name,email}], skipped:[{username,reason}] }.
async function plan(db, n, { directory, now = Date.now() }) {
  const skipped = [];
  const candidates = new Map();
  for (const username of n.users) {
    const u = await directory.user(username);
    if (!u) skipped.push({ username, reason: "unbekannt" });
    else candidates.set(u.username, u);
  }
  for (const group of n.groups) {
    const members = await directory.groupMembers(group);
    for (const u of members) if (!candidates.has(u.username)) candidates.set(u.username, u);
  }
  db.prepare("DELETE FROM notify_dedupe WHERE ts < ?").run(now - DEDUPE_MS);
  const seenDedupe = db.prepare("SELECT 1 FROM notify_dedupe WHERE key = ? AND ts >= ?");
  const targets = [];
  for (const u of candidates.values()) {
    if (n.actor && u.username === n.actor) skipped.push({ username: u.username, reason: "selbst-ausgeloest" });
    else if (!u.isActive) skipped.push({ username: u.username, reason: "inaktiv" });
    else if (!effectiveMail(db, u.username, n.event)) skipped.push({ username: u.username, reason: "abgeschaltet" });
    else if (!u.email) skipped.push({ username: u.username, reason: "keine-adresse" });
    else if (n.dedupeKey && seenDedupe.get(dedupeHash(n, u.username), now - DEDUPE_MS)) skipped.push({ username: u.username, reason: "dedupe" });
    else targets.push(u);
  }
  return { targets, skipped };
}

function settingsUrl() {
  const domain = process.env.DOMAIN || "localhost";
  return process.env.SETTINGS_PUBLIC_URL || `https://settings.${domain}`;
}

function mailFor(n, u) {
  const appLabel = APP_LABELS[n.app] || n.app;
  const lines = [n.text];
  if (n.url) lines.push("", `Öffnen: ${n.url}`);
  lines.push("", "-- ", `Diese Benachrichtigung kommt aus „${appLabel}“.`, `Abschalten oder ändern: ${settingsUrl()}/#/konto`);
  // n.attachments kommt aus validateNotify (parseAttachments) — bereits geprüft (Dateiname,
  // Inhaltstyp, Gesamtgröße), hier nur durchgereicht. Jeder Empfänger bekommt denselben Anhang;
  // notify() ist nicht dafür gedacht, je Empfänger unterschiedliche Dateien zu verschicken.
  return { app: n.app, to: [u.email], cc: [], subject: n.subject, text: lines.join("\n"), references: [], attachments: n.attachments || [] };
}

// sendFn(msg) → { ok, error? } (connector.send mit gebundener DB).
async function deliver(db, n, targets, { sendFn, now = () => Date.now() }) {
  const out = { sent: 0, skipped: [] };
  // Dedupe VOR dem Versand reservieren (Sicherheitsreview): zwei gleichzeitige Aufrufe mit
  // demselben dedupeKey planen beide, aber nur einer bekommt die Reservierung. Scheitert der
  // Versand, wird sie wieder freigegeben, damit ein späterer Versuch durchgeht.
  const reserve = db.prepare("INSERT INTO notify_dedupe (key, ts) VALUES (?, ?) ON CONFLICT(key) DO NOTHING");
  const release = db.prepare("DELETE FROM notify_dedupe WHERE key = ?");
  for (const u of targets) {
    const dk = n.dedupeKey ? dedupeHash(n, u.username) : null;
    if (dk && reserve.run(dk, now()).changes === 0) {
      out.skipped.push({ username: u.username, reason: "dedupe" });
      continue;
    }
    const r = await sendFn(mailFor(n, u));
    if (r && r.ok) {
      out.sent += 1;
    } else {
      if (dk) release.run(dk);
      out.skipped.push({ username: u.username, reason: r && r.error === "kein-konnektor" ? "kein-konnektor" : "versand-fehlgeschlagen" });
      if (r && r.error === "kein-konnektor") {
        // Ohne Konnektor scheitert auch jede weitere Mail — nicht einzeln durchprobieren.
        for (const rest of targets.slice(targets.indexOf(u) + 1)) out.skipped.push({ username: rest.username, reason: "kein-konnektor" });
        break;
      }
    }
  }
  return out;
}

module.exports = {
  DEDUPE_MS, defaultsMap, prefsOf, effectiveMail, listForUser, setPrefs, setDefaults,
  validatePrefChanges, plan, deliver, mailFor,
};
