// Aufbewahrung (Masterplan Kap. 131, 163). Rein: liefert die fälligen SQL-Anweisungen, der Job in
// server.js führt sie aus. Audit wird NIE aufgeräumt (Kap. 113) — bewusst nicht in dieser Liste.
const RETENTION = [
  { table: "rmm_device_metrics",     days: 30,  sql: `DELETE FROM rmm_device_metrics WHERE collected_at < now() - interval '30 days'` },
  { table: "rmm_device_metrics_hourly", days: 365, sql: `DELETE FROM rmm_device_metrics_hourly WHERE hour < now() - interval '365 days'` },
  { table: "rmm_commands",           days: 90,  sql: `DELETE FROM rmm_commands WHERE status IN ('success','failed','warning','expired','cancelled') AND COALESCE(finished_at, created_at) < now() - interval '90 days'` },
  { table: "rmm_inventory_uploads",  days: 90,  sql: `DELETE FROM rmm_inventory_uploads WHERE status IN ('reviewed','discarded') AND received_at < now() - interval '90 days'` },
  { table: "rmm_sync_suggestions",   days: 180, sql: `DELETE FROM rmm_sync_suggestions WHERE status <> 'pending' AND detected_at < now() - interval '180 days'` },
  { table: "rmm_alerts",             days: 365, sql: `DELETE FROM rmm_alerts WHERE status = 'resolved' AND resolved_at < now() - interval '365 days'` },
  // Abgelaufene Credential-Zeilen (Migration 018, Review 2 Befund D5). Je Agent entsteht bei
  // jeder Rotation eine Zeile; ohne Aufbewahrung wächst die Tabelle monoton — und ein Agent, der
  // sein Credential eine Weile nicht speichern konnte, hinterlässt gleich mehrere.
  //
  // 90 Tage nach dem Ablauf: lange genug, um nach einem Vorfall noch nachzusehen, seit wann ein
  // Gerät welches Credential hatte (Rotationen liegen 30 Tage auseinander, es bleiben also
  // mindestens drei Generationen), und kurz genug, dass daraus kein Datenfriedhof wird.
  // valid_until IS NOT NULL ist Pflicht: das aktuelle Credential darf NIE gelöscht werden.
  { table: "rmm_agent_credentials",  days: 90,  sql: `DELETE FROM rmm_agent_credentials WHERE valid_until IS NOT NULL AND valid_until < now() - interval '90 days'` },
  // Papierkorb (Migration 021, Spezifikation Runde 3 §4.2). Die eigentliche Aufräumarbeit macht
  // trash.purgeTrash() im selben stündlichen Lauf VOR diesem (server.js) — sie muss die im Payload
  // mitgeführten Anhang-Dateien einzeln entfernen, bevor die Zeile verschwindet, was eine reine
  // SQL-Anweisung nicht kann. Diese Zeile hier ist die Absicherung fürs reine Datenbankaufräumen:
  // trifft nach einem erfolgreichen purgeTrash()-Lauf nichts mehr an (0 Zeilen), greift aber, wenn
  // purgeTrash() einmal fehlschlägt — dann bleiben zwar Anhang-Dateien liegen, aber record_trash
  // wächst nicht unbegrenzt weiter.
  { table: "record_trash",           days: 30,  sql: `DELETE FROM record_trash WHERE deleted_at < now() - interval '30 days'` },
  // Neustart-Anfragen (Migration 030): abgeschlossene nach 90 Tagen.
  { table: "rmm_reboot_requests",    days: 90,  sql: `DELETE FROM rmm_reboot_requests WHERE status IN ('done','cancelled') AND COALESCE(finished_at, created_at) < now() - interval '90 days'` },
  // Versandprotokoll der Alarmregeln (Migration 029): was wann an wen ging. Der Alarm selbst und
  // das Audit bleiben länger; 90 Tage reichen, um "warum kam keine Mail?" zu beantworten.
  { table: "rmm_notification_log",   days: 90,  sql: `DELETE FROM rmm_notification_log WHERE created_at < now() - interval '90 days'` },
  // Netzwerksuchen (Migration 028): Beobachtungen, keine Doku. Ein halbes Jahr reicht, um "seit
  // wann steht dieser Drucker im Netz" zu beantworten.
  { table: "rmm_network_scans",      days: 180, sql: `DELETE FROM rmm_network_scans WHERE created_at < now() - interval '180 days'` },
  // Werkzeug-Ergebnisse (Migration 022): Dienst-, Prozess-, Ereignislisten sind Momentaufnahmen und
  // können Befehlszeilen oder Benutzernamen enthalten (Kap. 83, 163). Der Befehl selbst bleibt die
  // 90 Tage oben stehen — wer wann was angesehen hat —, nur die Liste wird nach einem Tag geleert.
  { table: "rmm_commands.result",    days: 1,  sql: `UPDATE rmm_commands SET result = NULL WHERE result IS NOT NULL AND COALESCE(finished_at, created_at) < now() - interval '1 day'` },
  // Beweise eines Vorfalls (Migration 043): kopierte Prozesslisten, Ereignisse und Snapshot-Ausgaben
  // enthalten Benutzernamen und Befehlszeilen. Sie bleiben, solange der Vorfall offen ist, und ein
  // Jahr nach dem Abschluss (Nachweis gegenüber Versicherung/Behörde); danach nur die Zeitleiste.
  { table: "rmm_incident_events.data", days: 365, sql: `UPDATE rmm_incident_events SET data = NULL WHERE data IS NOT NULL AND incident_id IN (SELECT id FROM rmm_incidents WHERE status = 'closed' AND closed_at < now() - interval '365 days')` },
];

