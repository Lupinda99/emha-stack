// stack-events — Client-Bibliothek für die zentrale Ereignisbasis `stack.event/1`.
//
// KANONISCHE FASSUNG: customers/client/stack-events.js. Jede anbindende App hält eine
// BYTE-IDENTISCHE Kopie unter <app>/lib/stack-events.js (getrennte Images, kein geteiltes
// Dateisystem). customers/test/client-copies.test.js vergleicht die Kopien mit dieser Datei —
// wer hier etwas ändert, kopiert sie in jede angebundene App, sonst bricht die CI.
//
// Keine npm-Abhängigkeit, nur Node-20-Standard (fetch, AbortController, crypto.randomUUID).
//
// Modell: transaktionale Outbox. `emit()` schreibt das Ereignis SYNCHRON in die lokale Tabelle
// `event_outbox` (bei SQLite also in dieselbe Transaktion wie die Fachänderung) und kehrt sofort
// zurück. Ein Ereignis darf eine Ticketanlage nie scheitern lassen; umgekehrt darf ein Ereignis
// nie ohne die Fachänderung existieren. Der Versand läuft im Hintergrund alle `intervalMs` im
// Batch gegen `POST <baseUrl>/api/internal/events`; `event_id` ist der Idempotenzschlüssel, ein
// doppelt zugestelltes Ereignis ist dort ein No-Op.
//
// Backoff 15 s → 1 min → 5 min → 30 min, nach MAX_ATTEMPTS Versuchen wird `dead_at` gesetzt.
// Tote Einträge werden NICHT gelöscht: sie sind ein Befund für das Abgleich-Dashboard des
// Kundenstamms (`reconcile_findings`, kind `sync-fehler`).
//
// Geheimnisse haben in einem Ereignis nichts verloren — ein Dead-Letter-Eintrag lebt lange.
// `validateEvent()` weist `data`-Schlüssel ab, die auf password|secret|token|key|credential
// passen, begrenzt `data` auf 4 KB und Tiefe 3 und prüft `type` gegen den festen Katalog.
//
// VERTRAG (Ausbau Ereignis-Rückgrat, 2026-10-01):
//   - Ereignisse sind ANZEIGE (Timeline, Webhooks, Attention), KEIN Audit. Beweis bleibt in den
//     Audit-Tabellen der Apps (doku audit_log, customers changes, tickets ticket_events …).
//   - EVENT_CATALOG ist die eine Liste aller Typen: { type, title, producer, severity, fields, perm }.
//     `producer` ist die einzige App, die den Typ senden darf (geprüft beim Ingest in customers und
//     schon beim emit()); `fields` sind Pflichtfelder in `data` mit ihrem Typ; `perm` ist das Recht,
//     das der Besitzer eines Webhooks für diesen Typ braucht (null = jeder, der die App sehen darf).
//   - In `data` nur Kennungen, Zähler, Zustände und kurze Bezeichnungen: keine Geheimnisse, keine
//     Zugangsdaten-Inhalte (nur Verweise), keine freien Nutzertexte über 500 Zeichen.
//   - `subject.ref` ist die app-übergreifende Kennung `emha:<app>:<typ>:<id>` (Format aus P4).
//   - Jeder Versand meldet den Zustand der eigenen Outbox mit (`outbox: {pending, dead, …}`), auch
//     als Herzschlag ohne Ereignisse; customers zeigt daraus die Karte „Ereignisse" in settings und
//     den Attention-Eintrag „Ereignisse nicht zugestellt". Antwortet customers mit
//     `retryDead: true`, stellt die App ihre toten Einträge erneut zu (Knopf „Erneut zustellen").
//   - Je App zwei interne Routen über `outboxHandlers()`: GET /api/internal/events/outbox-status
//     und POST /api/internal/events/outbox-retry — eingehängt hinter der vorhandenen Internal-Auth
//     der App.
//
// Benutzung:
//
//   const { createEventEmitter, sqliteOutbox } = require("./lib/stack-events");
//   const events = createEventEmitter({
//     app: "tickets",
//     baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
//     secret: process.env.CUSTOMERS_INTERNAL_SECRET,
//     adapter: sqliteOutbox(db),
//   });
//   await events.start();
//   db.transaction(() => { insertTicket(); events.emit({ type: "ticket.created", … }); })();
"use strict";

const crypto = require("crypto");
// Dienst-Token für den Kundenstamm (Paket service-auth); Kopie von service-auth.js liegt daneben.
const { serviceHeaders } = require("./service-auth");

const SCHEMA = "stack.event/1";
const DEFAULT_INTERVAL_MS = 15000;
const DEFAULT_TIMEOUT_MS = 3000;
const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 8;
// Nach dem letzten Wert wird der letzte Abstand wiederholt, bis MAX_ATTEMPTS erreicht ist.
const BACKOFF_MS = [15000, 60000, 300000, 1800000];

const MAX_DATA_BYTES = 4096;
const MAX_DATA_DEPTH = 3;
const MAX_STRING = 300;
const MAX_URL = 500;
// Freie Texte in `data` (Titel, Namen, Fehlermeldungen) — länger ist kein Anzeigewert mehr.
const MAX_DATA_STRING = 500;
// Herzschlag ohne Ereignisse: so erfährt customers auch von Apps, die gerade nichts senden, wie
// es um ihre Outbox steht. 0 schaltet ihn ab.
const DEFAULT_REPORT_MS = 5 * 60 * 1000;
const DEFAULT_PATH = "/api/internal/events";
// Kennung über App-Grenzen (P4 objektref): emha:<app>:<typ>:<id>.
const REF_RE = /^emha:[a-z-]{2,20}:[a-z_]{2,30}:[A-Za-z0-9_-]{1,64}$/;

