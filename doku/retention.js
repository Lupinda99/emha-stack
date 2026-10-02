// Aufbewahrung (Masterplan Kap. 131, 163). Rein: liefert die fälligen SQL-Anweisungen, der Job in
// server.js führt sie aus. Audit wird NIE aufgeräumt (Kap. 113) — bewusst nicht in dieser Liste.
//
// Messwerte (Tiefe-Audit A8, Szenario 19): Roh → Stunde → Tag. Die Fristen der drei Stufen sind
// über die Umgebung einstellbar (RMM_METRICS_RAW_DAYS, RMM_METRICS_HOURLY_DAYS,
// RMM_METRICS_DAILY_DAYS), in festen Grenzen: Rohwerte mindestens 2 Tage (der 24-h-Verlauf und
// das Verdichtungsfenster brauchen sie), Stundenwerte mindestens 31 Tage (der 30-Tage-Verlauf).
// Größenordnung bei 3.000 Geräten im 5-Minuten-Takt: Rohwerte ≈ 0,5 GB je Tag.
function days(env, name, def, min, max) {
  const n = Number.parseInt(env[name], 10);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
}

function metricDays(env = process.env) {
  return {
    raw: days(env, "RMM_METRICS_RAW_DAYS", 30, 2, 90),
    hourly: days(env, "RMM_METRICS_HOURLY_DAYS", 365, 31, 730),
    daily: days(env, "RMM_METRICS_DAILY_DAYS", 1825, 366, 3650),
  };
}

// Geräte-Ereignisse (Migration 072): Vorgabe 400 Tage (ein Jahr Historie und der Vorjahresmonat),
// mindestens 90 Tage (der längste Zeitraum der Aktivitäten-Ansicht).
function deviceEventDays(env = process.env) {
  return days(env, "RMM_DEVICE_EVENTS_DAYS", 400, 90, 3650);
}

