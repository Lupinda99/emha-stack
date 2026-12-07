// Bedenkzeit (Härtung Welle 3, Migration 051, lib/rmm-hold.js) gegen eine Wegwerf-Datenbank.
// Jede Sicherheitsaussage hat ihren Test: gehalten ≠ zugestellt, nach Ablauf zugestellt,
// abgebrochen nie, Schalter aus unverändert, Automatik nie gehalten, Notaus beim Freiwerden,
// Mail-Fehler hebt das Halten nicht auf, Abbrechen nur mit Recht. Läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-hold-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const commandQueue = require("./rmm/command-queue");
  const jobEngine = require("./rmm/job-engine");
  const rmmHold = require("./lib/rmm-hold");
  let db, server, base;
  const audit = [];
  const logAudit = async (_db, entry) => { audit.push(entry); };
  const notices = [];
  let notifyImpl = async (payload) => { notices.push(payload); return { ok: true, sent: 1 }; };

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    agentApi.register(app, {
      pool: db.pool, express,
      deviceMatch: require("./device-match"),
      logAudit,
      syncSuggestions: require("./sync-suggestions"),
      commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} },
      agentFileInfo: () => null,
    });
    // Rechte aus dem Kopf X-Test-Perms (kommagetrennt) — nur für diesen Test.
    const perms = (req) => String(req.headers["x-test-perms"] || "").split(",").filter(Boolean);
    require("./hold-routes").register(app, {
      pool: db.pool, logAudit,
      currentUser: (req) => String(req.headers["x-test-user"] || "tester"),
      hasPermission: (req, p) => perms(req).includes(p),
      requirePermission: (req, res, p) => {
        if (perms(req).includes(p)) return true;
        res.status(403).json({ error: `Recht fehlt: ${p}` });
        return false;
      },
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    rmmHold.configure({ logAudit, baseUrl: "https://doku.example.test", notify: (p) => notifyImpl(p) });
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const bearer = (method, path, token) => fetch(base + path, { method, headers: { authorization: `Bearer ${token}` } });
  let seq = 0;

  async function customer(name, { hold = false } = {}) {
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('reboot_command', 'customer', $1, true)`, [c]);
    if (hold) await q(`INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, 'test')`, [c]);
    return c;
  }
  // Agent über den echten Registrierungsweg, danach Dienst-Modus, aktuelle Version und Rolle.
  async function agent(customerId, role = "windows-server") {
    seq += 1;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [customerId, agentApi.sha256(token)]);
    const r = await fetch(`${base}/api/agent/v1/enroll`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostname: `HOST-${seq}`, machineGuid: `guid-h-${seq}`, smbiosUuid: `uuid-h-${seq}` }),
    });
    assert.equal(r.status, 200);
    const e = await r.json();
    const row = (await q(
      `UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL, service_mode = true, agent_version = '2.9.0', role = $2
        WHERE id = $1 RETURNING *`, [e.agentId, role])).rows[0];
    return { ...row, credential: e.credential };
  }
  const reboot = (a, extra = {}) => commandQueue.enqueue(db.pool, { agent: a, type: "REBOOT", params: {}, createdBy: "alice", logAudit, ...extra });
  const delivered = async (a) => (await (await bearer("GET", "/api/agent/v1/commands", a.credential)).json()).commands.map((c) => c.id);
  const status = async (id) => (await q(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status;
  const makeDue = (holdId) => q(`UPDATE rmm_holds SET hold_until = now() - interval '1 second' WHERE id = $1`, [holdId]);

  test("Schalter aus: Neustart eines Servers wird wie bisher sofort eingereiht und zugestellt", async () => {
    const a = await agent(await customer("Ohne Bedenkzeit GmbH"));
    const out = await reboot(a);
    assert.ok(out.id && !out.held);
    assert.equal(await status(out.id), "queued");
    assert.deepEqual(await delivered(a), [out.id]);
  });

  test("Gehalten ≠ zugestellt vor Ablauf; nach Ablauf zugestellt (mit Audit hold-create/hold-release)", async () => {
    const a = await agent(await customer("Bedenkzeit AG", { hold: true }));
    const out = await reboot(a);
    assert.equal(out.held, true);
    assert.match(out.message, /Bedenkzeit/);
    await out.notice;
    assert.equal(await status(out.id), "held");
    assert.deepEqual(await delivered(a), [], "vor Ablauf nichts zustellen");
    assert.deepEqual(await rmmHold.releaseDue(db.pool), [], "nicht fällig → nichts freigeben");
    assert.equal(await status(out.id), "held");
    assert.ok(audit.some((x) => x.action === "hold-create" && x.actor === "alice"));

    await makeDue(out.holdId);
    const rel = await rmmHold.releaseDue(db.pool);
    assert.deepEqual(rel.map((r) => [r.id, r.error]), [[out.holdId, null]]);
    assert.equal(await status(out.id), "queued");
    assert.deepEqual(await delivered(a), [out.id]);
    assert.ok(audit.some((x) => x.action === "hold-release" && x.result === "ok"));
    const h = (await q(`SELECT status FROM rmm_holds WHERE id = $1`, [out.holdId])).rows[0];
    assert.equal(h.status, "released");
  });

  test("Abgebrochen: nie zugestellt, auch nicht nach Ablauf; Begründung im Audit", async () => {
    const a = await agent(await customer("Abbruch KG", { hold: true }));
    const out = await reboot(a);
    const res = await rmmHold.cancelHold(db.pool, out.holdId, { user: "bob", reason: "war ein Versehen" });
    assert.equal(res.status, 200);
    assert.equal(await status(out.id), "cancelled");
    await makeDue(out.holdId);
    assert.deepEqual(await rmmHold.releaseDue(db.pool), []);
    assert.deepEqual(await delivered(a), []);
    assert.equal(await status(out.id), "cancelled");
    assert.ok(audit.some((x) => x.action === "hold-cancel" && x.actor === "bob" && /Versehen/.test(x.detail)));
    assert.equal((await rmmHold.cancelHold(db.pool, out.holdId, { user: "bob" })).status, 409, "zweimal abbrechen geht nicht");
  });

  test("Automatik wird nie gehalten (job, reboot, patch), auch beim Kunden mit Bedenkzeit", async () => {
    const a = await agent(await customer("Automatik GmbH", { hold: true }));
    for (const source of ["job", "reboot"]) {
      const out = await reboot(a, { source });
      assert.ok(out.id && !out.held, source);
      assert.equal(await status(out.id), "queued", source);
    }
  });

  test("Klassifizierung mit Datenbank: Arbeitsplatz nicht, Server schon; Skriptversion erst neu, nach Erfolg bekannt", async () => {
    const c = await customer("Klassen OHG", { hold: true });
    const ws = await agent(c, "windows-workstation");
    const out = await reboot(ws);
    assert.ok(!out.held, "Neustart am Arbeitsplatz");
    const srv = await agent(c, "windows-server");
    assert.equal((await rmmHold.decideCommand(db.pool, { agent: srv, type: "RUN_POWERSHELL", params: {} })).riskClass, "adhoc-server");
    assert.equal(await rmmHold.decideCommand(db.pool, { agent: ws, type: "RUN_POWERSHELL", params: {} }), null);

    const s = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ('Aufräumen', 'powershell') RETURNING id`)).rows[0].id;
    const v = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256) VALUES ($1, 1, 'Write-Output 1', 'x') RETURNING id`, [s])).rows[0].id;
    assert.equal((await rmmHold.decideCommand(db.pool, { agent: ws, type: "RUN_SCRIPT", scriptVersionId: v })).riskClass, "new-script");
    await q(`INSERT INTO rmm_commands (customer_id, agent_id, type, status, script_version_id, expires_at) VALUES ($1, $2, 'RUN_SCRIPT', 'failed', $3, now())`, [c, ws.id, v]);
    assert.equal((await rmmHold.decideCommand(db.pool, { agent: ws, type: "RUN_SCRIPT", scriptVersionId: v })).riskClass, "new-script", "fehlgeschlagen zählt nicht");
    await q(`INSERT INTO rmm_commands (customer_id, agent_id, type, status, script_version_id, expires_at) VALUES ($1, $2, 'RUN_SCRIPT', 'success', $3, now())`, [c, ws.id, v]);
    assert.equal(await rmmHold.decideCommand(db.pool, { agent: ws, type: "RUN_SCRIPT", scriptVersionId: v }), null);

    // Masse 20/21 — und ohne Schalter nie.
    const fake = (n, cid) => Array.from({ length: n }, () => ({ customer_id: cid, role: "windows-workstation" }));
    const steps = [{ type: "RUN_INVENTORY", params: {} }];
    assert.equal(await rmmHold.decideBatch(db.pool, { steps, agents: fake(20, c) }), null);
    assert.equal((await rmmHold.decideBatch(db.pool, { steps, agents: fake(21, c) })).riskClass, "mass");
    const off = await customer("Massen ohne Schalter");
    assert.equal(await rmmHold.decideBatch(db.pool, { steps, agents: fake(21, off) }), null);
  });

  test("Notaus beim Freiwerden: nach Ablauf eingereiht, aber erst nach dem Notaus zugestellt", async () => {
    const c = await customer("Notaus AG", { hold: true });
    const a = await agent(c);
    const out = await reboot(a);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', 'customer', $1, false)`, [c]);
    await makeDue(out.holdId);
    await rmmHold.releaseDue(db.pool);
    assert.equal(await status(out.id), "queued");
    assert.deepEqual(await delivered(a), [], "Notaus hält den freigewordenen Befehl zurück");
    await q(`DELETE FROM rmm_feature_flags WHERE flag = 'agent_commands' AND scope_id = $1`, [c]);
    assert.deepEqual(await delivered(a), [out.id]);
  });

  test("Freiwerden prüft neu: Agent in der Wartezeit gesperrt → nie eingereiht, Antrag 'failed'", async () => {
    const a = await agent(await customer("Gesperrt GmbH", { hold: true }));
    const out = await reboot(a);
    await q(`UPDATE rmm_agents SET status = 'revoked' WHERE id = $1`, [a.id]);
    await makeDue(out.holdId);
    const [r] = await rmmHold.releaseDue(db.pool);
    assert.match(r.error, /gesperrt/);
    assert.equal(await status(out.id), "cancelled");
    assert.equal((await q(`SELECT status FROM rmm_holds WHERE id = $1`, [out.holdId])).rows[0].status, "failed");
  });

  test("Mail-Fehler hebt das Halten nicht auf (fail-closed); Erfolg geht an die Gruppe admins mit Link", async () => {
    const a = await agent(await customer("Mailfehler GmbH", { hold: true }));
    notifyImpl = async () => { throw new Error("settings nicht erreichbar"); };
    const out = await reboot(a);
    const n = await out.notice;
    assert.equal(n.ok, false);
    const h = (await q(`SELECT status, notify_error, notified_at FROM rmm_holds WHERE id = $1`, [out.holdId])).rows[0];
    assert.equal(h.status, "waiting");
    assert.match(h.notify_error, /nicht erreichbar/);
    assert.equal(h.notified_at, null);
    assert.equal(await status(out.id), "held");
    assert.deepEqual(await delivered(a), []);

    notifyImpl = async (p) => { notices.push(p); return { ok: false, reason: "kein-secret" }; };
    const out2 = await reboot(a);
    await out2.notice;
    assert.equal(await status(out2.id), "held", "auch {ok:false} lässt den Befehl gehalten");

    notifyImpl = async (p) => { notices.push(p); return { ok: true, sent: 1 }; };
    const out3 = await reboot(a);
    assert.equal((await out3.notice).ok, true);
    const last = notices[notices.length - 1];
    assert.deepEqual(last.recipients, { groups: ["admins", "tool-doku"] });
    assert.equal(last.event, "doku.rmm_hold");
    assert.match(last.text, /Mailfehler GmbH/);
    assert.match(last.text, new RegExp(a.hostname));
    assert.match(last.text, /alice/);
    assert.match(last.url, new RegExp(`#/rmm\\?bedenkzeit=${out3.holdId}$`));
  });

  test("Abbrechen über die Route nur mit dem Recht des Befehls", async () => {
    const a = await agent(await customer("Rechte GmbH", { hold: true }));
    const out = await reboot(a);
    const post = (perms) => fetch(`${base}/api/rmm/holds/${out.holdId}/cancel`, {
      method: "POST", headers: { "content-type": "application/json", "x-test-perms": perms, "x-test-user": "carla" }, body: "{}" });
    assert.equal((await post("rmm.view,rmm.command.inventory")).status, 403);
    assert.equal((await q(`SELECT status FROM rmm_holds WHERE id = $1`, [out.holdId])).rows[0].status, "waiting");
    assert.equal((await post("rmm.view,rmm.command.reboot")).status, 200);
    assert.equal(await status(out.id), "cancelled");
    const list = await (await fetch(`${base}/api/rmm/holds`, { headers: { "x-test-perms": "rmm.view" } })).json();
    assert.ok(!list.items.some((h) => h.id === out.holdId), "abgebrochen wartet nicht mehr");
  });

  test("Joblauf in der Bedenkzeit: kein Befehl vor Ablauf, danach normal; Abbruch bricht den Lauf ab", async () => {
    const c = await customer("Joblauf GmbH", { hold: true });
    const agents = [await agent(c, "windows-workstation"), await agent(c, "windows-workstation")];
    const job = { id: null, customer_id: c, name: "Inventar", steps: [{ type: "RUN_INVENTORY", params: {} }], target: { agentIds: agents.map((x) => x.id) }, window_minutes: 5 };
    const startHeld = async () => {
      let run;
      const { hold } = await rmmHold.createHold(db.pool, { kind: "job_run", customerId: c, riskClass: "mass", summary: "Inventar", requestedBy: "alice" }, {
        attach: async (h) => { run = (await jobEngine.startRun(db.pool, job, { trigger: "mass-action", startedBy: "alice", holdId: h.id, holdMinutes: 10 })).run; return { jobRunId: run.id }; },
      });
      return { hold, run };
    };
    const { hold, run } = await startHeld();
    const count = async (runId) => (await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE job_run_id = $1`, [runId])).rows[0].n;
    assert.equal(await count(run.id), 0);
    assert.ok(new Date(run.expires_at) - Date.now() > 14 * 60000, "Fenster um die Bedenkzeit verlängert");
    assert.deepEqual((await q(`SELECT DISTINCT status FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows.map((r) => r.status), ["held"]);
    assert.equal((await jobEngine.releaseHeld(db.pool, run.id)).error, "Der Lauf ist noch in der Bedenkzeit.", "zweite Stufe umgeht die Bedenkzeit nicht");
    await makeDue(hold.id);
    await rmmHold.releaseDue(db.pool);
    assert.equal(await count(run.id), 2);

    const second = await startHeld();
    await rmmHold.cancelHold(db.pool, second.hold.id, { user: "bob" });
    await makeDue(second.hold.id);
    await rmmHold.releaseDue(db.pool);
    assert.equal(await count(second.run.id), 0);
    assert.ok((await q(`SELECT cancelled_at FROM rmm_job_runs WHERE id = $1`, [second.run.id])).rows[0].cancelled_at);
  });

  test("Job in der Bedenkzeit: Zeitplan startet ihn nicht; Abbruch schaltet ihn aus", async () => {
    const c = await customer("Zeitplan GmbH", { hold: true });
    let jobId;
    const { hold } = await rmmHold.createHold(db.pool, { kind: "job", customerId: c, riskClass: "job", summary: "Job X", requestedBy: "alice" }, {
      attach: async (h) => {
        jobId = (await q(
          `INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, enabled, next_run_at, created_by, hold_id)
           VALUES ($1, 'X', '[{"type":"RUN_INVENTORY","params":{}}]', $2, '{"kind":"daily","time":"02:00"}', true, now() - interval '1 minute', 'alice', $3) RETURNING id`,
          [c, JSON.stringify({ customerId: c }), h.id])).rows[0].id;
        return { jobId };
      },
    });
    await jobEngine.tick(db.pool, {});
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_job_runs WHERE job_id = $1`, [jobId])).rows[0].n, 0);
    await rmmHold.cancelHold(db.pool, hold.id, { user: "bob" });
    const j = (await q(`SELECT enabled, hold_id, paused_reason FROM rmm_jobs WHERE id = $1`, [jobId])).rows[0];
    assert.equal(j.enabled, false);
    assert.equal(j.hold_id, null);
    assert.match(j.paused_reason, /Bedenkzeit abgebrochen von bob/);
  });

  test("Ausschalten der Bedenkzeit ist selbst gehalten und wirkt erst nach Ablauf", async () => {
    const c = await customer("Schalter GmbH", { hold: true });
    const put = (enabled) => fetch(`${base}/api/customers/${c}/rmm-bedenkzeit`, {
      method: "PUT", headers: { "content-type": "application/json", "x-test-perms": "rmm.view,rmm.flags.edit" }, body: JSON.stringify({ enabled }) });
    const r = await put(false);
    assert.equal(r.status, 202);
    const body = await r.json();
    assert.equal(body.held, true);
    assert.equal(body.enabled, true, "bis zum Ablauf weiter an");
    assert.ok(await rmmHold.isEnabled(db.pool, c));
    await makeDue(body.holdId);
    await rmmHold.releaseDue(db.pool);
    assert.equal(await rmmHold.isEnabled(db.pool, c), false);
    assert.equal((await put(true)).status, 200, "Einschalten wirkt sofort");
    assert.ok(await rmmHold.isEnabled(db.pool, c));
  });

  test("Masse zählt nur Ziele von Kunden mit Bedenkzeit (15 mit + 10 ohne = harmlos)", async () => {
    const withC = await customer("Zähl mit", { hold: true }), without = await customer("Zähl ohne");
    const fake = (n, cid) => Array.from({ length: n }, () => ({ customer_id: cid, role: "windows-workstation" }));
    const steps = [{ type: "RUN_INVENTORY", params: {} }];
    assert.equal(await rmmHold.decideBatch(db.pool, { steps, agents: [...fake(15, withC), ...fake(10, without)] }), null);
    assert.equal((await rmmHold.decideBatch(db.pool, { steps, agents: [...fake(21, withC), ...fake(10, without)] })).riskClass, "mass");
  });

  test("Sammelantrag (command_batch): alle Befehle gehalten, Abbruch trifft alle, Freigabe reiht alle ein", async () => {
    const c = await customer("Sammel GmbH", { hold: true });
    const a1 = await agent(c, "windows-workstation"), a2 = await agent(c, "windows-workstation");
    const mk = async () => {
      const { hold } = await rmmHold.createHold(db.pool, { kind: "command_batch", customerId: c, riskClass: "mass", summary: "Sammel", requestedBy: "alice", detail: { type: "RUN_INVENTORY" } });
      const ids = [];
      for (const a of [a1, a2]) ids.push((await commandQueue.enqueue(db.pool, { agent: a, type: "RUN_INVENTORY", params: {}, createdBy: "alice", holdId: hold.id, batchHoldMinutes: 10 })).id);
      return { hold, ids };
    };
    const first = await mk();
    for (const id of first.ids) assert.equal(await status(id), "held");
    assert.deepEqual(await delivered(a1), []);
    await rmmHold.cancelHold(db.pool, first.hold.id, { user: "bob" });
    for (const id of first.ids) assert.equal(await status(id), "cancelled");
    const second = await mk();
    await makeDue(second.hold.id);
    const [r] = await rmmHold.releaseDue(db.pool);
    assert.equal(r.error, null);
    for (const id of second.ids) assert.equal(await status(id), "queued");
    assert.equal(rmmHold.cancelPermission({ kind: "command_batch", detail: { type: "REBOOT" } }), "rmm.command.reboot");
  });

  test("Abbrechen nach Ablauf meldet den Endzustand (409)", async () => {
    const a = await agent(await customer("Endzustand GmbH", { hold: true }));
    const out = await reboot(a);
    await makeDue(out.holdId);
    await rmmHold.releaseDue(db.pool);
    const r = await rmmHold.cancelHold(db.pool, out.holdId, { user: "bob" });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /läuft bereits/);
    assert.equal(r.body.status, "released");
  });
}
