// DB-Tests für Skripte, Jobs und Automatik (Agent-Ausbau 2026-09-23, Masterplan Kap. 71, 87–89, 93).
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("jobs-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const commandQueue = require("./rmm/command-queue");
  const jobEngine = require("./rmm/job-engine");
  const scripts = require("./rmm/scripts");
  const rmmMonitor = require("./rmm/rmm-monitor");
  let db, server, base;
  const audit = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    const channels = agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"),
      logAudit: async (_db, e) => { audit.push(e); },
      syncSuggestions: require("./sync-suggestions"), commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    // Browserseite ohne SSO: ein fester Benutzer mit allen Rechten (die Rechteprüfung selbst testet
    // permissions.test.js).
    app.use(express.json());
    const sso = {
      pool: db.pool, express, logAudit: async (_db, e) => { audit.push(e); },
      requirePermission: () => true, hasPermission: () => true, currentUser: () => "tester@example.com",
      requireAgent: channels.requireAgent,
    };
    require("./rmm/terminal-routes").register(app, sso);
    require("./files-routes").register(app, { ...sso, uploadDir: require("os").tmpdir() });
    require("./rmm/agent-releases").register(app, { ...sso, uploadDir: require("os").tmpdir(), multer: require("multer") });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const call = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  let seq = 0;
  // Ein registrierter, aktiver Agent im Dienstmodus, Version 2.1.0, mit verknüpftem Gerät.
  async function setup(name, { scripts: allowScripts = true } = {}) {
    seq += 1;
    const c = (await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    await db.pool.query(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, $2, $3)`, [c, `PC-${seq}`, `G-${seq}`]);
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(token)]);
    const r = await call("POST", "/api/agent/v1/enroll", token, { hostname: `PC-${seq}`, machineGuid: `G-${seq}`, smbiosUuid: `U-${seq}` });
    const enrolled = await r.json();
    await call("POST", "/api/agent/v1/heartbeat", enrolled.credential, { agentVersion: "2.2.0", serviceMode: true });
    // Seit 2026-09-28 erlaubt die Vorgabe-Stufe Skripte — „aus" muss ausdrücklich gesetzt werden.
    await db.pool.query(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`,
      [c, JSON.stringify({ scriptsEnabled: Boolean(allowScripts) })]);
    const agent = (await db.pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [enrolled.agentId])).rows[0];
    return { customerId: c, agent, credential: enrolled.credential };
  }

  async function script(customerId, body, parameters = []) {
    const v = scripts.validateVersionInput({ language: "powershell", body, parameters });
    const s = (await db.pool.query(
      `INSERT INTO rmm_scripts (customer_id, name, language) VALUES ($1, 'Test', 'powershell') RETURNING id`, [customerId])).rows[0];
    return (await db.pool.query(
      `INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters) VALUES ($1, 1, $2, $3, $4) RETURNING *`,
      [s.id, v.body, v.sha256, JSON.stringify(v.parameters)])).rows[0];
  }

  test("Skriptversionen sind unveränderlich (Trigger)", async () => {
    const { customerId } = await setup("S1");
    const v = await script(customerId, "Write-Output 1");
    await assert.rejects(db.pool.query(`UPDATE rmm_script_versions SET body = 'boese' WHERE id = $1`, [v.id]), /unveränderlich/);
  });

  test("Richtlinie aus: RUN_SCRIPT wird gar nicht erst eingereiht", async () => {
    const { customerId, agent } = await setup("S2", { scripts: false });
    const v = await script(customerId, "Write-Output 1");
    const out = await commandQueue.enqueue(db.pool, { agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, createdBy: "t" });
    assert.match(out.error, /Richtlinie/);
  });

  // Tiefe-Runde R2: letzte Sperre in enqueue — gleich, ob Job, Behebung oder Prüfskript.
  test("Kundeneigenes Skript auf dem Gerät eines anderen Kunden wird nicht eingereiht", async () => {
    const owner = await setup("S2a");
    const other = await setup("S2b");
    const v = await script(owner.customerId, "Write-Output 1");
    const out = await commandQueue.enqueue(db.pool, { agent: other.agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, scriptVersionId: v.id, createdBy: "t" });
    assert.match(out.error || "", /Kundeneigenes Skript passt nicht/);
    const own = await commandQueue.enqueue(db.pool, { agent: owner.agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, scriptVersionId: v.id, createdBy: "t" });
    assert.equal(own.error, undefined);
  });

  test("Geheimer Parameter: verschlüsselt gespeichert, nur in der Zustellung, nach Abschluss gelöscht", async () => {
    const { customerId, agent, credential } = await setup("S3");
    const v = await script(customerId, "Write-Output $Kennwort", [{ name: "Kennwort", type: "secret" }, { name: "Ziel", type: "string" }]);
    const a = scripts.validateArgs(v.parameters, { Kennwort: "Sommer2026!", Ziel: "srv01" });
    const out = await commandQueue.enqueue(db.pool, {
      agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256, args: a.values }, secrets: a.secrets,
      scriptVersionId: v.id, createdBy: "t", logAudit: async (_d, e) => audit.push(e),
    });
    assert.equal(out.error, undefined);
    const row = (await db.pool.query(`SELECT params, secret_params FROM rmm_commands WHERE id = $1`, [out.id])).rows[0];
    assert.equal(JSON.stringify(row.params).includes("Sommer2026"), false);
    assert.ok(row.secret_params.length > 20);
    assert.equal(row.secret_params.includes("Sommer2026"), false);
    assert.equal(JSON.stringify(audit.at(-1)).includes("Sommer2026"), false);

    const polled = await (await call("GET", "/api/agent/v1/commands", credential)).json();
    const cmd = polled.commands.find((c) => c.id === out.id);
    assert.equal(cmd.script.body, v.body);
    assert.equal(cmd.script.sha256, v.sha256);
    assert.deepEqual(cmd.secrets, { Kennwort: "Sommer2026!" });
    assert.deepEqual(cmd.params.args, { Ziel: "srv01" });

    await call("POST", `/api/agent/v1/commands/${out.id}/result`, credential, { resultId: "r1", status: "success", exitCode: 0, output: "ok" });
    const after = (await db.pool.query(`SELECT secret_params FROM rmm_commands WHERE id = $1`, [out.id])).rows[0];
    assert.equal(after.secret_params, "");
  });

  test("Job: Schritte laufen nacheinander, ein Fehler ohne continueOnError beendet das Gerät", async () => {
    const { customerId, agent, credential } = await setup("J1");
    const job = {
      id: null, customer_id: customerId, name: "Wartung", window_minutes: 60, secret_args: "",
      steps: [{ type: "RUN_POWERSHELL", params: { command: "Write-Output 1" } }, { type: "RUN_METRICS", params: {} }, { type: "RUN_INVENTORY", params: {} }],
      target: { agentIds: [agent.id] },
    };
    const { run, targets } = await jobEngine.startRun(db.pool, job, { trigger: "manual", startedBy: "t" });
    assert.equal(targets, 1);
    let t = (await db.pool.query(`SELECT * FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    assert.equal(t.status, "running");
    assert.equal(t.step_index, 0);

    // Schritt 1 fertig → Schritt 2 wird eingereicht (über den Hook in der Ergebnisroute).
    await call("GET", "/api/agent/v1/commands", credential);
    await call("POST", `/api/agent/v1/commands/${t.command_id}/result`, credential, { resultId: "j1", status: "success", exitCode: 0 });
    t = (await db.pool.query(`SELECT * FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    assert.equal(t.step_index, 1);
    assert.equal(t.status, "running");

    // Schritt 2 scheitert → Schluss für dieses Gerät, Schritt 3 kommt nie.
    await call("GET", "/api/agent/v1/commands", credential);
    await call("POST", `/api/agent/v1/commands/${t.command_id}/result`, credential, { resultId: "j2", status: "failed", exitCode: 1 });
    t = (await db.pool.query(`SELECT * FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    assert.equal(t.status, "failed");
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_commands WHERE job_run_id = $1`, [run.id])).rows[0].n, 2);
    assert.ok((await db.pool.query(`SELECT finished_at FROM rmm_job_runs WHERE id = $1`, [run.id])).rows[0].finished_at);
  });

  test("Job: Gerät außerhalb des Kunden wird nie Ziel, abgelaufene Läufe schließt tick()", async () => {
    const a = await setup("J2a");
    const b = await setup("J2b");
    const job = {
      id: null, customer_id: a.customerId, name: "Fremd", window_minutes: 5, secret_args: "",
      steps: [{ type: "RUN_METRICS", params: {} }], target: { agentIds: [a.agent.id, b.agent.id] },
    };
    const { run, targets } = await jobEngine.startRun(db.pool, job, {});
    assert.equal(targets, 1);
    await db.pool.query(`UPDATE rmm_job_runs SET expires_at = now() - interval '1 minute' WHERE id = $1`, [run.id]);
    await jobEngine.tick(db.pool, {});
    const t = (await db.pool.query(`SELECT status FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    assert.equal(t.status, "expired");
  });

  test("Job per Zeitplan: fälliger Job startet einmal und bekommt den nächsten Termin", async () => {
    const { customerId, agent } = await setup("J3");
    const { rows } = await db.pool.query(
      `INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, next_run_at)
       VALUES ($1, 'Nachts', $2, $3, '{"kind":"daily","time":"03:00"}', now() - interval '1 minute') RETURNING id`,
      [customerId, JSON.stringify([{ type: "RUN_METRICS", params: {} }]), JSON.stringify({ agentIds: [agent.id] })]);
    const r = await jobEngine.tick(db.pool, {});
    assert.equal(r.started, 1);
    const job = (await db.pool.query(`SELECT next_run_at, last_run_at FROM rmm_jobs WHERE id = $1`, [rows[0].id])).rows[0];
    assert.ok(new Date(job.next_run_at) > new Date());
    assert.ok(job.last_run_at);
    assert.equal((await jobEngine.tick(db.pool, {})).started, 0);
  });

  test("Onboarding: der erste Heartbeat im Dienstmodus startet Onboarding-Jobs genau einmal", async () => {
    const c = (await db.pool.query(`INSERT INTO customers (name) VALUES ('OB') RETURNING id`)).rows[0].id;
    await db.pool.query(
      `INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule) VALUES ($1, 'Onboarding', $2, '{"customerId":1}', '{"kind":"onboarding"}')`,
      [c, JSON.stringify([{ type: "RUN_INVENTORY", params: {} }])]);
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(token)]);
    const e = await (await call("POST", "/api/agent/v1/enroll", token, { hostname: "NEU", machineGuid: "G-NEU", smbiosUuid: "U-NEU" })).json();
    await call("POST", "/api/agent/v1/heartbeat", e.credential, { agentVersion: "2.1.0", serviceMode: true });
    await new Promise((r) => setTimeout(r, 300));
    await call("POST", "/api/agent/v1/heartbeat", e.credential, { agentVersion: "2.1.0", serviceMode: true });
    await new Promise((r) => setTimeout(r, 300));
    const n = (await db.pool.query(
      `SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1 AND source = 'onboarding'`, [e.agentId])).rows[0].n;
    assert.equal(n, 1);
  });

  test("Automatik: Alert öffnet → Behebung nur mit Feature Flag, dann Eskalation, wenn sie nichts bringt", async () => {
    const { customerId, agent, credential } = await setup("A1");
    const dev = agent.general_device_id;
    await db.pool.query(
      `INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, remediation)
       VALUES ($1, 'Spooler läuft', 'service_running', '{"service":"Spooler"}', 'error', 1, $2)`,
      [customerId, JSON.stringify({ type: "SERVICE_START", params: { service: "Spooler" } })]);
    await db.pool.query(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('auto_remediation', 'customer', $1, true)`, [customerId]);
    await db.pool.query(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('service_restart_command', 'customer', $1, true) ON CONFLICT DO NOTHING`, [customerId]);
    const metric = () => call("POST", "/api/agent/v1/metrics", credential, { cpuPercent: 1, watch: { services: { Spooler: "Stopped" } } });

    await metric();
    await rmmMonitor.runChecks(db.pool, {});
    const alert = (await db.pool.query(`SELECT * FROM rmm_alerts WHERE general_device_id = $1`, [dev])).rows[0];
    assert.equal(alert.status, "open");
    assert.ok(alert.remediation_command_id, "Behebung eingereiht");
    const cmd = (await db.pool.query(`SELECT type, source, params FROM rmm_commands WHERE id = $1`, [alert.remediation_command_id])).rows[0];
    assert.equal(cmd.type, "SERVICE_START");
    assert.equal(cmd.source, "automation");

    // Behebung "erfolgreich", der Dienst läuft trotzdem nicht → nach zwei weiteren Runden kritisch.
    await call("GET", "/api/agent/v1/commands", credential);
    await call("POST", `/api/agent/v1/commands/${alert.remediation_command_id}/result`, credential, { resultId: "a1", status: "success", exitCode: 0 });
    for (let i = 0; i < 3; i++) { await metric(); await rmmMonitor.runChecks(db.pool, {}); }
    const esc = (await db.pool.query(`SELECT severity, escalated_at FROM rmm_alerts WHERE id = $1`, [alert.id])).rows[0];
    assert.equal(esc.severity, "critical");
    assert.ok(esc.escalated_at);

    // Dienst läuft wieder → Alert löst sich.
    await call("POST", "/api/agent/v1/metrics", credential, { cpuPercent: 1, watch: { services: { Spooler: "Running" } } });
    await rmmMonitor.runChecks(db.pool, {});
    assert.equal((await db.pool.query(`SELECT status FROM rmm_alerts WHERE id = $1`, [alert.id])).rows[0].status, "resolved");
  });

  test("Job: doppelte Fertigmeldung reicht den nächsten Schritt nur einmal ein", async () => {
    const { customerId, agent } = await setup("J4");
    const job = {
      id: null, customer_id: customerId, name: "Doppelt", window_minutes: 60, secret_args: "",
      steps: [{ key: "aaaaaa1", type: "RUN_METRICS", params: {} }, { key: "aaaaaa2", type: "RUN_INVENTORY", params: {} }],
      target: { agentIds: [agent.id] },
    };
    const { run } = await jobEngine.startRun(db.pool, job, {});
    const t = (await db.pool.query(`SELECT * FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    await db.pool.query(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE id = $1`, [t.command_id]);
    const cmd = (await db.pool.query(`SELECT * FROM rmm_commands WHERE id = $1`, [t.command_id])).rows[0];
    await Promise.all([jobEngine.onCommandFinished(db.pool, cmd, {}), jobEngine.onCommandFinished(db.pool, cmd, {}), jobEngine.tick(db.pool, {})]);
    const n = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_commands WHERE job_run_id = $1 AND type = 'RUN_INVENTORY'`, [run.id])).rows[0].n;
    assert.equal(n, 1);
  });

  test("Job bearbeiten: geheime Werte hängen am Schritt, nicht an der Position", async () => {
    const { customerId } = await setup("J5");
    const va = await script(customerId, "Write-Output A", [{ name: "Kennwort", type: "secret", required: true }]);
    const vb = await script(customerId, "Write-Output B", [{ name: "Kennwort", type: "secret" }]);
    const lookup = async (id) => (await db.pool.query(`SELECT * FROM rmm_script_versions WHERE id = $1`, [id])).rows[0] || null;
    const cs = require("./rmm/command-state");
    const first = await jobEngine.prepareSteps([
      { type: "RUN_SCRIPT", scriptVersionId: va.id, args: { Kennwort: "A-geheim" } },
      { type: "RUN_SCRIPT", scriptVersionId: vb.id, args: {} },
    ], lookup, cs);
    assert.equal(first.error, undefined);
    const [ka, kb] = first.steps.map((s) => s.key);
    assert.deepEqual(first.secrets, { [ka]: { Kennwort: "A-geheim" } });

    // Umsortiert, B jetzt vorne, Kennwort nicht erneut eingegeben: A behält seins, B bekommt KEINS.
    const second = await jobEngine.prepareSteps([
      { key: kb, type: "RUN_SCRIPT", scriptVersionId: vb.id, args: {} },
      { key: ka, type: "RUN_SCRIPT", scriptVersionId: va.id, args: {} },
    ], lookup, cs, { existing: { steps: first.steps, secrets: first.secrets } });
    assert.equal(second.error, undefined, "Pflicht-Geheimnis darf leer bleiben, wenn es gespeichert ist");
    assert.deepEqual(second.secrets, { [ka]: { Kennwort: "A-geheim" } });

    // Schritt A zeigt jetzt auf ein ANDERES Skript: der alte Wert geht nicht mit.
    const third = await jobEngine.prepareSteps([
      { key: ka, type: "RUN_SCRIPT", scriptVersionId: vb.id, args: {} },
    ], lookup, cs, { existing: { steps: first.steps, secrets: first.secrets } });
    assert.deepEqual(third.secrets, {});
  });

  test("Patches: Scan übernehmen, im Wartungsfenster freigegebene installieren, Ergebnis verbuchen", async () => {
    const patchEngine = require("./rmm/patch-engine");
    const { customerId, agent, credential } = await setup("P1", { scripts: false });
    const U1 = "11111111-aaaa-bbbb-cccc-000000000001", U2 = "11111111-aaaa-bbbb-cccc-000000000002";
    // Richtlinie: automatisch, nur kritische, Fenster täglich ab der aktuellen Berliner Stunde, Ring 0.
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hour12: false }).format(new Date())) % 24;
    await db.pool.query(`UPDATE rmm_policies SET settings = $1 WHERE scope = 'global'`,
      [JSON.stringify({ patchMode: "auto", patchAutoApprove: "critical", patchDay: "daily", patchHour: hour, patchHours: 2, patchRing: 0 })]);
    await patchEngine.ingestScan(db.pool, agent, { pendingReboot: false, updates: [
      { id: U1, title: "Kritisch", severity: "Critical", categories: ["Security Updates"], type: 1 },
      { id: U2, title: "Optional", severity: "", categories: ["Feature Packs"], type: 1 },
    ] });
    let rows = (await db.pool.query(`SELECT update_id, status FROM rmm_device_patches WHERE agent_id = $1 ORDER BY update_id`, [agent.id])).rows;
    assert.deepEqual(rows.map((r) => r.status), ["detected", "detected"]);

    const now = new Date(Date.now() + 1000);
    const r = await patchEngine.tick(db.pool, { now });
    assert.equal(r.installs, 1);
    const cmd = (await db.pool.query(`SELECT * FROM rmm_commands WHERE agent_id = $1 AND type = 'PATCH_INSTALL'`, [agent.id])).rows[0];
    assert.deepEqual(cmd.params.updateIds, [U1]);
    assert.ok(cmd.run_limit_seconds > 3 * 3600);
    // Zweiter Lauf im selben Fenster installiert nicht noch einmal.
    assert.equal((await patchEngine.tick(db.pool, { now })).installs, 0);

    // Ergebnis: installiert, Neustart nötig.
    await call("GET", "/api/agent/v1/commands", credential);
    await call("POST", `/api/agent/v1/commands/${cmd.id}/result`, credential, {
      resultId: "p1", status: "success", exitCode: 0, output: "1 installiert",
      data: { rebootRequired: true, result: { installed: [{ id: U1, resultCode: 2 }] } },
    });
    rows = (await db.pool.query(`SELECT update_id, status FROM rmm_device_patches WHERE agent_id = $1 ORDER BY update_id`, [agent.id])).rows;
    assert.deepEqual(rows.map((x) => x.status), ["reboot_required", "detected"]);

    // Nächster Scan ohne U1 → bleibt installiert; U2 nicht mehr gemeldet → installiert.
    await patchEngine.ingestScan(db.pool, agent, { updates: [] });
    rows = (await db.pool.query(`SELECT status FROM rmm_device_patches WHERE agent_id = $1 ORDER BY update_id`, [agent.id])).rows;
    assert.deepEqual(rows.map((x) => x.status), ["reboot_required", "installed"]);
    await db.pool.query(`UPDATE rmm_policies SET settings = '{}' WHERE scope = 'global'`);
    void customerId;
  });

  const browser = (method, path, body, headers = {}) =>
    fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)) });

  test("Datei vom Gerät: Blöcke lückenlos, Prüfsumme am Ende, nur dann abholbar", async () => {
    const { customerId, agent, credential } = await setup("F1");
    await db.pool.query(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"filesAccess":"read"}')
                         ON CONFLICT (scope, COALESCE(role, ''), COALESCE(customer_id, 0), COALESCE(location_id, 0), COALESCE(general_device_id, 0))
                         DO UPDATE SET settings = rmm_policies.settings || '{"filesAccess":"read"}'`, [customerId]);
    const pull = await (await browser("POST", `/api/agents/${agent.id}/files/pull`, { path: "C:\\Temp\\a.txt" })).json();
    assert.ok(pull.transferId, JSON.stringify(pull));
    const put = (offset, buf) => fetch(`${base}/api/agent/v1/transfers/${pull.transferId}/chunk?offset=${offset}`,
      { method: "PUT", headers: { authorization: `Bearer ${credential}`, "content-type": "application/octet-stream" }, body: buf });
    assert.equal((await put(0, Buffer.from("Hallo "))).status, 200);
    assert.equal((await put(0, Buffer.from("doppelt"))).status, 409, "falscher Versatz");
    assert.equal((await put(6, Buffer.from("Welt"))).status, 200);
    // Noch nicht fertig → Browser bekommt 409.
    assert.equal((await browser("GET", `/api/transfers/${pull.transferId}/file`)).status, 409);
    const sha = require("crypto").createHash("sha256").update("Hallo Welt").digest("hex");
    const bad = await call("POST", `/api/agent/v1/transfers/${pull.transferId}/complete`, credential, { size: 10, sha256: "0".repeat(64) });
    assert.equal(bad.status, 422);
    // Nach falscher Prüfsumme ist die Übertragung gescheitert und bleibt es.
    const t = (await db.pool.query(`SELECT status FROM rmm_file_transfers WHERE id = $1`, [pull.transferId])).rows[0];
    assert.equal(t.status, "failed");
    void sha;

    // Neuer Versuch, diesmal richtig.
    const pull2 = await (await browser("POST", `/api/agents/${agent.id}/files/pull`, { path: "C:\\Temp\\a.txt" })).json();
    await fetch(`${base}/api/agent/v1/transfers/${pull2.transferId}/chunk?offset=0`,
      { method: "PUT", headers: { authorization: `Bearer ${credential}`, "content-type": "application/octet-stream" }, body: Buffer.from("Hallo Welt") });
    const ok = await call("POST", `/api/agent/v1/transfers/${pull2.transferId}/complete`, credential,
      { size: 10, sha256: require("crypto").createHash("sha256").update("Hallo Welt").digest("hex") });
    assert.equal(ok.status, 200);
    const file = await browser("GET", `/api/transfers/${pull2.transferId}/file`);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), "Hallo Welt");
    // Ein anderer Agent kommt an die Übertragung nicht heran.
    const other = await setup("F2");
    const foreign = await fetch(`${base}/api/agent/v1/transfers/${pull2.transferId}/chunk?offset=10`,
      { method: "PUT", headers: { authorization: `Bearer ${other.credential}` }, body: Buffer.from("x") });
    assert.equal(foreign.status, 404);
  });

  test("Datei aufs Gerät: nur mit filesAccess full, Agent holt sie mit Prüfsumme", async () => {
    const { customerId, agent, credential } = await setup("F3");
    const denied = await browser("POST", `/api/agents/${agent.id}/files/push?path=${encodeURIComponent("C:\\Temp\\b.txt")}`, Buffer.from("Inhalt"), { "content-type": "application/octet-stream" });
    assert.equal(denied.status, 409, "ohne Richtlinie kein Hochladen");
    await db.pool.query(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"filesAccess":"full"}')
                         ON CONFLICT (scope, COALESCE(role, ''), COALESCE(customer_id, 0), COALESCE(location_id, 0), COALESCE(general_device_id, 0))
                         DO UPDATE SET settings = rmm_policies.settings || '{"filesAccess":"full"}'`, [customerId]);
    const r = await (await browser("POST", `/api/agents/${agent.id}/files/push?path=${encodeURIComponent("C:\\Temp\\b.txt")}`, Buffer.from("Inhalt"), { "content-type": "application/octet-stream" })).json();
    assert.ok(r.transferId, JSON.stringify(r));
    const got = await fetch(`${base}/api/agent/v1/transfers/${r.transferId}/content`, { headers: { authorization: `Bearer ${credential}` } });
    assert.equal(await got.text(), "Inhalt");
    assert.equal(got.headers.get("x-content-sha256"), r.sha256);
    const cmd = (await db.pool.query(`SELECT params FROM rmm_commands WHERE id = $1`, [r.commandId])).rows[0];
    assert.equal(cmd.params.sha256, r.sha256);
  });

  test("Live-Terminal: Eingabe zum Agenten, Ausgabe zum Browser, Eingaben protokolliert", async () => {
    const { customerId, agent, credential } = await setup("T1");
    const denied = await browser("POST", `/api/agents/${agent.id}/terminal`, { shell: "powershell" });
    assert.equal(denied.status, 409, "ohne Richtlinie kein Terminal");
    await db.pool.query(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"terminalEnabled":true}')
                         ON CONFLICT (scope, COALESCE(role, ''), COALESCE(customer_id, 0), COALESCE(location_id, 0), COALESCE(general_device_id, 0))
                         DO UPDATE SET settings = rmm_policies.settings || '{"terminalEnabled":true}'`, [customerId]);
    const { sessionId } = await (await browser("POST", `/api/agents/${agent.id}/terminal`, { shell: "powershell" })).json();
    assert.ok(sessionId);
    const agentIn = call("GET", `/api/agent/v1/terminal/${sessionId}/input?wait=5`, credential);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await browser("POST", `/api/terminal/${sessionId}/input`, { text: "Get-Date" })).status, 200);
    assert.deepEqual((await (await agentIn).json()).lines, ["Get-Date"]);
    const outWait = browser("GET", `/api/terminal/${sessionId}/output?after=0&wait=5`);
    await new Promise((r) => setTimeout(r, 100));
    await call("POST", `/api/agent/v1/terminal/${sessionId}/output`, credential, { text: "Mittwoch, 23. September 2026" });
    const out = await (await outWait).json();
    assert.equal(out.chunks[0].text, "Mittwoch, 23. September 2026");
    const logged = (await db.pool.query(`SELECT text FROM rmm_terminal_input WHERE session_id = $1`, [sessionId])).rows;
    assert.deepEqual(logged.map((r) => r.text), ["Get-Date"]);
    // Ein anderer Agent sieht die Sitzung als geschlossen, nicht ihre Eingaben.
    const other = await setup("T2");
    assert.equal((await (await call("GET", `/api/agent/v1/terminal/${sessionId}/input`, other.credential)).json()).closed, true);
    await browser("POST", `/api/terminal/${sessionId}/close`);
    assert.ok((await db.pool.query(`SELECT closed_at FROM rmm_terminal_sessions WHERE id = $1`, [sessionId])).rows[0].closed_at);
  });

  test("Selbstupdate: Angebot nur für neuere Version, passenden Kanal und erreichten Ring", async () => {
    const { credential } = await setup("U1");
    const rel = require("./rmm/agent-releases");
    assert.equal(rel.verifyManifest('{"a":1}', "AAAA"), false);
    await db.pool.query(
      `INSERT INTO rmm_agent_releases (version, channel, sha256, size, manifest, signature, rollout_ring)
       VALUES ('2.9.0', 'stable', 'x', 1, '{}', 'sig', 0), ('3.0.0', 'beta', 'x', 1, '{}', 'sig', 3), ('2.1.0', 'stable', 'x', 1, '{}', 'sig', 3)`);
    const hb = async () => (await (await call("POST", "/api/agent/v1/heartbeat", credential, { agentVersion: "2.2.0", serviceMode: true })).json()).agentUpdate;
    // Standard-Ring 3, Release erst bis Ring 0 freigegeben → kein Angebot; 2.1.0 ist älter.
    assert.equal(await hb(), null);
    await db.pool.query(`UPDATE rmm_agent_releases SET rollout_ring = 3 WHERE version = '2.9.0'`);
    const offer = await hb();
    assert.equal(offer.version, "2.9.0");
    assert.match(offer.url, /^\/api\/agent\/v1\/update\/package\/\d+$/);
    // Zurückgezogen → nicht mehr angeboten.
    await db.pool.query(`UPDATE rmm_agent_releases SET withdrawn_at = now() WHERE version = '2.9.0'`);
    assert.equal(await hb(), null);
    const r = await call("POST", "/api/agent/v1/update/result", credential, { version: "2.9.0", status: "blocked", detail: "nicht signiert" });
    assert.equal(r.status, 200);
  });

  test("Heartbeat: Überwachungsliste aus den Checks des Kunden", async () => {
    const { customerId, credential } = await setup("W1");
    await db.pool.query(`INSERT INTO rmm_checks (customer_id, name, type, params) VALUES ($1, 'Veeam', 'process_running', '{"process":"veeam.exe"}')`, [customerId]);
    agentApi.invalidateWatchCache();
    const hb = await (await call("POST", "/api/agent/v1/heartbeat", credential, { agentVersion: "2.1.0", serviceMode: true })).json();
    assert.ok(hb.watch.processes.includes("veeam.exe"));
  });

  test("Wiederanmeldung: ein gesperrter Klon im Papierkorb blockiert das lebende Gerät nicht (M4)", async () => {
    const c = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Klon Papierkorb') RETURNING id`)).rows[0].id;
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(token)]);
    // Zuerst der außer Betrieb genommene Klon (kleinere id, liegt vorn), dann das lebende Gerät.
    await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, machine_guid, smbios_uuid, revoked_at, retired_at)
       VALUES ($1, 'KLON', 'klon-hash', 'revoked', 'G-KLON', '', now(), now())`, [c]);
    const first = await call("POST", "/api/agent/v1/enroll", token, { hostname: "ECHT", machineGuid: "G-ECHT", smbiosUuid: "U-ECHT" });
    assert.equal(first.status, 200);
    const echt = await first.json();
    await call("POST", "/api/agent/v1/heartbeat", echt.credential, { agentVersion: "2.2.0", serviceMode: true });
    // Dieselbe Hardware (SMBIOS) meldet sich mit der MachineGuid des Klons: trifft beide Zeilen.
    const again = await call("POST", "/api/agent/v1/enroll", token, { hostname: "ECHT", machineGuid: "G-KLON", smbiosUuid: "U-ECHT" });
    assert.notEqual(again.status, 403, "nicht an der Sperre des Klons gescheitert");
    const body = await again.json();
    assert.equal(body.agentId, echt.agentId, "die lebende Identität wurde gefunden");
  });
}
