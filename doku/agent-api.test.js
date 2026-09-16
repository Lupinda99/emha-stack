// API-Tests für agent-api.js gegen eine Wegwerf-Datenbank (Masterplan Kap. 155.14, 156).
//
// Die Pflichtfälle aus Kap. 156: falscher Kunde, falscher Agent, abgelaufenes/verbrauchtes Token,
// wiederholtes Ergebnis, widerrufenes Credential, abgelaufener Befehl, Quarantäne.
// Läuft nur mit TEST_DB=1 (siehe test-db.js); sonst wird die Datei übersprungen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("agent-api (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  // Abhängigkeiten erst hier: ohne node_modules bleibt die Datei ladbar (siehe test-db.js).
  const express = require("express");
  const agentApi = require("./agent-api");
  let db, server, base;
  const audit = [];
  const metricsStub = { inc() {}, observeRequest() {} };

  before(async () => {
    db = await freshDb();
    const app = express();
    agentApi.register(app, {
      pool: db.pool, express,
      deviceMatch: require("./device-match"),
      logAudit: async (_db, entry) => { audit.push(entry); },
      syncSuggestions: require("./sync-suggestions"),
      commandState: require("./command-state"),
      metrics: metricsStub,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const json = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  let seq = 0;
  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function profile(customerId, extra = "") {
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash ${extra ? ", " + extra.split("=")[0] : ""})
                         VALUES ($1, 'p', $2 ${extra ? ", " + extra.split("=")[1] : ""})`, [customerId, agentApi.sha256(token)]);
    return token;
  }
  async function enroll(customerId, extraBody = {}) {
    seq += 1;
    const token = await profile(customerId);
    const r = await json("POST", "/api/agent/v1/enroll", token, { hostname: `PC-${seq}`, machineGuid: `guid-${seq}`, smbiosUuid: `uuid-${seq}`, ...extraBody });
    assert.equal(r.status, 200);
    return r.json();
  }
  async function queue(customerId, agentId, type = "RUN_METRICS", expires = "1 hour") {
    const { rows } = await db.pool.query(
      `INSERT INTO rmm_commands (customer_id, agent_id, type, expires_at) VALUES ($1, $2, $3, now() + $4::interval) RETURNING id`,
      [customerId, agentId, type, expires]);
    return rows[0].id;
  }

  test("Enrollment: Token nur einmal, wenn max_uses = 1", async () => {
    const c = await customer("A");
    const token = await profile(c, "max_uses=1");
    const first = await json("POST", "/api/agent/v1/enroll", token, { hostname: "X", machineGuid: "g-x", smbiosUuid: "u-x" });
    assert.equal(first.status, 200);
    const second = await json("POST", "/api/agent/v1/enroll", token, { hostname: "Y", machineGuid: "g-y", smbiosUuid: "u-y" });
    assert.equal(second.status, 401);
  });

  test("Enrollment: abgelaufenes Token → 401", async () => {
    const c = await customer("B");
    const token = await profile(c, "expires_at=now() - interval '1 minute'");
    const r = await json("POST", "/api/agent/v1/enroll", token, { hostname: "Z", machineGuid: "g-z", smbiosUuid: "u-z" });
    assert.equal(r.status, 401);
  });

  test("Enrollment verknüpft nur über starke Identität, nie über den Namen allein", async () => {
    const c = await customer("C");
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, 'STARK', 'GUID-STARK')`, [c]);
    await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'NURNAME')`, [c]);
    const strong = await json("POST", "/api/agent/v1/enroll", await profile(c), { hostname: "anders", machineGuid: "guid-stark", smbiosUuid: "u-1" });
    assert.equal((await strong.json()).deviceLinked, true);
    const weak = await json("POST", "/api/agent/v1/enroll", await profile(c), { hostname: "NURNAME", machineGuid: "guid-neu", smbiosUuid: "u-2" });
    assert.equal((await weak.json()).deviceLinked, false);
  });

  test("Agent von Kunde A sieht Befehle von Kunde B nicht", async () => {
    const a = await enroll(await customer("D1")), b = await enroll(await customer("D2"));
    const bAgent = (await db.pool.query(`SELECT customer_id FROM rmm_agents WHERE id = $1`, [b.agentId])).rows[0];
    await queue(bAgent.customer_id, b.agentId);
    const r = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.deepEqual((await r.json()).commands, []);
  });

  test("Ergebnis für fremden Befehl → 404, kein Orakel", async () => {
    const a = await enroll(await customer("E1")), b = await enroll(await customer("E2"));
    const bAgent = (await db.pool.query(`SELECT customer_id FROM rmm_agents WHERE id = $1`, [b.agentId])).rows[0];
    const id = await queue(bAgent.customer_id, b.agentId);
    const r = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "x", status: "success" });
    assert.equal(r.status, 404);
    const still = (await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0];
    assert.equal(still.status, "queued");
  });

  test("abgelaufener Befehl wird nicht zugestellt und steht danach auf expired", async () => {
    const c = await customer("F");
    const a = await enroll(c);
    const id = await queue(c, a.agentId, "REBOOT", "-1 minute");
    const r = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.deepEqual((await r.json()).commands, []);
    assert.equal((await db.pool.query(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status, "expired");
  });

  test("gleiche resultId ändert nichts; abgeschlossen ist final", async () => {
    const c = await customer("G");
    const a = await enroll(c);
    const id = await queue(c, a.agentId);
    await json("GET", "/api/agent/v1/commands", a.credential);
    const ok = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "r1", status: "success", exitCode: 0, output: "fertig" });
    assert.equal(ok.status, 200);
    const dup = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "r1", status: "success", exitCode: 7 });
    assert.equal((await dup.json()).duplicate, true);
    assert.equal((await db.pool.query(`SELECT exit_code FROM rmm_commands WHERE id = $1`, [id])).rows[0].exit_code, 0);
    const back = await json("POST", `/api/agent/v1/commands/${id}/result`, a.credential, { resultId: "r2", status: "running" });
    assert.equal(back.status, 409);
  });

  test("Quarantäne: Heartbeat ja, Befehle nein", async () => {
    const c = await customer("H");
    const a = await enroll(c);
    await queue(c, a.agentId);
    await db.pool.query(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [a.agentId]);
    const hb = await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.0.0" });
    assert.equal(hb.status, 200);
    assert.equal((await hb.json()).quarantined, true);
    const cmds = await json("GET", "/api/agent/v1/commands", a.credential);
    assert.deepEqual((await cmds.json()).commands, []);
  });

  test("widerrufenes Credential → 401 überall", async () => {
    const c = await customer("I");
    const a = await enroll(c);
    await db.pool.query(`UPDATE rmm_agents SET status = 'revoked' WHERE id = $1`, [a.agentId]);
    for (const [m, p, b] of [["POST", "/api/agent/v1/heartbeat", {}], ["GET", "/api/agent/v1/commands"], ["POST", "/api/agent/v1/metrics", {}]]) {
      assert.equal((await json(m, p, a.credential, b)).status, 401, `${m} ${p}`);
    }
  });

  test("Inventar erzeugt Vorschläge nur am verknüpften Gerät und schreibt nichts", async () => {
    const c = await customer("J");
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, ip_adresse, machine_guid) VALUES ($1, 'PC-INV', '10.0.0.1', 'GUID-INV')`, [c]);
    const a = await enroll(c, { machineGuid: "guid-inv" });
    const r = await json("POST", "/api/agent/v1/inventory", a.credential, {
      scriptVersion: 3, collector: { version: "2.0.0" }, server: { hostname: "PC-INV", ipAddresses: ["10.0.0.9"], os: "Windows 11" }, users: [], computers: [],
    });
    assert.equal((await r.json()).suggestions, 2);
    const dev = (await db.pool.query(`SELECT ip_adresse, os FROM general_devices WHERE machine_guid = 'GUID-INV'`)).rows[0];
    assert.equal(dev.ip_adresse, "10.0.0.1");   // nichts überschrieben
    assert.equal(dev.os, "");
  });

  test("Kunde/Standort kommen nie aus dem Body (155.3)", async () => {
    const c1 = await customer("K1"), c2 = await customer("K2");
    const a = await enroll(c1);
    await json("POST", "/api/agent/v1/inventory", a.credential, { scriptVersion: 3, server: { hostname: "X" }, customer_id: c2, customerId: c2 });
    const up = (await db.pool.query(`SELECT customer_id FROM rmm_inventory_uploads WHERE agent_id = $1`, [a.agentId])).rows[0];
    assert.equal(up.customer_id, c1);
  });
}
