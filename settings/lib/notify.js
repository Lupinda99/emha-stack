// Benachrichtigungen per Mail (Vertrag 4 und 5.3).
//
// Ablauf eines Aufrufs von /api/internal/notify:
//   1. plan():    Empfänger auflösen (Gruppen → Nutzer, Nutzer → E-Mail über Authentik) und
//                 filtern: Auslöser selbst, inaktiv, persönlich abgeschaltet, ohne Adresse,
//                 bereits innerhalb 1 h mit demselben dedupeKey benachrichtigt.
//   2. deliver(): jede Mail einzeln über den zentralen Konnektor senden.
//   3. Posteingang (Kanal „In-App", seit 2026-09-26): plan() liefert zusätzlich `inappTargets`
//      (aktiv, nicht der Auslöser, In-App für dieses Ereignis an); die Route reicht sie mit
//      inboxPayload() an den Kundenstamm weiter. Unabhängig vom Mailweg — auch ohne Konnektor.
// Die Route entscheidet dazwischen, ob sie wartet (≤ 5 Empfänger) oder sofort 202 antwortet.
"use strict";
const crypto = require("crypto");
const { EVENTS, APP_LABELS, getEvent } = require("./events");

const DEDUPE_MS = 60 * 60 * 1000;

// --- Vorgaben und persönliche Wahl ------------------------------------------------------------
// Zwei Kanäle, je Kanal dieselbe Schichtung: Katalog (lib/events.js) → Vorgabe des Admins →
// eigene Wahl des Nutzers. Die Tabellen sind je Kanal getrennt (lib/db.js).
const CHANNELS = {
  mail: { prefs: "notification_prefs", defaults: "notification_defaults", col: "mail" },
  inapp: { prefs: "notification_inapp_prefs", defaults: "notification_inapp_defaults", col: "inapp" },
};
const INAPP_PREFIX = "inapp:";

function channelOf(name) {
  return CHANNELS[name] || CHANNELS.mail;
}

function defaultsMap(db, channel = "mail") {
  const c = channelOf(channel);
  const out = {};
  for (const e of EVENTS) out[e.event] = !!e[c.col];
  for (const row of db.prepare(`SELECT event, ${c.col} AS v FROM ${c.defaults}`).all()) {
    if (row.event in out) out[row.event] = !!row.v;
  }
  return out;
}

function prefsOf(db, username, channel = "mail") {
  const c = channelOf(channel);
  const out = {};
  for (const row of db.prepare(`SELECT event, ${c.col} AS v FROM ${c.prefs} WHERE username = ?`).all(username)) out[row.event] = !!row.v;
  return out;
}

function effective(db, username, event, channel = "mail") {
  const c = channelOf(channel);
  const row = db.prepare(`SELECT ${c.col} AS v FROM ${c.prefs} WHERE username = ? AND event = ?`).get(username, event);
  if (row) return !!row.v;
  return !!defaultsMap(db, channel)[event];
}

function effectiveMail(db, username, event) {
  return effective(db, username, event, "mail");
}

// Liste für „Mein Konto": je Ereignis und Kanal Vorgabe, eigene Wahl, wirksamer Wert. Die Felder
// ohne Präfix (`default`, `own`, `mail`) sind der Mailkanal wie bisher; `inapp*` ist neu.
function listForUser(db, username) {
  const defaults = defaultsMap(db, "mail");
  const prefs = prefsOf(db, username, "mail");
  const inDefaults = defaultsMap(db, "inapp");
  const inPrefs = prefsOf(db, username, "inapp");
  // `external`-Ereignisse (Empfänger ist ein Kunde, kein Mitarbeiter) haben keinen persönlichen Schalter.
  return EVENTS.filter((e) => !e.chatOnly && !e.external).map((e) => ({
    event: e.event,
    app: e.app,
    appLabel: APP_LABELS[e.app] || e.app,
    label: e.label,
    audience: e.audience,
    default: defaults[e.event],
    own: e.event in prefs ? prefs[e.event] : null,
    mail: e.event in prefs ? prefs[e.event] : defaults[e.event],
    inappDefault: inDefaults[e.event],
    inappOwn: e.event in inPrefs ? inPrefs[e.event] : null,
    inapp: e.event in inPrefs ? inPrefs[e.event] : inDefaults[e.event],
  }));
}

