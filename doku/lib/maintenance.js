// Wartungsmodus (Tiefe-Runde R6, Migration 038): Wartungsfenster je Gerät, Standort oder Kunde.
//
// Während eines aktiven Fensters werten die Checks weiter aus — der Fehlerzähler läuft, damit nach
// dem Fenster sofort der richtige Stand gilt —, aber es öffnet sich kein Alarm, nichts eskaliert,
// keine automatische Behebung startet und die Benachrichtigung schweigt (auch Erinnerungen an
// schon offene Alarme). Das Fenster selbst steht im Audit (angelegt, beendet).
//
// Ausnahme „immer melden" (Re-Audit R1, N1/N2): Checks mit rmm_checks.ignore_maintenance (Vorlagen
// Sicherheit und Backup, Defender/Firewall; checks.alwaysReports) öffnen ihren Alarm auch im Fenster
// und werden gemeldet — nur die automatische Behebung bleibt aus. Ebenso melden Vorfall- und
// Hilfe-Alarme (rmm_alerts.kind 'incident'/'help') weiter (lib/alert-notifier.js).
//
// Wartung-Delta (Paket G1, Migration 066): Wochenserien (lib/maintenance-series.js) legen ihre Termine als
// ganz gewöhnliche Zeilen dieser Tabelle an — ACTIVE_SQL bleibt die eine Wahrheit. Eine Zeile mit
// `recurrence` ist die Serie selbst und KEIN Fenster (ACTIVE_SQL, windowsForDevices und preferredWindows
// schließen sie aus). `prefer_patching` bittet die Patch-Engine, Installation und Neustart in dieses Fenster
// zu legen (patch-engine.js). Der Gesundheitsscore zieht Fensterzeiten vom Offline-Anteil ab.
"use strict";

const schedule = require("../rmm/job-schedule");

const SCOPES = ["device", "location", "customer"];
const SCOPE_LABELS = { device: "Gerät", location: "Standort", customer: "Kunde" };
const MAX_DAYS = 30;
// Ein Einzelfenster, das länger dauert, ist verdächtig nach „vergessen": Attention „Dauerwartung prüfen"
// (lib/central-customers.js). Serien sind gewollt dauerhaft und lösen das nicht aus.
const LONG_WINDOW_DAYS = 7;

// Aktiv = begonnen, nicht abgelaufen, nicht von Hand beendet — und ein konkretes Fenster, keine Serienzeile.
// `m` ist der Alias der Tabelle.
const ACTIVE_SQL = (m = "m", now = "now()") => `${m}.recurrence IS NULL AND ${m}.ended_at IS NULL AND ${m}.starts_at <= ${now} AND ${m}.ends_at > ${now}`;

// SQL-Bedingung "dieses Gerät steht in Wartung" für eine Abfrage über general_devices (Alias gd).
const DEVICE_IN_MAINTENANCE_SQL = (gd = "gd") => `EXISTS (SELECT 1 FROM rmm_maintenance mw
   WHERE ${ACTIVE_SQL("mw")} AND mw.customer_id = ${gd}.customer_id
     AND (mw.scope = 'customer'
          OR (mw.scope = 'location' AND mw.location_id = ${gd}.location_id)
          OR (mw.scope = 'device' AND mw.general_device_id = ${gd}.id)))`;

// Alle Geräte, die jetzt in Wartung stehen, als Map deviceId → Ende (das späteste Fenster gewinnt).
async function devicesInMaintenance(db, now = null) {
  const at = now ? "$1::timestamptz" : "now()";
  const { rows } = await db.query(
    `SELECT gd.id, max(m.ends_at) AS ends_at
       FROM rmm_maintenance m
       JOIN general_devices gd ON gd.customer_id = m.customer_id
        AND (m.scope = 'customer' OR (m.scope = 'location' AND gd.location_id = m.location_id)
             OR (m.scope = 'device' AND gd.id = m.general_device_id))
      WHERE ${ACTIVE_SQL("m", at)}
      GROUP BY gd.id`,
    now ? [now] : []);
  return new Map(rows.map((r) => [r.id, r.ends_at]));
}

