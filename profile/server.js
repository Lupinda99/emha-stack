require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// profile.emha.app — self-service contact info (Straße/PLZ/Ort/Telefon) that Authentik itself
// doesn't store. Name/E-Mail stay Authentik's own fields (read-only here, sourced from the
// forward_auth headers) — this service only ever owns the columns Authentik doesn't have.
//
// Die Routen liegen in lib/app.js (createApp), damit sie ohne echten Postgres testbar sind.
// Diese Datei baut nur den Pool, legt das Schema an und lauscht — und das ausschliesslich, wenn
// sie direkt gestartet wird (require aus einem Test hat keine Nebenwirkung).
// Dienst-Tokens (Paket service-auth 2026-10-01): eigene Identität für lib/service-auth.js.
require("@emha/stack-core/service-auth").configure({ app: "profile" });
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const { migratePostgres } = require("@emha/stack-core/migrate");
const { createApp } = require("./lib/app");
const { createSettingsClient } = require("./lib/settings-client");
const { syncWithDirectory } = require("./lib/directory-sync");

const PORT = 3000;
// T-P1 (Tiefe-Audit T2, Befund 5+7): alle 15 Minuten reicht -- kein Blueprint-Recht hängt daran
// (anders als doku's 5-Minuten-MeshCentral-Aufräumlauf), nur Anzeigename/E-Mail-Frische und wie
// schnell ein Offboarding beim Notfallkontakt/Vertretung ankommt.
const SYNC_INTERVAL_MS = 15 * 60 * 1000;

async function initDb(pool) {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);
  // schema.sql ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // profile/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  await migratePostgres(pool, { dir: path.join(__dirname, "migrations") });
}

// Verliert ein Leerlauf-Client die Verbindung (Postgres-Neustart, Netzabbruch), feuert der Pool 'error'.
// Ohne Handler beendet dieses Ereignis den ganzen Prozess. Protokollieren reicht: der Pool verwirft den
// kaputten Client und baut beim nächsten Query eine neue Verbindung auf.
function guardPool(pool) {
  pool.on("error", (err) => {
    console.error("profile: Postgres-Verbindung im Leerlauf verloren (wird beim nächsten Zugriff neu aufgebaut):", err && err.message);
  });
  return pool;
}

function start() {
  const pool = guardPool(new Pool({
    host: process.env.PGHOST || "postgresql",
    user: process.env.PGUSER || "profile",
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE || "profile",
  }));
  const app = createApp({ pool });
  const settingsClient = createSettingsClient();

  // Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
  // catch a rejected promise inside an async route handler, so one bad query would otherwise take
  // the whole process down for every request, not just the one that triggered it.
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });

  // Läuft einmal kurz nach dem Start und danach alle 15 Minuten; unref(), damit ein Test-Prozess
  // ohne Timer-Abbau beenden kann. Ein Fehler hier (settings nicht erreichbar) darf den Dienst
  // nicht stoppen -- siehe "null = unbekannt" in lib/directory-sync.js.
  function runSync() {
    syncWithDirectory(pool, settingsClient)
      .then((r) => {
        if (r.ok && (r.synced || r.cleared)) {
          console.log(`profile: Abgleich mit Authentik -- ${r.synced} Namen/E-Mail aktualisiert, ${r.cleared} Profil(e) beim Offboarding geleert`);
        }
      })
      .catch((err) => console.error("profile: Abgleich mit Authentik fehlgeschlagen", err));
  }

  initDb(pool)
    .then(() => {
      app.listen(PORT, () => console.log(`profile listening on ${PORT}`));
      runSync();
      setInterval(runSync, SYNC_INTERVAL_MS).unref();
    })
    .catch((err) => {
      console.error("initDb failed", err);
      process.exit(1);
    });
}

if (require.main === module) start();

module.exports = { createApp, initDb, start, syncWithDirectory, guardPool };