// changes: { mail: { event: true|false|null }, inapp: { … } } — null entfernt die eigene Wahl
// (zurück zur Vorgabe). Kommt aus validatePrefChanges().
function setPrefs(db, username, changes) {
  db.transaction(() => {
    for (const [name, c] of Object.entries(CHANNELS)) {
      const up = db.prepare(
        `INSERT INTO ${c.prefs} (username, event, ${c.col}, updated_at) VALUES (?, ?, ?, ?) ` +
          `ON CONFLICT(username, event) DO UPDATE SET ${c.col} = excluded.${c.col}, updated_at = excluded.updated_at`
      );
      const del = db.prepare(`DELETE FROM ${c.prefs} WHERE username = ? AND event = ?`);
      for (const [event, val] of Object.entries((changes && changes[name]) || {})) {
        if (val === null) del.run(username, event);
        else up.run(username, event, val ? 1 : 0, Date.now());
      }
    }
  })();
}

function setDefaults(db, changes, actor) {
  db.transaction(() => {
    for (const [name, c] of Object.entries(CHANNELS)) {
      const up = db.prepare(
        `INSERT INTO ${c.defaults} (event, ${c.col}, updated_at, updated_by) VALUES (?, ?, ?, ?) ` +
          `ON CONFLICT(event) DO UPDATE SET ${c.col} = excluded.${c.col}, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
      );
      for (const [event, val] of Object.entries((changes && changes[name]) || {})) up.run(event, val ? 1 : 0, Date.now(), actor);
    }
  })();
}

// Vorgaben beider Kanäle in einer flachen Sicht fürs Protokoll: `event` = Mail, `inapp:event` = In-App.
function defaultsSnapshot(db) {
  const out = { ...defaultsMap(db, "mail") };
  for (const [event, v] of Object.entries(defaultsMap(db, "inapp"))) out[INAPP_PREFIX + event] = v;
  return out;
}

// Eingaben der beiden Schalter-Routen prüfen (Bauregel 16): nur bekannte Ereignisse, nur bool/null.
// Schlüssel `event` meint den Mailkanal (wie bisher), `inapp:event` den Kanal „In-App".
function validatePrefChanges(input, { allowNull }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { errors: { body: "Objekt { event: true|false } erwartet." } };
  const value = { mail: {}, inapp: {} };
  for (const [key, val] of Object.entries(input)) {
    const inapp = key.startsWith(INAPP_PREFIX);
    const event = inapp ? key.slice(INAPP_PREFIX.length) : key;
    if (!getEvent(event)) return { errors: { [key]: "Unbekanntes Ereignis." } };
    if (val === true || val === false || (allowNull && val === null)) value[inapp ? "inapp" : "mail"][event] = val;
    else return { errors: { [key]: allowNull ? "true, false oder null." : "true oder false." } };
  }
  return { value };
}

// --- Versand ------------------------------------------------------------------------------------
function dedupeHash(n, username) {
  return crypto.createHash("sha256").update(`${n.app}|${n.event}|${n.dedupeKey}|${username}`).digest("hex");
}

// n: validateNotify().value. Liefert { targets:[{username,name,email}], skipped:[{username,reason}] }.
// groupMemberAllowed (optional, async (username, n, member) → bool; member = Verzeichniseintrag samt
// uid): Kundenkreis (Spec „Rechte je Kunde" 4.5; n.customerId = zentrale Kundenkennung) —
// gilt nur für Empfänger, die über eine GRUPPE kommen. Einzeln genannte Benutzer hat die App selbst
// ausgewählt und gefiltert; wer auch einzeln genannt ist, bleibt deshalb drin.
async function plan(db, n, { directory, now = Date.now(), groupMemberAllowed = null }) {
  const skipped = [];
  const candidates = new Map();
  for (const username of n.users) {
    const u = await directory.user(username);
    if (!u) skipped.push({ username, reason: "unbekannt" });
    else candidates.set(u.username, u);
  }
  const outOfScope = new Set();
  for (const group of n.groups) {
    const members = await directory.groupMembers(group);
    for (const u of members) {
      if (candidates.has(u.username) || outOfScope.has(u.username)) continue;
      if (groupMemberAllowed && !(await groupMemberAllowed(u.username, n, u))) {
        outOfScope.add(u.username);
        skipped.push({ username: u.username, reason: "kundenkreis" });
        continue;
      }
      candidates.set(u.username, u);
    }
  }
  db.prepare("DELETE FROM notify_dedupe WHERE ts < ?").run(now - DEDUPE_MS);
  const seenDedupe = db.prepare("SELECT 1 FROM notify_dedupe WHERE key = ? AND ts >= ?");
  const targets = [];
  // Den Auslöser überspringen, außer das Ereignis verlangt es ausdrücklich (events.js notifyActor).
  const ev = getEvent(n.event);
  // Manche Apps (doku) melden den Auslöser als E-Mail (X-Authentik-Email) statt als Username.
  const actor = String(n.actor || "").toLowerCase();
  const isSelf = (u) => !(ev && ev.notifyActor) && !!actor
    && (String(u.username || "").toLowerCase() === actor || (!!u.email && u.email.toLowerCase() === actor));
  // Kanal „In-App": dieselben Kandidaten, eigene Filter — keine Adresse nötig, kein Mail-Dedupe
  // (der Posteingang im Kundenstamm entdoppelt selbst über den dedupeKey).
  const inappTargets = [];
  for (const u of candidates.values()) {
    if (isSelf(u)) continue;
    if (!u.isActive) continue;
    if (effective(db, u.username, n.event, "inapp")) inappTargets.push(u.username);
  }
  for (const u of candidates.values()) {
    if (isSelf(u)) skipped.push({ username: u.username, reason: "selbst-ausgeloest" });
    else if (!u.isActive) skipped.push({ username: u.username, reason: "inaktiv" });
    else if (!effectiveMail(db, u.username, n.event)) skipped.push({ username: u.username, reason: "abgeschaltet" });
    else if (!u.email) skipped.push({ username: u.username, reason: "keine-adresse" });
    else if (n.dedupeKey && seenDedupe.get(dedupeHash(n, u.username), now - DEDUPE_MS)) skipped.push({ username: u.username, reason: "dedupe" });
    else targets.push(u);
  }
  return { targets, skipped, inappTargets };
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

// Meldung für den Posteingang der Glocke (customers `POST /api/internal/inbox`). Dieselben Angaben
// wie die Mail — Betreff, erste Zeile des Textes, Link —, nie Anhänge. Liefert null, wenn niemand
// sie per In-App bekommen will.
function inboxPayload(n, usernames) {
  if (!Array.isArray(usernames) || usernames.length === 0) return null;
  const ev = getEvent(n.event);
  const firstLine = String(n.text || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
  // customerId (zentrale Kennung) steht IMMER im Rumpf, ohne Kunden ausdrücklich null: der Kundenstamm
  // filtert damit beim Lesen nach Kundenkreis; fehlt der Schlüssel, gilt die Zeile als „alt" (unsichtbar
  // für beschränkte Konten).
  const body = { app: n.app, event: n.event, label: ev ? ev.label : n.event, title: n.subject, text: firstLine.slice(0, 300), users: usernames, customerId: n.customerId || null };
  if (n.url) body.url = n.url;
  if (n.dedupeKey) body.dedupeKey = n.dedupeKey;
  return body;
}

module.exports = {
  DEDUPE_MS, CHANNELS, INAPP_PREFIX, defaultsMap, defaultsSnapshot, prefsOf, effective, effectiveMail, listForUser,
  setPrefs, setDefaults, validatePrefChanges, plan, deliver, mailFor, inboxPayload, settingsUrl,
};
