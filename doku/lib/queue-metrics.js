"use strict";

// Kennzahlen der Befehlswarteschlange für GET /metrics – die Kachel „doku Befehlswarteschlange“ von status
// (status/lib/internal-checks.js liest commands_queued und commands_oldest_queued_seconds und meldet „gestört“, sobald der
// älteste wartende Befehl länger als zehn Minuten liegt).
//
// „Wartend“ heißt hier: ein echter Agent könnte den Befehl jetzt abholen und tut es nicht. Deshalb zählt nicht
//   - was nicht Status queued hat (Bedenkzeit „held“, Signatur „awaiting_signature“ und alles Zugestellte stehen für etwas anderes);
//   - was nicht mehr gültig ist (expires_at). Der Aufräumlauf (rmm-monitor.js expireStaleCommands, jede Minute, alle Kunden)
//     setzt solche Befehle auf „abgelaufen“ – bis dahin soll ein Befehl, der ohnehin nicht mehr ausgeführt wird, die Kachel nicht färben;
//   - was an einen Agenten eines Demo-Kunden geht (lib/demo-customers.js): die erfundenen Agenten melden sich nie, ihre Befehle
//     (der Seed legt Jobläufe mit acht Stunden Gültigkeit an) warten per Definition und hielten die Kachel dauerhaft auf „gestört“
//     (Prod-Check: 24 wartend, ältester seit 96 min, Verfügbarkeit der Kachel in sieben Tagen 16 %).
//
// Die Demo-Marke wird wie bei Check-Lauf und Benachrichtigungen über demoCustomers.among() gefragt, nur für die Kunden, die
// überhaupt wartende Befehle haben (ein „ja“ wird gemerkt, ein „nein“ nie). Ein Fehler geht an den Aufrufer weiter: lieber meldet
// /metrics einen Fehler (status zeigt „gestört“) als eine falsche 0.

const demoCustomers = require("./demo-customers");

async function queueGauges(db) {
  const { rows } = await db.query(
    `SELECT customer_id, count(*)::int AS n,
            COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at))), 0)::int AS oldest
       FROM rmm_commands
      WHERE status = 'queued' AND expires_at >= now()
      GROUP BY customer_id`
  );
  const demo = rows.length ? await demoCustomers.among(db, rows.map((r) => r.customer_id)) : new Set();
  let queued = 0;
  let oldest = 0;
  for (const r of rows) {
    if (demo.has(Number(r.customer_id))) continue;
    queued += r.n;
    oldest = Math.max(oldest, r.oldest);
  }
  return { queued, oldest };
}

module.exports = { queueGauges };