// Fester Katalog. Ohne ihn wird die Ereignisbasis zum Ablagefach; ein unbekannter Typ ist ein
// Fehler des Aufrufers, kein Grund, ihn stillschweigend zu speichern.
//   severity: ok | info | warning | critical — die Timeline zeigt dazu Zeichen UND Wort.
//   fields:   Pflichtfelder in `data` → "string" | "number" | "boolean" | "array".
//   perm:     Recht des Webhook-Besitzers in tickets (lib/webhooks.js); null = keins nötig.
//             Ticket-Typen prüft tickets zusätzlich je Ticket (Sichtbarkeit wie in der Liste).
const EVENT_CATALOG = [
  // Kundenstamm
  { type: "customer.created", title: "Kunde angelegt", producer: "customers", severity: "info", fields: {}, perm: null },
  { type: "customer.updated", title: "Kunde geändert", producer: "customers", severity: "info", fields: {}, perm: null },
  { type: "customer.merged", title: "Kunde zusammengeführt", producer: "customers", severity: "info", fields: {}, perm: null },
  { type: "customer.deleted", title: "In den Papierkorb gelegt", producer: "customers", severity: "warning", fields: {}, perm: null },
  { type: "customer.restored", title: "Wiederhergestellt", producer: "customers", severity: "ok", fields: {}, perm: null },
  { type: "customer.purged", title: "Endgültig gelöscht", producer: "customers", severity: "warning", fields: {}, perm: null },
  // P13 on-offboarding: Einrichtung abgeschlossen (customers, letzter Pflichtschritt der Karte
  // „Einrichtung") / Abbau-Checkliste abgeschlossen (doku, Offboarding vollständig).
  { type: "customer.onboarded", title: "Einrichtung abgeschlossen", producer: "customers", severity: "ok", fields: { steps: "array" }, perm: null },
  { type: "customer.offboarded", title: "Abbau abgeschlossen", producer: "doku", severity: "info", fields: {}, perm: null },
  { type: "events.dead_letter", title: "Ereignisse nicht zugestellt", producer: "customers", severity: "warning", fields: { app: "string", count: "number" }, perm: "einstellungen.verwalten" },
  // Service Desk
  { type: "ticket.created", title: "Ticket angelegt", producer: "tickets", severity: "info", fields: {}, perm: null },
  { type: "ticket.closed", title: "Ticket geschlossen", producer: "tickets", severity: "ok", fields: {}, perm: null },
  { type: "ticket.sla_at_risk", title: "SLA in Gefahr", producer: "tickets", severity: "warning", fields: {}, perm: null },
  { type: "ticket.assigned", title: "Ticket zugewiesen", producer: "tickets", severity: "info", fields: { number: "string", assignee: "string" }, perm: null },
  { type: "ticket.commented", title: "Ticket kommentiert", producer: "tickets", severity: "info", fields: { number: "string", internal: "boolean" }, perm: null },
  { type: "ticket.csat_answered", title: "Zufriedenheit bewertet", producer: "tickets", severity: "info", fields: { number: "string", score: "number" }, perm: null },
  { type: "ticket.recurrence_detected", title: "Wiederkehrende Störung erkannt", producer: "tickets", severity: "info", fields: { kind: "string", count: "number" }, perm: null },
  // Monitoring
  { type: "monitor.failed", title: "Monitor meldet Ausfall", producer: "status", severity: "critical", fields: {}, perm: null },
  { type: "monitor.recovered", title: "Monitor wieder in Ordnung", producer: "status", severity: "ok", fields: {}, perm: null },
  { type: "backup.heartbeat.missed", title: "Backup ohne Signal", producer: "status", severity: "warning", fields: {}, perm: null },
  // Dokumentation / RMM
  { type: "device.offline", title: "Gerät offline", producer: "doku", severity: "warning", fields: { device: "string" }, perm: "rmm.view" },
  { type: "device.online", title: "Gerät wieder online", producer: "doku", severity: "ok", fields: { device: "string" }, perm: "rmm.view" },
  { type: "device.created", title: "Gerät angelegt", producer: "doku", severity: "info", fields: { device: "string" }, perm: "rmm.view" },
  { type: "device.linked", title: "Gerät mit Agent verknüpft", producer: "doku", severity: "info", fields: { device: "string" }, perm: "rmm.view" },
  { type: "alarm.raised", title: "Alarm ausgelöst", producer: "doku", severity: "warning", fields: { alarm: "string", severity: "string" }, perm: "rmm.view" },
  { type: "alarm.resolved", title: "Alarm aufgelöst", producer: "doku", severity: "ok", fields: { alarm: "string" }, perm: "rmm.view" },
  { type: "backup.failed", title: "Datensicherung fehlgeschlagen", producer: "doku", severity: "critical", fields: { alarm: "string" }, perm: "rmm.view" },
  { type: "backup.ok_again", title: "Datensicherung wieder in Ordnung", producer: "doku", severity: "ok", fields: { alarm: "string" }, perm: "rmm.view" },
  { type: "av.threat", title: "Virenschutz: Bedrohung erkannt", producer: "doku", severity: "critical", fields: { count: "number" }, perm: "rmm.view" },
  { type: "patch.failed", title: "Update-Installation fehlgeschlagen", producer: "doku", severity: "warning", fields: { count: "number" }, perm: "rmm.view" },
  { type: "device.health_dropped", title: "Gesundheitsscore unter 60", producer: "doku", severity: "warning", fields: { device: "string", score: "number" }, perm: "rmm.view" },
  // Grundschutz (Paket G2): nur bei NEUER Abweichung einer Soll-Vorgabe mit Schwere hoch.
  { type: "policy.deviation", title: "Grundschutz: neue Abweichung", producer: "doku", severity: "warning", fields: { device: "string", rule: "string" }, perm: "rmm.view" },
  // Köderdateien (Paket H4, Agent 2.8): erste Meldung einer Auslösung und Wechsel der Isolierung. Nur der
  // Dateiname des Köders, nie Pfad oder Benutzer.
  { type: "rmm.canary_triggered", title: "Köderdatei ausgelöst (Ransomware-Verdacht)", producer: "doku", severity: "critical", fields: { device: "string", file: "string" }, perm: "rmm.view" },
  // Wartung-Delta (G1): ein Wartungsfenster (Gerät, Standort oder Kunde; einzeln oder Termin einer Serie) beginnt / endet.
  { type: "maintenance.started", title: "Wartung begonnen", producer: "doku", severity: "info", fields: { scope: "string", target: "string" }, perm: "rmm.view" },
  { type: "maintenance.ended", title: "Wartung beendet", producer: "doku", severity: "ok", fields: { scope: "string", target: "string" }, perm: "rmm.view" },
  // P2 timeline (2026-10-02): Geräte-Ereignisse aus Inventar und Messwerten (doku lib/device-events.js).
  // Programme vollständig (Name, Version, Hersteller), damit eine Automatik darauf reagieren kann.
  { type: "device.rebooted", title: "Gerät neu gestartet", producer: "doku", severity: "info", fields: { device: "string" }, perm: "rmm.view" },
  { type: "hardware.changed", title: "Hardware geändert", producer: "doku", severity: "info", fields: { device: "string", field: "string" }, perm: "rmm.view" },
  { type: "software.installed", title: "Programm installiert", producer: "doku", severity: "info", fields: { device: "string", name: "string", version: "string" }, perm: "rmm.view" },
  { type: "software.removed", title: "Programm entfernt", producer: "doku", severity: "info", fields: { device: "string", name: "string", version: "string" }, perm: "rmm.view" },
  // Paket api-rmm (2026-10-02): Befehl von Hand bzw. über die API fertig, Joblauf fertig — Zustand und
  // Exit-Code, nie die Ausgabe.
  { type: "command.finished", title: "Befehl abgeschlossen", producer: "doku", severity: "info", fields: { device: "string", command: "string", status: "string" }, perm: "rmm.view" },
  { type: "job.finished", title: "Joblauf abgeschlossen", producer: "doku", severity: "info", fields: { job: "string", status: "string" }, perm: "rmm.view" },
  { type: "credential.viewed", title: "Zugangsdaten eingesehen", producer: "doku", severity: "info", fields: { record: "string" }, perm: "doku.secrets" },
  // Signierte Befehle (Paket H2): Signatur abgelehnt — vom Server beim Annehmen oder vom Gerät (Agent 2.8)
  // in „erzwingen". class = Klasse aus Signaturformat v1 §4 (invalid, unknown_key, mismatch …), by = server|agent.
  { type: "rmm.signature_rejected", title: "Signatur abgelehnt", producer: "doku", severity: "warning", fields: { device: "string", class: "string" }, perm: "rmm.view" },
  // Wissen
  { type: "knowledge.created", title: "Wissenseintrag angelegt", producer: "know", severity: "info", fields: { entry: "string" }, perm: "know.lesen" },
  { type: "knowledge.updated", title: "Wissenseintrag geändert", producer: "know", severity: "info", fields: { entry: "string" }, perm: "know.lesen" },
  { type: "knowledge.review_due", title: "Wissenseintrag: Prüfung fällig", producer: "know", severity: "warning", fields: { entry: "string", dueSince: "string" }, perm: "know.lesen" },
  // Dateiversand
  { type: "share.created", title: "Freigabe angelegt", producer: "share", severity: "info", fields: { kind: "string" }, perm: "share.alle-sehen" },
  { type: "share.downloaded", title: "Freigabe heruntergeladen", producer: "share", severity: "info", fields: { kind: "string" }, perm: "share.alle-sehen" },
  // Passwörter (Einmal-Links)
  { type: "secret.viewed", title: "Einmal-Geheimnis abgerufen", producer: "pass", severity: "info", fields: { reads: "number" }, perm: "pass.alle-sehen" },
  // Einstellungen
  { type: "user.role_changed", title: "Rollen eines Nutzers geändert", producer: "settings", severity: "warning", fields: { after: "array" }, perm: "einstellungen.verwalten" },
  // Kundenportal
  { type: "portal.login", title: "Anmeldung im Kundenportal", producer: "portal", severity: "info", fields: {}, perm: "customers.portal" },
  { type: "portal.request", title: "Anfrage über das Kundenportal", producer: "portal", severity: "info", fields: { ticket: "string" }, perm: "customers.portal" },
  // Runbooks
  { type: "runbook.started", title: "Runbook-Durchlauf gestartet", producer: "runbooks", severity: "info", fields: { run: "string" }, perm: "runbooks.ausfuehren" },
  { type: "runbook.finished", title: "Runbook-Durchlauf beendet", producer: "runbooks", severity: "ok", fields: { run: "string", outcome: "string" }, perm: "runbooks.ausfuehren" },
];
const EVENT_TYPES = EVENT_CATALOG.map((e) => e.type);
const CATALOG_BY_TYPE = new Map(EVENT_CATALOG.map((e) => [e.type, e]));
const PRODUCERS = [...new Set(EVENT_CATALOG.map((e) => e.producer))];
const SEVERITIES = ["ok", "info", "warning", "critical"];
// Anzeigename der Erzeuger für Webhook-Auswahl und Timeline-Filter.
const PRODUCER_LABELS = {
  customers: "Kundenstamm", tickets: "Service Desk", status: "Monitoring", doku: "Dokumentation",
  know: "Wissen", share: "Dateiversand", pass: "Passwörter", settings: "Einstellungen",
  portal: "Kundenportal", runbooks: "Runbooks",
};

