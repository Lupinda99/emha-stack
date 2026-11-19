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
    // Inventar-Tiefe (Agent 2.9, lib/hardware-routes.js): dieselbe Rechte-Quelle wie oben.
    require("./hardware-routes").register(app, {
      pool: db.pool,
      requirePermission: (req, res, name) => {
        if (permsOf(req).has(name)) return true;
        res.status(403).json({ error: "Keine Berechtigung." });
        return false;
      },
    });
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

  // Nachbesserung Welle J (Befund 5): der Verlauf nannte in den Details interne Feldnamen („machine_guid: …“, „bemerkungen: …“,
  // „Passwort (general_devices.passwort) von Gerät … angezeigt“). Eigener Kunde und eigenes Gerät, damit die Verlaufs-Zählungen der
  // Tests oben unberührt bleiben.
  test("Verlauf: Details mit Feldbeschriftung statt Spalten- und Tabellennamen, Zugangsdaten nie mit Wert – Geräteseite und Scan-Seite, mit und ohne rmm.view", async () => {
    const q = (sql, params) => db.pool.query(sql, params);
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Verlauf GmbH', 'central-verlauf') RETURNING id`)).rows[0].id;
    const dev = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PC-VERLAUF') RETURNING id`, [c])).rows[0].id;
    const audit = (action, detail, minutesAgo) => q(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, created_at)
       VALUES ($1, 'general_device', 'PC-VERLAUF', $2, $3, 'tech@example.test', now() - make_interval(mins => $4))`,
      [c, action, detail, minutesAgo]);
    await audit("suggestion-accepted", "machine_guid: „B47BEA63\" → „b47bea63\"", 40);
    await audit("suggestion-accepted", "bemerkungen: „Vom Agenten angelegt\" → „EXTRA Computer GmbH\" (künftig automatisch)", 30);
    await audit("secret-revealed", "Passwort (general_devices.passwort) von Gerät „PC-VERLAUF\" angezeigt", 20);
    await audit("updated", "Import-Abgleich (scan): serial: — → 123, passwort: — → hunter2", 10);

    const want = {
      "suggestion-accepted|Machine GUID": "Machine GUID: „B47BEA63\" → „b47bea63\"",
      "suggestion-accepted|Bemerkungen": "Bemerkungen: „Vom Agenten angelegt\" → „EXTRA Computer GmbH\" (künftig automatisch)",
      "secret-revealed": "Passwort von Gerät „PC-VERLAUF\" angezeigt",
      "updated": "Import-Abgleich (scan): Seriennummer: — → 123, Zugangsdaten geändert",
    };
    const wanted = Object.values(want);
    const check = (details, where) => {
      assert.deepEqual([...details].sort(), [...wanted].sort(), where);
      const json = JSON.stringify(details);
      for (const raw of ["machine_guid", "general_devices", "hunter2", "passwort", "serial:", "bemerkungen:"]) assert.ok(!json.includes(raw), `${where}: ${raw} steht noch im Verlauf`);
    };
    for (const perms of [[], ["rmm.view"]]) {
      const r = await get(`/api/general-devices/${dev}/detail`, perms);
      assert.equal(r.status, 200);
      check(r.body.audit.map((x) => x.detail), `Geräteseite (${perms.join(",") || "ohne Recht"})`);
    }
    const token = (await q(`SELECT scan_token FROM general_devices WHERE id = $1`, [dev])).rows[0].scan_token;
    for (const rmm of [false, true]) {
      const scan = await scanRoutes.loadScan(db.pool, token, { rmm });
      // Die Scan-Seite zeigt die letzten fünf – hier sind es vier.
      check(scan.activity.map((x) => x.detail), `Scan-Seite (rmm ${rmm})`);
    }
    // Die Überschriften bleiben Wörter (kein Schlüssel).
    const r = await get(`/api/general-devices/${dev}/detail`, []);
    assert.ok(r.body.audit.every((x) => x.label && !/-/.test(x.label)), JSON.stringify(r.body.audit.map((x) => x.label)));
  });

  // Nachzug rp, Befund F1: „Letzte Änderungen“ der Kunden-Übersicht und Datenpflege › Änderungsverlauf zeigten Nutzern
  // ohne rmm.view RMM-Befehle („Befehl angelegt · PC-VOGEL: Neustart-Rückfrage …“), die Geräteseite nicht. Beide Feeds
  // hängen jetzt device-audit.feedWhere() an ihr SQL. Eigener Kunde, damit die Zählungen oben unberührt bleiben.
  test("Kunden-Feeds (Befund F1): ohne rmm.view fehlen genau die RMM-Einträge – dieselbe Regel wie auf der Geräteseite", async () => {
    const deviceAudit = require("./device-audit");
    const q = (sql, params) => db.pool.query(sql, params);
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Feed GmbH', 'central-feed') RETURNING id`)).rows[0].id;
    const dev = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PC-FEED') RETURNING id`, [c])).rows[0].id;
    const agent = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status) VALUES ($1, $2, 'PC-FEED', 'hash-feed', 'active') RETURNING id`,
      [c, dev])).rows[0].id;
    const audit = (type, name, action, { deviceId = null, agentId = null } = {}) => q(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, device_id, agent_id)
       VALUES ($1, $2, $3, $4, $5, 'tech@example.test', $6, $7)`, [c, type, name, action, `${type} ${action}`, deviceId, agentId]);
    // Doku: Feldänderung (ohne und mit device_id), vom Agenten angelegtes Gerät, Standort, Kennwort angesehen.
    await audit("general_device", "PC-FEED", "updated");
    await audit("general_device", "PC-FEED", "secret-revealed", { deviceId: dev });
    await audit("general_devices", "PC-FEED", "created", { deviceId: dev, agentId: agent });
    await audit("location", "Zentrale", "updated");
    // RMM: Befehl (wie die Neustart-Rückfrage der Patch-Engine), Alarm, Fernsteuerung, Neustart-Anfrage nur mit Agent,
    // Richtlinie ohne Gerät, abgelehnte Anfrage an einem Gerät.
    await audit("rmm_commands", "PC-FEED", "command-created", { deviceId: dev, agentId: agent });
    await audit("rmm_alerts", "PC-FEED", "alert-acknowledged", { deviceId: dev });
    await audit("rmm_remote_sessions", "PC-FEED", "remote-session", { deviceId: dev, agentId: agent });
    await audit("rmm_reboot_requests", "PC-FEED", "reboot-requested", { agentId: agent });
    await audit("rmm_policies", "Feed GmbH", "updated");
    await audit("request", "POST /api/agents/1/commands", "denied", { deviceId: dev });

    const feed = async (rmm) => {
      const extra = deviceAudit.feedWhere({ rmm });
      return (await q(`SELECT entity_type, action FROM audit_log WHERE customer_id = $1${extra ? ` AND ${extra}` : ""} ORDER BY id`, [c]))
        .rows.map((r) => `${r.entity_type}/${r.action}`);
    };
    const all = await feed(true);
    const without = await feed(false);
    assert.equal(all.length, 10);
    assert.deepEqual(without, ["general_device/updated", "general_device/secret-revealed", "general_devices/created", "location/updated"]);
    assert.deepEqual(all.filter((x) => !without.includes(x)), [
      "rmm_commands/command-created", "rmm_alerts/alert-acknowledged", "rmm_remote_sessions/remote-session",
      "rmm_reboot_requests/reboot-requested", "rmm_policies/updated", "request/denied",
    ]);
    // Unklares Recht (kein ausdrückliches true) gilt als „ohne“.
    assert.deepEqual(await feed("true"), without);
    assert.deepEqual(await feed(undefined), without);

    // Gleiche Regel wie die Geräteseite: was sie ohne Recht zeigt, steht im Kunden-Feed ohne Recht – und umgekehrt
    // fehlt dort jeder Eintrag, den sie nur mit rmm.view zeigt.
    const page = async (perms) => (await get(`/api/general-devices/${dev}/detail`, perms)).body.audit.map((x) => x.action).sort();
    const pageWithout = await page([]);
    const pageWith = await page(["rmm.view"]);
    const actionsWithout = without.map((x) => x.split("/")[1]);
    for (const a of pageWithout) assert.ok(actionsWithout.includes(a), `Geräteseite ohne Recht zeigt ${a}, der Kunden-Feed nicht`);
    for (const a of pageWith.filter((x) => !pageWithout.includes(x))) assert.ok(!actionsWithout.includes(a), `${a} ist RMM und steht trotzdem im Kunden-Feed`);
    // Mit Alias (Abfragen mit JOIN) dieselben Zeilen.
    const aliased = (await q(`SELECT count(*)::int AS n FROM audit_log al WHERE al.customer_id = $1 AND ${deviceAudit.feedWhere({ rmm: false, alias: "al" })}`, [c])).rows[0].n;
    assert.equal(aliased, without.length);
  });

  // Hinweis a (Nachzug rp): der Compliance-Bericht nannte für DESKTOP-4DNMTAB den Standort des Installationsprofils
  // („Bauhof Neu-Ulm“), Geräteliste und Geräteseite den des Doku-Geräts („Zentrale Ulm“). Jetzt wie die Liste.
  test("Compliance-Bericht: Standort des Doku-Geräts vor dem des Agenten, ohne Gerät der des Agenten", async () => {
    const report = require("../rmm/rmm-report");
    const q = (sql, params) => db.pool.query(sql, params);
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Standort GmbH', 'central-standort') RETURNING id`)).rows[0].id;
    const loc = async (name) => (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, $2) RETURNING id`, [c, name])).rows[0].id;
    const zentrale = await loc("Zentrale Ulm");
    const bauhof = await loc("Bauhof Neu-Ulm");
    const dev = (await q(`INSERT INTO general_devices (customer_id, name, location_id) VALUES ($1, 'PC-STANDORT', $2) RETURNING id`, [c, zentrale])).rows[0].id;
    const devOhne = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PC-OHNE-ORT') RETURNING id`, [c])).rows[0].id;
    const agent = (host, gd, locationId) => q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, location_id, hostname, credential_hash, status) VALUES ($1, $2, $3, $4, md5($4), 'active')`,
      [c, gd, locationId, host]);
    await agent("PC-STANDORT", dev, bauhof);
    await agent("PC-OHNE-ORT", devOhne, bauhof);
    await agent("PC-OHNE-GERAET", null, bauhof);
    const r = await report.buildReport(db.pool, c);
    const where = Object.fromEntries(r.devices.map((d) => [d.hostname, d.location]));
    assert.deepEqual(where, { "PC-OHNE-GERAET": "Bauhof Neu-Ulm", "PC-OHNE-ORT": "Bauhof Neu-Ulm", "PC-STANDORT": "Zentrale Ulm" });
    assert.match(report.toCsv(r), /PC-STANDORT;Zentrale Ulm;/);
  });

  // --- Inventar-Tiefe (Agent 2.9, Migration 080): GET /api/rmm/customers/:id/hardware/agents/:agentId -------------
  test("Hardware-Inventar: nur mit rmm.view, Kundenbindung in SQL, Agent vor 2.9 „nicht gemeldet“, mit Block samt geschätztem Alter", async () => {
    const q = (sql, params) => db.pool.query(sql, params);
    const hw = require("./hardware-inventory");
    const path = `/api/rmm/customers/${ids.customer}/hardware/agents/${ids.agent}`;
    assert.equal((await get(path, ["doku.write"])).status, 403, "ohne rmm.view kein Inventar");
    assert.equal((await get(`/api/rmm/customers/${ids.other}/hardware/agents/${ids.agent}`, ["rmm.view"])).status, 404, "fremder Kunde");
    assert.equal((await get(`/api/rmm/customers/${ids.customer}/hardware/agents/999999`, ["rmm.view"])).status, 404);
    assert.equal((await get(`/api/rmm/customers/abc/hardware/agents/${ids.agent}`, ["rmm.view"])).status, 400);
    const none = await get(path, ["rmm.view"]);
    assert.equal(none.status, 200);
    assert.equal(none.body.reported, false);
    assert.equal(none.body.notReported, "nicht gemeldet (ab Agent 2.9)");
    assert.equal(none.body.agentVersion, "2.7.0");
    assert.equal(none.body.hardware, null);

    const data = hw.normalizeHardware({
      bios: { vendor: "LENOVO", version: "1.0", releaseDate: "2022-04-02", smbiosVersion: "3.4", firmwareType: "UEFI" },
      tpm: { present: true, version: "2.0", ready: true, manufacturer: "INTC" }, secureBoot: true,
      os: { officeVersion: "16.0.1" }, notes: {}, collectedAt: new Date(Date.now() - 3600000).toISOString(),
    });
    await require("./hardware-store").save(db.pool, ids.agent, data);
    const full = await get(path, ["rmm.view"]);
    assert.equal(full.body.reported, true);
    assert.equal(full.body.hardware.tpm.version, "2.0");
    assert.equal(full.body.hardware.collectedAt, undefined, "Sammelzeit steht in der eigenen Spalte");
    assert.ok(full.body.collectedAt);
    assert.equal(full.body.age.source, "bios");
    assert.match(full.body.age.text, /geschätzt aus dem BIOS-Datum/);
    // Mit Anschaffungsdatum wird nicht geschätzt.
    await q(`UPDATE general_devices SET anschaffungsdatum = '2021-06-01' WHERE id = $1`, [ids.dev]);
    const bought = await get(path, ["rmm.view"]);
    assert.equal(bought.body.age, null);
    assert.equal(bought.body.purchaseDate, "2021-06-01");
    // Gelöschter Kunde: 404
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [ids.customer]);
    try {
      assert.equal((await get(path, ["rmm.view"])).status, 404);
    } finally {
      await q(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [ids.customer]);
      await q(`UPDATE general_devices SET anschaffungsdatum = '' WHERE id = $1`, [ids.dev]);
    }
  });
}
