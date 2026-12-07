// Reiter Patching · Software · Aktivitäten und Karte „Ausgeführte Aktionen“ gegen eine
// Wegwerf-Datenbank (Paket D, Migration 058): Zustände, Zähler, Reihenfolge, Filter, Blättern,
// Rechte und Bereichsprüfung. Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-overview-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const text = require("./lib/rmm-overview-text");
  const { nameKey } = require("./rmm/software-inventory");

  let db, server, base;
  const ids = {};

  const q = (sql, params) => db.pool.query(sql, params);
  const ago = (minutes) => new Date(Date.now() - minutes * 60000);
  let seq = 0;

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    // Wie server.js: Rechte kommen aus dem Header (leer = kein Recht), Verlauf abschaltbar.
    const requirePermission = (req, res, name) => {
      // Vorgabe: Lesen samt Softwarebestand; einzelne Tests überschreiben es.
      const have = String(req.get("x-perms") ?? "rmm.view,rmm.software.read").split(",");
      if (have.includes(name)) return true;
      res.status(403).json({ error: "Dafür fehlt das Recht." });
      return false;
    };
    require("./rmm/rmm-overview-routes").register(app, { pool: db.pool, requirePermission, canViewHistory: (req) => req.get("x-history") !== "0" });
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    await seed();
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  async function get(path, headers = {}) {
    const r = await fetch(base + path, { headers });
    const body = await r.json();
    return { status: r.status, body };
  }
  const ok = async (path, headers) => {
    const r = await get(path, headers);
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    return r.body;
  };

  const U1 = "11111111-1111-4111-8111-111111111111"; // KB5043050, kritisch
  const U2 = "22222222-2222-4222-8222-222222222222"; // KB5042881, wichtig
  const U3 = "33333333-3333-4333-8333-333333333333"; // KB890830, global abgelehnt
  const U4 = "44444444-4444-4444-8444-444444444444"; // KB4052623, Definitionsupdate
  const U5 = "55555555-5555-4555-8555-555555555555"; // vor 200 Tagen installiert

  async function customer(name, deleted = false) {
    return (await q(`INSERT INTO customers (name, deleted_at) VALUES ($1, $2) RETURNING id`, [name, deleted ? new Date() : null])).rows[0].id;
  }
  async function gdev(cid, name, os = "Windows 11 Pro") {
    return (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os) VALUES ($1, $2, 'Client', $3) RETURNING id`, [cid, name, os])).rows[0].id;
  }
  async function agent(cid, gid, host, os = "Windows 11 Pro") {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, os, agent_version, last_seen_at)
       VALUES ($1, $2, $3, $4, 'active', $5, '2.7.3', now()) RETURNING id`, [cid, gid, host, `ov-hash-${seq}`, os])).rows[0].id;
  }
  // Feste Zeiten (einmal berechnet), damit die Reihenfolge nur von den Regeln abhängt, nicht von
  // Millisekunden zwischen den Einfügungen.
  const T = { released: ago(20 * 1440), firstSeen: ago(30 * 1440) };
  async function patch(agentId, updateId, o) {
    await q(
      `INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, severity, categories, status, released_at, installed_at, attempts, last_result, first_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [agentId, updateId, o.title, o.kb, o.severity || "", o.categories || [], o.status, o.releasedDays ? T.released : null,
        o.installedMin ? ago(o.installedMin) : null, o.attempts || 0, o.lastResult || "", T.firstSeen]);
  }

  // Erwartete Zustände aus den Rohzuständen und Entscheidungen, nicht aus dem SQL abgeschrieben.
  const PATCHES = []; // { agent, update, raw, decision, expect }

  async function seed() {
    ids.A = await customer("Muster GmbH");
    ids.B = await customer("Beispiel AG");
    ids.T = await customer("Gelöscht AG", true);
    ids.g1 = await gdev(ids.A, "PC-1");
    ids.g2 = await gdev(ids.A, "SRV-1", "Windows Server 2022 Standard");
    ids.g3 = await gdev(ids.B, "PC-B1");
    ids.g4 = await gdev(ids.T, "PC-T1");
    ids.a1 = await agent(ids.A, ids.g1, "PC-1");
    ids.a2 = await agent(ids.A, ids.g2, "SRV-1", "Windows Server 2022 Standard");
    ids.a3 = await agent(ids.A, null, "NB-X");
    ids.a4 = await agent(ids.B, ids.g3, "PC-B1");
    ids.a5 = await agent(ids.T, ids.g4, "PC-T1");
    await q(`UPDATE rmm_agents SET software_scanned_at = now() WHERE id = $1`, [ids.a1]);

    const rack = (await q(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, 'Schrank 1', 12) RETURNING id`, [ids.A])).rows[0].id;
    ids.r1 = (await q(`INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, 'Switch-1', 'switch', 1) RETURNING id`, [rack])).rows[0].id;

    // Richtlinie: global „automatisch nach Regel, Sicherheit"; Kunde B „nur erkennen".
    await q(`UPDATE rmm_policies SET settings = '{"patchMode":"auto","patchAutoApprove":"security"}' WHERE scope = 'global'`);
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"patchMode":"scan"}')`, [ids.B]);
    // Freigaben: U1 global genehmigt, bei B zurückgestellt; U3 global abgelehnt.
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by) VALUES ($1, NULL, 'approved', 'M. Häberle')`, [U1]);
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, defer_until, decided_by) VALUES ($1, $2, 'deferred', now() + interval '5 days', 'J. Weber')`, [U1, ids.B]);
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by) VALUES ($1, NULL, 'declined', 'M. Häberle')`, [U3]);

    const sec = ["Security Updates", "Windows 11"];
    const rows = [
      { agent: ids.a1, update: U1, raw: "detected", decision: "approved", title: "2026-09 Kumulatives Update (KB5043050)", kb: "5043050", severity: "Critical", categories: sec, releasedDays: 20 },
      { agent: ids.a2, update: U1, raw: "failed", decision: "approved", title: "2026-09 Kumulatives Update (KB5043050)", kb: "5043050", severity: "Critical", categories: sec, releasedDays: 20, attempts: 2, lastResult: "Fehler 0x80070005" },
      { agent: ids.a4, update: U1, raw: "detected", decision: "deferred", title: "2026-09 Kumulatives Update (KB5043050)", kb: "5043050", severity: "Critical", categories: sec, releasedDays: 20 },
      { agent: ids.a1, update: U2, raw: "installed", decision: null, title: ".NET Framework (KB5042881)", kb: "5042881", severity: "Important", categories: ["Security Updates"], installedMin: 48 * 60 },
      { agent: ids.a2, update: U2, raw: "reboot_required", decision: null, title: ".NET Framework (KB5042881)", kb: "5042881", severity: "Important", categories: ["Security Updates"], installedMin: 24 * 60 },
      { agent: ids.a4, update: U2, raw: "detected", decision: null, title: ".NET Framework (KB5042881)", kb: "5042881", severity: "Important", categories: ["Security Updates"] },
      { agent: ids.a1, update: U3, raw: "detected", decision: "declined", title: "Tool zum Entfernen bösartiger Software (KB890830)", kb: "890830", categories: ["Update Rollups"] },
      { agent: ids.a2, update: U3, raw: "failed", decision: "declined", title: "Tool zum Entfernen bösartiger Software (KB890830)", kb: "890830", categories: ["Update Rollups"] },
      { agent: ids.a3, update: U3, raw: "installed", decision: "declined", title: "Tool zum Entfernen bösartiger Software (KB890830)", kb: "890830", categories: ["Update Rollups"], installedMin: 600 },
      { agent: ids.a4, update: U3, raw: "detected", decision: "declined", title: "Tool zum Entfernen bösartiger Software (KB890830)", kb: "890830", categories: ["Update Rollups"] },
      { agent: ids.a3, update: U4, raw: "installing", decision: null, title: "Defender-Plattform (KB4052623)", kb: "4052623", severity: "Moderate", categories: ["Definition Updates"] },
      { agent: ids.a1, update: U5, raw: "installed", decision: null, title: "Altes Update (KB1)", kb: "1", installedMin: 200 * 1440, expectOut: true },
      { agent: ids.a5, update: U1, raw: "detected", decision: "approved", title: "Gelöschter Kunde", kb: "5043050", severity: "Critical", categories: sec, expectOut: true },
    ];
    for (const r of rows) { await patch(r.agent, r.update, { ...r, status: r.raw }); PATCHES.push(r); }

    // Software.
    const sw = (agentId, name, version, publisher, date = "") => q(
      `INSERT INTO rmm_device_software (agent_id, name, version, publisher, install_date, name_key) VALUES ($1, $2, $3, $4, $5, $6)`,
      [agentId, name, version, publisher, date, nameKey(name)]);
    await sw(ids.a1, "Google Chrome", "128.0.6613.120", "Google LLC");
    await sw(ids.a1, "7-Zip 23.01 (x64)", "23.01", "7-Zip", "20241115");
    await sw(ids.a1, "Mozilla Firefox (x64 de)", "130.0.1", "Mozilla");
    await sw(ids.a1, "Notepad++ (64-bit x64)", "8.6.9", "Notepad++ Team");
    await sw(ids.a1, "Microsoft Store App", "1.0", "Contoso");
    await sw(ids.a2, "Google Chrome", "127.0.6533.100", "Google LLC");
    await sw(ids.a2, "7-Zip 23.01 (x64)", "23.01", "7-Zip");
    await sw(ids.a4, "Google Chrome", "129.0.6668.59", "Google LLC");
    await sw(ids.a4, "7-Zip 23.01 (x64)", "23.01", "7-Zip");
    await sw(ids.a5, "Google Chrome", "100.0", "Google LLC");
    const state = (agentId, pkg, name, installed, available, status, source = "winget") => q(
      `INSERT INTO rmm_swupdate_state (agent_id, package_id, name, source, installed_version, available, status) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [agentId, pkg, name, source, installed, available, status]);
    await state(ids.a1, "Google.Chrome", "Google Chrome", "128.0.6613.120", "129.0.6668.59", "detected");
    await state(ids.a1, "Contoso.App", "Microsoft Store App", "1.0", "2.0", "detected", "msstore");
    await state(ids.a1, "Mozilla.Firefox", "Mozilla Firefox", "130.0.1", "", "installed");
    await state(ids.a2, "Google.Chrome", "Google Chrome", "127.0.6533.100", "129.0.6668.59", "failed");
    await q(`INSERT INTO rmm_device_software_upgrades (agent_id, package_id, name, version, available) VALUES ($1, '7zip.7zip', '7-Zip', '23.01', '24.08')`, [ids.a4]);
    await q(`INSERT INTO rmm_software_catalog (name, winget_id) VALUES ('Notepad++', 'Notepad++.Notepad++')`);
    const cve = (id, cvss, kev) => q(`INSERT INTO rmm_software_cves (name_key, version, cve_id, cvss, severity, kev) VALUES ($1, '23.01', $2, $3, 'HIGH', $4)`, [nameKey("7-Zip 23.01 (x64)"), id, cvss, kev]);
    await cve("CVE-2024-11477", 7.8, true);
    await cve("CVE-2023-31102", 5.5, false);

    // Befehle, Skripte, Jobs.
    const script = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ('Temp-Ordner bereinigen', 'powershell') RETURNING id`)).rows[0].id;
    const version = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256) VALUES ($1, 1, 'x', $2) RETURNING id`, [script, "a".repeat(64)])).rows[0].id;
    const run = (await q(`INSERT INTO rmm_job_runs (customer_id, job_name, steps, expires_at) VALUES ($1, 'Nachtlauf', '[]', now() + interval '1 day') RETURNING id`, [ids.A])).rows[0].id;
    const cmd = async (agentId, cid, type, status, minutes, o = {}) => (await q(
      `INSERT INTO rmm_commands (customer_id, agent_id, type, params, status, created_by, created_at, expires_at, finished_at, exit_code, source, script_version_id, job_run_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '1 day', $8, $9, $10, $11, $12) RETURNING id`,
      [cid, agentId, type, JSON.stringify(o.params || {}), status, o.by || "M. Häberle", ago(minutes + 5), ago(minutes), o.exit ?? null, o.source || "manual", o.script || null, o.run || null])).rows[0].id;
    await cmd(ids.a1, ids.A, "RUN_SCRIPT", "success", 30, { script: version });
    await cmd(ids.a1, ids.A, "PATCH_INSTALL", "success", 90, { params: { updateIds: [U2], reboot: "notify" }, source: "patch", by: "Patchverwaltung (Wartungsfenster)" });
    await cmd(ids.a1, ids.A, "RUN_POWERSHELL", "failed", 120, { exit: 1 });
    const up = await cmd(ids.a1, ids.A, "WINGET_UPGRADE", "success", 150, { params: { packageId: "Google.Chrome" }, source: "patch" });
    await cmd(ids.a1, ids.A, "PROCESS_LIST", "success", 10);
    await cmd(ids.a1, ids.A, "SOFTWARE_LIST", "success", 20, { source: "inventory" });
    await cmd(ids.a1, ids.A, "RUN_SCRIPT", "success", 25, { source: "check", script: version });
    await cmd(ids.a1, ids.A, "REBOOT", "success", 200);
    // Der Neustart nach Fristablauf, den die Neustart-Steuerung selbst anlegt (gehört zur Rückfrage, zählt nicht doppelt).
    await cmd(ids.a4, ids.B, "REBOOT", "success", 95, { source: "reboot", by: "Neustart-Steuerung (Frist)" });
    await cmd(ids.a1, ids.A, "RUN_CMD", "success", 210, { source: "job", run });
    await cmd(ids.a1, ids.A, "PATCH_SCAN", "success", 5, { source: "patch" });
    await cmd(ids.a1, ids.A, "RUN_SCRIPT", "success", 10 * 1440, { script: version });
    await cmd(ids.a4, ids.B, "RUN_SCRIPT", "success", 45, { script: version });
    await cmd(ids.a4, ids.B, "RUN_SCRIPT", "expired", 40, { script: version });
    await cmd(ids.a5, ids.T, "RUN_SCRIPT", "success", 35, { script: version });
    await q(`INSERT INTO rmm_swupdate_log (customer_id, agent_id, hostname, package_id, name, from_version, to_version, outcome, command_id, created_by, created_at)
             VALUES ($1, $2, 'PC-1', 'Google.Chrome', 'Google Chrome', '128.0', '129.0', 'success', $3, 'Software-Updates (Wartungsfenster)', $4)`, [ids.A, ids.a1, up, ago(100)]);
    await q(`INSERT INTO rmm_swupdate_log (customer_id, agent_id, hostname, package_id, name, outcome, reason, created_at)
             VALUES ($1, $2, 'SRV-1', '7zip.7zip', '7-Zip', 'failed', 'Installer meldete 1603', $3)`, [ids.A, ids.a2, ago(130)]);

    // Alarme.
    const alert = (cid, gid, name, title, severity, opened, extra = {}) => q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, detail, severity, status, opened_at, acknowledged_at, acknowledged_by, resolved_at, resolved_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [cid, gid, name, title, extra.detail || "", severity, extra.status || "open", ago(opened), extra.ack ? ago(extra.ack) : null, extra.ackBy || "",
        extra.res ? ago(extra.res) : null, extra.resBy || ""]);
    await alert(ids.A, ids.g1, "PC-1", "Laufwerk D: über 90 %", "warning", 180, { detail: "Check Speicherplatz" });
    await alert(ids.A, ids.g1, "PC-1", "Dienst nicht erreichbar", "error", 26 * 60, { status: "resolved", ack: 25 * 60, ackBy: "J. Weber", res: 20 * 60, resBy: "auto" });
    await alert(ids.B, ids.g3, "PC-B1", "Virenschutz aus", "critical", 2 * 1440);
    await alert(ids.T, ids.g4, "PC-T1", "Gelöschter Kunde", "critical", 60);

    // Fernsteuerung.
    await q(`INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, consent, opened_at, closed_at) VALUES ($1, $2, 'J. Weber', 'desktop', 'user-consent', $3, $4)`,
      [ids.a1, ids.A, ago(300), new Date(ago(300).getTime() + 12 * 60000)]);
    await q(`INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, consent, opened_at) VALUES ($1, $2, 'M. Häberle', 'terminal', 'unattended', $3)`, [ids.a4, ids.B, ago(20)]);

    // Neustarts mit Rückfrage.
    await q(`INSERT INTO rmm_reboot_requests (agent_id, customer_id, status, finished_at) VALUES ($1, $2, 'done', $3)`, [ids.a1, ids.A, ago(100)]);
    await q(`INSERT INTO rmm_reboot_requests (agent_id, customer_id, status) VALUES ($1, $2, 'pending')`, [ids.a2, ids.A]);

    // Doku-Verlauf.
    const audit = (cid, type, name, action, detail, minutes, o = {}) => q(
      `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor, created_at, result, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [cid, "", type, name, action, detail, o.actor || "A. Weber", o.at || ago(minutes), o.result || "ok", o.device || null]);
    await audit(ids.A, "general_device", "PC-1", "updated", "Standort gesetzt: Bauhof", 120, { device: ids.g1 });
    await audit(ids.A, "rmm_alerts", "PC-1", "alert-acknowledged", "Alarm #1", 121);
    await audit(ids.A, "request", "GET /x", "denied", "Recht fehlt", 122, { result: "denied" });
    await audit(ids.A, "access_credential", "Router", "secret-revealed", "aufgedeckt", 123);
    await audit(ids.A, "location", "Bauhof", "created", "Neuer Standort", 360);
    await audit(ids.B, "general_device", "PC-B1", "updated", "IP geändert", 130, { device: ids.g3 });
    await audit(ids.T, "general_device", "PC-T1", "updated", "Gelöschter Kunde", 131);
    await audit(ids.A, "device", "Switch-1", "created", "Im Schrank angelegt", 480);
    const same = ago(240);
    for (let i = 1; i <= 5; i++) await audit(ids.A, "note", `Notiz ${i}`, "created", `gleiche Zeit ${i}`, 0, { at: same });
    // Die Fehlschläge eines Vorgangs sind Verlauf, kein Rauschen.
    await audit(ids.A, "general_device", "PC-1", "updated", "Import teilweise", 90, { result: "error", device: ids.g1 });
    // Nur auf dem Gerät selbst zu sehen (früherer Verlauf der Geräteakte): angesehenes Kennwort, abgelehnter Versuch.
    await audit(ids.A, "general_device", "PC-1", "secret-revealed", "Kennwort aufgedeckt (Anzeigen)", 100, { device: ids.g1, actor: "J. Weber" });
    await audit(ids.A, "general_device", "PC-1", "updated", "Keine Schreibrechte", 110, { device: ids.g1, result: "denied" });
    // Was der frühere Verlauf sonst noch zeigte (nur auf dem Gerät; als eigene Zeile schon vorhanden = nicht doppelt):
    await audit(ids.A, "rmm_alerts", "PC-1", "alert-noted", "Laufwerk D: über 90 % (Alarm #1) — Notiz: Kunde informiert", 105, { device: ids.g1, actor: "J. Weber" });
    await audit(ids.A, "rmm_alerts", "PC-1", "alert-ticket", "Ticket T-1042 angelegt", 106, { device: ids.g1 });
    await audit(ids.A, "rmm_alerts", "PC-1", "alert-acknowledged", "Laufwerk D: über 90 % (Alarm #1)", 107, { device: ids.g1 });
    await audit(ids.A, "rmm_remote_sessions", "PC-1", "remote-session", "Fernsteuerung (desktop) abgelehnt: Fernsteuerung ist für dieses Gerät gesperrt", 108, { device: ids.g1, result: "denied", actor: "J. Weber" });
    await audit(ids.A, "rmm_remote_sessions", "PC-1", "remote-session", "Fernsteuerung (desktop), Einwilligung: user-consent", 109, { device: ids.g1 });
    await audit(ids.A, "rmm_commands", "PC-1", "command-created", 'RESTART_SERVICE {"service":"Spooler"}', 111, { device: ids.g1, actor: "M. Häberle" });
    await audit(ids.A, "rmm_commands", "PC-1", "command-created", "RUN_SCRIPT (abcd1234) [check]", 112, { device: ids.g1, actor: "system" });
    await audit(ids.A, "rmm_commands", "PC-1", "command-success", "RUN_SCRIPT (abcd1234) exit=0", 113, { device: ids.g1, actor: "agent" });
    await audit(ids.A, "general_device", "PC-1", "created", "Gerät angelegt", 200 * 1440, { device: ids.g1 });
  }

  // --- Rechte, Prüfung, Bereich ---------------------------------------------------------------------

  test("ohne rmm.view: 403 auf allen vier Routen", async () => {
    for (const p of ["/api/rmm/patching", "/api/rmm/software", "/api/rmm/activity", "/api/rmm/actions-summary"]) {
      const r = await get(p, { "x-perms": "doku.write" });
      assert.equal(r.status, 403, p);
    }
  });

  test("Rechte wie heute: Softwarebestand nur mit rmm.software.read, der Rest mit rmm.view", async () => {
    const only = { "x-perms": "rmm.view" };
    for (const p of [
      "/api/rmm/software", `/api/rmm/software?customerId=${ids.A}&device=${ids.g1}`, "/api/rmm/software?program=Google%20Chrome", "/api/rmm/software?filter=vulns",
    ]) assert.equal((await get(p, only)).status, 403, p);
    for (const p of ["/api/rmm/patching", "/api/rmm/activity", "/api/rmm/actions-summary"]) assert.equal((await get(p, only)).status, 200, p);
    assert.equal((await get("/api/rmm/software", { "x-perms": "rmm.view,rmm.software.read" })).status, 200);
  });

  test("ungültige Parameter: 400 mit deutscher Meldung, ohne dass eine Abfrage läuft", async () => {
    const bad = [
      "/api/rmm/patching?limit=500", "/api/rmm/patching?status=alles", "/api/rmm/patching?device=5", "/api/rmm/patching?customerId=x",
      "/api/rmm/software?filter=x", "/api/rmm/software?limit=0", "/api/rmm/activity?days=0", "/api/rmm/activity?days=91",
      "/api/rmm/activity?kind=x", "/api/rmm/activity?before=gestern", "/api/rmm/actions-summary?days=500", "/api/rmm/patching?customerId=1&device=zz",
      "/api/rmm/patching?customerId=1&customerId=2",
    ];
    for (const p of bad) {
      const r = await get(p);
      assert.equal(r.status, 400, p);
      assert.match(r.body.error, /[a-zäöü]{3,}/);
    }
  });

  test("Gerät eines anderen Kunden oder unbekannt: 404", async () => {
    for (const p of [
      `/api/rmm/patching?customerId=${ids.A}&device=${ids.g3}`, `/api/rmm/software?customerId=${ids.A}&device=a${ids.a4}`,
      `/api/rmm/activity?customerId=${ids.B}&device=r${ids.r1}`, `/api/rmm/actions-summary?customerId=${ids.A}&device=99999`,
    ]) {
      const r = await get(p);
      assert.equal(r.status, 404, p);
      assert.equal(r.body.error, "Gerät nicht gefunden.");
    }
  });

  // --- Patching ------------------------------------------------------------------------------------

  test("Patching: Zähler und Zustand je Zeile stimmen mit den Rohzuständen und Entscheidungen überein", async () => {
    const all = await ok("/api/rmm/patching?status=all&limit=200");
    const expected = { pending: 0, installed: 0, failed: 0, rejected: 0 };
    const expectedRows = new Map();
    for (const r of PATCHES) {
      if (r.expectOut) continue;
      const status = text.patchStatus(r.raw, r.decision);
      expected[status] += 1;
      expectedRows.set(`${r.agent}|${r.update}`, status);
    }
    assert.deepEqual({ ...all.counts, open: undefined }, { ...expected, open: undefined });
    assert.equal(all.total, Object.values(expected).reduce((a, b) => a + b, 0));
    assert.equal(all.rows.length, all.total);
    const byKey = new Map(all.rows.map((r) => [`${r.device}|${r.updateId}`, r.status]));
    const idOf = (agentId) => ({ [ids.a1]: String(ids.g1), [ids.a2]: String(ids.g2), [ids.a3]: `agent-${ids.a3}`, [ids.a4]: String(ids.g3) })[agentId];
    for (const [k, status] of expectedRows) {
      const [agentId, update] = k.split("|");
      assert.equal(byKey.get(`${idOf(Number(agentId))}|${update}`), status, k);
    }
    // Gelöschter Kunde und Installation vor 200 Tagen fehlen.
    assert.ok(!all.rows.some((r) => r.customerName === "Gelöscht AG" || r.updateId === U5));
    assert.deepEqual(all.counts, { pending: 4, installed: 3, failed: 1, rejected: 3, open: 8 });
  });

  test("Patching: „offen“ ist dieselbe Zahl wie „Updates ausstehend“ im Lagebild, je Kunde und gesamt", async () => {
    const { pendingPatchCountSql } = require("./lib/patch-states");
    const lagebild = async (where) => (await q(`SELECT ${pendingPatchCountSql(where)} AS n`)).rows[0].n;
    const alive = "a.customer_id IN (SELECT id FROM customers WHERE deleted_at IS NULL)";
    const all = await ok("/api/rmm/patching?status=open&limit=200");
    assert.equal(all.total, await lagebild(alive));
    assert.equal(all.counts.open, all.total);
    assert.ok(all.rows.length === all.total && all.rows.every((r) => r.status !== "installed"));
    assert.deepEqual([...new Set(all.rows.map((r) => r.status))], ["failed", "pending", "rejected"], "in der Reihenfolge der Dringlichkeit");
    for (const cid of [ids.A, ids.B]) {
      const r = await ok(`/api/rmm/patching?status=open&customerId=${cid}&limit=200`);
      assert.equal(r.total, await lagebild(`a.customer_id = ${cid}`), `Kunde ${cid}`);
    }
  });

  test("Patching: Sortierung — fehlgeschlagen zuerst, dann ausstehend nach Schwere, abgelehnt, installiert (neueste zuerst)", async () => {
    const all = await ok("/api/rmm/patching?status=all&limit=200");
    assert.deepEqual(all.rows.map((r) => `${r.status}:${r.deviceName}:${r.kb}`), [
      "failed:SRV-1:KB5043050",
      "pending:PC-B1:KB5043050", "pending:PC-1:KB5043050", "pending:PC-B1:KB5042881", "pending:NB-X:KB4052623",
      "rejected:PC-B1:KB890830", "rejected:PC-1:KB890830", "rejected:SRV-1:KB890830",
      "installed:NB-X:KB890830", "installed:SRV-1:KB5042881", "installed:PC-1:KB5042881",
    ]);
  });

  test("Patching: Zeilenfelder — Freigabe, Hinweis, Kategorie, Schwere, CVSS bleibt null", async () => {
    const pend = await ok(`/api/rmm/patching?status=pending&limit=200`);
    const row = (dev, kb) => pend.rows.find((r) => r.deviceName === dev && r.kb === kb);
    const a1u1 = row("PC-1", "KB5043050");
    assert.equal(a1u1.approval, "Genehmigt");
    assert.match(a1u1.detail, /Wartungsfenster/);
    assert.equal(a1u1.category, "Sicherheitsupdates");
    assert.deepEqual(a1u1.categories, ["Security Updates", "Windows 11"]);
    assert.equal(a1u1.severity, "Critical");
    assert.equal(a1u1.severityLabel, "kritisch");
    assert.equal(a1u1.cvss, null);
    assert.equal(a1u1.customerName, "Muster GmbH");
    assert.equal(a1u1.device, String(ids.g1));
    assert.equal(a1u1.href, `#/kunden/${ids.A}/geraete/${ids.g1}`);
    assert.ok(a1u1.releasedAt && !a1u1.installedAt);
    const deferred = row("PC-B1", "KB5043050");
    assert.equal(deferred.approval, "Zurückgestellt");
    assert.match(deferred.detail, /zurückgestellt bis \d{1,2}\.\d{1,2}\.\d{4}/);
    // Kunde B verwaltet nur „erkennen": das Wichtig-Update wartet auf Genehmigung.
    const scanOnly = row("PC-B1", "KB5042881");
    assert.equal(scanOnly.approval, "Wartet auf Genehmigung");
    assert.equal(scanOnly.detail, "wartet auf Freigabe");
    // Ohne eigene Freigabe entscheidet die globale Regel (automatisch nach Sicherheit).
    const inst = row("NB-X", "KB4052623");
    assert.equal(inst.device, `agent-${ids.a3}`);
    assert.equal(inst.detail, "wird gerade installiert");
    assert.equal(inst.approval, "Automatisch");
    assert.equal(inst.category, "Definitionsupdates");

    const failed = (await ok(`/api/rmm/patching?status=failed`)).rows[0];
    assert.equal(failed.detail, "Zugriff verweigert — Versuch 2");
    assert.equal(failed.status, "failed");

    const rejected = (await ok(`/api/rmm/patching?status=rejected&limit=200`)).rows;
    assert.ok(rejected.every((r) => r.approval === "Abgelehnt" && /^abgelehnt für alle Kunden von M\. Häberle$/.test(r.detail)));

    const installed = (await ok(`/api/rmm/patching?status=installed&limit=200`)).rows;
    const reboot = installed.find((r) => r.deviceName === "SRV-1");
    assert.equal(reboot.detail, "Neustart ausstehend");
    assert.ok(reboot.installedAt);
    assert.equal(installed.find((r) => r.deviceName === "PC-1").approval, "Automatisch");
  });

  test("Patching: Filter je Kunde, Gerät, Suche und Kategorie; Zähler folgen dem Filter", async () => {
    const a = await ok(`/api/rmm/patching?status=all&customerId=${ids.A}&limit=200`);
    assert.deepEqual(a.counts, { pending: 2, installed: 3, failed: 1, rejected: 2, open: 5 });
    const dev = await ok(`/api/rmm/patching?status=all&customerId=${ids.A}&device=${ids.g1}`);
    assert.deepEqual(dev.counts, { pending: 1, installed: 1, failed: 0, rejected: 1, open: 2 });
    const agentOnly = await ok(`/api/rmm/patching?status=all&customerId=${ids.A}&device=a${ids.a3}`);
    assert.equal(agentOnly.total, 2);
    const agentOnly2 = await ok(`/api/rmm/patching?status=all&customerId=${ids.A}&device=agent-${ids.a3}`);
    assert.equal(agentOnly2.total, 2);
    assert.deepEqual((await ok(`/api/rmm/patching?status=all&customerId=${ids.A}&device=r${ids.r1}`)).counts, { pending: 0, installed: 0, failed: 0, rejected: 0, open: 0 });

    assert.equal((await ok(`/api/rmm/patching?status=all&q=kb5043050&limit=200`)).total, 3);
    assert.equal((await ok(`/api/rmm/patching?status=all&q=5042881&limit=200`)).total, 3);
    assert.equal((await ok(`/api/rmm/patching?status=all&q=${encodeURIComponent("pc-b1")}&limit=200`)).total, 3);
    assert.equal((await ok(`/api/rmm/patching?status=all&q=${encodeURIComponent("beispiel")}&limit=200`)).total, 3);
    assert.equal((await ok(`/api/rmm/patching?status=all&q=${encodeURIComponent("50%")}&limit=200`)).total, 0, "Prozentzeichen ist kein Platzhalter");
    assert.equal((await ok(`/api/rmm/patching?status=all&q=${encodeURIComponent("'; DROP TABLE rmm_agents; --")}`)).total, 0);

    const sec = await ok(`/api/rmm/patching?status=all&category=${encodeURIComponent("Sicherheitsupdates")}&limit=200`);
    assert.equal(sec.total, 6);
    // Die Auswahl der Kategorien bleibt vollständig, auch wenn eine gewählt ist.
    const expectCats = [["Sicherheitsupdates", 6], ["Update-Rollups", 4], ["Definitionsupdates", 1]];
    assert.deepEqual(sec.categories.map((c) => [c.name, c.count]), expectCats);
    assert.deepEqual((await ok(`/api/rmm/patching?status=all&limit=1`)).categories.map((c) => [c.name, c.count]), expectCats);
  });

  test("Patching: Seiten über limit/offset lückenlos", async () => {
    const full = (await ok("/api/rmm/patching?status=all&limit=200")).rows.map((r) => `${r.device}|${r.updateId}`);
    const got = [];
    for (let offset = 0; offset < full.length; offset += 4) {
      const page = await ok(`/api/rmm/patching?status=all&limit=4&offset=${offset}`);
      assert.equal(page.total, full.length);
      got.push(...page.rows.map((r) => `${r.device}|${r.updateId}`));
    }
    assert.deepEqual(got, full);
    assert.equal((await ok(`/api/rmm/patching?status=all&limit=4&offset=1000`)).rows.length, 0);
  });

  test("Seiten bleiben stabil, auch bei gleichem Hostnamen und gleichem Update/Programm auf zwei Agenten", async () => {
    const c = await customer("Doppel GmbH");
    try {
      const g1 = await gdev(c, "PC-DUP");
      const g2 = await gdev(c, "PC-DUP");
      const x = await agent(c, g1, "PC-DUP");
      const y = await agent(c, g2, "PC-DUP");
      for (const a of [y, x]) {
        await patch(a, U1, { status: "detected", title: "Doppelt (KB5043050)", kb: "5043050", severity: "Critical", categories: ["Security Updates"] });
        await q(`INSERT INTO rmm_device_software (agent_id, name, version, publisher, name_key) VALUES ($1, 'Doppel-Programm', '1.0', 'Dup', $2)`, [a, nameKey("Doppel-Programm")]);
      }
      const patchPage = async (offset) => (await ok(`/api/rmm/patching?status=all&customerId=${c}&limit=1&offset=${offset}`)).rows.map((r) => r.device);
      assert.deepEqual([...(await patchPage(0)), ...(await patchPage(1))], [String(g1), String(g2)], "gleichrangige Zeilen: nach Agent geordnet");
      const progPage = async (offset) => (await ok(`/api/rmm/software?program=Doppel-Programm&customerId=${c}&limit=1&offset=${offset}`)).rows.map((r) => r.device);
      assert.deepEqual([...(await progPage(0)), ...(await progPage(1))], [String(g1), String(g2)]);
    } finally {
      await q(`DELETE FROM customers WHERE id = $1`, [c]);
    }
  });

  // --- Software ------------------------------------------------------------------------------------

  test("Software je Gerät: Version, verfügbar, Schwachstellen, Datum, WinGet-ID", async () => {
    const r = await ok(`/api/rmm/software?customerId=${ids.A}&device=${ids.g1}&limit=200`);
    assert.equal(r.level, "device");
    assert.equal(r.hasAgent, true);
    assert.ok(r.scannedAt);
    assert.deepEqual(r.counts, { all: 5, updates: 1, vulns: 1 });
    assert.deepEqual(r.rows.map((x) => x.name), ["7-Zip 23.01 (x64)", "Microsoft Store App", "Google Chrome", "Mozilla Firefox (x64 de)", "Notepad++ (64-bit x64)"]);
    const by = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    assert.deepEqual(by["Google Chrome"], {
      publisher: "Google LLC", name: "Google Chrome", version: "128.0.6613.120", available: "129.0.6668.59", vulns: 0, cvssMax: null, kev: false,
      installedAt: null, wingetId: "Google.Chrome",
    });
    assert.deepEqual([by["7-Zip 23.01 (x64)"].vulns, by["7-Zip 23.01 (x64)"].cvssMax, by["7-Zip 23.01 (x64)"].kev, by["7-Zip 23.01 (x64)"].installedAt, by["7-Zip 23.01 (x64)"].available],
      [2, 7.8, true, "2024-11-15", null]);
    assert.equal(by["Mozilla Firefox (x64 de)"].wingetId, "Mozilla.Firefox", "auch ein bereits aktualisiertes Paket behält seine ID");
    assert.equal(by["Mozilla Firefox (x64 de)"].available, null);
    assert.equal(by["Notepad++ (64-bit x64)"].wingetId, "Notepad++.Notepad++", "ID aus dem Softwarekatalog");
    assert.equal(by["Microsoft Store App"].available, null, "Store-Pakete lassen sich nicht gezielt aktualisieren und zählen nicht");
    // Filter, Suche, Seite.
    assert.deepEqual((await ok(`/api/rmm/software?customerId=${ids.A}&device=${ids.g1}&filter=updates`)).rows.map((x) => x.name), ["Google Chrome"]);
    assert.deepEqual((await ok(`/api/rmm/software?customerId=${ids.A}&device=${ids.g1}&filter=vulns`)).rows.map((x) => x.name), ["7-Zip 23.01 (x64)"]);
    const s = await ok(`/api/rmm/software?customerId=${ids.A}&device=${ids.g1}&q=${encodeURIComponent("contoso")}`);
    assert.deepEqual([s.total, s.counts.all], [1, 1]);
    const pg = await ok(`/api/rmm/software?customerId=${ids.A}&device=${ids.g1}&limit=2&offset=2`);
    assert.deepEqual([pg.total, pg.rows.map((x) => x.name)], [5, ["Google Chrome", "Mozilla Firefox (x64 de)"]]);
    // Agent ohne Doku-Gerät (kein Bestand), Schrankgerät (kein Agent).
    const none = await ok(`/api/rmm/software?customerId=${ids.A}&device=a${ids.a3}`);
    assert.deepEqual([none.hasAgent, none.rows.length, none.total], [true, 0, 0]);
    const rack = await ok(`/api/rmm/software?customerId=${ids.A}&device=r${ids.r1}`);
    assert.deepEqual([rack.hasAgent, rack.rows.length], [false, 0]);
  });

  test("Software zusammengefasst: Geräte, Versionen, Updates, Schwachstellen — je Kunde und gesamt", async () => {
    const g = await ok("/api/rmm/software?limit=200");
    assert.equal(g.level, "aggregate");
    assert.deepEqual(g.coverage, { scanned: 1, total: 4 });
    const by = Object.fromEntries(g.rows.map((x) => [x.name, x]));
    const chrome = by["Google Chrome"];
    assert.deepEqual([chrome.deviceCount, chrome.versionCount, chrome.updateCount, chrome.available, chrome.wingetId],
      [3, 3, 2, "129.0.6668.59", "Google.Chrome"], "der gelöschte Kunde zählt nicht");
    assert.deepEqual(chrome.versions, ["129.0.6668.59", "128.0.6613.120", "127.0.6533.100"], "neueste Version zuerst");
    const zip = by["7-Zip 23.01 (x64)"];
    assert.deepEqual([zip.deviceCount, zip.updateCount, zip.available, zip.vulns, zip.cvssMax, zip.kev], [3, 1, "24.08", 2, 7.8, true], "auch der Rohstand aus dem Softwarebestand zählt");
    assert.equal(by["Microsoft Store App"].updateCount, 0);
    assert.deepEqual(g.counts, { all: 5, updates: 2, vulns: 1 });
    assert.deepEqual((await ok("/api/rmm/software?filter=updates")).rows.map((x) => x.name), ["7-Zip 23.01 (x64)", "Google Chrome"]);
    assert.deepEqual((await ok("/api/rmm/software?filter=vulns")).rows.map((x) => x.name), ["7-Zip 23.01 (x64)"]);
    assert.deepEqual((await ok(`/api/rmm/software?q=${encodeURIComponent("GOOGLE")}`)).rows.map((x) => x.name), ["Google Chrome"], "Suche über Name und Herausgeber, ohne Rücksicht auf Groß-/Kleinschreibung");

    const b = await ok(`/api/rmm/software?customerId=${ids.B}`);
    const bChrome = b.rows.find((x) => x.name === "Google Chrome");
    assert.deepEqual([bChrome.deviceCount, bChrome.updateCount, bChrome.available], [1, 0, null]);
    assert.equal(b.rows.find((x) => x.name === "7-Zip 23.01 (x64)").updateCount, 1);
  });

  test("Software: Geräte mit einem Programm (Klick auf die Gerätezahl)", async () => {
    const r = await ok(`/api/rmm/software?program=${encodeURIComponent("Google Chrome")}&limit=50`);
    assert.equal(r.level, "program");
    assert.deepEqual(r.program, { name: "Google Chrome", publisher: "Google LLC" });
    assert.equal(r.total, 3);
    assert.deepEqual(r.rows.map((x) => `${x.customerName}/${x.deviceName}/${x.version}/${x.available}`), [
      "Beispiel AG/PC-B1/129.0.6668.59/null", "Muster GmbH/PC-1/128.0.6613.120/129.0.6668.59", "Muster GmbH/SRV-1/127.0.6533.100/129.0.6668.59",
    ]);
    assert.equal(r.rows[1].href, `#/kunden/${ids.A}/geraete/${ids.g1}`);
    assert.equal(r.rows[1].wingetId, "Google.Chrome");
    // Auch mit einer anderen Schreibweise desselben Programms (Architektur- und Sprachzusatz).
    assert.equal((await ok(`/api/rmm/software?program=${encodeURIComponent("Mozilla Firefox 130.0.1 (x64 en-US)")}`)).total, 1);
    const zip = await ok(`/api/rmm/software?program=${encodeURIComponent("7-Zip")}&customerId=${ids.A}`);
    assert.equal(zip.total, 2);
    assert.ok(zip.rows.every((x) => x.vulns === 2));
    assert.equal((await ok(`/api/rmm/software?program=${encodeURIComponent("Gibt es nicht")}`)).total, 0);
    // Seiten.
    const page = await ok(`/api/rmm/software?program=${encodeURIComponent("Google Chrome")}&limit=1&offset=2`);
    assert.deepEqual([page.total, page.rows.length, page.rows[0].deviceName], [3, 1, "SRV-1"]);
  });

  // --- Aktivitäten ---------------------------------------------------------------------------------

  const titles = (body) => body.rows.map((r) => r.title);

  test("Aktivitäten: Befehle — nur Ausgeführtes, deutsch, ohne Abfragen, Inventur und Prüfläufe", async () => {
    const r = await ok(`/api/rmm/activity?kind=commands&customerId=${ids.A}&days=7&limit=200`);
    assert.deepEqual(titles(r), [
      "Skript ausgeführt: Temp-Ordner bereinigen", "Neustart nach Rückfrage durchgeführt", "PowerShell-Befehl fehlgeschlagen", "Neustart ausgeführt", "CMD-Befehl ausgeführt",
    ]);
    assert.equal(r.next, null);
    const [script, , failed, , job] = r.rows;
    assert.deepEqual([script.kind, script.level, script.actor, script.device, script.deviceName, script.customerName], ["commands", "ok", "M. Häberle", String(ids.g1), "PC-1", "Muster GmbH"]);
    assert.equal(script.href, `#/kunden/${ids.A}/geraete/${ids.g1}`);
    assert.deepEqual([failed.level, failed.detail], ["crit", "fehlgeschlagen · Exit-Code 1"]);
    assert.equal(job.detail, "Erfolg · Job „Nachtlauf“");
    // Der 10 Tage alte Lauf steht nicht im Zeitraum von 7 Tagen, aber in 30.
    assert.equal((await ok(`/api/rmm/activity?kind=commands&customerId=${ids.A}&days=30&limit=200`)).rows.length, 6);
    // Der gelöschte Kunde fehlt überall.
    const all = await ok("/api/rmm/activity?kind=all&limit=200");
    assert.ok(!all.rows.some((x) => x.customerName === "Gelöscht AG" || /Gelöscht/.test(x.title + x.detail)));
  });

  test("Aktivitäten: Updates — Windows-Updates mit KB, Software je Paket, keine Doppelung; Suche nur je Gerät", async () => {
    const r = await ok(`/api/rmm/activity?kind=updates&customerId=${ids.A}&days=7&limit=200`);
    assert.deepEqual(titles(r), ["Windows-Updates installiert", "Software aktualisiert: Google Chrome", "Software-Update fehlgeschlagen: 7-Zip"]);
    assert.match(r.rows[0].detail, /^1 Update: KB5042881 · Erfolg · Patchverwaltung$/);
    assert.equal(r.rows[1].detail, "128.0 → 129.0");
    assert.equal(r.rows[2].level, "crit");
    assert.equal(r.rows[2].deviceName, "SRV-1");
    const dev = await ok(`/api/rmm/activity?kind=updates&customerId=${ids.A}&device=${ids.g1}&days=7&limit=200`);
    assert.deepEqual(titles(dev), ["Windows-Update-Suche abgeschlossen", "Windows-Updates installiert", "Software aktualisiert: Google Chrome"]);
    assert.ok(dev.rows.every((x) => x.device === String(ids.g1) && x.deviceName === "PC-1"));
  });

  test("Aktivitäten: Alarme — geöffnet, bestätigt und behoben als eigene Ereignisse", async () => {
    const r = await ok(`/api/rmm/activity?kind=alerts&customerId=${ids.A}&days=7&limit=200`);
    assert.deepEqual(titles(r), ["Alarm geöffnet: Laufwerk D: über 90 %", "Alarm behoben: Dienst nicht erreichbar", "Alarm bestätigt: Dienst nicht erreichbar", "Alarm geöffnet: Dienst nicht erreichbar"]);
    assert.deepEqual(r.rows.map((x) => x.level), ["warn", "ok", "info", "crit"]);
    assert.equal(r.rows[0].detail, "Warnung · Check Speicherplatz");
    assert.equal(r.rows[1].detail, "hat sich von selbst erledigt");
    assert.equal(r.rows[2].actor, "J. Weber");
    assert.ok(r.rows.every((x) => /^#\/rmm\/alarme\?alarm=\d+$/.test(x.href)));
    assert.equal((await ok(`/api/rmm/activity?kind=alerts&customerId=${ids.A}&days=1&limit=200`)).rows.length, 2, "Zeitraum: nur was in den letzten 24 Stunden geschah");
    assert.equal((await ok(`/api/rmm/activity?kind=alerts&days=7&limit=200`)).rows.length, 5);
    assert.equal((await ok(`/api/rmm/activity?kind=alerts&customerId=${ids.A}&device=${ids.g2}&limit=200`)).rows.length, 0);
    assert.equal((await ok(`/api/rmm/activity?kind=alerts&customerId=${ids.A}&device=${ids.g1}&limit=200`)).rows.length, 4);
  });

  test("Aktivitäten: Fernsteuerung", async () => {
    const r = await ok(`/api/rmm/activity?kind=remote&days=7&limit=200`);
    assert.deepEqual(titles(r), ["Fernsteuerung gestartet", "Fernsteuerung beendet (12 Min.)"]);
    assert.equal(r.rows[1].detail, "Bildschirm · mit Zustimmung des Benutzers");
    assert.equal(r.rows[1].actor, "J. Weber");
    assert.equal(r.rows[0].detail, "Konsole · ohne Rückfrage");
  });

  test("Aktivitäten: Änderungen — Doku-Verlauf ohne Alarme, Befehle, Zugriffsspuren und Passwörter", async () => {
    const r = await ok(`/api/rmm/activity?kind=changes&customerId=${ids.A}&days=7&limit=200`);
    const t = titles(r);
    assert.ok(t.includes("Gerät „PC-1“ geändert"));
    assert.ok(t.includes("Standort „Bauhof“ angelegt"));
    assert.equal(t.filter((x) => /^Notiz „Notiz \d“ angelegt$/.test(x)).length, 5);
    assert.ok(r.rows.every((x) => x.customerName === "Muster GmbH"), "der Kundenname kommt aus customers, nicht aus der (oft leeren) Abschrift im Verlauf");
    assert.ok(t.includes("Gerät „PC-1“ geändert — fehlgeschlagen"), "Fehlschläge stehen mit Wort da");
    for (const excluded of ["alert-acknowledged", "denied", "secret-revealed", "Router", "GET /x", "Gelöscht"]) {
      assert.ok(!r.rows.some((x) => (x.title + x.detail).includes(excluded)), excluded);
    }
    const dev = await ok(`/api/rmm/activity?kind=changes&customerId=${ids.A}&device=${ids.g1}&limit=200`);
    // Auf dem Gerät ersetzt der Feed den früheren Verlauf: auch Kennwortzugriffe und abgelehnte Versuche.
    assert.deepEqual(titles(dev), [
      "Gerät „PC-1“ geändert — fehlgeschlagen", "Gerät „PC-1“ Kennwort angesehen", "Alarm „PC-1“ Notiz ergänzt", "Alarm „PC-1“ Ticket angelegt",
      "Fernsteuerung „PC-1“ Sitzung — abgelehnt", "Gerät „PC-1“ geändert — abgelehnt", "Befehl angelegt: Dienst-Neustart", "Gerät „PC-1“ geändert",
    ]);
    assert.deepEqual(dev.rows.map((x) => x.level), ["warn", "info", "info", "info", "warn", "warn", "info", "info"]);
    assert.equal(dev.rows[1].actor, "J. Weber");
    assert.equal(dev.rows[6].detail, "Dienst: Spooler", "Befehl in Worten, ohne Rohcode");
    assert.equal(dev.rows[7].detail, "Standort gesetzt: Bauhof");
    assert.equal(dev.rows[7].actor, "A. Weber");
    // Nicht doppelt: Alarm bestätigt (steht als eigene Zeile), zustande gekommene Fernsteuerung, fertiger Befehl, Prüfabfrage.
    const all = titles(dev).join("|");
    assert.ok(!/bestätigt|erledigt|\[check\]/.test(all) && dev.rows.every((x) => !/RESTART_SERVICE|RUN_SCRIPT|command-/.test(x.title + x.detail)));
    // Über Kunde und alle Kunden bleiben sie draußen.
    assert.ok(!(await ok(`/api/rmm/activity?kind=changes&days=7&limit=200`)).rows.some((x) => /Kennwort|abgelehnt/.test(x.title)));
    // Über alle Kunden: Gerätename und Verweis kommen aus dem Doku-Gerät, Zeilen ohne Gerät haben keinen.
    const global = (await ok("/api/rmm/activity?kind=changes&days=7&limit=200")).rows;
    const other = global.find((x) => x.title === "Gerät „PC-B1“ geändert");
    assert.deepEqual([other.customerName, other.device, other.deviceName, other.href], ["Beispiel AG", String(ids.g3), "PC-B1", `#/kunden/${ids.B}/geraete/${ids.g3}`]);
    const site = global.find((x) => x.title === "Standort „Bauhof“ angelegt");
    assert.deepEqual([site.device, site.deviceName, site.href], [null, "", `#/kunden/${ids.A}`]);
    const rack = await ok(`/api/rmm/activity?kind=all&customerId=${ids.A}&device=r${ids.r1}&limit=200`);
    assert.deepEqual(titles(rack), ["Gerät im Schrank „Switch-1“ angelegt"]);
  });

  test("Geräte-Feed vollständig: ohne Zeitgrenze (days=all), mindestens die letzten Einträge, Mehr laden darüber hinaus", async () => {
    const week = await ok(`/api/rmm/activity?kind=changes&customerId=${ids.A}&device=${ids.g1}&limit=200`);
    assert.ok(!titles(week).includes("Gerät „PC-1“ angelegt"), "7 Tage: der 200 Tage alte Eintrag fehlt");
    const everything = await ok(`/api/rmm/activity?kind=changes&customerId=${ids.A}&device=${ids.g1}&days=all&limit=200`);
    assert.equal(everything.rows.length, week.rows.length + 1);
    assert.equal(titles(everything)[titles(everything).length - 1], "Gerät „PC-1“ angelegt", "ältester zuletzt, ohne 90-Tage-Grenze");
    // Alle Arten zusammen, in Seiten zu 5 lückenlos.
    const full = (await ok(`/api/rmm/activity?kind=all&customerId=${ids.A}&device=${ids.g1}&days=all&limit=200`)).rows;
    assert.ok(full.length >= 12);
    const got = [];
    let next = null;
    do {
      const page = await ok(`/api/rmm/activity?kind=all&customerId=${ids.A}&device=${ids.g1}&days=all&limit=5${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      got.push(...page.rows);
      next = page.next;
    } while (next);
    assert.deepEqual(got, full);
    // Was schon als eigene Zeile erscheint, kommt nicht doppelt vor (Alarm: geöffnet/bestätigt/behoben je einmal).
    assert.equal(full.filter((x) => /^Alarm bestätigt/.test(x.title)).length, 1, "ein bestätigter Alarm, einmal (die Audit-Zeile dazu ist verdeckt)");
    assert.ok(full.every((x) => x.at), "keine Zeile ohne Zeitpunkt (nie bestätigte/behobene Alarme)");
    // Über alle Kunden bleibt es bei 90 Tagen als größtem Zeitraum, days=all ist dort trotzdem erlaubt (kein 400).
    assert.equal((await get("/api/rmm/activity?days=all&limit=5")).status, 200);
    assert.equal((await get("/api/rmm/activity?days=91")).status, 400);
  });

  test("Aktivitäten: Blättern über next lückenlos — auch mitten in Einträgen mit derselben Zeit", async () => {
    for (const kind of ["changes", "all"]) {
      const full = (await ok(`/api/rmm/activity?kind=${kind}&customerId=${ids.A}&days=7&limit=200`)).rows;
      for (const size of [1, 2, 3, 4]) {
        const got = [];
        let next = null;
        let pages = 0;
        do {
          const page = await ok(`/api/rmm/activity?kind=${kind}&customerId=${ids.A}&days=7&limit=${size}${next ? `&before=${encodeURIComponent(next)}` : ""}`);
          got.push(...page.rows);
          next = page.next;
          pages += 1;
          assert.ok(pages < 60, "Blättern endet");
        } while (next);
        assert.deepEqual(got, full, `${kind} in Seiten zu ${size}`);
      }
    }
    // Sortierung: neueste zuerst.
    const rows = (await ok(`/api/rmm/activity?kind=all&days=30&limit=200`)).rows;
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].at >= rows[i].at, `Zeile ${i}`);
    // Eine Marke nur mit Zeit (ohne Kennung) blättert ebenfalls.
    const first = await ok(`/api/rmm/activity?kind=changes&customerId=${ids.A}&limit=1`);
    const t0 = first.next.split("|")[0];
    const after = await ok(`/api/rmm/activity?kind=changes&customerId=${ids.A}&limit=200&before=${encodeURIComponent(t0)}`);
    assert.ok(after.rows.every((x) => x.at < new Date(t0).toISOString()));
  });

  test("Aktivitäten: Verlaufsrecht — ohne es fehlt „changes“ in „all“ und wird bei ausdrücklicher Anfrage verweigert", async () => {
    const noHistory = { "x-history": "0" };
    const all = await ok(`/api/rmm/activity?kind=all&customerId=${ids.A}&limit=200`, noHistory);
    assert.ok(all.rows.length > 0);
    assert.ok(!all.rows.some((x) => x.kind === "changes"));
    const withHistory = await ok(`/api/rmm/activity?kind=all&customerId=${ids.A}&limit=200`);
    assert.ok(withHistory.rows.some((x) => x.kind === "changes"));
    assert.equal((await get(`/api/rmm/activity?kind=changes&customerId=${ids.A}`, noHistory)).status, 403);
    assert.equal((await get(`/api/rmm/activity?kind=commands&customerId=${ids.A}`, noHistory)).status, 200);
  });

  test("Aktivitäten: jede Zeile ist vollständig und lesbar (kein Rohcode, kein leerer Titel)", async () => {
    const rows = (await ok(`/api/rmm/activity?kind=all&days=90&limit=200`)).rows;
    assert.ok(rows.length >= 20);
    for (const r of rows) {
      assert.deepEqual(Object.keys(r).sort(), ["actor", "at", "customerId", "customerName", "detail", "device", "deviceName", "href", "kind", "level", "title"]);
      assert.ok(["commands", "alerts", "updates", "changes", "remote"].includes(r.kind), r.kind);
      assert.ok(["ok", "warn", "crit", "info"].includes(r.level), r.level);
      assert.ok(r.title.length > 3 && !/\b[A-Z]{2,}(_[A-Z0-9]+)+\b/.test(r.title + r.detail), r.title);
      assert.ok(!Number.isNaN(Date.parse(r.at)));
    }
  });

  // --- Ausgeführte Aktionen ------------------------------------------------------------------------

  test("Karte „Ausgeführte Aktionen“: Zähler je Kunde, Gerät und gesamt", async () => {
    const a = await ok(`/api/rmm/actions-summary?customerId=${ids.A}&days=7`);
    assert.deepEqual([a.windowsUpdates, a.softwareUpdates, a.scriptsAndJobs, a.remoteSessions, a.reboots, a.days], [3, 1, 2, 1, 2, 7]);
    const all = await ok(`/api/rmm/actions-summary?days=7`);
    assert.deepEqual([all.windowsUpdates, all.softwareUpdates, all.scriptsAndJobs, all.remoteSessions, all.reboots], [3, 1, 3, 2, 2], "Kunde B kommt dazu, der gelöschte nicht");
    const dev = await ok(`/api/rmm/actions-summary?customerId=${ids.A}&device=${ids.g1}`);
    assert.deepEqual([dev.windowsUpdates, dev.softwareUpdates, dev.scriptsAndJobs, dev.remoteSessions, dev.reboots], [1, 1, 2, 1, 2]);
    const other = await ok(`/api/rmm/actions-summary?customerId=${ids.A}&device=${ids.g2}`);
    assert.deepEqual([other.windowsUpdates, other.softwareUpdates, other.scriptsAndJobs, other.remoteSessions, other.reboots], [1, 0, 0, 0, 0]);
    // Ein längerer Zeitraum holt den 10 Tage alten Skriptlauf dazu.
    assert.equal((await ok(`/api/rmm/actions-summary?customerId=${ids.A}&days=30`)).scriptsAndJobs, 3);
    // Der REBOOT der Neustart-Steuerung nach Fristablauf (Kunde B, source 'reboot') zählt nicht neben der Rückfrage.
    assert.equal((await ok(`/api/rmm/actions-summary?customerId=${ids.B}&days=7`)).reboots, 0);
    // Schrankgerät: kein Agent, nichts.
    const rack = await ok(`/api/rmm/actions-summary?customerId=${ids.A}&device=r${ids.r1}`);
    assert.deepEqual([rack.windowsUpdates, rack.softwareUpdates, rack.scriptsAndJobs, rack.remoteSessions, rack.reboots], [0, 0, 0, 0, 0]);
  });

  // Zahl der Karte „Ausgeführte Aktionen“ ↔ Länge der Liste, auf die sie führt: gleiche Bedingungen, gleiche Menge.
  async function countAll(kind, scopeQ, days) {
    let n = 0;
    let next = null;
    do {
      const page = await ok(`/api/rmm/activity?kind=${kind}&days=${days}&limit=200${scopeQ}${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      n += page.rows.length;
      next = page.next;
    } while (next);
    return n;
  }
  async function cardVsLists(scopeQ, days, label) {
    const sum = await ok(`/api/rmm/actions-summary?days=${days}${scopeQ}`);
    const patch = await ok(`/api/rmm/patching?status=installed&days=${days}&limit=1${scopeQ}`);
    assert.equal(sum.windowsUpdates, patch.total, `${label} ${days} Tage: Windows-Updates`);
    assert.equal(sum.softwareUpdates, await countAll("swupdates", scopeQ, days), `${label} ${days} Tage: Software-Updates`);
    assert.equal(sum.scriptsAndJobs, await countAll("scripts", scopeQ, days), `${label} ${days} Tage: Skripte und Jobs`);
    assert.equal(sum.remoteSessions, await countAll("remote", scopeQ, days), `${label} ${days} Tage: Fernsteuerungen`);
    assert.equal(sum.reboots, await countAll("reboots", scopeQ, days), `${label} ${days} Tage: Neustarts`);
    return sum;
  }

  test("Karte „Ausgeführte Aktionen“: jede Zahl ist die Länge der Liste, auf die sie führt (Bereiche und Zeiträume)", async () => {
    const scopes = [
      ["gesamt", ""], ["Kunde A", `&customerId=${ids.A}`], ["Kunde B", `&customerId=${ids.B}`],
      ["Gerät g1", `&customerId=${ids.A}&device=${ids.g1}`], ["Gerät g2", `&customerId=${ids.A}&device=${ids.g2}`],
      ["Agent a4", `&customerId=${ids.B}&device=${ids.g3}`], ["Agent ohne Gerät", `&customerId=${ids.A}&device=agent-${ids.a3}`],
      ["Schrankgerät", `&customerId=${ids.A}&device=r${ids.r1}`],
    ];
    let nonZero = 0;
    for (const [label, q1] of scopes) {
      for (const days of [1, 7, 30, 90]) {
        const sum = await cardVsLists(q1, days, label);
        nonZero += Object.values(sum).filter((v) => typeof v === "number" && v > 0 && v !== days).length;
      }
    }
    assert.ok(nonZero > 10, "die Prüfung sieht echte Zahlen, nicht nur Nullen");
  });

  test("Karte ↔ Listen an den Rändern: Fernsitzung über die Zeitgrenze, Installation vor und im Fenster, Job-Befehle mit lesendem Typ", async () => {
    const c = await customer("Rand GmbH");
    try {
      const g = await gdev(c, "PC-RAND");
      const a = await agent(c, g, "PC-RAND");
      const day = 1440;
      await patch(a, U1, { status: "installed", title: "Rand 1 (KB1)", kb: "1", installedMin: 3 * day });
      await patch(a, U2, { status: "installed", title: "Rand 2 (KB2)", kb: "2", installedMin: 20 * day });
      await patch(a, U3, { status: "reboot_required", title: "Rand 3 (KB3)", kb: "3", installedMin: 6 * day });
      // Fernsitzungen: öffnete vor 8 Tagen, endete vor 6 (zählt im 7-Tage-Fenster mit dem Ende); vor 10 Tagen beendet (nur 30 Tage); noch offen.
      const rs = (openedMin, closedMin) => q(`INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, consent, opened_at, closed_at) VALUES ($1, $2, 'J. Weber', 'desktop', 'user-consent', $3, $4)`,
        [a, c, ago(openedMin), closedMin == null ? null : ago(closedMin)]);
      await rs(8 * day, 6 * day);
      await rs(11 * day, 10 * day);
      await rs(30, null);
      // Neustarts: Befehl (zählt), Befehl der Neustart-Steuerung (zählt nicht), Rückfrage abgeschlossen (zählt), offene Rückfrage (nicht).
      const cmd = (type, status, minutes, o = {}) => q(
        `INSERT INTO rmm_commands (customer_id, agent_id, type, params, status, created_by, created_at, expires_at, finished_at, source, job_run_id)
         VALUES ($1, $2, $3, '{}', $4, 'x', $5, now() + interval '1 day', $6, $7, $8)`,
        [c, a, type, status, ago(minutes + 5), ago(minutes), o.source || "manual", o.run || null]);
      await cmd("REBOOT", "success", 2 * day);
      await cmd("REBOOT", "success", 3 * day, { source: "reboot" });
      await cmd("REBOOT", "failed", 4 * day);
      await q(`INSERT INTO rmm_reboot_requests (agent_id, customer_id, status, finished_at, reason, requested_by) VALUES ($1, $2, 'done', $3, 'Windows-Updates', 'Patchverwaltung')`, [a, c, ago(2 * day)]);
      await q(`INSERT INTO rmm_reboot_requests (agent_id, customer_id, status) VALUES ($1, $2, 'prompting')`, [a, c]);
      // Skripte und Jobs: Skript (zählt), Skript fehlgeschlagen (nicht), Prüfskript (nicht), lesender Typ innerhalb eines Jobs (zählt), Update-Befehl in einem Job (eigene Zeile, nicht).
      const run = (await q(`INSERT INTO rmm_job_runs (customer_id, job_name, steps, expires_at) VALUES ($1, 'Rand-Job', '[]', now() + interval '1 day') RETURNING id`, [c])).rows[0].id;
      await cmd("RUN_SCRIPT", "success", day);
      await cmd("RUN_SCRIPT", "failed", day);
      await cmd("RUN_SCRIPT", "success", day, { source: "check" });
      await cmd("SERVICE_LIST", "success", day, { source: "job", run });
      await cmd("PATCH_INSTALL", "success", day, { source: "job", run });
      await q(`INSERT INTO rmm_swupdate_log (customer_id, agent_id, hostname, package_id, name, outcome, created_at) VALUES ($1, $2, 'PC-RAND', 'X.Y', 'Xy', 'success', $3), ($1, $2, 'PC-RAND', 'X.Z', 'Xz', 'reboot', $4), ($1, $2, 'PC-RAND', 'X.F', 'Xf', 'failed', $3)`,
        [c, a, ago(day), ago(9 * day)]);
      for (const days of [1, 7, 30, 90]) {
        for (const q1 of [`&customerId=${c}`, `&customerId=${c}&device=${g}`, ""]) await cardVsLists(q1, days, `Rand ${q1}`);
      }
      const s7 = await ok(`/api/rmm/actions-summary?customerId=${c}&days=7`);
      assert.deepEqual([s7.windowsUpdates, s7.softwareUpdates, s7.scriptsAndJobs, s7.remoteSessions, s7.reboots], [2, 1, 2, 2, 2], "Werte der Fixture");
      const s30 = await ok(`/api/rmm/actions-summary?customerId=${c}&days=30`);
      assert.deepEqual([s30.windowsUpdates, s30.softwareUpdates, s30.scriptsAndJobs, s30.remoteSessions, s30.reboots], [3, 2, 2, 3, 2]);
    } finally {
      await q(`DELETE FROM customers WHERE id = $1`, [c]);
    }
  });

  test("Migration 058 ist wiederholbar (IF NOT EXISTS) und legt die Indizes an", async () => {
    const fs = require("fs");
    const path = require("path");
    const sql = fs.readFileSync(path.join(__dirname, "migrations", "058_rmm_overview_indexes.sql"), "utf8");
    await q(sql);
    await q(sql);
    const have = (await q(`SELECT indexname FROM pg_indexes WHERE indexname LIKE 'idx_commands_feed_%' OR indexname IN ('idx_alerts_opened', 'idx_audit_customer_created', 'idx_swupdate_log_created')`)).rows.map((r) => r.indexname);
    for (const n of ["idx_commands_feed_finished", "idx_commands_feed_customer", "idx_commands_feed_agent", "idx_alerts_opened", "idx_audit_customer_created", "idx_swupdate_log_created"]) {
      assert.ok(have.includes(n), n);
    }
  });
}
