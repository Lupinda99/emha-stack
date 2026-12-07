// Öffentliche API, RMM-Teil (Paket api-rmm) gegen echtes Postgres: die internen Routen
// /api/internal/rmm/api/* mit den ECHTEN Wächtern (command-guard, feature-flags, policy-store,
// command-queue.refusal, demo-customers) und den ECHTEN Oberflächen-Routen hinter dem Aufruf der
// eigenen App (createLoopback). Geprüft: Kundenbindung in SQL, Richtlinie verbietet → policy_denied,
// Notaus → policy_denied, Demo-Kunde → forbidden, Bedenkzeit → 202 held mit releaseAt und
// source 'api', Sonderalarm → not_resolvable, Quittieren mit „via api (<Name>)" im Verlauf,
// Joblauf auf einer Teilmenge, Cursor-Liste, Inventar/Richtlinie/Kundenzähler. Nur mit TEST_DB=1.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-api-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const crypto = require("crypto");
  const agentApi = require("./rmm/agent-api");
  const rmmHold = require("./lib/rmm-hold");
  const api = require("./lib/rmm-api");
  const requestContext = require("./request-context");
  const commandGuard = require("./lib/command-guard");
  const featureFlags = require("./feature-flags");
  const policyStore = require("./rmm/policy-store");
  const policies = require("./rmm/policies");
  const commandQueue = require("./rmm/command-queue");
  const commandState = require("./rmm/command-state");
  const jobEngine = require("./rmm/job-engine");
  const demoCustomers = require("./lib/demo-customers");

  const NONCE = crypto.randomBytes(24).toString("base64url");
  const ALL = new Set(["rmm.view", "rmm.software.read", "rmm.alerts.ack", "rmm.command.reboot", "rmm.command.inventory", "rmm.power.wake",
    "rmm.patch.scan", "rmm.patch.install", "rmm.script.run", "rmm.jobs.edit"]);
  const PERMS = { "b.keller": ALL };
  let db, server, base, loopback;
  const audit = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    const deps = {
      getPool: () => db.pool,
      dispatch: (args) => loopback.call(args),
      ownerPermissions: async (u) => PERMS[u] || new Set(),
      authenticate: () => ({ ok: true }), // Dienst-Token prüft service-auth-internal/lib/rmm-api.test.js
      demoAmong: (pool, ids) => demoCustomers.among(pool, ids),
      haltState: (pool, agent) => commandGuard.haltState(pool, agent),
      incidentPaused: (pool, id) => require("./lib/incidents").automationPausedFor(pool, id),
      flagEnabled: (pool, flag, ctx) => featureFlags.isEnabled(pool, flag, ctx),
      flagOffText: (flag) => featureFlags.offSentence(flag),
      effectivePolicy: (pool, agent) => policyStore.effectiveForAgent(pool, agent),
      policyAllows: (v, c, l) => policies.allows(v, c, l),
      policySettings: policies.SETTINGS,
      roleOf: (agent) => policyStore.roleOf(agent),
      refusal: (pool, agent, type, opts) => commandQueue.refusal(pool, agent, type, opts),
      commandDef: (type) => commandState.commandDef(type),
      isSpecialAlert: (kind) => require("./lib/alert-kinds").isSpecial(kind),
      resolveRefusal: (a) => require("./lib/alert-kinds").resolveRefusal(a),
      healthOf: async (pool, agent, { now }) => {
        const store = require("./lib/health-score-store");
        const rows = await store.loadAgents(pool, { agentIds: [agent.id] });
        if (!rows.length) return { inputs: null, health: null };
        const inputs = (await store.loadInputs(pool, rows, { now })).get(rows[0].id) || null;
        return { inputs, health: inputs ? require("./lib/health-score").computeScore(inputs, { now }) : null };
      },
      customerSummary: async (pool, id) => {
        const h = require("./lib/rmm-health");
        h.resetHealthCache();
        return h.summaryFor(await h.loadHealth(pool), id);
      },
      customerHealth: (pool, id) => require("./lib/health-score-store").customerHealth(pool, id),
      resolveJobTargets: (pool, job, { groupId } = {}) => jobEngine.resolveTargets(pool, groupId ? { ...job, target: { groupId } } : job, {}),
      scheduleText: (s) => require("./rmm/job-schedule").describe(s),
    };
    app.use("/api/internal/rmm/api", express.json(), api.rmmApiRouter(deps));
    app.use(express.json());
    app.use(requestContext.middleware);
    app.use(api.viaApiMiddleware(NONCE));
    const user = (req) => req.get("x-authentik-username") || "";
    const has = (req, p) => (PERMS[user(req)] || new Set()).has(p);
    const routeDeps = {
      pool: db.pool, express,
      logAudit: async (_db, entry) => { audit.push({ ...entry, via: requestContext.current().via || "" }); },
      currentUser: user,
      hasPermission: has,
      requirePermission: (req, res, p) => (has(req, p) ? true : (res.status(403).json({ error: "Dafür fehlt das Recht.", permission: p }), false)),
      isAdminReq: () => false,
      commandSource: api.commandSource,
    };
    agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"), logAudit: routeDeps.logAudit,
      syncSuggestions: require("./sync-suggestions"), commandState, metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    require("./rmm/scripts-routes").register(app, routeDeps);
    require("./rmm/jobs-routes").register(app, routeDeps);
    require("./rmm/rmm-routes").register(app, routeDeps);
    require("./rmm/patch-routes").register(app, routeDeps);
    rmmHold.configure({ logAudit: routeDeps.logAudit, pool: db.pool, notify: async () => ({ ok: true }) });
    loopback = api.createLoopback(app, { secret: "x", nonce: NONCE });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    loopback.close();
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const call = async (method, path, body, actor = "b.keller") => {
    const r = await fetch(`${base}/api/internal/rmm/api${path}`, {
      method, headers: { "content-type": "application/json", "x-api-actor": actor, "x-api-key-name": encodeURIComponent("Monitoring") },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  let seq = 0;
  async function customer(name, { central = true, hold = false } = {}) {
    seq += 1;
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ($1, $2) RETURNING id`, [name, central ? `c-${seq}-${Date.now()}` : null])).rows[0];
    if (hold) await q(`INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, 'test')`, [c.id]);
    return (await q(`SELECT id, central_id FROM customers WHERE id = $1`, [c.id])).rows[0];
  }
  async function agent(customerId, { device = true, role = "windows-workstation" } = {}) {
    seq += 1;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, $2, $3)`, [customerId, `p${seq}`, agentApi.sha256(token)]);
    const r = await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: `API-${seq}`, machineGuid: `guid-api-${seq}`, smbiosUuid: `uuid-api-${seq}` }),
    });
    const e = await r.json();
    let deviceId = null;
    if (device) deviceId = (await q(`INSERT INTO general_devices (customer_id, name, serial, ip_adresse, passwort) VALUES ($1, $2, 'SN-API', '192.0.2.9', 'enc:geheim') RETURNING id`, [customerId, `API-${seq}`])).rows[0].id;
    return (await q(
      `UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL, service_mode = true, agent_version = '2.9.0', role = $2,
              general_device_id = $3, last_seen_at = now(), last_heartbeat_at = now()
        WHERE id = $1 RETURNING *`, [e.agentId, role, deviceId])).rows[0];
  }
  async function scriptVersion(name) {
    const s = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ($1, 'powershell') RETURNING id`, [name])).rows[0].id;
    await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256) VALUES ($1, 1, 'exit 0', $2)`, [s, "a".repeat(64)]);
    return s;
  }

  let custA, agA;
  test("Inventar, Richtlinie und Kundenzähler laufen gegen das echte Schema — ohne Zugangsdaten", async () => {
    custA = await customer("Musterbau GmbH");
    agA = await agent(custA.id);
    await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, mem_percent, disks, pending_reboot, bitlocker)
             VALUES ($1, $2, now(), 12, 40, '[{"drive":"C:","freeGb":20,"totalGb":200}]', true, 'geheim-bitlocker')`, [agA.general_device_id, agA.id]);
    const inv = await call("GET", `/devices/g${agA.general_device_id}/inventory`);
    assert.equal(inv.status, 200, JSON.stringify(inv.body));
    assert.equal(inv.body.data.key, `g${agA.general_device_id}`);
    assert.equal(inv.body.data.customer.centralId, custA.central_id);
    assert.equal(inv.body.data.agent.online, true);
    assert.equal(inv.body.data.metrics.disks[0].freePercent, 10);
    assert.equal(JSON.stringify(inv.body).includes("enc:geheim"), false);
    assert.equal(JSON.stringify(inv.body).includes("geheim-bitlocker"), false);
    const sw = await call("GET", `/devices/a${agA.id}/software`);
    assert.equal(sw.status, 200);
    const pol = await call("GET", `/devices/g${agA.general_device_id}/policy`);
    assert.equal(pol.status, 200);
    assert.equal(pol.body.data.settings.patchMode.source.scope, "default");
    const cust = await call("GET", `/customers/${custA.central_id}/rmm`);
    assert.equal(cust.status, 200, JSON.stringify(cust.body));
    assert.equal(cust.body.data.devices.withAgent, 1);
  });

  test("Kunde nicht im Kundenstamm, im Papierkorb oder inaktiv → 404 (lesen und handeln)", async () => {
    const loose = await customer("Ohne Kundenstamm", { central: false });
    const ag = await agent(loose.id);
    assert.equal((await call("GET", `/devices/g${ag.general_device_id}/inventory`)).status, 404);
    assert.equal((await call("POST", `/devices/a${ag.id}/actions`, { type: "patch_scan" })).status, 404);
    const trashed = await customer("Papierkorb GmbH");
    const ag2 = await agent(trashed.id);
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [trashed.id]);
    assert.equal((await call("GET", `/devices/a${ag2.id}/inventory`)).status, 404);
    const inactive = await customer("Inaktiv GmbH");
    const ag3 = await agent(inactive.id);
    await q(`UPDATE customers SET active = false WHERE id = $1`, [inactive.id]);
    assert.equal((await call("GET", `/devices/a${ag3.id}/policy`)).status, 404);
    assert.equal((await call("GET", `/customers/${inactive.central_id}/rmm`)).status, 404);
  });

  test("Updates suchen über die Route der Oberfläche: source 'api', „via api (Monitoring)“ im Verlauf", async () => {
    const r = await call("POST", `/devices/g${agA.general_device_id}/actions`, { type: "patch_scan" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const c = (await q(`SELECT type, source, created_by, status FROM rmm_commands WHERE id = $1`, [r.body.data.commandId])).rows[0];
    assert.deepEqual(c, { type: "PATCH_SCAN", source: "api", created_by: "b.keller", status: "queued" });
    const entry = audit.find((a) => a.action === "command-created" && a.agentId === agA.id);
    assert.ok(entry);
    assert.equal(entry.via, "via api (Monitoring)");
    const one = await call("GET", `/commands/${r.body.data.commandId}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.data.status, "queued");
  });

  test("Richtlinie verbietet → 403 policy_denied mit Grund, kein Befehl", async () => {
    await q(`INSERT INTO rmm_policies (scope, general_device_id, settings) VALUES ('device', $1, '{"patchMode":"off"}')`, [agA.general_device_id]);
    const before = (await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1`, [agA.id])).rows[0].n;
    const r = await call("POST", `/devices/g${agA.general_device_id}/actions`, { type: "patch_scan" });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "policy_denied");
    assert.equal(r.body.error.policy, "patchMode");
    assert.match(r.body.error.message, /Richtlinie/);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1`, [agA.id])).rows[0].n, before);
    const pol = await call("GET", `/devices/g${agA.general_device_id}/policy`);
    assert.equal(pol.body.data.settings.patchMode.value, "off");
    assert.equal(pol.body.data.settings.patchMode.source.scope, "device");
    await q(`DELETE FROM rmm_policies WHERE general_device_id = $1`, [agA.general_device_id]);
  });

  test("Notaus „alles anhalten“ beim Kunden → policy_denied", async () => {
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', 'customer', $1, false)`, [custA.id]);
    const r = await call("POST", `/devices/a${agA.id}/actions`, { type: "patch_scan" });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "policy_denied");
    assert.match(r.body.error.message, /Notaus/);
    await q(`DELETE FROM rmm_feature_flags WHERE flag = 'agent_commands' AND scope_id = $1`, [custA.id]);
  });

  test("Bedenkzeit: neue Skriptversion beim Kunden mit Bedenkzeit → 202 held mit releaseAt, Befehl 'held' mit source 'api'", async () => {
    const c = await customer("Halte GmbH", { hold: true });
    const ag = await agent(c.id);
    const sid = await scriptVersion("Neu für Halte");
    const list = await call("GET", "/scripts");
    assert.ok(list.body.data.some((s) => s.id === sid && s.version === 1));
    assert.equal(JSON.stringify(list.body).includes("exit 0"), false);
    const r = await call("POST", `/devices/a${ag.id}/scripts/${sid}/run`, { params: {} });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal(r.body.data.status, "held");
    assert.ok(r.body.data.releaseAt && new Date(r.body.data.releaseAt) > new Date());
    assert.match(r.body.data.releaseAt, /Z$/);
    const cmd = (await q(`SELECT status, source FROM rmm_commands WHERE id = $1`, [r.body.data.commandId])).rows[0];
    assert.deepEqual(cmd, { status: "held", source: "api" });
    const one = await call("GET", `/commands/${r.body.data.commandId}`);
    assert.equal(one.body.data.status, "held");
    assert.ok(one.body.data.releaseAt);
  });

  test("Demo-Kunde: lesen ja, Aktion forbidden", async () => {
    const c = await customer("Demo GmbH");
    const ag = await agent(c.id);
    await q(`INSERT INTO audit_log (customer_id, entity_type, action, actor) VALUES ($1, 'rmm_demo', 'seeded', 'seed-demo')`, [c.id]);
    assert.equal((await call("GET", `/devices/a${ag.id}/inventory`)).status, 200);
    const r = await call("POST", `/devices/a${ag.id}/actions`, { type: "patch_scan" });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "forbidden");
  });

  test("Alarme: Cursor-Liste, Quittieren über die Oberfläche (Verlauf via api), Sonderalarm nicht auflösbar", async () => {
    const dev = agA.general_device_id;
    const ids = [];
    for (let i = 0; i < 3; i++) {
      ids.push((await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, opened_at)
                         VALUES ($1, $2, 'API-1', $3, 'warning', now() - ($4 || ' minutes')::interval) RETURNING id`, [custA.id, dev, `Alarm ${i}`, String(i)])).rows[0].id);
    }
    const special = (await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, kind) VALUES ($1, $2, 'API-1', 'Vorfall', 'critical', 'incident') RETURNING id`, [custA.id, dev])).rows[0].id;
    const p1 = await call("GET", `/alerts?limit=2&customer=${custA.central_id}`);
    assert.equal(p1.status, 200, JSON.stringify(p1.body));
    assert.equal(p1.body.data.length, 2);
    assert.ok(p1.body.nextCursor);
    const p2 = await call("GET", `/alerts?limit=2&customer=${custA.central_id}&cursor=${p1.body.nextCursor}`);
    const seen = [...p1.body.data, ...p2.body.data].map((a) => a.id);
    assert.equal(new Set(seen).size, seen.length, "keine Doppelten über die Seiten");
    assert.deepEqual([...seen].sort((a, b) => a - b), [...ids, special].sort((a, b) => a - b));
    const crit = await call("GET", `/alerts?severity=critical&customer=${custA.central_id}`);
    assert.deepEqual(crit.body.data.map((a) => a.id), [special]);
    const ack = await call("POST", `/alerts/${ids[0]}/ack`, { note: "schaue ich mir an" });
    assert.equal(ack.status, 200, JSON.stringify(ack.body));
    assert.equal(ack.body.data.status, "acknowledged");
    assert.equal(ack.body.data.acknowledgedBy, "b.keller");
    assert.ok(audit.some((a) => a.action === "alert-acknowledged" && a.via === "via api (Monitoring)"));
    const res = await call("POST", `/alerts/${special}/resolve`, {});
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, "not_resolvable");
    const again = await call("POST", `/alerts/${ids[0]}/ack`, {});
    assert.equal(again.status, 409, "zweimal quittieren geht nicht");
    const resolved = await call("POST", `/alerts/${ids[1]}/resolve`, {});
    assert.equal(resolved.body.data.status, "resolved");
    const done = await call("GET", `/alerts?status=resolved&customer=${custA.central_id}`);
    assert.deepEqual(done.body.data.map((a) => a.id), [ids[1]]);
  });

  test("Joblauf: nur die gewählte Teilmenge, Befehle mit source 'job', Lauf je Gerät abrufbar", async () => {
    const c = await customer("Job GmbH");
    const a1 = await agent(c.id);
    const a2 = await agent(c.id);
    const job = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target) VALUES ($1, 'Inventar', '[{"type":"RUN_INVENTORY","params":{}}]', $2) RETURNING id`,
      [c.id, JSON.stringify({ customerId: c.id })])).rows[0].id;
    const jobs = await call("GET", "/jobs");
    assert.ok(jobs.body.data.some((j) => j.id === job && j.steps[0].type === "RUN_INVENTORY"));
    const bad = await call("POST", `/jobs/${job}/run`, { deviceIds: [`a${agA.id}`] });
    assert.equal(bad.status, 400, "Gerät eines anderen Kunden gehört nicht zum Ziel");
    const r = await call("POST", `/jobs/${job}/run`, { deviceIds: [`g${a2.general_device_id}`] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cmds = (await q(`SELECT agent_id, source FROM rmm_commands WHERE job_run_id = $1`, [r.body.data.runId])).rows;
    assert.deepEqual(cmds, [{ agent_id: a2.id, source: "job" }]);
    const run = await call("GET", `/jobs/runs/${r.body.data.runId}`);
    assert.equal(run.status, 200);
    assert.deepEqual(run.body.data.targets.map((t) => t.device.key), [`g${a2.general_device_id}`]);
    assert.ok(a1);
    const detail = await call("GET", `/jobs/${job}`);
    assert.equal(detail.body.data.runs[0].id, r.body.data.runId);
  });
}
