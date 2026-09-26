// Einstellungen des Postgres-Pools (Tiefe-Audit A8, P0-1, Bug 18).
//
// Vorher: pg-Standard, also höchstens 10 Verbindungen, unbegrenztes Warten auf eine freie und kein
// pool.on("error"). Bei 3.000 Agenten (Heartbeat 50/s, Long-Poll 120/s, dazu Oberfläche und
// Check-Lauf) reichen 10 knapp; schlimmer war das Warten ohne Grenze: ist der Pool erschöpft,
// hängen Anfragen, statt schnell mit einem Fehler zu antworten. Und ohne Fehler-Handler beendet
// eine im Leerlauf abgebrochene Verbindung (Postgres-Neustart, Netzwerk) den ganzen Prozess.
//
// PGPOOL_MAX: höchstens so viele Verbindungen (Standard 20, erlaubt 2–100). Postgres hat
//   max_connections 100 für ALLE Dienste des Stacks (Authentik, tickets, …) — nicht beliebig hoch.
// PGPOOL_CONNECT_TIMEOUT_MS: so lange wartet eine Anfrage auf eine freie Verbindung
//   (Standard 10 s, erlaubt 1–60 s).
function int(value, def, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
}

function poolOptions(env = process.env) {
  return {
    max: int(env.PGPOOL_MAX, 20, 2, 100),
    connectionTimeoutMillis: int(env.PGPOOL_CONNECT_TIMEOUT_MS, 10000, 1000, 60000),
    idleTimeoutMillis: 30000,
  };
}

// Eine Verbindung, die im Leerlauf stirbt, meldet pg als "error" am Pool. Ohne Handler ist das
// ein unbehandeltes Ereignis und beendet den Prozess; mit Handler verwirft pg die Verbindung und
// baut beim nächsten Bedarf eine neue auf.
function attachErrorLog(pool, log = console.error) {
  pool.on("error", (err) => log("Postgres-Pool: Verbindung im Leerlauf verloren:", err && err.message));
  return pool;
}

module.exports = { poolOptions, attachErrorLog };
