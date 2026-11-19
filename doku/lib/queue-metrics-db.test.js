// Kennzahlen der Befehlswarteschlange (lib/queue-metrics.js) gegen eine Wegwerf-Datenbank: Befehle an Agenten von Demo-Kunden und
// bereits abgelaufene Befehle zählen nicht als „wartend“ (Nachbesserung Welle H, Prod-Check Hinweis c: Kachel „doku
// Befehlswarteschlange“ stand seit Tagen auf „gestört“). Dazu: der Aufräumlauf setzt abgelaufene Befehle auch bei Demo-Kunden.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen.
// In scripts/ci.sh steht die Datei in der Liste der DB-Tests (kein -v nötig: sie liegt in lib/).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("../test-db");

if (!enabled) {
  test("queue-metrics-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const demoCustomers = require("./demo-customers");
  const { queueGauges } = require("./queue-metrics");
  const monitor = require("../rmm/rmm-monitor");

  let db;
  const ids = {};
  const q = (sql, params) => db.pool.query(sql, params);

  before(async () => {
    db = await freshDb();
    demoCustomers.reset();
    ids.real = (await q(`INSERT INTO customers (name) VALUES ('Echt GmbH') RETURNING id`)).rows[0].id;
    ids.real2 = (await q(`INSERT INTO customers (name) VALUES ('Zweit GmbH') RETURNING id`)).rows[0].id;
    ids.demo = (await q(`INSERT INTO customers (name) VALUES ('Demo GmbH') RETURNING id`)).rows[0].id;
    // Die Marke, die seed-demo-rmm.js im Prüfprotokoll hinterlässt (lib/demo-customers.js).
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, 'rmm_demo', 'Demo GmbH', 'seeded', 'RMM-Demo', 'seed-demo')`, [ids.demo]);
    const agent = async (customer, host) => (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [customer, host, `hash-${host}`])).rows[0].id;
    ids.agentReal = await agent(ids.real, "PC-ECHT");
    ids.agentReal2 = await agent(ids.real2, "PC-ZWEI");
    ids.agentDemo = await agent(ids.demo, "PC-DEMO");
  });
  after(async () => {
    await db.drop();
  });

  // Ein Befehl: minutesAgo = Alter, validMinutes = Restgültigkeit (negativ = schon abgelaufen).
  const cmd = (customer, agentId, { status = "queued", minutesAgo = 1, validMinutes = 60, type = "RUN_INVENTORY" } = {}) => q(
    `INSERT INTO rmm_commands (customer_id, agent_id, type, status, created_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, 'test', now() - make_interval(mins => $5), now() + make_interval(mins => $6)) RETURNING id`,
    [customer, agentId, type, status, minutesAgo, validMinutes]);
  const clear = () => q(`DELETE FROM rmm_commands`);

  test("leer: 0 wartend, ältester 0", async () => {
    await clear();
    assert.deepEqual(await queueGauges(db.pool), { queued: 0, oldest: 0 });
  });

  test("Befehle echter Kunden zählen, der älteste bestimmt das Alter; anderer Status und Abgelaufenes nicht", async () => {
    await clear();
    await cmd(ids.real, ids.agentReal, { minutesAgo: 20 });
    await cmd(ids.real, ids.agentReal, { minutesAgo: 5 });
    await cmd(ids.real2, ids.agentReal2, { minutesAgo: 12 });
    // zählen nicht: zugestellt, erledigt, gehalten (Bedenkzeit), wartet auf Signatur
    for (const status of ["delivered", "success", "held", "awaiting_signature"]) await cmd(ids.real, ids.agentReal, { status, minutesAgo: 300 });
    // zählt nicht: noch „queued“, aber schon abgelaufen (der Aufräumlauf war noch nicht dran)
    await cmd(ids.real, ids.agentReal, { minutesAgo: 120, validMinutes: -1 });
    const g = await queueGauges(db.pool);
    assert.equal(g.queued, 3);
    assert.ok(g.oldest >= 20 * 60 && g.oldest <= 20 * 60 + 10, `ältester ${g.oldest} s`);
  });

  test("Befehle an Agenten von Demo-Kunden zählen nicht – auch nicht ein alter, gültiger (Seed: Jobläufe mit 8 Stunden Gültigkeit)", async () => {
    await clear();
    await cmd(ids.demo, ids.agentDemo, { minutesAgo: 96, validMinutes: 384 });
    await cmd(ids.demo, ids.agentDemo, { minutesAgo: 30, validMinutes: 60 });
    assert.deepEqual(await queueGauges(db.pool), { queued: 0, oldest: 0 }, "nur Demo: die Kachel steht auf „leer“");
    await cmd(ids.real, ids.agentReal, { minutesAgo: 3 });
    const g = await queueGauges(db.pool);
    assert.equal(g.queued, 1);
    assert.ok(g.oldest >= 180 && g.oldest <= 190, `ältester ${g.oldest} s – der Demo-Befehl von 96 min zählt nicht`);
  });

  test("Ein Kunde wird erst mit der Marke zum Demo-Kunden (kein „nein“ wird gemerkt) – und bleibt es", async () => {
    await clear();
    demoCustomers.reset();
    await cmd(ids.real2, ids.agentReal2, { minutesAgo: 15 });
    assert.equal((await queueGauges(db.pool)).queued, 1, "ohne Marke ein echter Kunde");
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, 'rmm_demo', 'Zweit GmbH', 'seeded', 'RMM-Demo', 'seed-demo')`, [ids.real2]);
    assert.deepEqual(await queueGauges(db.pool), { queued: 0, oldest: 0 }, "mit Marke sofort Demo");
    await q(`DELETE FROM audit_log WHERE customer_id = $1 AND actor = 'seed-demo'`, [ids.real2]).catch(() => {});
    demoCustomers.reset();
  });

  test("Aufräumlauf: abgelaufene Befehle bekommen den Status „abgelaufen“ – bei Demo-Kunden ebenso (expireStaleCommands, jede Minute)", async () => {
    await clear();
    const stale = (await cmd(ids.demo, ids.agentDemo, { minutesAgo: 600, validMinutes: -5 })).rows[0].id;
    const fresh = (await cmd(ids.demo, ids.agentDemo, { minutesAgo: 10, validMinutes: 60 })).rows[0].id;
    const realStale = (await cmd(ids.real, ids.agentReal, { minutesAgo: 600, validMinutes: -5 })).rows[0].id;
    await monitor.expireStaleCommands(db.pool);
    const status = async (id) => (await q(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status;
    assert.equal(await status(stale), "expired", "Demo-Befehl nach Ablauf");
    assert.equal(await status(realStale), "expired", "echter Befehl nach Ablauf");
    assert.equal(await status(fresh), "queued", "noch gültig bleibt wartend");
  });
}
