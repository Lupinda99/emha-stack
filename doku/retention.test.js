const { test } = require("node:test");
const assert = require("node:assert/strict");
const r = require("./retention");

test("Audit wird nie aufgeräumt, Messwerte roh 30 Tage, Aggregate zuerst", () => {
  const s = r.statements();
  assert.equal(s.some((x) => /audit_log/.test(x.sql)), false);
  assert.equal(s[0].sql.includes("INSERT INTO rmm_device_metrics_hourly"), true);
  assert.equal(r.RETENTION.find((x) => x.table === "rmm_device_metrics").days, 30);
});

test("jede Löschanweisung hat ein WHERE mit Zeitbezug — nie ein nacktes DELETE", () => {
  for (const x of r.RETENTION) {
    // Neben DELETE gibt es genau eine Form: eine Spalte leeren (Werkzeug-Ergebnisse, Migration 022).
    assert.match(x.sql, /^(DELETE FROM \w+|UPDATE \w+ SET \w+ = NULL) WHERE .*now\(\) - interval/);
  }
});

// Review 2, Befund D5: die Tabelle aus Migration 018 hatte keine Aufbewahrungsregel.
test("abgelaufene Credential-Zeilen werden nach 90 Tagen entfernt — das aktuelle nie", () => {
  const rule = r.RETENTION.find((x) => x.table === "rmm_agent_credentials");
  assert.notEqual(rule, undefined);
  assert.equal(rule.days, 90);
  // Ohne diese Bedingung löschte die Regel das gültige Credential jedes Agenten, der sich seit
  // 90 Tagen nicht gemeldet hat — und sperrte ihn damit endgültig aus.
  assert.match(rule.sql, /valid_until IS NOT NULL/);
});

test("offene Vorschläge und wartende Befehle bleiben; geprüfte Eingänge nach 90 Tagen weg", () => {
  assert.match(r.RETENTION.find((x) => x.table === "rmm_sync_suggestions").sql, /status <> 'pending'/);
  assert.match(r.RETENTION.find((x) => x.table === "rmm_commands").sql, /status IN \('success','failed','warning','expired','cancelled'\)/);
  assert.match(r.RETENTION.find((x) => x.table === "rmm_inventory_uploads").sql, /'reviewed','discarded'/);
});

// Befund 8: die Verdichtung ist die ERSTE Anweisung des Aufräumjobs und die einzige, die über
// agentengelieferte Werte rechnet. Ein harter Cast darin legte früher den ganzen Job lahm
// (disks: [{"drive":"C:","freeGb":"pwn"}] → invalid input syntax for type real).
test("die Verdichtung castet nie ungeprüft aus dem JSONB der Laufwerke", () => {
  const sql = r.AGGREGATE_HOURLY;
  assert.match(sql, /jsonb_typeof\(d->'freeGb'\) = 'number'/);
  assert.match(sql, /jsonb_typeof\(d->'totalGb'\) = 'number'/);
  assert.match(sql, /jsonb_typeof\(d\) = 'object'/);
  assert.match(sql, /jsonb_typeof\(disks\) = 'array'/);
});

// Tiefe-Audit A8, Szenario 19 und Bug 3/4.
test("Messwerte: Roh → Stunde → Tag, erst verdichten, dann löschen", () => {
  const s = r.statements();
  assert.match(s[0].sql, /INSERT INTO rmm_device_metrics_hourly/);
  assert.match(s[1].sql, /INSERT INTO rmm_device_metrics_daily/);
  assert.ok(s.slice(2).every((x) => !/^\s*(WITH|INSERT)/.test(x.sql)));
  assert.equal(r.RETENTION.find((x) => x.table === "rmm_device_metrics_daily").days, 1825);
});

test("die Stundenverdichtung rechnet nur frisch eingegangene Stunden der letzten 3 Tage, nie die ganze Tabelle", () => {
  assert.match(r.AGGREGATE_HOURLY, /received_at >= now\(\) - interval '6 hours'/);
  assert.match(r.AGGREGATE_HOURLY, /collected_at >= date_trunc\('hour', now\(\)\) - interval '3 days'/);
  assert.match(r.AGGREGATE_HOURLY, /ON CONFLICT \(general_device_id, hour\) DO UPDATE/);
  assert.match(r.AGGREGATE_DAILY, /interval '3 days'/);
});

