// Software-Updates (Drittanbieter, WinGet) als Richtlinie gegen eine Wegwerf-Datenbank (Welle 1,
// 2026-09-30): Suchergebnis → Stand, Takt im Wartungsfenster → WINGET_UPGRADE (source 'patch'),
// Store-Paket nie, Ringe mit Beobachtungszeit, Fehlschläge → Alarm → Erfolg schließt ihn,
// Notbremse (anlegen verweigert + wartende abgebrochen), hängende Befehle, „nur melden" + „Jetzt
// freigeben", Routen mit Rechten und Paket-ID-Sperre. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("swupdate-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const engine = require("./rmm/swupdate-engine");
  const schedule = require("./rmm/job-schedule");
  const { cancelQueuedSwUpdates } = require("./lib/patch-brake");
  let db, server, base;
  const audit = [];
  let allow = () => true;

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    const requirePermission = (req, res, perm) => {
      if (allow(perm)) return true;
      res.status(403).json({ error: `Recht fehlt: ${perm}` });
      return false;
    };
    require("./rmm/swupdate-routes").register(app, { pool: db.pool, requirePermission, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "anna@example.com" });
    app.use((err, _req, res, _next) => { res.status(500).json({ error: err.message }); });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const http = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const logAudit = async (_db, e) => { audit.push(e); };
  const now = new Date();
  const hour = schedule.partsIn(now, "Europe/Berlin").hour;
  const windowNow = { swUpdateMode: "auto", swUpdateDay: "daily", swUpdateHour: hour, swUpdateHours: 2, swUpdateDelayDays: 2, patchGateHours: 24 };

  let seq = 0;
  async function customer(name, settings) {
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [c, JSON.stringify(settings)]);
    return c;
  }
  async function agent(customerId, ring) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, `PC-${seq}`])).rows[0].id;
    const a = (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id)
       VALUES ($1, $2, $3, 'active', true, '2.7.0', now(), now(), $4) RETURNING *`, [customerId, `PC-${seq}`, `h-${seq}`, d])).rows[0];
    if (ring !== undefined) await q(`INSERT INTO rmm_policies (scope, general_device_id, settings) VALUES ('device', $1, $2)`, [d, JSON.stringify({ swUpdateRing: ring })]);
    return a;
  }
  const scan = (a, upgrades) => engine.ingestScan(db.pool, a, { upgrades });
  const state = async (a, pkg) => (await q(`SELECT * FROM rmm_swupdate_state WHERE agent_id = $1 AND package_id = $2`, [a.id, pkg])).rows[0];
  const upgradesFor = async (a) => (await q(`SELECT * FROM rmm_commands WHERE agent_id = $1 AND type = 'WINGET_UPGRADE' ORDER BY created_at`, [a.id])).rows;
  const reset = (a) => q(`UPDATE rmm_agents SET last_swupdate_install_at = NULL WHERE id = $1`, [a.id]);
  const CHROME = { name: "Google Chrome", id: "Google.Chrome", version: "140.0", available: "141.0" };
  const STORE = { name: "WhatsApp", id: "9NKSQGP7F2NH", version: "2.1", available: "2.2" };

  let kunde, testPc, ring1Pc;
  test("Suchergebnis → Stand; im Fenster nur das WinGet-Paket einreihen (source patch), kein zweites Mal", async () => {
    kunde = await customer("Musterfirma", { ...windowNow, swUpdateRing: 1 });
    testPc = await agent(kunde, 0);
    assert.equal(await scan(testPc, [CHROME, STORE, { name: "Böse", id: "x; shutdown /s", version: "1", available: "2" }]), 2);
    assert.equal((await state(testPc, "9NKSQGP7F2NH")).source, "msstore");
    const r = await engine.tick(db.pool, { logAudit });
    assert.equal(r.installs, 1);
    const cmds = await upgradesFor(testPc);
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].params.packageId, "Google.Chrome");
    assert.equal(cmds[0].source, "patch");
    assert.equal(cmds[0].status, "queued");
    const st = await state(testPc, "Google.Chrome");
    assert.equal(st.status, "installing");
    assert.equal(st.attempts, 1);
    await reset(testPc);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 0, "offener Befehl → nicht noch einmal");
    assert.ok(audit.some((e) => e.action === "command-created" && /WINGET_UPGRADE Google\.Chrome 140\.0 → 141\.0/.test(e.detail)));
  });

  test("Fehlschlag je Paket mit Grund als Wort; nach 3× in Folge ein Alarm; Erfolg schließt ihn", async () => {
    const cmd = (await upgradesFor(testPc))[0];
    for (let i = 0; i < 3; i++) {
      await engine.ingestResult(db.pool, testPc, { ...cmd, status: "failed", exit_code: 0x8a150101 | 0, output: "WinGet Exitcode 0x8A150101" }, { logAudit });
    }
    const st = await state(testPc, "Google.Chrome");
    assert.equal(st.status, "failed");
    assert.equal(st.fail_streak, 3);
    assert.equal(st.last_result, "Programm läuft gerade (in Benutzung)");
    const alerts = (await q(`SELECT * FROM rmm_alerts WHERE kind = 'swupdate' AND general_device_id = $1`, [testPc.general_device_id])).rows;
    assert.equal(alerts.length, 1, "genau ein Alarm");
    assert.equal(alerts[0].status, "open");
    assert.match(alerts[0].title, /Software-Update fehlgeschlagen: Google Chrome/);
    const log = (await q(`SELECT outcome, reason FROM rmm_swupdate_log WHERE agent_id = $1`, [testPc.id])).rows;
    assert.equal(log.filter((l) => l.outcome === "failed").length, 3);
    await engine.ingestResult(db.pool, testPc, { ...cmd, status: "success", exit_code: 0, output: "Successfully installed" }, { logAudit });
    const ok = await state(testPc, "Google.Chrome");
    assert.equal(ok.status, "installed");
    assert.equal(ok.installed_version, "141.0");
    assert.equal(ok.fail_streak, 0);
    assert.equal((await q(`SELECT status FROM rmm_alerts WHERE id = $1`, [alerts[0].id])).rows[0].status, "resolved");
  });

  test("Neustart nötig: nie erzwungen, Benutzer wird gefragt (Richtlinie notify)", async () => {
    const cmd = (await upgradesFor(testPc))[0];
    await q(`UPDATE rmm_swupdate_state SET status = 'installing' WHERE agent_id = $1`, [testPc.id]);
    const r = await engine.ingestResult(db.pool, testPc, { ...cmd, status: "success", exit_code: 3010, output: "Erledigt — ein Neustart ist nötig, um abzuschließen." }, { logAudit });
    assert.equal(r.outcome, "reboot");
    assert.equal((await state(testPc, "Google.Chrome")).status, "reboot_required");
    const rr = (await q(`SELECT * FROM rmm_reboot_requests WHERE agent_id = $1`, [testPc.id])).rows;
    assert.equal(rr.length, 1);
    assert.equal(rr[0].deadline_at, null, "ohne Frist — nie erzwungen");
  });

  test("Ring 1 wartet auf die Verzögerung UND auf die Beobachtungszeit von Ring 0", async () => {
    ring1Pc = await agent(kunde); // Kundenrichtlinie: Ring 1
    await scan(ring1Pc, [CHROME]);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 0, "Verzögerung 2 Tage");
    await q(`UPDATE rmm_swupdate_state SET available_since = now() - interval '3 days' WHERE agent_id = $1`, [ring1Pc.id]);
    await reset(ring1Pc);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 0, "Ring 0 hat es erst gerade installiert (24 h Beobachtung)");
    const view = await http("GET", `/api/rmm/swupdates?customerId=${kunde}`);
    assert.equal(view.status, 200);
    const row = view.body.devices.find((d) => d.agentId === ring1Pc.id && d.packageId === "Google.Chrome");
    assert.match(row.reason, /Gesundheits-Tor: Ring 0 beobachtet noch/);
    await q(`UPDATE rmm_swupdate_state SET installed_at = now() - interval '30 hours' WHERE agent_id = $1`, [testPc.id]);
    await reset(ring1Pc);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 1);
  });

  test("Notbremse: neue Befehle verweigert (Grund an der Zeile), wartende abgebrochen, Versuch zählt nicht", async () => {
    const pc = await agent(kunde, 0);
    await scan(pc, [{ name: "7-Zip", id: "7zip.7zip", version: "19.00", available: "25.01" }]);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await upgradesFor(pc)).length, 1);
    const out = await cancelQueuedSwUpdates(db.pool, { customerId: kunde });
    assert.ok(out.cancelled >= 1);
    const st = await state(pc, "7zip.7zip");
    assert.equal(st.status, "detected");
    assert.equal(st.attempts, 0);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled, updated_by) VALUES ('patch_rollout', 'customer', $1, false, 'test')`, [kunde]);
    await reset(pc);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 0);
    assert.match((await state(pc, "7zip.7zip")).last_result, /nicht gestartet/);
    const view = await http("GET", `/api/rmm/swupdates?customerId=${kunde}`);
    assert.equal(view.body.brake, true);
    await q(`DELETE FROM rmm_feature_flags WHERE flag = 'patch_rollout' AND scope = 'customer' AND scope_id = $1`, [kunde]);
  });

  test("Hängender Befehl (abgelaufen, nie zugestellt) → wieder ausstehend, Verlauf „abgebrochen“", async () => {
    const pc = await agent(kunde, 0);
    await scan(pc, [{ name: "Zoom", id: "Zoom.Zoom", version: "6.1", available: "6.2" }]);
    await engine.tick(db.pool, { logAudit });
    const [cmd] = await upgradesFor(pc);
    await q(`UPDATE rmm_commands SET status = 'expired', finished_at = now() - interval '10 minutes' WHERE id = $1`, [cmd.id]);
    assert.ok((await engine.releaseStuck(db.pool)) >= 1);
    const st = await state(pc, "Zoom.Zoom");
    assert.equal(st.status, "detected");
    assert.equal(st.attempts, 0);
    const log = (await q(`SELECT outcome, reason FROM rmm_swupdate_log WHERE agent_id = $1`, [pc.id])).rows;
    assert.deepEqual(log.map((l) => l.outcome), ["cancelled"]);
    assert.match(log[0].reason, /nicht erreichbar/);
  });

  test("Zugestellt und dann abgelaufen = Fehlschlag „Zeitüberschreitung“: Versuch zählt, nach 3 Alarm, danach keine Einreihung mehr", async () => {
    const pc = await agent(kunde, 0);
    await scan(pc, [{ name: "Hängt", id: "Vendor.Hangs", version: "1.0", available: "2.0" }]);
    for (let i = 1; i <= 3; i++) {
      await reset(pc);
      assert.equal((await engine.tick(db.pool, { logAudit })).installs >= 1, true, `Runde ${i} eingereiht`);
      const cmd = (await upgradesFor(pc)).pop();
      await q(`UPDATE rmm_commands SET status = 'expired', delivered_at = now() - interval '40 minutes', finished_at = now() - interval '10 minutes' WHERE id = $1`, [cmd.id]);
      await engine.releaseStuck(db.pool);
      const st = await state(pc, "Vendor.Hangs");
      assert.equal(st.status, "failed");
      assert.equal(st.attempts, i, "Versuch zählt");
      assert.equal(st.fail_streak, i);
      assert.equal(st.last_result, "Zeitüberschreitung");
    }
    const alerts = (await q(`SELECT * FROM rmm_alerts WHERE kind = 'swupdate' AND general_device_id = $1 AND status = 'open'`, [pc.general_device_id])).rows;
    assert.equal(alerts.length, 1, "Alarm nach 3 Fehlschlägen");
    await reset(pc);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await upgradesFor(pc)).length, 3, "nach 3 Versuchen je Version nicht mehr eingereiht");
  });

  test("Notbremse bricht auch von Hand eingereihte Aktualisierungen ab (auch --all)", async () => {
    const pc = await agent(kunde, 0);
    const ins = (pkg) => q(`INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at, source)
      VALUES ($1, $2, 'WINGET_UPGRADE', $3, 'anna', now() + interval '1 hour', 'manual') RETURNING id`, [kunde, pc.id, JSON.stringify({ packageId: pkg })]);
    const a1 = (await ins("Google.Chrome")).rows[0].id;
    const a2 = (await ins("--all")).rows[0].id;
    const out = await cancelQueuedSwUpdates(db.pool, { deviceId: pc.general_device_id });
    assert.equal(out.cancelled, 2);
    const st = (await q(`SELECT status FROM rmm_commands WHERE id = ANY($1::uuid[])`, [[a1, a2]])).rows.map((r) => r.status);
    assert.deepEqual(st, ["cancelled", "cancelled"]);
  });

  test("Nur melden: nichts wird installiert, bis jemand „Jetzt freigeben“ klickt (Recht rmm.patch.approve)", async () => {
    const k = await customer("Nur-Melden GmbH", { ...windowNow, swUpdateMode: "report", swUpdateRing: 3 });
    const pc = await agent(k);
    await scan(pc, [{ name: "Firefox", id: "Mozilla.Firefox.de", version: "130.0", available: "131.0.2" }]);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 0);
    allow = (p) => p !== "rmm.patch.approve";
    assert.equal((await http("PUT", "/api/rmm/swupdates/approval", { customerId: k, packageId: "Mozilla.Firefox.de", decision: "approved" })).status, 403);
    allow = () => true;
    for (const bad of ["x; del C:\\", "--all", "a b", "$(calc)"]) {
      assert.equal((await http("PUT", "/api/rmm/swupdates/approval", { customerId: k, packageId: bad, decision: "approved" })).status, 400, bad);
    }
    const r = await http("PUT", "/api/rmm/swupdates/approval", { customerId: k, packageId: "Mozilla.Firefox.de", decision: "approved" });
    assert.equal(r.status, 200);
    assert.equal(r.body.devices, 1);
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 1, "Ring 3 übersprungen");
    assert.ok(audit.some((e) => e.entityType === "rmm_swupdate_approvals" && /jetzt freigegeben/.test(e.detail)));
    // „Nie aktualisieren" und die Übersicht
    const d = await http("PUT", "/api/rmm/swupdates/approval", { customerId: k, packageId: "Mozilla.Firefox.de", decision: "declined" });
    assert.equal(d.status, 200);
    const view = await http("GET", `/api/rmm/swupdates?customerId=${k}`);
    assert.equal(view.body.policy.mode, "report");
    assert.equal(view.body.packages[0].approval.decision, "declined");
  });

  test("Bedenkzeit: Freigabe wirkt erst nach Ablauf", async () => {
    const k = await customer("Bedenkzeit AG", { ...windowNow, swUpdateMode: "report" });
    await q(`INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, 'test')`, [k]);
    const pc = await agent(k);
    await scan(pc, [CHROME]);
    const r = await http("PUT", "/api/rmm/swupdates/approval", { customerId: k, packageId: "Google.Chrome", decision: "approved" });
    assert.ok(r.body.effectiveAt, "wirkt später");
    assert.equal((await engine.tick(db.pool, { logAudit })).installs, 0);
    const view = await http("GET", `/api/rmm/swupdates?customerId=${k}`);
    assert.match(view.body.devices[0].reason, /Bedenkzeit/);
  });

  test("Nicht mehr gemeldet = aktuell; Lagebild-Zahl nur für WinGet-Pakete", async () => {
    const pc = await agent(kunde, 0);
    await scan(pc, [{ name: "Notepad++", id: "Notepad++.Notepad++", version: "8.6", available: "8.7" }, STORE]);
    let sum = await http("GET", "/api/rmm/swupdates/summary");
    const before = sum.body.customers.find((c) => c.id === kunde).open;
    await scan(pc, [STORE]);
    assert.equal((await state(pc, "Notepad++.Notepad++")).status, "installed");
    sum = await http("GET", "/api/rmm/swupdates/summary");
    assert.equal(sum.body.customers.find((c) => c.id === kunde).open, before - 1);
  });
}
