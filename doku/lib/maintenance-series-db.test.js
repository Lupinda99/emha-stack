// Wartungsserien (Paket G1, Migration 066) gegen eine Wegwerf-Datenbank: Migration auf vorhandenen
// Fenstern, Serienzeilen sind keine Fenster, Termine anlegen (zweimal laufen = dieselben Zeilen),
// Beenden / Löschen / Ändern, der Minutentakt mit den Ereignissen maintenance.started/-ended (genau
// einmal), und: ein Fund des Virenschutzes im Serienfenster öffnet Alarm und Ticket.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("../test-db");

if (!enabled) {
  test("maintenance-series-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  process.env.PUBLIC_BASE_URL = "https://doku.example.test";
  const crypto = require("crypto");
  const maintenance = require("./maintenance");
  const series = require("./maintenance-series");
  const stackEvents = require("@emha/stack-core/stack-events");
  const dokuEvents = require("./doku-events");
  const schedule = require("../rmm/job-schedule");
  let db, q, emitter;
  const quiet = { log() {}, warn() {}, error() {} };
  const HOUR = 3600000;
  const DAY = 86400000;
  // Freitag, 2. Oktober 2026, 10:00 Uhr Berliner Zeit — für alle Rechnungen mit festem `now`.
  const NOW = new Date("2026-10-02T08:00:00Z");
  const SUNDAY_RULE = { weekdays: [7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null };

  let seq = 0;
  const customer = async (name, central = null) => (await q(`INSERT INTO customers (name, central_id) VALUES ($1, $2) RETURNING id`, [name, central])).rows[0].id;
  const location = async (cid, name) => (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, $2) RETURNING id`, [cid, name])).rows[0].id;
  async function device(cid, name, { locationId = null, agent = true } = {}) {
    seq += 1;
    const id = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os, location_id) VALUES ($1, $2, 'Server', 'Windows Server 2022', $3) RETURNING id`, [cid, name, locationId])).rows[0].id;
    if (!agent) return { id };
    const row = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, last_seen_at, last_heartbeat_at, agent_version, os, role)
       VALUES ($1, $2, $3, $4, 'active', true, now(), now(), '2.7.3', 'Windows Server 2022', 'windows-server') RETURNING *`, [cid, id, name, `ms-hash-${seq}`])).rows[0];
    return { id, agentId: row.id, agent: row };
  }
  const rows = async (sql, params) => (await q(sql, params)).rows;
  const instances = (seriesId) => rows(`SELECT * FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL ORDER BY starts_at`, [seriesId]);
  const master = async (id) => (await rows(`SELECT * FROM rmm_maintenance WHERE id = $1`, [id]))[0];
  const iso = (d) => new Date(d).toISOString();
  // Serie so anlegen, wie die Route es nach ihrer Prüfung tut.
  async function newSeries(target, over = {}, { now = NOW, actor = "anna" } = {}) {
    const v = series.validateSeries({
      scope: target.scope, customerId: target.customerId, locationId: target.locationId, deviceId: target.deviceId,
      recurrence: { weekdays: [7], startTime: "02:00", durationMin: 180, ...(over.recurrence || {}) },
      reason: over.reason ?? "Patchtag", preferPatching: over.preferPatching, startsAt: over.startsAt,
    }, now);
    assert.equal(v.error, undefined, v.error);
    return series.createSeries(db.pool, { ...v.value, customerId: target.customerId }, { actor, now });
  }

  before(async () => {
    db = await freshDb();
    q = (sql, params) => db.pool.query(sql, params);
    emitter = stackEvents.createEventEmitter({ app: "doku", adapter: stackEvents.pgOutbox(db.pool), log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Kundenstamm"); } });
    await emitter.start();
    dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });
  });
  after(async () => {
    dokuEvents.useForTests({ emitter: null, pool: null });
    await db.drop();
  });

  // --- Migration -------------------------------------------------------------------------------------

  test("Migration 066 auf einem Bestand: vorhandene Fenster bleiben unverändert, bekommen Vorgaben und rückwirkende Ereignis-Marken; zweimal angewendet = nichts passiert", async () => {
    const pre = await freshDb({ upto: "065" });
    try {
      const pq = (sql, params) => pre.pool.query(sql, params);
      const cid = (await pq(`INSERT INTO customers (name) VALUES ('Alt GmbH') RETURNING id`)).rows[0].id;
      const ins = async (startH, endH, ended = false) => (await pq(
        `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, ended_at)
         VALUES ('customer', $1, now() + ($2 || ' hours')::interval, now() + ($3 || ' hours')::interval, 'alt', $4) RETURNING id`,
        [cid, String(startH), String(endH), ended ? new Date() : null])).rows[0].id;
      const past = await ins(-10, -8);
      const running = await ins(-1, 1);
      const planned = await ins(24, 26);
      const early = await ins(-3, 5, true);
      await applyMigration(pre.pool, "066");
      const cols = (await pq(`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
                                WHERE table_name = 'rmm_maintenance' AND column_name IN ('recurrence', 'series_id', 'prefer_patching', 'started_event_at', 'ended_event_at')`)).rows;
      const byName = Object.fromEntries(cols.map((c) => [c.column_name, c]));
      assert.equal(byName.recurrence.data_type, "jsonb");
      assert.equal(byName.series_id.data_type, "uuid");
      assert.equal(byName.prefer_patching.is_nullable, "NO");
      assert.match(byName.prefer_patching.column_default, /false/);
      assert.equal(cols.length, 5);
      const all = Object.fromEntries((await pq(`SELECT * FROM rmm_maintenance`)).rows.map((r) => [r.id, r]));
      for (const r of Object.values(all)) {
        assert.equal(r.recurrence, null);
        assert.equal(r.series_id, null);
        assert.equal(r.prefer_patching, false);
        assert.equal(r.reason, "alt", "bestehende Inhalte bleiben");
      }
      assert.ok(all[past].started_event_at && all[past].ended_event_at, "Vergangenes löst nichts mehr aus");
      assert.ok(all[running].started_event_at, "Laufendes hat seinen Beginn schon hinter sich");
      assert.equal(all[running].ended_event_at, null, "sein Ende meldet der Takt noch");
      assert.equal(all[planned].started_event_at, null);
      assert.equal(all[planned].ended_event_at, null);
      assert.ok(all[early].started_event_at && all[early].ended_event_at, "von Hand Beendetes ist erledigt");
      const before = (await pq(`SELECT count(*)::int AS n FROM rmm_maintenance`)).rows[0].n;
      await applyMigration(pre.pool, "066");
      assert.equal((await pq(`SELECT count(*)::int AS n FROM rmm_maintenance`)).rows[0].n, before);
      // Die Fenster funktionieren weiter wie vorher (ACTIVE_SQL): genau das laufende ist aktiv.
      const active = (await pq(`SELECT id FROM rmm_maintenance m WHERE ${maintenance.ACTIVE_SQL("m")}`)).rows.map((r) => r.id);
      assert.deepEqual(active, [running]);
    } finally {
      await pre.drop();
    }
  });

  // Nachbesserung Welle G (Review-Rest): 066 gab laufenden Fenstern die Beginn-Marke ohne Ereignis; ihr Ende kam trotzdem als
  // maintenance.ended. 077 setzt für diese Fenster auch die Ende-Marke — kein Ende ohne Beginn.
  test("Migration 077: ein beim Einspielen von 066 laufendes Fenster meldet kein maintenance.ended ohne maintenance.started", async () => {
    const pre = await freshDb({ upto: "065" });
    try {
      const pq = (sql, params) => pre.pool.query(sql, params);
      const cid = (await pq(`INSERT INTO customers (name) VALUES ('Laufend GmbH') RETURNING id`)).rows[0].id;
      const ins = async (startH, endH, ended = false) => (await pq(
        `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, ended_at)
         VALUES ('customer', $1, now() + ($2 || ' hours')::interval, now() + ($3 || ' hours')::interval, 'alt', $4) RETURNING id`,
        [cid, String(startH), String(endH), ended ? new Date() : null])).rows[0].id;
      const running = await ins(-1, 5);
      const planned = await ins(24, 26);
      const past = await ins(-10, -8);
      const early = await ins(-3, 5, true);
      await applyMigration(pre.pool, "066");
      const row = async (id) => (await pq(`SELECT * FROM rmm_maintenance WHERE id = $1`, [id])).rows[0];
      assert.equal((await row(running)).ended_event_at, null, "vor 077: das Ende würde noch gemeldet");
      assert.ok((await row(running)).started_event_at);
      await applyMigration(pre.pool, "077");
      const afterRunning = await row(running);
      assert.ok(afterRunning.started_event_at && afterRunning.ended_event_at, "Beginn und Ende stehen als erledigt: kein Ende ohne Beginn");
      assert.equal(new Date(afterRunning.ended_event_at).getTime(), new Date(afterRunning.ends_at).getTime());
      const stable = Object.fromEntries(await Promise.all([planned, past, early].map(async (id) => [id, await row(id)])));
      assert.equal(stable[planned].started_event_at, null, "Geplantes bleibt unberührt: Beginn und Ende werden gemeldet");
      assert.equal(stable[planned].ended_event_at, null);
      assert.ok(stable[past].ended_event_at && stable[early].ended_event_at, "Bereits Erledigtes bleibt erledigt");
      const snapshot = JSON.stringify(await pq(`SELECT id, started_event_at, ended_event_at FROM rmm_maintenance ORDER BY id`).then((r) => r.rows));
      await applyMigration(pre.pool, "077");
      assert.equal(JSON.stringify((await pq(`SELECT id, started_event_at, ended_event_at FROM rmm_maintenance ORDER BY id`)).rows), snapshot, "zweimal angewendet = nichts passiert");
    } finally {
      await pre.drop();
    }
  });

  test("Migration 077: ein vom Takt gemeldetes Fenster (Beginn-Marke = Zeit des Laufs) behält sein Ende; Serien und Zukünftiges bleiben unberührt", async () => {
    const cid = await customer("Takt-Nachtrag GmbH");
    const startsAt = new Date(Date.now() - 30 * 60000);
    const claimedAt = new Date(Date.now() - 29 * 60000 - 123); // der Takt rechnet nie mit exakt starts_at
    const made = await q(
      `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, started_event_at) VALUES ('customer', $1, $2, $3, 'x', $4) RETURNING id`,
      [cid, startsAt, new Date(Date.now() + 60 * 60000), claimedAt]);
    const backfilled = await q(
      `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, started_event_at) VALUES ('customer', $1, $2, $3, 'x', $2) RETURNING id`,
      [cid, startsAt, new Date(Date.now() + 60 * 60000)]);
    await applyMigration(db.pool, "077");
    const get = async (id) => (await q(`SELECT ended_event_at FROM rmm_maintenance WHERE id = $1`, [id])).rows[0].ended_event_at;
    assert.equal(await get(made.rows[0].id), null, "gemeldeter Beginn -> das Ende wird gemeldet");
    assert.ok(await get(backfilled.rows[0].id), "rückwirkende Marke -> kein Ende ohne Beginn");
  });

  test("Migration 066: Serienzeile braucht series_id, genau eine Serienzeile je Serie, ein Beginn je Serie nur einmal", async () => {
    const cid = await customer("Regeln GmbH");
    const sid = crypto.randomUUID();
    const insert = (over = {}) => q(
      `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, recurrence, series_id)
       VALUES ('customer', $1, $2, $3, $4::jsonb, $5)`,
      [cid, over.startsAt || NOW, over.endsAt || new Date(NOW.getTime() + HOUR), over.recurrence === undefined ? null : over.recurrence, over.seriesId === undefined ? null : over.seriesId]);
    await assert.rejects(insert({ recurrence: JSON.stringify(SUNDAY_RULE) }), (e) => e.code === "23514", "Serienzeile ohne series_id");
    await assert.rejects(insert({ recurrence: JSON.stringify([1, 2]), seriesId: sid }), (e) => e.code === "23514", "recurrence muss ein Objekt sein");
    await insert({ recurrence: JSON.stringify(SUNDAY_RULE), seriesId: sid });
    await assert.rejects(insert({ recurrence: JSON.stringify(SUNDAY_RULE), seriesId: sid }), (e) => e.code === "23505", "zweite Serienzeile derselben Serie");
    // Eine konkrete Zeile mit demselben Beginn wie die Serienzeile ist erlaubt …
    await insert({ seriesId: sid });
    // … aber nicht zweimal derselbe Beginn in derselben Serie.
    await assert.rejects(insert({ seriesId: sid }), (e) => e.code === "23505", "(series_id, starts_at) ist eindeutig");
    await insert({ seriesId: sid, startsAt: new Date(NOW.getTime() + DAY), endsAt: new Date(NOW.getTime() + DAY + HOUR) });
    // Einzelfenster ohne Serie dürfen beliebig oft denselben Beginn haben.
    await insert();
    await insert();
  });

  // --- Serienzeilen sind keine Fenster ------------------------------------------------------------------

  test("Serienzeile ist kein Fenster: ACTIVE_SQL, Geräte in Wartung, Fensterliste, bevorzugte Fenster und Dauerwartung übergehen sie — auch wenn ihre Buchführung gerade 'läuft'", async () => {
    const cid = await customer("Inert GmbH");
    const dev = await device(cid, "SRV-INERT");
    const now = new Date();
    // Wochentag so wählen, dass heute und morgen KEIN Termin liegt — nur die Serienzeile selbst deckt „jetzt“ ab.
    const todayWd = (() => { const p = schedule.partsIn(now, "Europe/Berlin").weekday; return ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(p) + 1; })();
    const far = ((todayWd + 3 - 1) % 7) + 1;
    const made = await newSeries({ scope: "device", customerId: cid, deviceId: dev.id }, {
      recurrence: { weekdays: [far], startTime: "02:00", durationMin: 120 }, preferPatching: true, startsAt: new Date(now.getTime() - 30 * 60000).toISOString(),
    }, { now: new Date(now.getTime() - 30 * 60000) });
    const m = await master(made.id);
    assert.ok(new Date(m.starts_at) <= now && new Date(m.ends_at) > now, "Buchführung der Serienzeile deckt jetzt ab");
    assert.equal((await rows(`SELECT 1 FROM rmm_maintenance m WHERE m.id = $1 AND ${maintenance.ACTIVE_SQL("m")}`, [made.id])).length, 0);
    assert.equal((await maintenance.devicesInMaintenance(db.pool)).has(dev.id), false);
    assert.equal((await maintenance.devicesInMaintenance(db.pool, now)).has(dev.id), false);
    assert.equal((await rows(`SELECT 1 FROM general_devices gd WHERE gd.id = $1 AND ${maintenance.DEVICE_IN_MAINTENANCE_SQL("gd")}`, [dev.id])).length, 0);
    assert.equal((await maintenance.windowsForDevices(db.pool, [dev.id], { from: new Date(now.getTime() - DAY), to: now })).has(dev.id), false);
    assert.equal((await maintenance.preferredWindows(db.pool, [dev.id], { from: now, to: new Date(now.getTime() + 30 * DAY) })).has(dev.id), true, "der kommende Termin zählt, die Serienzeile nicht");
    const pref = (await maintenance.preferredWindows(db.pool, [dev.id], { from: now, to: new Date(now.getTime() + 30 * DAY) })).get(dev.id);
    assert.ok(pref.every((w) => w.id !== made.id));
    assert.equal((await maintenance.longWindows(db.pool)).some((w) => w.id === made.id), false);
  });

  // --- Termine anlegen ---------------------------------------------------------------------------------------

  test("Serie anlegen: Serienzeile mit series_id, Termine der nächsten sieben Tage; Felder des Ziels, Grund, Bevorzugung und Ersteller werden übernommen", async () => {
    const cid = await customer("Serie GmbH");
    const loc = await location(cid, "Zentrale Ulm");
    const made = await newSeries({ scope: "location", customerId: cid, locationId: loc }, { preferPatching: true, reason: "Patchtag Server" });
    assert.equal(made.created, 1);
    const m = await master(made.id);
    assert.deepEqual(m.recurrence, SUNDAY_RULE);
    assert.equal(m.series_id, made.seriesId);
    assert.equal(m.scope, "location");
    assert.equal(m.location_id, loc);
    assert.equal(m.general_device_id, null);
    assert.equal(m.prefer_patching, true);
    assert.equal(m.created_by, "anna");
    assert.equal(iso(m.starts_at), iso(NOW), "Gültigkeit beginnt mit dem Anlegen");
    const list = await instances(made.seriesId);
    assert.equal(list.length, 1);
    assert.equal(iso(list[0].starts_at), "2026-10-04T00:00:00.000Z", "Sonntag 02:00 MESZ");
    assert.equal(iso(list[0].ends_at), "2026-10-04T03:00:00.000Z");
    assert.equal(list[0].recurrence, null);
    assert.equal(list[0].scope, "location");
    assert.equal(list[0].location_id, loc);
    assert.equal(list[0].customer_id, cid);
    assert.equal(list[0].prefer_patching, true);
    assert.equal(list[0].reason, "Patchtag Server");
    assert.equal(list[0].created_by, "anna");
    assert.equal(list[0].ended_at, null);
  });

  test("Termine anlegen ist idempotent: zweimal (auch parallel) laufen ergibt dieselben Zeilen; ein späterer Takt ergänzt nur das Neue", async () => {
    const cid = await customer("Idempotent GmbH");
    const made = await newSeries({ scope: "customer", customerId: cid });
    const first = await instances(made.seriesId);
    assert.equal(first.length, 1);
    assert.deepEqual(await series.materialize(db.pool, { now: NOW, seriesId: made.seriesId }), { series: 1, created: 0 });
    const same = await Promise.all([series.materialize(db.pool, { now: NOW, seriesId: made.seriesId }), series.materialize(db.pool, { now: NOW, seriesId: made.seriesId })]);
    assert.deepEqual(same.map((r) => r.created), [0, 0]);
    assert.deepEqual((await instances(made.seriesId)).map((r) => r.id), first.map((r) => r.id), "dieselben Zeilen, dieselben Kennungen");
    // Eine Woche später rückt der Horizont: der nächste Sonntag kommt dazu, der erste bleibt.
    const later = new Date(NOW.getTime() + 3 * DAY); // Montag 5. Oktober 10:00 → Horizont bis Montag 12. Oktober 10:00
    assert.equal((await series.materialize(db.pool, { now: later, seriesId: made.seriesId })).created, 1);
    assert.deepEqual((await instances(made.seriesId)).map((r) => iso(r.starts_at)), ["2026-10-04T00:00:00.000Z", "2026-10-11T00:00:00.000Z"]);
    assert.equal((await series.materialize(db.pool, { now: later, seriesId: made.seriesId })).created, 0);
  });

  test("Eine Serie beginnt nie rückwirkend; ein Termin, der gerade läuft, wird nachgeholt (Dienst war aus)", async () => {
    const cid = await customer("Rückwirkend GmbH");
    // Sonntag 4. Oktober, 03:00 Uhr MESZ: der Termin 02:00–05:00 läuft. Die Serie wird erst jetzt angelegt.
    const sunday3 = new Date("2026-10-04T01:00:00Z");
    const made = await newSeries({ scope: "customer", customerId: cid }, {}, { now: sunday3 });
    assert.deepEqual((await instances(made.seriesId)).map((r) => iso(r.starts_at)), ["2026-10-11T00:00:00.000Z"], "der heutige Termin begann vor der Serie");
    // Dienst war aus: eine ältere Serie, deren Termin gerade läuft, bekommt ihn beim ersten Takt danach.
    const old = await newSeries({ scope: "customer", customerId: cid }, {}, { now: new Date("2026-09-30T08:00:00Z") });
    await q(`DELETE FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [old.seriesId]);
    assert.equal((await series.materialize(db.pool, { now: sunday3, seriesId: old.seriesId })).created, 2, "laufender Termin (4.10.) und der nächste (11.10.)");
    assert.deepEqual((await instances(old.seriesId)).map((r) => iso(r.starts_at)), ["2026-10-04T00:00:00.000Z", "2026-10-11T00:00:00.000Z"]);
  });

  test("Enddatum: danach entstehen keine Termine mehr; beendete Serien, Kunden im Papierkorb und kaputte Serienzeilen bleiben still", async () => {
    const cid = await customer("Bis GmbH");
    const bis = await newSeries({ scope: "customer", customerId: cid }, { recurrence: { weekdays: [7], startTime: "02:00", durationMin: 60, until: "2026-10-04" } });
    assert.deepEqual((await instances(bis.seriesId)).map((r) => iso(r.starts_at)), ["2026-10-04T00:00:00.000Z"]);
    await series.materialize(db.pool, { now: new Date("2026-10-05T08:00:00Z"), seriesId: bis.seriesId });
    assert.equal((await instances(bis.seriesId)).length, 1, "bis 4.10. und keinen Tag länger");

    const trash = await customer("Papierkorb GmbH");
    const t = await newSeries({ scope: "customer", customerId: trash });
    await q(`DELETE FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [t.seriesId]);
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [trash]);
    assert.equal((await series.materialize(db.pool, { now: NOW, seriesId: t.seriesId })).created, 0, "Kunde im Papierkorb");
    await q(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [trash]);
    assert.equal((await series.materialize(db.pool, { now: NOW, seriesId: t.seriesId })).created, 1, "wiederhergestellt: der nächste Takt legt an");

    const broken = await newSeries({ scope: "customer", customerId: cid });
    await q(`DELETE FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [broken.seriesId]);
    await q(`UPDATE rmm_maintenance SET recurrence = '{"weekdays":[9],"start_time":"99:99","duration_min":-5}'::jsonb WHERE id = $1`, [broken.id]);
    const errors = [];
    const orig = console.error;
    console.error = (...a) => errors.push(a.join(" "));
    try { assert.equal((await series.materialize(db.pool, { now: NOW, seriesId: broken.seriesId })).created, 0); } finally { console.error = orig; }
    assert.equal(errors.length, 1);
    assert.match(errors[0], new RegExp(`Wartungsserie ${broken.id}`));
    await q(`DELETE FROM rmm_maintenance WHERE id = $1`, [broken.id]);
  });

  // --- Beenden, Löschen, Ändern ------------------------------------------------------------------------------

  test("Serie beenden: noch nicht begonnene Termine verschwinden, der laufende bleibt bis zu seinem Ende, es entstehen keine neuen; zweimal beenden meldet 409", async () => {
    const cid = await customer("Beenden GmbH");
    // Mittwoch 30.9.: Serie mit drei Terminen in Reichweite (jeden Tag 02:00, sieben Tage), laufend ist der vom Donnerstag.
    const made = await newSeries({ scope: "customer", customerId: cid }, { recurrence: { weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 120 } }, { now: new Date("2026-10-01T05:00:00Z") });
    const all = await instances(made.seriesId);
    assert.equal(all.length, 7, "ab Donnerstag 2.10. 02:00 bis Mittwoch 7.10.");
    // Donnerstag, 2. Oktober 2026, 02:30 Uhr MESZ — der Termin Do 02:00–04:00 läuft.
    const during = new Date("2026-10-02T00:30:00Z");
    const ended = await series.endSeries(db.pool, made.id, { actor: "berta", now: during });
    assert.equal(ended.error, undefined);
    assert.equal(ended.removed, 6, "die sechs noch nicht begonnenen");
    assert.equal(ended.series.ended_by, "berta");
    assert.equal(iso(ended.series.ended_at), iso(during));
    const left = await instances(made.seriesId);
    assert.deepEqual(left.map((r) => iso(r.starts_at)), ["2026-10-02T00:00:00.000Z"], "der laufende bleibt");
    assert.equal(left[0].ended_at, null, "und läuft bis zu seinem Ende");
    assert.equal((await series.materialize(db.pool, { now: new Date("2026-10-03T08:00:00Z"), seriesId: made.seriesId })).created, 0, "beendete Serie legt nichts mehr an");
    const again = await series.endSeries(db.pool, made.id, { now: during });
    assert.equal(again.code, 409);
    assert.match(again.error, /schon beendet/);
    assert.equal((await series.endSeries(db.pool, 99999999)).code, 404);
    // Ein gewöhnliches Fenster ist keine Serie.
    const single = (await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at) VALUES ('customer', $1, now(), now() + interval '1 hour') RETURNING id`, [cid])).rows[0].id;
    assert.equal((await series.endSeries(db.pool, single)).code, 404);
  });

  test("Serie löschen: Serienzeile und künftige Termine gehen, laufender und vergangene Termine bleiben als Verlauf", async () => {
    const cid = await customer("Löschen GmbH");
    const made = await newSeries({ scope: "customer", customerId: cid }, { recurrence: { weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 120 } }, { now: new Date("2026-10-01T05:00:00Z") });
    // Ein vergangener, von Hand beendeter Termin gehört zum Verlauf.
    await q(`UPDATE rmm_maintenance SET ended_at = starts_at + interval '10 minutes' WHERE series_id = $1 AND recurrence IS NULL AND starts_at = '2026-10-02T00:00:00Z'`, [made.seriesId]);
    const during = new Date("2026-10-03T00:30:00Z"); // Freitag 03.10., 02:30 MESZ: Termin Fr 02:00–04:00 läuft
    const gone = await series.deleteSeries(db.pool, made.id, { now: during });
    assert.equal(gone.error, undefined);
    assert.equal(gone.removed, 5, "Sa 4. bis Do 8. — die noch nicht begonnenen");
    assert.equal(await master(made.id), undefined, "Serienzeile ist weg");
    assert.deepEqual((await instances(made.seriesId)).map((r) => iso(r.starts_at)), ["2026-10-02T00:00:00.000Z", "2026-10-03T00:00:00.000Z"], "vergangener und laufender bleiben");
    assert.equal((await series.materialize(db.pool, { now: during })).series >= 0, true);
    assert.equal((await instances(made.seriesId)).length, 2, "ohne Serienzeile entsteht nichts mehr");
    assert.equal((await series.deleteSeries(db.pool, made.id)).code, 404);
  });

  test("Serie ändern: Enddatum nimmt spätere Termine weg und das Leeren lässt sie wieder anlegen; 'Patches bevorzugt' und Grund gelten auch für schon angelegte Termine", async () => {
    const cid = await customer("Ändern GmbH");
    const made = await newSeries({ scope: "customer", customerId: cid }, { recurrence: { weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 120 }, reason: "alt" }, { now: new Date("2026-10-01T05:00:00Z") });
    assert.equal((await instances(made.seriesId)).length, 7);
    const during = new Date("2026-10-02T00:30:00Z");
    const patchUntil = series.validateSeriesPatch({ until: "2026-10-04" }, await master(made.id), { now: during });
    assert.equal(patchUntil.error, undefined);
    const upd = await series.updateSeries(db.pool, made.id, patchUntil.value, { now: during });
    assert.equal(upd.removed, 4, "Mo 5. bis Do 8. fallen weg; der laufende (2.), Fr 3. und Sa 4. bleiben");
    assert.equal(upd.series.recurrence.until, "2026-10-04");
    assert.deepEqual((await instances(made.seriesId)).map((r) => r.starts_at.toISOString().slice(0, 10)), ["2026-10-02", "2026-10-03", "2026-10-04"]);
    // Bevorzugung und Grund: Serienzeile und alle nicht beendeten Termine (auch der laufende).
    const patchPrefer = series.validateSeriesPatch({ preferPatching: true, reason: "neu" }, await master(made.id), { now: during });
    await series.updateSeries(db.pool, made.id, patchPrefer.value, { now: during });
    assert.equal((await master(made.id)).prefer_patching, true);
    const live = await instances(made.seriesId);
    assert.deepEqual(live.map((r) => [r.prefer_patching, r.reason]), [[true, "neu"], [true, "neu"], [true, "neu"]]);
    // Enddatum leeren: der nächste Takt legt wieder an (Horizont ab Freitag 02:30 → bis zum nächsten Freitag).
    await series.updateSeries(db.pool, made.id, { until: null }, { now: during });
    assert.equal((await master(made.id)).recurrence.until, null);
    assert.ok((await series.materialize(db.pool, { now: during, seriesId: made.seriesId })).created > 0);
    assert.equal((await series.updateSeries(db.pool, 99999999, { reason: "x" })).code, 404);
    await series.endSeries(db.pool, made.id, { now: during });
    assert.equal((await series.updateSeries(db.pool, made.id, { reason: "x" })).code, 409, "beendete Serie bleibt, wie sie ist");
  });

  // --- Minutentakt und Ereignisse ------------------------------------------------------------------------------

  const events = async () => (await rows(`SELECT payload_json FROM event_outbox ORDER BY event_id`)).map((r) => JSON.parse(r.payload_json));
  // Der Takt sieht ALLE Fenster der Datenbank — die Takt-Tests räumen die der vorigen Tests weg, damit nur ihre eigenen zählen.
  const resetWindows = () => q(`DELETE FROM rmm_maintenance`);
  const maintEvents = async (subjectLabel) => (await events()).filter((e) => e.type.startsWith("maintenance.") && (!subjectLabel || e.subject.label === subjectLabel));

  test("Takt: legt Termine an und meldet Beginn und Ende je Fenster genau einmal (auch bei Wiederholung und von Hand beendet)", async () => {
    await resetWindows();
    const cid = await customer("Takt GmbH", "cccccccc-0000-4000-8000-000000000001");
    const dev = await device(cid, "SRV-TAKT", { agent: false });
    const made = await newSeries({ scope: "device", customerId: cid, deviceId: dev.id }, { preferPatching: true }, { now: NOW });
    const label = "SRV-TAKT";
    // Vor dem Beginn: nichts zu melden.
    let r = await series.tick(db.pool, { now: NOW });
    assert.equal(r.started + r.ended, 0);
    assert.deepEqual(await maintEvents(label), []);
    // Sonntag 4.10., 02:10 Uhr: der Termin läuft seit 10 Minuten.
    const running = new Date("2026-10-04T00:10:00Z");
    r = await series.tick(db.pool, { now: running });
    assert.equal(r.started, 1);
    r = await series.tick(db.pool, { now: new Date(running.getTime() + 60000) });
    assert.equal(r.started, 0, "kein zweites Mal");
    let list = await maintEvents(label);
    assert.deepEqual(list.map((e) => e.type), ["maintenance.started"]);
    assert.equal(list[0].customer_id, "cccccccc-0000-4000-8000-000000000001");
    assert.equal(list[0].subject.ref, `emha:doku:device:g${dev.id}`);
    assert.deepEqual(list[0].data, { scope: "device", target: "SRV-TAKT", until: "2026-10-04T03:00:00.000Z", series: true, patches: true }, "der Grund steht nicht im Ereignis");
    // Nach dem Ende: genau ein maintenance.ended.
    const over = new Date("2026-10-04T03:05:00Z");
    r = await series.tick(db.pool, { now: over });
    assert.equal(r.ended, 1);
    assert.equal((await series.tick(db.pool, { now: new Date(over.getTime() + 600000) })).ended, 0);
    list = await maintEvents(label);
    assert.deepEqual(list.map((e) => e.type).sort(), ["maintenance.ended", "maintenance.started"]);
    const ended = list.find((e) => e.type === "maintenance.ended");
    assert.equal(ended.data.early, undefined);
    assert.equal(ended.actor.kind, "system");
    // Der Takt hat bis dahin den Termin der Folgewoche angelegt.
    assert.deepEqual((await instances(made.seriesId)).map((r2) => iso(r2.starts_at)), ["2026-10-04T00:00:00.000Z", "2026-10-11T00:00:00.000Z"]);
  });

  test("Takt: von Hand beendetes Fenster meldet Ende mit Beender; vor dem Beginn beendet oder zwischen zwei Takten durchgelaufen meldet gar nichts", async () => {
    await resetWindows();
    const cid = await customer("Hand GmbH", "cccccccc-0000-4000-8000-000000000002");
    const ins = async (startsMin, endsMin, name) => (await q(
      `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, created_by) VALUES ('customer', $1, $2, $3, $4, 'carla') RETURNING id`,
      [cid, new Date(NOW.getTime() + startsMin * 60000), new Date(NOW.getTime() + endsMin * 60000), name])).rows[0].id;
    const byHand = await ins(-30, 120, "Hand");
    const beforeStart = await ins(30, 120, "Vor Beginn");
    const quick = await ins(-20, -10, "Kurz");
    let r = await series.tick(db.pool, { now: NOW });
    assert.equal(r.started, 1, "nur das laufende (Hand)");
    await q(`UPDATE rmm_maintenance SET ended_at = $2, ended_by = 'dora' WHERE id = $1`, [byHand, new Date(NOW.getTime() + 600000)]);
    await q(`UPDATE rmm_maintenance SET ended_at = $2, ended_by = 'dora' WHERE id = $1`, [beforeStart, new Date(NOW.getTime() + 600000)]);
    r = await series.tick(db.pool, { now: new Date(NOW.getTime() + 15 * 60000) });
    assert.equal(r.ended, 1);
    const hand = (await maintEvents()).filter((e) => e.data.target === "Hand GmbH" || e.subject.label === "Hand GmbH");
    assert.deepEqual(hand.map((e) => e.type).sort(), ["maintenance.ended", "maintenance.started"]);
    const end = hand.find((e) => e.type === "maintenance.ended");
    assert.equal(end.data.early, true);
    assert.deepEqual(end.actor, { kind: "user", name: "dora" });
    assert.equal(end.subject.type, "customer");
    // Weder 'Vor Beginn' noch 'Kurz' haben je Ereignisse ausgelöst: insgesamt genau zwei Ereignisse dieses Kunden.
    assert.equal((await maintEvents()).filter((e) => e.customer_id === "cccccccc-0000-4000-8000-000000000002").length, 2);
    void quick;
  });

  test("Takt: Demo-Kunden melden nie; ohne Emitter bleibt alles stehen und die Marken ungesetzt; zwei Takte gleichzeitig legen nichts doppelt an", async () => {
    await resetWindows();
    const demo = await customer("Demo GmbH", "cccccccc-0000-4000-8000-000000000003");
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, 'rmm_demo', 'Demo', 'created', '', 'seed-demo')`, [demo]);
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason) VALUES ('customer', $1, $2, $3, 'Demo')`, [demo, new Date(NOW.getTime() - 60000), new Date(NOW.getTime() + HOUR)]);
    const before = (await events()).length;
    await series.tick(db.pool, { now: NOW });
    assert.equal((await events()).length, before, "Demo-Kunde: kein Ereignis");
    assert.ok((await rows(`SELECT started_event_at FROM rmm_maintenance WHERE customer_id = $1`, [demo]))[0].started_event_at, "aber die Marke ist gesetzt");

    const cid = await customer("Ohne Emitter GmbH", "cccccccc-0000-4000-8000-000000000004");
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at) VALUES ('customer', $1, $2, $3)`, [cid, new Date(NOW.getTime() - 60000), new Date(NOW.getTime() + HOUR)]);
    dokuEvents.useForTests({ emitter: null, pool: db.pool });
    try {
      assert.deepEqual(await series.emitTransitions(db.pool, { now: NOW }), { started: 0, ended: 0 });
      assert.equal((await rows(`SELECT started_event_at FROM rmm_maintenance WHERE customer_id = $1`, [cid]))[0].started_event_at, null);
    } finally {
      dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });
    }
    assert.equal((await series.tick(db.pool, { now: NOW })).started, 1, "mit Emitter holt der nächste Takt es nach");

    const c2 = await customer("Parallel GmbH");
    const made = await newSeries({ scope: "customer", customerId: c2 }, {}, { now: new Date("2026-09-30T08:00:00Z") });
    await q(`DELETE FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [made.seriesId]);
    const both = await Promise.all([series.tick(db.pool, { now: NOW }), series.tick(db.pool, { now: NOW })]);
    assert.ok(both.every((x) => x.skipped || x.series >= 0), "ein Takt läuft, der andere lässt aus oder folgt");
    assert.equal((await instances(made.seriesId)).length, 1);
  });

  // --- Wirkung im Betrieb ------------------------------------------------------------------------------------------

  test("Termin einer Serie wirkt wie ein gewöhnliches Fenster: kein Alarm, die 'immer melden'-Prüfung öffnet trotzdem", async () => {
    const rmmMonitor = require("../rmm/rmm-monitor");
    await q(`UPDATE rmm_checks SET enabled = false`);
    const cid = await customer("Wirkung GmbH");
    const dev = await device(cid, "SRV-WIRKUNG");
    const now = new Date();
    // Heute läuft ein Termin (Beginn vor 30 Minuten, Dauer zwei Stunden); die Serie ist 'seit gestern' angelegt.
    const p = schedule.partsIn(new Date(now.getTime() - 30 * 60000), "Europe/Berlin");
    const wd = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(p.weekday) + 1;
    const made = await newSeries({ scope: "device", customerId: cid, deviceId: dev.id }, {
      recurrence: { weekdays: [wd], startTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`, durationMin: 120 },
      startsAt: new Date(now.getTime() - 40 * 60000).toISOString(),
    }, { now: new Date(now.getTime() - 40 * 60000) });
    assert.equal((await instances(made.seriesId)).length >= 1, true);
    assert.equal((await maintenance.devicesInMaintenance(db.pool)).has(dev.id), true, "das Gerät steht in Wartung");
    // Lagebild: das Gerät im Serienfenster zählt als „Im Wartungsmodus“ (Merker wartung der Gerätegesundheit).
    const fleetItem = (await require("./rmm-fleet").loadFleet(db.pool, { customerId: cid, now: Date.now(), scope: require("@emha/stack-core/stack-scope").SYSTEM })).find((i) => i.id === dev.id);
    assert.equal(fleetItem.inMaintenance, true);
    assert.ok(require("./rmm-health").deviceFlags(fleetItem).includes("wartung"));

    const cpu = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold) VALUES ($1, 'CPU Serie', 'cpu_percent', '{"greaterThan":90}', 'warning', 1) RETURNING id`, [cid])).rows[0].id;
    const def = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, ignore_maintenance) VALUES ($1, 'Defender Serie', 'defender_off', '{}', 'critical', 1, true) RETURNING id`, [cid])).rows[0].id;
    await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, defender_ok) VALUES ($1, $2, now() - interval '1 minute', 99, false)`, [dev.id, dev.agentId]);
    const r = await rmmMonitor.runChecks(db.pool, { logAudit: async () => {} });
    assert.ok(r.heldByMaintenance >= 1);
    assert.equal((await rows(`SELECT 1 FROM rmm_alerts WHERE check_id = $1 AND general_device_id = $2`, [cpu, dev.id])).length, 0, "gewöhnlicher Check schweigt im Serienfenster");
    assert.equal((await rows(`SELECT 1 FROM rmm_alerts WHERE check_id = $1 AND general_device_id = $2`, [def, dev.id])).length, 1, "Defender aus meldet auch im Serienfenster");
    await q(`UPDATE rmm_checks SET enabled = false WHERE id IN ($1, $2)`, [cpu, def]);
  });

  test("Fund des Virenschutzes im Serienfenster: Alarm UND Ticket (die Wartung macht die Erkennung nicht blind)", async () => {
    const alertTickets = require("./alert-tickets");
    const avEngine = require("../rmm/av-engine");
    const parse = require("./av-parse");
    process.env.TICKETS_URL = "http://tickets.test:3000";
    require("@emha/stack-core/service-auth-testkit").install("doku");
    const posted = [];
    alertTickets.setFetch(async (url, opts) => {
      const body = JSON.parse(opts.body);
      posted.push(body);
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { id: 77, number: 77, label: "T-77", url: "https://tickets.example.test/#/tickets/77" } }) };
    });
    alertTickets.setAutomation({ async get() { return { autoTickets: true, autoResolve: true, source: "fresh" }; } });
    try {
      const cid = await customer("Fund GmbH", "cccccccc-0000-4000-8000-000000000005");
      const dev = await device(cid, "SRV-FUND");
      const now = new Date();
      const p = schedule.partsIn(new Date(now.getTime() - 20 * 60000), "Europe/Berlin");
      const wd = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(p.weekday) + 1;
      const made = await newSeries({ scope: "device", customerId: cid, deviceId: dev.id }, {
        recurrence: { weekdays: [wd], startTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`, durationMin: 180 },
        startsAt: new Date(now.getTime() - 30 * 60000).toISOString(),
      }, { now: new Date(now.getTime() - 30 * 60000) });
      assert.equal((await instances(made.seriesId)).length >= 1, true);
      assert.equal((await maintenance.devicesInMaintenance(db.pool)).has(dev.id), true, "Gerät steht im Serienfenster");

      const u = (ms) => Math.floor(ms / 1000);
      const line = (o) => `${parse.MARKER}${JSON.stringify(o)}`;
      const nowMs = Date.now();
      const output = [
        "ERGEBNIS: …",
        line({ k: "hdr", v: 1, host: "PC", at: u(nowMs), os: "Windows Server 2022", pt: 1, sc: { state: "ok", detail: "" }, partial: [] }),
        line({ k: "prod", n: "Windows Defender", ps: 397568 }),
        line({ k: "fw", profiles: { Domain: "True" }, prods: [] }),
        line({ k: "def", present: true, mode: "Normal", svc: true, av: true, rtp: true, tp: true, sigAge: 0, sigAt: u(nowMs - 3600000), qs: u(nowMs - DAY), svcState: "Running" }),
        line({ k: "thr", id: "{FUND}", tid: 1, n: "Trojan:Win32/Serie", sev: 5, st: 3, ok: true, act: 2, t: u(nowMs - 3600000), p: "file:_C:\\Users\\x\\a.exe", nres: 1 }),
        line({ k: "end", prods: 1, tps: 0, thr: 1, thrTotal: 1 }),
      ].join("\n");
      const cmdId = crypto.randomUUID();
      await q(`INSERT INTO rmm_commands (id, customer_id, agent_id, type, params, created_by, expires_at, source, status)
               VALUES ($1, $2, $3, 'RUN_SCRIPT', '{}', 'test', now() + interval '1 hour', 'check', 'success')`, [cmdId, cid, dev.agentId]);
      await q(`INSERT INTO rmm_av_agents (agent_id, last_command_id) VALUES ($1, $2) ON CONFLICT (agent_id) DO UPDATE SET last_command_id = EXCLUDED.last_command_id`, [dev.agentId, cmdId]);
      const res = await avEngine.ingestIfOwn(db.pool, dev.agent, { id: cmdId, status: "success", output, exit_code: 0 }, { logAudit: async () => {} });
      assert.ok(res && res.ok, JSON.stringify(res));
      const alerts = await rows(`SELECT * FROM rmm_alerts WHERE kind = 'av' AND general_device_id = $1`, [dev.id]);
      assert.equal(alerts.length, 1, "der Fund öffnet einen Alarm — trotz Wartungsfenster");
      assert.equal(alerts[0].severity, "critical");
      assert.equal(alerts[0].status, "open");
      assert.equal(posted.length, 1, "und meldet ein Ticket");
      assert.equal(posted[0].state, "firing");
      assert.equal(posted[0].customerCentralId, "cccccccc-0000-4000-8000-000000000005");
      assert.match((await rows(`SELECT ticket_label FROM rmm_alerts WHERE id = $1`, [alerts[0].id]))[0].ticket_label, /^T-77$/);
    } finally {
      alertTickets.setFetch(null);
      alertTickets.setAutomation(null);
      require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
    }
  });

  test("Dauerwartung: nur aktive Einzelfenster über 7 Tage; Serien und ihre Termine nie", async () => {
    const cid = await customer("Dauer GmbH");
    const insert = (days, extra = "") => q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason ${extra ? ", series_id" : ""}) VALUES ('customer', $1, now() - interval '1 hour', now() - interval '1 hour' + ($2 || ' days')::interval, 'lang' ${extra ? ", $3" : ""}) RETURNING id`, extra ? [cid, String(days), extra] : [cid, String(days)]);
    const long = (await insert(20)).rows[0].id;
    const exactlyWeek = (await insert(7)).rows[0].id;
    const instance = (await insert(20, crypto.randomUUID())).rows[0].id;
    const ids = (await maintenance.longWindows(db.pool)).map((w) => w.id);
    assert.ok(ids.includes(long));
    assert.equal(ids.includes(exactlyWeek), false, "genau 7 Tage ist noch in Ordnung");
    assert.equal(ids.includes(instance), false, "Termin einer Serie");
    const w = (await maintenance.longWindows(db.pool)).find((x) => x.id === long);
    assert.equal(w.target, "Dauer GmbH");
  });

  test("Beenden und Anlegen kommen sich nicht in die Quere: ein Takt, der die Serie noch als laufend gelesen hat, legt nach dem Beenden oder Löschen nichts mehr an", async () => {
    const cid = await customer("Rennen GmbH");
    const made = await newSeries({ scope: "customer", customerId: cid });
    const stale = await master(made.id);                                    // so hat der Takt die Serie gelesen
    const terms = series.nextOccurrences(stale.recurrence, NOW, new Date(NOW.getTime() + 14 * DAY), { notBefore: stale.starts_at });
    assert.equal(terms.length, 2);
    await q(`DELETE FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [made.seriesId]);
    await series.endSeries(db.pool, made.id, { now: NOW });
    assert.equal(await series.insertTerms(db.pool, stale, terms), 0, "beendet: nichts mehr anlegen");
    const made2 = await newSeries({ scope: "customer", customerId: cid });
    const stale2 = await master(made2.id);
    await series.deleteSeries(db.pool, made2.id, { now: NOW });
    assert.equal(await series.insertTerms(db.pool, stale2, terms), 0, "gelöscht: nichts mehr anlegen");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM rmm_maintenance WHERE series_id = ANY($1::uuid[]) AND recurrence IS NULL`, [[made.seriesId, made2.seriesId]]))[0].n, 0);
    // Gleichzeitig: viele Takte und ein Beenden — am Ende steht kein künftiger Termin der beendeten Serie mehr.
    const made3 = await newSeries({ scope: "customer", customerId: cid }, { recurrence: { weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 60 } });
    await q(`DELETE FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [made3.seriesId]);
    const later = new Date(NOW.getTime() + DAY);
    await Promise.all([
      series.materialize(db.pool, { now: later, seriesId: made3.seriesId }),
      series.materialize(db.pool, { now: later, seriesId: made3.seriesId }),
      series.endSeries(db.pool, made3.id, { now: later }),
    ]);
    // Egal in welcher Reihenfolge: nach dem Beenden darf kein noch nicht begonnener Termin übrig sein.
    await series.materialize(db.pool, { now: later, seriesId: made3.seriesId });
    assert.equal((await rows(`SELECT count(*)::int AS n FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL AND starts_at > $2`, [made3.seriesId, later]))[0].n, 0);
  });

  test("Demo-Seed (Nachzug): Serie für Zentrale Ulm mit Verlauf und kommenden Terminen, Ad-hoc-Fenster am Arbeitsplatz; zweimal = nichts; der Takt legt nichts doppelt an", async () => {
    await resetWindows();
    const rmmSeed = require("../seed-demo-rmm");
    const cid = await customer("Musterbau GmbH", "cccccccc-0000-4000-8000-000000000006");
    const ulm = await location(cid, "Zentrale Ulm");
    const srv = await device(cid, "SRV-FILE01", { locationId: ulm, agent: false });
    const pc = await device(cid, "PC-VOGEL", { agent: false });
    const c = { name: "Musterbau GmbH" };
    const out = await rmmSeed.seedMaintenanceForCustomer(db.pool, c, cid, { now: NOW.getTime(), counts: {} });
    assert.equal(out.skipped, undefined);
    assert.equal(out.counts.rmm_maintenance, 1 + 3 + 1 + 1, "Serienzeile, drei vergangene Sonntage, der kommende, ein Ad-hoc-Fenster");
    const masterRow = (await rows(`SELECT * FROM rmm_maintenance WHERE customer_id = $1 AND recurrence IS NOT NULL`, [cid]))[0];
    assert.equal(masterRow.scope, "location");
    assert.equal(masterRow.location_id, ulm);
    assert.equal(masterRow.prefer_patching, true);
    assert.deepEqual(masterRow.recurrence, SUNDAY_RULE);
    const terms = await instances(masterRow.series_id);
    assert.deepEqual(terms.map((r) => iso(r.starts_at)), ["2026-09-13T00:00:00.000Z", "2026-09-20T00:00:00.000Z", "2026-09-27T00:00:00.000Z", "2026-10-04T00:00:00.000Z"]);
    assert.ok(terms.slice(0, 3).every((r) => r.started_event_at && r.ended_event_at), "Verlauf: Ereignisse gelten als gemeldet");
    assert.ok(terms[3].started_event_at === null && terms[3].ended_event_at === null, "der kommende ist noch offen");
    assert.ok(terms.every((r) => r.prefer_patching && r.location_id === ulm && r.created_by === "t.kaiser"));
    const adhoc = (await rows(`SELECT * FROM rmm_maintenance WHERE customer_id = $1 AND scope = 'device'`, [cid]))[0];
    assert.equal(adhoc.general_device_id, pc.id);
    assert.equal(iso(adhoc.starts_at), "2026-10-02T07:35:00.000Z");
    assert.equal(iso(adhoc.ends_at), "2026-10-02T09:35:00.000Z");
    assert.ok(adhoc.started_event_at);
    // Idempotent: zweiter Lauf legt nichts an, der Takt ergänzt nichts Vorhandenes.
    const again = await rmmSeed.seedMaintenanceForCustomer(db.pool, c, cid, { now: NOW.getTime(), counts: {} });
    assert.equal(again.skipped, "schon vorhanden");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM rmm_maintenance WHERE customer_id = $1`, [cid]))[0].n, 1 + 4 + 1);
    assert.equal((await series.materialize(db.pool, { now: NOW, seriesId: masterRow.series_id })).created, 0);
    // Der Server in Zentrale Ulm steht im kommenden Termin in Wartung und bevorzugt Patches dort.
    const pref = await maintenance.preferredWindows(db.pool, [srv.id], { from: NOW, to: new Date(NOW.getTime() + 7 * DAY) });
    assert.deepEqual(pref.get(srv.id).map((w) => iso(w.from)), ["2026-10-04T00:00:00.000Z"]);
    // Ein Kunde ohne Szenario bleibt unberührt.
    assert.equal((await rmmSeed.seedMaintenanceForCustomer(db.pool, { name: "Irgendwer" }, cid, { counts: {} })).skipped, "kein Szenario");
  });

  test("Aufbewahrung: abgeschlossene Fenster und Termine nach 400 Tagen weg — Serienzeilen, Laufendes und Kommendes bleiben", async () => {
    const retention = require("../retention");
    const cid = await customer("Aufbewahrung GmbH");
    const sid = crypto.randomUUID();
    const row = async (startDays, endDays, extra = {}) => (await q(
      `INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, ended_at, recurrence, series_id)
       VALUES ('customer', $1, now() + ($2 || ' days')::interval, now() + ($3 || ' days')::interval, $4, $5::jsonb, $6) RETURNING id`,
      [cid, String(startDays), String(endDays), extra.endedAt || null, extra.recurrence || null, extra.seriesId || null])).rows[0].id;
    const old = await row(-420, -419.9);
    const oldEarly = await row(-500, -300, { endedAt: new Date(Date.now() - 410 * DAY) });          // von Hand beendet vor 410 Tagen
    const recent = await row(-300, -299.9);
    const running = await row(-1, 1);
    const upcoming = await row(5, 6);
    const master = await row(-420, -419.9, { recurrence: JSON.stringify(SUNDAY_RULE), seriesId: sid });   // Serienzeile bleibt trotz altem Buchführungszeitraum
    const oldTerm = await row(-415, -414.9, { seriesId: sid });
    const endedLongAgo = await row(-700, -699.9, { recurrence: JSON.stringify(SUNDAY_RULE), seriesId: crypto.randomUUID(), endedAt: new Date(Date.now() - 410 * DAY) });
    const untilLongAgo = await row(-700, -699.9, { recurrence: JSON.stringify({ ...SUNDAY_RULE, until: new Date(Date.now() - 420 * DAY).toISOString().slice(0, 10) }), seriesId: crypto.randomUUID() });
    const endedRecently = await row(-100, -99.9, { recurrence: JSON.stringify(SUNDAY_RULE), seriesId: crypto.randomUUID(), endedAt: new Date(Date.now() - 10 * DAY) });
    for (const r of retention.RETENTION.filter((x) => x.table.startsWith("rmm_maintenance"))) await q(r.sql);
    const left = (await rows(`SELECT id FROM rmm_maintenance WHERE customer_id = $1`, [cid])).map((r) => r.id).sort((a, b) => a - b);
    assert.deepEqual(left, [recent, running, upcoming, master, endedRecently].sort((a, b) => a - b),
      "Serienzeilen bleiben, solange sie laufen oder erst kürzlich endeten; vor über 400 Tagen Beendete und lange Abgelaufene gehen");
    void old; void oldEarly; void oldTerm; void endedLongAgo; void untilLongAgo;
  });

  test("Dauerwartung als Attention-Eintrag: Art 'pruefung', Warnung, Link in die Wartungsfenster, ohne Papierkorb-Kunden", async () => {
    const cid = await customer("Attention GmbH");
    const dev = await device(cid, "SRV-ATT", { agent: false });
    const id = (await q(`INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, reason, created_by)
                         VALUES ('device', $1, $2, now() - interval '2 days', now() + interval '18 days', 'Migration', 'anna') RETURNING id`, [cid, dev.id])).rows[0].id;
    const trash = await customer("Papierkorb Attention GmbH");
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at) VALUES ('customer', $1, now() - interval '1 day', now() + interval '20 days')`, [trash]);
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [trash]);
    const items = await maintenance.attentionItems(db.pool, { now: Date.now(), link: (cust) => `https://doku.example.test/?customer=${cust}#/rmm/wartung`, customer: (cust) => ({ id: `central-${cust}`, name: "x" }) });
    const mine = items.filter((i) => i.id === `doku:maintenance-long:${id}`);
    assert.equal(mine.length, 1);
    const [it] = mine;
    assert.equal(it.severity, "warning");
    assert.equal(it.kind, "pruefung");
    assert.equal(it.module, "doku");
    assert.equal(it.problem, "Dauerwartung prüfen: SRV-ATT ist 20 Tage in Wartung");
    assert.equal(it.object.label, "SRV-ATT");
    assert.equal(it.action.url, `https://doku.example.test/?customer=${cid}#/rmm/wartung`);
    assert.deepEqual(it.customer, { id: `central-${cid}`, name: "x" });
    assert.ok(it.since && it.dueAt);
    assert.equal(items.some((i) => i.customer && i.customer.id === `central-${trash}`), false, "Kunde im Papierkorb");
    assert.ok(!JSON.stringify(it).includes("Migration"), "der Grund (freier Text) bleibt aus dem Attention-Eintrag");
  });
}