test("Fristen der Messwerte sind einstellbar, aber nur in festen Grenzen", () => {
  assert.deepEqual(r.metricDays({}), { raw: 30, hourly: 365, daily: 1825 });
  assert.deepEqual(r.metricDays({ RMM_METRICS_RAW_DAYS: "7", RMM_METRICS_HOURLY_DAYS: "90", RMM_METRICS_DAILY_DAYS: "3000" }), { raw: 7, hourly: 90, daily: 3000 });
  // Zu klein/zu groß wird geklemmt, Unsinn ergibt den Standard — nie eine Frist von 0 Tagen.
  assert.deepEqual(r.metricDays({ RMM_METRICS_RAW_DAYS: "0", RMM_METRICS_HOURLY_DAYS: "5", RMM_METRICS_DAILY_DAYS: "abc" }), { raw: 2, hourly: 31, daily: 1825 });
  const sql = r.buildRetention({ RMM_METRICS_RAW_DAYS: "7" }).find((x) => x.table === "rmm_device_metrics").sql;
  assert.match(sql, /interval '7 days'/);
});

test("Inventar-Eingang: ersetzte nach 7 Tagen, unbearbeitete nach 90 Tagen weg", () => {
  const sup = r.RETENTION.find((x) => x.table === "rmm_inventory_uploads (ersetzt)");
  const pend = r.RETENTION.find((x) => x.table === "rmm_inventory_uploads (unbearbeitet)");
  assert.match(sup.sql, /status = 'superseded' AND received_at < now\(\) - interval '7 days'/);
  assert.match(pend.sql, /status = 'pending' AND received_at < now\(\) - interval '90 days'/);
});

test("Befehle: das Löschen trägt created_at mit (BRIN-Index), am Ergebnis ändert das nichts", () => {
  const sql = r.RETENTION.find((x) => x.table === "rmm_commands").sql;
  assert.match(sql, /created_at < now\(\) - interval '90 days' AND COALESCE\(finished_at, created_at\) < now\(\) - interval '90 days'/);
});

// Gesundheitsscore (Paket D1, Migration 065): Tageswerte 400 Tage.
test("Gesundheitsscore: Tageswerte je Gerät und Kunde 400 Tage", () => {
  for (const t of ["rmm_health_daily", "rmm_health_customer_daily"]) {
    const rule = r.RETENTION.find((x) => x.table === t);
    assert.ok(rule, t);
    assert.equal(rule.days, 400);
    assert.equal(rule.sql, `DELETE FROM ${t} WHERE day < (now() - interval '400 days')::date`);
  }
});

// Wartung-Delta (Paket G1, Migration 066): Serien legen Woche für Woche konkrete Zeilen an — abgeschlossene Fenster
// und Termine fallen nach 400 Tagen; Serienzeilen (recurrence) und laufende bzw. kommende Fenster nie.
test("Wartungsfenster: abgeschlossene Zeilen nach 400 Tagen, nie Serienzeilen oder Kommendes", () => {
  const rule = r.RETENTION.find((x) => x.table === "rmm_maintenance");
  assert.ok(rule);
  assert.equal(rule.days, 400);
  assert.match(rule.sql, /^DELETE FROM rmm_maintenance WHERE recurrence IS NULL AND LEAST\(ends_at, COALESCE\(ended_at, ends_at\)\) < now\(\) - interval '400 days'$/);
});


test("Wartungsserien: Serienzeilen erst 400 Tage nach Ende bzw. Enddatum", () => {
  const rule = r.RETENTION.find((x) => x.table === "rmm_maintenance (Serien)");
  assert.ok(rule);
  assert.equal(rule.days, 400);
  assert.ok(rule.sql.startsWith("DELETE FROM rmm_maintenance WHERE recurrence IS NOT NULL AND (ended_at < now() - interval '400 days' OR "));
  assert.ok(rule.sql.includes("COALESCE(recurrence->>'until', '9999-12-31') < to_char(now() AT TIME ZONE 'Europe/Berlin' - interval '400 days', 'YYYY-MM-DD')"));
});

test("Geräte-Ereignisse: Vorgabe 400 Tage, RMM_DEVICE_EVENTS_DAYS in festen Grenzen (mindestens 90)", () => {
  const rule = r.buildRetention({}).find((x) => x.table === "rmm_device_events");
  assert.ok(rule);
  assert.equal(rule.days, 400);
  assert.equal(rule.sql, "DELETE FROM rmm_device_events WHERE at < now() - interval '400 days'");
  assert.equal(r.deviceEventDays({ RMM_DEVICE_EVENTS_DAYS: "120" }), 120);
  assert.equal(r.deviceEventDays({ RMM_DEVICE_EVENTS_DAYS: "30" }), 90, "nie unter 90");
  assert.equal(r.deviceEventDays({ RMM_DEVICE_EVENTS_DAYS: "99999" }), 3650);
  assert.equal(r.deviceEventDays({ RMM_DEVICE_EVENTS_DAYS: "'; DROP TABLE x; --" }), 400, "nur Zahlen landen im SQL");
  assert.match(r.buildRetention({ RMM_DEVICE_EVENTS_DAYS: "200" }).find((x) => x.table === "rmm_device_events").sql, /interval '200 days'$/);
});
