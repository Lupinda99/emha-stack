// profile.emha.app — self-service contact info (Straße/PLZ/Ort/Telefon) that Authentik itself
// doesn't store. Name/E-Mail stay Authentik's own fields (read-only here, sourced from the
// forward_auth headers) — this service only ever owns the columns Authentik doesn't have.
//
// Die Routen liegen in lib/app.js (createApp), damit sie ohne echten Postgres testbar sind.
// Diese Datei baut nur den Pool, legt das Schema an und lauscht — und das ausschliesslich, wenn
// sie direkt gestartet wird (require aus einem Test hat keine Nebenwirkung).
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const { createApp } = require("./lib/app");

const PORT = 3000;

async function initDb(pool) {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);
}

function start() {
  const pool = new Pool({
    host: process.env.PGHOST || "postgresql",
    user: process.env.PGUSER || "profile",
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE || "profile",
  });
  const app = createApp({ pool });

  // Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
  // catch a rejected promise inside an async route handler, so one bad query would otherwise take
  // the whole process down for every request, not just the one that triggered it.
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });

  initDb(pool)
    .then(() => {
      app.listen(PORT, () => console.log(`profile listening on ${PORT}`));
    })
    .catch((err) => {
      console.error("initDb failed", err);
      process.exit(1);
    });
}

if (require.main === module) start();

module.exports = { createApp, initDb, start };
