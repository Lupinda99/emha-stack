// Wegwerf-Datenbank für API-Tests (Masterplan Kap. 155.14, 156).
//
// Nur aktiv mit TEST_DB=1 und einer erreichbaren Postgres-Instanz (PGHOST/PGUSER/PGPASSWORD als
// Superuser, weil eine Datenbank angelegt wird). Ohne das werden die DB-Tests übersprungen, damit
// `node --test` überall läuft — auch im Container ohne Datenbank.
//
// Jede Testdatei bekommt ihre eigene Datenbank (Name aus PID + Zufall), alle Migrationen werden
// in Reihenfolge angewendet, am Ende wird sie gelöscht. Die Produktiv-DB wird nie berührt.
const fs = require("fs");
const path = require("path");

const enabled = process.env.TEST_DB === "1";

async function freshDb() {
  // Erst hier laden: ohne node_modules (nacktes node:20-alpine in ci.sh) soll die Datei trotzdem
  // ladbar sein und die Tests sauber überspringen statt an einem fehlenden Modul zu sterben.
  const { Pool } = require("pg");
  const name = `doku_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new Pool({ database: "postgres" });
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const pool = new Pool({ database: name });
  // Die App-Rolle "doku" existiert im Test-Cluster ggf. nicht — GRANT/REVOKE in Migrationen
  // dürfen deshalb nicht hart scheitern. Ein Superuser braucht die Rechte ohnehin nicht.
  await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN CREATE ROLE doku; END IF; END $$`);
  const dir = path.join(__dirname, "migrations");
  const files = fs.readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  for (const f of files) await pool.query(fs.readFileSync(path.join(dir, f), "utf8"));

  return {
    pool,
    async drop() {
      await pool.end();
      const a = new Pool({ database: "postgres" });
      await a.query(`DROP DATABASE IF EXISTS ${name}`);
      await a.end();
    },
  };
}

module.exports = { enabled, freshDb };
