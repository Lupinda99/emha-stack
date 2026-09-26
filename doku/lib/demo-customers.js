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
// Check griffe auf die Demo-Agenten. Eine Kundenübernahme von oder zu ihnen ist gesperrt
// (server.js). Die Oberfläche zeigt die Daten unverändert.
//
// Abfrage je Satz von Kunden-IDs über idx_audit_customer (audit_log.customer_id), kein Vollscan.
// Der Seed läuft in einem EIGENEN Prozess (docker compose exec), deshalb gibt es keinen Voll-Cache:
// ein „nein" wird nie gemerkt, sonst sähe der laufende Server einen gerade angelegten Demo-Kunden
// erst Minuten später und der Check-Lauf öffnete in der Zwischenzeit Offline-Alarme. Gemerkt wird nur
// das „ja" — die Marke verschwindet nicht wieder.
//
// Fehler gehen an den Aufrufer weiter (fail-closed): lieber fällt ein Check-Lauf oder ein Versand
// aus, als dass Alarme erfundener Kunden an echte Empfänger gehen.

const MARKER_ACTOR = "seed-demo";
const MARKER_TYPE = "rmm_demo";

const known = new Set();

// Welche der übergebenen Kunden-IDs sind Demo-Kunden? Rückgabe: Set dieser IDs.
async function among(db, customerIds) {
  const wanted = [...new Set((customerIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Set(wanted.filter((id) => known.has(id)));
  const ask = wanted.filter((id) => !known.has(id));
  if (ask.length) {
    const { rows } = await db.query(
      `SELECT DISTINCT customer_id FROM audit_log
        WHERE customer_id = ANY($1::int[]) AND actor = $2 AND entity_type = $3`,
      [ask, MARKER_ACTOR, MARKER_TYPE]
    );
    for (const r of rows) {
      const id = Number(r.customer_id);
      if (!ask.includes(id)) continue;
      known.add(id);
      out.add(id);
    }
  }
  return out;
}

// Für Tests.
function reset() {
  known.clear();
}

module.exports = { MARKER_ACTOR, MARKER_TYPE, among, reset };