function catalogEntry(type) {
  return CATALOG_BY_TYPE.get(String(type || "")) || null;
}

const ACTOR_KINDS = ["user", "system", "agent"];
const FORBIDDEN_KEY_RE = /password|secret|token|key|credential/i;
// Erlaubte Felder des Schemas. Alles andere wird ABGEWIESEN, nicht ignoriert (Allowlist).
const EVENT_FIELDS = ["schema", "event_id", "type", "ts", "customer_id", "actor", "subject", "data"];
const ACTOR_FIELDS = ["kind", "name"];
const SUBJECT_FIELDS = ["type", "id", "label", "url", "ref"];

// --- Validierung -----------------------------------------------------------------------------------
function line(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}

function extraKeys(obj, allowed) {
  return Object.keys(obj || {}).filter((k) => !allowed.includes(k));
}

function httpUrl(value) {
  if (typeof value !== "string" || !value || value.length > MAX_URL) return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

// Tiefe zählt das Wurzelobjekt als 1. { a: { b: { c: 1 } } } hat Tiefe 3.
function depthOf(value, level = 1) {
  if (!value || typeof value !== "object") return level - 1;
  let max = level;
  for (const v of Array.isArray(value) ? value : Object.values(value)) {
    if (v && typeof v === "object") max = Math.max(max, depthOf(v, level + 1));
  }
  return max;
}

function forbiddenKey(value) {
  if (!value || typeof value !== "object") return null;
  for (const [k, v] of Object.entries(value)) {
    if (!Array.isArray(value) && FORBIDDEN_KEY_RE.test(k)) return k;
    const deeper = forbiddenKey(v);
    if (deeper) return deeper;
  }
  return null;
}

// Erster String in `data`, der länger ist als MAX_DATA_STRING (Pfad zur Fehlermeldung) — freie
// Nutzertexte gehören nicht in ein Ereignis, nur ihr Verweis.
function longString(value, path = "data") {
  if (typeof value === "string") return value.length > MAX_DATA_STRING ? path : null;
  if (!value || typeof value !== "object") return null;
  for (const [k, v] of Object.entries(value)) {
    const hit = longString(v, Array.isArray(value) ? `${path}[${k}]` : `${path}.${k}`);
    if (hit) return hit;
  }
  return null;
}

function typeOfField(v) {
  if (Array.isArray(v)) return "array";
  return typeof v;
}

// Pflichtfelder laut Katalog: fehlt eines oder hat es den falschen Typ → Fehlertext.
function missingField(entry, data) {
  for (const [name, kind] of Object.entries(entry.fields || {})) {
    if (!Object.prototype.hasOwnProperty.call(data, name) || data[name] === null || data[name] === undefined) {
      return `Pflichtfeld fehlt: data.${name}`;
    }
    if (typeOfField(data[name]) !== kind) return `data.${name} muss vom Typ ${kind} sein`;
    if (kind === "string" && !String(data[name]).trim()) return `Pflichtfeld fehlt: data.${name}`;
    if (kind === "number" && !Number.isFinite(data[name])) return `data.${name} muss eine Zahl sein`;
  }
  return null;
}

// Liefert { error } ODER { value } — nie beides. `value` ist das vollständige, normalisierte
// Ereignis; der Aufrufer darf nichts mehr ergänzen. Mit `app` prüft die Funktion zusätzlich, dass
// genau diese App den Typ senden darf (Katalog `producer`).
function validateEvent(raw, { app } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Ereignis fehlt" };
  const unknown = extraKeys(raw, EVENT_FIELDS);
  if (unknown.length) return { error: `Unbekanntes Feld: ${unknown[0]}` };
  if (raw.schema != null && raw.schema !== SCHEMA) return { error: `Unbekanntes Schema: ${String(raw.schema).slice(0, 40)}` };

  const type = line(raw.type, 60);
  const entry = catalogEntry(type);
  if (!entry) return { error: `Unbekannter Ereignistyp: ${type || "(leer)"}` };
  if (app && entry.producer !== app) return { error: `Ereignistyp ${type} gehört zu ${entry.producer}, nicht zu ${String(app).slice(0, 32)}` };

  let eventId = typeof raw.event_id === "string" ? raw.event_id.trim() : "";
  if (!eventId) eventId = crypto.randomUUID();
  if (eventId.length > 64 || !/^[A-Za-z0-9_.:-]+$/.test(eventId)) return { error: "event_id ist keine gültige Kennung" };

  let ts = typeof raw.ts === "string" ? raw.ts.trim() : "";
  if (!ts) ts = new Date().toISOString();
  const tsMs = Date.parse(ts);
  if (!Number.isFinite(tsMs)) return { error: "ts ist kein gültiger Zeitstempel" };
  ts = new Date(tsMs).toISOString();

  const customerId = raw.customer_id == null ? null : line(raw.customer_id, 64) || null;

  const actorRaw = raw.actor == null ? {} : raw.actor;
  if (typeof actorRaw !== "object" || Array.isArray(actorRaw)) return { error: "actor muss ein Objekt sein" };
  const actorUnknown = extraKeys(actorRaw, ACTOR_FIELDS);
  if (actorUnknown.length) return { error: `Unbekanntes Feld in actor: ${actorUnknown[0]}` };
  const actorKind = line(actorRaw.kind, 20) || "system";
  if (!ACTOR_KINDS.includes(actorKind)) return { error: `Unbekannte actor.kind: ${actorKind}` };
  const actorName = line(actorRaw.name, 150) || null;

  const subjectRaw = raw.subject == null ? {} : raw.subject;
  if (typeof subjectRaw !== "object" || Array.isArray(subjectRaw)) return { error: "subject muss ein Objekt sein" };
  const subjectUnknown = extraKeys(subjectRaw, SUBJECT_FIELDS);
  if (subjectUnknown.length) return { error: `Unbekanntes Feld in subject: ${subjectUnknown[0]}` };
  const subject = {
    type: line(subjectRaw.type, 40) || null,
    id: line(subjectRaw.id, 64) || null,
    label: line(subjectRaw.label, MAX_STRING) || null,
    url: httpUrl(subjectRaw.url),
  };
  if (subjectRaw.ref != null && subjectRaw.ref !== "") {
    const ref = String(subjectRaw.ref).trim();
    if (!REF_RE.test(ref)) return { error: "subject.ref ist keine gültige Kennung (emha:<app>:<typ>:<id>)" };
    subject.ref = ref;
  }

  const data = raw.data == null ? {} : raw.data;
  if (typeof data !== "object" || Array.isArray(data)) return { error: "data muss ein Objekt sein" };
  const bad = forbiddenKey(data);
  if (bad) return { error: `data darf kein Feld „${bad}“ enthalten (mögliches Geheimnis)` };
  if (depthOf(data) > MAX_DATA_DEPTH) return { error: `data ist tiefer als ${MAX_DATA_DEPTH} Ebenen verschachtelt` };
  let dataJson;
  try {
    dataJson = JSON.stringify(data);
  } catch {
    return { error: "data ist nicht serialisierbar" };
  }
  if (Buffer.byteLength(dataJson, "utf8") > MAX_DATA_BYTES) return { error: `data ist größer als ${MAX_DATA_BYTES} Byte` };
  const tooLong = longString(data);
  if (tooLong) return { error: `${tooLong} ist länger als ${MAX_DATA_STRING} Zeichen (freier Text gehört nicht ins Ereignis)` };
  const missing = missingField(entry, data);
  if (missing) return { error: missing };

  return {
    value: {
      schema: SCHEMA,
      event_id: eventId,
      type,
      ts,
      customer_id: customerId,
      actor: { kind: actorKind, name: actorName },
      subject,
      data,
    },
  };
}

function backoffFor(attempts) {
  const i = Math.max(0, Math.min(attempts - 1, BACKOFF_MS.length - 1));
  return BACKOFF_MS[i];
}

// --- Outbox-Adapter ---------------------------------------------------------------------------------
// Ein Adapter kapselt die lokale Tabelle `event_outbox`. Methoden dürfen synchron ODER
// Promise-basiert sein; die Bibliothek awaitet grundsätzlich — außer bei `enqueue`, das bei SQLite
// synchron in der Transaktion des Aufrufers laufen MUSS.
//
//   init()                      -> Tabelle anlegen (idempotent)
//   enqueue(row)                -> { event_id, payload_json, next_try_at }
//   due(now, limit)             -> [{ event_id, payload_json, attempts }]
//   remove(eventIds)            -> void  (erfolgreich zugestellt)
//   fail(eventIds, patch)       -> void  ({ attempts, next_try_at, dead_at, last_error })
//   counts()                    -> { pending, dead }
//   deadLetters(limit)          -> [{ event_id, attempts, dead_at, last_error }] (neueste zuerst)
//   revive(now)                 -> Anzahl  (tote Einträge wieder fällig: „Erneut zustellen")

function quoteIdent(name) {
  const s = String(name);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) throw new Error(`Ungültiger Bezeichner: ${s}`);
  return `"${s}"`;
}

