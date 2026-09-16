// API-Tests für agent-api.js gegen eine Wegwerf-Datenbank (Masterplan Kap. 155.14, 156).
//
// Die Pflichtfälle aus Kap. 156: falscher Kunde, falscher Agent, abgelaufenes/verbrauchtes Token,
// wiederholtes Ergebnis, widerrufenes Credential, abgelaufener Befehl, Quarantäne.
// Läuft nur mit TEST_DB=1 (siehe test-db.js); sonst wird die Datei übersprungen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

// --- Befund 8: Laufwerke normalisieren -----------------------------------------------------
//
// Braucht keine Datenbank und läuft deshalb immer. Der Befund: m.disks landete ungeprüft im
// JSONB, und der Aufräumjob castet daraus (d->>'freeGb')::real. Ein Agent, der "pwn" schickt,
// legte damit die gesamte Aufbewahrung dauerhaft lahm — einschließlich aller Löschungen.
const { normalizeDisks } = require("./agent-api");

test("Laufwerke: Zahlenfelder werden Zahl oder NULL, nie ein Text", () => {
  const out = normalizeDisks([
    { drive: "C:", freeGb: "pwn", totalGb: 100 },
    { drive: "D:", freeGb: 12.5, totalGb: 200 },
    { drive: "E:", freeGb: "120.5", totalGb: "240" },
    { drive: "F:", freeGb: NaN, totalGb: Infinity },
    { drive: { boese: 1 }, freeGb: { $gt: 1 } },
  ]);
  assert.deepEqual(out[0], { drive: "C:", freeGb: null, totalGb: 100 });
  assert.deepEqual(out[1], { drive: "D:", freeGb: 12.5, totalGb: 200 });
  assert.deepEqual(out[2], { drive: "E:", freeGb: 120.5, totalGb: 240 });
  assert.deepEqual(out[3], { drive: "F:", freeGb: null, totalGb: null });
  assert.equal(typeof out[4].drive, "string");
  assert.equal(out[4].freeGb, null);
});

test("Laufwerke: alles, was kein Objekt-Array ist, fällt weg; höchstens 16 Einträge", () => {
  assert.deepEqual(normalizeDisks(null), []);
  assert.deepEqual(normalizeDisks("C:"), []);
  assert.deepEqual(normalizeDisks({ drive: "C:" }), []);
  assert.deepEqual(normalizeDisks(["C:", 1, null, [1, 2]]), []);
  assert.equal(normalizeDisks(Array.from({ length: 40 }, (_, i) => ({ drive: `D${i}:` }))).length, 16);
});

test("Laufwerke: der Laufwerksbuchstabe wird gekürzt und bleibt Text", () => {
  const out = normalizeDisks([{ drive: "X".repeat(500) }]);
  assert.equal(out[0].drive.length, 20);
});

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

  // --- Befund 4: Wiederanmeldung ist eine Übernahme ---------------------------------------

  test("gesperrter Agent wird durch Wiederanmeldung NIE wieder aktiv", async () => {
    const c = await customer("L");
    const a = await enroll(c, { machineGuid: "guid-rev", smbiosUuid: "uuid-rev" });
    await db.pool.query(`UPDATE rmm_agents SET status = 'revoked', revoked_at = now() WHERE id = $1`, [a.agentId]);
    const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
      hostname: "PC-REV", machineGuid: "guid-rev", smbiosUuid: "uuid-rev",
    });
    assert.equal(r.status, 403);
    const row = (await db.pool.query(`SELECT status, credential_hash FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(row.status, "revoked");
    // Das alte Credential ist unangetastet — und bleibt wegen der Sperre trotzdem ungültig.
    assert.equal(row.credential_hash, agentApi.sha256(a.credential));
  });

  test("Wiederanmeldung auf eine lebende Identität tauscht nichts, sondern wartet auf Freigabe", async () => {
    const c = await customer("M");
    const a = await enroll(c, { machineGuid: "guid-live", smbiosUuid: "uuid-live" });
    await db.pool.query(`UPDATE rmm_agents SET last_seen_at = now() WHERE id = $1`, [a.agentId]);
    const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
      hostname: "PC-LIVE-NEU", machineGuid: "guid-live", smbiosUuid: "uuid-live",
    });
    assert.equal(r.status, 202);
    const body = await r.json();
    assert.equal(body.pendingApproval, true);

    // Der bestehende Agent behält seinen Zugang …
    const row = (await db.pool.query(`SELECT credential_hash, hostname FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    assert.equal(row.credential_hash, agentApi.sha256(a.credential));
    assert.notEqual(row.hostname, "PC-LIVE-NEU");
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 200);
    // … und das neu ausgegebene Credential ist wirkungslos, solange niemand freigegeben hat.
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", body.credential, {})).status, 401);

    const pend = (await db.pool.query(`SELECT * FROM rmm_agent_reenrollments WHERE agent_id = $1`, [a.agentId])).rows;
    assert.equal(pend.length, 1);
    assert.equal(pend[0].status, "pending");
    assert.equal(pend[0].credential_hash, agentApi.sha256(body.credential));
  });

  test("ein wiederholt anfragender Collector erzeugt genau eine offene Anfrage", async () => {
    const c = await customer("N");
    const a = await enroll(c, { machineGuid: "guid-rep", smbiosUuid: "uuid-rep" });
    await db.pool.query(`UPDATE rmm_agents SET last_seen_at = now() WHERE id = $1`, [a.agentId]);
    let last;
    for (let i = 0; i < 3; i++) {
      const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
        hostname: "PC-REP", machineGuid: "guid-rep", smbiosUuid: "uuid-rep",
      });
      assert.equal(r.status, 202);
      last = await r.json();
    }
    const pend = (await db.pool.query(
      `SELECT credential_hash FROM rmm_agent_reenrollments WHERE agent_id = $1 AND status = 'pending'`, [a.agentId])).rows;
    assert.equal(pend.length, 1);
    assert.equal(pend[0].credential_hash, agentApi.sha256(last.credential));
  });

  test("eine längst stille Identität darf ohne Rückfrage neu registrieren — mit eigenem Verlaufseintrag", async () => {
    const c = await customer("O");
    const a = await enroll(c, { machineGuid: "guid-alt", smbiosUuid: "uuid-alt" });
    await db.pool.query(`UPDATE rmm_agents SET last_seen_at = now() - interval '5 days' WHERE id = $1`, [a.agentId]);
    audit.length = 0;
    const r = await json("POST", "/api/agent/v1/enroll", await profile(c), {
      hostname: "PC-ALT-NEU", machineGuid: "guid-alt", smbiosUuid: "uuid-alt",
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.agentId, a.agentId);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", body.credential, {})).status, 200);
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.credential, {})).status, 401);
    assert.equal(audit.some((e) => e.action === "credential-rotated"), true);
  });

  test("Kunde/Standort kommen nie aus dem Body (155.3)", async () => {
    const c1 = await customer("K1"), c2 = await customer("K2");
    const a = await enroll(c1);
    await json("POST", "/api/agent/v1/inventory", a.credential, { scriptVersion: 3, server: { hostname: "X" }, customer_id: c2, customerId: c2 });
    const up = (await db.pool.query(`SELECT customer_id FROM rmm_inventory_uploads WHERE agent_id = $1`, [a.agentId])).rows[0];
    assert.equal(up.customer_id, c1);
  });
}
