// GET /api/general-devices/:id/detail gegen eine Wegwerf-Datenbank (Nachbesserung Welle H, Hinweis 8):
// mit rmm.view Messwerte, offene Alarme und der volle Verlauf wie bisher; ohne das Recht kommen
// `metrics: null`, `alerts: []` und nur die Änderungen an den Feldern des Geräts – Befehle, Alarm-
// bestätigungen und Fernsteuerung (audit_log.device_id) bleiben draußen. Dazu die Scan-Seite
// (lib/scan-routes.js) mit demselben Verlauf und die Bindung an den Kunden im SQL.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen.
// In scripts/ci.sh steht die Datei in der Liste der DB-Tests (kein -v nötig: sie liegt in lib/).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("../test-db");

if (!enabled) {
  test("device-detail-routes-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const { idParam } = require("../id-param");
  const detailRoutes = require("./device-detail-routes");
  const scanRoutes = require("./scan-routes");
  const { maskSecret } = require("../secret-routes");
  const { documentsFor } = require("../documents-routes");

  let db;
  let server;
  let base;
  const ids = {};

  // Rechte kommen im Test aus dem Kopf X-Test-Perms (kommagetrennt) – statt der Authentik-Gruppen in server.js.
  const permsOf = (req) => new Set(String(req.get("x-test-perms") || "").split(",").filter(Boolean));

  before(async () => {
    db = await freshDb();
    const app = express();
    app.param(["id"], idParam);
    detailRoutes.register(app, {
      pool: db.pool,
      getPermissions: (req) => { const set = permsOf(req); return { canViewSecrets: set.has("doku.secrets"), set }; },
      hasPermission: (req, name) => permsOf(req).has(name),
      maskSecret,
      documentsFor,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    const q = (sql, params) => db.pool.query(sql, params);
    ids.customer = (await q(`INSERT INTO customers (name, central_id) VALUES ('Detail GmbH', 'central-detail') RETURNING id`)).rows[0].id;
    ids.other = (await q(`INSERT INTO customers (name, central_id) VALUES ('Fremd GmbH', 'central-fremd') RETURNING id`)).rows[0].id;
    ids.location = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale') RETURNING id`, [ids.customer])).rows[0].id;
    ids.dev = (await q(
      `INSERT INTO general_devices (customer_id, name, geraetetyp, os, ip_adresse, location_id, bemerkungen, username, passwort)
       VALUES ($1, 'PC-DETAIL', 'PC', 'Windows 11 Pro', '10.0.0.7', $2, 'Hinter dem Tresen', 'admin', 'ENC:geheim') RETURNING id`,
      [ids.customer, ids.location])).rows[0].id;
    // Ein zweites Gerät mit demselben Namen bei einem anderen Kunden: dessen Verlauf gehört nie hierher.
    ids.devOther = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PC-DETAIL') RETURNING id`, [ids.other])).rows[0].id;
    ids.agent = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, agent_version, last_heartbeat_at, last_seen_at, clock_offset_seconds)
       VALUES ($1, $2, 'PC-DETAIL', 'hash-detail-1', 'active', true, '2.7.0', now(), now(), 45) RETURNING id`,
      [ids.customer, ids.dev])).rows[0].id;
    await q(
      `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, mem_percent, mem_total_gb, disks, logged_on_user, defender_ok, firewall_ok, bitlocker, pending_reboot)
       VALUES ($1, $2, now(), 7, 56, 16, '[{"drive":"C:","freeGb":201,"totalGb":476}]'::jsonb, 'DEMO\\pc-vogel', true, true, 'On', true)`,
      [ids.dev, ids.agent]);
    await q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, title, severity, status)
       VALUES ($1, $2, 'Neustart ausstehend', 'warning', 'open'), ($1, $2, 'Alt erledigt', 'warning', 'resolved')`,
      [ids.customer, ids.dev]);
    // Live-Inventar des Agenten und ein offener Vorschlag zur Datenpflege (Review Welle I: Inventar nur mit rmm.view,
    // der Vorschlag für jeden doku-Nutzer).
    await q(
      `INSERT INTO rmm_inventory_uploads (customer_id, agent_id, collector_version, payload)
       VALUES ($1, $2, '2.7.0', '{"server":{"manufacturer":"Lenovo","model":"ThinkCentre M70q"},"collector":{}}'::jsonb)`,
      [ids.customer, ids.agent]);
    await q(
      `INSERT INTO rmm_sync_suggestions (customer_id, general_device_id, agent_id, field_name, documented_value, detected_value, kind)
       VALUES ($1, $2, $3, 'os', 'Windows 10 Pro', 'Windows 11 Pro', 'conflict')`,
      [ids.customer, ids.dev, ids.agent]);
    // Verlauf: zwei Änderungen an den Feldern (beide Schreibweisen), drei RMM-Einträge mit device_id, einer bei fremdem Kunden.
    const audit = (customer, type, name, action, detail, deviceId, minutesAgo) => q(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, device_id, created_at)
       VALUES ($1, $2, $3, $4, $5, 'tech@example.test', $6, now() - make_interval(mins => $7))`,
      [customer, type, name, action, detail, deviceId, minutesAgo]);
    await audit(ids.customer, "general_device", "PC-DETAIL", "updated", "Standort gesetzt: Zentrale", null, 50);
    await audit(ids.customer, "general_devices", "PC-DETAIL", "created", "Aus einem gemeldeten Agenten angelegt", ids.dev, 40);
    await audit(ids.customer, "rmm_commands", "PC-DETAIL", "command-created", "RUN_POWERSHELL Get-Service", ids.dev, 30);
    await audit(ids.customer, "rmm_alerts", "PC-DETAIL", "alert-acknowledged", "Alarm bestätigt", ids.dev, 20);
    await audit(ids.customer, "rmm_agents", "PC-DETAIL", "remote-session", "Fernsteuerung gestartet", ids.dev, 10);
    await audit(ids.other, "rmm_commands", "PC-DETAIL", "command-created", "RUN_CMD fremder Kunde", ids.dev, 5);
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const get = async (path, perms = []) => {
    const r = await fetch(base + path, { headers: { "x-test-perms": perms.join(",") } });
    return { status: r.status, body: await r.json() };
  };
  const actions = (rows) => rows.map((x) => x.action).sort();

  test("mit rmm.view: Messwerte, offene Alarme und der volle Verlauf (Befehle, Alarme, Fernsteuerung) wie bisher", async () => {
    const r = await get(`/api/general-devices/${ids.dev}/detail`, ["rmm.view"]);
    assert.equal(r.status, 200);
    const b = r.body;
    assert.equal(b.device.name, "PC-DETAIL");
    assert.equal(b.metrics.cpu_percent, 7);
    assert.equal(b.metrics.mem_percent, 56);
    assert.equal(b.metrics.disks[0].drive, "C:");
    assert.equal(b.metrics.defender_ok, true);
    assert.equal(b.metrics.bitlocker, "On");
    assert.equal(b.metrics.logged_on_user, "DEMO\\pc-vogel");
    assert.equal(b.metrics.clock_skew_seconds, 45);
    assert.deepEqual(b.alerts.map((a) => a.title), ["Neustart ausstehend"], "nur offene Alarme");
    assert.deepEqual(actions(b.audit), ["alert-acknowledged", "command-created", "created", "remote-session", "updated"]);
    assert.ok(b.audit.every((x) => !/fremder Kunde/.test(x.detail)), "Verlauf bleibt am Kunden");
    assert.equal(b.agent.hostname, "PC-DETAIL");
    assert.equal(b.agent.agent_version, "2.7.0");
    assert.equal(b.liveInventory.collector_version, "2.7.0");
    assert.equal(b.liveInventory.server.model, "ThinkCentre M70q");
    assert.deepEqual(b.suggestions.map((s) => s.detected_value), ["Windows 11 Pro"]);
  });

  test("ohne rmm.view: keine Messwerte, keine Alarme, nur die Änderungen an den Feldern – die Doku-Felder bleiben", async () => {
    const r = await get(`/api/general-devices/${ids.dev}/detail`, ["doku.write"]);
    assert.equal(r.status, 200);
    const b = r.body;
    assert.equal(b.metrics, null);
    assert.deepEqual(b.alerts, []);
    assert.deepEqual(actions(b.audit), ["created", "updated"], "beide Schreibweisen des Datensatztyps, keine Befehle");
    const json = JSON.stringify(b);
    for (const leak of ["command-created", "alert-acknowledged", "remote-session", "Get-Service", "pc-vogel", "Neustart ausstehend", "fremder Kunde"]) {
      assert.ok(!json.includes(leak), `Antwort enthält ${leak}`);
    }
    // Was die Dokumentation selbst weiß, bleibt.
    assert.equal(b.device.name, "PC-DETAIL");
    assert.equal(b.device.location_name, "Zentrale");
    assert.equal(b.device.bemerkungen, "Hinter dem Tresen");
    assert.equal(b.device.ip_adresse, "10.0.0.7");
    // Review Welle I: Agent im Kopf und Live-Inventar sind RMM-Angaben (wie auf der Scan-Seite) — die Vorschläge bleiben.
    assert.equal(b.agent, null);
    assert.equal(b.liveInventory, null);
    for (const leak of ["2.7.0", "ThinkCentre", "Lenovo", "agent_version", "last_heartbeat_at"]) {
      assert.ok(!json.includes(leak), `Antwort enthält ${leak}`);
    }
    assert.deepEqual(b.suggestions.map((s) => s.detected_value), ["Windows 11 Pro"], "Vorschläge zur Datenpflege bleiben");
  });

  test("Zugangsdaten unverändert: Passwort nie im Klartext, Benutzername nur mit doku.secrets – mit und ohne RMM-Recht", async () => {
    for (const perms of [[], ["rmm.view"], ["doku.secrets"], ["rmm.view", "doku.secrets"]]) {
      const b = (await get(`/api/general-devices/${ids.dev}/detail`, perms)).body;
      assert.equal(b.device.passwort, "", perms.join());
      assert.equal(b.device.has_secret, true);
      assert.equal(b.device.username, perms.includes("doku.secrets") ? "admin" : "", perms.join());
      assert.equal(JSON.stringify(b).includes("ENC:geheim"), false);
    }
  });

  test("unbekanntes Gerät: 404; ungültige Kennung: 400 (idParam) – mit und ohne RMM-Recht", async () => {
    for (const perms of [[], ["rmm.view"]]) {
      assert.equal((await get(`/api/general-devices/999999/detail`, perms)).status, 404);
      assert.equal((await get(`/api/general-devices/abc/detail`, perms)).status, 400);
    }
  });

  test("Scan-Seite: derselbe Verlauf nach Recht – ohne rmm.view keine Befehle, mit dem Recht alles", async () => {
    const token = (await db.pool.query(`SELECT scan_token FROM general_devices WHERE id = $1`, [ids.dev])).rows[0].scan_token;
    const withRmm = await scanRoutes.loadScan(db.pool, token, { rmm: true });
    assert.deepEqual(actions(withRmm.activity), ["alert-acknowledged", "command-created", "created", "remote-session", "updated"]);
    assert.ok(withRmm.activity.every((x) => !/fremder Kunde/.test(x.detail)));
    const without = await scanRoutes.loadScan(db.pool, token, { rmm: false });
    assert.deepEqual(actions(without.activity), ["created", "updated"]);
    assert.equal(without.rmm, null);
    // Die Obergrenze der Scan-Seite bleibt bei fünf.
    for (let i = 0; i < 8; i++) {
      await db.pool.query(
        `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, 'general_device', 'PC-DETAIL', 'updated', $2, 'tech@example.test')`,
        [ids.customer, `Änderung ${i}`]);
    }
    assert.equal((await scanRoutes.loadScan(db.pool, token, { rmm: false })).activity.length, 5);
    assert.equal((await scanRoutes.loadScan(db.pool, token, { rmm: true })).activity.length, 5);
  });
}
