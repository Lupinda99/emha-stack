// Zentrale Prüfung numerischer Pfad-Parameter (Bestandsaufnahme 2026-09-21, Befund "keine
// ID-Validierung"): jede Tabelle in doku hat einen SERIAL-Schlüssel, also ist eine ID genau dann
// gültig, wenn sie eine positive Ganzzahl im Postgres-INTEGER-Bereich ist. Alles andere ("abc",
// "1e3", "", "99999999999") lief bisher bis in die Abfrage und endete als 500 "invalid input
// syntax for type integer" — jetzt ist es ein 400 mit klarer Meldung, bevor irgendetwas die
// Datenbank sieht.
//
// Zwei Routen tragen unter ":id" eine UUID (rmm_commands.id): /api/commands/:id/cancel und die
// Agent-API /api/agent/v1/commands/:id/result. Beide prüfen ihr Format selbst und werden hier
// bewusst übersprungen; die Agent-API insgesamt bleibt unangetastet.
const MAX_PG_INTEGER = 2147483647;
// Skriptbibliothek: Slug-IDs (script-library-routes.js), keine Zahlen.
// Seit dem Agent-Ausbau auch die Dateiübertragungen (/api/transfers/:id, rmm_file_transfers.id).
const UUID_ID_PREFIXES = ["/api/commands/", "/api/agent/v1/", "/api/transfers/", "/api/rmm/script-library/"];

function isValidId(value) {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) return false;
  return Number(value) <= MAX_PG_INTEGER;
}

function skipsIdCheck(path) {
  return typeof path === "string" && UUID_ID_PREFIXES.some((p) => path.startsWith(p));
}

// Für app.param(["id", "uploadId", …], idParam) — Express ruft es einmal je Parameterwert auf.
function idParam(req, res, next, value) {
  if (skipsIdCheck(req.path) || isValidId(value)) return next();
  res.status(400).json({ error: "Ungültige ID" });
}

module.exports = { isValidId, skipsIdCheck, idParam, MAX_PG_INTEGER };
