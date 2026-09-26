#!/usr/bin/env node
// Lasttest der Agent-API mit simulierten Agenten (Tiefe-Runde P0-1, 2026-09-26).
//
// NUR gegen eine Wegwerf-Postgres. Der Datenbankname muss "load" enthalten, sonst bricht das
// Skript ab — es legt Millionen Zeilen an und darf nie in doku landen.
//
// Ablauf (siehe docs/module/doku.md, Abschnitt „Last und Aufbewahrung"):
//   node dev/loadtest-agents.js migrate --db p0db_load              Migrationen anwenden (fehlende)
//   node dev/loadtest-agents.js seed    --db p0db_load --agents 3000 --days 3
//   node dev/loadtest-agents.js explain --db p0db_load              Pläne der heißen Abfragen
//   node dev/loadtest-agents.js serve   --db p0db_load --port 3900  Agent-API allein (eigener Prozess)
//   node dev/loadtest-agents.js drive   --url http://srv:3900 --db p0db_load --agents 3000 --seconds 120
//   node dev/loadtest-agents.js burst   --url http://srv:3900 --db p0db_load --workers 100 --seconds 20
//   node dev/loadtest-agents.js size    --db p0db_load              Größe je Tabelle, Hochrechnung pro Tag
//
// Verbindung über die üblichen PG*-Variablen (PGHOST, PGUSER, PGPASSWORD).
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const nodeCrypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};

if (!cmd || cmd === "--help" || cmd === "help") {
  console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(1, 17).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(0);
}

const dbName = opt("db", "p0db_load");
if (!/load/.test(dbName)) {
  console.error(`Abbruch: Datenbank „${dbName}" ist keine Lasttest-Datenbank (Name muss "load" enthalten).`);
  process.exit(2);
}

function pool(extra = {}) {
  const { Pool } = require("pg");
  return new Pool({ database: dbName, ...extra });
}

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const fmt = (arr) => arr.length
  ? `n=${arr.length} p50=${pct(arr, 50).toFixed(1)} p95=${pct(arr, 95).toFixed(1)} p99=${pct(arr, 99).toFixed(1)} max=${Math.max(...arr).toFixed(1)} ms`
  : "n=0";