function buildRetention(env = process.env) {
  const m = metricDays(env);
  return [
    { table: "rmm_device_metrics",        days: m.raw,    sql: `DELETE FROM rmm_device_metrics WHERE collected_at < now() - interval '${m.raw} days'` },
    { table: "rmm_device_metrics_hourly", days: m.hourly, sql: `DELETE FROM rmm_device_metrics_hourly WHERE hour < now() - interval '${m.hourly} days'` },
    { table: "rmm_device_metrics_daily",  days: m.daily,  sql: `DELETE FROM rmm_device_metrics_daily WHERE day < (now() - interval '${m.daily} days')::date` },
    // created_at zusätzlich (Migration 040): ein Befehl ist immer vor seinem Ende angelegt worden,
    // die Bedingung ändert also nichts am Ergebnis — sie lässt nur den BRIN-Index greifen, statt
    // stündlich die ganze Tabelle zu lesen.
    { table: "rmm_commands",           days: 90,  sql: `DELETE FROM rmm_commands WHERE status IN ('success','failed','warning','expired','cancelled') AND created_at < now() - interval '90 days' AND COALESCE(finished_at, created_at) < now() - interval '90 days'` },
    { table: "rmm_inventory_uploads",  days: 90,  sql: `DELETE FROM rmm_inventory_uploads WHERE status IN ('reviewed','discarded') AND received_at < now() - interval '90 days'` },
    // Inventar-Eingang (Tiefe-Audit A8, Bug 4): jedes Agent-Inventar blieb 'pending' und wurde nie
    // gelöscht — 1 je Tag und Agent, bei 3.000 Agenten über 100 GB im Jahr. Seit Migration 040
    // ersetzt ein neues Inventar die älteren offenen desselben Agenten ('superseded'); die sind nach
    // einer Woche weg. Was 90 Tage niemand angesehen hat, ebenfalls.
    { table: "rmm_inventory_uploads (ersetzt)",     days: 7,  sql: `DELETE FROM rmm_inventory_uploads WHERE status = 'superseded' AND received_at < now() - interval '7 days'` },
    { table: "rmm_inventory_uploads (unbearbeitet)", days: 90, sql: `DELETE FROM rmm_inventory_uploads WHERE status = 'pending' AND received_at < now() - interval '90 days'` },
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
    // Software-Updates (Migration 052): Verlauf ein Jahr (Monatsbericht, Rückfragen „seit wann").
    { table: "rmm_swupdate_log",       days: 365, sql: `DELETE FROM rmm_swupdate_log WHERE created_at < now() - interval '365 days'` },
    // Backup-Überwachung (Migration 053): Läufe 45 Tage (Oberfläche zeigt 30, der Monatsbericht
    // braucht den ganzen Vormonat), Jobs, die seit 30 Tagen niemand mehr meldet (gelöscht/umbenannt).
    { table: "rmm_backup_runs",        days: 45,  sql: `DELETE FROM rmm_backup_runs WHERE started_at < now() - interval '45 days'` },
    { table: "rmm_backup_jobs",        days: 30,  sql: `DELETE FROM rmm_backup_jobs WHERE missing AND last_seen_at < now() - interval '30 days'` },
    // Virenschutz (Migration 054): Erkennungen 45 Tage (Oberfläche zeigt 30).
    { table: "rmm_av_threats",         days: 45,  sql: `DELETE FROM rmm_av_threats WHERE detected_at < now() - interval '45 days'` },
    // Gesundheitsscore (Migration 065): Tageswerte 400 Tage — ein Jahr Verlauf und der Vorjahresmonat.
    { table: "rmm_health_daily",          days: 400, sql: `DELETE FROM rmm_health_daily WHERE day < (now() - interval '400 days')::date` },
    { table: "rmm_health_customer_daily", days: 400, sql: `DELETE FROM rmm_health_customer_daily WHERE day < (now() - interval '400 days')::date` },
    // Wartungsfenster (Migration 038/066): abgeschlossene Fenster und Serientermine 400 Tage (Verlauf, Rückfragen „war da
    // Wartung?“). Serienzeilen (recurrence) gehen erst, wenn die Serie vor 400 Tagen beendet wurde oder ihr Enddatum so lange zurückliegt; Laufendes und Kommendes nie.
    { table: "rmm_maintenance",       days: 400, sql: `DELETE FROM rmm_maintenance WHERE recurrence IS NULL AND LEAST(ends_at, COALESCE(ended_at, ends_at)) < now() - interval '400 days'` },
    { table: "rmm_maintenance (Serien)", days: 400, sql: `DELETE FROM rmm_maintenance WHERE recurrence IS NOT NULL AND (ended_at < now() - interval '400 days' OR COALESCE(recurrence->>'until', '9999-12-31') < to_char(now() AT TIME ZONE 'Europe/Berlin' - interval '400 days', 'YYYY-MM-DD'))` },
    // Geräte-Ereignisse (Migration 072, Paket P2 timeline): Vorgabe 400 Tage, RMM_DEVICE_EVENTS_DAYS 90–3650.
    { table: "rmm_device_events",      days: deviceEventDays(env), sql: `DELETE FROM rmm_device_events WHERE at < now() - interval '${deviceEventDays(env)} days'` },
    // Automatik (Migration 075): Läufe 90 Tage wie Befehle, gemerkte Ereignisse (Trockenlauf) 14 Tage.
    { table: "rmm_automation_runs",       days: 90,  sql: `DELETE FROM rmm_automation_runs WHERE status IN ('success','failed','skipped') AND started_at < now() - interval '90 days'` },
    { table: "rmm_automation_events",     days: 14,  sql: `DELETE FROM rmm_automation_events WHERE at < now() - interval '14 days'` },
    // Werkzeug-Ergebnisse (Migration 022): Dienst-, Prozess-, Ereignislisten sind Momentaufnahmen und
    // können Befehlszeilen oder Benutzernamen enthalten (Kap. 83, 163). Der Befehl selbst bleibt die
    // 90 Tage oben stehen — wer wann was angesehen hat —, nur die Liste wird nach einem Tag geleert.
    // Läuft über den partiellen Index idx_commands_result (Migration 040).
    { table: "rmm_commands.result",    days: 1,  sql: `UPDATE rmm_commands SET result = NULL WHERE result IS NOT NULL AND COALESCE(finished_at, created_at) < now() - interval '1 day'` },
    // Beweise eines Vorfalls (Migration 043): kopierte Prozesslisten, Ereignisse und Snapshot-Ausgaben
    // enthalten Benutzernamen und Befehlszeilen. Sie bleiben, solange der Vorfall offen ist, und ein
    // Jahr nach dem Abschluss (Nachweis gegenüber Versicherung/Behörde); danach nur die Zeitleiste.
    { table: "rmm_incident_events.data", days: 365, sql: `UPDATE rmm_incident_events SET data = NULL WHERE data IS NOT NULL AND incident_id IN (SELECT id FROM rmm_incidents WHERE status = 'closed' AND closed_at < now() - interval '365 days')` },
    // Köder-Treffer (Migration 076, Paket H4): Pfade und angemeldete Benutzer — wie die Beweise: solange der
    // Vorfall offen ist und ein Jahr nach seinem Abschluss, ohne Vorfall ein Jahr nach dem Empfang.
    { table: "rmm_canary_hits", days: 365, sql: `DELETE FROM rmm_canary_hits WHERE received_at < now() - interval '365 days' AND NOT EXISTS (SELECT 1 FROM rmm_incidents i WHERE i.id = rmm_canary_hits.incident_id AND (i.status = 'open' OR i.closed_at >= now() - interval '365 days'))` },
  ];
}

