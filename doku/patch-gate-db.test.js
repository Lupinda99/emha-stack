// Patch-Notbremse und Gesundheits-Tor gegen eine Wegwerf-Datenbank (Tiefen-Audit A8, P1-3,
// Szenario 4 „Patch legt Geräte lahm"): Testring geht nach dem Update offline → Tor hält das
// Update überall an und alarmiert → Ring 1 installiert nicht → Aufheben → Beobachtungszeit →
// Notbremse bricht wartende Installationen ab → Rückzug einer Freigabe. Dazu am Offline-Alarm
// „zuletzt installiert". Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("patch-gate-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const patchEngine = require("./rmm/patch-engine");
  const commandQueue = require("./rmm/command-queue");
  const schedule = require("./rmm/job-schedule");
  let db, server, base;
  const audit = [];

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
    const sso = { pool: db.pool, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "anna@example.com",
      requirePermission: () => true, hasPermission: () => true, isAdminReq: () => true };
    require("./rmm/patch-routes").register(app, sso);
    require("./rmm/rmm-routes").register(app, sso);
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

  // Ring je Gerät über eine Geräte-Richtlinie (die Kundenrichtlinie sagt Ring 1).
  const setRing = (a, ring) => q(`INSERT INTO rmm_policies (scope, general_device_id, settings) VALUES ('device', $1, $2)`, [a.general_device_id, JSON.stringify({ patchRing: ring })]);
  async function testring(customerId, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = await agent(customerId, { lastSeen: ago(170) });   // seit der Installation nie wieder gemeldet — Bluescreen-Schleife
      await setRing(a, 0);
      await devicePatch(a.id, "installed", ago(175));
      out.push(a);
    }
    return out;
  }

  let ring0, ring1Agent, kunde, kundeB, ringOnlyAgent;
  test("Szenario 4: Testring eines Kunden nach dem Update offline → Halt für diesen Kunden, Ring 1 dort installiert nicht", async () => {
    kunde = await customer("Kunde A", { patchRing: 1 });
    ring0 = await testring(kunde, 3);
    ring1Agent = await agent(kunde);
    await devicePatch(ring1Agent.id, "detected");
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by, decided_at) VALUES ($1, NULL, 'approved', 'anna', now() - interval '10 days')`, [U]);

    const out = await patchEngine.tick(db.pool, { logAudit: async (_db, e) => { audit.push(e); }, now });
    assert.equal(out.installs, 0);
    assert.equal((await installsFor(ring1Agent.id)).length, 0, "Ring 1 bekommt das Update nicht");
    const hold = (await q(`SELECT * FROM rmm_patch_holds WHERE update_id = $1`, [U])).rows;
    assert.equal(hold.length, 1);
    assert.equal(hold[0].source, "gate");
    assert.equal(hold[0].customer_id, kunde, "nur dieser Kunde — ein Kunde allein hält nicht alle an");
    assert.match(hold[0].reason, /3 von 3 Geräten auffällig.*3 Geräte danach offline/);
    const alert = (await q(`SELECT * FROM rmm_alerts WHERE kind = 'patch-gate'`)).rows;
    assert.equal(alert.length, 1);
    assert.equal(alert[0].customer_id, kunde);
    assert.equal(alert[0].severity, "critical");
    assert.match(alert[0].title, /KB5099999/);
    await patchEngine.tick(db.pool, { now });
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_patch_holds WHERE update_id = $1`, [U])).rows[0].n, 1, "nicht doppelt");
    const dev = await http("GET", `/api/agents/${ring1Agent.id}/patches`);
    assert.equal(dev.body.items[0].held.source, "gate");
    assert.equal(dev.body.items[0].ringReady, false);
    assert.match(dev.body.items[0].waitReason, /zurückgehalten/);
    const mass = await http("POST", `/api/rmm/patches/${U}/install`, { agentIds: [ring1Agent.id] });
    assert.equal(mass.body.queued, 0);
    assert.equal(mass.body.skipped[0].reason, "Update ist zurückgehalten");
  });

  test("Szenario 4: ab zwei betroffenen Kunden hält das Tor das Update für alle an", async () => {
    kundeB = await customer("Kunde B", { patchRing: 1 });
    await testring(kundeB, 2);
    const c = await customer("Kunde C ohne Testring", { patchRing: 1 });
    ringOnlyAgent = await agent(c);
    await devicePatch(ringOnlyAgent.id, "detected");
    await patchEngine.tick(db.pool, { now });
    const holds = (await q(`SELECT customer_id FROM rmm_patch_holds WHERE update_id = $1 AND lifted_at IS NULL ORDER BY customer_id NULLS LAST`, [U])).rows.map((h) => h.customer_id);
    assert.deepEqual(holds, [kunde, kundeB, null]);
    assert.equal((await installsFor(ringOnlyAgent.id)).length, 0, "globaler Halt gilt auch für Kunden ohne Testring");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE kind = 'patch-gate'`)).rows[0].n, 2);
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

  test("Halt aufheben: Tor zählt neu; Ring 1 wartet die Beobachtungszeit ab (ehrlicher Grund) und installiert dann", async () => {
    // Re-Audit R1 (N9): Tor-Alarme mit Ticket melden das Aufheben als resolved mit Notiz.
    const alertTickets = require("./lib/alert-tickets");
    const sent = [];
    require("@emha/stack-core/service-auth-testkit").install("doku");
    alertTickets.setFetch(async (_u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({ ok: true, action: "resolved" }) }; });
    await q(`UPDATE rmm_alerts SET ticket_label = 'T-5', ticket_url = 'https://t.example.test/#/tickets/5' WHERE kind = 'patch-gate'`);
    try {
      for (const body of [{}, { customerId: kunde }, { customerId: kundeB }]) {
        assert.equal((await http("POST", `/api/rmm/patches/${U}/release`, body)).status, 200);
      }
    } finally {
      alertTickets.setFetch(null);
      require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
    }
    assert.ok(sent.length >= 1, "Tor-Alarm mit Ticket gemeldet");
    assert.ok(sent.every((b) => b.state === "resolved" && /^Halt aufgehoben von /.test(b.note)));
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE kind = 'patch-gate' AND status <> 'resolved'`)).rows[0].n, 0);
    await q(`UPDATE rmm_agents SET last_seen_at = now(), last_heartbeat_at = now() WHERE id = ANY($1::int[])`, [ring0.map((a) => a.id)]);
    await patchEngine.tick(db.pool, { now });
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_patch_holds WHERE update_id = $1 AND lifted_at IS NULL`, [U])).rows[0].n, 0, "kein neuer Halt für alte Installationen");
    assert.equal((await installsFor(ring1Agent.id)).length, 0, "Ring 0 hat das Update erst seit 3 h (Tor 24 h)");
    assert.equal((await installsFor(ringOnlyAgent.id)).length, 1, "Kunde ohne Testring: nur die Zeit zählt");
    const dev = await http("GET", `/api/agents/${ring1Agent.id}/patches`);
    assert.equal(dev.body.items[0].ringReady, false);
    assert.match(dev.body.items[0].waitReason, /Gesundheits-Tor: Ring 0 beobachtet noch \(\d+ h\)/);
    await q(`UPDATE rmm_policies SET settings = settings || '{"patchGateHours": 2}' WHERE customer_id = $1`, [kunde]);
    await patchEngine.tick(db.pool, { now });
    const inst = await installsFor(ring1Agent.id);
    assert.equal(inst.length, 1, "nach 2 h Beobachtung darf Ring 1");
    assert.deepEqual(inst[0].params.updateIds, [U]);
  });

  test("Ring 0, das nicht installieren kann (abgelehnt), blockiert Ring 1 nicht; nach 72 h gibt das Tor frei", async () => {
    const d = await customer("Kunde D", { patchRing: 1 });
    const t = await agent(d);
    await setRing(t, 0);
    await devicePatch(t.id, "detected");
    // Nur für das Testgerät abgelehnt geht nicht direkt — also Richtlinie des Testgeräts: installiert nicht.
    await q(`UPDATE rmm_policies SET settings = settings || '{"patchMode": "scan"}' WHERE general_device_id = $1`, [t.general_device_id]);
    const r1 = await agent(d);
    await devicePatch(r1.id, "detected");
    await patchEngine.tick(db.pool, { now });
    assert.equal((await installsFor(r1.id)).length, 1, "Testgerät ohne Installation zählt nicht als Blocker");

    const e = await customer("Kunde E", { patchRing: 1 });
    const t2 = await agent(e);
    await setRing(t2, 0);
    await devicePatch(t2.id, "detected");   // könnte, hat aber nie installiert (Testgerät klemmt)
    const r2 = await agent(e);
    await devicePatch(r2.id, "detected");
    // Freigabe vor 10 Tagen: Ring 1 ist seit 8 Tagen dran → Höchstwartezeit 72 h längst vorbei.
    // Ring 0 installiert im selben Lauf (Kandidat) — der Test prüft deshalb zuerst die Anzeige.
    const dev = await http("GET", `/api/agents/${r2.id}/patches`);
    assert.equal(dev.body.items[0].ringReady, true);
    assert.match(dev.body.items[0].gateNote, /nach 72 h Wartezeit trotzdem freigegeben/);
    await patchEngine.tick(db.pool, { logAudit: async (_db, x) => { audit.push(x); }, now });
    assert.equal((await installsFor(r2.id)).length, 1);
    assert.ok(audit.some((x) => /Gesundheits-Tor: Ring 0 hat es noch nicht installiert/.test(x.detail || "")), "freigegeben mit Hinweis im Audit");
  });

  test("Notbremse: bricht wartende Installationen ab und sperrt neue — auch von Hand", async () => {
    const r = await http("POST", "/api/rmm/patches/brake", { stop: true, note: "Bluescreen" });
    assert.equal(r.status, 200);
    assert.ok(r.body.cancelled >= 1);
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
    // Fixrunde 4: je Kunde schaltet man die Bremse beim Kunden (PUT /api/rmm/flags), nicht hier.
    const perCustomer = await http("POST", "/api/rmm/patches/brake", { stop: true, customerId: kunde });
    assert.equal(perCustomer.status, 400);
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

  // --- Re-Audit R1: N7 (hängendes „wird installiert"), N5 (Eingangslücke), N6 (Wartung) ---------
  const rmmMonitor = require("./rmm/rmm-monitor");
  const intakeGuard = require("./lib/intake-guard");
  const patchRow = async (agentId, updateId) => (await q(
    `SELECT status, attempts, last_result, last_attempt_at FROM rmm_device_patches WHERE agent_id = $1 AND update_id = $2`, [agentId, updateId])).rows[0];
  const approve = (updateId) => q(
    `INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by, decided_at) VALUES ($1, NULL, 'approved', 'anna', now() - interval '10 days')`, [updateId]);
  const nextWindow = (a) => q(`UPDATE rmm_agents SET last_patch_install_at = now() - interval '1 day' WHERE id = $1`, [a.id]);

  test("N7 Zeitreihe: verpasstes Fenster → ausstehend, nächstes Fenster installiert wieder; ohne Ergebnis → gescheitert", async () => {
    const W = "77777777-2222-3333-4444-555555555555";
    const c = await customer("Kunde Notebook", { patchRing: 0 });
    const laptop = await agent(c);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, first_seen_at) VALUES ($1, $2, 'Notebook-Update', '5077777', 'detected', now() - interval '10 days')`, [laptop.id, W]);
    await approve(W);

    // Fenster 1: eingereiht, das Notebook ist aus → Befehl läuft ab (expireStaleCommands).
    await patchEngine.tick(db.pool, { now });
    let cmds = await installsFor(laptop.id);
    assert.equal(cmds.length, 1);
    assert.deepEqual({ ...(await patchRow(laptop.id, W)), last_result: undefined, last_attempt_at: undefined },
      { status: "installing", attempts: 1, last_result: undefined, last_attempt_at: undefined });
    await q(`UPDATE rmm_commands SET expires_at = now() - interval '1 minute' WHERE id = $1`, [cmds[0].id]);
    assert.ok((await rmmMonitor.expireStaleCommands(db.pool)) >= 1);
    // Frisch abgelaufen: noch in der Beruhigungszeit (ein Ergebnis könnte gerade verbucht werden).
    await patchEngine.tick(db.pool, { now });
    assert.equal((await patchRow(laptop.id, W)).status, "installing");
    await q(`UPDATE rmm_commands SET finished_at = now() - interval '5 minutes' WHERE id = $1`, [cmds[0].id]);
    const t2 = await patchEngine.tick(db.pool, { now });
    assert.ok(t2.released >= 1);
    let row = await patchRow(laptop.id, W);
    assert.equal(row.status, "detected", "wieder ausstehend statt für immer „wird installiert“");
    assert.equal(row.attempts, 0, "ein verpasstes Fenster ist kein Versuch");
    assert.match(row.last_result, /Wartungsfenster verpasst/);
    assert.equal((await installsFor(laptop.id)).length, 1, "im selben Fenster nicht noch einmal");

    // Fenster 2: wieder eingereiht. Zugestellt, dann ohne Ergebnis abgelaufen (Agent starb mittendrin).
    await nextWindow(laptop);
    await patchEngine.tick(db.pool, { now });
    cmds = (await installsFor(laptop.id)).filter((x) => x.status === "queued");
    assert.equal(cmds.length, 1, "nächstes Fenster installiert wieder");
    assert.equal((await patchRow(laptop.id, W)).status, "installing");
    await q(`UPDATE rmm_commands SET status = 'expired', delivered_at = now() - interval '2 hours', finished_at = now() - interval '5 minutes' WHERE id = $1`, [cmds[0].id]);
    await patchEngine.tick(db.pool, { now });
    row = await patchRow(laptop.id, W);
    assert.equal(row.status, "failed");
    assert.equal(row.attempts, 1, "zugestellt und ohne Ergebnis zählt als Versuch");
    assert.equal(row.last_attempt_at, null, "kein Befund fürs Gesundheits-Tor");
    assert.match(row.last_result, /ohne Ergebnis abgebrochen/);

    // Fenster 3: storniert vor der Zustellung (Abbrechen, Token-Widerruf …) → ausstehend, Grund.
    await nextWindow(laptop);
    await patchEngine.tick(db.pool, { now });
    cmds = (await installsFor(laptop.id)).filter((x) => x.status === "queued");
    assert.equal(cmds.length, 1, "gescheitert mit weniger als 3 Versuchen wird wiederholt");
    await q(`UPDATE rmm_commands SET status = 'cancelled', finished_at = now() - interval '5 minutes' WHERE id = $1`, [cmds[0].id]);
    const released = await patchEngine.releaseStuckInstalls(db.pool);
    assert.deepEqual(released.filter((r) => r.agent_id === laptop.id).map((r) => r.why), ["cancelled"]);
    row = await patchRow(laptop.id, W);
    assert.equal(row.status, "detected");
    assert.equal(row.attempts, 1, "der stornierte Versuch zählt nicht");
    assert.match(row.last_result, /vor der Zustellung abgebrochen/);

    // Offener Befehl: bleibt unangetastet.
    await nextWindow(laptop);
    await patchEngine.tick(db.pool, { now });
    assert.deepEqual((await patchEngine.releaseStuckInstalls(db.pool)).filter((r) => r.agent_id === laptop.id), []);
    assert.equal((await patchRow(laptop.id, W)).status, "installing");
  });

  test("Migration 046: Altbestand „installing“ ohne Befehl, Hilfe-Alarme, Sicherheits-Checks — zweimal ausführbar", async () => {
    const { applyMigration } = require("./test-db");
    const old = await freshDb({ upto: "045" });
    try {
      const oq = (sql, p) => old.pool.query(sql, p);
      const c = (await oq(`INSERT INTO customers (name) VALUES ('Alt GmbH') RETURNING id`)).rows[0].id;
      const d = (await oq(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PC-ALT') RETURNING id`, [c])).rows[0].id;
      const mk = async (h, dev) => (await oq(`INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, general_device_id) VALUES ($1, $2, $3, 'active', $4) RETURNING id`, [c, h, `alt-${h}`, dev])).rows[0].id;
      const stuck = await mk("ALT-1", d);
      const busy = await mk("ALT-2", null);
      await oq(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status, attempts) VALUES ($1, 'u-1', 'x', 'installing', 2), ($2, 'u-1', 'x', 'installing', 1)`, [stuck, busy]);
      await oq(`INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at, status) VALUES ($1, $2, 'PATCH_INSTALL', '{"updateIds":["u-1"]}', 't', now() + interval '1 hour', 'queued')`, [c, busy]);
      await oq(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity) VALUES ($1, $2, 'PC-ALT', 'Hilfe angefordert von Max', 'warning'), ($1, $2, 'PC-ALT', 'CPU hoch', 'warning')`, [c, d]);
      await oq(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, template_key)
                VALUES ($1, 'Defender', 'eventlog_match', '{}', 'critical', 1, 'sec-defender-threat'), ($1, 'Server Defender', 'defender_off', '{}', 'error', 2, 'srv-defender'),
                       ($1, 'Platte', 'disk_free_percent', '{}', 'error', 2, 'srv-disk-10'), ($1, 'Backup', 'script_check', '{}', 'error', 2, 'bak-last-success')`, [c]);
      await applyMigration(old.pool, "046");
      await applyMigration(old.pool, "046");
      const p = (await oq(`SELECT agent_id, status, attempts, last_result FROM rmm_device_patches ORDER BY agent_id`)).rows;
      assert.deepEqual(p.map((r) => [r.status, r.attempts]), [["detected", 1], ["installing", 1]], "nur ohne offenen Befehl, Versuch zurück");
      assert.match(p[0].last_result, /nächsten Wartungsfenster/);
      const kinds = (await oq(`SELECT title, kind FROM rmm_alerts ORDER BY id`)).rows.map((r) => r.kind);
      assert.deepEqual(kinds, ["help", ""]);
      const flags = (await oq(`SELECT template_key, ignore_maintenance FROM rmm_checks WHERE customer_id = $1 ORDER BY id`, [c])).rows;
      assert.deepEqual(flags.map((f) => f.ignore_maintenance), [true, true, false, true]);
    } finally {
      await old.drop();
    }
  });

  // Drei Geräte, die sich nach der Installation nie wieder gemeldet haben (wie testring): ohne
  // Schutz hält das Tor an.
  async function silentAfterInstall(name, updateId, { n = 3, installedMin = 175, seenMin = 170 } = {}) {
    const c = await customer(name, { patchRing: 0 });
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = await agent(c, { lastSeen: ago(seenMin) });
      await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, installed_at) VALUES ($1, $2, 'Tor', '5088888', 'installed', $3)`, [a.id, updateId, ago(installedMin)]);
      out.push(a);
    }
    const waiting = await agent(c);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status) VALUES ($1, $2, 'Tor', 'detected')`, [waiting.id, updateId]);
    return { c, agents: out };
  }
  const holdsOf = async (updateId) => (await q(`SELECT customer_id, reason FROM rmm_patch_holds WHERE update_id = $1 AND lifted_at IS NULL`, [updateId])).rows;
  const listening = (sinceMin) => {
    const st = intakeGuard.createState(ago(24 * 60));
    st.startupChecked = true;
    if (sinceMin !== null) st.listeningSince = ago(sinceMin);
    return st;
  };
  const siteSilent = (st, c, sinceMin) => st.siteOffline.set(`${c}:0`,
    { since: ago(sinceMin), silent: 4, total: 4, servers: 0, members: new Set(), customerId: c, locationId: null });

  test("N5: Gesundheits-Tor urteilt nicht bei gestörtem Eingang, in der Schonfrist, vor der ersten Bewertung; stiller Standort", async () => {
    const X = "88888888-2222-3333-4444-555555555555";
    const { c } = await silentAfterInstall("Kunde Eingang", X);

    const fresh = intakeGuard.createState(ago(1));
    assert.deepEqual(await patchEngine.evaluateGates(db.pool, { now, intakeState: fresh }), { held: 0, skipped: "startup" });
    const gap = listening(null);
    gap.gap = { kind: "total", since: ago(10), silent: 50, total: 50, customers: 5 };
    assert.deepEqual(await patchEngine.evaluateGates(db.pool, { now, intakeState: gap }), { held: 0, skipped: "gap" });
    assert.deepEqual(await patchEngine.evaluateGates(db.pool, { now, intakeState: listening(1) }), { held: 0, skipped: "grace" });
    // Wir hören erst seit 20 min wieder zu: „offline" zählt ab dann, nicht ab dem letzten Kontakt.
    assert.equal((await patchEngine.evaluateGates(db.pool, { now, intakeState: listening(20) })).held, 0);
    assert.equal((await holdsOf(X)).length, 0);

    // Standort verstummte 5 min nach der Installation: Patch-Verdacht → Halt.
    const suspect = listening(null);
    siteSilent(suspect, c, 170);
    const out = await patchEngine.evaluateGates(db.pool, { now, intakeState: suspect });
    assert.ok(out.held >= 1);
    const h = await holdsOf(X);
    assert.deepEqual(h.map((x) => x.customer_id), [c]);
    assert.match(h[0].reason, /3 von 3 Geräten auffällig.*3 Geräte danach offline/);
    // Anderer Kunde, Standort verstummte Stunden nach der Installation (Strom weg): unbekannt, kein Halt, kein Alarm.
    const Z = "55555555-2222-3333-4444-555555555555";
    const late = await silentAfterInstall("Kunde Stromausfall", Z, { installedMin: 600, seenMin: 595 });
    const power = listening(null);
    siteSilent(power, late.c, 100);
    await patchEngine.evaluateGates(db.pool, { now, intakeState: power });
    assert.equal((await holdsOf(Z)).length, 0);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE kind = 'patch-gate' AND customer_id = $1`, [late.c])).rows[0].n, 0);
    // Gegenprobe: ohne stillen Standort wären diese Geräte „seit der Installation nie gemeldet".
    await patchEngine.evaluateGates(db.pool, { now, intakeState: listening(null) });
    assert.equal((await holdsOf(Z)).length, 1);
  });

  test("N6: Wartung neutralisiert nur das Alarm-Kriterium — 2 von 22 hält nicht", async () => {
    const Y = "66666666-2222-3333-4444-555555555555";
    const c = await customer("Kunde Patchnacht", { patchRing: 0 });
    for (let i = 0; i < 2; i++) {
      const a = await agent(c);
      await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, attempts, last_attempt_at) VALUES ($1, $2, 'Nacht', '5066666', 'failed', 1, $3)`, [a.id, Y, ago(120)]);
    }
    const healthy = [];
    for (let i = 0; i < 20; i++) {
      const a = await agent(c);
      healthy.push(a);
      await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, installed_at) VALUES ($1, $2, 'Nacht', '5066666', 'installed', $3)`, [a.id, Y, ago(120)]);
    }
    const waiting = await agent(c);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status) VALUES ($1, $2, 'Nacht', 'detected')`, [waiting.id, Y]);
    // Drei „immer melden"-Alarme (z. B. Sicherheit) während der Patchnacht in Wartung.
    for (const a of healthy.slice(0, 3)) {
      await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, opened_at) VALUES ($1, $2, $3, 'Defender aus', 'error', $4)`,
        [c, a.general_device_id, a.hostname, ago(60)]);
    }
    // Nahtstellen R3, B6: die Checks laufen im Fenster weiter — gemessen und unter der Schwelle.
    const ck = (await q(`INSERT INTO rmm_checks (customer_id, name, type, severity, failure_threshold) VALUES ($1, 'Platte', 'disk_free_percent', 'error', 2) RETURNING id`, [c])).rows[0].id;
    for (const a of healthy) {
      await q(`INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_evaluated_at) VALUES ($1, $2, 0, $3)`, [ck, a.general_device_id, ago(5)]);
    }
    const mw = (await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, created_by) VALUES ('customer', $1, $2, now() + interval '2 hours', 'Patchnacht', 't') RETURNING id`, [c, ago(180)])).rows[0].id;
    await patchEngine.evaluateGates(db.pool, { now });
    assert.equal((await holdsOf(Y)).length, 0, "2 von 22: gemessen gesunde Geräte in Wartung bleiben im Nenner, ihre Alarme zählen nicht");
    // Gegenprobe: Fenster endete vor der Installation → die Alarme zählen, 5 von 22 hält an.
    await q(`UPDATE rmm_maintenance SET ends_at = $2 WHERE id = $1`, [mw, ago(150)]);
    await patchEngine.evaluateGates(db.pool, { now });
    const h = await holdsOf(Y);
    assert.equal(h.length, 1);
    assert.match(h[0].reason, /5 von 22 Geräten auffällig/);
  });

  test("B6: Wartung ohne Messung ist kein „gesund“ — Check über der Schwelle zählt wie ein Alarm", async () => {
    const setup = async (name, Y, state) => {
      const c = await customer(name, { patchRing: 0 });
      for (let i = 0; i < 2; i++) {
        const a = await agent(c);
        await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, attempts, last_attempt_at) VALUES ($1, $2, 'Nacht', '5077777', 'failed', 1, $3)`, [a.id, Y, ago(120)]);
      }
      const ck = (await q(`INSERT INTO rmm_checks (customer_id, name, type, severity, failure_threshold) VALUES ($1, 'Dienst', 'service_running', 'critical', 2) RETURNING id`, [c])).rows[0].id;
      for (let i = 0; i < 20; i++) {
        const a = await agent(c);
        await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, installed_at) VALUES ($1, $2, 'Nacht', '5077777', 'installed', $3)`, [a.id, Y, ago(120)]);
        const s = state(i);
        if (s) await q(`INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_evaluated_at) VALUES ($1, $2, $3, $4)`, [ck, a.general_device_id, s.failures, s.at]);
      }
      const waiting = await agent(c);
      await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status) VALUES ($1, $2, 'Nacht', 'detected')`, [waiting.id, Y]);
      await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, created_by) VALUES ('customer', $1, $2, now() + interval '2 hours', 'Patchnacht', 't')`, [c, ago(180)]);
    };
    // Keine Messung seit der Installation: 2 von 2 beurteilten Geräten gescheitert → Halt.
    const Y1 = "77777777-2222-3333-4444-555555555555";
    await setup("Kunde Wartung blind", Y1, () => ({ failures: 0, at: ago(300) }));
    await patchEngine.evaluateGates(db.pool, { now });
    const h1 = await holdsOf(Y1);
    assert.equal(h1.length, 1);
    assert.match(h1[0].reason, /2 von 2 Geräten auffällig.*20 ohne Urteil: 20 in Wartung ohne Messung/);
    // Gemessen, drei Geräte mit dem Dienst-Check über der Schwelle: 5 von 22 → Halt.
    const Y2 = "77777778-2222-3333-4444-555555555555";
    await setup("Kunde Wartung Checks", Y2, (i) => ({ failures: i < 3 ? 2 : 0, at: ago(5) }));
    await patchEngine.evaluateGates(db.pool, { now });
    const h2 = await holdsOf(Y2);
    assert.equal(h2.length, 1);
    assert.match(h2[0].reason, /5 von 22 Geräten auffällig/);
  });

  test("Check-Flag: PATCH ohne ignore_maintenance lässt den gespeicherten Wert unverändert", async () => {
    const c = await customer("Kunde Flag", {});
    const mk = async (body) => (await http("POST", "/api/rmm/checks", { name: "F", params: {}, severity: "error", failure_threshold: 1, customer_id: c, ...body })).body;
    const on = await mk({ type: "cpu_percent", params: { greaterThan: 90 }, ignore_maintenance: true });
    const off = await mk({ type: "firewall_off", ignore_maintenance: false });
    assert.deepEqual([on.ignore_maintenance, off.ignore_maintenance], [true, false]);
    for (const ck of [on, off]) {
      const r = await http("PATCH", `/api/rmm/checks/${ck.id}`, { name: "umbenannt", severity: "warning" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.ignore_maintenance, ck.ignore_maintenance);
    }
    const flipped = await http("PATCH", `/api/rmm/checks/${off.id}`, { ignore_maintenance: true });
    assert.equal(flipped.body.ignore_maintenance, true);
    await q(`UPDATE rmm_checks SET enabled = false WHERE customer_id = $1`, [c]);
  });
}