// --- migrate -------------------------------------------------------------------------------------
async function migrate() {
  const { Pool } = require("pg");
  const admin = new Pool({ database: "postgres" });
  const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName])).rows.length > 0;
  if (!exists) await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const db = pool();
  await db.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN CREATE ROLE doku; END IF; END $$`);
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL DEFAULT '', applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = new Set((await db.query(`SELECT version FROM schema_migrations`)).rows.map((r) => r.version));
  const dir = path.join(ROOT, "migrations");
  const upto = opt("upto", "999");
  for (const f of fs.readdirSync(dir).filter((x) => /^\d{3}_.+\.sql$/.test(x)).sort()) {
    if (done.has(f) || f.slice(0, 3) > upto) continue;
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    const client = await db.connect();
    const t0 = Date.now();
    try {
      // Wie runMigrations() in server.js: eine Transaktion je Datei.
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [f]);
      await client.query("COMMIT");
      console.log(`Migration ${f}: ${Date.now() - t0} ms`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error(`Migration ${f} fehlgeschlagen: ${err.message}`);
      process.exitCode = 1;
      break;
    } finally {
      client.release();
    }
  }
  await db.end();
}

// --- seed ----------------------------------------------------------------------------------------
async function seed() {
  const n = Number(opt("agents", "3000"));
  const days = Number(opt("days", "3"));
  const customers = Math.max(1, Math.round(n / 30));
  const db = pool();
  const step = async (label, sql, params = []) => {
    const t0 = Date.now();
    const r = await db.query(sql, params);
    console.log(`${label}: ${r.rowCount ?? "-"} Zeilen, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  };
  await step("Kunden", `INSERT INTO customers (name) SELECT 'Lastkunde ' || g FROM generate_series(1, $1) g`, [customers]);
  await step("Geräte", `
    WITH c AS (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM customers WHERE name LIKE 'Lastkunde %')
    INSERT INTO general_devices (customer_id, name, machine_guid, smbios_uuid, serial)
    SELECT c.id, 'LAST-PC-' || g, 'MG-' || g, 'SU-' || g, 'SN-' || g
      FROM generate_series(1, $1) g JOIN c ON c.rn = ((g - 1) % $2) + 1`, [n, customers]);
  await step("Agenten", `
    INSERT INTO rmm_agents (customer_id, general_device_id, hostname, machine_guid, smbios_uuid, serial, credential_hash,
                            agent_version, service_mode, last_seen_at, last_heartbeat_at, os)
    SELECT d.customer_id, d.id, d.name, d.machine_guid, d.smbios_uuid, d.serial,
           encode(sha256(convert_to('emha_load' || substr(d.name, 9), 'UTF8')), 'hex'),
           '2.6.0', true, now(), now(), 'Windows 11 Pro'
      FROM general_devices d WHERE d.name LIKE 'LAST-PC-%'`);
  await step("Credentials", `
    INSERT INTO rmm_agent_credentials (agent_id, credential_hash, reason)
    SELECT id, credential_hash, 'enroll' FROM rmm_agents WHERE hostname LIKE 'LAST-PC-%'`);
  // Prüfskript alle 15 Minuten je Gerät (Szenario 5 des Audits: 864.000 Zeilen = 3 Tage).
  await step("Befehlsverlauf", `
    INSERT INTO rmm_commands (customer_id, agent_id, type, params, status, created_by, created_at, expires_at,
                              delivered_at, finished_at, exit_code, output, result_id, source)
    SELECT a.customer_id, a.id, 'RUN_SCRIPT', '{"versionId": 1}'::jsonb,
           CASE WHEN random() < 0.9 THEN 'success' ELSE 'failed' END, 'Check: Last', t, t + interval '15 minutes',
           t + interval '5 seconds', t + interval '20 seconds', 0, repeat('Ausgabe ', 20), md5(a.id || '-' || t), 'check'
      FROM rmm_agents a
     CROSS JOIN generate_series(now() - ($1 || ' days')::interval, now() - interval '15 minutes', interval '15 minutes') t
     WHERE a.hostname LIKE 'LAST-PC-%'`, [String(days)]);
  await step("offene Befehle (1 %)", `
    INSERT INTO rmm_commands (customer_id, agent_id, type, status, created_by, expires_at, source)
    SELECT customer_id, id, 'RUN_INVENTORY', 'queued', 'Last', now() + interval '1 hour', 'manual'
      FROM rmm_agents WHERE hostname LIKE 'LAST-PC-%' AND id % 100 = 0`);
  await step("Messwerte (5-min-Takt)", `
    INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, received_at, cpu_percent, mem_percent, mem_total_gb,
                                    disks, uptime_seconds, logged_on_user, pending_reboot, defender_ok, firewall_ok, bitlocker, watch, disk_health)
    SELECT a.general_device_id, a.id, t, t, (random() * 100)::real, (random() * 100)::real, 16,
           jsonb_build_array(jsonb_build_object('drive', 'C:', 'freeGb', round((random() * 200)::numeric, 1), 'totalGb', 237),
                             jsonb_build_object('drive', 'D:', 'freeGb', round((random() * 900)::numeric, 1), 'totalGb', 931)),
           86400, 'KUNDE\\max.mustermann', false, true, true, 'On',
           '{"services":{"Spooler":"Running","WinDefend":"Running","wuauserv":"Running"},"processes":{"explorer.exe":true},"probes":{}}'::jsonb,
           '[{"model":"Samsung SSD 980","health":"Healthy","wearPct":3,"tempC":38}]'::jsonb
      FROM rmm_agents a
     CROSS JOIN generate_series(now() - ($1 || ' days')::interval, now(), interval '5 minutes') t
     WHERE a.hostname LIKE 'LAST-PC-%'`, [String(days)]);
  // Inventar einmal täglich je Agent, alle noch „pending" (so sieht der Eingang heute aus).
  await step("Inventar-Eingänge", `
    INSERT INTO rmm_inventory_uploads (customer_id, agent_id, source_host, payload, received_at)
    SELECT a.customer_id, a.id, a.hostname,
           jsonb_build_object('server', jsonb_build_object('hostname', a.hostname),
                              'blob', (SELECT string_agg(md5(a.id::text || g::text || t::text), '') FROM generate_series(1, 120) g)),
           t
      FROM rmm_agents a
     CROSS JOIN generate_series(now() - ($1 || ' days')::interval, now(), interval '1 day') t
     WHERE a.hostname LIKE 'LAST-PC-%'`, [String(Math.max(days, 7))]);
  await step("ANALYZE", `ANALYZE`);
  await db.end();
}

