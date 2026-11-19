// Ereignis-Rückgrat (2026-10-01) gegen eine Wegwerf-Datenbank: Migration 059 (event_outbox,
// rmm_agent_presence), echte Postgres-Outbox (pgOutbox), Online-Wechsel nur einmal je Wechsel,
// Alarm → alarm.raised/backup.failed über den Weg von lib/alert-tickets.js flush(), Verlauf →
// device.created. Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("doku-events-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.PUBLIC_BASE_URL = "https://doku.example.test";
  require("@emha/stack-core/service-auth-testkit").uninstall("doku"); // flush() meldet nichts an tickets — nur Ereignisse
  const lib = require("@emha/stack-core/stack-events");
  const dokuEvents = require("./lib/doku-events");
  const alertTickets = require("./lib/alert-tickets");
  let db, q, emitter;
  const CENTRAL = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const quiet = { log() {}, warn() {}, error() {} };

  before(async () => {
    db = await freshDb();
    q = (sql, params) => db.pool.query(sql, params);
    emitter = lib.createEventEmitter({ app: "doku", adapter: lib.pgOutbox(db.pool), log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Kundenstamm"); } });
    await emitter.start();
    dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });
  });
  after(async () => {
    emitter.stop();
    await db.drop();
  });

  const outbox = async () => (await q("SELECT payload_json FROM event_outbox ORDER BY created_at, event_id")).rows.map((r) => JSON.parse(r.payload_json));
  let seq = 0;
  async function fixture({ online = true } = {}) {
    seq += 1;
    const c = (await q("INSERT INTO customers (name, central_id) VALUES ($1, $2) RETURNING id", [`Kunde ${seq}`, `${CENTRAL.slice(0, -2)}${String(seq).padStart(2, "0")}`])).rows[0].id;
    const d = (await q("INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id", [c, `SRV-${seq}`])).rows[0].id;
    const seen = online ? "now()" : "now() - interval '2 hours'";
    const a = (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id, role)
       VALUES ($1, $2, $3, 'active', true, '2.7.0', ${seen}, ${seen}, $4, 'windows-server') RETURNING *`, [c, `srv-${seq}`, `h-${seq}`, d])).rows[0];
    return { c, d, a };
  }

  test("Migration 059: Tabellen da, Outbox nimmt Ereignisse an", async () => {
    const t = (await q("SELECT table_name FROM information_schema.tables WHERE table_name IN ('event_outbox', 'rmm_agent_presence') ORDER BY 1")).rows.map((r) => r.table_name);
    assert.deepEqual(t, ["event_outbox", "rmm_agent_presence"]);
  });

  test("Online-Zustand: erster Lauf still, Wechsel einmal als device.offline/device.online", async () => {
    const { a, d } = await fixture({ online: true });
    let r = await dokuEvents.trackPresence(db.pool, {});
    assert.equal(r.emitted, 0, "erster Blick: Zustand still übernommen");
    await q("UPDATE rmm_agents SET last_seen_at = now() - interval '2 hours', last_heartbeat_at = now() - interval '2 hours' WHERE id = $1", [a.id]);
    r = await dokuEvents.trackPresence(db.pool, {});
    assert.equal(r.emitted, 1);
    r = await dokuEvents.trackPresence(db.pool, {});
    assert.equal(r.emitted, 0, "nicht je Lauf");
    await q("UPDATE rmm_agents SET last_heartbeat_at = now() WHERE id = $1", [a.id]);
    await dokuEvents.trackPresence(db.pool, {});
    const list = (await outbox()).filter((e) => e.subject.ref === `emha:doku:device:g${d}`);
    assert.deepEqual(list.map((e) => e.type), ["device.offline", "device.online"]);
    assert.match(list[0].customer_id, /^aaaaaaaa-/);
    assert.equal((await q("SELECT online FROM rmm_agent_presence WHERE agent_id = $1", [a.id])).rows[0].online, true);
  });

  test("Online-Zustand: scheitert das Ereignis, bleibt der Zustand und der nächste Lauf meldet", async () => {
    const { a, d } = await fixture({ online: true });
    await dokuEvents.trackPresence(db.pool, {});
    await q("UPDATE rmm_agents SET last_seen_at = now() - interval '2 hours', last_heartbeat_at = now() - interval '2 hours' WHERE id = $1", [a.id]);
    await q(`CREATE FUNCTION test_outbox_weg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Outbox weg'; END $$;
             CREATE TRIGGER test_outbox_weg BEFORE INSERT ON event_outbox FOR EACH ROW EXECUTE FUNCTION test_outbox_weg()`);
    let r;
    try {
      r = await dokuEvents.trackPresence(db.pool, {});
    } finally {
      await q("DROP TRIGGER test_outbox_weg ON event_outbox; DROP FUNCTION test_outbox_weg()");
    }
    const online = async () => (await q("SELECT online FROM rmm_agent_presence WHERE agent_id = $1", [a.id])).rows[0].online;
    assert.equal(r.emitted, 0);
    assert.equal(await online(), true, "Zustand bleibt, solange das Ereignis nicht in der Outbox liegt");
    r = await dokuEvents.trackPresence(db.pool, {});
    assert.equal(r.emitted, 1);
    assert.equal(await online(), false);
    const list = (await outbox()).filter((e) => e.subject.ref === `emha:doku:device:g${d}`);
    assert.deepEqual(list.map((e) => e.type), ["device.offline"]);
  });

  test("Alarm-Wechsel über flush(): alarm.raised und backup.failed, auch ohne Ticket-Regel", async () => {
    const { c, d } = await fixture();
    const al = (await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, detail, severity) VALUES ($1, $2, 'SRV', 'Platte voll', '', 'critical') RETURNING id`, [c, d])).rows[0].id;
    const bk = (await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, detail, severity, kind, ticket_external_id) VALUES ($1, $2, 'SRV', 'Backup Veeam', '', 'warning', 'backup', 'backup:job:1') RETURNING id`, [c, d])).rows[0].id;
    await alertTickets.flush(db.pool, [{ alertId: al, state: "firing" }, { alertId: bk, state: "firing" }, { alertId: bk, state: "resolved" }]);
    // fromAlerts legt über den Pool ab, ohne auf das INSERT zu warten (Ereignisse sind Anzeige);
    // emitter.flush() wartet die offenen Outbox-Schreibvorgänge ab. Die Outbox ordnet nur auf die
    // Millisekunde (created_at), Gleichstände über die zufällige event_id — die drei Ereignisse
    // entstehen meist in derselben Millisekunde. Geprüft wird deshalb, was je Alarm entsteht.
    await emitter.flush();
    const mine = (await outbox()).filter((e) => e.data && (e.data.alarmId === al || e.data.alarmId === bk));
    const typesOf = (id) => mine.filter((e) => e.data.alarmId === id).map((e) => e.type).sort();
    assert.deepEqual(typesOf(al), ["alarm.raised"]);
    assert.deepEqual(typesOf(bk), ["backup.failed", "backup.ok_again"]);
  });

  test("Verlauf: device.created mit Datensatz, credential.viewed nur als Verweis", async () => {
    const { c, d } = await fixture();
    await dokuEvents.fromAudit({ customerId: c, entityType: "general_device", entityName: "Neu-PC", action: "created", actor: "a.schmidt", recordTable: "general_devices", recordId: d });
    await dokuEvents.fromAudit({ customerId: c, entityType: "rmm_device_secrets", entityName: "srv", action: "secret-revealed", actor: "a.schmidt", deviceId: d, recordTable: "rmm_device_secrets", recordId: 77 });
    await emitter.flush(); // offene Outbox-Schreibvorgänge abwarten (wie oben)
    const list = await outbox();
    const created = list.find((e) => e.type === "device.created" && e.subject.ref === `emha:doku:device:g${d}`);
    assert.ok(created);
    const viewed = list.find((e) => e.type === "credential.viewed" && e.data.record === "rmm_device_secrets:77");
    assert.ok(viewed);
  });

  test("Erneut zustellen: tote Einträge der Postgres-Outbox werden wieder fällig", async () => {
    await q("UPDATE event_outbox SET dead_at = 1, attempts = 8");
    const before = await emitter.outboxStatus();
    assert.ok(before.dead > 0);
    const n = await emitter.retryDead();
    assert.equal(n, before.dead);
    assert.equal((await emitter.outboxStatus()).dead, 0);
  });
}