const RETENTION = buildRetention();

// Freier Anteil in Prozent aus einem Laufwerkseintrag des JSONB — nur, wenn beide Werte Zahlen
// sind (Befund 8, zweite Schicht: ein harter Cast warf bei jedem Nicht-Zahlwert und riss den
// GANZEN Job mit). float8 statt real: ein Zahlwert über 3,4e38 wäre für real "out of range".
const FREE_PCT = `CASE WHEN jsonb_typeof(d->'freeGb') = 'number' AND jsonb_typeof(d->'totalGb') = 'number'
                       THEN (d->>'freeGb')::float8 / NULLIF((d->>'totalGb')::float8, 0) * 100 END`;

// Stundenwerte (Tiefe-Audit A8, Bug 3: vorher zwei Tage ohne passenden Index — ein Seq Scan über
// die ganze Tabelle, jede Stunde; bei 30 Tagen etwa 17 GB Lesen).
//
// Neu gerechnet werden nur die (Gerät, Stunde)-Paare der letzten drei Tage, zu denen in den
// letzten sechs Stunden etwas eingegangen ist (BRIN auf received_at). Damit landen auch
// nachgereichte Pakete in Stunde und Tag — ein Agent hält bis etwa 50 h in seiner Warteschlange,
// und nach einem Ausfall von doku kommt alles auf einmal —, ohne dass jeder Lauf drei Tage
// Rohwerte liest. Die Rohwerte je Paar kommen über idx_metrics_device_time. DO UPDATE, weil eine
// Stunde durch Nachzügler mehrmals gerechnet wird. Sechs Stunden Eingangsfenster: ein ausgefallener
// Aufräumlauf (Lock, Neustart) verliert nichts.
//
// Je Laufwerk (disks_min) und weiterhin C: allein (disk_c_free_min, für Verlauf und Prognose).
// jsonb_typeof filtert alles heraus, was keine Zahl bzw. kein Objekt ist; übrig bleibt NULL.
const AGGREGATE_HOURLY = `
  WITH touched AS (
    SELECT DISTINCT general_device_id, date_trunc('hour', collected_at) AS hour
      FROM rmm_device_metrics
     WHERE received_at >= now() - interval '6 hours'
       AND collected_at >= date_trunc('hour', now()) - interval '3 days'
       AND collected_at < date_trunc('hour', now())
  ), raw AS (
    SELECT m.general_device_id, t.hour, m.cpu_percent, m.mem_percent, m.disks
      FROM touched t
      JOIN rmm_device_metrics m ON m.general_device_id = t.general_device_id
                               AND m.collected_at >= t.hour AND m.collected_at < t.hour + interval '1 hour'
  ), base AS (
    SELECT general_device_id, hour, avg(cpu_percent) AS cpu_avg, max(cpu_percent) AS cpu_max,
           avg(mem_percent) AS mem_avg, max(mem_percent) AS mem_max, count(*)::int AS samples
      FROM raw GROUP BY general_device_id, hour
  ), drives AS (
    SELECT r.general_device_id, r.hour, upper(d->>'drive') AS drive, min(${FREE_PCT}) AS free_min
      FROM raw r
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(disks) = 'array' THEN disks ELSE '[]'::jsonb END) d
     WHERE jsonb_typeof(d) = 'object' AND COALESCE(d->>'drive', '') <> ''
     GROUP BY r.general_device_id, r.hour, upper(d->>'drive')
  ), per_device AS (
    SELECT general_device_id, hour,
           min(free_min) FILTER (WHERE drive = 'C:') AS disk_c_free_min,
           jsonb_object_agg(drive, round(free_min::numeric, 1)) FILTER (WHERE free_min IS NOT NULL) AS disks_min
      FROM drives GROUP BY general_device_id, hour
  )
  INSERT INTO rmm_device_metrics_hourly
    (general_device_id, hour, cpu_avg, cpu_max, mem_avg, mem_max, disk_c_free_min, disks_min, samples)
  SELECT b.general_device_id, b.hour, b.cpu_avg, b.cpu_max, b.mem_avg, b.mem_max, p.disk_c_free_min, p.disks_min, b.samples
    FROM base b LEFT JOIN per_device p ON p.general_device_id = b.general_device_id AND p.hour = b.hour
  ON CONFLICT (general_device_id, hour) DO UPDATE SET
    cpu_avg = EXCLUDED.cpu_avg, cpu_max = EXCLUDED.cpu_max, mem_avg = EXCLUDED.mem_avg, mem_max = EXCLUDED.mem_max,
    disk_c_free_min = EXCLUDED.disk_c_free_min, disks_min = EXCLUDED.disks_min, samples = EXCLUDED.samples`;