// --- explain -------------------------------------------------------------------------------------
// Die Anweisungen, wie sie in main (5091243) standen. Die neuen kommen aus den Modulen selbst,
// damit der Vergleich nicht an einer abgeschriebenen Kopie hängt.
const LEGACY = {
  pollCleanup: `UPDATE rmm_commands SET status = 'expired', finished_at = now()
          WHERE agent_id = $1
            AND ( (status IN ('queued', 'delivered') AND expires_at < now())
               OR (status = 'running' AND GREATEST(expires_at, CASE WHEN run_limit_seconds > 0
                                    THEN COALESCE(delivered_at, created_at) + (run_limit_seconds || ' seconds')::interval
                                    ELSE expires_at END)
                                  + ($2 || ' minutes')::interval < now()) )`,
  expireStale: `UPDATE rmm_commands SET status = 'expired', finished_at = now()
      WHERE ( (status IN ('queued', 'delivered') AND expires_at < now())
           OR (status = 'running' AND GREATEST(expires_at, CASE WHEN run_limit_seconds > 0
                                    THEN COALESCE(delivered_at, created_at) + (run_limit_seconds || ' seconds')::interval
                                    ELSE expires_at END)
                                  + ($1 || ' minutes')::interval < now()) )`,
  deliver: `UPDATE rmm_commands SET status = 'delivered', delivered_at = now()
          WHERE agent_id = $1 AND expires_at >= now()
            AND (status = 'queued' OR (status = 'delivered' AND ($2::boolean OR delivered_at < now() - interval '2 minutes')))
          RETURNING id`,
  history: `SELECT id, type, status, created_at FROM rmm_commands WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 50`,
};

async function explainOne(db, label, sql, params) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params);
    await client.query("ROLLBACK");
    const plan = rows[0]["QUERY PLAN"][0];
    const nodes = [];
    const walk = (p) => {
      nodes.push(`${p["Node Type"]}${p["Relation Name"] ? ` on ${p["Relation Name"]}` : ""}${p["Index Name"] ? ` using ${p["Index Name"]}` : ""}`);
      (p.Plans || []).forEach(walk);
    };
    walk(plan.Plan);
    const seq = nodes.filter((x) => /^Seq Scan|^Parallel Seq Scan/.test(x));
    const buf = plan.Plan["Shared Hit Blocks"] + plan.Plan["Shared Read Blocks"];
    console.log(`${label.padEnd(34)} ${plan["Execution Time"].toFixed(1).padStart(9)} ms  Puffer=${buf}  ${seq.length ? "SEQ SCAN: " + seq.join(", ") : "ohne Seq Scan"}`);
    console.log(`${"".padEnd(34)} ${nodes.join(" > ")}`);
    return { ms: plan["Execution Time"], seq: seq.length > 0, nodes };
  } finally {
    client.release();
  }
}

