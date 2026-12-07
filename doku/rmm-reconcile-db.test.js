// RMM › Abgleich (Paket P6, Migration 060) gegen eine Wegwerf-Datenbank: Vorschläge (Seriennummer,
// Hostname, MAC, nur gleicher Kunde), Verknüpfungsregeln (fremder Kunde, Quarantäne, doppelt → 409),
// Gerät aus Agent, Ausnahme „ohne Agent (begründet)", Abdeckungszahlen, Konflikt behalten/umhängen,
// Summary-Kachel und Attention-Eintrag. Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-reconcile-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const R = require("./lib/rmm-reconcile");
  const central = require("./central-customers");

  let db, server, base;
  const ids = {};
  const q = (sql, params) => db.pool.query(sql, params);
  let seq = 0;

  async function logAudit(client, a) {
    await client.query(
      `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor, device_id, agent_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [a.customerId || null, a.customerName || "", a.entityType, a.entityName || "", a.action, a.detail || "", a.actor || "",
        Number.isInteger(a.deviceId) ? a.deviceId : null, Number.isInteger(a.agentId) ? a.agentId : null]);
  }

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    const perms = (req) => String(req.get("x-perms") ?? "rmm.view,rmm.agent.link").split(",");
    const requirePermission = (req, res, name) => {
      if (perms(req).includes(name)) return true;
      res.status(403).json({ error: "Dafür fehlt das Recht." });
      return false;
    };
    require("./rmm/rmm-reconcile-routes").register(app, {
      pool: db.pool, requirePermission, hasPermission: (req, name) => perms(req).includes(name),
      logAudit, currentUser: () => "tester@example.test",
    });
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    await seed();
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  async function call(method, path, body, headers = {}) {
    const r = await fetch(base + path, {
      method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }
  const link = (agentId, deviceKey, headers) => call("POST", `/api/rmm/agents/${agentId}/link`, { deviceKey }, headers);

  async function customer(name, { deleted = false, central = null } = {}) {
    return (await q(`INSERT INTO customers (name, deleted_at, central_id) VALUES ($1, $2, $3) RETURNING id`, [name, deleted ? new Date() : null, central])).rows[0].id;
  }
  async function gdev(cid, name, typ, extra = {}) {
    return (await q(
      `INSERT INTO general_devices (customer_id, name, geraetetyp, os, serial, mac_adresse, machine_guid) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [cid, name, typ, extra.os || "", extra.serial || "", extra.mac || "", extra.guid || ""])).rows[0].id;
  }
  async function agent(cid, host, o = {}) {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, os, serial, mac_address, machine_guid,
                               detected_role, device_type, last_seen_at, link_conflict_device_id, link_conflict_at, retired_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), $12, $13, $14, $15) RETURNING id`,
      [cid, o.device || null, host, `rc-hash-${seq}`, o.status || "active", o.os || "Windows 11 Pro", o.serial || "", o.mac || "", o.guid || "",
        o.role || "", o.type || "", o.conflict || null, o.conflict ? new Date() : null, o.retired ? new Date() : null,
        o.retired ? new Date() : null])).rows[0].id;
  }

  async function seed() {
    ids.A = await customer("Muster GmbH", { central: "11111111-1111-4111-8111-aaaaaaaaaaaa" });
    ids.B = await customer("Beispiel AG");
    ids.T = await customer("Gelöscht AG", { deleted: true });
    ids.g1 = await gdev(ids.A, "PC-WEBER", "PC", { serial: "SN-1" });
    ids.g2 = await gdev(ids.A, "NB-X", "Notebook", { mac: "AA:BB:CC:00:00:02" });
    ids.g3 = await gdev(ids.A, "SRV-1", "Server");
    ids.g4 = await gdev(ids.A, "Drucker", "Drucker");
    ids.g5 = await gdev(ids.A, "NAS-1", "NAS");
    ids.g6 = await gdev(ids.A, "PC-LEER", "PC");
    ids.g7 = await gdev(ids.A, "PC-ALT", "PC", { guid: "GUID-ALT" });
    ids.gB1 = await gdev(ids.B, "PC-WEBER", "PC", { serial: "SN-1" });
    ids.gT1 = await gdev(ids.T, "PC-TOT", "PC");
    ids.a3 = await agent(ids.A, "SRV-1", { device: ids.g3 });
    // Unverknüpft, Seriennummer und Hostname passen zu g1 (und beim fremden Kunden zu gB1).
    ids.a1 = await agent(ids.A, "pc-weber.muster.local", { serial: "SN-1" });
    ids.a2 = await agent(ids.A, "NB-QUAR", { status: "quarantined" });
    ids.a4 = await agent(ids.B, "NB-NEU", { role: "windows-notebook", serial: "SN-B9", type: "notebook" });
    ids.a5 = await agent(ids.A, "PC-WEG", { status: "revoked", retired: true });
    ids.a6 = await agent(ids.A, "SRV-1-NEU", { conflict: ids.g3, mac: "aa-bb-cc-00-00-02" });
    ids.a7 = await agent(ids.A, "SRV-1-ZWEIT", { conflict: ids.g3 });
    ids.a8 = await agent(ids.A, "PC-ALT", { guid: "GUID-ALT" });
    ids.aT = await agent(ids.T, "PC-TOT");
  }

  test("Lesen: unverknüpfte Agenten nur aktiv, ohne Konflikt, lebende Kunden; Vorschläge nur im selben Kunden", async () => {
    const r = await call("GET", "/api/rmm/reconcile");
    assert.equal(r.status, 200);
    const un = new Map(r.body.unlinked.map((a) => [a.id, a]));
    assert.deepEqual([...un.keys()].sort((x, y) => x - y), [ids.a1, ids.a4, ids.a8].sort((x, y) => x - y));
    const s = un.get(ids.a1).suggestions;
    assert.equal(s[0].deviceKey, `g${ids.g1}`);
    assert.equal(s[0].strength, "hoch");
    assert.deepEqual(s[0].reasons.map((x) => x.word), ["Seriennummer stimmt", "Hostname stimmt"]);
    assert.ok(!s.some((x) => x.deviceId === ids.gB1), "Gerät eines anderen Kunden");
    assert.deepEqual(un.get(ids.a4).suggestions, []);
    assert.equal(un.get(ids.a4).newType, "Notebook");
    // Mit rmm.agent.link die Seriennummer, ohne nicht (Befund 5).
    assert.equal(un.get(ids.a1).serial, "SN-1");
    const ro = await call("GET", "/api/rmm/reconcile", undefined, { "x-perms": "rmm.view" });
    assert.ok(!("serial" in ro.body.unlinked[0]));
    assert.equal(ro.body.rights.edit, false);
  });

  test("Lesen: verwaiste Geräte nur Arbeitsplatz/Notebook/Server ohne aktiven Agenten; Konflikte mit beiden Seiten", async () => {
    const r = await call("GET", `/api/rmm/reconcile?customerId=${ids.A}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.orphaned.map((d) => d.name).sort(), ["NB-X", "PC-ALT", "PC-LEER", "PC-WEBER"]);
    assert.equal(r.body.orphaned.find((d) => d.name === "NB-X").kind, "Notebook");
    assert.deepEqual(r.body.coverage, { withAgent: 1, total: 5, exempt: 0, orphaned: 4 });
    const c = r.body.conflicts.find((x) => x.agent.id === ids.a6);
    assert.equal(c.device.key, `g${ids.g3}`);
    assert.equal(c.current.id, ids.a3);
    assert.equal(c.current.hostname, "SRV-1");
    assert.equal(r.body.counts.conflicts, 2);
    assert.ok(r.body.freeDevices[ids.A].some((d) => d.id === ids.g6));
    assert.ok(!r.body.freeDevices[ids.A].some((d) => d.id === ids.g3), "belegtes Gerät ist nicht frei");
    assert.equal((await call("GET", `/api/rmm/reconcile?customerId=${ids.T}`)).status, 404, "Kunde im Papierkorb");
  });

  test("Verknüpfen: fremder Kunde, Quarantäne, belegtes Gerät, außer Betrieb → 409 mit Grund", async () => {
    let r = await link(ids.a1, `g${ids.gB1}`);
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "customer");
    r = await link(ids.a2, `g${ids.g6}`);
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "quarantined");
    r = await link(ids.a1, `g${ids.g3}`);
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "taken");
    assert.match(r.body.error, /SRV-1/);
    r = await link(ids.a5, `g${ids.g6}`);
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "retired");
    assert.equal((await link(ids.a1, `g${ids.g1}`, { "x-perms": "rmm.view" })).status, 403);
    assert.equal((await link(999999, `g${ids.g1}`)).status, 404);
    assert.equal((await link(ids.a1, "g999999")).status, 404);
    const row = (await q(`SELECT general_device_id FROM rmm_agents WHERE id = $1`, [ids.a1])).rows[0];
    assert.equal(row.general_device_id, null, "nichts geschrieben");
  });

  test("Verknüpfen: Vorschlag übernehmen, auditiert; zweites Mal → 409 (schon verknüpft)", async () => {
    // Eine alte Ausnahme fällt mit dem Agenten weg.
    await q(`UPDATE general_devices SET rmm_exempt = true, rmm_exempt_reason = 'alt', rmm_exempt_at = now() WHERE id = $1`, [ids.g1]);
    const r = await link(ids.a1, `g${ids.g1}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deviceKey, `g${ids.g1}`);
    const a = (await q(`SELECT general_device_id FROM rmm_agents WHERE id = $1`, [ids.a1])).rows[0];
    assert.equal(a.general_device_id, ids.g1);
    const d = (await q(`SELECT rmm_exempt, rmm_exempt_reason FROM general_devices WHERE id = $1`, [ids.g1])).rows[0];
    assert.deepEqual([d.rmm_exempt, d.rmm_exempt_reason], [false, ""]);
    const audit = (await q(`SELECT entity_type, action, agent_id, device_id, actor FROM audit_log WHERE agent_id = $1`, [ids.a1])).rows;
    assert.ok(audit.some((x) => x.action === "linked" && x.device_id === ids.g1 && x.actor === "tester@example.test"), JSON.stringify(audit));
    const again = await link(ids.a1, `g${ids.g6}`);
    assert.equal(again.status, 409);
    assert.equal(again.body.reason, "linked");
  });

  test("Gerät aus Agent anlegen: Name = Hostname, Typ aus der Rolle, Seriennummer, Betriebssystem; sofort verknüpft", async () => {
    const r = await call("POST", `/api/rmm/agents/${ids.a4}/create-device`, {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = (await q(`SELECT * FROM general_devices WHERE id = $1`, [r.body.deviceId])).rows[0];
    assert.equal(d.customer_id, ids.B);
    assert.equal(d.name, "NB-NEU");
    assert.equal(d.geraetetyp, "Notebook");
    assert.equal(d.serial, "SN-B9");
    assert.equal(d.os, "Windows 11 Pro");
    const a = (await q(`SELECT general_device_id FROM rmm_agents WHERE id = $1`, [ids.a4])).rows[0];
    assert.equal(a.general_device_id, d.id);
    const audit = (await q(`SELECT entity_type, action FROM audit_log WHERE device_id = $1 ORDER BY id`, [d.id])).rows;
    assert.deepEqual(audit.map((x) => `${x.entity_type}:${x.action}`), ["general_devices:created", "rmm_agents:linked"]);
    // Zweimal anlegen geht nicht (der Agent hängt jetzt an einem Gerät).
    assert.equal((await call("POST", `/api/rmm/agents/${ids.a4}/create-device`, {})).body.reason, "linked");
    // Quarantäne: nie.
    assert.equal((await call("POST", `/api/rmm/agents/${ids.a2}/create-device`, {})).body.reason, "quarantined");
  });

  test("Gerät aus Agent anlegen: gibt es das Gerät schon (Identität), 409 mit Verweis statt Dublette", async () => {
    const r = await call("POST", `/api/rmm/agents/${ids.a8}/create-device`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, "exists");
    assert.equal(r.body.existingDeviceKey, `g${ids.g7}`);
    const n = (await q(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1 AND name = 'PC-ALT'`, [ids.A])).rows[0].n;
    assert.equal(n, 1);
  });

  test("Ohne Agent (begründet): Gerät verschwindet aus der Liste, zählt als bewusst ohne; zurücknehmbar", async () => {
    const path = `/api/rmm/devices/g${ids.g6}/rmm-exempt`;
    assert.equal((await call("POST", path, { exempt: true, reason: "Messrechner ohne Netz" }, { "x-perms": "rmm.view" })).status, 403);
    let r = await call("POST", path, { exempt: true, reason: "  Messrechner ohne Netz  " });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = (await q(`SELECT rmm_exempt, rmm_exempt_reason, rmm_exempt_at FROM general_devices WHERE id = $1`, [ids.g6])).rows[0];
    assert.equal(d.rmm_exempt, true);
    assert.equal(d.rmm_exempt_reason, "Messrechner ohne Netz");
    assert.ok(d.rmm_exempt_at);
    const list = await call("GET", `/api/rmm/reconcile?customerId=${ids.A}`);
    assert.ok(!list.body.orphaned.some((x) => x.id === ids.g6));
    assert.equal(list.body.exempt.find((x) => x.id === ids.g6).rmm_exempt_reason, "Messrechner ohne Netz");
    assert.equal(list.body.coverage.exempt, 1);
    const audit = (await q(`SELECT action FROM audit_log WHERE device_id = $1 AND entity_type = 'general_devices'`, [ids.g6])).rows.map((x) => x.action);
    assert.deepEqual(audit, ["rmm-exempt"]);
    // Gerät mit Agent braucht keine Ausnahme; ein Drucker auch nicht.
    assert.equal((await call("POST", `/api/rmm/devices/g${ids.g3}/rmm-exempt`, { exempt: true, reason: "Server" })).status, 409);
    assert.equal((await call("POST", `/api/rmm/devices/g${ids.g4}/rmm-exempt`, { exempt: true, reason: "Drucker" })).status, 409);
    r = await call("POST", path, { exempt: false });
    assert.equal(r.status, 200);
    assert.equal((await q(`SELECT rmm_exempt FROM general_devices WHERE id = $1`, [ids.g6])).rows[0].rmm_exempt, false);
    await call("POST", path, { exempt: true, reason: "Messrechner ohne Netz" });
  });

  test("Konflikt: bestehende Verknüpfung behalten — der neue Agent steht danach unter „Unverknüpft“", async () => {
    const r = await call("POST", `/api/rmm/agents/${ids.a6}/conflict/keep`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const a = (await q(`SELECT general_device_id, link_conflict_device_id FROM rmm_agents WHERE id = $1`, [ids.a6])).rows[0];
    assert.deepEqual([a.general_device_id, a.link_conflict_device_id], [null, null]);
    const g3agent = (await q(`SELECT id FROM rmm_agents WHERE general_device_id = $1`, [ids.g3])).rows.map((x) => x.id);
    assert.deepEqual(g3agent, [ids.a3], "die bestehende Verknüpfung bleibt");
    const list = await call("GET", `/api/rmm/reconcile?customerId=${ids.A}`);
    assert.ok(list.body.unlinked.some((x) => x.id === ids.a6));
    assert.ok(!list.body.conflicts.some((x) => x.agent.id === ids.a6));
    // Ohne Konflikt gibt es nichts zu behalten.
    assert.equal((await call("POST", `/api/rmm/agents/${ids.a6}/conflict/keep`, {})).status, 409);
  });

  test("Konflikt: auf anderes Gerät umhängen — Marke weg, Agent am neuen Gerät; auf das belegte nicht", async () => {
    assert.equal((await link(ids.a7, `g${ids.g3}`)).body.reason, "taken");
    const r = await link(ids.a7, `g${ids.g2}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const a = (await q(`SELECT general_device_id, link_conflict_device_id FROM rmm_agents WHERE id = $1`, [ids.a7])).rows[0];
    assert.deepEqual([a.general_device_id, a.link_conflict_device_id], [ids.g2, null]);
  });

  test("Abdeckung: Zahlen je Kunde und verwaiste Geräte je Kunde", async () => {
    // A: g1 (a1), g2 (a7), g3 (a3) mit Agent; g6 bewusst ohne; g7 verwaist. Drucker/NAS zählen nicht.
    assert.deepEqual(await R.coverageForCustomer(db.pool, ids.A), { withAgent: 3, total: 5, exempt: 1, orphaned: 1 });
    // B: gB1 verwaist, das angelegte NB-NEU mit Agent.
    assert.deepEqual(await R.coverageForCustomer(db.pool, ids.B), { withAgent: 1, total: 2, exempt: 0, orphaned: 1 });
    const counts = await R.orphanCountsByCustomer(db.pool);
    assert.equal(counts.get(ids.A), 1);
    assert.equal(counts.get(ids.B), 1);
    assert.ok(!counts.has(ids.T), "Kunde im Papierkorb");
  });

  test("Summary-Kachel „RMM-Abdeckung“ (Zahl + Wort, Link in den Abgleich) und rmmCoverage", async () => {
    const summary = await central.buildSummary(db.pool, "11111111-1111-4111-8111-aaaaaaaaaaaa", {
      domain: "example.test", rmmCoverage: (id) => R.coverageForCustomer(db.pool, id),
    });
    const tile = summary.items.find((i) => i.label === "RMM-Abdeckung");
    assert.ok(tile, JSON.stringify(summary.items));
    assert.equal(tile.value, "3/5 Geräte · 1 ohne Agent · 1 bewusst ohne");
    assert.equal(tile.url, "https://doku.example.test/?customer=11111111-1111-4111-8111-aaaaaaaaaaaa#/rmm/abgleich");
    assert.deepEqual(summary.rmmCoverage, { withAgent: 3, total: 5, exempt: 1, orphaned: 1 });
  });

  test("Attention: mehr als drei verwaiste Geräte → ein Eintrag je Kunde mit Wochenschlüssel", async () => {
    for (const n of ["PC-A", "PC-B", "PC-C"]) await gdev(ids.A, n, "PC");
    const { items } = await central.buildAttention(db.pool, { domain: "example.test", rmmOrphanCounts: () => R.orphanCountsByCustomer(db.pool) });
    const mine = items.filter((i) => i.id.startsWith("doku:rmm-orphaned:"));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].problem, "4 Geräte ohne Agent");
    assert.equal(mine[0].severity, "info");
    assert.match(mine[0].id, new RegExp(`^doku:rmm-orphaned:${ids.A}:\\d{4}-W\\d{2}$`));
    assert.equal(mine[0].customer.id, "11111111-1111-4111-8111-aaaaaaaaaaaa");
  });
}