// Stundenwerte aus den Rohwerten der letzten zwei Tage (idempotent: ON CONFLICT DO NOTHING).
// C:-frei-Minimum aus dem JSONB der Laufwerke; fehlt C:, bleibt NULL.
//
// Befund 8, zweite Schicht: der harte Cast (d->>'freeGb')::real warf bei jedem Wert, der
// keine Zahl war, und riss den GANZEN Job mit (diese Anweisung läuft zuerst). Die Daten
// werden seit Befund 8 schon in agent-api.js normalisiert — hier steht die Absicherung
// trotzdem, weil in der Tabelle noch Altzeilen von vorher liegen können und weil ein
// Aufräumjob nicht an einem einzelnen Messwert scheitern darf.
// jsonb_typeof filtert alles heraus, was keine Zahl bzw. kein Objekt ist; übrig bleibt NULL.
const AGGREGATE_HOURLY = `
  INSERT INTO rmm_device_metrics_hourly (general_device_id, hour, cpu_avg, mem_avg, disk_c_free_min, samples)
  SELECT general_device_id, date_trunc('hour', collected_at) AS hour,
         avg(cpu_percent), avg(mem_percent),
         min((SELECT CASE WHEN jsonb_typeof(d->'freeGb') = 'number' AND jsonb_typeof(d->'totalGb') = 'number'
                          THEN (d->>'freeGb')::real / NULLIF((d->>'totalGb')::real, 0) * 100 END
                FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(disks) = 'array' THEN disks ELSE '[]'::jsonb END) d
               WHERE jsonb_typeof(d) = 'object' AND upper(d->>'drive') = 'C:' LIMIT 1)),
         count(*)::int
    FROM rmm_device_metrics
   WHERE collected_at < date_trunc('hour', now()) AND collected_at >= now() - interval '2 days'
   GROUP BY general_device_id, date_trunc('hour', collected_at)
  ON CONFLICT (general_device_id, hour) DO NOTHING`;

function statements() {
  return [{ table: "rmm_device_metrics_hourly (aggregieren)", sql: AGGREGATE_HOURLY }, ...RETENTION.map((r) => ({ table: r.table, sql: r.sql }))];
}

module.exports = { RETENTION, AGGREGATE_HOURLY, statements };
