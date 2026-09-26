// Patch-Notbremse und Gesundheits-Tor gegen eine Wegwerf-Datenbank (Tiefen-Audit A8, P1-3,
// Szenario 4 „Patch legt Geräte lahm"): Testring geht nach dem Update offline → Tor hält das
// Update überall an und alarmiert → Ring 1 installiert nicht → Aufheben → Beobachtungszeit →
// Notbremse bricht wartende Installationen ab → Rückzug einer Freigabe. Dazu am Offline-Alarm
// „zuletzt installiert". Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("patch-gate-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const patchEngine = require("./patch-engine");
  const commandQueue = require("./command-queue");
  const schedule = require("./job-schedule");
  let db, server, base;
  const audit = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    const sso = { pool: db.pool, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "anna@example.com",
      requirePermission: () => true, hasPermission: () => true, isAdminReq: () => true };
    require("./patch-routes").register(app, sso);
    require("./rmm-routes").register(app, sso);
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
  const U = "11111111-2222-3333-4444-555555555555";
  const now = new Date();
  const ago = (min) => new Date(now.getTime() - min * 60000);
  // Wartungsfenster jetzt (Europe/Berlin), täglich, 4 Stunden.
  const hour = schedule.partsIn(now, "Europe/Berlin").hour;
  const window = { patchMode: "auto", patchAutoApprove: "all", patchDay: "daily", patchHour: hour, patchHours: 4 };

  let seq = 0;
  async function customer(name, settings) {
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [c, JSON.stringify({ ...window, ...settings })]);
    return c;
  }
  async function agent(customerId, { lastSeen = now } = {}) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, `PC-${seq}`])).rows[0].id;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id, last_patch_scan_at)
       VALUES ($1, $2, $3, 'active', true, '2.6.0', $4, $4, $5, now()) RETURNING *`, [customerId, `PC-${seq}`, `h-${seq}`, lastSeen, d])).rows[0];
  }
  async function devicePatch(agentId, status, installedAt = null) {
    await q(
      `INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, severity, status, installed_at, first_seen_at)
       VALUES ($1, $2, 'Kumulatives Update 2026-09', '5099999', 'Critical', $3, $4, now() - interval '10 days')`, [agentId, U, status, installedAt]);
  }
  const installsFor = async (agentId) => (await q(`SELECT * FROM rmm_commands WHERE agent_id = $1 AND type = 'PATCH_INSTALL'`, [agentId])).rows;

  let ring0, ring1Agent, kunde;
  test("Szenario 4: Testring nach dem Update offline → Tor hält überall an, Ring 1 installiert nicht", async () => {
    const test0 = await customer("MSP intern (Ring 0)", { patchRing: 0 });
    kunde = await customer("Kunde (Ring 1)", { patchRing: 1 });
    ring0 = [];
    for (let i = 0; i < 3; i++) {
      const a = await agent(test0, { lastSeen: ago(170) });   // seit knapp 3 h still — Bluescreen-Schleife
      await devicePatch(a.id, "installed", ago(175));
      ring0.push(a);
    }
    ring1Agent = await agent(kunde);
    await devicePatch(ring1Agent.id, "detected");
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by, decided_at) VALUES ($1, NULL, 'approved', 'anna', now() - interval '10 days')`, [U]);

    const out = await patchEngine.tick(db.pool, { logAudit: async (_db, e) => { audit.push(e); }, now });
    assert.equal(out.installs, 0);
    assert.equal((await installsFor(ring1Agent.id)).length, 0, "Ring 1 bekommt das Update nicht");
    const hold = (await q(`SELECT * FROM rmm_patch_holds WHERE update_id = $1`, [U])).rows;
    assert.equal(hold.length, 1);
    assert.equal(hold[0].source, "gate");
    assert.equal(hold[0].customer_id, null, "für alle Kunden");
    assert.match(hold[0].reason, /3 von 3 Geräten auffällig.*3 Geräte danach offline/);
    const alert = (await q(`SELECT * FROM rmm_alerts WHERE kind = 'patch-gate'`)).rows;
    assert.equal(alert.length, 1);
    assert.equal(alert[0].customer_id, test0);
    assert.equal(alert[0].severity, "critical");
    assert.match(alert[0].title, /KB5099999/);
    // Ein zweiter Lauf hält nicht doppelt an.
    await patchEngine.tick(db.pool, { now });
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_patch_holds WHERE update_id = $1`, [U])).rows[0].n, 1);
    // Sichtbar in Windows Update und am Gerät.
    const list = await http("GET", "/api/rmm/patches");
    assert.equal(list.body.items.find((i) => i.update_id === U).holds[0].source, "gate");
    const brake = await http("GET", "/api/rmm/patches/brake");
    assert.equal(brake.body.holds[0].kb, "5099999");
    const dev = await http("GET", `/api/agents/${ring1Agent.id}/patches`);
    assert.equal(dev.body.items[0].held.source, "gate");
    // Sammelinstallation von Hand überspringt das zurückgehaltene Update.
    const mass = await http("POST", `/api/rmm/patches/${U}/install`, { agentIds: [ring1Agent.id] });
    assert.equal(mass.body.queued, 0);
    assert.equal(mass.body.skipped[0].reason, "Update ist zurückgehalten");
  });

  test("Offline-Alarm nennt das zuletzt installierte Update", async () => {
    const a = ring0[0];
    const al = (await q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, opened_at) VALUES ($1, $2, $3, 'Server seit 15 min offline', 'critical', $4) RETURNING id`,
      [a.customer_id, a.general_device_id, a.hostname, ago(150)])).rows[0];
    const h = await http("GET", `/api/alerts/${al.id}/history`);
    assert.equal(h.status, 200);
    assert.equal(h.body.recentPatches.length, 1);
    assert.equal(h.body.recentPatches[0].kb, "5099999");
  });

  test("Halt aufheben: Tor zählt neu; Ring 1 wartet die Beobachtungszeit ab und installiert dann", async () => {
    const lifted = await http("POST", `/api/rmm/patches/${U}/release`, {});
    assert.equal(lifted.status, 200);
    assert.equal((await q(`SELECT status FROM rmm_alerts WHERE kind = 'patch-gate'`)).rows[0].status, "resolved");
    // Die Testgeräte kommen wieder (Update zurückgerollt o. Ä.).
    await q(`UPDATE rmm_agents SET last_seen_at = now(), last_heartbeat_at = now() WHERE id = ANY($1::int[])`, [ring0.map((a) => a.id)]);
    await patchEngine.tick(db.pool, { now });
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_patch_holds WHERE update_id = $1 AND lifted_at IS NULL`, [U])).rows[0].n, 0, "kein neuer Halt für alte Installationen");
    assert.equal((await installsFor(ring1Agent.id)).length, 0, "Ring 0 hat das Update erst seit 3 h (Tor 24 h)");
    await q(`UPDATE rmm_policies SET settings = settings || '{"patchGateHours": 2}' WHERE customer_id = $1`, [kunde]);
    await patchEngine.tick(db.pool, { now });
    const inst = await installsFor(ring1Agent.id);
    assert.equal(inst.length, 1, "nach 2 h Beobachtung darf Ring 1");
    assert.deepEqual(inst[0].params.updateIds, [U]);
  });

  test("Notbremse: bricht wartende Installationen ab und sperrt neue — auch von Hand", async () => {
    const r = await http("POST", "/api/rmm/patches/brake", { stop: true, note: "Bluescreen" });
    assert.equal(r.status, 200);
    assert.equal(r.body.cancelled, 1);
    assert.equal(r.body.stopped, true);
    assert.equal((await installsFor(ring1Agent.id))[0].status, "cancelled");
    const p = (await q(`SELECT status, attempts FROM rmm_device_patches WHERE agent_id = $1`, [ring1Agent.id])).rows[0];
    assert.deepEqual(p, { status: "detected", attempts: 0 }, "Versuch zählt nicht");
    const a = (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [ring1Agent.id])).rows[0];
    const manual = await commandQueue.enqueue(db.pool, { agent: a, type: "PATCH_INSTALL", params: { updateIds: [U], reboot: "notify" }, createdBy: "anna" });
    assert.match(manual.error, /Notbremse/);
    const scan = await commandQueue.enqueue(db.pool, { agent: a, type: "PATCH_SCAN", params: {}, createdBy: "anna" });
    assert.ok(scan.id, "Suchen laufen weiter");
    assert.ok((await http("GET", "/api/rmm/patches/brake")).body.stopped);
    assert.ok(audit.some((e) => e.action === "patch-brake"));
    // Kundenbremse lösen hilft nicht gegen die globale.
    await http("POST", "/api/rmm/patches/brake", { stop: true, customerId: kunde });
    const partly = await http("POST", "/api/rmm/patches/brake", { stop: false, customerId: kunde });
    assert.equal(partly.body.stopped, true);
    const off = await http("POST", "/api/rmm/patches/brake", { stop: false });
    assert.equal(off.body.stopped, false);
    const again = await commandQueue.enqueue(db.pool, { agent: a, type: "PATCH_INSTALL", params: { updateIds: [U], reboot: "notify" }, createdBy: "anna" });
    assert.ok(again.id, again.error);
  });

  test("Rückzug einer Freigabe: Halt je Kunde + wartende Installationen dieses Updates abbrechen", async () => {
    const r = await http("POST", `/api/rmm/patches/${U}/hold`, { customerId: kunde, reason: "Druckertreiber kaputt", withdraw: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.cancelled, 1);
    const dup = await http("POST", `/api/rmm/patches/${U}/hold`, { customerId: kunde, reason: "nochmal" });
    assert.equal(dup.status, 409);
    assert.equal((await http("POST", `/api/rmm/patches/${U}/hold`, { reason: "" })).status, 400);
    // Andere Kunden sind nicht betroffen: der Halt gilt nur für diesen Kunden.
    const holds = (await q(`SELECT customer_id, source FROM rmm_patch_holds WHERE update_id = $1 AND lifted_at IS NULL`, [U])).rows;
    assert.deepEqual(holds, [{ customer_id: kunde, source: "withdraw" }]);
    assert.equal((await http("POST", `/api/rmm/patches/${U}/release`, { customerId: kunde })).status, 200);
    assert.equal((await http("POST", `/api/rmm/patches/${U}/release`, { customerId: kunde })).status, 404);
  });

  test("Gesunder Testring: kein Halt", async () => {
    const V = "99999999-2222-3333-4444-555555555555";
    const c = await customer("Gesund", { patchRing: 0 });
    for (let i = 0; i < 4; i++) {
      const a = await agent(c);
      await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status, installed_at) VALUES ($1, $2, 'Gut', 'installed', now() - interval '3 hours')`, [a.id, V]);
    }
    const other = await agent(c);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status) VALUES ($1, $2, 'Gut', 'detected')`, [other.id, V]);
    const out = await patchEngine.evaluateGates(db.pool, { now });
    assert.equal(out.held, 0);
  });
}
