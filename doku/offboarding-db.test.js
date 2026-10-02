// Offboarding gegen eine Wegwerf-Datenbank (Paket rmm-p1-offboarding, Migration 045):
// Techniker scheidet aus (Übersicht, Fernsteuerung entziehen, Jobs/Regeln/Alarme übergeben,
// „rotieren empfohlen", LAPS) und Kunde kündigt (Checkliste, Massenaktion Deinstallation).
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("offboarding-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const offboarding = require("./offboarding-routes");
  const meshUsers = require("./lib/mesh-users");
  const secretHistory = require("./lib/secret-history");
  const { encryptField, fieldAad } = require("./crypto-fields");

  let db, server, base, customerId, agentId, agentOldId, agentNewId, credId, alertId, jobId, ruleId;
  const audits = [];
  const meshOps = [];
  let admin = true;
  // P13: Export-Paket im Kundenstamm (gemockt) und Ereignis customer.offboarded (gemockt).
  let pkgState = { available: false, reason: "kein Kundenstamm im Test" };
  const emitted = [];
  const ALICE = { uid: "a1a1a1a1a1a1ffff", username: "alice", email: "alice@example.test", name: "Alice Ausscheid", active: false };

  const logAudit = async (dbc, e) => {
    audits.push(e);
    await dbc.query(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, agent_id, record_table, record_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [e.customerId || null, e.entityType, e.entityName || "", e.action, e.detail || "", e.actor || "", Number.isInteger(e.agentId) ? e.agentId : null,
       e.recordTable || null, Number.isInteger(e.recordId) ? e.recordId : null]);
  };
  const mesh = {
    async withSession(fn) {
      return fn({
        async ensureUser(u) { meshOps.push(["ensureUser", u]); },
        async setDeviceRights(u, n, r) { meshOps.push(["rights", u, n, r]); },
        endDesktop(u, n) { meshOps.push(["endDesktop", u, n]); },
        async deleteUser(u) { meshOps.push(["deleteUser", u]); return "deleted"; },
      });
    },
  };
  const secretKinds = new Map([["access_credentials", { table: "access_credentials", field: "passwort", entityLabel: "Zugangsdaten", base: "/api/access-credentials/:id" }]]);

  async function call(method, url, body) {
    const res = await fetch(base + url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { text }; }
    return { status: res.status, data };
  }

  before(async () => {
    db = await freshDb();
    const q = (sql, p) => db.pool.query(sql, p);
    customerId = (await q(`INSERT INTO customers (name) VALUES ('Kunde Abbau GmbH') RETURNING id`)).rows[0].id;
    const mkAgent = async (host, version, node) => {
      const dev = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, host])).rows[0].id;
      return (await q(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, agent_version, mesh_node_id, last_seen_at)
         VALUES ($1, $2, $3, md5($3), 'active', true, $4, $5, now()) RETURNING id`, [customerId, dev, host, version, node])).rows[0].id;
    };
    agentId = await mkAgent("PC-LAPS", "2.6.0", "node//laps");
    agentOldId = await mkAgent("PC-ALT", "2.3.0", "");
    agentNewId = await mkAgent("PC-NEU", "2.7.0", "");
    credId = (await q(`INSERT INTO access_credentials (customer_id, anwendung, passwort) VALUES ($1, 'Firewall', $2) RETURNING id`,
      [customerId, encryptField("alt-geheim", fieldAad("access_credentials", "passwort", customerId))])).rows[0].id;
    // Aufgedeckt: Zugangsdatum (mit Datensatzbezug), LAPS eines Geräts, ein Altbestand ohne Bezug.
    await logAudit(db.pool, { customerId, entityType: "access_credentials", entityName: "Firewall", action: "secret-revealed", actor: ALICE.email, recordTable: "access_credentials", recordId: credId });
    await logAudit(db.pool, { customerId, entityType: "access_credentials", entityName: "Firewall", action: "secret-copied", actor: ALICE.email, recordTable: "access_credentials", recordId: credId });
    await logAudit(db.pool, { customerId, entityType: "rmm_device_secrets", entityName: "PC-LAPS", action: "secret-revealed", actor: ALICE.email, agentId, detail: "LAPS-Kennwort Administrator angezeigt" });
    await logAudit(db.pool, { customerId, entityType: "it_users", entityName: "Chef", action: "secret-revealed", actor: ALICE.email });
    await logAudit(db.pool, { customerId, entityType: "access_credentials", entityName: "Alt", action: "secret-revealed", actor: "bob@example.test", recordTable: "access_credentials", recordId: credId });
    jobId = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, created_by) VALUES ($1, 'Nachtwartung', '[]', '{}', '{"kind":"daily","time":"02:00"}', $2) RETURNING id`, [customerId, ALICE.email])).rows[0].id;
    await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, created_by) VALUES ($1, 'Von Hand', '[]', '{}', $2)`, [customerId, ALICE.email]);
    ruleId = (await q(`INSERT INTO rmm_notification_rules (name, channel, recipients, created_by) VALUES ('Bereitschaft', 'email', 'team@example.test, Alice@Example.test', 'admin@example.test') RETURNING id`)).rows[0].id;
    await q(`INSERT INTO rmm_notification_rules (name, channel, recipients, created_by) VALUES ('Privat', 'ntfy', 'alice-handy', $1)`, [ALICE.email]);
    alertId = (await q(`INSERT INTO rmm_alerts (customer_id, title, severity, status, assignee) VALUES ($1, 'Platte voll', 'error', 'open', 'alice') RETURNING id`, [customerId])).rows[0].id;
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, ends_at, reason, created_by) VALUES ('customer', $1, now() + interval '2 hours', 'Umzug', $2)`, [customerId, ALICE.email]);
    // Wochenserie von Alice (Serienzeile + zwei Termine): in der Übersicht erscheint die Serie einmal, nicht ihre Termine.
    const seriesId = "5e5e5e5e-0000-4000-8000-00000000a11c";
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, created_by, recurrence, series_id)
             VALUES ('customer', $1, now() - interval '3 days', now() - interval '3 days' + interval '3 hours', 'Patchtag', $2, $3::jsonb, $4)`,
      [customerId, ALICE.email, JSON.stringify({ weekdays: [7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null }), seriesId]);
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, starts_at, ends_at, reason, created_by, series_id)
             SELECT 'customer', $1, now() + (g || ' days')::interval, now() + (g || ' days')::interval + interval '3 hours', 'Patchtag', $2, $3::uuid FROM generate_series(1, 2) g`,
      [customerId, ALICE.email, seriesId]);
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash, token_enc, created_by) VALUES ($1, 'Standard', md5('x'), '', 'admin')`, [customerId]);
    // Fernsteuerung: Alice hat ein Konto und ein gültiges Recht.
    await meshUsers.openGrant(db.pool, mesh, { identity: ALICE, agent: { id: agentId, customer_id: customerId, mesh_node_id: "node//laps" }, mode: "desktop", sessionId: null, actor: ALICE.email });

    const app = express();
    app.use(express.json());
    ["get", "post"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (qq, s, n) => Promise.resolve(h(qq, s, n)).catch(n) : h)));
    });
    offboarding.register(app, {
      pool: db.pool, isAdminReq: () => admin, logAudit, currentUser: () => "admin@example.test", mesh, meshUsers, secretKinds,
      fetchUsers: async () => [ALICE, { uid: "b0b0b0b0b0b0", username: "bob", name: "Bob", email: "bob@example.test", active: true }],
      fetchExternal: async (appName, user) => ({ available: true, count: 1, items: [{ title: `${appName} von ${user}`, url: "https://x/#/1" }], listUrl: "https://x/#/?assignee=" + user }),
      exportPackage: async () => pkgState,
      emitEvent: async (event) => { emitted.push(event); return { ok: true }; },
    });
    app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    if (server) server.close();
    if (db) await db.drop();
  });

  test("nur Admins", async () => {
    admin = false;
    try {
      assert.equal((await call("GET", "/api/offboarding/person?user=alice")).status, 403);
      assert.equal((await call("POST", "/api/customers/1/decommission/uninstall", {})).status, 403);
    } finally { admin = true; }
  });

  test("Übersicht: Konto, Fernsteuerung, Jobs mit Zeitplan, Regeln, Wartung, Alarme, Geheimnisse, Tickets", async () => {
    const r = await call("GET", "/api/offboarding/person?user=alice");
    assert.equal(r.status, 200);
    assert.equal(r.data.person.active, false);
    assert.equal(r.data.person.known, true);
    assert.equal(r.data.person.keys, undefined);
    assert.equal(r.data.remote.meshUsers[0].meshUser, "user//t-a1a1a1a1a1a1");
    assert.equal(r.data.remote.grants.length, 1);
    assert.deepEqual(r.data.jobs.map((j) => j.name), ["Nachtwartung"], "nur Jobs mit Zeitplan");
    const rules = Object.fromEntries(r.data.rules.map((x) => [x.name, x]));
    assert.equal(rules.Bereitschaft.matchesRecipient, true);
    assert.equal(rules.Privat.reviewRecipient, true);
    assert.equal(r.data.maintenance.length, 2, "ein Einzelfenster und die Serie — nicht ihre Termine");
    assert.deepEqual(r.data.maintenance.map((m) => m.series).sort(), ["", "wöchentlich So 02:00–05:00 (3 h)"]);
    assert.equal(r.data.maintenance.every((m) => m.recurrence === undefined), true, "der Rohwert bleibt im Server");
    assert.deepEqual(r.data.alerts.map((a) => a.id), [alertId]);
    const rec = r.data.secrets.records;
    assert.equal(rec.length, 1);
    assert.equal(rec[0].recordId, credId);
    assert.equal(rec[0].count, 2, "aufgedeckt + kopiert");
    assert.equal(rec[0].flagged, false);
    assert.equal(r.data.secrets.devices.length, 1);
    assert.deepEqual(r.data.secrets.devices[0].kinds, ["laps"]);
    assert.equal(r.data.secrets.devices[0].lapsRotatable, false, "LAPS-Richtlinie ist aus");
    assert.match(r.data.secrets.devices[0].lapsReason, /Richtlinie/);
    assert.equal(r.data.secrets.unmatchedCount, 1);
    assert.equal(r.data.external.tickets.count, 1);
    assert.match(r.data.external.runbooks.listUrl, /assignee=alice/);
  });

  test("Fernsteuerung entziehen: Mesh-Konto gelöscht, Desktop getrennt, Verlauf", async () => {
    meshOps.length = 0;
    const r = await call("POST", "/api/offboarding/revoke-remote", { user: "alice" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.results.map((x) => [x.meshUser, x.deleted]), [["user//t-a1a1a1a1a1a1", true]]);
    assert.ok(meshOps.some((o) => o[0] === "endDesktop"));
    assert.deepEqual(meshOps.at(-1), ["deleteUser", "user//t-a1a1a1a1a1a1"]);
    const after = await call("GET", "/api/offboarding/person?user=alice");
    assert.equal(after.data.remote.grants.length, 0);
    assert.ok(after.data.remote.meshUsers[0].deletedAt);
    assert.ok(audits.some((a) => a.action === "offboarding-remote"));
  });

  test("Jobs übergeben und pausieren, fremde IDs werden ignoriert", async () => {
    assert.equal((await call("POST", "/api/offboarding/jobs", { user: "alice", action: "transfer", ids: [jobId], to: "" })).status, 400);
    const t = await call("POST", "/api/offboarding/jobs", { user: "alice", action: "transfer", ids: [jobId, 99999], to: "bob@example.test" });
    assert.equal(t.data.updated, 1);
    const row = (await db.pool.query(`SELECT owner, enabled, created_by FROM rmm_jobs WHERE id = $1`, [jobId])).rows[0];
    assert.deepEqual([row.owner, row.enabled, row.created_by], ["bob@example.test", true, ALICE.email], "created_by bleibt Geschichte");
    // Nach der Übergabe gehört der Job nicht mehr zu Alice.
    const again = await call("GET", "/api/offboarding/person?user=alice");
    assert.equal(again.data.jobs.length, 0);
    const bob = await call("GET", "/api/offboarding/person?user=bob");
    assert.deepEqual(bob.data.jobs.map((j) => j.id), [jobId]);
    const p = await call("POST", "/api/offboarding/jobs", { user: "bob", action: "pause", ids: [jobId] });
    assert.equal(p.data.updated, 1);
    assert.equal((await db.pool.query(`SELECT enabled FROM rmm_jobs WHERE id = $1`, [jobId])).rows[0].enabled, false);
  });

  test("Alarmregeln: Adresse ersetzen bzw. abschalten", async () => {
    assert.equal((await call("POST", "/api/offboarding/rules", { user: "alice", action: "replace", ids: [ruleId], to: "kein-mail" })).status, 400);
    const r = await call("POST", "/api/offboarding/rules", { user: "alice", action: "replace", ids: [ruleId], to: "bereitschaft@example.test" });
    assert.equal(r.data.updated, 1);
    assert.equal((await db.pool.query(`SELECT recipients FROM rmm_notification_rules WHERE id = $1`, [ruleId])).rows[0].recipients, "team@example.test, bereitschaft@example.test");
    const priv = (await db.pool.query(`SELECT id FROM rmm_notification_rules WHERE name = 'Privat'`)).rows[0].id;
    const d = await call("POST", "/api/offboarding/rules", { user: "alice", action: "disable", ids: [priv] });
    assert.equal(d.data.updated, 1);
    assert.equal((await db.pool.query(`SELECT enabled FROM rmm_notification_rules WHERE id = $1`, [priv])).rows[0].enabled, false);
  });

  test("Alarme umhängen", async () => {
    const r = await call("POST", "/api/offboarding/alerts", { user: "alice", ids: [alertId], to: "bob" });
    assert.equal(r.data.updated, 1);
    assert.equal((await db.pool.query(`SELECT assignee FROM rmm_alerts WHERE id = $1`, [alertId])).rows[0].assignee, "bob");
  });

  test("Rotieren empfohlen: markieren, doppelt egal, neuer Wert hakt ab", async () => {
    const r = await call("POST", "/api/offboarding/flag-secrets", { user: "alice", records: [{ table: "access_credentials", recordId: credId }, { table: "it_users", recordId: 1 }] });
    assert.equal(r.data.flagged, 1);
    assert.equal((await call("POST", "/api/offboarding/flag-secrets", { user: "alice", records: [{ table: "access_credentials", recordId: credId }] })).data.flagged, 0);
    const flag = (await db.pool.query(`SELECT * FROM secret_rotation_flags WHERE cleared_at IS NULL`)).rows;
    assert.equal(flag.length, 1);
    assert.match(flag[0].reason, /2× aufgedeckt/);
    const view = await call("GET", "/api/offboarding/person?user=alice");
    assert.equal(view.data.secrets.records[0].flagged, true);
    // Neuer Wert gespeichert (derselbe Weg wie beim Bearbeiten) → Markierung erledigt.
    const old = (await db.pool.query(`SELECT passwort FROM access_credentials WHERE id = $1`, [credId])).rows[0].passwort;
    await secretHistory.recordChange(db.pool, { customerId, table: "access_credentials", recordId: credId, field: "passwort", oldEnc: old, newPlain: "neu-geheim", actor: "bob@example.test" });
    const cleared = (await db.pool.query(`SELECT cleared_at, cleared_by FROM secret_rotation_flags WHERE id = $1`, [flag[0].id])).rows[0];
    assert.ok(cleared.cleared_at);
    assert.match(cleared.cleared_by, /neuer Wert/);
  });

  test("LAPS rotieren: Richtlinie aus → je Gerät ein verständlicher Grund, kein Befehl", async () => {
    const r = await call("POST", "/api/offboarding/laps-rotate", { user: "alice", agentIds: [agentId, agentOldId] });
    assert.equal(r.status, 200);
    assert.equal(r.data.results.length, 1, "nur Geräte, deren LAPS er gesehen hat");
    assert.equal(r.data.results[0].ok, false);
    assert.match(r.data.results[0].error, /Richtlinie/);
  });

  test("Kunde abbauen: Checkliste, Deinstallation nur mit Kundennamen, Agent 2.7 über UNINSTALL_AGENT (agent-lifecycle)", async () => {
    const g = await call("GET", `/api/customers/${customerId}/decommission`);
    assert.equal(g.status, 200);
    assert.equal(g.data.steps.length, offboarding.DECOMMISSION_STEPS.length);
    assert.equal(g.data.agents.length, 3);
    const ready = Object.fromEntries(g.data.agents.map((a) => [a.hostname, a]));
    assert.equal(ready["PC-NEU"].uninstallReady, true, "Agent 2.7 kann sich selbst entfernen");
    for (const h of ["PC-LAPS", "PC-ALT"]) assert.match(ready[h].uninstallReason, /2.7.0/);
    assert.equal(g.data.agentsSeenThisMonth, 3);

    assert.equal((await call("POST", `/api/customers/${customerId}/decommission/uninstall`, { confirm: "falsch", agent: true })).status, 400);
    const u = await call("POST", `/api/customers/${customerId}/decommission/uninstall`, { confirm: "Kunde Abbau GmbH", mesh: true, agent: true });
    assert.equal(u.status, 200);
    const laps = u.data.results.find((x) => x.agentId === agentId);
    assert.equal(laps.mesh.ok, true, "REMOTE_UNINSTALL für das Gerät mit Fernsteuerung");
    assert.equal(laps.agent.ok, false);
    assert.match(laps.agent.error, /2.7.0/);
    const neu = u.data.results.find((x) => x.agentId === agentNewId);
    assert.equal(neu.agent.ok, true, "UNINSTALL_AGENT für den 2.7-Agenten angelegt");
    const old = u.data.results.find((x) => x.agentId === agentOldId);
    assert.equal(old.mesh, null, "ohne Fernsteuerung nichts zu entfernen");
    const cmds = (await db.pool.query(`SELECT type, source FROM rmm_commands WHERE customer_id = $1`, [customerId])).rows;
    assert.deepEqual(cmds.map((c) => c.type).sort(), ["REMOTE_UNINSTALL", "UNINSTALL_AGENT"]);
    const un = (await db.pool.query(`SELECT params FROM rmm_commands WHERE type = 'UNINSTALL_AGENT'`)).rows[0];
    assert.deepEqual(un.params, { hostname: "PC-NEU" }, "derselbe Befehl wie am einzelnen Gerät");
    const again = await call("POST", `/api/customers/${customerId}/decommission/uninstall`, { confirm: "Kunde Abbau GmbH", mesh: false, agent: true });
    assert.match(again.data.results.find((x) => x.agentId === agentNewId).agent.error, /bereits angefordert/);

    const s = await call("POST", `/api/customers/${customerId}/decommission/steps/export`, { done: true, note: "ZIP per Mail" });
    assert.equal(s.status, 200);
    const g2 = await call("GET", `/api/customers/${customerId}/decommission`);
    const exp = g2.data.steps.find((x) => x.key === "export");
    assert.ok(exp.done_at);
    assert.equal(exp.note, "ZIP per Mail");
    await call("POST", `/api/customers/${customerId}/decommission/steps/export`, { done: false });
    assert.equal((await call("GET", `/api/customers/${customerId}/decommission`)).data.steps.find((x) => x.key === "export").done_at, undefined);
    assert.equal((await call("POST", `/api/customers/${customerId}/decommission/steps/quatsch`, { done: true })).status, 404);

    const p = await call("POST", `/api/customers/${customerId}/decommission/revoke-profiles`, {});
    assert.equal(p.status, 200);
    assert.equal(p.data.revoked, 1);
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_enrollment_profiles WHERE customer_id = $1 AND revoked_at IS NULL`, [customerId])).rows[0].n, 0);
  });

  test("P13: Export-Paket < 7 Tage hakt „export“ ab; vollständige Checkliste meldet customer.offboarded genau einmal", async () => {
    const central = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
    await db.pool.query(`UPDATE customers SET central_id = $1 WHERE id = $2`, [central, customerId]);
    await db.pool.query(`DELETE FROM customer_offboarding WHERE customer_id = $1`, [customerId]);
    pkgState = { available: true, latest: { createdAt: Date.now() - 3600 * 1000, downloadable: true }, fresh: true };
    const g = await call("GET", `/api/customers/${customerId}/decommission`);
    const exp = g.data.steps.find((x) => x.key === "export");
    assert.equal(exp.auto, true);
    assert.equal(exp.done_by, "Export-Paket");
    assert.deepEqual(exp.link, { app: "customers", path: `/#/kunden/${central}/export` });
    assert.equal(g.data.completed, false);
    const rest = offboarding.DECOMMISSION_STEPS.map((x) => x.key).filter((k) => k !== "export");
    let last;
    for (const key of rest) last = await call("POST", `/api/customers/${customerId}/decommission/steps/${key}`, { done: true });
    assert.equal(last.data.completed, true);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].type, "customer.offboarded");
    assert.equal(emitted[0].customer_id, central);
    const again = await call("GET", `/api/customers/${customerId}/decommission`);
    assert.equal(again.data.completed, true);
    assert.equal(again.data.steps.length, offboarding.DECOMMISSION_STEPS.length, "Merker erscheint nicht als Schritt");
    assert.equal(emitted.length, 1, "kein zweites Ereignis");
    await call("POST", `/api/customers/${customerId}/decommission/steps/trash`, { done: false });
    assert.equal((await call("GET", `/api/customers/${customerId}/decommission`)).data.completed, false);
    await call("POST", `/api/customers/${customerId}/decommission/steps/trash`, { done: true });
    assert.equal(emitted.length, 2, "nach Wieder-Öffnen und erneutem Abschluss ein neues Ereignis");
    pkgState = { available: true, latest: { createdAt: Date.now() - 8 * 24 * 3600 * 1000 }, fresh: false };
    const stale = (await call("GET", `/api/customers/${customerId}/decommission`)).data.steps.find((x) => x.key === "export");
    assert.equal(stale.auto, undefined, "älter als 7 Tage hakt nicht ab");
    pkgState = { available: false, reason: "kein Kundenstamm im Test" };
  });
}
