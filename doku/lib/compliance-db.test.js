// Grundschutz (Paket G2) gegen eine Wegwerf-Datenbank: Migration 067, Gerätebild aus allen Quellen,
// wirksame Regeln über die Richtlinien-Ebenen (Kunde überschreibt Global, Server-Regel nur auf Servern),
// Abgleich idempotent (first_at bleibt), Zustandswechsel, Ereignis nur bei neuer hoher Abweichung, keine
// Ereignisse für Demo-Kunden und nach Regeländerung, Score-Abzüge, Lesen für Gerät/Kunde/Lagebild/
// Kachel/Attention/Monatsbericht und der Tagesjob-Takt 05:45.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("../test-db");

if (!enabled) {
  test("compliance-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.PUBLIC_BASE_URL = "https://doku.example.test";
  const store = require("./compliance-store");
  const hsStore = require("./health-score-store");
  const lib = require("@emha/stack-core/stack-events");
  const dokuEvents = require("./doku-events");
  let db, q;
  const ids = {};
  const quiet = { log() {}, warn() {}, error() {} };
  const NOW = Date.now();
  let seq = 0;

  const customer = async (name, { deleted = false, central = null } = {}) =>
    (await q(`INSERT INTO customers (name, deleted_at, central_id) VALUES ($1, $2, $3) RETURNING id`, [name, deleted ? new Date() : null, central])).rows[0].id;
  const device = async (cid, name, { os = "Windows 11 Pro", exempt = false } = {}) => (await q(
    `INSERT INTO general_devices (customer_id, name, geraetetyp, os, rmm_exempt, rmm_exempt_reason) VALUES ($1, $2, 'PC', $3, $4, $5) RETURNING id`,
    [cid, name, os, exempt, exempt ? "Messrechner ohne Netz" : ""])).rows[0].id;
  const agent = async (cid, gid, host, { status = "active", pending = false, os = "Windows 11 Pro", deviceType = "desktop" } = {}) => {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, agent_version, service_mode,
                               last_seen_at, last_heartbeat_at, enrolled_at, approval_pending_at, os, device_type, software_scanned_at, last_patch_scan_at)
       VALUES ($1, $2, $3, $4, $5, '2.7.4', true, now(), now(), now() - interval '60 days', $6, $7, $8, now() - interval '2 hours', now() - interval '3 hours') RETURNING id`,
      [cid, gid, host, `gs-hash-${seq}`, status, pending ? new Date() : null, os, deviceType])).rows[0].id;
  };
  const metric = async (gid, aid, minutesAgo, { bitlocker = "Aktiviert", reboot = false, firewall = true } = {}) => q(
    `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, mem_percent, disks, pending_reboot, bitlocker, firewall_ok)
     VALUES ($1, $2, now() - ($3 || ' minutes')::interval, 5, 20, '[]'::jsonb, $4, $5, $6)`, [gid, aid, String(minutesAgo), reboot, bitlocker, firewall]);
  const software = async (aid, list) => {
    for (const [name, version] of list) {
      await q(`INSERT INTO rmm_device_software (agent_id, name, version, name_key) VALUES ($1, $2, $3, lower($2))`, [aid, name, version]);
    }
  };
  const policyOf = async (scope, ref = {}) => {
    if (scope === "global") return (await q(`SELECT id FROM rmm_policies WHERE scope = 'global'`)).rows[0].id;
    const col = { customer: "customer_id", location: "location_id", device: "general_device_id", role: "role" }[scope];
    return (await q(`INSERT INTO rmm_policies (scope, ${col}, settings, updated_by) VALUES ($1, $2, '{}'::jsonb, 'test') RETURNING id`, [scope, ref.value])).rows[0].id;
  };
  const rule = async (policyId, kind, config = {}, { severity = "high", active = true } = {}) =>
    (await q(`INSERT INTO rmm_policy_rules (policy_id, kind, config, severity, active, updated_at) VALUES ($1, $2, $3::jsonb, $4, $5, now() - interval '1 day') RETURNING id`,
      [policyId, kind, JSON.stringify({ applies_to: "all", ...config }), severity, active])).rows[0].id;
  const rows = async (aid) => (await q(
    `SELECT r.kind, c.state, c.detail, c.first_at, c.last_at FROM rmm_compliance c JOIN rmm_policy_rules r ON r.id = c.rule_id WHERE c.agent_id = $1 ORDER BY r.kind`, [aid])).rows;
  const stateOf = async (aid, kind) => ((await rows(aid)).find((r) => r.kind === kind) || {}).state;
  const events = async () => (await q("SELECT payload_json FROM event_outbox")).rows.map((r) => JSON.parse(r.payload_json)).filter((e) => e.type === "policy.deviation");
  const run = (opts = {}) => store.evaluate(db.pool, { log: quiet, ...opts });

  before(async () => {
    db = await freshDb();
    q = (sql, params) => db.pool.query(sql, params);
    const emitter = lib.createEventEmitter({ app: "doku", adapter: lib.pgOutbox(db.pool), log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Kundenstamm"); } });
    await emitter.start();
    dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });

    ids.A = await customer("Alpha GmbH", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000101" });
    ids.B = await customer("Beta AG", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000102" });
    ids.T = await customer("Gelöscht AG", { deleted: true });
    ids.D = await customer("Demo GmbH", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000104" });
    await q(`INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
             VALUES ($1, 'Demo GmbH', 'rmm_demo', 'RMM-Demo', 'created', 'Demo', 'seed-demo')`, [ids.D]);

    // Soll-Vorgaben: Global verbietet AnyDesk/TeamViewer (hoch), verlangt BitLocker (hoch), SMBv1 aus (hoch, ab 2.8),
    // Updates ≤ 30 Tage (mittel), Datensicherung ≤ 3 Tage nur auf Servern (hoch). Alpha verlangt dazu Sophos (mittel),
    // Beta nimmt das Verbot für sich zurück.
    ids.pGlobal = await policyOf("global");
    ids.rForbidden = await rule(ids.pGlobal, "forbidden_software", { patterns: ["AnyDesk*", "TeamViewer*"] });
    ids.rCrypt = await rule(ids.pGlobal, "disk_encryption");
    ids.rSmb = await rule(ids.pGlobal, "smb1_disabled");
    ids.rPatch = await rule(ids.pGlobal, "patch_backlog_max_days", { days: 30 }, { severity: "medium" });
    ids.rBackup = await rule(ids.pGlobal, "backup_last_success_max_days", { days: 3, applies_to: "servers" });
    ids.pA = await policyOf("customer", { value: ids.A });
    ids.rRequired = await rule(ids.pA, "required_software", { patterns: ["Sophos*"] }, { severity: "medium" });
    ids.pB = await policyOf("customer", { value: ids.B });
    ids.rForbiddenOffB = await rule(ids.pB, "forbidden_software", { patterns: [] }, { active: false });

    ids.gAd = await device(ids.A, "PC-ANYDESK");
    ids.aAd = await agent(ids.A, ids.gAd, "PC-ANYDESK");
    await metric(ids.gAd, ids.aAd, 2);
    await software(ids.aAd, [["AnyDesk", "8.0.1"], ["Sophos Endpoint Agent", "2024.2"]]);

    ids.gBl = await device(ids.A, "PC-OHNE-BL");
    ids.aBl = await agent(ids.A, ids.gBl, "PC-OHNE-BL");
    await metric(ids.gBl, ids.aBl, 2, { bitlocker: "Nicht aktiviert" });
    await software(ids.aBl, [["Sophos Endpoint Agent", "2024.2"]]);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, severity, status, first_seen_at) VALUES ($1, 'kb-alt', 'KB1', 'KB1', 'Critical', 'detected', now() - interval '45 days')`, [ids.aBl]);

    ids.gSrv = await device(ids.A, "SRV-01", { os: "Windows Server 2022" });
    ids.aSrv = await agent(ids.A, ids.gSrv, "SRV-01", { os: "Windows Server 2022 Standard", deviceType: "server" });
    await metric(ids.gSrv, ids.aSrv, 1);
    await software(ids.aSrv, [["Sophos Server Protection", "2024.1"], ["Veeam Backup & Replication", "12.3"]]);
    await q(`INSERT INTO rmm_backup_agents (agent_id, last_result_at, monitoring) VALUES ($1, now() - interval '1 hour', true)`, [ids.aSrv]);
    await q(`INSERT INTO rmm_backup_jobs (agent_id, job_key, product, name, last_run_at, last_result, last_success_at, first_seen_at)
             VALUES ($1, 'j1', 'veeam_br', 'Server täglich', now() - interval '3 hours', 'failed', now() - interval '5 days 12 hours', now() - interval '60 days')`, [ids.aSrv]);

    ids.gQuar = await device(ids.A, "PC-QUARANTAENE");
    ids.aQuar = await agent(ids.A, ids.gQuar, "PC-QUARANTAENE", { status: "quarantined", pending: true });
    await software(ids.aQuar, [["AnyDesk", "8"]]);

    ids.gEx = await device(ids.A, "MESS-01", { exempt: true });
    ids.aEx = await agent(ids.A, ids.gEx, "MESS-01");
    await metric(ids.gEx, ids.aEx, 2, { bitlocker: "Nicht aktiviert" });
    await software(ids.aEx, [["AnyDesk", "7"], ["Sophos Endpoint Agent", "2024.2"]]);

    ids.gB = await device(ids.B, "PC-BETA");
    ids.aB = await agent(ids.B, ids.gB, "PC-BETA");
    await metric(ids.gB, ids.aB, 2);
    await software(ids.aB, [["AnyDesk", "8.0.1"]]);

    ids.gT = await device(ids.T, "PC-T");
    ids.aT = await agent(ids.T, ids.gT, "PC-T");
    await software(ids.aT, [["AnyDesk", "8"]]);

    ids.gD = await device(ids.D, "PC-DEMO");
    ids.aD = await agent(ids.D, ids.gD, "PC-DEMO");
    await metric(ids.gD, ids.aD, 2);
    await software(ids.aD, [["Google Chrome", "140"]]);
  });
  after(async () => {
    dokuEvents.useForTests({});
    await db.drop();
  });

  test("Migration 067: Regelart, Schwere und Zustand werden geprüft, je Ebene eine Zeile je Regelart, CASCADE", async () => {
    await assert.rejects(q(`INSERT INTO rmm_policy_rules (policy_id, kind) VALUES ($1, 'quatsch')`, [ids.pGlobal]), /rmm_policy_rules_kind_check/);
    await assert.rejects(q(`INSERT INTO rmm_policy_rules (policy_id, kind, severity) VALUES ($1, 'av_active', 'kritisch')`, [ids.pGlobal]), /rmm_policy_rules_severity_check/);
    await assert.rejects(q(`INSERT INTO rmm_policy_rules (policy_id, kind, config) VALUES ($1, 'av_active', '[]'::jsonb)`, [ids.pGlobal]), /rmm_policy_rules_config_check/);
    await assert.rejects(q(`INSERT INTO rmm_policy_rules (policy_id, kind) VALUES ($1, 'smb1_disabled')`, [ids.pGlobal]), /unique|duplicate|eindeutig/i);
    await assert.rejects(q(`INSERT INTO rmm_compliance (agent_id, rule_id, state) VALUES ($1, $2, 'gut')`, [ids.aAd, ids.rSmb]), /check/i);
    const tmp = await policyOf("location", { value: (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Lager') RETURNING id`, [ids.A])).rows[0].id });
    await rule(tmp, "av_active");
    await q(`DELETE FROM rmm_policies WHERE id = $1`, [tmp]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_policy_rules WHERE policy_id = $1`, [tmp])).rows[0].n, 0);
  });

  test("Abgleich: wirksame Regeln je Gerät, Befund in Worten, unbekannt mit Hinweis ab Agent 2.8", async () => {
    const r = await run({ now: NOW });
    assert.ok(r.results > 0);
    assert.equal(r.raised, 0, "erster Abgleich meldet nichts");
    const ad = await rows(ids.aAd);
    assert.deepEqual(ad.map((x) => [x.kind, x.state]), [
      ["disk_encryption", "ok"], ["forbidden_software", "deviation"], ["patch_backlog_max_days", "ok"], ["required_software", "ok"], ["smb1_disabled", "unknown"],
    ], "keine Datensicherungs-Regel auf einem Arbeitsplatz");
    assert.deepEqual(ad.find((x) => x.kind === "forbidden_software").detail.items, ["AnyDesk 8.0.1"]);
    assert.equal(ad.find((x) => x.kind === "smb1_disabled").detail.hint, "agent28");
    assert.equal(await stateOf(ids.aBl, "disk_encryption"), "deviation");
    assert.equal(await stateOf(ids.aBl, "patch_backlog_max_days"), "deviation");
    assert.equal(await stateOf(ids.aSrv, "backup_last_success_max_days"), "deviation");
    assert.match((await rows(ids.aSrv)).find((x) => x.kind === "backup_last_success_max_days").detail.text, /Seit 5 Tagen/);
    assert.equal(await stateOf(ids.aB, "forbidden_software"), undefined, "Beta nimmt das Verbot zurück");
    assert.equal((await rows(ids.aB)).length, 3, "Verschlüsselung, SMBv1, Updates");
    assert.equal((await rows(ids.aQuar)).length, 0, "Quarantäne wird nicht abgeglichen");
    assert.equal((await rows(ids.aT)).length, 0, "Kunde im Papierkorb wird nicht abgeglichen");
  });

  test("Abgleich idempotent: zweiter Lauf lässt first_at stehen, ein Zustandswechsel setzt es neu", async () => {
    const before = (await rows(ids.aBl)).find((x) => x.kind === "disk_encryption");
    await run({ now: NOW + 60000 });
    const again = (await rows(ids.aBl)).find((x) => x.kind === "disk_encryption");
    assert.equal(again.first_at.getTime(), before.first_at.getTime());
    assert.ok(again.last_at.getTime() > before.last_at.getTime());
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_compliance WHERE agent_id = $1`, [ids.aBl])).rows[0].n, 5, "keine doppelten Zeilen");
    await metric(ids.gBl, ids.aBl, 0, { bitlocker: "Aktiviert" });
    await run({ now: NOW + 120000, agentIds: [ids.aBl] });
    const fixed = (await rows(ids.aBl)).find((x) => x.kind === "disk_encryption");
    assert.equal(fixed.state, "ok");
    assert.ok(fixed.first_at.getTime() > before.first_at.getTime(), "seit = Zeitpunkt des Wechsels");
  });

  test("Ereignis nur beim Wechsel in eine hohe Abweichung: einmal, nicht für mittel, nicht für Demo, nicht nach Regeländerung", async () => {
    assert.equal((await events()).length, 0);
    // PC-OHNE-BL: Verschlüsselung wieder aus → neu und hoch → genau ein Ereignis.
    await metric(ids.gBl, ids.aBl, 0, { bitlocker: "Nicht aktiviert" });
    const r1 = await run({ now: NOW + 180000 });
    assert.equal(r1.raised, 1);
    const [e] = await events();
    assert.equal(e.data.device, "PC-OHNE-BL");
    assert.equal(e.data.kind, "disk_encryption");
    assert.equal(e.data.severity, "high");
    assert.equal(e.customer_id, "aaaaaaaa-bbbb-cccc-dddd-000000000101");
    assert.equal(e.subject.ref, `emha:doku:device:g${ids.gBl}`);
    assert.equal((await run({ now: NOW + 240000 })).raised, 0, "dieselbe Abweichung meldet nicht erneut");
    // Mittel: Pflicht-Software fehlt bei PC-ANYDESK → kein Ereignis.
    await q(`DELETE FROM rmm_device_software WHERE agent_id = $1 AND name LIKE 'Sophos%'`, [ids.aAd]);
    assert.equal((await run({ now: NOW + 300000 })).raised, 0);
    assert.equal(await stateOf(ids.aAd, "required_software"), "deviation");
    // Demo: AnyDesk taucht auf → Abweichung, aber kein Ereignis.
    await software(ids.aD, [["AnyDesk", "9"]]);
    assert.equal((await run({ now: NOW + 360000 })).raised, 0);
    assert.equal(await stateOf(ids.aD, "forbidden_software"), "deviation");
    await q(`DELETE FROM rmm_device_software WHERE agent_id = $1 AND name = 'AnyDesk'`, [ids.aD]);
    // Regel geändert seit dem letzten Abgleich: SRV-01 wird durch die Änderung abweichend — Folge der
    // Änderung, kein neuer Fund, also kein Ereignis. Danach zurück, ebenfalls still.
    const setPatterns = (patterns) => q(`UPDATE rmm_policy_rules SET config = $2::jsonb, updated_at = now() + interval '1 hour' WHERE id = $1`,
      [ids.rForbidden, JSON.stringify({ patterns, applies_to: "all" })]);
    await setPatterns(["AnyDesk*", "TeamViewer*", "Veeam*"]);
    assert.equal((await run({ now: NOW + 420000 })).raised, 0);
    assert.equal(await stateOf(ids.aSrv, "forbidden_software"), "deviation");
    await setPatterns(["AnyDesk*", "TeamViewer*"]);
    await run({ now: NOW + 450000 });
    assert.equal(await stateOf(ids.aSrv, "forbidden_software"), "ok");
    assert.equal((await events()).length, 1);
  });

  test("Regel abgeschaltet oder überschrieben: die Zeilen verschwinden beim nächsten Abgleich", async () => {
    assert.ok(await stateOf(ids.aSrv, "disk_encryption"));
    const off = await rule(ids.pA, "disk_encryption", {}, { active: false });
    await run({ now: NOW + 480000 });
    assert.equal(await stateOf(ids.aSrv, "disk_encryption"), undefined);
    assert.equal(await stateOf(ids.aB, "disk_encryption"), "ok", "beim anderen Kunden gilt Global weiter");
    await q(`DELETE FROM rmm_policy_rules WHERE id = $1`, [off]);
    await run({ now: NOW + 540000 });
    assert.ok(await stateOf(ids.aSrv, "disk_encryption"));
  });

  test("Sicherheitsblock: bereinigt gespeichert, ein späteres Inventar ohne Block lässt ihn stehen, Abgleich nutzt ihn", async () => {
    const saved = await store.saveSecurity(db.pool, ids.aAd, { smb1_enabled: true, rdp_enabled: "ja", local_admins: ["PC\\Administrator"], collected_at: new Date(NOW - 3600000).toISOString(), token: "geheim" }, { now: NOW });
    assert.equal(saved.smb1_enabled, true);
    const row = (await q(`SELECT data, collected_at FROM rmm_device_security WHERE agent_id = $1`, [ids.aAd])).rows[0];
    assert.equal(row.data.smb1_enabled, true);
    assert.equal(row.data.rdp_enabled, null);
    assert.equal(row.data.token, undefined, "Unbekanntes landet nie in der Datenbank");
    assert.equal(row.data.collected_at, undefined, "Zeit steht in der Spalte");
    assert.equal(await store.saveSecurity(db.pool, ids.aAd, undefined), null);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_security WHERE agent_id = $1`, [ids.aAd])).rows[0].n, 1);
    await run({ now: NOW + 600000, agentIds: [ids.aAd] });
    assert.equal(await stateOf(ids.aAd, "smb1_disabled"), "deviation");
  });

  test("Score: verbotene Software, fehlende Pflicht-Software und Verschlüsselung ziehen ab", async () => {
    const [ad] = await hsStore.computeLive(db.pool, { agentIds: [ids.aAd] });
    const keys = ad.reasons.map((r) => r.key);
    assert.ok(keys.includes("forbiddenSoftware"));
    assert.ok(keys.includes("requiredSoftware"));
    const [bl] = await hsStore.computeLive(db.pool, { agentIds: [ids.aBl] });
    assert.ok(bl.reasons.some((r) => r.key === "diskEncryption"));
  });

  test("Geräteseite: wirksame Regeln mit Zustand, Herkunft und seit; fremder Kunde ist null", async () => {
    const d = await store.deviceCompliance(db.pool, { agentId: ids.aAd, customerId: ids.A });
    assert.equal(d.evaluated, true);
    assert.equal(d.items[0].state, "deviation", "Abweichungen zuerst");
    const forb = d.items.find((i) => i.kind === "forbidden_software");
    assert.equal(forb.layer.label, "Globale Einstellungen");
    assert.equal(forb.severityLabel, "hoch");
    assert.ok(forb.since);
    const req = d.items.find((i) => i.kind === "required_software");
    assert.equal(req.layer.scope, "customer");
    assert.equal(req.layer.customerId, ids.A);
    assert.equal(await store.deviceCompliance(db.pool, { agentId: ids.aAd, customerId: ids.B }), null);
    const quar = await store.deviceCompliance(db.pool, { agentId: ids.aQuar, customerId: ids.A });
    assert.equal(quar.evaluated, false);
    assert.match(quar.note, /Freigabe/);
  });

  test("Kunde: Prozentwert ohne unbekannt, Abweichungen nach Schwere, ausgenommene Geräte zählen nicht", async () => {
    const c = await store.customerCompliance(db.pool, ids.A);
    assert.equal(c.available, true);
    assert.equal(c.devices, 3, "PC-ANYDESK, PC-OHNE-BL, SRV-01 — ohne Quarantäne und MESS-01");
    assert.equal(c.percent, Math.floor((c.ok * 100) / (c.ok + c.deviation)));
    assert.ok(c.deviations.length >= 4);
    assert.equal(c.deviations[0].severity, "high");
    assert.ok(!c.deviations.some((x) => x.name === "MESS-01"));
    const forb = c.rules.find((r) => r.kind === "forbidden_software");
    assert.equal(forb.deviation, 1);
    assert.ok(c.unknownAgent28 >= 2);
    assert.ok(c.origins.includes("Globale Einstellungen"));
    assert.equal((await store.customerCompliance(db.pool, ids.T)).available, false);
  });

  test("Lagebild, Kachel, Attention und Monatsbericht lesen dieselben Zeilen", async () => {
    const o = await store.overview(db.pool, { scope: SYSTEM });
    assert.ok(o.high >= 3);
    assert.ok(o.top.length >= 1 && o.top[0].severity === "high");
    assert.ok(!o.top.some((x) => x.customerName === "Gelöscht AG"));
    const t = await store.summaryTile(db.pool, ids.A, { url: "https://doku.example.test/x" });
    assert.equal(t.item.label, "Grundschutz");
    assert.match(t.item.value, /^\d+ % · \d+ Abweichungen hoch$/);
    assert.equal(t.item.severity, "warning");
    assert.equal(t.grundschutz.percent, (await store.customerCompliance(db.pool, ids.A)).percent);
    const att = await store.attentionItems(db.pool, { now: NOW, link: (id) => `https://x/${id}`, customer: (id) => ({ id }), scope: SYSTEM });
    const a = att.find((x) => x.customer.id === ids.A);
    assert.equal(a.problem, "1 Gerät mit verbotener Software");
    assert.equal(a.severity, "warning");
    assert.ok(!att.some((x) => x.customer.id === ids.B));
    const rep = await store.reportSection(db.pool, ids.A);
    assert.ok(rep.rules.find((r) => r.kind === "smb1_disabled").unknown >= 1);
    assert.equal(await store.reportSection(db.pool, ids.T), null);
  });

  test("Tagesjob: beim Start einmal, vor 05:45 nicht erneut, ab 05:45 einmal je Tag", async () => {
    const calls = [];
    const job = store.createDailyJob({ pool: db.pool, log: quiet, run: async (_p, o) => { calls.push(o.now); return { agents: 0 }; } });
    const at = (iso) => Date.parse(iso);
    assert.equal((await job.tick({ now: at("2026-10-05T02:00:00Z") })).ran, true, "Start 04:00 Berlin: nachholen");
    assert.equal((await job.tick({ now: at("2026-10-05T03:30:00Z") })).skipped, "vor-0545");
    assert.equal((await job.tick({ now: at("2026-10-05T03:50:00Z") })).ran, true, "05:50 Berlin");
    assert.equal((await job.tick({ now: at("2026-10-05T10:00:00Z") })).skipped, "schon-gelaufen");
    assert.equal((await job.tick({ now: at("2026-10-06T03:40:00Z") })).skipped, "vor-0545");
    assert.equal((await job.tick({ now: at("2026-10-06T03:46:00Z") })).ran, true);
    assert.equal(calls.length, 3);
  });

  test("Nach Änderung der Vorgaben: gesammelt, Global heißt alle, sonst je Kunde, nacheinander", async () => {
    const calls = [];
    const r1 = store.createRecheck({ pool: db.pool, delayMs: 5, log: quiet, run: async (_p, o) => { calls.push(o.customerId || "alle"); return {}; } });
    r1.request({ customerId: ids.A });
    r1.request({ customerId: ids.A });
    r1.request({ customerId: ids.B });
    await r1.flush();
    assert.deepEqual(calls, [ids.A, ids.B]);
    calls.length = 0;
    r1.request({ customerId: ids.A });
    r1.request({});
    await r1.flush();
    assert.deepEqual(calls, ["alle"], "ein Lauf für alle deckt den Kunden mit ab");
  });

  test("Nach Inventar gebündelt: mehrere Agenten, ein Lauf", async () => {
    const seen = [];
    const queue = store.createAgentQueue({ pool: db.pool, delayMs: 5, log: quiet, run: async (_p, o) => { seen.push(o.agentIds.sort()); return {}; } });
    queue.push(ids.aAd);
    queue.push(ids.aBl);
    queue.push(ids.aAd);
    queue.push("x");
    await queue.flush();
    assert.deepEqual(seen, [[ids.aAd, ids.aBl].sort()]);
  });

  // Nachbesserung Welle G (Review-Rest): die Sperre sitzt VOR dem Lesen und Rechnen. Vorher rechneten zwei gleichzeitige Läufe
  // (Tagesjob, Abgleich nach Inventar) beide mit ihrem Stand und gingen erst zum Schreiben nacheinander durch die Sperre: der
  // langsamere überschrieb den frischeren mit seinem älteren Stand und meldete eine Abweichung, die längst behoben war.
  test("Abgleich: zwei Läufe gleichzeitig — der langsame rechnet nach dem schnellen auf frischen Daten, überschreibt nichts, meldet nichts Veraltetes", async () => {
    const cid = await customer("Rennen GmbH", { central: "aaaaaaaa-bbbb-cccc-dddd-000000000150" });
    const g = await device(cid, "PC-RENNEN");
    const a = await agent(cid, g, "PC-RENNEN");
    await metric(g, a, 5, { bitlocker: "Nicht aktiviert" }); // Stand 1: Abweichung (hoch)
    const before = (await events()).length;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let first = true;
    // Lauf A hängt am Tor, sobald er eine Verbindung für das Schreiben (bzw. die Sperre) holt.
    const slowPool = new Proxy(db.pool, {
      get(target, prop) {
        if (prop === "connect") return async (...args) => { if (first) { first = false; await gate; } return target.connect(...args); };
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const slow = store.evaluate(slowPool, { agentIds: [a], now: NOW + 900000, log: quiet });
    await new Promise((resolve) => setTimeout(resolve, 400)); // A hat (alter Code) schon gelesen und gerechnet — oder wartet (neuer Code)
    await metric(g, a, 0, { bitlocker: "Aktiviert" }); // behoben
    await run({ now: NOW + 960000, agentIds: [a] }); // Lauf B, frischer Stand
    assert.equal(await stateOf(a, "disk_encryption"), "ok");
    release();
    await slow;
    assert.equal(await stateOf(a, "disk_encryption"), "ok", "der langsame Lauf hat den frischeren Stand nicht überschrieben");
    assert.equal((await events()).length, before, "und keine längst behobene Abweichung gemeldet");
  });

  test("Abgleich: die Sperre wird vor dem ersten Lesen genommen (Reihenfolge der Aufrufe)", async () => {
    const order = [];
    const spy = new Proxy(db.pool, {
      get(target, prop) {
        if (prop === "connect") {
          return async (...args) => {
            const client = await target.connect(...args);
            return new Proxy(client, { get(c, p) {
              if (p === "query") return (sql, ...rest) => { order.push(String(sql).slice(0, 40)); return c.query(sql, ...rest); };
              const v = c[p];
              return typeof v === "function" ? v.bind(c) : v;
            } });
          };
        }
        if (prop === "query") return (sql, ...rest) => { order.push("pool:" + String(sql).replace(/\s+/g, " ").slice(0, 30)); return target.query(sql, ...rest); };
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await store.evaluate(spy, { agentIds: [ids.aAd], now: NOW + 1000000, log: quiet, emit: false });
    const lock = order.findIndex((x) => /pg_advisory_xact_lock/.test(x));
    const firstRead = order.findIndex((x) => x.startsWith("pool:"));
    assert.ok(lock >= 0 && firstRead >= 0, "beides kommt vor");
    assert.ok(lock < firstRead, "erst die Sperre, dann gelesen und gerechnet: " + order.slice(0, 4).join(" | "));
    assert.equal(order[0], "BEGIN");
  });

  // --- Agent 2.9 (Inventar-Tiefe, Migration 080): TPM und Secure Boot aus rmm_device_hardware ----------------------
  test("Migration 080 + Abgleich: tpm_ready und secure_boot_on aus dem Hardware-Block; ohne Block unbekannt mit Hinweis ab Agent 2.9", async () => {
    const hw = require("./hardware-inventory");
    const cid = await customer("HW-Grundschutz GmbH");
    const pol = await policyOf("customer", { value: cid });
    await rule(pol, "tpm_ready", {}, { severity: "medium" });
    await rule(pol, "secure_boot_on", {}, { severity: "medium" });
    const g1 = await device(cid, "PC-TPM-OK");
    const g2 = await device(cid, "PC-ALT");
    const g3 = await device(cid, "PC-28");
    const a1 = await agent(cid, g1, "PC-TPM-OK");
    const a2 = await agent(cid, g2, "PC-ALT");
    const a3 = await agent(cid, g3, "PC-28");
    const at = new Date(NOW - 3600000).toISOString();
    await require("./hardware-store").save(db.pool, a1, hw.normalizeHardware({ tpm: { present: true, version: "2.0", ready: true }, secureBoot: true, bios: { firmwareType: "UEFI" }, collectedAt: at }, { now: NOW }));
    await require("./hardware-store").save(db.pool, a2, hw.normalizeHardware({ tpm: { present: false }, secureBoot: false, bios: { firmwareType: "UEFI" }, collectedAt: at }, { now: NOW }));
    await run({ now: NOW + 60000, agentIds: [a1, a2, a3] });
    assert.equal(await stateOf(a1, "tpm_ready"), "ok");
    assert.equal(await stateOf(a1, "secure_boot_on"), "ok");
    assert.equal(await stateOf(a2, "tpm_ready"), "deviation");
    assert.equal(await stateOf(a2, "secure_boot_on"), "deviation");
    const old = (await rows(a3)).find((r) => r.kind === "tpm_ready");
    assert.equal(old.state, "unknown");
    assert.equal(old.detail.hint, "agent29");
    const c = await store.customerCompliance(db.pool, cid);
    assert.equal(c.unknownAgent29, 2, "zwei Regeln am Agenten ohne Block");
  });

  test("Migration 080 auf einem Altbestand: vorhandene Soll-Vorgaben bleiben, neue Regelarten gehen, Unbekanntes weiter nicht", async () => {
    const { applyMigration } = require("../test-db");
    const old = await freshDb({ upto: "077" });
    try {
      const pq = (sql, params) => old.pool.query(sql, params);
      const pid = (await pq(`SELECT id FROM rmm_policies WHERE scope = 'global'`)).rows[0].id;
      await pq(`INSERT INTO rmm_policy_rules (policy_id, kind) VALUES ($1, 'smb1_disabled')`, [pid]);
      await assert.rejects(pq(`INSERT INTO rmm_policy_rules (policy_id, kind) VALUES ($1, 'tpm_ready')`, [pid]), /rmm_policy_rules_kind_check/);
      await applyMigration(old.pool, "080");
      await applyMigration(old.pool, "080");   // mehrfach ausführbar
      assert.equal((await pq(`SELECT count(*)::int AS n FROM rmm_policy_rules WHERE kind = 'smb1_disabled'`)).rows[0].n, 1);
      await pq(`INSERT INTO rmm_policy_rules (policy_id, kind) VALUES ($1, 'tpm_ready'), ($1, 'secure_boot_on')`, [pid]);
      await assert.rejects(pq(`INSERT INTO rmm_policy_rules (policy_id, kind) VALUES ($1, 'quatsch')`, [pid]), /rmm_policy_rules_kind_check/);
      await assert.rejects(pq(`INSERT INTO rmm_device_hardware (agent_id, data) VALUES (1, '[]'::jsonb)`), /rmm_device_hardware_data_check|foreign key|Fremdschlüssel/);
    } finally {
      await old.drop();
    }
  });
}
