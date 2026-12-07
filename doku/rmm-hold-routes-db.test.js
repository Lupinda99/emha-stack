// Bedenkzeit (Härtung Welle 3) über die ECHTEN Routen: jede Weiche, die ohne ihre Korrektur sofort
// ausführen würde, hat hier einen Test — Massenaktion 21 Ziele, Joblauf von Hand, Job-Anlage mit
// Zeitplan, Wiederholung, Einzel-/Profil-Widerruf, Außerbetriebnahme, Terminal, Check-Anlage und
// Check-Vorlage, Neustart-Rückfrage an einen Server, Update-Installation. Läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-hold-routes-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const rmmHold = require("./lib/rmm-hold");
  let db, server, base;
  const audit = [];
  const logAudit = async (_db, entry) => { audit.push(entry); };

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    const deps = {
      pool: db.pool, logAudit, express,
      currentUser: () => "alice",
      hasPermission: () => true,
      requirePermission: () => true,
      isAdminReq: () => true,
    };
    agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"), logAudit,
      syncSuggestions: require("./sync-suggestions"), commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    require("./rmm/jobs-routes").register(app, deps);
    require("./rmm/rmm-routes").register(app, deps);
    require("./rmm/terminal-routes").register(app, { ...deps, requireAgent: () => (req, res) => res.status(401).end() });
    require("./rmm/reboot-requests").register(app, deps);
    require("./rmm/patch-routes").register(app, deps);
    require("./rmm/agent-revoke-routes").register(app, deps);
    require("./hold-routes").register(app, deps);
    rmmHold.configure({ logAudit, pool: db.pool, notify: async () => ({ ok: true }) });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  let seq = 0;
  async function customer(name, { hold = true } = {}) {
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('reboot_command', 'customer', $1, true)`, [c]);
    if (hold) await q(`INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, 'test')`, [c]);
    return c;
  }
  async function agent(customerId, role = "windows-workstation") {
    seq += 1;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, $2, $3)`, [customerId, `p${seq}`, agentApi.sha256(token)]);
    const r = await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: `R-${seq}`, machineGuid: `guid-r-${seq}`, smbiosUuid: `uuid-r-${seq}` }),
    });
    const e = await r.json();
    return (await q(
      `UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL, service_mode = true, agent_version = '2.9.0', role = $2
        WHERE id = $1 RETURNING *`, [e.agentId, role])).rows[0];
  }
  const agents = async (c, n, role) => { const out = []; for (let i = 0; i < n; i++) out.push(await agent(c, role)); return out; };
  const commandsFor = async (ids) => (await q(`SELECT status FROM rmm_commands WHERE agent_id = ANY($1::int[])`, [ids])).rows;
  const makeDue = (holdId) => q(`UPDATE rmm_holds SET hold_until = now() - interval '1 second' WHERE id = $1`, [holdId]);
  async function scriptVersion(name) {
    const s = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ($1, 'powershell') RETURNING id`, [name])).rows[0].id;
    return (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256) VALUES ($1, 1, 'exit 0', 'x') RETURNING id`, [s])).rows[0].id;
  }

  let massC, mass21;
  test("Massenaktion: 20 Ziele sofort, 21 gehalten (kein Befehl vor Ablauf)", async () => {
    massC = await customer("Masse GmbH");
    mass21 = await agents(massC, 21);
    const ids = mass21.map((a) => a.id);
    const twenty = await call("POST", "/api/rmm/mass-action", { type: "RUN_INVENTORY", params: {}, customerId: massC, target: { agentIds: ids.slice(0, 20) } });
    assert.equal(twenty.status, 200);
    assert.ok(!twenty.body.held);
    await q(`DELETE FROM rmm_commands WHERE agent_id = ANY($1::int[])`, [ids]);
    const r = await call("POST", "/api/rmm/mass-action", { type: "RUN_INVENTORY", params: {}, customerId: massC, target: { agentIds: ids } });
    assert.equal(r.status, 202);
    assert.equal(r.body.held, true);
    assert.equal((await commandsFor(ids)).length, 0);
    await makeDue(r.body.holdId);
    await rmmHold.releaseDue(db.pool);
    assert.equal((await commandsFor(ids)).length, 21);
  });

  test("Joblauf von Hand, Job-Anlage mit Zeitplan und Wiederholung: jeweils gehalten", async () => {
    const ids = mass21.map((a) => a.id);
    await q(`DELETE FROM rmm_commands WHERE agent_id = ANY($1::int[])`, [ids]);
    const manual = await call("POST", "/api/rmm/jobs", { name: "Von Hand", customerId: massC, steps: [{ type: "RUN_INVENTORY", params: {} }], target: { agentIds: ids }, schedule: { kind: "manual" } });
    assert.equal(manual.status, 200, "Job nur von Hand: Anlage nicht gehalten");
    const run = await call("POST", `/api/rmm/jobs/${manual.body.id}/run`, {});
    assert.equal(run.status, 202);
    assert.equal((await commandsFor(ids)).length, 0);

    const daily = await call("POST", "/api/rmm/jobs", { name: "Täglich", customerId: massC, steps: [{ type: "RUN_INVENTORY", params: {} }], target: { agentIds: ids }, schedule: { kind: "daily", time: "02:00" } });
    assert.equal(daily.status, 202);
    const j = (await q(`SELECT hold_id FROM rmm_jobs WHERE id = $1`, [daily.body.id])).rows[0];
    assert.equal(j.hold_id, daily.body.holdId);
    assert.equal((await call("POST", `/api/rmm/jobs/${daily.body.id}/run`, {})).status, 409, "Jetzt ausführen umgeht die Bedenkzeit nicht");
    // Änderung ersetzt die alte Bedenkzeit — mit Audit hold-cancel.
    const upd = await call("PUT", `/api/rmm/jobs/${daily.body.id}`, { name: "Täglich 2", customerId: massC, steps: [{ type: "RUN_INVENTORY", params: {} }], target: { agentIds: ids }, schedule: { kind: "daily", time: "03:00" } });
    assert.equal(upd.status, 202);
    assert.equal((await q(`SELECT status FROM rmm_holds WHERE id = $1`, [daily.body.holdId])).rows[0].status, "cancelled");
    assert.ok(audit.some((a) => a.action === "hold-cancel" && /neuere Änderung/.test(a.detail)));

    // Wiederholung eines fertigen Laufs mit 21 fehlgeschlagenen Geräten.
    const runId = (await q(
      `INSERT INTO rmm_job_runs (job_id, customer_id, job_name, steps, trigger, started_by, expires_at, finished_at)
       VALUES ($1, $2, 'Von Hand', '[{"type":"RUN_INVENTORY","params":{}}]', 'manual', 'alice', now(), now()) RETURNING id`, [manual.body.id, massC])).rows[0].id;
    for (const a of mass21) await q(`INSERT INTO rmm_job_run_targets (run_id, agent_id, hostname, status) VALUES ($1, $2, $3, 'failed')`, [runId, a.id, a.hostname]);
    await q(`DELETE FROM rmm_commands WHERE agent_id = ANY($1::int[])`, [ids]);
    const retry = await call("POST", `/api/rmm/job-runs/${runId}/retry`, {});
    assert.equal(retry.status, 202);
    assert.equal((await commandsFor(ids)).length, 0);
  });

  test("Sperren und Profil-Massenwiderruf: beim Kunden mit Bedenkzeit gehalten, sonst sofort", async () => {
    const c = await customer("Widerruf GmbH");
    const a = await agent(c);
    const r = await call("POST", `/api/agents/${a.id}/revoke`);
    assert.equal(r.status, 202);
    assert.equal((await q(`SELECT status FROM rmm_agents WHERE id = $1`, [a.id])).rows[0].status, "active");
    await makeDue(r.body.holdId);
    await rmmHold.releaseDue(db.pool);
    assert.equal((await q(`SELECT status FROM rmm_agents WHERE id = $1`, [a.id])).rows[0].status, "revoked");

    const off = await customer("Ohne GmbH", { hold: false });
    const b = await agent(off);
    assert.equal((await call("POST", `/api/agents/${b.id}/revoke`)).status, 204);

    const p = await agent(c);
    const prof = (await q(`SELECT profile_id FROM rmm_agents WHERE id = $1`, [p.id])).rows[0].profile_id;
    const pr = await call("POST", `/api/enrollment-profiles/${prof}/revoke-agents`, { confirm: true, reason: "Token abgeflossen" });
    assert.equal(pr.status, 202);
    assert.equal((await q(`SELECT status FROM rmm_agents WHERE id = $1`, [p.id])).rows[0].status, "active");
  });

  test("Außerbetriebnahme: Agenten des Kunden mit Bedenkzeit im Sammelantrag, übrige sofort", async () => {
    const c = await customer("Ruhestand GmbH");
    const off = await customer("Ruhestand ohne", { hold: false });
    const [x, y] = await agents(c, 2);
    const z = await agent(off);
    const r = await call("POST", "/api/rmm/agents/retire", { agentIds: [x.id, y.id, z.id], reason: "Tausch" });
    assert.equal(r.status, 202);
    assert.equal(r.body.retired, 1);
    assert.equal(r.body.heldAgents, 2);
    const st = async (id) => (await q(`SELECT status FROM rmm_agents WHERE id = $1`, [id])).rows[0].status;
    assert.equal(await st(z.id), "revoked");
    assert.equal(await st(x.id), "active");
    await makeDue(r.body.holdIds[0]);
    await rmmHold.releaseDue(db.pool);
    assert.equal(await st(x.id), "revoked");
    assert.equal(await st(y.id), "revoked");
  });

  test("Terminal auf einem Server: gehalten, Sitzung wartet bis zur Freigabe", async () => {
    const c = await customer("Terminal GmbH");
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"terminalEnabled": true}')`, [c]);
    const srv = await agent(c, "windows-server");
    const r = await call("POST", `/api/agents/${srv.id}/terminal`, { shell: "powershell" });
    assert.equal(r.status, 202);
    assert.equal(r.body.held, true);
    assert.deepEqual((await commandsFor([srv.id])).map((x) => x.status), ["held"]);
    const ws = await agent(c);
    assert.equal((await call("POST", `/api/agents/${ws.id}/terminal`, { shell: "powershell" })).status, 200, "Arbeitsplatz: sofort");
  });

  test("Check mit neuer Skriptversion: Anlage gehalten, Check-Lauf überspringt ihn; bekannte Version nicht", async () => {
    const c = await customer("Check GmbH");
    const ws = await agent(c);
    const v = await scriptVersion("Prüfen");
    const r = await call("POST", "/api/rmm/checks", { name: "Prüfskript", type: "script_check", params: { versionId: v, intervalMinutes: 15 }, customer_id: c });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.ok(r.body.hold_id);
    const running = (await q(`SELECT id FROM rmm_checks WHERE enabled AND hold_id IS NULL AND id = $1`, [r.body.id])).rows;
    assert.equal(running.length, 0, "Check-Lauf sieht den Check nicht");
    await makeDue(r.body.holdId);
    await rmmHold.releaseDue(db.pool);
    assert.equal((await q(`SELECT hold_id FROM rmm_checks WHERE id = $1`, [r.body.id])).rows[0].hold_id, null);

    await q(`INSERT INTO rmm_commands (customer_id, agent_id, type, status, script_version_id, expires_at) VALUES ($1, $2, 'RUN_SCRIPT', 'success', $3, now())`, [c, ws.id, v]);
    const known = await call("POST", "/api/rmm/checks", { name: "Prüfskript 2", type: "script_check", params: { versionId: v, intervalMinutes: 15 }, customer_id: c });
    assert.equal(known.status, 200);

    // Abbruch schaltet den Check aus.
    const v2 = await scriptVersion("Neu");
    const r2 = await call("POST", "/api/rmm/checks", { name: "Neu", type: "script_check", params: { versionId: v2, intervalMinutes: 15 }, customer_id: c });
    await rmmHold.cancelHold(db.pool, r2.body.holdId, { user: "bob" });
    const row = (await q(`SELECT enabled, hold_id FROM rmm_checks WHERE id = $1`, [r2.body.id])).rows[0];
    assert.deepEqual([row.enabled, row.hold_id], [false, null]);
    // Wieder einschalten ist eine riskante Änderung.
    const on = await call("PATCH", `/api/rmm/checks/${r2.body.id}`, { enabled: true });
    assert.equal(on.status, 202);
  });

  test("Hardware-Check ohne Schwelle: Vorgabe 1 (je Tagesinventar), andere Arten weiter 3; eine gesetzte Schwelle gilt", async () => {
    const c = await customer("Schwelle GmbH");
    const hw = await call("POST", "/api/rmm/checks", { name: "Kein TPM", type: "tpm_missing", params: {}, customer_id: c });
    assert.equal(hw.status, 200, JSON.stringify(hw.body));
    const cpu = await call("POST", "/api/rmm/checks", { name: "CPU", type: "cpu_percent", params: { greaterThan: 90 }, customer_id: c });
    const set = await call("POST", "/api/rmm/checks", { name: "Akku", type: "battery_health_below", params: { lessThan: 60 }, failure_threshold: 2, customer_id: c });
    const th = async (id) => (await q(`SELECT failure_threshold FROM rmm_checks WHERE id = $1`, [id])).rows[0].failure_threshold;
    assert.equal(await th(hw.body.id), 1);
    assert.equal(await th(cpu.body.id), 3);
    assert.equal(await th(set.body.id), 2);
  });

  test("Neustart-Rückfrage an einen Server: gehalten, Anfrage entsteht erst nach Ablauf; Arbeitsplatz sofort", async () => {
    const c = await customer("Rückfrage GmbH");
    const srv = await agent(c, "windows-server");
    const r = await call("POST", `/api/agents/${srv.id}/reboot-request`, { reason: "Wartung", deferMinutes: 60 });
    assert.equal(r.status, 202);
    const n = async (id) => (await q(`SELECT count(*)::int AS n FROM rmm_reboot_requests WHERE agent_id = $1`, [id])).rows[0].n;
    assert.equal(await n(srv.id), 0);
    await makeDue(r.body.holdId);
    await rmmHold.releaseDue(db.pool);
    assert.equal(await n(srv.id), 1);
    const ws = await agent(c);
    assert.equal((await call("POST", `/api/agents/${ws.id}/reboot-request`, { reason: "Wartung", deferMinutes: 60 })).status, 200);
    assert.equal(await n(ws.id), 1);
  });

  test("Update-Installation mit Neustart auf einem Server wird gehalten", async () => {
    const c = await customer("Patch GmbH");
    const srv = await agent(c, "windows-server");
    const uid = "11111111-2222-3333-4444-555555555555";
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, status) VALUES ($1, $2, 'KB1', 'detected')`, [srv.id, uid]);
    const r = await call("POST", `/api/agents/${srv.id}/patches/install`, { updateIds: [uid], reboot: "now" });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.deepEqual((await commandsFor([srv.id])).map((x) => x.status), ["held"]);
  });

  // Nachzug rp, Befund F3: PC-VOGEL (Agent seit 9 Tagen still) bekam etwa alle 90 Minuten eine neue „Neustart-Rückfrage n
  // (Frist erreicht)“ — n = 141. Zeitsteuerung über die Zeitstempel in der Datenbank (der Takt rechnet mit now()).
  test("Neustart-Rückfrage (Befund F3): offline keine neue, keine zweite neben einer offenen; erst wieder, wenn das Gerät sich meldet", async () => {
    const reboot = require("./rmm/reboot-requests");
    const c = await customer("Vogel GmbH", { hold: false });
    const pc = await agent(c);
    const setContact = (ago) => q(`UPDATE rmm_agents SET last_seen_at = now() - $2::interval, last_heartbeat_at = now() - $2::interval WHERE id = $1`, [pc.id, ago]);
    await setContact("9 days");
    const { id } = await reboot.create(db.pool, pc, { reason: "Windows-Updates", requestedBy: "Patch-Engine", deadlineHours: 24, logAudit });
    // Frist längst vorbei (wie bei PC-VOGEL).
    await q(`UPDATE rmm_reboot_requests SET deadline_at = now() - interval '8 days' WHERE id = $1`, [id]);
    const makeRequestDue = () => q(`UPDATE rmm_reboot_requests SET next_prompt_at = now() - interval '1 second' WHERE id = $1`, [id]);
    const prompts = async () => (await q(`SELECT id, status FROM rmm_commands WHERE agent_id = $1 AND type = 'REBOOT_PROMPT' ORDER BY id`, [pc.id])).rows;
    const req = async () => (await q(`SELECT status, prompts, last_answer, next_prompt_at > now() + interval '14 minutes' AS later FROM rmm_reboot_requests WHERE id = $1`, [id])).rows[0];
    const promptAudits = () => audit.filter((a) => a.entityType === "rmm_commands" && a.action === "command-created" && /Neustart-Rückfrage/.test(a.detail || "") && a.agentId === pc.id);

    // Zwölf Stunden offline, jede Viertelstunde fällig: keine Rückfrage, kein Befehl, kein Verlaufseintrag.
    for (let i = 0; i < 48; i++) {
      await makeRequestDue();
      await reboot.tick(db.pool, { logAudit });
    }
    assert.deepEqual(await prompts(), []);
    assert.equal(promptAudits().length, 0);
    assert.deepEqual(await req(), { status: "pending", prompts: 0, last_answer: reboot.WAIT_OFFLINE, later: true });
    // Nie gemeldet gilt ebenfalls als offline.
    await q(`UPDATE rmm_agents SET last_seen_at = NULL, last_heartbeat_at = NULL WHERE id = $1`, [pc.id]);
    await makeRequestDue();
    await reboot.tick(db.pool, { logAudit });
    assert.deepEqual(await prompts(), []);

    // Das Gerät meldet sich: genau eine Rückfrage, mit Frist-Hinweis.
    await setContact("2 minutes");
    await makeRequestDue();
    await reboot.tick(db.pool, { logAudit });
    const first = await prompts();
    assert.equal(first.length, 1);
    assert.equal((await req()).status, "prompting");
    assert.deepEqual(promptAudits().map((a) => a.detail.replace(/ \[reboot\]$/, "")), ["Neustart-Rückfrage 1 (Frist erreicht)"]);

    // Die Rückfrage bleibt unzugestellt (Agent fragt nicht ab), nach 45 Minuten gilt die Anfrage als verwaist und wird
    // wieder fällig — solange der Befehl noch zugestellt werden kann, kommt keine zweite.
    await q(`UPDATE rmm_commands SET created_at = now() - interval '50 minutes' WHERE id = $1`, [first[0].id]);
    await reboot.tick(db.pool, { logAudit });
    assert.equal((await req()).status, "pending");
    await makeRequestDue();
    await reboot.tick(db.pool, { logAudit });
    assert.equal((await prompts()).length, 1);
    assert.equal((await req()).last_answer, reboot.WAIT_OPEN_PROMPT);

    // Der Befehl verfällt, das Gerät ist inzwischen wieder still: weiterhin keine neue Rückfrage.
    await q(`UPDATE rmm_commands SET status = 'expired', finished_at = now() WHERE id = $1`, [first[0].id]);
    await setContact("2 hours");
    for (let i = 0; i < 8; i++) {
      await makeRequestDue();
      await reboot.tick(db.pool, { logAudit });
    }
    assert.equal((await prompts()).length, 1);
    assert.equal((await req()).last_answer, reboot.WAIT_OFFLINE);

    // Online und keine offene Rückfrage mehr: die nächste geht raus (bisheriges Verhalten).
    await setContact("1 minute");
    await makeRequestDue();
    await reboot.tick(db.pool, { logAudit });
    assert.equal((await prompts()).length, 2);
    assert.equal(promptAudits().length, 2);
    assert.equal((await req()).prompts, 2);
  });

  test("Audit C2: Job „nur von Hand“, den eine eingeschaltete Automatik-Regel startet, wird beim Ändern gehalten", async () => {
    const c = await customer("Regeljob GmbH");
    const ws = await agent(c);
    // Eigene Skriptversion mit echter Prüfsumme: der Job-Endpunkt prüft sie, und Versionen sind unveränderlich
    // (der Helfer scriptVersion() legt nur einen Platzhalter an).
    const sid = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ('Regel-Skript', 'powershell') RETURNING id`)).rows[0].id;
    const v = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256) VALUES ($1, 1, 'exit 0', $2) RETURNING id`, [sid, "c22995adc29757a99bc9242926a5d5b5a8007ecc78f30943161cf072af42d9d2"])).rows[0].id;
    const body = { name: "Von Regel", customerId: c, steps: [{ type: "RUN_SCRIPT", scriptVersionId: v }], target: { agentIds: [ws.id] }, schedule: { kind: "manual" } };
    const created = await call("POST", "/api/rmm/jobs", body);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    // Ohne Regel bleibt es beim bisherigen Verhalten: Änderung nicht gehalten.
    assert.equal((await call("PUT", `/api/rmm/jobs/${created.body.id}`, body)).status, 200);
    const ruleId = (await q(
      `INSERT INTO rmm_automation_rules (customer_id, name, enabled, trigger, actions) VALUES ($1, 'R', true, '{"event":"alarm.raised"}', $2::jsonb) RETURNING id`,
      [c, JSON.stringify([{ key: "k1", kind: "run_job", params: { jobId: created.body.id } }])])).rows[0].id;
    const held = await call("PUT", `/api/rmm/jobs/${created.body.id}`, body);
    assert.equal(held.status, 202, JSON.stringify(held.body));
    assert.ok((await q(`SELECT hold_id FROM rmm_jobs WHERE id = $1`, [created.body.id])).rows[0].hold_id);
    // Regel aus → wieder wie ein reiner Job von Hand.
    await q(`UPDATE rmm_automation_rules SET enabled = false WHERE id = $1`, [ruleId]);
    assert.equal((await call("PUT", `/api/rmm/jobs/${created.body.id}`, body)).status, 200);
  });
}
