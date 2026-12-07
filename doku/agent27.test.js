// Agent 2.7 „Betriebsfestigkeit" auf dem Server (Tiefen-Audit A8, P1-8): Befehlstypen
// CANCEL_COMMAND und UNINSTALL_AGENT, Notaus-Ausnahme, Ergebnisse "cancelled"/"expired",
// Uhrabweichung aus dem Heartbeat, Fähigkeiten je Version, Recht rmm.agent.uninstall.
//
// Der erste Teil braucht keine Datenbank. Der zweite läuft nur mit TEST_DB=1 (siehe test-db.js).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const commandState = require("./rmm/command-state");
const { enabled, freshDb } = require("./test-db");

// --- ohne Datenbank -------------------------------------------------------------------------

test("Katalog: CANCEL_COMMAND und UNINSTALL_AGENT gibt es erst ab 2.7 und nur über eigene Routen", () => {
  for (const type of ["CANCEL_COMMAND", "UNINSTALL_AGENT"]) {
    const def = commandState.commandDef(type);
    assert.ok(def, type);
    assert.equal(def.minAgent, "2.7.0");
    assert.equal(def.dedicatedRoute, true, "nicht über POST /api/agents/:id/commands anlegbar");
  }
  assert.equal(commandState.commandDef("UNINSTALL_AGENT").permission, "rmm.agent.uninstall");
  assert.equal(commandState.agentKnows("2.6.0", "CANCEL_COMMAND"), false);
  assert.equal(commandState.agentKnows("2.7.0", "CANCEL_COMMAND"), true);
  assert.equal(commandState.agentKnows("", "CANCEL_COMMAND"), false);
  assert.equal(commandState.agentKnows("2.10.0", "UNINSTALL_AGENT"), true, "numerisch, nicht als Text");
});

test("Katalog: Parameter der neuen Typen werden geprüft", () => {
  const id = "0b8f5c2e-1111-4222-8333-944455556666";
  assert.equal(commandState.validateParams("CANCEL_COMMAND", { commandId: id }), null);
  assert.equal(commandState.validateParams("CANCEL_COMMAND", { commandId: id, requestedBy: "moritz" }), null);
  assert.match(commandState.validateParams("CANCEL_COMMAND", { commandId: "1; DROP" }), /unzulässige/);
  assert.equal(commandState.validateParams("UNINSTALL_AGENT", { hostname: "PC-0815.firma.local" }), null);
  assert.match(commandState.validateParams("UNINSTALL_AGENT", { hostname: "PC 0815 & del" }), /unzulässige/);
  assert.match(commandState.validateParams("UNINSTALL_AGENT", {}), /fehlt/);
});

test("Zustände: 'cancelled' aus zugestellt/laufend nur vom Agenten, abgeschlossen bleibt final", () => {
  assert.equal(commandState.canTransition("running", "cancelled"), true);
  assert.equal(commandState.canTransition("delivered", "cancelled"), true);
  assert.equal(commandState.canTransition("success", "cancelled"), false);
  assert.equal(commandState.canTransition("cancelled", "success"), false);
  assert.deepEqual(commandState.AGENT_RESULT_STATUSES, ["running", "success", "failed", "warning", "cancelled", "expired"]);
});

test("Notaus-Ausnahme: nur die Gegenmittel, dieselbe Liste wie lib/command-guard.js", () => {
  // Seit 2.7.4 dazu REMOTE_RESET: offene Fernsteuerung trennen nimmt nur Zugriff weg.
  assert.deepEqual([...commandState.KILL_SWITCH_EXEMPT].sort(), ["CANCEL_COMMAND", "PROCESS_KILL", "PROCESS_LIST", "REMOTE_RESET"]);
  assert.deepEqual([...require("./lib/command-guard").ALWAYS_DELIVER].sort(), [...commandState.KILL_SWITCH_EXEMPT].sort());
});