async function explain() {
  const db = pool();
  const grace = String(require(path.join(ROOT, "command-state")).RUNNING_GRACE_MINUTES);
  const busy = (await db.query(`SELECT agent_id FROM rmm_commands WHERE status = 'queued' LIMIT 1`)).rows[0];
  const idle = (await db.query(`SELECT id FROM rmm_agents WHERE hostname LIKE 'LAST-PC-%' AND id % 100 = 7 LIMIT 1`)).rows[0];
  const agentId = (idle || busy).id || (idle || busy).agent_id;
  console.log(`Agent für Einzelabfragen: ${agentId}`);
  const agentApi = require(path.join(ROOT, "agent-api"));
  const retention = require(path.join(ROOT, "retention"));
  const which = opt("only", "all");
  if (which === "all" || which === "legacy") {
    console.log("--- Stand main (vorher) ---");
    await explainOne(db, "Poll-Aufräumen (1 Anweisung)", LEGACY.pollCleanup, [agentId, grace]);
    await explainOne(db, "Zustellen", LEGACY.deliver, [agentId, true]);
    await explainOne(db, "expireStaleCommands (global)", LEGACY.expireStale, [grace]);
    await explainOne(db, "Befehlsverlauf je Agent", LEGACY.history, [agentId]);
    await explainOne(db, "AGGREGATE_HOURLY", retention.AGGREGATE_HOURLY, []);
  }
  if ((which === "all" || which === "new") && agentApi.POLL_EXPIRE_SQL) {
    console.log("--- Stand Branch (nachher) ---");
    for (const [i, sql] of agentApi.POLL_EXPIRE_SQL.entries()) {
      await explainOne(db, `Poll-Aufräumen ${i + 1}/${agentApi.POLL_EXPIRE_SQL.length}`, sql, /\$2/.test(sql) ? [agentId, grace] : [agentId]);
    }
    await explainOne(db, "Zustellen", LEGACY.deliver, [agentId, true]);
    await explainOne(db, "expireStaleCommands (global)", LEGACY.expireStale, [grace]);
    await explainOne(db, "Befehlsverlauf je Agent", LEGACY.history, [agentId]);
    for (const st of retention.statements()) {
      if (!/aggregieren|rmm_device_metrics$|rmm_inventory_uploads|rmm_commands/.test(st.table)) continue;
      await explainOne(db, st.table.slice(0, 34), st.sql, []);
    }
  }
  await db.end();
}

// --- serve ---------------------------------------------------------------------------------------
async function serve() {
  const express = require("express");
  let poolOpts = {};
  try { poolOpts = require(path.join(ROOT, "lib", "db-pool")).poolOptions(process.env); } catch { /* Stand main: pg-Standard */ }
  const db = pool(poolOpts);
  console.log(`Pool: max=${db.options.max} connectionTimeoutMillis=${db.options.connectionTimeoutMillis || 0}`);
  const agentApi = require(path.join(ROOT, "agent-api"));
  const app = express();
  // Wie server.js: Audit landet wirklich in audit_log, damit die Flut messbar ist.
  const logAudit = async (d, e) => {
    await d.query(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, result, device_id, agent_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [e.customerId || null, e.entityType, e.entityName || "", e.action, e.detail || "", e.actor || "", e.result || "ok",
       Number.isInteger(e.deviceId) ? e.deviceId : null, Number.isInteger(e.agentId) ? e.agentId : null]);
  };
  agentApi.register(app, {
    pool: db, express,
    deviceMatch: require(path.join(ROOT, "device-match")),
    logAudit,
    syncSuggestions: require(path.join(ROOT, "sync-suggestions")),
    commandState: require(path.join(ROOT, "command-state")),
    metrics: { inc() {}, observeRequest() {} },
    agentFileInfo: () => null,
  });
  // Nur im Lasttest: Befehl einreihen wie der Check-Lauf (source 'check') und den Agenten wecken.
  app.post("/__load/enqueue", express.json(), async (req, res) => {
    const ids = req.body.agentIds || [];
    const { rows } = await db.query(
      `INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at, source)
       SELECT customer_id, id, 'RUN_SCRIPT', '{"versionId": 1}', 'Check: Last', now() + interval '15 minutes', 'check'
         FROM rmm_agents WHERE id = ANY($1::int[]) RETURNING agent_id`, [ids]);
    const bus = require(path.join(ROOT, "lib", "command-bus"));
    rows.forEach((r) => bus.notifyAgent(r.agent_id));
    res.json({ queued: rows.length });
  });
  const port = Number(opt("port", "3900"));
  const server = app.listen(port, "0.0.0.0", () => console.log(`Agent-API lauscht auf ${port}`));
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 0;
}

