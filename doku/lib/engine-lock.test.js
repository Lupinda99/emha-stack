// lib/engine-lock.js (Welle 4, Nachprüfung): Auswertung eines Ergebnisses unter derselben Sperre wie
// der Takt — Transaktion, pg_advisory_xact_lock mit dem Takt-Schlüssel, Rollback bei Fehler, Client
// immer zurück. Ohne Datenbank (Attrappe); der echte Wettlauf steht in av-db/backup-db.test.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { withXactLock } = require("./engine-lock");

function fakePool({ failOn = null } = {}) {
  const log = [];
  let released = 0;
  const client = {
    async query(sql, params) {
      log.push(params ? `${sql} ${JSON.stringify(params)}` : sql);
      if (failOn && sql.includes(failOn)) throw new Error(`kaputt: ${failOn}`);
      return { rows: [] };
    },
    release() { released += 1; },
  };
  return { log, client, released: () => released, async connect() { return client; } };
}

test("Transaktion mit pg_advisory_xact_lock(LOCK) vor der Arbeit, danach COMMIT und Freigabe", async () => {
  const pool = fakePool();
  const r = await withXactLock(pool, 7773, async (c) => {
    assert.equal(c, pool.client, "die Arbeit läuft auf dem gesperrten Client");
    await c.query("SELECT arbeit");
    return 42;
  });
  assert.equal(r, 42);
  assert.deepEqual(pool.log, ["BEGIN", "SELECT pg_advisory_xact_lock($1) [7773]", "SELECT arbeit", "COMMIT"]);
  assert.equal(pool.released(), 1);
});

test("Fehler in der Arbeit: ROLLBACK (gibt die Sperre frei), Fehler geht weiter, Client zurück", async () => {
  const pool = fakePool({ failOn: "arbeit" });
  await assert.rejects(withXactLock(pool, 7763, (c) => c.query("SELECT arbeit")), /kaputt/);
  assert.deepEqual(pool.log, ["BEGIN", "SELECT pg_advisory_xact_lock($1) [7763]", "SELECT arbeit", "ROLLBACK"]);
  assert.equal(pool.released(), 1);
});

test("Ein einzelner Client (Takt hält die Sperre schon): Arbeit direkt, ohne zweite Transaktion", async () => {
  const pool = fakePool();
  const r = await withXactLock(pool.client, 7773, async (c) => { await c.query("SELECT arbeit"); return "ok"; });
  assert.equal(r, "ok");
  assert.deepEqual(pool.log, ["SELECT arbeit"]);
});

test("Beide Engines werten eingehende Ergebnisse unter ihrer Takt-Sperre aus (kein ungesperrter Weg)", () => {
  const fs = require("fs");
  const path = require("path");
  for (const file of ["av-engine.js", "backup-engine.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", "rmm", file), "utf8");
    const ingest = src.slice(src.indexOf("async function ingestIfOwn"), src.indexOf("\n}\n", src.indexOf("async function ingestIfOwn")));
    assert.match(ingest, /evaluateLocked\(db, agent/, `${file}: ingestIfOwn bewertet unter der Sperre`);
    assert.doesNotMatch(ingest, /await evaluateAgent\(/, `${file}: kein ungesperrter Aufruf in ingestIfOwn`);
    assert.match(src, /withXactLock\(pool, LOCK,/, `${file}: dieselbe LOCK-Konstante wie der Takt`);
    assert.match(src, /ON CONFLICT DO NOTHING RETURNING id/, `${file}: Anlegen scheitert nicht am Eindeutigkeitsindex`);
  }
  const routes = fs.readFileSync(path.join(__dirname, "..", "rmm", "backup-routes.js"), "utf8");
  assert.doesNotMatch(routes, /engine\.evaluateAgent\(pool/, "backup-routes: Neubewertung nach Änderung ebenfalls gesperrt");
  const mig = fs.readFileSync(path.join(__dirname, "..", "migrations", "055_rmm_alert_engine_unique.sql"), "utf8");
  assert.match(mig, /CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_engine_open_unique\s+ON rmm_alerts \(kind, ticket_external_id\)/);
});