// Wartungsfenster, die den Zeitraum [from, to] berühren, je Gerät: Map deviceId → [{from, to}]
// (to = tatsächliches Ende, also auch ein von Hand beendetes Fenster). Für das Gesundheits-Tor der
// Patch-Engine: in einem Fenster öffnet sich kein gewöhnlicher Alarm, das Alarm-Signal ist blind.
// Auch für den Gesundheitsscore (Offline-Anteil ohne Fensterzeiten). Serienzeilen sind keine Fenster.
async function windowsForDevices(db, deviceIds, { from, to }) {
  if (!deviceIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT gd.id, m.starts_at, LEAST(m.ends_at, COALESCE(m.ended_at, m.ends_at)) AS ends_at
       FROM rmm_maintenance m
       JOIN general_devices gd ON gd.customer_id = m.customer_id
        AND (m.scope = 'customer' OR (m.scope = 'location' AND gd.location_id = m.location_id)
             OR (m.scope = 'device' AND gd.id = m.general_device_id))
      WHERE gd.id = ANY($1::int[]) AND m.recurrence IS NULL AND m.starts_at <= $3::timestamptz
        AND LEAST(m.ends_at, COALESCE(m.ended_at, m.ends_at)) > $2::timestamptz`,
    [deviceIds, from, to]);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.id)) out.set(r.id, []);
    out.get(r.id).push({ from: r.starts_at, to: r.ends_at });
  }
  return out;
}

// Laufende und kommende Fenster mit „Patches bevorzugt" je Gerät: Map deviceId → [{ id, from, to }],
// aufsteigend nach Beginn. Erfasst, was nach `from` noch nicht zu Ende ist und vor `to` beginnt; von Hand
// beendete Fenster zählen nicht. Für die Patch-Engine (Fensterwahl, patch-engine.js).
async function preferredWindows(db, deviceIds, { from, to }) {
  if (!deviceIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT gd.id AS device_id, m.id, m.starts_at, m.ends_at
       FROM rmm_maintenance m
       JOIN general_devices gd ON gd.customer_id = m.customer_id
        AND (m.scope = 'customer' OR (m.scope = 'location' AND gd.location_id = m.location_id)
             OR (m.scope = 'device' AND gd.id = m.general_device_id))
      WHERE gd.id = ANY($1::int[]) AND m.recurrence IS NULL AND m.prefer_patching AND m.ended_at IS NULL
        AND m.ends_at > $2::timestamptz AND m.starts_at < $3::timestamptz
      ORDER BY gd.id, m.starts_at, m.id`,
    [deviceIds, from, to]);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.device_id)) out.set(r.device_id, []);
    out.get(r.device_id).push({ id: r.id, from: r.starts_at, to: r.ends_at });
  }
  return out;
}

// Aktive Einzelfenster, die länger als LONG_WINDOW_DAYS dauern (Attention „Dauerwartung prüfen").
// Serien und ihre Termine zählen nicht. Kunden im Papierkorb auch nicht.
async function longWindows(db) {
  const { rows } = await db.query(
    `SELECT m.id, m.scope, m.customer_id, m.location_id, m.general_device_id, m.starts_at, m.ends_at, m.reason, m.created_by,
            COALESCE(gd.name, l.name, c.name) AS target
       FROM rmm_maintenance m
       JOIN customers c ON c.id = m.customer_id AND c.deleted_at IS NULL
       LEFT JOIN general_devices gd ON gd.id = m.general_device_id
       LEFT JOIN locations l ON l.id = m.location_id
      WHERE ${ACTIVE_SQL("m")} AND m.series_id IS NULL
        AND m.ends_at - m.starts_at > make_interval(days => $1::int)
      ORDER BY m.starts_at LIMIT 100`, [LONG_WINDOW_DAYS]);
  return rows;
}

// „Dauerwartung prüfen" für die Attention-Liste der Console (central-customers.js buildAttention): ein Eintrag je
// aktivem Einzelfenster über LONG_WINDOW_DAYS. Nur Ziel und Dauer — der Grund ist freier Text und bleibt draußen.
// link(kundenId) und customer(kundenId) kommen vom Aufrufer (zentrale Kennung, Link in die Wartungsfenster).
async function attentionItems(db, { link, customer } = {}) {
  const day = 86400000;
  return (await longWindows(db)).map((w) => {
    const total = Math.round((new Date(w.ends_at) - new Date(w.starts_at)) / day);
    const url = link(w.customer_id);
    return {
      id: `doku:maintenance-long:${w.id}`,
      dedupeKey: `maintenance-long:${w.id}`,
      severity: "warning",
      module: "doku",
      customer: customer(w.customer_id),
      object: { type: "Wartungsfenster", label: w.target, url },
      problem: `Dauerwartung prüfen: ${w.target} ist ${total} Tage in Wartung`,
      since: new Date(w.starts_at).toISOString(),
      impact: "Solange das Fenster läuft, öffnen sich keine Alarme und geht keine Benachrichtigung hinaus (außer Sicherheitsprüfungen, Vorfälle und Hilfe-Anfragen).",
      owner: null,
      ownerName: null,
      action: { label: "Wartung ansehen", url },
      kind: "pruefung",
      dueAt: new Date(w.ends_at).toISOString(),
    };
  });
}