function sqliteOutbox(db, { table = "event_outbox" } = {}) {
  const t = quoteIdent(table);
  return {
    kind: "sqlite",
    init() {
      db.exec(`CREATE TABLE IF NOT EXISTS ${t} (
  event_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at INTEGER NOT NULL,
  dead_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_${table}_due ON ${table}(dead_at, next_try_at);`);
    },
    enqueue(row) {
      db.prepare(
        `INSERT INTO ${t} (event_id, payload_json, attempts, next_try_at, created_at)
         VALUES (?, ?, 0, ?, ?) ON CONFLICT(event_id) DO NOTHING`
      ).run(row.event_id, row.payload_json, row.next_try_at, row.created_at);
      return row;
    },
    due(now, limit) {
      return db
        .prepare(`SELECT event_id, payload_json, attempts FROM ${t} WHERE dead_at IS NULL AND next_try_at <= ? ORDER BY created_at ASC LIMIT ?`)
        .all(now, limit);
    },
    remove(eventIds) {
      const stmt = db.prepare(`DELETE FROM ${t} WHERE event_id = ?`);
      db.transaction(() => { for (const id of eventIds) stmt.run(id); })();
    },
    fail(eventIds, patch) {
      const stmt = db.prepare(`UPDATE ${t} SET attempts = ?, next_try_at = ?, dead_at = ?, last_error = ? WHERE event_id = ?`);
      db.transaction(() => {
        for (const id of eventIds) stmt.run(patch.attempts, patch.next_try_at, patch.dead_at || null, patch.last_error || null, id);
      })();
    },
    counts() {
      const pending = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE dead_at IS NULL`).get().n;
      const dead = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE dead_at IS NOT NULL`).get().n;
      return { pending, dead };
    },
    // Für das Abgleich-Dashboard: tote Einträge bleiben stehen und werden gemeldet, nie gelöscht.
    deadLetters(limit = 50) {
      return db.prepare(`SELECT event_id, attempts, dead_at, last_error FROM ${t} WHERE dead_at IS NOT NULL ORDER BY dead_at DESC LIMIT ?`).all(limit);
    },
    revive(now) {
      return db.prepare(`UPDATE ${t} SET attempts = 0, next_try_at = ?, dead_at = NULL WHERE dead_at IS NOT NULL`).run(now).changes;
    },
  };
}

