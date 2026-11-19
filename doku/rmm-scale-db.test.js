// Tiefe-Runde P0-1/P0-4 (Tiefe-Audit A8): Datenbank für 3.000 Geräte und ein aktiver Agent je
// Gerät — gegen eine Wegwerf-Datenbank (TEST_DB=1, siehe test-db.js).
//
// Geprüft wird, was eine Lastprobe nicht zuverlässig zeigt: dass die heißen Anweisungen einen
// Index HABEN (EXPLAIN mit enable_seqscan = off — auf kleinen Tabellen wählt der Planer sonst
// ohnehin den Seq Scan), dass die Verdichtung richtig rechnet, dass der Inventar-Eingang nicht
// mehr wächst, dass die Grenzen je Endpunkt greifen und protokollieren, dass das Audit nur noch
// Statuswechsel der Prüfskripte sieht, und dass Migration 040 Dubletten auflöst statt zu scheitern.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("rmm-scale (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const retention = require("./retention");
  const rateLimit = require("./rate-limit");
  let db, server, base;
  const audit = [];
  const counters = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    agentApi.register(app, {
      pool: db.pool, express,
      deviceMatch: require("./device-match"),
      logAudit: async (_db, entry) => { audit.push(entry); },
      syncSuggestions: require("./sync-suggestions"),
      commandState: require("./rmm/command-state"),
      metrics: { inc(name, label) { counters.push(`${name}:${label || ""}`); }, observeRequest() {} },
      agentFileInfo: () => null,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const json = (method, path, token, body, headers = {}) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });

  let seq = 0;
  async function customer() {
    return (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`Kunde ${++seq}`])).rows[0].id;
  }
  async function device(customerId, extra = {}) {
    const { rows } = await q(
      `INSERT INTO general_devices (customer_id, name, serial, machine_guid) VALUES ($1, $2, $3, $4) RETURNING id`,
      [customerId, extra.name || `PC-${++seq}`, extra.serial || "", extra.machineGuid || ""]);
    return rows[0].id;
  }
  // Agent mit Credential, ohne den Umweg über das Enrollment.
  async function agent(customerId, deviceId = null) {
    const token = agentApi.newToken();
    const { rows } = await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, last_seen_at)
       VALUES ($1, $2, $3, $4, now()) RETURNING id`, [customerId, deviceId, `AG-${++seq}`, agentApi.sha256(token)]);
    await q(`INSERT INTO rmm_agent_credentials (agent_id, credential_hash, reason) VALUES ($1, $2, 'test')`, [rows[0].id, agentApi.sha256(token)]);
    return { id: rows[0].id, token };
  }
  async function planOf(sql, params) {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL enable_seqscan = off");
      const { rows } = await client.query(`EXPLAIN ${sql}`, params);
      await client.query("ROLLBACK");
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    } finally {
      client.release();
    }
  }

  // --- Indizes ---------------------------------------------------------------------------------

  test("Poll-Aufräumen: beide Anweisungen haben einen Index (kein Seq Scan auf rmm_commands)", async () => {
    const p1 = await planOf(agentApi.POLL_EXPIRE_SQL[0], [1]);
    const p2 = await planOf(agentApi.POLL_EXPIRE_SQL[1], [1, "15"]);
    for (const p of [p1, p2]) {
      assert.doesNotMatch(p, /Seq Scan on rmm_commands/, p);
      assert.match(p, /idx_commands_(open|poll)/, p);
    }
  });

  test("Befehlsverlauf je Agent und Aufbewahrung laufen über Indizes", async () => {
    assert.doesNotMatch(await planOf(`SELECT id FROM rmm_commands WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 50`, [1]), /Seq Scan/);
    const s = retention.statements();
    const byTable = (t) => s.find((x) => x.table === t).sql;
    assert.doesNotMatch(await planOf(byTable("rmm_commands"), []), /Seq Scan on rmm_commands/);
    assert.doesNotMatch(await planOf(byTable("rmm_commands.result"), []), /Seq Scan on rmm_commands/);
    assert.doesNotMatch(await planOf(byTable("rmm_device_metrics"), []), /Seq Scan on rmm_device_metrics\b/);
    assert.doesNotMatch(await planOf(retention.AGGREGATE_HOURLY, []), /Seq Scan on rmm_device_metrics\b/);
    assert.doesNotMatch(await planOf(retention.AGGREGATE_DAILY, []), /Seq Scan on rmm_device_metrics_hourly/);
    assert.doesNotMatch(await planOf(byTable("rmm_inventory_uploads (ersetzt)"), []), /Seq Scan on rmm_inventory_uploads/);
  });

  // --- Verdichtung -----------------------------------------------------------------------------

  test("Verdichtung: Stunde je Laufwerk mit Spitzen, Tag gewichtet; Nachzügler werden eingerechnet", async () => {
    const c = await customer();
    const d = await device(c);
    const hourAgo = `date_trunc('hour', now()) - interval '1 hour'`;
    const ins = (minute, cpu, cFree, dFree) => q(
      `INSERT INTO rmm_device_metrics (general_device_id, collected_at, cpu_percent, mem_percent, disks)
       VALUES ($1, ${hourAgo} + ($2 || ' minutes')::interval, $3, 50, $4)`,
      [d, String(minute), cpu, JSON.stringify([{ drive: "C:", freeGb: cFree, totalGb: 100 }, { drive: "d:", freeGb: dFree, totalGb: 200 },
        { drive: "E:", freeGb: "kaputt", totalGb: 10 }])]);
    await ins(5, 10, 40, 100);
    await ins(10, 30, 20, 50);
    for (const st of retention.statements().slice(0, 2)) await q(st.sql);
    let h = (await q(`SELECT * FROM rmm_device_metrics_hourly WHERE general_device_id = $1`, [d])).rows;
    assert.equal(h.length, 1);
    assert.equal(h[0].samples, 2);
    assert.equal(Math.round(h[0].cpu_avg), 20);
    assert.equal(Math.round(h[0].cpu_max), 30);
    assert.equal(Math.round(h[0].disk_c_free_min), 20);
    assert.deepEqual(h[0].disks_min, { "C:": 20, "D:": 25 }, "je Laufwerk, Buchstabe groß; Nicht-Zahl fällt weg");

    // Nachzügler für dieselbe Stunde: der nächste Lauf rechnet ihn ein (DO UPDATE statt DO NOTHING).
    await ins(20, 80, 5, 150);
    for (const st of retention.statements().slice(0, 2)) await q(st.sql);
    h = (await q(`SELECT * FROM rmm_device_metrics_hourly WHERE general_device_id = $1`, [d])).rows;
    assert.equal(h[0].samples, 3);
    assert.equal(Math.round(h[0].cpu_max), 80);
    assert.equal(h[0].disks_min["C:"], 5);

    const day = (await q(`SELECT * FROM rmm_device_metrics_daily WHERE general_device_id = $1`, [d])).rows;
    assert.equal(day.length, 1);
    assert.equal(day[0].samples, 3);
    assert.equal(Math.round(day[0].cpu_avg), 40);
    assert.equal(Math.round(day[0].cpu_max), 80);
    assert.equal(day[0].disks_min["C:"], 5);
    assert.equal(day[0].disks_min["D:"], 25);
  });

  test("Verdichtung: nachgereichte Pakete (bis 3 Tage alt) landen in Stunde und Tag, ältere Eingänge nicht erneut", async () => {
    const c = await customer();
    const d = await device(c);
    // 50 h alt, gerade eingegangen (Warteschlange nach Ausfall): wird verdichtet.
    await q(`INSERT INTO rmm_device_metrics (general_device_id, collected_at, cpu_percent) VALUES ($1, now() - interval '50 hours', 50)`, [d]);
    // 4 Tage alt: außerhalb des Fensters.
    await q(`INSERT INTO rmm_device_metrics (general_device_id, collected_at, cpu_percent) VALUES ($1, now() - interval '4 days', 70)`, [d]);
    for (const st of retention.statements().slice(0, 2)) await q(st.sql);
    const h = (await q(`SELECT hour FROM rmm_device_metrics_hourly WHERE general_device_id = $1`, [d])).rows;
    assert.equal(h.length, 1, "nur die 50 h alte Stunde");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_metrics_daily WHERE general_device_id = $1`, [d])).rows[0].n, 1);
    // Längst eingegangene Rohwerte (vor über 6 h) werden nicht in jedem Lauf neu gerechnet.
    const e = await device(c);
    await q(`INSERT INTO rmm_device_metrics (general_device_id, collected_at, received_at, cpu_percent) VALUES ($1, now() - interval '10 hours', now() - interval '10 hours', 50)`, [e]);
    await q(retention.AGGREGATE_HOURLY);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_metrics_hourly WHERE general_device_id = $1`, [e])).rows[0].n, 0);
  });

  // --- Inventar-Eingang ------------------------------------------------------------------------

  test("Inventar: ein neues ersetzt die offenen älteren desselben Agenten; Aufbewahrung räumt sie", async () => {
    rateLimit._reset();
    const c = await customer();
    const a = await agent(c);
    const other = await agent(c);
    for (const who of [a, a, a, other]) {
      const r = await json("POST", "/api/agent/v1/inventory", who.token, { server: { hostname: "X" } });
      assert.equal(r.status, 200);
    }
    const st = (id) => q(`SELECT status, count(*)::int AS n FROM rmm_inventory_uploads WHERE agent_id = $1 GROUP BY 1 ORDER BY 1`, [id]).then((r) => r.rows);
    assert.deepEqual(await st(a.id), [{ status: "pending", n: 1 }, { status: "superseded", n: 2 }]);
    assert.deepEqual(await st(other.id), [{ status: "pending", n: 1 }], "fremder Agent bleibt unberührt");
    // Ohne Vorschläge kein Audit-Eintrag „eingegangen" (vorher einer je Inventar).
    assert.equal(audit.filter((e) => e.action === "received" && e.agentId === a.id).length, 0);

    await q(`UPDATE rmm_inventory_uploads SET received_at = now() - interval '8 days' WHERE agent_id = $1`, [a.id]);
    for (const s of retention.statements().filter((x) => x.table.startsWith("rmm_inventory_uploads"))) await q(s.sql);
    assert.deepEqual(await st(a.id), [{ status: "pending", n: 1 }], "ersetzte nach 7 Tagen weg, der offene bleibt bis 90 Tage");
  });

  // --- Grenzen je Endpunkt ---------------------------------------------------------------------

  test("Inventar: höchstens 6 je Stunde → 429 mit Retry-After, genau ein Audit-Eintrag", async () => {
    rateLimit._reset();
    const c = await customer();
    const a = await agent(c);
    const codes = [];
    let last;
    for (let i = 0; i < 9; i++) {
      last = await json("POST", "/api/agent/v1/inventory", a.token, { server: { hostname: "X" } });
      codes.push(last.status);
    }
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429, 429, 429]);
    assert.ok(Number(last.headers.get("retry-after")) > 0);
    assert.match((await last.json()).error, /je Stunde/);
    const logged = audit.filter((e) => e.action === "rejected-429" && e.agentId === a.id);
    assert.equal(logged.length, 1, "Abweisungen werden gedrosselt protokolliert");
    assert.equal(logged[0].result, "denied");
    assert.ok(counters.includes("agent_rejected_total:inventory_429"));
  });

  test("Messwerte: höchstens 30 je Stunde", async () => {
    rateLimit._reset();
    const c = await customer();
    const a = await agent(c, await device(c));
    let ok = 0;
    let limited = 0;
    for (let i = 0; i < 32; i++) {
      const r = await json("POST", "/api/agent/v1/metrics", a.token, { cpuPercent: 1 });
      if (r.status === 200) ok++;
      if (r.status === 429) limited++;
    }
    assert.equal(ok, 30);
    assert.equal(limited, 2);
  });

  // Der Agent 2.6 verwirft Spool-Pakete bei 4xx: 600 Pakete (50 h) müssen am Stück durchgehen,
  // ohne dass der gemeinsame 120/min-Zähler Heartbeat oder Befehlsabruf blockiert.
  test("Messwerte: nachgereichte Warteschlange mit 600 Paketen geht ganz durch, Heartbeat bleibt frei", async () => {
    rateLimit._reset();
    const c = await customer();
    const a = await agent(c, await device(c));
    // Wie im Betrieb: die Uhr-Abweichung kennt der Server schon aus dem normalen Takt (P1-5).
    await q(`UPDATE rmm_agents SET clock_offset_seconds = 0 WHERE id = $1`, [a.id]);
    const start = Date.now() - 51 * 3600000;
    const codes = {};
    for (let i = 0; i < 600; i++) {
      const r = await json("POST", "/api/agent/v1/metrics", a.token, { cpuPercent: 1, collectedAt: new Date(start + i * 300000).toISOString() });
      codes[r.status] = (codes[r.status] || 0) + 1;
    }
    assert.deepEqual(codes, { 200: 600 });
    assert.equal((await json("POST", "/api/agent/v1/heartbeat", a.token, { agentVersion: "2.6.0" })).status, 200);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_metrics WHERE agent_id = $1`, [a.id])).rows[0].n, 600);
    // Aktuelle Pakete bleiben eng begrenzt (Mindesttakt).
    let limited = 0;
    for (let i = 0; i < 31; i++) {
      if ((await json("POST", "/api/agent/v1/metrics", a.token, { cpuPercent: 1 })).status === 429) limited++;
    }
    assert.equal(limited, 1);
  });

  test("Zu groß: 413 schon an der Content-Length, vor dem Lesen und vor dem Stundenzähler", async () => {
    rateLimit._reset();
    const c = await customer();
    const a = await agent(c, await device(c));
    // Angekündigt sind 300 KB, geschickt werden 10 Byte: der Server muss antworten, ohne auf den
    // Rest zu warten — sonst hinge diese Anfrage bis zum Timeout.
    const r = await new Promise((resolve, reject) => {
      const req = require("http").request(`${base}/api/agent/v1/metrics`, {
        method: "POST",
        headers: { authorization: `Bearer ${a.token}`, "content-type": "application/json", "content-length": String(300 * 1024) },
      }, (res) => {
        let buf = "";
        res.on("data", (x) => (buf += x));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(buf) }));
      });
      req.on("error", reject);
      req.write("{\"cpu\": 1,");
    });
    assert.equal(r.status, 413);
    assert.match(r.body.error, /Zu groß/);
    assert.ok(audit.some((e) => e.action === "rejected-413" && e.agentId === a.id));
    // Ohne gültiges Credential gibt es kein 413, sondern 401 — die Größe verrät nichts.
    const anon = await fetch(`${base}/api/agent/v1/inventory`, {
      method: "POST", headers: { authorization: "Bearer emha_falsch", "content-type": "application/json" }, body: "{}",
    });
    assert.equal(anon.status, 401);
  });

  // --- Audit der Prüfskripte -------------------------------------------------------------------

  test("Prüfskript-Ergebnisse: Audit nur beim ersten Lauf und bei Statuswechsel", async () => {
    rateLimit._reset();
    const c = await customer();
    const a = await agent(c, await device(c));
    const run = async (status) => {
      const { rows } = await q(
        `INSERT INTO rmm_commands (customer_id, agent_id, type, status, expires_at, source, delivered_at)
         VALUES ($1, $2, 'RUN_SCRIPT', 'delivered', now() + interval '1 hour', 'check', now()) RETURNING id`, [c, a.id]);
      const r = await json("POST", `/api/agent/v1/commands/${rows[0].id}/result`, a.token,
        { resultId: `r-${rows[0].id}`, status, exitCode: status === "success" ? 0 : 2, output: "" });
      assert.equal(r.status, 200);
    };
    const n = () => audit.filter((e) => e.agentId === a.id && /^command-/.test(e.action)).length;
    await run("success");
    assert.equal(n(), 1, "erster Lauf");
    await run("success");
    await run("success");
    assert.equal(n(), 1, "gleichbleibend: kein neuer Eintrag");
    await run("failed");
    assert.equal(n(), 2, "Wechsel auf failed");
    await run("failed");
    assert.equal(n(), 2);
    await run("success");
    assert.equal(n(), 3, "zurück auf success");
    assert.match(audit.filter((e) => e.agentId === a.id).at(-1).detail, /Prüfskript, vorher failed/);
  });

  // --- Ein aktiver Agent je Gerät --------------------------------------------------------------

  test("UNIQUE-Index: ein zweiter aktiver Agent am selben Gerät scheitert, ein gesperrter nicht", async () => {
    const c = await customer();
    const d = await device(c);
    await agent(c, d);
    await assert.rejects(agent(c, d), (err) => err.code === "23505" && err.constraint === "uq_agents_one_active_per_device");
    await q(`INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status) VALUES ($1, $2, 'alt', 'x', 'revoked')`, [c, d]);
  });

  test("Registrierung: passt ein neuer Agent zu einem Gerät mit aktivem Agenten, bleibt er offen (Konflikt)", async () => {
    rateLimit._reset();
    const c = await customer();
    // Starkes Signal AD-Konto statt Seriennummer: seit P0-5 (Migration 042) verknüpft die
    // Seriennummer allein nie mehr automatisch — sie steht auf dem Aufkleber.
    const d = (await q(`INSERT INTO general_devices (customer_id, name, ad_object_guid) VALUES ($1, 'AD-PC', 'AD-4711') RETURNING id`, [c])).rows[0].id;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(token)]);
    const first = await (await json("POST", "/api/agent/v1/enroll", token, { hostname: "ALT", machineGuid: "g-alt", smbiosUuid: "u-alt", adObjectGuid: "AD-4711" })).json();
    assert.equal(first.deviceLinked, true);
    const second = await (await json("POST", "/api/agent/v1/enroll", token, { hostname: "NEU", machineGuid: "g-neu", smbiosUuid: "u-neu", adObjectGuid: "AD-4711" })).json();
    assert.equal(second.deviceLinked, false);
    const row = (await q(`SELECT general_device_id, link_conflict_device_id FROM rmm_agents WHERE id = $1`, [second.agentId])).rows[0];
    assert.equal(row.general_device_id, null);
    assert.equal(row.link_conflict_device_id, d);
    assert.ok(audit.some((e) => e.action === "link-conflict" && e.agentId === second.agentId));
  });

  test("Migration 040: vorhandene Dubletten werden gelöst (zuletzt gesehener bleibt), Inventar-Altbestand ersetzt", async () => {
    const old = await freshDb({ upto: "039" });
    try {
      const oq = (sql, p) => old.pool.query(sql, p);
      const c = (await oq(`INSERT INTO customers (name) VALUES ('M') RETURNING id`)).rows[0].id;
      const d = (await oq(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'Server') RETURNING id`, [c])).rows[0].id;
      const mk = async (seen, status = "active") => (await oq(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, last_seen_at)
         VALUES ($1, $2, 'H', md5(random()::text), $3, now() - ($4 || ' hours')::interval) RETURNING id`, [c, d, status, String(seen)])).rows[0].id;
      const stale = await mk(48);
      const fresh = await mk(3);
      // Zuletzt gesehen, aber in Quarantäne: ein aktiver Agent geht vor (Review P0-db, Punkt 3).
      const quarantined = await mk(0, "quarantined");
      const revoked = await mk(1, "revoked");
      for (let i = 0; i < 3; i++) {
        await oq(`INSERT INTO rmm_inventory_uploads (customer_id, agent_id, payload, received_at) VALUES ($1, $2, '{}', now() - ($3 || ' days')::interval)`, [c, fresh, String(i)]);
      }
      await applyMigration(old.pool, "040");
      const rows = (await oq(`SELECT id, general_device_id, link_conflict_device_id, status FROM rmm_agents ORDER BY id`)).rows;
      const by = Object.fromEntries(rows.map((r) => [r.id, r]));
      assert.equal(by[fresh].general_device_id, d, "aktiver vor Quarantäne, dann zuletzt gesehener");
      for (const id of [stale, quarantined]) {
        assert.equal(by[id].general_device_id, null);
        assert.equal(by[id].link_conflict_device_id, d);
        assert.notEqual(by[id].status, "revoked", "nichts wird gesperrt");
      }
      assert.equal(by[revoked].general_device_id, d, "gesperrte zählen nicht");
      const audits = (await oq(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'unlinked' AND actor = 'system'`)).rows[0].n;
      assert.equal(audits, 2);
      const inv = (await oq(`SELECT status, count(*)::int AS n FROM rmm_inventory_uploads GROUP BY 1 ORDER BY 1`)).rows;
      assert.deepEqual(inv, [{ status: "pending", n: 1 }, { status: "superseded", n: 2 }]);
    } finally {
      await old.drop();
    }
  });
}
