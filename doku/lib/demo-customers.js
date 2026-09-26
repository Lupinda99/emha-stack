"use strict";

// Demo-Kunden (seed-demo.js / seed-demo-rmm.js).
//
// Ein Kunde ist Demo, wenn der Seed ihm die RMM-Demo-Daten angehängt hat — erkennbar an der Marke im
// Prüfprotokoll (actor 'seed-demo', entity_type 'rmm_demo'). Keine eigene Spalte, keine Migration.
//
// Wozu: die Agenten dieser Kunden sind erfunden und melden sich nie, ihre Fristen sind erfunden.
// Check-Lauf (rmm-monitor.js), Alarm-Benachrichtigungen (lib/alert-notifier.js) und Fristen-Mails
// (lib/deadline-reminder.js, lib/deadline-digest.js) überspringen sie — sonst gingen Offline-Alarme
// und Fristen-Erinnerungen über erfundene Kunden an echte Empfänger, und jeder künftige globale
// Check griffe auf die Demo-Agenten. Die Oberfläche zeigt die Daten unverändert.
//
// Kurz zwischengespeichert: der Check-Lauf fragt jede Minute, die Marke ändert sich nur beim Seed.

const MARKER_ACTOR = "seed-demo";
const MARKER_TYPE = "rmm_demo";
const TTL_MS = 5 * 60 * 1000;

let cache = null;
let cachedAt = 0;

async function ids(db, { now = Date.now() } = {}) {
  if (cache && now - cachedAt < TTL_MS) return cache;
  const { rows } = await db.query(
    `SELECT DISTINCT customer_id FROM audit_log WHERE actor = $1 AND entity_type = $2 AND customer_id IS NOT NULL`,
    [MARKER_ACTOR, MARKER_TYPE]
  );
  cache = new Set(rows.map((r) => r.customer_id).filter((v) => v !== undefined && v !== null));
  cachedAt = now;
  return cache;
}

// Für Tests und nach dem Seed im selben Prozess.
function reset() {
  cache = null;
  cachedAt = 0;
}

module.exports = { MARKER_ACTOR, MARKER_TYPE, TTL_MS, ids, reset };