test("Fähigkeiten je Version: 2.6 kann weder abbrechen noch sich deinstallieren, 2.7 beides", () => {
  const old = commandState.agentFeatures("2.6.0");
  assert.equal(old.cancel, false);
  assert.equal(old.uninstall, false);
  assert.deepEqual(old.list, []);
  assert.ok(old.knownTypes < old.totalTypes);
  const neu = commandState.agentFeatures("2.7.0");
  assert.equal(neu.cancel, true);
  assert.equal(neu.uninstall, true);
  assert.equal(neu.remoteReset, false, "Trennen der Fernsteuerung erst ab 2.7.4");
  // Ab 2.9 (Paket B) kommen weitere Typen dazu; 2.7.x kennt sie nicht.
  const v29 = Object.values(commandState.COMMAND_TYPES).filter((d) => d.minAgent === "2.9.0").length;
  assert.equal(neu.knownTypes, neu.totalTypes - 1 - v29);
  assert.ok(neu.list.includes("Laufende Befehle abbrechen"));
  const aktuell = commandState.agentFeatures("2.7.4");
  assert.equal(aktuell.remoteReset, true);
  assert.equal(aktuell.knownTypes, aktuell.totalTypes - v29);
  assert.equal(commandState.agentFeatures("2.9.0").knownTypes, aktuell.totalTypes);
  assert.equal(commandState.agentFeatures(null).version, null);
  // publicCatalog nennt die Mindestversion, damit die Oberfläche nichts Unmögliches anbietet.
  assert.equal(commandState.publicCatalog().CANCEL_COMMAND.minAgent, "2.7.0");
});

test("Uhr: die Messung des Agenten gilt sofort, gespeichert wird erst ab 30 s Änderung", () => {
  const skew = require("./lib/clock-skew");
  skew.clear();
  assert.deepEqual(skew.report(901, null, 600), { offset: 600, persist: true });
  assert.deepEqual(skew.report(901, null, 615), { offset: 615, persist: false });
  assert.deepEqual(skew.report(901, null, 640), { offset: 640, persist: true });
  // Mit gespeichertem Wert (nach Neustart) und ohne gültige Zahl: nichts ändern.
  assert.deepEqual(skew.report(902, 120, "600"), { offset: 120, persist: false });
  skew.clear();
});

test("Recht rmm.agent.uninstall: rmm-admin ja, rmm-operator nein, im Rollen-Katalog", () => {
  const permissions = require("./permissions");
  assert.equal(permissions.permissionsFor(["rmm-admin"]).has("rmm.agent.uninstall"), true);
  assert.equal(permissions.permissionsFor(["rmm-operator"]).has("rmm.agent.uninstall"), false);
  assert.equal(permissions.permissionsFor(["rmm-admin", "doku-readonly"]).has("rmm.agent.uninstall"), false);
  assert.equal(permissions.permissionsFor(["admins"]).has("rmm.agent.uninstall"), true);
  const src = require("fs").readFileSync(require.resolve("@emha/stack-core/stack-perms"), "utf8");
  assert.match(src, /key: "rmm\.agent\.uninstall"/);
});

test("Rechnername: Groß/klein und Domain-Suffix zählen nicht", () => {
  const { sameHost } = require("./rmm/agent-lifecycle");
  assert.equal(sameHost("pc-0815", "PC-0815"), true);
  assert.equal(sameHost(" PC-0815.firma.local ", "PC-0815"), true);
  assert.equal(sameHost("PC-0816", "PC-0815"), false);
  assert.equal(sameHost("", "PC-0815"), false);
});

// --- mit Datenbank --------------------------------------------------------------------------