function pgOutbox(pool, { table = "event_outbox" } = {}) {
  const t = quoteIdent(table);
  return {
    kind: "pg",
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${t} (
  event_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at BIGINT NOT NULL,
  dead_at BIGINT,
  last_error TEXT,
  created_at BIGINT NOT NULL
)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${table}_due ON ${table} (dead_at, next_try_at)`);
    },
    // Postgres kennt keine synchrone Einfügung — der Aufrufer reicht seinen Transaktions-Client
    // über `client` herein, damit das Ereignis in derselben Transaktion wie die Fachänderung landet.
    enqueue(row, { client } = {}) {
      const target = client || pool;
      return target.query(
        `INSERT INTO ${t} (event_id, payload_json, attempts, next_try_at, created_at)
         VALUES ($1, $2, 0, $3, $4) ON CONFLICT (event_id) DO NOTHING`,
        [row.event_id, row.payload_json, row.next_try_at, row.created_at]
      );
    },
    async due(now, limit) {
      const r = await pool.query(
        `SELECT event_id, payload_json, attempts FROM ${t} WHERE dead_at IS NULL AND next_try_at <= $1 ORDER BY created_at ASC LIMIT $2`,
        [now, limit]
      );
      return r.rows;
    },
    async remove(eventIds) {
      await pool.query(`DELETE FROM ${t} WHERE event_id = ANY($1::text[])`, [eventIds]);
    },
    async fail(eventIds, patch) {
      await pool.query(
        `UPDATE ${t} SET attempts = $1, next_try_at = $2, dead_at = $3, last_error = $4 WHERE event_id = ANY($5::text[])`,
        [patch.attempts, patch.next_try_at, patch.dead_at || null, patch.last_error || null, eventIds]
      );
    },
    async counts() {
      const r = await pool.query(`SELECT COUNT(*) FILTER (WHERE dead_at IS NULL) AS pending, COUNT(*) FILTER (WHERE dead_at IS NOT NULL) AS dead FROM ${t}`);
      return { pending: Number(r.rows[0].pending) || 0, dead: Number(r.rows[0].dead) || 0 };
    },
    async deadLetters(limit = 50) {
      const r = await pool.query(`SELECT event_id, attempts, dead_at, last_error FROM ${t} WHERE dead_at IS NOT NULL ORDER BY dead_at DESC LIMIT $1`, [limit]);
      return r.rows.map((row) => ({ ...row, dead_at: row.dead_at == null ? null : Number(row.dead_at) }));
    },
    async revive(now) {
      const r = await pool.query(`UPDATE ${t} SET attempts = 0, next_try_at = $1, dead_at = NULL WHERE dead_at IS NOT NULL`, [now]);
      return r.rowCount || 0;
    },
  };
}

// Outbox in einer JSON-Datei — für Apps ohne Datenbank (share). Jede Änderung schreibt die Datei
// synchron über eine temporäre Datei und rename() (atomar auf demselben Dateisystem). Gedacht für
// wenige Ereignisse je Minute; `maxRows` begrenzt die Datei — darüber fallen die ältesten offenen
// Einträge heraus, tote bleiben bis zuletzt stehen (sie sind der Befund).
function fileOutbox(file, { maxRows = 5000, fsImpl } = {}) {
  const fs = fsImpl || require("fs");
  const path = require("path");
  function load() {
    try {
      const rows = JSON.parse(fs.readFileSync(file, "utf8"));
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }
  function save(rows) {
    let list = rows;
    if (list.length > maxRows) {
      const dead = list.filter((r) => r.dead_at != null);
      const live = list.filter((r) => r.dead_at == null);
      list = [...live, ...dead].slice(-maxRows);
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list));
    fs.renameSync(tmp, file);
  }
  return {
    kind: "file",
    init() {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) save([]);
    },
    enqueue(row) {
      const rows = load();
      if (!rows.some((r) => r.event_id === row.event_id)) {
        rows.push({ event_id: row.event_id, payload_json: row.payload_json, attempts: 0, next_try_at: row.next_try_at, dead_at: null, last_error: null, created_at: row.created_at });
        save(rows);
      }
      return row;
    },
    due(now, limit) {
      return load()
        .filter((r) => r.dead_at == null && r.next_try_at <= now)
        .sort((a, b) => a.created_at - b.created_at)
        .slice(0, limit)
        .map((r) => ({ event_id: r.event_id, payload_json: r.payload_json, attempts: r.attempts }));
    },
    remove(eventIds) {
      const drop = new Set(eventIds);
      save(load().filter((r) => !drop.has(r.event_id)));
    },
    fail(eventIds, patch) {
      const ids = new Set(eventIds);
      save(load().map((r) => (ids.has(r.event_id)
        ? { ...r, attempts: patch.attempts, next_try_at: patch.next_try_at, dead_at: patch.dead_at || null, last_error: patch.last_error || null }
        : r)));
    },
    counts() {
      const rows = load();
      const dead = rows.filter((r) => r.dead_at != null).length;
      return { pending: rows.length - dead, dead };
    },
    deadLetters(limit = 50) {
      return load().filter((r) => r.dead_at != null).sort((a, b) => b.dead_at - a.dead_at).slice(0, limit)
        .map((r) => ({ event_id: r.event_id, attempts: r.attempts, dead_at: r.dead_at, last_error: r.last_error }));
    },
    revive(now) {
      let n = 0;
      save(load().map((r) => {
        if (r.dead_at == null) return r;
        n++;
        return { ...r, attempts: 0, next_try_at: now, dead_at: null };
      }));
      return n;
    },
  };
}

// --- Emitter ------------------------------------------------------------------------------------------
// `path` und `transport` sind für Apps, die nicht über /api/internal/events senden dürfen (portal:
// eigener Pfad mit eigenem Geheimnis über seinen vorhandenen Client). `transport(body)` liefert
// { ok, status, body } und ersetzt dann den eingebauten fetch-Aufruf.
function createEventEmitter({
  app,
  baseUrl = "http://customers:3000",
  path: postPath = DEFAULT_PATH,
  secret,
  adapter,
  intervalMs = DEFAULT_INTERVAL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  batchSize = BATCH_SIZE,
  reportIntervalMs = DEFAULT_REPORT_MS,
  fetchImpl,
  transport,
  log = console,
  now = () => Date.now(),
} = {}) {
  if (!app) throw new Error("stack-events: app fehlt");
  if (!adapter) throw new Error("stack-events: adapter fehlt");
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  const state = { lastSendAt: 0, lastError: null, sent: 0, dropped: 0, dead: 0, lastReportAt: 0, reportedDead: null, revived: 0 };
  let timer = null;
  let sending = null;
  const writes = new Set();

  // Zustand der Outbox für customers und die Karte „Ereignisse": offen, tot, letzter Fehler.
  async function outboxStatus() {
    let counts = { pending: 0, dead: 0 };
    try {
      counts = (await adapter.counts()) || counts;
    } catch { /* Zähler sind Beiwerk */ }
    let lastDead = null;
    if (counts.dead > 0 && adapter.deadLetters) {
      try {
        const rows = (await adapter.deadLetters(1)) || [];
        lastDead = rows[0] || null;
      } catch { /* dito */ }
    }
    return {
      app,
      enabled: true,
      pending: Number(counts.pending) || 0,
      dead: Number(counts.dead) || 0,
      lastError: (lastDead && lastDead.last_error) || state.lastError || null,
      lastDeadAt: lastDead && lastDead.dead_at != null ? Number(lastDead.dead_at) : null,
      lastSendAt: state.lastSendAt || null,
    };
  }

  // Tote Einträge wieder fällig machen. Sie gehen beim nächsten Lauf neu hinaus, mit frischer
  // Versuchszahl — wer „Erneut zustellen" drückt, hat die Ursache (hoffentlich) behoben.
  async function retryDead() {
    if (!adapter.revive) return 0;
    const n = Number(await adapter.revive(now())) || 0;
    state.revived += n;
    if (n) state.reportedDead = null; // nächster Versand meldet den neuen Stand
    return n;
  }

  // Ein Promise aus einem asynchronen Adapter (pg) darf weder verloren gehen noch den Aufrufer
  // aufhalten: es wird hier gemerkt, damit flush()/start() darauf warten können.
  function track(result) {
    if (!result || typeof result.then !== "function") return;
    const p = Promise.resolve(result).catch((err) => {
      state.lastError = String((err && err.message) || err);
      if (log && typeof log.error === "function") log.error(`stack-events (${app}): Outbox-Schreibfehler: ${state.lastError}`);
    }).finally(() => writes.delete(p));
    writes.add(p);
  }

  // Schreibt SYNCHRON in die Outbox (SQLite) und liefert die event_id zurück. Ein ungültiges
  // Ereignis wird NICHT geworfen — eine Fachänderung darf an einem Ereignis nie scheitern —,
  // sondern protokolliert und verworfen (`status().dropped`).
  function emit(event, options = {}) {
    const v = validateEvent(event, { app });
    if (v.error) {
      state.dropped += 1;
      state.lastError = v.error;
      if (log && typeof log.warn === "function") log.warn(`stack-events (${app}): Ereignis verworfen — ${v.error}`);
      return null;
    }
    const ts = now();
    try {
      track(adapter.enqueue({
        event_id: v.value.event_id,
        payload_json: JSON.stringify(v.value),
        next_try_at: ts,
        created_at: ts,
      }, options));
    } catch (err) {
      state.dropped += 1;
      state.lastError = String((err && err.message) || err);
      if (log && typeof log.error === "function") log.error(`stack-events (${app}): Outbox-Schreibfehler: ${state.lastError}`);
      return null;
    }
    return v.value.event_id;
  }

  // Ein POST an customers: { ok, status, body } oder { error } (Netz, Zeitüberschreitung).
  async function send(payload) {
    if (transport) {
      try {
        const r = (await transport(payload)) || {};
        return { ok: !!r.ok, status: Number(r.status) || (r.ok ? 200 : 0), body: r.body || null, error: r.ok ? null : r.error || null };
      } catch (err) {
        return { ok: false, status: 0, body: null, error: String((err && err.message) || err) };
      }
    }
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${root}${postPath}`, {
        method: "POST",
        headers: serviceHeaders("customers", {
          legacySecret: secret,
          iss: app,
          headers: { "content-type": "application/json", accept: "application/json" },
        }),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let body = null;
      if (res.ok) {
        try {
          body = await res.json();
        } catch { /* leerer Rumpf ist in Ordnung */ }
      }
      return { ok: res.ok, status: res.status, body, error: null };
    } catch (err) {
      return { ok: false, status: 0, body: null, error: String((err && err.message) || err) };
    } finally {
      clearTimeout(timerId);
    }
  }

  // Antwort von customers auswerten, die für jeden Versand gilt (auch den Herzschlag).
  async function afterResponse(body) {
    state.lastReportAt = now();
    if (body && body.retryDead === true) {
      const n = await retryDead().catch(() => 0);
      if (n && log && typeof log.warn === "function") log.warn(`stack-events (${app}): ${n} tote Ereignis(se) erneut zur Zustellung freigegeben`);
    }
  }

  async function postBatch(rows) {
    const events = [];
    // Als tot markierte Zeilen dürfen im selben Lauf NICHT gelöscht werden — sie sind der Befund
    // für das Abgleich-Dashboard. Sie reisen deshalb getrennt zurück (Review 1, Befund 8).
    const deadIds = [];
    for (const row of rows) {
      try {
        events.push(JSON.parse(row.payload_json));
      } catch {
        // Kaputter Rumpf wird nie gut: sofort als Dead-Letter kennzeichnen.
        await adapter.fail([row.event_id], { attempts: MAX_ATTEMPTS, next_try_at: now(), dead_at: now(), last_error: "payload_json nicht lesbar" });
        deadIds.push(row.event_id);
      }
    }
    if (!events.length) return { ok: true, sent: 0, deadIds };
    const outbox = await outboxStatus();
    // Jeder Versuch zählt als Meldung — der Herzschlag wartet danach sein Intervall ab.
    state.lastReportAt = now();
    const res = await send({ events, outbox: reportOf(outbox) });
    if (res.ok) state.reportedDead = outbox.dead;
    if (res.error && !res.status) return { ok: false, permanent: false, error: res.error, deadIds };
    if (res.ok) {
      // Der Kundenstamm nimmt je Ereignis an oder ab (`rejected`) und nennt die Kennungen der
      // abgewiesenen. Die werden NICHT gelöscht, sondern bleiben mit `dead_at` liegen — sonst
      // verschwände genau der Versionsversatz spurlos, für den die Einzelprüfung gebaut wurde
      // (ein `console.warn` im Containerprotokoll sieht das Abgleich-Dashboard nicht).
      const body = res.body;
      const rejectedIds = body && Array.isArray(body.rejectedIds) ? body.rejectedIds.filter((id) => typeof id === "string") : [];
      if (body && Number(body.rejected) > 0 && log && typeof log.warn === "function") {
        log.warn(`stack-events (${app}): ${body.rejected} Ereignis(se) vom Kundenstamm abgewiesen${body.errors ? ` — ${JSON.stringify(body.errors).slice(0, 300)}` : ""}`);
      }
      if (rejectedIds.length) {
        const ts = now();
        await adapter.fail(rejectedIds, { attempts: MAX_ATTEMPTS, next_try_at: ts, dead_at: ts, last_error: String((body && body.errors && body.errors[0]) || "vom Kundenstamm abgewiesen").slice(0, 300) });
        deadIds.push(...rejectedIds);
      }
      await afterResponse(body);
      return { ok: true, sent: Math.max(0, events.length - rejectedIds.length), deadIds };
    }
    // 4xx außer 408/429 heißt: der Kundenstamm wird diesen Batch nie annehmen (falsches Secret,
    // unbekannte Herkunfts-App, kaputter Rumpf). Erneutes Senden würde nur die Schlange
    // blockieren — also direkt ins Dead-Letter.
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    return { ok: false, permanent, error: res.error || `HTTP ${res.status}`, deadIds };
  }

  // Nur die Felder, die customers speichert — gekürzt wie alles, was über die Leitung geht.
  function reportOf(s) {
    return {
      pending: s.pending,
      dead: s.dead,
      lastError: s.lastError ? String(s.lastError).slice(0, 300) : null,
      lastDeadAt: s.lastDeadAt,
    };
  }

  // Herzschlag ohne Ereignisse: alle `reportIntervalMs`, sofort wenn sich die Zahl der Toten
  // geändert hat. Fehler zählen nicht als Versandfehler der Outbox (es ging ja nichts verloren).
  async function heartbeat() {
    if (!reportIntervalMs) return false;
    const s = await outboxStatus();
    const changed = state.reportedDead !== null && state.reportedDead !== s.dead;
    if (!changed && state.lastReportAt && now() - state.lastReportAt < reportIntervalMs) return false;
    const res = await send({ events: [], outbox: reportOf(s) });
    if (!res.ok) {
      // Auch ein fehlgeschlagener Herzschlag wartet das Intervall ab, sonst hämmerte die App
      // alle 15 s an einen ausgefallenen Kundenstamm.
      state.lastReportAt = now();
      return false;
    }
    state.reportedDead = s.dead;
    await afterResponse(res.body);
    return true;
  }

  // Ein Versandlauf. Läuft nie doppelt (sending) und wirft nie — ein nicht erreichbarer
  // Kundenstamm ist ein normaler Betriebszustand, kein Fehler der App.
  async function flush() {
    if (sending) return sending;
    sending = (async () => {
      if (writes.size) await Promise.all([...writes]);
      const ts = now();
      let rows;
      try {
        rows = (await adapter.due(ts, batchSize)) || [];
      } catch (err) {
        state.lastError = String((err && err.message) || err);
        return { sent: 0, failed: 0 };
      }
      if (!rows.length) {
        await heartbeat().catch(() => false);
        return { sent: 0, failed: 0 };
      }
      const result = await postBatch(rows);
      const dead = new Set(result.deadIds || []);
      if (dead.size) state.dead += dead.size;
      // Tote Zeilen bleiben stehen; nur der Rest wird zugestellt bzw. neu terminiert.
      rows = rows.filter((r) => !dead.has(r.event_id));
      const ids = rows.map((r) => r.event_id);
      if (result.ok) {
        if (ids.length) await adapter.remove(ids);
        state.sent += result.sent;
        state.lastSendAt = now();
        state.lastError = null;
        return { sent: result.sent, failed: 0 };
      }
      if (!ids.length) return { sent: 0, failed: 0 };
      // Alle Zeilen des Batches teilen sich die Versuchszahl der ältesten — genau genommen zählt
      // jede für sich, deshalb wird nach `attempts` gruppiert.
      const byAttempts = new Map();
      for (const row of rows) {
        const next = Number(row.attempts || 0) + 1;
        if (!byAttempts.has(next)) byAttempts.set(next, []);
        byAttempts.get(next).push(row.event_id);
      }
      for (const [attempts, group] of byAttempts) {
        const dead = result.permanent || attempts >= MAX_ATTEMPTS;
        await adapter.fail(group, {
          attempts,
          next_try_at: now() + backoffFor(attempts),
          dead_at: dead ? now() : null,
          last_error: String(result.error || "").slice(0, 300),
        });
        if (dead) state.dead += group.length;
      }
      state.lastError = result.error || null;
      if (log && typeof log.warn === "function") log.warn(`stack-events (${app}): Versand fehlgeschlagen (${state.lastError})`);
      return { sent: 0, failed: rows.length };
    })().finally(() => { sending = null; });
    return sending;
  }

  return {
    async start() {
      await adapter.init();
      await flush();
      if (!timer) {
        timer = setInterval(() => { flush(); }, intervalMs);
        // unref(): der Timer darf den Prozess nicht am Leben halten (Tests, Shutdown).
        if (typeof timer.unref === "function") timer.unref();
      }
      return this.status();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    emit,
    flush,

    async status() {
      let counts = { pending: 0, dead: 0 };
      try {
        counts = (await adapter.counts()) || counts;
      } catch { /* Zähler sind Beiwerk — ein Fehler hier darf status() nicht kippen. */ }
      return {
        app,
        pending: counts.pending,
        dead: counts.dead,
        sent: state.sent,
        dropped: state.dropped,
        lastSendAt: state.lastSendAt,
        lastError: state.lastError,
      };
    },

    async deadLetters(limit) {
      return adapter.deadLetters ? adapter.deadLetters(limit) : [];
    },

    outboxStatus,
    retryDead,
  };
}

// --- Interne Routen je App ------------------------------------------------------------------------
// Express-Handler für GET /api/internal/events/outbox-status und POST …/outbox-retry. Die App hängt
// sie HINTER ihre vorhandene Internal-Auth (dieselbe Prüfung wie ihre Fan-out-Endpunkte), damit
// sich am Schutz nichts ändert. `getEmitter` darf null liefern (Ereignisse aus, etwa ohne
// Geheimnis) — dann antworten beide Routen mit enabled:false statt mit einem Fehler.
function outboxHandlers({ app, getEmitter }) {
  const current = () => (typeof getEmitter === "function" ? getEmitter() : getEmitter) || null;
  return {
    async status(req, res) {
      const emitter = current();
      if (!emitter) return res.json({ app, enabled: false, pending: 0, dead: 0, lastError: null, lastDeadAt: null, lastSendAt: null });
      try {
        res.json(await emitter.outboxStatus());
      } catch (err) {
        res.status(500).json({ error: "Outbox-Zustand nicht lesbar" });
      }
    },
    async retry(req, res) {
      const emitter = current();
      if (!emitter) return res.json({ app, enabled: false, revived: 0 });
      try {
        const revived = await emitter.retryDead();
        // Gleich losschicken statt auf den nächsten Takt zu warten; das Ergebnis zählt nicht.
        Promise.resolve(emitter.flush()).catch(() => {});
        res.json({ app, enabled: true, revived });
      } catch (err) {
        res.status(500).json({ error: "Erneute Zustellung fehlgeschlagen" });
      }
    },
  };
}

module.exports = {
  createEventEmitter, sqliteOutbox, pgOutbox, fileOutbox, validateEvent, outboxHandlers, catalogEntry,
  SCHEMA, EVENT_CATALOG, EVENT_TYPES, PRODUCERS, PRODUCER_LABELS, SEVERITIES, ACTOR_KINDS, MAX_ATTEMPTS, BACKOFF_MS, BATCH_SIZE,
  MAX_DATA_BYTES, MAX_DATA_DEPTH, MAX_DATA_STRING, FORBIDDEN_KEY_RE, REF_RE, DEFAULT_PATH,
};
