// Geräte-Ereignisse (Paket P2 timeline) gegen eine Wegwerf-Datenbank: Migration 072 (wiederholbar), das
// Ersetzen des Softwarebestands mit Diff in derselben Transaktion (zweimal gleiches Inventar = 0 Zeilen,
// erste Liste merkt nur, Quarantäne still), Ereignisse nach außen (nur installiert/entfernt, nie Demo-Kunden),
// die Aktivitäten (Art „device“, Kundenbindung, Gerät mit früheren Agenten) und die Aufbewahrung.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("device-events-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const inventory = require("./rmm/software-inventory");
  const deviceEvents = require("./lib/device-events");
  const data = require("./lib/rmm-overview-data");
  const retention = require("./retention");
  const lib = require("@emha/stack-core/stack-events");
  const dokuEvents = require("./lib/doku-events");
  const demoCustomers = require("./lib/demo-customers");
  let db, q, emitter;
  const ids = {};
  const quiet = { log() {}, warn() {}, error() {} };
  let seq = 0;

  const customer = async (name, central) =>
    (await q(`INSERT INTO customers (name, central_id) VALUES ($1, $2) RETURNING id`, [name, central || null])).rows[0].id;
  const device = async (cid, name) => (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [cid, name])).rows[0].id;
  const agent = async (cid, gid, host, { status = "active", pending = false } = {}) => {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, approval_pending_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [cid, gid, host, `dev-ev-${seq}`, status, pending ? new Date() : null])).rows[0];
  };
  const rows = async (agentId) => (await q(`SELECT kind, summary, detail FROM rmm_device_events WHERE agent_id = $1 ORDER BY kind, id`, [agentId])).rows;
  // Der pg-Adapter schreibt die Outbox asynchron (stack-events.js: emit() kehrt vor dem INSERT zurück);
  // emitter.flush() wartet die offenen Schreibvorgänge ab — sonst hängt das Ergebnis von der Last ab
  // (auf emha01 mit 11 parallelen Testdateien schlug es fehl, auf dem VPS nie).
  const outbox = async () => {
    await emitter.flush();
    return (await q(`SELECT payload_json FROM event_outbox ORDER BY created_at, event_id`)).rows.map((r) => JSON.parse(r.payload_json));
  };
  const list = (...items) => ({ software: items.map(([name, version, publisher = "Hersteller"]) => ({ name, version, publisher })) });

  before(async () => {
    db = await freshDb();
    q = (sql, params) => db.pool.query(sql, params);
    emitter = lib.createEventEmitter({ app: "doku", adapter: lib.pgOutbox(db.pool), log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Kundenstamm"); } });
    await emitter.start();
    dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });
    demoCustomers.reset();

    ids.A = await customer("Alpha GmbH", "aaaaaaaa-bbbb-cccc-dddd-000000000001");
    ids.B = await customer("Beta AG", "aaaaaaaa-bbbb-cccc-dddd-000000000002");
    ids.D = await customer("Demo GmbH", "aaaaaaaa-bbbb-cccc-dddd-000000000004");
    await q(`INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
             VALUES ($1, 'Demo GmbH', 'rmm_demo', 'RMM-Demo', 'created', 'Demo', 'seed-demo')`, [ids.D]);
    ids.gA = await device(ids.A, "PC-ALPHA");
    ids.aA = await agent(ids.A, ids.gA, "PC-ALPHA");
    ids.gB = await device(ids.B, "PC-BETA");
    ids.aB = await agent(ids.B, ids.gB, "PC-BETA");
    ids.gD = await device(ids.D, "PC-DEMO");
    ids.aD = await agent(ids.D, ids.gD, "PC-DEMO");
    ids.aQ = await agent(ids.A, null, "NB-QUARANTAENE", { status: "quarantined" });
  });
  after(async () => {
    dokuEvents.useForTests({});
    if (db) await db.drop();
  });

  test("Migration 072: Tabelle, Indizes, Zustandsspalten; wiederholbar", async () => {
    const idx = (await q(`SELECT indexname FROM pg_indexes WHERE tablename = 'rmm_device_events'`)).rows.map((r) => r.indexname).sort();
    for (const name of ["idx_device_events_agent_at", "idx_device_events_customer_at", "idx_device_events_kind_at", "idx_device_events_device_at", "idx_device_events_at"]) {
      assert.ok(idx.includes(name), name);
    }
    const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'rmm_agents' AND column_name LIKE 'event_%'`)).rows.map((r) => r.column_name).sort();
    assert.deepEqual(cols, ["event_inventory_state", "event_metrics_state"]);
    const sql = fs.readFileSync(path.join(__dirname, "migrations", "072_rmm_device_events.sql"), "utf8");
    await q(sql);
    await assert.rejects(q(`INSERT INTO rmm_device_events (agent_id, customer_id, kind, at, summary) VALUES ($1, $2, 'Kaputt', now(), '')`, [ids.aA.id, ids.A]), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_device_events (agent_id, customer_id, kind, at, summary) VALUES ($1, $2, 'user.changed', now(), $3)`, [ids.aA.id, ids.A, "x".repeat(201)]), /check/i);
  });

  test("Software ersetzen: erste Liste merkt nur, gleiche Liste 0 Zeilen, Änderung genau die erwarteten Zeilen", async () => {
    const a = ids.aA;
    const first = list(["7-Zip", "24.07", "Igor Pavlov"], ["Mozilla Firefox 130.0 (x64 de)", "130.0", "Mozilla"], ["TeamViewer", "15.1"]);
    assert.deepEqual(await inventory.ingestList(db.pool, a, first), { events: 0 });
    assert.deepEqual(await rows(a.id), []);
    assert.deepEqual(await inventory.ingestList(db.pool, a, first), { events: 0 });
    assert.deepEqual(await rows(a.id), [], "zweimal gleiches Inventar = 0 Zeilen");
    const second = list(["7-Zip", "24.08", "Igor Pavlov"], ["Mozilla Firefox 131.0 (x64 de)", "131.0", "Mozilla"], ["Notepad++", "8.7", "Notepad++ Team"]);
    assert.deepEqual(await inventory.ingestList(db.pool, a, second), { events: 4 });
    const got = await rows(a.id);
    assert.deepEqual(got.map((r) => `${r.kind}:${r.detail.name}`), [
      "software.installed:Notepad++", "software.removed:TeamViewer", "software.updated:7-Zip", "software.updated:Mozilla Firefox 131.0 (x64 de)",
    ]);
    assert.deepEqual(got[2].detail, { name: "7-Zip", version: "24.08", publisher: "Igor Pavlov", from: "24.07" });
    // Der Bestand ist ersetzt (gleiche Transaktion).
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_software WHERE agent_id = $1`, [a.id])).rows[0].n, 3);
    assert.deepEqual(await inventory.ingestList(db.pool, a, second), { events: 0 });
    // Ereignisse tragen Gerät und Kunde des Agenten.
    const meta = (await q(`SELECT DISTINCT general_device_id, customer_id FROM rmm_device_events WHERE agent_id = $1`, [a.id])).rows;
    assert.deepEqual(meta, [{ general_device_id: ids.gA, customer_id: ids.A }]);
  });

  test("Software: nach außen nur installiert/entfernt (vollständig), nie aktualisiert, nie für Demo-Kunden", async () => {
    const types = (await outbox()).filter((e) => e.type.startsWith("software."));
    assert.deepEqual(types.map((e) => e.type).sort(), ["software.installed", "software.removed"]);
    const inst = types.find((e) => e.type === "software.installed");
    assert.deepEqual(inst.data, { device: "PC-ALPHA", name: "Notepad++", version: "8.7", publisher: "Notepad++ Team" });
    assert.equal(inst.customer_id, "aaaaaaaa-bbbb-cccc-dddd-000000000001");
    assert.equal(inst.subject.ref, `emha:doku:device:g${ids.gA}`);

    const before = (await outbox()).length;
    await inventory.ingestList(db.pool, ids.aD, list(["A", "1"]));
    await inventory.ingestList(db.pool, ids.aD, list(["A", "2"], ["B", "1"]));
    assert.equal((await rows(ids.aD.id)).length, 2, "Demo-Kunde: am Gerät ja");
    assert.equal((await outbox()).length, before, "Demo-Kunde: nach außen nichts");
  });

  test("Software: Agent in Quarantäne oder mit offener Freigabe erzeugt keine Ereignisse, der Bestand wird trotzdem ersetzt", async () => {
    await inventory.ingestList(db.pool, ids.aQ, list(["A", "1"]));
    await inventory.ingestList(db.pool, ids.aQ, list(["A", "2"], ["B", "1"]));
    assert.deepEqual(await rows(ids.aQ.id), []);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_software WHERE agent_id = $1`, [ids.aQ.id])).rows[0].n, 2);
    const pending = await agent(ids.A, null, "NB-WARTET", { pending: true });
    await inventory.ingestList(db.pool, pending, list(["A", "1"]));
    await inventory.ingestList(db.pool, pending, list(["B", "1"]));
    assert.deepEqual(await rows(pending.id), []);
  });

  test("Software: scheitert das Ersetzen, gibt es auch keine Ereignisse (eine Transaktion)", async () => {
    const a = ids.aB;
    await inventory.ingestList(db.pool, a, list(["A", "1"]));
    const broken = { ...a, id: a.id, customer_id: 999999 }; // Ereigniszeile verletzt den Fremdschlüssel → ROLLBACK
    await assert.rejects(inventory.ingestList(db.pool, broken, list(["A", "2"])));
    assert.deepEqual(await rows(a.id), []);
    assert.deepEqual((await q(`SELECT version FROM rmm_device_software WHERE agent_id = $1`, [a.id])).rows, [{ version: "1" }], "alter Bestand bleibt");
  });

  test("record: Neustart nach außen mit Zeitpunkt; gerätelokale Arten bleiben drinnen", async () => {
    const seen = new Set((await outbox()).map((e) => e.event_id));
    const boot = new Date(Date.now() - 120000);
    const n = await deviceEvents.record(db.pool, ids.aB, [
      { kind: "device.rebooted", at: boot, summary: "Neustart erkannt (lief davor mindestens 1 Tag)", detail: { uptimeSeconds: 120, previousUptimeSeconds: 86400 } },
      { kind: "user.changed", summary: "Angemeldeter Benutzer: a → b", detail: { from: "a", to: "b" } },
    ]);
    assert.equal(n, 2);
    const at = (await q(`SELECT at FROM rmm_device_events WHERE agent_id = $1 AND kind = 'device.rebooted'`, [ids.aB.id])).rows[0].at;
    assert.equal(new Date(at).getTime(), boot.getTime());
    const fresh = (await outbox()).filter((e) => !seen.has(e.event_id));
    assert.deepEqual(fresh.map((e) => e.type), ["device.rebooted"]);
    assert.equal(fresh[0].data.uptimeBefore, 86400);
    assert.equal(await deviceEvents.record(db.pool, ids.aQ, [{ kind: "user.changed", summary: "x", detail: {} }]), 0, "Quarantäne");
  });

  test("Aktivitäten: Art device je Bereich, Kundenbindung, frühere Agenten des Geräts, gelöschtes Gerät bleibt beim Agenten", async () => {
    const load = async (scope, kind = "device") => data.loadActivity(db.pool, scope, { customerId: scope.customerId, kind, days: null, before: null, limit: 50 });
    const resolved = async (customerId, device) => (await data.resolveScope(db.pool, { customerId, device }, require("@emha/stack-core/stack-scope").SYSTEM)).scope;
    const dev = await load(await resolved(ids.A, { kind: "g", id: ids.gA }));
    assert.equal(dev.rows.length, 4);
    assert.ok(dev.rows.every((r) => r.kind === "device" && r.sub && r.device === String(ids.gA)));
    // Fremder Kunde sieht nichts von Alpha.
    const beta = await load(await resolved(ids.B, null));
    assert.ok(beta.rows.every((r) => r.customerId === ids.B));
    assert.ok(!beta.rows.some((r) => r.title.includes("Notepad")));
    // Gesamtsicht: alle Kunden, „all“ enthält die Geräte-Ereignisse.
    const all = await load(await resolved(null, null), "all");
    assert.ok(all.rows.some((r) => r.kind === "device" && r.customerId === ids.A));
    // Agent wird vom Gerät gelöst: das Gerät behält seine Historie (general_device_id), der neue Agent bringt seine mit.
    const second = await agent(ids.A, null, "PC-ALPHA");
    await q(`UPDATE rmm_agents SET general_device_id = NULL WHERE id = $1`, [ids.aA.id]);
    await q(`UPDATE rmm_agents SET general_device_id = $2 WHERE id = $1`, [second.id, ids.gA]);
    const after = await load(await resolved(ids.A, { kind: "g", id: ids.gA }));
    assert.equal(after.rows.length, 4, "frühere Agenten des Geräts");
    // Gerät gelöscht: Ereignisse bleiben am Agenten (general_device_id → NULL).
    const gTmp = await device(ids.B, "PC-TEMP");
    const aTmp = await agent(ids.B, gTmp, "PC-TEMP");
    await deviceEvents.record(db.pool, aTmp, [{ kind: "device.renamed", summary: "Gerätename geändert: A → B", detail: { from: "A", to: "B" } }]);
    await q(`DELETE FROM general_devices WHERE id = $1`, [gTmp]);
    const left = (await q(`SELECT general_device_id FROM rmm_device_events WHERE agent_id = $1`, [aTmp.id])).rows;
    assert.deepEqual(left, [{ general_device_id: null }]);
  });

  test("Demo-Seed: Nachzug legt die Ereignisse einmal an (Spalten passen zur Migration), zweiter Lauf ändert nichts", async () => {
    const rmmSeed = require("./seed-demo-rmm");
    const cid = await customer("Musterbau GmbH");
    const g = await device(cid, "PC-WEBER");
    // Demo-Agenten tragen die MachineGuid des Seeds (seed-demo-rmm.js isDemoAgent, Nachzug rp F4); ein echter Rechner
    // im Demo-Kunden bekommt keine erfundenen Ereignisse.
    const demoGuidOf = (host) => rmmSeed.demoGuid(`Musterbau GmbH/${host}/mg`);
    for (const [gid, host] of [[g, "PC-WEBER"], [null, "SRV-DC01"]]) {
      const a = await agent(cid, gid, host);
      await q(`UPDATE rmm_agents SET machine_guid = $2 WHERE id = $1`, [a.id, demoGuidOf(host)]);
    }
    const echt = await agent(cid, await device(cid, "DESKTOP-ECHT"), "DESKTOP-ECHT");
    const client = await db.pool.connect();
    try {
      const first = await rmmSeed.seedTimelineForCustomer(client, { name: "Musterbau GmbH" }, cid);
      assert.equal(first.skipped, undefined);
      assert.ok(first.counts.rmm_device_events >= 20);
      const second = await rmmSeed.seedTimelineForCustomer(client, { name: "Musterbau GmbH" }, cid);
      assert.equal(second.skipped, "schon vorhanden", "zweiter Lauf legt nichts doppelt an");
    } finally {
      client.release();
    }
    const n = (await q(`SELECT kind, count(*)::int AS n FROM rmm_device_events WHERE customer_id = $1 GROUP BY kind ORDER BY kind`, [cid])).rows;
    assert.equal(n.find((r) => r.kind === "hardware.changed").n, 2, "ein Hardware-Ereignis je Gerät mit Agent");
    assert.equal((await rows(echt.id)).length, 0, "der echte Rechner im Demo-Kunden bleibt ohne erfundene Ereignisse");
    const bundles = (await q(`SELECT agent_id, count(*)::int AS n FROM rmm_device_events WHERE customer_id = $1 AND detail->>'demo' = 'bundle' GROUP BY agent_id, date_trunc('minute', at)`, [cid])).rows;
    assert.equal(bundles.length, 1, "Bündelgruppe nur an Arbeitsplätzen (kein Server)");
    assert.ok(bundles[0].n >= 12, "mehr als 10 Programme in derselben Minute");
    const resolved = (await data.resolveScope(db.pool, { customerId: cid, device: { kind: "g", id: g } }, require("@emha/stack-core/stack-scope").SYSTEM)).scope;
    const feed = await data.loadActivity(db.pool, resolved, { customerId: cid, kind: "device", days: 90, before: null, limit: 50 });
    assert.ok(feed.rows.length >= 10 && feed.rows.every((r) => r.title && r.sub));
  });

  test("Aufbewahrung: Ereignisse älter als 400 Tage werden gelöscht, jüngere bleiben", async () => {
    await q(`INSERT INTO rmm_device_events (agent_id, customer_id, kind, at, summary) VALUES ($1, $2, 'device.rebooted', now() - interval '401 days', 'alt'),
                                                                                   ($1, $2, 'device.rebooted', now() - interval '399 days', 'jung')`, [ids.aB.id, ids.B]);
    const rule = retention.buildRetention({}).find((r) => r.table === "rmm_device_events");
    await q(rule.sql);
    const left = (await q(`SELECT summary FROM rmm_device_events WHERE agent_id = $1 AND summary IN ('alt', 'jung')`, [ids.aB.id])).rows.map((r) => r.summary);
    assert.deepEqual(left, ["jung"]);
    // Alle Anweisungen der Aufbewahrung laufen gegen das Schema (auch die neue).
    for (const s of retention.statements({})) await q(s.sql);
  });
}