if (!enabled) {
  test("agent27 (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const lifecycle = require("./rmm/agent-lifecycle");
  let db, server, base;
  const audit = [];
  const logAudit = async (_db, entry) => { audit.push(entry); };

  before(async () => {
    db = await freshDb();
    const app = express();
    agentApi.register(app, {
      pool: db.pool, express,
      deviceMatch: require("./device-match"),
      logAudit,
      syncSuggestions: require("./sync-suggestions"),
      commandState,
      metrics: { inc() {}, observeRequest() {} },
      agentFileInfo: () => null,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const json = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  let seq = 0;
  async function customer(name) {
    return (await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
  }
  // Registriert einen Agenten und meldet ihn im Dienstmodus mit der gewünschten Version.
  async function agentWith(customerId, version) {
    seq += 1;
    const token = agentApi.newToken();
    await db.pool.query(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [customerId, agentApi.sha256(token)]);
    const r = await json("POST", "/api/agent/v1/enroll", token, { hostname: `PC-27-${seq}`, machineGuid: `g27-${seq}`, smbiosUuid: `u27-${seq}` });
    assert.equal(r.status, 200);
    const a = await r.json();
    const hb = await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: version, serviceMode: true, state: "ok" });
    assert.equal(hb.status, 200);
    const row = (await db.pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    return { ...a, row, hostname: row.hostname };
  }
  async function queue(customerId, agentId, type, params = {}, status = "queued") {
    const { rows } = await db.pool.query(
      `INSERT INTO rmm_commands (customer_id, agent_id, type, params, status, expires_at, delivered_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', CASE WHEN $5 <> 'queued' THEN now() END) RETURNING *`,
      [customerId, agentId, type, JSON.stringify(params), status]);
    return rows[0];
  }
  async function setHalt(on) {
    await db.pool.query(`UPDATE rmm_feature_flags SET enabled = $1 WHERE flag = 'agent_commands' AND scope = 'global'`, [!on]);
  }
  const statusOf = async (id) => (await db.pool.query(`SELECT status, finished_at, output FROM rmm_commands WHERE id = $1`, [id])).rows[0];

  test("Notaus: es gehen nur die Gegenmittel raus, CANCEL_COMMAND eingeschlossen", async () => {
    const c = await customer("N27");
    const neu = await agentWith(c, "2.7.0");
    const alt = await agentWith(c, "2.6.0");
    const script = await queue(c, neu.agentId, "RUN_METRICS");
    const cancel = await queue(c, neu.agentId, "CANCEL_COMMAND", { commandId: "0b8f5c2e-1111-4222-8333-944455556666" });
    const kill = await queue(c, neu.agentId, "PROCESS_KILL", { pid: 4711 });
    const altKill = await queue(c, alt.agentId, "PROCESS_KILL", { pid: 4711 });
    try {
      await setHalt(true);
      const hb = await (await json("POST", "/api/agent/v1/heartbeat", neu.credential, { agentVersion: "2.7.0", serviceMode: true })).json();
      assert.equal(hb.commandsHalted, true);
      // quarantined ist bei wartendem Gegenmittel false (main, killWaiting) — 2.7 wertet agentQuarantined aus.
      assert.equal(hb.agentQuarantined, false, "2.7 unterscheidet: Notaus ist keine Quarantäne");
      const got = (await (await json("GET", "/api/agent/v1/commands", neu.credential)).json()).commands.map((x) => x.type).sort();
      assert.deepEqual(got, ["CANCEL_COMMAND", "PROCESS_KILL"]);
      assert.equal((await statusOf(script.id)).status, "queued", "der Notaus hält an, er verwirft nichts");
      // Auch ein 2.6-Agent bekommt PROCESS_KILL (lib/command-guard.js) — CANCEL_COMMAND wird für ihn nie angelegt.
      assert.deepEqual((await (await json("GET", "/api/agent/v1/commands", alt.credential)).json()).commands.map((x) => x.type), ["PROCESS_KILL"]);
      assert.equal((await statusOf(altKill.id)).status, "delivered");
    } finally {
      await setHalt(false);
    }
    assert.equal((await statusOf(cancel.id)).status, "delivered");
    assert.equal((await statusOf(kill.id)).status, "delivered");
    const after = (await (await json("GET", "/api/agent/v1/commands", neu.credential)).json()).commands.map((x) => x.type);
    assert.ok(after.includes("RUN_METRICS"), "nach dem Notaus kommt der Rest");
  });

  test("Quarantäne bleibt Quarantäne — auch für die Gegenmittel", async () => {
    const c = await customer("Q27");
    const a = await agentWith(c, "2.7.0");
    await queue(c, a.agentId, "CANCEL_COMMAND", { commandId: "0b8f5c2e-1111-4222-8333-944455556666" });
    await db.pool.query(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [a.agentId]);
    const hb = await (await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.7.0", serviceMode: true })).json();
    assert.equal(hb.agentQuarantined, true);
    assert.deepEqual((await (await json("GET", "/api/agent/v1/commands", a.credential)).json()).commands, []);
  });

  test("Ergebnis 'cancelled' und 'expired' vom Agenten: abgeschlossen, Geheimnisse weg", async () => {
    const c = await customer("R27");
    const a = await agentWith(c, "2.7.0");
    const running = await queue(c, a.agentId, "RUN_POWERSHELL", { command: "Start-Sleep 999" }, "running");
    await db.pool.query(`UPDATE rmm_commands SET secret_params = 'x' WHERE id = $1`, [running.id]);
    let r = await json("POST", `/api/agent/v1/commands/${running.id}/result`, a.credential, { resultId: "r1", status: "cancelled", exitCode: 4, output: "Abgebrochen durch moritz" });
    assert.equal(r.status, 200);
    const st = await statusOf(running.id);
    assert.equal(st.status, "cancelled");
    assert.ok(st.finished_at);
    assert.equal((await db.pool.query(`SELECT secret_params FROM rmm_commands WHERE id = $1`, [running.id])).rows[0].secret_params, "");
    // Abgeschlossen bleibt abgeschlossen.
    r = await json("POST", `/api/agent/v1/commands/${running.id}/result`, a.credential, { resultId: "r2", status: "success" });
    assert.equal(r.status, 409);

    const delivered = await queue(c, a.agentId, "REBOOT", {}, "delivered");
    r = await json("POST", `/api/agent/v1/commands/${delivered.id}/result`, a.credential, { resultId: "r3", status: "expired", output: "Nicht ausgeführt: vor der Ausführung abgelaufen (Uhr des Geräts geht 12 min vor)" });
    assert.equal(r.status, 200);
    const ex = await statusOf(delivered.id);
    assert.equal(ex.status, "expired");
    assert.match(ex.output, /abgelaufen/);
    // Unbekannter Status bleibt abgelehnt.
    r = await json("POST", `/api/agent/v1/commands/${delivered.id}/result`, a.credential, { resultId: "r4", status: "gelöscht" });
    assert.equal(r.status, 400);
  });

  test("Abbrechen: wartend sofort, laufend nur bei 2.7 über CANCEL_COMMAND, doppelt nur einmal", async () => {
    const c = await customer("C27");
    const neu = await agentWith(c, "2.7.0");
    const alt = await agentWith(c, "2.6.0");

    const waiting = await queue(c, neu.agentId, "RUN_METRICS");
    let out = await lifecycle.requestCancel(db.pool, { cmd: { ...waiting, hostname: neu.hostname }, agent: neu.row, user: "moritz", logAudit });
    assert.equal(out.status, 204);
    assert.equal((await statusOf(waiting.id)).status, "cancelled");

    const oldRunning = await queue(c, alt.agentId, "RUN_POWERSHELL", { command: "x" }, "running");
    out = await lifecycle.requestCancel(db.pool, { cmd: oldRunning, agent: (await db.pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [alt.agentId])).rows[0], user: "moritz", logAudit });
    assert.equal(out.status, 409);
    assert.match(out.body.error, /erst ab 2\.7\.0/);
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1 AND type = 'CANCEL_COMMAND'`, [alt.agentId])).rows[0].n, 0,
      "ein alter Agent bekommt den neuen Typ nie");

    const running = await queue(c, neu.agentId, "RUN_POWERSHELL", { command: "Start-Sleep 999" }, "running");
    const agentRow = (await db.pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [neu.agentId])).rows[0];
    out = await lifecycle.requestCancel(db.pool, { cmd: running, agent: agentRow, user: "moritz", logAudit });
    assert.equal(out.status, 202);
    const cancelCmd = (await db.pool.query(`SELECT * FROM rmm_commands WHERE id = $1`, [out.body.cancelCommandId])).rows[0];
    assert.equal(cancelCmd.type, "CANCEL_COMMAND");
    assert.equal(cancelCmd.params.commandId, running.id);
    assert.equal(cancelCmd.params.requestedBy, "moritz");
    assert.equal((await statusOf(running.id)).status, "running", "der Server setzt nichts — der Agent meldet 'cancelled'");

    const again = await lifecycle.requestCancel(db.pool, { cmd: running, agent: agentRow, user: "moritz", logAudit });
    assert.equal(again.status, 202);
    assert.equal(again.body.cancelCommandId, out.body.cancelCommandId);
    assert.equal(again.body.duplicate, true);

    const done = await queue(c, neu.agentId, "RUN_METRICS", {}, "success");
    assert.equal((await lifecycle.requestCancel(db.pool, { cmd: done, agent: agentRow, user: "moritz", logAudit })).status, 409);

    // Rückmeldung des Agenten zum Abbruch landet im Audit.
    const polled = (await (await json("GET", "/api/agent/v1/commands", neu.credential)).json()).commands;
    assert.ok(polled.some((x) => x.id === cancelCmd.id && x.params.commandId === running.id));
    audit.length = 0;
    const r = await json("POST", `/api/agent/v1/commands/${cancelCmd.id}/result`, neu.credential,
      { resultId: "c1", status: "success", output: "Laufender Befehl abgebrochen", data: { target: running.id, outcome: "running" } });
    assert.equal(r.status, 200);
    assert.ok(audit.some((e) => e.action === "command-cancel-result" && /running/.test(e.detail)));
  });

  test("Deinstallieren: Bestätigung, Version, einmal; Ergebnis und Abmeldung im Audit", async () => {
    const c = await customer("U27");
    const alt = await agentWith(c, "2.6.0");
    const altRow = (await db.pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [alt.agentId])).rows[0];
    let out = await lifecycle.requestUninstall(db.pool, { agent: altRow, confirm: altRow.hostname, user: "moritz", logAudit });
    assert.equal(out.status, 409);
    assert.match(out.body.error, /erst ab 2\.7\.0/);

    const a = await agentWith(c, "2.7.0");
    const row = (await db.pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0];
    out = await lifecycle.requestUninstall(db.pool, { agent: row, confirm: "falscher-name", user: "moritz", logAudit });
    assert.equal(out.status, 400);
    out = await lifecycle.requestUninstall(db.pool, { agent: row, confirm: row.hostname.toLowerCase(), user: "moritz", logAudit });
    assert.equal(out.status, 202);
    const cmd = (await db.pool.query(`SELECT * FROM rmm_commands WHERE id = $1`, [out.body.id])).rows[0];
    assert.equal(cmd.type, "UNINSTALL_AGENT");
    assert.equal(cmd.params.hostname, row.hostname, "der Agent prüft den Namen noch einmal");
    assert.equal((await lifecycle.requestUninstall(db.pool, { agent: row, confirm: row.hostname, user: "moritz", logAudit })).status, 409);

    // Agent holt ab, meldet "running", dann meldet der Deinstallationslauf das Endergebnis …
    const got = (await (await json("GET", "/api/agent/v1/commands", a.credential)).json()).commands;
    assert.ok(got.some((x) => x.type === "UNINSTALL_AGENT"));
    assert.equal((await json("POST", `/api/agent/v1/commands/${cmd.id}/result`, a.credential, { resultId: "u1", status: "running" })).status, 200);
    audit.length = 0;
    assert.equal((await json("POST", `/api/agent/v1/commands/${cmd.id}/result`, a.credential, { resultId: "u2", status: "success", output: "Dienst entfernt" })).status, 200);
    assert.ok(audit.some((e) => e.action === "uninstall-started"));
    // … und meldet sich ab. Das Audit nennt, dass es die Deinstallation per Befehl war.
    const dr = await json("POST", "/api/agent/v1/deregister", a.credential, {});
    assert.equal(dr.status, 200);
    const entry = audit.find((e) => e.action === "deregistered");
    assert.ok(entry);
    assert.match(entry.detail, /per Befehl deinstalliert \(angefordert von moritz\)/);
    assert.equal((await db.pool.query(`SELECT status FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].status, "disabled");
  });

  test("Heartbeat: gemessene Uhrabweichung landet am Agenten", async () => {
    const c = await customer("T27");
    const a = await agentWith(c, "2.7.0");
    await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.7.0", serviceMode: true, clockOffsetSeconds: -720 });
    assert.equal((await db.pool.query(`SELECT clock_offset_seconds FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].clock_offset_seconds, -720);
    // Unsinn wird ignoriert.
    await json("POST", "/api/agent/v1/heartbeat", a.credential, { agentVersion: "2.7.0", serviceMode: true, clockOffsetSeconds: "bald" });
    assert.equal((await db.pool.query(`SELECT clock_offset_seconds FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].clock_offset_seconds, -720);
  });
}