// --- drive ---------------------------------------------------------------------------------------
async function drive() {
  const url = new URL(opt("url", "http://127.0.0.1:3900"));
  const n = Number(opt("agents", "3000"));
  const seconds = Number(opt("seconds", "120"));
  const wait = Number(opt("wait", "25"));
  const db = pool({ max: 2 });
  const agents = (await db.query(`SELECT id, hostname FROM rmm_agents WHERE hostname LIKE 'LAST-PC-%' ORDER BY id LIMIT $1`, [n])).rows
    .map((a) => ({ id: a.id, token: "emha_load" + a.hostname.slice(8) }));
  const before = await dbCounters(db);
  const keepAlive = new http.Agent({ keepAlive: true, maxSockets: Infinity });
  const lat = { poll: [], pollImmediate: [], heartbeat: [], metrics: [], result: [] };
  const status = {};
  let delivered = 0;
  let stop = false;
  const tEnd = Date.now() + seconds * 1000;

  function request(method, p, token, body) {
    return new Promise((resolve) => {
      const data = body ? JSON.stringify(body) : null;
      const t0 = process.hrtime.bigint();
      const req = http.request({
        host: url.hostname, port: url.port, path: p, method, agent: keepAlive,
        headers: { authorization: `Bearer ${token}`, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) },
      }, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          const ms = Number(process.hrtime.bigint() - t0) / 1e6;
          status[`${method} ${p.split("?")[0].replace(/[0-9a-f-]{36}/, ":id")} ${res.statusCode}`] = (status[`${method} ${p.split("?")[0].replace(/[0-9a-f-]{36}/, ":id")} ${res.statusCode}`] || 0) + 1;
          let json = null;
          try { json = JSON.parse(buf); } catch { /* leer */ }
          resolve({ code: res.statusCode, ms, json });
        });
      });
      req.on("error", (err) => {
        status[`ERR ${err.code || err.message}`] = (status[`ERR ${err.code || err.message}`] || 0) + 1;
        resolve({ code: 0, ms: Number(process.hrtime.bigint() - t0) / 1e6, json: null });
      });
      if (data) req.write(data);
      req.end();
    });
  }
  // Nie über das Ende hinaus schlafen — sonst zöge sich der Lauf um die längste Pause hin.
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Math.min(ms, tEnd - Date.now()))));

  async function pollLoop(a) {
    while (!stop && Date.now() < tEnd) {
      const r = await request("GET", `/api/agent/v1/commands?wait=${wait}`, a.token);
      if (r.code !== 200) { await sleep(5000); continue; }
      const cmds = (r.json && r.json.commands) || [];
      if (cmds.length) {
        // Sofort beantwortet: die ganze Zeit ist Serverzeit.
        lat.pollImmediate.push(r.ms);
        for (const c of cmds) {
          delivered++;
          const rr = await request("POST", `/api/agent/v1/commands/${c.id}/result`, a.token,
            { resultId: nodeCrypto.randomUUID(), status: Math.random() < 0.9 ? "success" : "failed", exitCode: 0, output: "ok" });
          lat.result.push(rr.ms);
        }
      } else if (wait > 0 && r.ms >= wait * 1000) {
        // Leerer Long-Poll: gemessen wird, was über die Wartezeit hinaus dazukommt.
        lat.poll.push(r.ms - wait * 1000);
      } else {
        lat.pollImmediate.push(r.ms);
      }
    }
  }
  async function heartbeatLoop(a, offset) {
    await sleep(offset);
    while (!stop && Date.now() < tEnd) {
      const r = await request("POST", "/api/agent/v1/heartbeat", a.token, { agentVersion: "2.6.0", state: "ok" });
      lat.heartbeat.push(r.ms);
      await sleep(60000);
    }
  }
  async function metricsLoop(a, offset) {
    await sleep(offset);
    while (!stop && Date.now() < tEnd) {
      const r = await request("POST", "/api/agent/v1/metrics", a.token, {
        cpuPercent: Math.random() * 100, memPercent: Math.random() * 100, memTotalGb: 16,
        disks: [{ drive: "C:", freeGb: Math.random() * 200, totalGb: 237 }, { drive: "D:", freeGb: 500, totalGb: 931 }],
        uptimeSeconds: 86400, loggedOnUser: "KUNDE\\max", pendingReboot: false, defenderOk: true, firewallOk: true, bitlocker: "On",
      });
      lat.metrics.push(r.ms);
      await sleep(300000);
    }
  }
  // Prüfskripte: je Gerät alle 15 min → 3,3 Befehle pro Sekunde bei 3.000 Geräten.
  async function injector() {
    const perSecond = (n / 900);
    let carry = 0;
    while (!stop && Date.now() < tEnd) {
      carry += perSecond;
      const k = Math.floor(carry);
      carry -= k;
      if (k > 0) {
        const ids = Array.from({ length: k }, () => agents[Math.floor(Math.random() * agents.length)].id);
        await request("POST", "/__load/enqueue", "x", { agentIds: ids });
      }
      await sleep(1000);
    }
  }

  console.log(`Treibe ${agents.length} Agenten für ${seconds} s (Long-Poll wait=${wait}) …`);
  const tasks = [];
  const stagger = Math.max(1, wait) * 1000;
  agents.forEach((a, i) => {
    tasks.push(sleep((i / agents.length) * stagger).then(() => pollLoop(a)));
    tasks.push(heartbeatLoop(a, (i / agents.length) * 60000));
    tasks.push(metricsLoop(a, (i / agents.length) * Math.min(300000, seconds * 1000)));
  });
  tasks.push(injector());
  const timer = setTimeout(() => { stop = true; }, seconds * 1000 + (wait + 5) * 1000);
  await Promise.all(tasks);
  clearTimeout(timer);
  const after = await dbCounters(db);
  console.log(`Long-Poll leer, Zuschlag über ${wait} s: ${fmt(lat.poll)}`);
  console.log(`Abruf mit Befehl (inkl. Warten):   ${fmt(lat.pollImmediate)}`);
  console.log(`Ergebnis melden:                   ${fmt(lat.result)}`);
  console.log(`Heartbeat:                         ${fmt(lat.heartbeat)}`);
  console.log(`Messwerte:                         ${fmt(lat.metrics)}`);
  console.log(`Befehle zugestellt: ${delivered}`);
  const secs = (after.at - before.at) / 1000;
  for (const k of ["metrics", "audit", "commands"]) {
    console.log(`Einfügungen ${k}: ${after[k] - before[k]} in ${secs.toFixed(0)} s = ${((after[k] - before[k]) / secs).toFixed(1)}/s`);
  }
  console.log(`rmm_commands: seq_scan +${after.seqScan - before.seqScan}, seq_tup_read +${after.seqTup - before.seqTup}, idx_scan +${after.idxScan - before.idxScan}`);
  console.log(`DB: Transaktionen +${after.xact - before.xact} (${((after.xact - before.xact) / secs).toFixed(0)}/s), Blöcke gelesen +${after.blks - before.blks}`);
  console.log("Antworten:", JSON.stringify(status));
  await db.end();
  process.exit(0);
}

