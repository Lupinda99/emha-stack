// Gesundheit der Geräte (lib/rmm-health.js) gegen eine Wegwerf-Datenbank (Ninja-Umbau Welle 2, Paket C):
// die Abfragen für Agenten, Alarme, Updates, Inventar und die Überwachungen (Datensicherung, Virenschutz,
// Software-Updates) laufen echt; erwartet werden die Merker je Gerät und die Zahlen der Karte.
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("../test-db");

if (!enabled) {
  test("rmm-health-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const health = require("./rmm-health");
  let db;
  const ids = {};
  const q = (sql, params) => db.pool.query(sql, params);
  let seq = 0;

  const customer = async (name, deleted = false) => (await q(`INSERT INTO customers (name, deleted_at) VALUES ($1, $2) RETURNING id`, [name, deleted ? new Date() : null])).rows[0].id;
  const gdev = async (cid, name, kind = "Client", os = "Windows 11 Pro") =>
    (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os) VALUES ($1, $2, $3, $4) RETURNING id`, [cid, name, kind, os])).rows[0].id;
  const agent = async (cid, gid, host, minutesAgo, status = "active") => {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, agent_version, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, '2.7.3', now() - ($6 || ' minutes')::interval) RETURNING id`, [cid, gid, host, `health-hash-${seq}`, status, String(minutesAgo)])).rows[0].id;
  };

  before(async () => {
    db = await freshDb();
    ids.A = await customer("Alpha GmbH");
    ids.B = await customer("Beta AG");
    ids.T = await customer("Gelöscht AG", true);
    ids.g1 = await gdev(ids.A, "PC-1");
    ids.g2 = await gdev(ids.A, "SRV-1", "Server", "Windows Server 2022 Standard");
    ids.g3 = await gdev(ids.B, "PC-B1");
    ids.g4 = await gdev(ids.T, "PC-T1");
    ids.a1 = await agent(ids.A, ids.g1, "PC-1", 1);
    ids.a2 = await agent(ids.A, ids.g2, "SRV-1", 600);            // seit 10 h still: offline, Server
    ids.a3 = await agent(ids.B, ids.g3, "PC-B1", 2);
    ids.a4 = await agent(ids.A, null, "NB-NEU", 3, "quarantined"); // ohne Gerät, wartet auf Freigabe
    ids.a5 = await agent(ids.T, ids.g4, "PC-T1", 1);
    await q(`UPDATE rmm_agents SET approval_pending_at = now() WHERE id = $1`, [ids.a4]);
    // Alarme: der eines gelöschten Kunden zählt nirgends.
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, severity, status, kind, title)
             VALUES ($1, $2, 'critical', 'open', 'check', 'a'), ($1, $2, 'warning', 'acknowledged', 'check', 'b'),
                    ($1, $3, 'info', 'open', 'check', 'c'), ($4, $5, 'critical', 'open', 'check', 'd')`, [ids.A, ids.g1, ids.g2, ids.T, ids.g4]);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status)
             VALUES ($1, 'u1', 'T1', 'KB1', 'detected'), ($1, 'u2', 'T2', 'KB2', 'failed'), ($2, 'u3', 'T3', 'KB3', 'installing'), ($1, 'u4', 'T4', 'KB4', 'installed')`, [ids.a1, ids.a3]);
    await q(`INSERT INTO rmm_inventory_uploads (customer_id, source_host, status, payload) VALUES ($1, 'H1', 'pending', '{}'::jsonb), ($1, 'H2', 'done', '{}'::jsonb)`, [ids.B]);
    await q(`INSERT INTO rmm_backup_jobs (agent_id, job_key, product, name, last_run_at, last_result, last_success_at)
             VALUES ($1, 'k1', 'veeam_br', 'Job A', now() - interval '3 hours', 'failed', now() - interval '2 days')`, [ids.a1]);
    await q(`INSERT INTO rmm_av_agents (agent_id, last_result_at, products, defender) VALUES ($1, now(), '[]'::jsonb, '{}'::jsonb)`, [ids.a3]);
    await q(`INSERT INTO rmm_swupdate_state (agent_id, package_id, name, installed_version, available, status)
             VALUES ($1, 'Mozilla.Firefox', 'Firefox', '130', '131', 'detected'), ($1, 'Google.Chrome', 'Chrome', '1', '2', 'failed')`, [ids.a1]);
  });
  after(async () => { await db.drop(); });

  const flagsOf = (h, name) => (h.items.find((i) => i.name === name) || { flags: [] }).flags;

  test("Merker je Gerät aus allen Quellen, gelöschte Kunden fehlen", async () => {
    health.resetHealthCache();
    const h = await health.loadHealth(db.pool);
    assert.deepEqual(h.items.map((i) => i.name).sort(), ["PC-1", "PC-B1", "SRV-1"], "Gerät des gelöschten Kunden fehlt");
    const pc1 = flagsOf(h, "PC-1");
    for (const k of ["kritisch", "online", "updates", "wu-fehler", "backup", "sw-updates", "sw-fehler"]) assert.ok(pc1.includes(k), `PC-1: ${k}`);
    assert.ok(flagsOf(h, "PC-B1").includes("av-fehlt"), "Virenschutz: kein wirksamer Schutz");
    assert.deepEqual(flagsOf(h, "SRV-1"), ["offline", "server-offline"]);
    assert.deepEqual(h.available, { backup: true, av: true, sw: true });
  });

  test("Zahlen gesamt: Eimer, Agenten, Alarme, Einheiten", async () => {
    const s = health.summaryFor(await health.loadHealth(db.pool));
    assert.deepEqual(s.buckets, { ok: 0, warning: 1, critical: 1, offline: 1 });
    assert.deepEqual(s.agents, { total: 4, online: 3, service: 0, unlinked: 1, pending: 1, quarantined: 1 });
    assert.deepEqual(s.alerts, { critical: 1, warning: 1, info: 1, total: 3 });
    assert.equal(s.devices, 3, "Geräte des gelöschten Kunden zählen nicht");
    assert.equal(s.values.updates, 3, "Gerät × Update: erkannt + fehlgeschlagen + in Installation, nicht installiert");
    assert.equal(s.counts.updates, 2, "auf zwei Geräten");
    assert.equal(s.values["sw-updates"], 2);
    assert.equal(s.values.inventar, 1, "nur wartendes Inventar");
    assert.equal(s.values["ohne-geraet"], 1);
    assert.equal(s.values.freigabe, 1);
    assert.equal(s.values.quarantaene, 1);
    assert.equal(s.values["server-offline"], 1);
  });

  test("Kundenliste und Kundenbereich stimmen mit der Gesamtzahl überein", async () => {
    const h = await health.loadHealth(db.pool);
    const all = health.summaryFor(h);
    assert.deepEqual(all.customers.map((c) => c.name), ["Alpha GmbH", "Beta AG"], "offline zuerst; gelöschter Kunde fehlt");
    const a = health.summaryFor(h, ids.A);
    const b = health.summaryFor(h, ids.B);
    assert.equal(a.agentDevices + b.agentDevices, all.agentDevices);
    assert.equal(a.values.updates + b.values.updates, all.values.updates);
    assert.equal(a.alerts.total + b.alerts.total, all.alerts.total);
    assert.equal(b.values.inventar, 1);
    assert.equal(a.values.inventar, 0);
    assert.equal(a.customers, undefined);
  });
}