// Tageswerte aus den Stundenwerten: heute (laufend, wird stündlich nachgezogen) und die drei Tage
// davor — so weit reicht auch die Stundenverdichtung zurück. Tag in deutscher Ortszeit.
// Mittelwerte nach Messwertanzahl gewichtet, Spitzen als max, freier Plattenplatz als min — je
// Laufwerk. Liest höchstens vier Tage Stundenwerte (BRIN auf hour).
const DAY_START = `((date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') - interval '3 days') AT TIME ZONE 'Europe/Berlin')`;
const AGGREGATE_DAILY = `
  WITH h AS (
    SELECT *, (hour AT TIME ZONE 'Europe/Berlin')::date AS day
      FROM rmm_device_metrics_hourly
     WHERE hour >= ${DAY_START}
  ), base AS (
    SELECT general_device_id, day,
           sum(cpu_avg * samples) / NULLIF(sum(samples) FILTER (WHERE cpu_avg IS NOT NULL), 0) AS cpu_avg,
           max(COALESCE(cpu_max, cpu_avg)) AS cpu_max,
           sum(mem_avg * samples) / NULLIF(sum(samples) FILTER (WHERE mem_avg IS NOT NULL), 0) AS mem_avg,
           max(COALESCE(mem_max, mem_avg)) AS mem_max,
           min(disk_c_free_min) AS disk_c_free_min,
           sum(samples)::int AS samples
      FROM h GROUP BY general_device_id, day
  ), drives AS (
    SELECT h.general_device_id, h.day, e.key AS drive, min((e.value #>> '{}')::float8) AS free_min
      FROM h CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(h.disks_min) = 'object' THEN h.disks_min ELSE '{}'::jsonb END) e
     WHERE jsonb_typeof(e.value) = 'number'
     GROUP BY h.general_device_id, h.day, e.key
  ), per_device AS (
    SELECT general_device_id, day, jsonb_object_agg(drive, round(free_min::numeric, 1)) AS disks_min
      FROM drives GROUP BY general_device_id, day
  )
  INSERT INTO rmm_device_metrics_daily
    (general_device_id, day, cpu_avg, cpu_max, mem_avg, mem_max, disk_c_free_min, disks_min, samples)
  SELECT b.general_device_id, b.day, b.cpu_avg, b.cpu_max, b.mem_avg, b.mem_max, b.disk_c_free_min, p.disks_min, b.samples
    FROM base b LEFT JOIN per_device p ON p.general_device_id = b.general_device_id AND p.day = b.day
  ON CONFLICT (general_device_id, day) DO UPDATE SET
    cpu_avg = EXCLUDED.cpu_avg, cpu_max = EXCLUDED.cpu_max, mem_avg = EXCLUDED.mem_avg, mem_max = EXCLUDED.mem_max,
    disk_c_free_min = EXCLUDED.disk_c_free_min, disks_min = EXCLUDED.disks_min, samples = EXCLUDED.samples`;

// Reihenfolge ist Pflicht: erst verdichten (Stunde, dann Tag), dann löschen — sonst verschwänden
// Rohwerte, bevor ihre Stunde gerechnet ist.
function statements(env) {
  const list = env ? buildRetention(env) : RETENTION;
  return [
    { table: "rmm_device_metrics_hourly (aggregieren)", sql: AGGREGATE_HOURLY },
    { table: "rmm_device_metrics_daily (aggregieren)", sql: AGGREGATE_DAILY },
    ...list.map((r) => ({ table: r.table, sql: r.sql })),
  ];
}

module.exports = { RETENTION, AGGREGATE_HOURLY, AGGREGATE_DAILY, statements, metricDays, deviceEventDays, buildRetention };