async function dbCounters(db) {
  const q = async (sql) => Number((await db.query(sql)).rows[0].n);
  const t = (await db.query(`SELECT seq_scan, seq_tup_read, COALESCE(idx_scan, 0) AS idx_scan FROM pg_stat_user_tables WHERE relname = 'rmm_commands'`)).rows[0];
  const d = (await db.query(`SELECT xact_commit + xact_rollback AS x, blks_read + blks_hit AS b FROM pg_stat_database WHERE datname = current_database()`)).rows[0];
  return {
    at: Date.now(),
    metrics: await q(`SELECT COALESCE(max(n_tup_ins), 0) AS n FROM pg_stat_user_tables WHERE relname = 'rmm_device_metrics'`),
    audit: await q(`SELECT COALESCE(max(n_tup_ins), 0) AS n FROM pg_stat_user_tables WHERE relname = 'audit_log'`),
    commands: await q(`SELECT COALESCE(max(n_tup_ins), 0) AS n FROM pg_stat_user_tables WHERE relname = 'rmm_commands'`),
    seqScan: Number(t.seq_scan), seqTup: Number(t.seq_tup_read), idxScan: Number(t.idx_scan),
    xact: Number(d.x), blks: Number(d.b),
  };
}

// --- burst ---------------------------------------------------------------------------------------
// Größte Einfügerate der Messwerte: --workers parallele Absender, reihum über alle Agenten (je
// Agent bleibt das unter der Stundengrenze von 30), --seconds lang.
async function burst() {
  const url = new URL(opt("url", "http://127.0.0.1:3900"));
  const seconds = Number(opt("seconds", "20"));
  const workers = Number(opt("workers", "100"));
  const db = pool({ max: 2 });
  const agents = (await db.query(`SELECT hostname FROM rmm_agents WHERE hostname LIKE 'LAST-PC-%' ORDER BY id`)).rows
    .map((a) => "emha_load" + a.hostname.slice(8));
  const before = await dbCounters(db);
  const keepAlive = new http.Agent({ keepAlive: true, maxSockets: Infinity });
  const lat = [];
  const codes = {};
  let next = 0;
  const tEnd = Date.now() + seconds * 1000;
  const body = JSON.stringify({ cpuPercent: 12.5, memPercent: 40, memTotalGb: 16, disks: [{ drive: "C:", freeGb: 80, totalGb: 237 }] });
  const post = (token) => new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = http.request({ host: url.hostname, port: url.port, path: "/api/agent/v1/metrics", method: "POST", agent: keepAlive,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      res.resume();
      res.on("end", () => { codes[res.statusCode] = (codes[res.statusCode] || 0) + 1; lat.push(Number(process.hrtime.bigint() - t0) / 1e6); resolve(); });
    });
    req.on("error", () => { codes.err = (codes.err || 0) + 1; resolve(); });
    req.end(body);
  });
  await Promise.all(Array.from({ length: workers }, async () => {
    while (Date.now() < tEnd) await post(agents[next++ % agents.length]);
  }));
  const after = await dbCounters(db);
  const secs = (after.at - before.at) / 1000;
  console.log(`Messwerte-Burst (${workers} parallel, ${secs.toFixed(0)} s): ${fmt(lat)}`);
  console.log(`eingefügt: ${after.metrics - before.metrics} = ${((after.metrics - before.metrics) / secs).toFixed(0)}/s; Antworten ${JSON.stringify(codes)}`);
  await db.end();
  process.exit(0);
}

