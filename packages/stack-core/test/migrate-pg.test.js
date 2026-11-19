// migrate.js, Postgres-Teil. Braucht eine echte Datenbank: läuft in scripts/ci.sh im doku-Image
// (pg aus /app/node_modules, TEST_DB=1, PGHOST/PGUSER/PGPASSWORD als Superuser) und legt je Lauf
// eine Wegwerf-Datenbank an. Ohne TEST_DB=1 oder ohne pg überspringt sich die Datei (z. B. im
// nackten node:24-alpine der modulübergreifenden Tests).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { migratePostgres, TABLE, quiet } = require("../migrate");

let pg = null;
// eslint-disable-next-line n/no-missing-require -- pg kommt aus dem doku-Image (scripts/ci.sh)
try { pg = require("pg"); } catch { /* ohne pg: übersprungen */ }
const skip = process.env.TEST_DB !== "1" || !pg ? "braucht TEST_DB=1 und pg (scripts/ci.sh, doku-Image)" : false;

const NAME = `stackcore_mig_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
let pool;

before(async () => {
  if (skip) return;
  const admin = new pg.Pool({ database: "postgres" });
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  pool = new pg.Pool({ database: NAME, max: 4 });
});
after(async () => {
  if (skip) return;
  await pool.end();
  const admin = new pg.Pool({ database: "postgres" });
  await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin.end();
});

function tmpDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migpg-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const run = (dir, opts = {}) => migratePostgres(pool, { dir, log: quiet, ...opts });
const exists = async (t) => (await pool.query("SELECT to_regclass($1) AS r", [t])).rows[0].r !== null;

test("SQL + async JS in Reihenfolge, je einmal, mit Prüfsumme", { skip }, async () => {
  const dir = tmpDir({
    "202611190800_a.sql": "CREATE TABLE pa (v TEXT); CREATE INDEX pa_v ON pa (v);",
    "202611190900_b.js": "module.exports = { async up(c, ctx) { await c.query('INSERT INTO pa (v) VALUES ($1)', [ctx.wert]); } };",
  });
  assert.deepEqual(await run(dir, { ctx: { wert: "x" } }), ["202611190800_a.sql", "202611190900_b.js"]);
  assert.deepEqual(await run(dir), []);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pa")).rows[0].n, 1);
  const { rows } = await pool.query(`SELECT name, checksum, applied_at FROM ${TABLE} ORDER BY name`);
  assert.equal(rows.length, 2);
  assert.match(rows[0].checksum, /^[0-9a-f]{64}$/);
});

test("Fehler: Transaktion zurückgerollt, kein Eintrag; geänderte Datei bricht ab", { skip }, async () => {
  const dir = tmpDir({
    "202611191000_c.sql": "CREATE TABLE pc (v TEXT);",
    "202611191100_kaputt.sql": "CREATE TABLE phalb (v TEXT); SELECT * FROM gibt_es_nicht;",
  });
  await assert.rejects(run(dir), /202611191100_kaputt\.sql fehlgeschlagen/);
  assert.ok(await exists("pc"));
  assert.ok(!(await exists("phalb")));
  fs.writeFileSync(path.join(dir, "202611191000_c.sql"), "CREATE TABLE pc (v TEXT, w TEXT);");
  await assert.rejects(run(dir), /verändert/);
});

test("zwei gleichzeitige Starts: Advisory-Lock, jede Migration genau einmal", { skip }, async () => {
  const dir = tmpDir({
    "202611191200_slow.sql": "SELECT pg_sleep(0.5); CREATE TABLE pslow (v TEXT);",
    "202611191300_zaehler.sql": "CREATE TABLE IF NOT EXISTS pz (n INT); INSERT INTO pz VALUES (1);",
  });
  const [a, b] = await Promise.all([run(dir), run(dir)]);
  assert.equal(a.length + b.length, 2, "insgesamt zwei Anwendungen, nicht vier");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pz")).rows[0].n, 1);
});
