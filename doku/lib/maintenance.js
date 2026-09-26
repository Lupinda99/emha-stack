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
"use strict";

const SCOPES = ["device", "location", "customer"];
const SCOPE_LABELS = { device: "Gerät", location: "Standort", customer: "Kunde" };
const MAX_DAYS = 30;

// Aktiv = begonnen, nicht abgelaufen, nicht von Hand beendet. `m` ist der Alias der Tabelle.
const ACTIVE_SQL = (m = "m", now = "now()") => `${m}.ended_at IS NULL AND ${m}.starts_at <= ${now} AND ${m}.ends_at > ${now}`;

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
async function windowsForDevices(db, deviceIds, { from, to }) {
  if (!deviceIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT gd.id, m.starts_at, LEAST(m.ends_at, COALESCE(m.ended_at, m.ends_at)) AS ends_at
       FROM rmm_maintenance m
       JOIN general_devices gd ON gd.customer_id = m.customer_id
        AND (m.scope = 'customer' OR (m.scope = 'location' AND gd.location_id = m.location_id)
             OR (m.scope = 'device' AND gd.id = m.general_device_id))
      WHERE gd.id = ANY($1::int[]) AND m.starts_at <= $3::timestamptz
        AND LEAST(m.ends_at, COALESCE(m.ended_at, m.ends_at)) > $2::timestamptz`,
    [deviceIds, from, to]);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.id)) out.set(r.id, []);
    out.get(r.id).push({ from: r.starts_at, to: r.ends_at });
  }
  return out;
}

// Eingabe prüfen (rein). body: { scope, customerId, locationId, deviceId, until | hours, reason, startsAt? }.
// Rückgabe { error } oder { value: {scope, customerId, locationId, deviceId, startsAt, endsAt, reason} }.
// customerId/locationId/deviceId werden hier nur geformt; ob sie existieren und zusammenpassen,
// prüft die Route gegen die Datenbank.
function validateWindow(body, now = new Date()) {
  const b = body || {};
  const scope = String(b.scope || "");
  if (!SCOPES.includes(scope)) return { error: "Bereich: Gerät, Standort oder Kunde." };
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const deviceId = intId(b.deviceId);
  const locationId = intId(b.locationId);
  const customerId = intId(b.customerId);
  if (scope === "device" && !deviceId) return { error: "Gerät fehlt." };
  if (scope === "location" && !locationId) return { error: "Standort fehlt." };
  if (scope === "customer" && !customerId) return { error: "Kunde fehlt." };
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
  const reason = String(b.reason || "").trim().slice(0, 300);
  return { value: { scope, customerId, locationId, deviceId, startsAt, endsAt, reason } };
}

module.exports = { SCOPES, SCOPE_LABELS, MAX_DAYS, ACTIVE_SQL, DEVICE_IN_MAINTENANCE_SQL, devicesInMaintenance, windowsForDevices, validateWindow };
