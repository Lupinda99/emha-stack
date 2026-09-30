"use strict";
// Gemeinsame Sperre für die Überwachungs-Takte (backup-engine.js, av-engine.js) und die Auswertung
// eines eingehenden Ergebnisses (ingestIfOwn aus agent-api.js).
//
// Der Takt hält während seines Laufs die Sitzungssperre pg_try_advisory_lock(LOCK). Ohne Sperre
// konnte ein Ergebnis, das genau währenddessen hereinkam, parallel denselben Agenten bewerten:
// beide sahen „kein offener Alarm" und legten je einen an (doppelte Alarme, doppelte Tickets).
// withXactLock() wartet deshalb auf DIESELBE Sperre (pg_advisory_xact_lock teilt sich den
// Schlüsselraum mit der Sitzungssperre) und führt fn in einer Transaktion aus; die Sperre fällt
// mit COMMIT/ROLLBACK von selbst. Der Takt nimmt seine Sperre nur „try" — läuft gerade eine
// Auswertung, lässt er diesen Durchgang aus und holt ihn fünf Minuten später nach.
//
// db: ein Pool (connect()). Ein einzelner Client (ohne connect) gehört einem Aufrufer, der die
// Sperre schon hält (Takt) — dann läuft fn direkt darauf.
async function withXactLock(db, lock, fn) {
  if (!db || typeof db.connect !== "function") return fn(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [lock]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { withXactLock };