// --- size ----------------------------------------------------------------------------------------
async function size() {
  const db = pool();
  const n = Number(opt("agents", "3000"));
  const { rows } = await db.query(`
    SELECT c.relname AS t, pg_total_relation_size(c.oid) AS bytes, c.reltuples::bigint AS rows_est
      FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relkind = 'r'
       AND c.relname IN ('rmm_device_metrics','rmm_device_metrics_hourly','rmm_device_metrics_daily','rmm_commands','rmm_inventory_uploads','audit_log')
     ORDER BY 2 DESC`);
  // Zeilen pro Tag bei n Agenten: Messwerte 5-min-Takt, ein Prüfskript alle 15 min, Inventar täglich.
  const perDay = { rmm_device_metrics: n * 288, rmm_device_metrics_hourly: n * 24, rmm_device_metrics_daily: n, rmm_commands: n * 96, rmm_inventory_uploads: n };
  for (const r of rows) {
    const cnt = Number((await db.query(`SELECT count(*) AS n FROM ${r.t}`)).rows[0].n);
    const per = cnt ? Number(r.bytes) / cnt : 0;
    const day = perDay[r.t] ? `${((per * perDay[r.t]) / 1048576).toFixed(0)} MB/Tag` : "";
    console.log(`${r.t.padEnd(28)} ${String(cnt).padStart(9)} Zeilen ${(Number(r.bytes) / 1048576).toFixed(0).padStart(6)} MB  ${per.toFixed(0).padStart(6)} B/Zeile  ${day}`);
  }
  await db.end();
}

const run = { migrate, seed, explain, serve, drive, burst, size }[cmd];
if (!run) {
  console.error(`Unbekannt: ${cmd}`);
  process.exit(2);
}
run().catch((err) => {
  console.error(err);
  process.exit(1);
});
