// Tiefen-Audit A8, P0-5 und P1-2 gegen eine Wegwerf-Datenbank (TEST_DB=1, siehe test-db.js):
//   Szenario 5   Rollout: Grenze je Token 600/min statt 120
//   Szenario 6   geleakter Token: gefälschter Agent wartet auf Freigabe und bekommt nichts —
//                keine Onboarding-Skripte, keine geheimen Parameter, keine SNMP-Communities,
//                keine Verknüpfung über die Seriennummer; „Token geleakt" setzt zurück in die Freigabe
//   Szenario 15  Notaus stoppt Skripte, lässt PROCESS_KILL durch; Stufe „nur Skripte"
//   Szenario 18  Massen-Neustart: Bestätigung mit Zahl, Server nur mit Haken und Recht, Obergrenze,
//                Bremse je Kunde/global (offen + letzte 30 min), Vorlauf
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("rmm-enroll-guard (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const agentApi = require("./agent-api");
  const commandQueue = require("./command-queue");
  const jobEngine = require("./job-engine");
  const scripts = require("./scripts");
  const enrollGuard = require("./lib/enroll-guard");
  const { encryptField } = require("./crypto-fields");
  const { snmpAad } = require("./agent-extras");
  let db, server, base;
  const audit = [];
  let perms = new Set();

  before(async () => {
    db = await freshDb();
    const app = express();
    const channels = agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"),
      logAudit: async (_db, e) => { audit.push(e); },
      syncSuggestions: require("./sync-suggestions"), commandState: require("./command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    require("./agent-extras").register(app, { pool: db.pool, express, requireAgent: channels.requireAgent, logAudit: async (_db, e) => { audit.push(e); } });
    app.use(express.json());
    require("./jobs-routes").register(app, {
      pool: db.pool, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "tester@example.com",
      requirePermission: (req, res, p) => (perms.has(p) ? true : (res.status(403).json({ error: `Recht ${p} fehlt` }), false)),
      hasPermission: (req, p) => perms.has(p),
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const call = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const ui = (path, body) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let seq = 0;
  const customer = async (name) => (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`${name} ${++seq}`])).rows[0].id;
  async function profile(customerId, { autoApprove } = {}) {
    const token = agentApi.newToken();
    const cols = autoApprove === undefined ? "" : ", auto_approve";
    const vals = autoApprove === undefined ? "" : ", $3";
    const { rows } = await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash${cols}) VALUES ($1, 'p', $2${vals}) RETURNING id`,
      autoApprove === undefined ? [customerId, agentApi.sha256(token)] : [customerId, agentApi.sha256(token), autoApprove]);
    return { id: rows[0].id, token };
  }
  const enroll = async (token, body) => {
    const r = await call("POST", "/api/agent/v1/enroll", token, body);
    return { status: r.status, body: await r.json() };
  };
  const agentRow = async (id) => (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0];

  // Aktiver Agent mit Dienst und Version 2.6, ohne Umweg über das Enrollment.
  async function activeAgent(customerId, { os = "Windows 11 Pro" } = {}) {
    const token = agentApi.newToken();
    const { rows } = await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, last_seen_at, last_heartbeat_at, service_mode, agent_version, os, onboarded_at)
       VALUES ($1, $2, $3, now(), now(), true, '2.6.0', $4, now()) RETURNING *`,
      [customerId, `AG-${++seq}`, agentApi.sha256(token), os]);
    await q(`INSERT INTO rmm_agent_credentials (agent_id, credential_hash, reason) VALUES ($1, $2, 'test')`, [rows[0].id, agentApi.sha256(token)]);
    return { ...rows[0], token };
  }

  // --- P0-5 -----------------------------------------------------------------------------------

  test("Migration 042 auf Bestand: vorhandene Profile bleiben sofort aktiv, Agenten warten nicht", async () => {
    const old = await freshDb({ upto: "041" });
    try {
      const c = (await old.pool.query(`INSERT INTO customers (name) VALUES ('Bestand') RETURNING id`)).rows[0].id;
      await old.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'alt', 'h1')`, [c]);
      await old.pool.query(`INSERT INTO rmm_agents (customer_id, hostname, credential_hash) VALUES ($1, 'A', 'x')`, [c]);
      await applyMigration(old.pool, "042");
      assert.equal((await old.pool.query(`SELECT auto_approve FROM rmm_enrollment_profiles`)).rows[0].auto_approve, true);
      const a = (await old.pool.query(`SELECT status, approval_pending_at FROM rmm_agents`)).rows[0];
      assert.equal(a.status, "active");
      assert.equal(a.approval_pending_at, null);
      await applyMigration(old.pool, "042"); // idempotent
    } finally {
      await old.drop();
    }
  });

  test("Bestehende Profile bleiben ohne Freigabe (Spaltenstandard), neue Agenten sind dort sofort aktiv", async () => {
    const c = await customer("Alt");
    const p = await profile(c);
    assert.equal((await q(`SELECT auto_approve FROM rmm_enrollment_profiles WHERE id = $1`, [p.id])).rows[0].auto_approve, true);
    const e = await enroll(p.token, { hostname: "ALT-1", machineGuid: "ALT-G1", smbiosUuid: "ALT-U1" });
    assert.equal(e.status, 200);
    assert.equal(e.body.pendingApproval, undefined);
    assert.equal((await agentRow(e.body.agentId)).status, "active");
  });

  test("Seriennummer allein verknüpft nie automatisch — auch ohne Freigabe; MachineGuid schon", async () => {
    const c = await customer("Serie");
    const bySerial = (await q(`INSERT INTO general_devices (customer_id, name, serial) VALUES ($1, 'Buchhaltung', 'SN-4711') RETURNING id`, [c])).rows[0].id;
    const byGuid = (await q(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, 'Empfang', 'SER-G2') RETURNING id`, [c])).rows[0].id;
    const p = await profile(c);
    const a = await enroll(p.token, { hostname: "FREMD", machineGuid: "SER-G1", smbiosUuid: "SER-U1", serialNumber: "SN-4711" });
    const rowA = await agentRow(a.body.agentId);
    assert.equal(rowA.general_device_id, null, "Seriennummer vom Aufkleber darf nicht verknüpfen");
    assert.equal(rowA.pending_device_id, bySerial);
    assert.equal(rowA.pending_match, "serial");
    assert.ok(audit.some((x) => x.action === "link-suggested" && x.agentId === rowA.id));
    const b = await enroll(p.token, { hostname: "EMPFANG", machineGuid: "SER-G2", smbiosUuid: "SER-U2" });
    assert.equal((await agentRow(b.body.agentId)).general_device_id, byGuid);
  });

  test("Geleakter Token: gefälschter Agent wartet auf Freigabe und bekommt keine Geheimnisse (Szenario 6)", async () => {
    const c = await customer("Leak");
    const device = (await q(`INSERT INTO general_devices (customer_id, name, machine_guid, serial) VALUES ($1, 'Chef-PC', 'LEAK-G1', 'SN-CHEF') RETURNING id`, [c])).rows[0].id;
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"scriptsEnabled":true}')`, [c]);
    // Onboarding-Job mit geheimem Parameter
    const v = scripts.validateVersionInput({ language: "powershell", body: "Write-Output $Kennwort", parameters: [{ name: "Kennwort", type: "secret" }] });
    const s = (await q(`INSERT INTO rmm_scripts (customer_id, name, language) VALUES ($1, 'Onb', 'powershell') RETURNING id`, [c])).rows[0];
    const ver = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters) VALUES ($1, 1, $2, $3, $4) RETURNING *`,
      [s.id, v.body, v.sha256, JSON.stringify(v.parameters)])).rows[0];
    await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, secret_args) VALUES ($1, 'Onboarding', $2, $3, '{"kind":"onboarding"}', $4)`,
      [c, JSON.stringify([{ type: "RUN_SCRIPT", key: "onbkey01", params: { versionId: ver.id, sha256: ver.sha256, args: {} } }]),
       JSON.stringify({ customerId: c }), jobEngine.sealJobSecrets(c, { onbkey01: { Kennwort: "Geheim-XYZ" } })]);

    const p = await profile(c, { autoApprove: false });
    const e = await enroll(p.token, { hostname: "Chef-PC", machineGuid: "LEAK-G1", smbiosUuid: "LEAK-U1", serialNumber: "SN-CHEF" });
    assert.equal(e.status, 200);
    assert.equal(e.body.pendingApproval, true);
    assert.equal(e.body.deviceLinked, false);
    const fake = await agentRow(e.body.agentId);
    assert.equal(fake.status, "quarantined");
    assert.ok(fake.approval_pending_at);
    assert.equal(fake.general_device_id, null, "wartender Agent wird nicht verknüpft");
    assert.equal(fake.pending_device_id, device);
    assert.equal(fake.pending_match, "machine_guid");
    // SNMP-Ziel, das (warum auch immer) diesem Agenten zugeordnet ist: Community bleibt geheim.
    await q(`INSERT INTO rmm_snmp_targets (customer_id, general_device_id, poller_agent_id, host, community_enc) VALUES ($1, $2, $3, '10.0.0.9', $4)`,
      [c, device, fake.id, encryptField("community-geheim", snmpAad(c))]);

    const hb = await (await call("POST", "/api/agent/v1/heartbeat", e.body.credential, { agentVersion: "2.6.0", serviceMode: true })).json();
    await sleep(300);
    assert.equal(hb.quarantined, true);
    assert.equal(hb.pendingApproval, true);
    assert.deepEqual(hb.watch.snmp, []);
    assert.equal(JSON.stringify(hb).includes("community-geheim"), false);
    assert.equal((await agentRow(fake.id)).onboarded_at, null, "kein Onboarding vor der Freigabe");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1`, [fake.id])).rows[0].n, 0);
    const polled = await (await call("GET", "/api/agent/v1/commands", e.body.credential)).json();
    assert.deepEqual(polled.commands, []);
    const sec = await call("POST", "/api/agent/v1/secrets", e.body.credential, { kind: "laps", items: [{ label: "Admin", secret: "x" }] });
    assert.equal(sec.status, 403);

    // Pendingliste zeigt Hardware- und Netzdaten
    const pending = await enrollGuard.pendingList(db.pool, { customerId: c });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].device_name, "Chef-PC");

    // Freigabe: verknüpft über MachineGuid, danach Onboarding mit Geheimnis
    const out = await enrollGuard.approveAgents(db.pool, [fake.id], { actor: "tester", logAudit: async (_d, x) => audit.push(x) });
    assert.equal(out.approved.length, 1);
    assert.equal(out.approved[0].linked, device);
    const approved = await agentRow(fake.id);
    assert.equal(approved.status, "active");
    assert.equal(approved.general_device_id, device);
    assert.equal(approved.approved_by, "tester");
    await call("POST", "/api/agent/v1/heartbeat", e.body.credential, { agentVersion: "2.6.0", serviceMode: true });
    await sleep(400);
    const after = await (await call("GET", "/api/agent/v1/commands", e.body.credential)).json();
    const run = after.commands.find((x) => x.type === "RUN_SCRIPT");
    assert.ok(run, "nach der Freigabe läuft das Onboarding");
    assert.deepEqual(run.secrets, { Kennwort: "Geheim-XYZ" });
  });

  test("Neuinstallation über ein Profil mit Freigabe übernimmt eine stille Identität erst nach Freigabe", async () => {
    const c = await customer("Reinst");
    const old = await profile(c);
    const first = await enroll(old.token, { hostname: "RE-1", machineGuid: "RE-G1", smbiosUuid: "RE-U1" });
    await q(`UPDATE rmm_agents SET last_seen_at = now() - interval '3 days', onboarded_at = now() WHERE id = $1`, [first.body.agentId]);
    const strict = await profile(c, { autoApprove: false });
    const again = await enroll(strict.token, { hostname: "RE-1", machineGuid: "RE-G1", smbiosUuid: "RE-U1" });
    assert.equal(again.body.agentId, first.body.agentId);
    assert.equal(again.body.pendingApproval, true);
    const row = await agentRow(first.body.agentId);
    assert.equal(row.status, "quarantined");
    assert.ok(row.approval_pending_at);
  });

  test("Token geleakt: Zugang gesperrt, seither registrierte Agenten zurück in die Freigabe", async () => {
    const c = await customer("Leak2");
    const p = await profile(c);
    const early = await enroll(p.token, { hostname: "L2-A", machineGuid: "L2-GA", smbiosUuid: "L2-UA" });
    await q(`UPDATE rmm_agents SET enrolled_at = now() - interval '10 days' WHERE id = $1`, [early.body.agentId]);
    const late = await enroll(p.token, { hostname: "L2-B", machineGuid: "L2-GB", smbiosUuid: "L2-UB" });
    const lateAgent = await agentRow(late.body.agentId);
    const cmd = await commandQueue.enqueue(db.pool, { agent: { ...lateAgent, service_mode: true, agent_version: "2.6.0" }, type: "RUN_INVENTORY", params: {}, createdBy: "t" });
    assert.equal(cmd.error, undefined);
    const since = new Date(Date.now() - 86400000);
    const preview = await enrollGuard.quarantineLeaked(db.pool, p.id, { since, dryRun: true });
    assert.deepEqual(preview.agents.map((a) => a.hostname), ["L2-B"]);
    const out = await enrollGuard.quarantineLeaked(db.pool, p.id, { since });
    assert.equal(out.agents.length, 1);
    assert.equal(out.cancelledCommands, 1);
    assert.equal((await agentRow(late.body.agentId)).status, "quarantined");
    assert.ok((await agentRow(late.body.agentId)).approval_pending_at);
    assert.equal((await agentRow(early.body.agentId)).status, "active");
    const blocked = await enroll(p.token, { hostname: "L2-C", machineGuid: "L2-GC", smbiosUuid: "L2-UC" });
    assert.equal(blocked.status, 401);
    const stats = await enrollGuard.profileStats(db.pool, [p.id]);
    assert.equal(stats.get(p.id).pending, 1);
  });

  test("Rollout: 130 Registrierungen in einer Minute mit einem Token laufen nicht in 429 (Szenario 5)", async () => {
    const bogus = agentApi.newToken();
    const codes = [];
    for (let i = 0; i < 130; i++) codes.push((await call("POST", "/api/agent/v1/enroll", bogus, { hostname: "x", machineGuid: `R-${i}` })).status);
    assert.equal(codes.filter((s) => s === 429).length, 0);
    assert.ok(codes.every((s) => s === 401));
  });

  // --- P1-2 -----------------------------------------------------------------------------------

  test("Notaus „alles“ stoppt Skripte, lässt PROCESS_KILL durch (Szenario 15)", async () => {
    const c = await customer("Amok");
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"scriptsEnabled":true}')`, [c]);
    const a = await activeAgent(c);
    const script = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: { command: "Get-Date" }, createdBy: "t" });
    assert.equal(script.error, undefined);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', 'customer', $1, false)`, [c]);
    try {
      let hb = await (await call("POST", "/api/agent/v1/heartbeat", a.token, { agentVersion: "2.6.0", serviceMode: true })).json();
      assert.equal(hb.commandsHalted, true);
      assert.equal(hb.quarantined, true, "ohne wartenden Kill-Befehl pollt der Agent nicht");
      const kill = await commandQueue.enqueue(db.pool, { agent: a, type: "PROCESS_KILL", params: { pid: 4242, tree: true }, createdBy: "t" });
      assert.equal(kill.error, undefined);
      hb = await (await call("POST", "/api/agent/v1/heartbeat", a.token, { agentVersion: "2.6.0", serviceMode: true })).json();
      assert.equal(hb.quarantined, false, "mit wartendem PROCESS_KILL fragt der Agent ab");
      assert.equal(hb.commandsHalted, true);
      const polled = await (await call("GET", "/api/agent/v1/commands", a.token)).json();
      assert.deepEqual(polled.commands.map((x) => x.type), ["PROCESS_KILL"]);
      assert.equal((await q(`SELECT status FROM rmm_commands WHERE id = $1`, [script.id])).rows[0].status, "queued", "das Skript bleibt liegen");
    } finally {
      await q(`DELETE FROM rmm_feature_flags WHERE flag = 'agent_commands' AND scope = 'customer' AND scope_id = $1`, [c]);
    }
    const resumed = await (await call("GET", "/api/agent/v1/commands", a.token)).json();
    assert.ok(resumed.commands.some((x) => x.id === script.id), "nach dem Zurücklegen geht das Skript raus");
  });

  test("Notaus-Stufe „nur Skripte“: Automatik wird nicht angelegt, Skripte bleiben liegen, Werkzeuge gehen", async () => {
    const c = await customer("Stufe");
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"scriptsEnabled":true}')`, [c]);
    const a = await activeAgent(c);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('automation_commands', 'customer', $1, false)`, [c]);
    const job = await commandQueue.enqueue(db.pool, { agent: a, type: "SERVICE_LIST", params: {}, createdBy: "Job", source: "job" });
    assert.match(job.error || "", /Automatik ist angehalten/);
    const script = await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_POWERSHELL", params: { command: "Get-Date" }, createdBy: "t" });
    const tool = await commandQueue.enqueue(db.pool, { agent: a, type: "SERVICE_LIST", params: {}, createdBy: "t" });
    const hb = await (await call("POST", "/api/agent/v1/heartbeat", a.token, { agentVersion: "2.6.0", serviceMode: true })).json();
    assert.equal(hb.quarantined, false);
    assert.equal(hb.scriptsHalted, true);
    const polled = await (await call("GET", "/api/agent/v1/commands", a.token)).json();
    assert.deepEqual(polled.commands.map((x) => x.id), [tool.id]);
    assert.equal((await q(`SELECT status FROM rmm_commands WHERE id = $1`, [script.id])).rows[0].status, "queued");
  });

  test("Massen-Neustart: Bestätigung mit Zahl, Server nur mit Haken und Recht, Vorlauf (Szenario 18)", async () => {
    const c = await customer("Reboot");
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('reboot_command', 'customer', $1, true)`, [c]);
    const w1 = await activeAgent(c);
    await activeAgent(c);
    const srv = await activeAgent(c, { os: "Windows Server 2022 Standard" });
    perms = new Set(["rmm.jobs.edit", "rmm.command.reboot"]);
    const body = { type: "REBOOT", params: {}, target: { customerId: c }, customerId: c };

    let r = await ui("/api/rmm/mass-action", body);
    assert.equal(r.status, 409);
    let d = await r.json();
    assert.equal(d.code, "power-confirm");
    assert.equal(d.total, 2, "Server ohne Haken ausgelassen");
    assert.equal(d.skippedServers, 1);
    assert.equal(d.delayMinutes, 5);

    r = await ui("/api/rmm/mass-action", { ...body, confirm: true, confirmCount: 3 });
    assert.equal(r.status, 409, "falsche Zahl → keine Ausführung");
    r = await ui("/api/rmm/mass-action", { ...body, includeServers: true, confirmCount: 3 });
    assert.equal(r.status, 403, "Server nur mit rmm.mass.unlimited");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE customer_id = $1`, [c])).rows[0].n, 0);

    r = await ui("/api/rmm/mass-action", { ...body, confirmCount: 2 });
    assert.equal(r.status, 200);
    d = await r.json();
    assert.equal(d.skippedServers, 1);
    const cmds = (await q(`SELECT agent_id, not_before, status FROM rmm_commands WHERE customer_id = $1`, [c])).rows;
    assert.equal(cmds.length, 2);
    assert.ok(!cmds.some((x) => x.agent_id === srv.id));
    assert.ok(cmds.every((x) => new Date(x.not_before) > new Date(Date.now() + 4 * 60000)), "5 min Vorlauf");
    const polled = await (await call("GET", "/api/agent/v1/commands", w1.token)).json();
    assert.equal(polled.commands.length, 0, "vor dem Vorlauf wird nicht zugestellt");
    const cancelled = await jobEngine.cancelRun(db.pool, d.runId, { actor: "tester" });
    assert.equal(cancelled.error, undefined);
    assert.ok((await q(`SELECT status FROM rmm_commands WHERE customer_id = $1`, [c])).rows.every((x) => x.status === "cancelled"));
  });

  test("Massen-Neustart über Grenze → 409; Bremse je Kunde zählt auch erledigte der letzten 30 min", async () => {
    const c = await customer("Viele");
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('reboot_command', 'customer', $1, true)`, [c]);
    const agents = [];
    for (let i = 0; i < 25; i++) agents.push(await activeAgent(c));
    const body = { type: "REBOOT", params: {}, target: { customerId: c }, customerId: c, delayMinutes: 0 };

    perms = new Set(["rmm.jobs.edit", "rmm.command.reboot"]);
    let r = await ui("/api/rmm/mass-action", { ...body, confirmCount: 25 });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, "power-brake");

    // 101 Ziele ohne Recht: Obergrenze
    const big = await customer("Gross");
    const ids = [];
    for (let i = 0; i < 101; i++) ids.push((await activeAgent(big)).id);
    r = await ui("/api/rmm/mass-action", { type: "REBOOT", params: {}, target: { agentIds: ids }, confirmCount: 101 });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, "power-limit");

    // Mit rmm.mass.unlimited und eingetippter Zahl: Bremse für diesen Lauf aufgehoben
    perms = new Set(["rmm.jobs.edit", "rmm.command.reboot", "rmm.mass.unlimited"]);
    r = await ui("/api/rmm/mass-action", body);
    const d = await r.json();
    assert.equal(r.status, 409);
    assert.equal(d.overrideBrake, true);
    r = await ui("/api/rmm/mass-action", { ...body, confirmCount: 25 });
    assert.equal(r.status, 200);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE customer_id = $1 AND type = 'REBOOT'`, [c])).rows[0].n, 25);

    // Erledigt zählt weiter: 30 min lang kein weiterer Neustart für diesen Kunden
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE customer_id = $1`, [c]);
    const one = await commandQueue.enqueue(db.pool, { agent: agents[0], type: "REBOOT", params: {}, createdBy: "t" });
    assert.match(one.error || "", /Zu viele Neustarts für diesen Kunden/);
    await q(`UPDATE rmm_commands SET created_at = now() - interval '31 minutes' WHERE customer_id = $1`, [c]);
    const later = await commandQueue.enqueue(db.pool, { agent: agents[0], type: "REBOOT", params: {}, createdBy: "t" });
    assert.equal(later.error, undefined, "nach 30 min ist wieder Platz");
  });
}