// --- Eingabe prüfen (rein) -------------------------------------------------------------------------

const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

// Bereich und Ziel. body: { scope, customerId, locationId, deviceId }.
// customerId/locationId/deviceId werden hier nur geformt; ob sie existieren und zusammenpassen,
// prüft die Route gegen die Datenbank.
function validateTarget(b) {
  const scope = String(b.scope || "");
  if (!SCOPES.includes(scope)) return { error: "Bereich: Gerät, Standort oder Kunde." };
  const deviceId = intId(b.deviceId);
  const locationId = intId(b.locationId);
  const customerId = intId(b.customerId);
  if (scope === "device" && !deviceId) return { error: "Gerät fehlt." };
  if (scope === "location" && !locationId) return { error: "Standort fehlt." };
  if (scope === "customer" && !customerId) return { error: "Kunde fehlt." };
  return { value: { scope, customerId, locationId, deviceId } };
}

// „Patches bevorzugt in dieses Fenster": fehlt = aus; sonst muss es ein Wahrheitswert sein.
function validatePrefer(b) {
  if (b.preferPatching === undefined || b.preferPatching === null) return { value: false };
  if (typeof b.preferPatching !== "boolean") return { error: "Patches bevorzugt: ja oder nein." };
  return { value: b.preferPatching };
}

const cleanReason = (v) => String(v || "").trim().slice(0, 300);

// Eingabe prüfen (rein). body: { scope, customerId, locationId, deviceId, until | hours, reason, startsAt?, preferPatching? }.
// Rückgabe { error } oder { value: {scope, customerId, locationId, deviceId, startsAt, endsAt, reason, preferPatching} }.
function validateWindow(body, now = new Date()) {
  const b = body || {};
  const target = validateTarget(b);
  if (target.error) return target;
  const prefer = validatePrefer(b);
  if (prefer.error) return prefer;
  const startsAt = b.startsAt ? new Date(b.startsAt) : now;
  if (Number.isNaN(startsAt.getTime())) return { error: "Ungültiger Beginn." };
  if (startsAt.getTime() < now.getTime() - 5 * 60000) return { error: "Der Beginn liegt in der Vergangenheit." };
  let endsAt;
  if (b.until) {
    endsAt = new Date(b.until);
    if (Number.isNaN(endsAt.getTime())) return { error: "Ungültiges Ende." };
  } else {
    const hours = Number(b.hours);
    if (!Number.isFinite(hours) || hours <= 0) return { error: "Ende oder Dauer fehlt." };
    endsAt = new Date(startsAt.getTime() + hours * 3600000);
  }
  if (endsAt <= startsAt) return { error: "Das Ende muss nach dem Beginn liegen." };
  if (endsAt.getTime() - startsAt.getTime() > MAX_DAYS * 86400000) return { error: `Höchstens ${MAX_DAYS} Tage am Stück.` };
  return { value: { ...target.value, startsAt, endsAt, reason: cleanReason(b.reason), preferPatching: prefer.value } };
}

// --- Zustand in Worten (rein) ----------------------------------------------------------------------

// Zustandswort je Zeile für Liste und Geräteseite: aktiv · geplant · Serie · beendet — immer Wort UND Zeichen
// (Status nie nur per Farbe). row: Zeile aus rmm_maintenance (recurrence, starts_at, ends_at, ended_at).
const STATES = Object.freeze({
  active: Object.freeze({ key: "active", word: "aktiv", sign: "‖", tone: "warn" }),
  planned: Object.freeze({ key: "planned", word: "geplant", sign: "○", tone: "info" }),
  series: Object.freeze({ key: "series", word: "Serie", sign: "↻", tone: "info" }),
  ended: Object.freeze({ key: "ended", word: "beendet", sign: "✓", tone: "ok" }),
});

function stateOf(row, now = new Date()) {
  const t = now.getTime();
  if (row.recurrence) {
    if (row.ended_at) return STATES.ended;
    const until = row.recurrence && row.recurrence.until;
    const p = schedule.partsIn(now, "Europe/Berlin");
    const today = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
    return until && until < today ? STATES.ended : STATES.series;
  }
  if (row.ended_at) return STATES.ended;
  if (new Date(row.starts_at).getTime() > t) return STATES.planned;
  if (new Date(row.ends_at).getTime() <= t) return STATES.ended;
  return STATES.active;
}

module.exports = {
  SCOPES, SCOPE_LABELS, MAX_DAYS, LONG_WINDOW_DAYS, STATES, ACTIVE_SQL, DEVICE_IN_MAINTENANCE_SQL,
  devicesInMaintenance, windowsForDevices, preferredWindows, longWindows, attentionItems,
  validateTarget, validatePrefer, validateWindow, cleanReason, stateOf,
};
