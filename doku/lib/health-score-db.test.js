// Gesundheitsscore (Paket D1) gegen eine Wegwerf-Datenbank: Migration 065, das Sammeln der Eingaben
// (Erreichbarkeit, Patches mit Ablehnung, Virenschutz über die Richtlinie, Datensicherung, Laufwerk,
// Alarme, Neustart, Garantie), der Tagesjob (idempotent, Unterschreitung einmal als Ereignis, Demo-
// Kunden still), Live gegen gespeichert, Kunde mit Trend, Lagebild, Attention und Aufbewahrung.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("../test-db");

if (!enabled) {
  test("health-score-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.PUBLIC_BASE_URL = "https://doku.example.test";
  const hs = require("./health-score");
  const store = require("./health-score-store");
  const lib = require("@emha/stack-core/stack-events");
  const dokuEvents = require("./doku-events");
  let db, q, emitter;
  const ids = {};
  const quiet = { log() {}, warn() {}, error() {} };
  const NOW = Date.now();
  const TODAY = hs.berlinDay(NOW);
  let seq = 0;

  const customer = async (name, { deleted = false, central = null } = {}) =>
    (await q(`INSERT INTO customers (name, deleted_at, central_id) VALUES ($1, $2, $3) RETURNING id`, [name, deleted ? new Date() : null, central])).rows[0].id;
  const device = async (cid, name, extra = {}) => (await q(
    `INSERT INTO general_devices (customer_id, name, geraetetyp, os, warranty_until, rmm_exempt, rmm_exempt_reason)
     VALUES ($1, $2, 'PC', 'Windows 11 Pro', $3, $4, $5) RETURNING id`,
    [cid, name, extra.warranty || "", Boolean(extra.exempt), extra.exempt ? "Messrechner ohne Netz" : ""])).rows[0].id;
  const agent = async (cid, gid, host, minutesAgo, { status = "active", pending = false, enrolledDays = 60 } = {}) => {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, agent_version, service_mode,
                               last_seen_at, last_heartbeat_at, enrolled_at, approval_pending_at, os, device_type)
       VALUES ($1, $2, $3, $4, $5, '2.7.3', true, now() - ($6 || ' minutes')::interval, now() - ($6 || ' minutes')::interval,
               now() - ($7 || ' days')::interval, $8, 'Windows 11 Pro', 'desktop') RETURNING id`,
      [cid, gid, host, `hs-hash-${seq}`, status, String(minutesAgo), String(enrolledDays), pending ? new Date() : null])).rows[0].id;
  };
  // Stundenwerte der letzten 7 Tage: `hours` Stunden mit Messwerten (die jüngsten zuerst).
  const hourly = async (gid, hours) => q(
    `INSERT INTO rmm_device_metrics_hourly (general_device_id, hour, cpu_avg, mem_avg, samples)
     SELECT $1, date_trunc('hour', now()) - (g || ' hours')::interval, 5, 20, 12 FROM generate_series(1, $2) g`, [gid, hours]);
  const metric = async (gid, aid, minutesAgo, { disks = [{ drive: "C:", freeGb: 120, totalGb: 200 }], reboot = false } = {}) => q(
    `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, mem_percent, disks, pending_reboot)
     VALUES ($1, $2, now() - ($3 || ' minutes')::interval, 5, 20, $4::jsonb, $5)`, [gid, aid, String(minutesAgo), JSON.stringify(disks), reboot]);
  const patch = async (aid, uid, severity, status, daysAgo) => q(
    `INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, severity, status, first_seen_at)
     VALUES ($1, $2, $2, $2, $3, $4, now() - ($5 || ' days')::interval)`, [aid, uid, severity, status, String(daysAgo)]);
  const alert = async (cid, gid, severity, status = "open") => q(
    `INSERT INTO rmm_alerts (customer_id, general_device_id, severity, status, kind, title) VALUES ($1, $2, $3, $4, 'check', 'Testalarm')`, [cid, gid, severity, status]);

  before(async () => {
    db = await freshDb();
    q = (sql, params) => db.pool.query(sql, params);
    emitter = lib.createEventEmitter({ app: "doku", adapter: lib.pgOutbox(db.pool), log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Kundenstamm"); } });
    await emitter.start();
    dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });

    ids.A = await customer("Alpha GmbH", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000001" });
    ids.B = await customer("Beta AG", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000002" });
    ids.T = await customer("Gelöscht AG", { deleted: true });
    ids.D = await customer("Demo GmbH", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000004" });
    await q(`INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
             VALUES ($1, 'Demo GmbH', 'rmm_demo', 'RMM-Demo', 'created', 'Demo', 'seed-demo')`, [ids.D]);

    // Alpha: ein gesundes Gerät (abgelehnter alter Patch zählt nicht), ein krankes, ein Server mit Sicherungssorgen,
    // eines in Quarantäne (zählt nicht) und ein bewusst ausgenommenes (Wert ja, Kundenmittel nein).
    ids.gGut = await device(ids.A, "PC-GUT");
    ids.aGut = await agent(ids.A, ids.gGut, "PC-GUT", 1);
    await metric(ids.gGut, ids.aGut, 2);
    await hourly(ids.gGut, 167);
    await patch(ids.aGut, "kb-abgelehnt", "Critical", "detected", 40);
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by) VALUES ('kb-abgelehnt', $1, 'declined', 'test')`, [ids.A]);
    await patch(ids.aGut, "kb-treiber", "", "detected", 40);

    ids.gKrank = await device(ids.A, "PC-KRANK", { warranty: "2020-01-31" });
    ids.aKrank = await agent(ids.A, ids.gKrank, "PC-KRANK", 3);
    await metric(ids.gKrank, ids.aKrank, 3);
    await hourly(ids.gKrank, 160);
    await patch(ids.aKrank, "kb-alt", "Critical", "detected", 41);
    await patch(ids.aKrank, "kb-mittel", "Important", "detected", 10);
    await patch(ids.aKrank, "kb-kaputt", "Moderate", "failed", 2);
    await patch(ids.aKrank, "kb-fertig", "Critical", "installed", 50);
    await q(`INSERT INTO rmm_av_agents (agent_id, last_result_at, products, defender) VALUES ($1, now(), '[]'::jsonb, '{}'::jsonb)`, [ids.aKrank]);
    await q(`INSERT INTO rmm_av_threats (agent_id, detection_key, name, status, detected_at) VALUES ($1, 'k1', 'Trojan:Test', 'active', now() - interval '5 hours'),
             ($1, 'k2', 'Alt:Test', 'quarantined', now() - interval '3 days')`, [ids.aKrank]);
    await alert(ids.A, ids.gKrank, "critical");
    await alert(ids.A, ids.gKrank, "info");
    await alert(ids.A, ids.gKrank, "warning", "resolved");

    ids.gSrv = await device(ids.A, "SRV-BACKUP");
    ids.aSrv = await agent(ids.A, ids.gSrv, "SRV-BACKUP", 1);
    await metric(ids.gSrv, ids.aSrv, 1, { disks: [{ drive: "C:", freeGb: 30, totalGb: 200 }, { drive: "D:", freeGb: 5, totalGb: 1000 }] });
    await hourly(ids.gSrv, 168);
    await q(`INSERT INTO rmm_backup_jobs (agent_id, job_key, product, name, last_run_at, last_result, last_success_at, first_seen_at)
             VALUES ($1, 'j1', 'veeam_br', 'Server täglich', now() - interval '3 hours', 'failed', now() - interval '5 days', now() - interval '60 days'),
                    ($1, 'j2', 'veeam_br', 'Alt, nicht überwacht', now() - interval '30 days', 'failed', NULL, now() - interval '60 days')`, [ids.aSrv]);
    await q(`UPDATE rmm_backup_jobs SET monitored = false WHERE job_key = 'j2'`);

    ids.gQuar = await device(ids.A, "NB-NEU");
    ids.aQuar = await agent(ids.A, ids.gQuar, "NB-NEU", 1, { status: "quarantined", pending: true });

    ids.gExempt = await device(ids.A, "MESS-01", { exempt: true });
    ids.aExempt = await agent(ids.A, ids.gExempt, "MESS-01", 2);
    await metric(ids.gExempt, ids.aExempt, 2, { disks: [{ drive: "C:", freeGb: 1, totalGb: 100 }] });

    // Beta: lange offline, in der Woche kaum gemessen, Neustart seit 20 Tagen ausstehend.
    ids.gOff = await device(ids.B, "PC-OFF");
    ids.aOff = await agent(ids.B, ids.gOff, "PC-OFF", 3 * 24 * 60);
    await metric(ids.gOff, ids.aOff, 25 * 24 * 60, { reboot: false });
    await metric(ids.gOff, ids.aOff, 20 * 24 * 60, { reboot: true });
    await metric(ids.gOff, ids.aOff, 3 * 24 * 60 + 5, { reboot: true });
    await hourly(ids.gOff, 90);

    // Gelöscht: zählt nirgends. Demo: wird gerechnet, meldet aber kein Ereignis.
    ids.gT = await device(ids.T, "PC-T");
    ids.aT = await agent(ids.T, ids.gT, "PC-T", 1);
    ids.gDemo = await device(ids.D, "PC-DEMO");
    ids.aDemo = await agent(ids.D, ids.gDemo, "PC-DEMO", 1);
    await metric(ids.gDemo, ids.aDemo, 1);
    await alert(ids.D, ids.gDemo, "critical");
    await alert(ids.D, ids.gDemo, "critical");
    await q(`INSERT INTO rmm_av_agents (agent_id, last_result_at, products, defender) VALUES ($1, now(), '[]'::jsonb, '{}'::jsonb)`, [ids.aDemo]);
  });
  after(async () => {
    emitter.stop();
    await db.drop();
  });

  const byAgent = (rows) => new Map(rows.map((r) => [r.agentId, r]));
  const reasonKeys = (r) => r.reasons.map((x) => x.key).sort();
  const outboxTypes = async () => (await q("SELECT payload_json FROM event_outbox")).rows.map((r) => JSON.parse(r.payload_json)).filter((e) => e.type === "device.health_dropped");

  test("Migration 065: Tabellen mit Schlüssel und Prüfungen", async () => {
    const t = (await q(`SELECT table_name FROM information_schema.tables WHERE table_name IN ('rmm_health_daily', 'rmm_health_customer_daily') ORDER BY 1`)).rows.map((r) => r.table_name);
    assert.deepEqual(t, ["rmm_health_customer_daily", "rmm_health_daily"]);
    await assert.rejects(q(`INSERT INTO rmm_health_daily (agent_id, day, score) VALUES ($1, CURRENT_DATE - 200, 101)`, [ids.aGut]), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_health_customer_daily (customer_id, day, score, devices) VALUES ($1, CURRENT_DATE - 200, 50, 0)`, [ids.A]), /check/i);
  });

  test("Eingaben und Wert je Agent: jede Quelle zählt, Quarantäne und gelöschte Kunden fehlen", async () => {
    const rows = byAgent(await store.computeLive(db.pool, { now: Date.now() }));
    assert.ok(!rows.has(ids.aQuar), "Quarantäne zählt nicht");
    assert.ok(!rows.has(ids.aT), "gelöschter Kunde zählt nicht");

    const gut = rows.get(ids.aGut);
    assert.equal(gut.score, 100, JSON.stringify(gut.reasons));
    assert.equal(gut.name, "PC-GUT");
    assert.equal(gut.deviceId, ids.gGut);

    const krank = rows.get(ids.aKrank);
    assert.deepEqual(reasonKeys(krank), ["alerts", "avMissing", "avThreat", "patchesFailed", "patchesOld"].sort());
    assert.equal(krank.score, 100 - 20 - 10 - 20 - 25 - 15);
    assert.equal(krank.reasons.find((r) => r.key === "alerts").text, "1 offener Alarm (1 hoch)");
    assert.match(krank.reasons.find((r) => r.key === "avThreat").text, /^1 Fund/);
    assert.deepEqual(krank.hints.map((h) => h.key), ["warranty"]);

    const srv = rows.get(ids.aSrv);
    assert.deepEqual(reasonKeys(srv), ["backupFailed", "backupStale", "diskLow"].sort(), "C: 15 % frei, D: zählt nicht; nicht überwachter Auftrag zählt nicht");
    assert.equal(srv.score, 60);

    const off = rows.get(ids.aOff);
    assert.deepEqual(reasonKeys(off), ["offline", "offlineShare", "rebootPending"].sort());
    assert.equal(off.score, 55);
    assert.match(off.reasons.find((r) => r.key === "rebootPending").text, /seit 20 Tagen/);

    assert.equal(rows.get(ids.aExempt).exempt, true);
    assert.equal(rows.get(ids.aExempt).score, 85);
  });

  test("Tagesjob: schreibt je Agent und Kunde, ein zweiter Lauf am selben Tag ändert nur Werte", async () => {
    // Vortag: PC-KRANK war noch über der Schwelle, PC-DEMO auch, SRV-BACKUP schon darunter.
    const yesterday = hs.addDays(TODAY, -1);
    await q(`INSERT INTO rmm_health_daily (agent_id, day, score) VALUES ($1, $4, 80), ($2, $4, 90), ($3, $4, 50)`, [ids.aKrank, ids.aDemo, ids.aSrv, yesterday]);
    const r1 = await store.runDaily(db.pool, { now: Date.now(), log: quiet });
    assert.equal(r1.day, TODAY);
    assert.equal(r1.agents, 6);
    const rows1 = (await q(`SELECT agent_id, score, reasons_json FROM rmm_health_daily WHERE day = $1 ORDER BY agent_id`, [TODAY])).rows;
    assert.equal(rows1.length, 6);
    const krank = rows1.find((r) => r.agent_id === ids.aKrank);
    assert.equal(krank.score, 10);
    assert.ok(Array.isArray(krank.reasons_json) && krank.reasons_json[0].points === 25);
    const cust = new Map((await q(`SELECT customer_id, score, devices FROM rmm_health_customer_daily WHERE day = $1`, [TODAY])).rows.map((r) => [r.customer_id, r]));
    assert.deepEqual({ ...cust.get(ids.A) }, { customer_id: ids.A, score: Math.round((100 + 10 + 60) / 3), devices: 3 }, "ohne Quarantäne und ohne ausgenommenes Gerät");
    assert.equal(cust.get(ids.B).score, 55);
    assert.ok(!cust.has(ids.T));

    const events = await outboxTypes();
    assert.equal(events.length, 1, "nur PC-KRANK fiel unter 60 (SRV-BACKUP war schon darunter, PC-OFF ohne Vortag, Demo still)");
    assert.equal(events[0].subject.ref, `emha:doku:device:g${ids.gKrank}`);
    assert.equal(events[0].data.score, 10);
    assert.equal(events[0].data.device, "PC-KRANK");
    assert.equal(events[0].data.previous, 80);
    assert.match(events[0].data.reason, /Fund/);
    assert.equal(events[0].customer_id, "aaaaaaaa-bbbb-cccc-dddd-000000000001");

    await q(`UPDATE rmm_alerts SET status = 'resolved' WHERE general_device_id = $1`, [ids.gKrank]);
    const r2 = await store.runDaily(db.pool, { now: Date.now(), log: quiet });
    assert.equal(r2.agents, 6);
    const rows2 = (await q(`SELECT agent_id, score FROM rmm_health_daily WHERE day = $1 ORDER BY agent_id`, [TODAY])).rows;
    assert.equal(rows2.length, 6, "keine zweite Zeile je Tag");
    assert.equal(rows2.find((r) => r.agent_id === ids.aKrank).score, 25, "Alarm aufgelöst: neuer Wert");
    assert.equal((await outboxTypes()).length, 1, "einmal je Unterschreitung");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_health_customer_daily WHERE day = $1`, [TODAY])).rows[0].n, 3);
  });

  test("Live gegen gespeichert: die Geräteseite rechnet dasselbe wie der Tagesjob, Verlauf 30 Tage", async () => {
    await q(`INSERT INTO rmm_health_daily (agent_id, day, score) VALUES ($1, $2, 70)`, [ids.aKrank, hs.addDays(TODAY, -10)]);
    const d = await store.agentDetail(db.pool, ids.aKrank, { now: Date.now(), scope: SYSTEM });
    const stored = (await q(`SELECT score FROM rmm_health_daily WHERE agent_id = $1 AND day = $2`, [ids.aKrank, TODAY])).rows[0].score;
    assert.equal(d.score, stored);
    assert.equal(d.stored, stored);
    assert.equal(d.word, "kritisch");
    assert.equal(d.sign, "✕");
    assert.equal(d.history.length, 30);
    assert.equal(d.history[29].day, TODAY);
    assert.equal(d.history[29].score, d.score);
    assert.equal(d.history[28].score, 80);
    assert.equal(d.history[19].score, 70);
    assert.equal(d.customerId, ids.A);
    assert.equal(d.deviceId, ids.gKrank);
    const q1 = await store.agentDetail(db.pool, ids.aQuar, { now: Date.now(), scope: SYSTEM });
    assert.equal(q1.score, null);
    assert.match(q1.note, /Freigabe|Quarantäne/);
    assert.equal(await store.agentDetail(db.pool, 999999, { now: Date.now(), scope: SYSTEM }), null);
  });

  test("Gerätekarte der Ticketakte (D4): healthFor rechnet denselben Wert wie die Geräteseite, ohne Wert null", async () => {
    const { healthFor } = require("./device-brief");
    const d = await store.agentDetail(db.pool, ids.aKrank, { now: Date.now(), scope: SYSTEM });
    const h = await healthFor(db.pool, { agentId: ids.aKrank, now: Date.now() });
    assert.equal(h.score, d.score);
    assert.equal(h.word, "kritisch");
    assert.equal(h.level, "kritisch");
    assert.equal(await healthFor(db.pool, { agentId: ids.aQuar, now: Date.now() }), null);
  });

  test("Kunde: Wert, Wort, Trend gegen vor 7 Tagen, schlechteste Geräte mit Hauptgrund", async () => {
    await q(`INSERT INTO rmm_health_customer_daily (customer_id, day, score, devices) VALUES ($1, $2, 75, 3)`, [ids.A, hs.addDays(TODAY, -7)]);
    const c = await store.customerHealth(db.pool, ids.A, { now: Date.now(), scope: SYSTEM });
    assert.equal(c.available, true);
    assert.equal(c.live, false);
    assert.equal(c.score, Math.round((100 + 25 + 60) / 3));
    assert.equal(c.word, "beobachten");
    assert.deepEqual({ dir: c.trend.dir, sign: c.trend.sign, word: c.trend.word }, { dir: "down", sign: "▼", word: "schlechter" });
    assert.equal(c.trend.since, hs.addDays(TODAY, -7));
    assert.deepEqual(c.counts, { gut: 1, beobachten: 1, kritisch: 1 });
    assert.deepEqual(c.worst.map((w) => w.name), ["PC-KRANK", "SRV-BACKUP", "PC-GUT"]);
    assert.match(c.worst[0].reason, /Fund/);
    assert.equal(c.history.length, 30);
    // Ohne gespeicherten Wert (Job noch nicht gelaufen): live, ohne Trend.
    const e = await customer("Neu KG");
    const g = await device(e, "PC-NEU");
    await agent(e, g, "PC-NEU", 1);
    const live = await store.customerHealth(db.pool, e, { now: Date.now(), scope: SYSTEM });
    assert.equal(live.live, true);
    assert.equal(live.trend, null);
    assert.ok(Number.isInteger(live.score));
    // Kunde ohne agentenfähige Geräte: kein Wert.
    const none = await store.customerHealth(db.pool, await customer("Leer KG"), { now: Date.now(), scope: SYSTEM });
    assert.equal(none.available, false);
    assert.equal(none.score, null);
  });

  test("Lagebild: Verteilung über alle Kunden und die schlechtesten Geräte mit Hauptgrund", async () => {
    const o = await store.overview(db.pool, { now: Date.now(), scope: SYSTEM });
    assert.equal(o.day, TODAY);
    assert.equal(o.devices.total, 5, "ohne das bewusst ausgenommene Gerät");
    assert.equal(o.devices.gut + o.devices.beobachten + o.devices.kritisch, 5);
    assert.ok(!o.worst.some((w) => w.agentId === ids.aExempt));
    assert.ok(o.customers.total >= 3);
    assert.ok(o.worst.length <= 10);
    const scores = o.worst.map((w) => w.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => a - b));
    const krank = o.worst.find((w) => w.agentId === ids.aKrank);
    assert.equal(krank.customerName, "Alpha GmbH");
    assert.match(krank.reason, /Fund/);
    assert.equal(krank.sign, "✕");
  });

  test("Attention: Kunde unter 60 mit Zahl der kritischen Geräte, Schlüssel mit Tag", async () => {
    const items = await store.attentionItems(db.pool, { now: Date.now(), link: (id) => `https://x/${id}`, customer: (id) => ({ id: `c${id}`, name: `K${id}` }), scope: SYSTEM });
    const beta = items.find((i) => i.customer.id === `c${ids.B}`);
    assert.ok(beta, JSON.stringify(items));
    assert.equal(beta.severity, "warning");
    assert.equal(beta.problem, "Kunde unter 60: 1 Gerät kritisch");
    assert.equal(beta.dedupeKey, `health-low:${ids.B}:${TODAY}`);
    assert.equal(beta.id, `doku:health-low:${ids.B}:${TODAY}`);
    assert.equal(beta.action.url, `https://x/${ids.B}`);
    assert.ok(!items.some((i) => i.customer.id === `c${ids.A}`), "Alpha liegt über 60");
  });

  test("Kachel für den Kundenstamm: Wert mit Wort, Stufe als Schwere, Zahlen in meta", async () => {
    const s = await store.summaryTile(db.pool, ids.B, { now: Date.now(), url: "https://doku.example.test/?customer=b#/kunde" });
    assert.equal(s.health.score, 55);
    assert.equal(s.item.label, "Gesundheitsscore");
    assert.equal(s.item.value, "55 · kritisch");
    assert.equal(s.item.severity, "critical");
    assert.equal(s.item.meta.critical, 1);
    assert.equal(await store.summaryTile(db.pool, await customer("Ohne Geräte"), { now: Date.now(), url: "x" }), null);
  });

  test("Tagesjob-Takt: 05:30 Berlin, Nachholen beim Start, einmal je Tag", async () => {
    const runs = [];
    const job = store.createDailyJob({ pool: db.pool, log: quiet, run: async (pool, opts) => { runs.push(opts.now); return { day: hs.berlinDay(opts.now), agents: 0 }; } });
    const day = "2031-03-10"; // ohne Zeilen in der Datenbank
    const at = (hhmm) => Date.parse(`${day}T${hhmm}:00+01:00`);
    assert.equal((await job.tick({ now: at("03:00") })).ran, true, "kein Wert für gestern: sofort nachholen");
    assert.equal((await job.tick({ now: at("06:00") })).skipped, "schon-gelaufen");
    const job2 = store.createDailyJob({ pool: db.pool, log: quiet, run: async (pool, opts) => { runs.push(opts.now); return { day: hs.berlinDay(opts.now), agents: 0 }; } });
    await q(`INSERT INTO rmm_health_daily (agent_id, day, score) VALUES ($1, $2, 90)`, [ids.aGut, hs.addDays(day, -1)]);
    assert.equal((await job2.tick({ now: at("05:00") })).skipped, "vor-0530", "gestern da: bis 05:30 warten");
    assert.equal((await job2.tick({ now: at("05:31") })).ran, true);
    assert.equal(runs.length, 2);
  });

  test("Aufbewahrung: Zeilen älter als 400 Tage fallen, jüngere bleiben", async () => {
    const retention = require("../retention");
    await q(`INSERT INTO rmm_health_daily (agent_id, day, score) VALUES ($1, CURRENT_DATE - 401, 50), ($1, CURRENT_DATE - 399, 50)`, [ids.aGut]);
    await q(`INSERT INTO rmm_health_customer_daily (customer_id, day, score, devices) VALUES ($1, CURRENT_DATE - 401, 50, 1), ($1, CURRENT_DATE - 399, 50, 1)`, [ids.A]);
    for (const r of retention.RETENTION.filter((x) => x.table.startsWith("rmm_health"))) await q(r.sql);
    const left = (await q(`SELECT (CURRENT_DATE - day) AS age FROM rmm_health_daily WHERE agent_id = $1 AND day < CURRENT_DATE - 300
                           UNION ALL SELECT (CURRENT_DATE - day) FROM rmm_health_customer_daily WHERE customer_id = $2 AND day < CURRENT_DATE - 300`, [ids.aGut, ids.A])).rows.map((r) => r.age);
    assert.deepEqual(left, [399, 399]);
  });

  // Wartung-Delta (Paket G1): Stunden im Wartungsfenster zählen im Offline-Anteil nicht (windowsForDevices).
  test("Wartungsfenster: ein Gerät, das 40 Stunden bewusst aus war, bekommt keinen Offline-Abzug — ohne Fenster schon", async () => {
    const cid = await customer("Wartung Score GmbH");
    const gid = await device(cid, "SRV-MIGRATION");
    const aid = await agent(cid, gid, "SRV-MIGRATION", 1);
    await metric(gid, aid, 1);
    // Stunden 60–99 zurück ohne Messwerte (40 Stunden), sonst durchgehend.
    await q(`INSERT INTO rmm_device_metrics_hourly (general_device_id, hour, cpu_avg, mem_avg, samples)
             SELECT $1, date_trunc('hour', now()) - (g || ' hours')::interval, 5, 20, 12 FROM generate_series(1, 168) g WHERE g NOT BETWEEN 60 AND 99`, [gid]);
    const score = async () => (await store.computeLive(db.pool, { agentIds: [aid] }))[0];
    const without = await score();
    assert.ok(without.reasons.some((r) => r.key === "offlineShare"), "ohne Fenster: 24 % offline");
    const win = (await q(`INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, reason)
                          VALUES ('device', $1, $2, date_trunc('hour', now()) - interval '100 hours', date_trunc('hour', now()) - interval '59 hours', 'Migration') RETURNING id`, [cid, gid])).rows[0].id;
    const withWin = await score();
    assert.equal(withWin.reasons.some((r) => r.key === "offlineShare"), false, "mit Fenster: die 40 Stunden zählen nicht");
    assert.equal(withWin.score, without.score + 10, "genau der Abzug für den Offline-Anteil (10) fällt weg");
    // Eine Serienzeile ist kein Fenster: sie nimmt keine Stunden heraus.
    await q(`DELETE FROM rmm_maintenance WHERE id = $1`, [win]);
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, recurrence, series_id)
             VALUES ('device', $1, $2, date_trunc('hour', now()) - interval '100 hours', date_trunc('hour', now()) - interval '59 hours',
                     '{"weekdays":[7],"start_time":"02:00","duration_min":60,"tz":"Europe/Berlin","until":null}'::jsonb, gen_random_uuid())`, [cid, gid]);
    assert.ok((await score()).reasons.some((r) => r.key === "offlineShare"), "Serienzeile ohne Wirkung auf den Score");
  });
}
