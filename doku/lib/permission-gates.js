// Rechte-Sperren, die nicht an jeder Route einzeln stehen, sondern einmal vor allen Routen
// (server.js, direkt hinter dem Papierkorb-Kundenschutz).
//
// Bisher war die `doku.delete`-Sperre eine einzelne Pfad-Regex in server.js. Sie deckte zwölf
// Datensatzpfade ab, aber nicht Verbindungen, Verknüpfungen, Dokument-Links, Tags, Sync-Regeln und
// die Gerätezusammenführung (Tiefen-Audit 2026-09-25, Befund 17). Wem das Recht fehlte, der konnte
// darüber trotzdem Daten entfernen. Jetzt steht hier eine ausdrückliche Liste, und
// permission-gates.test.js prüft, dass jede `app.delete`-Route der App entweder darin steht oder
// mit Begründung in der Ausnahmeliste des Tests.
//
// Dasselbe für `doku.export` (Befund 16): bisher prüfte nur der Gesamt-ZIP das Recht. Notfallblatt
// (auch mit Passwörtern), Netzwerkplan als SVG/PDF, Asset-CSV und Dokument-Export waren ohne das
// Recht erreichbar.
"use strict";

// Pfade, deren DELETE das Recht „Einträge in den Papierkorb legen" braucht. Jeweils ohne /api/ und
// ohne abschließenden Schrägstrich, `\d+` für die Kennung.
const DELETE_GATED = [
  /^racks\/\d+$/,
  /^devices\/\d+$/,
  /^general-devices\/\d+$/,
  /^access-credentials\/\d+$/,
  /^licenses\/\d+$/,
  /^users\/\d+$/,
  /^vlans\/\d+$/,
  /^documents\/\d+$/,
  /^assets\/\d+$/,
  /^locations\/\d+$/,
  /^wlans\/\d+$/,
  /^attachments\/\d+$/,
  // Neu (Befund 17):
  /^connections\/\d+$/,
  /^relations\/\d+$/,
  /^document-links\/\d+$/,
  /^device-relations\/\d+$/,
  /^tags\/\d+$/,
  /^sync-rules\/\d+$/,
  /^device-templates\/\d+$/,
];

// Nicht-DELETE-Anfragen, die trotzdem Datensätze entfernen. Die Gerätezusammenführung legt die
// zusammengeführten Zeilen in den Papierkorb, braucht also dasselbe Recht wie ein Löschen.
const DELETE_GATED_OTHER = [
  { method: "POST", pattern: /^customers\/\d+\/general-devices\/merge$/ },
];

// GET-Pfade, die Daten als Datei aus der App herausgeben und deshalb `doku.export` brauchen.
const EXPORT_GATED = [
  /^customers\/\d+\/export-all$/,
  /^customers\/\d+\/notfallblatt$/,
  /^customers\/\d+\/network-plan\/export\.(svg|pdf)$/,
  /^customers\/\d+\/assets\/export\.csv$/,
  /^documents\/\d+\/export\.(md|pdf)$/,
];

function apiPath(reqPath) {
  const p = String(reqPath || "").toLowerCase().replace(/\/+$/, "");
  return p.startsWith("/api/") ? p.slice(5) : null;
}

function needsDeletePermission(method, reqPath) {
  const p = apiPath(reqPath);
  if (p === null) return false;
  const m = String(method || "").toUpperCase();
  if (m === "DELETE") return DELETE_GATED.some((re) => re.test(p));
  return DELETE_GATED_OTHER.some((g) => g.method === m && g.pattern.test(p));
}

function needsExportPermission(method, reqPath) {
  const m = String(method || "").toUpperCase();
  if (m !== "GET" && m !== "HEAD") return false;
  const p = apiPath(reqPath);
  return p !== null && EXPORT_GATED.some((re) => re.test(p));
}

// Express-Middleware. `requirePermission(req, res, name)` antwortet selbst mit 403 und schreibt
// den Verlauf (server.js); hier wird nur entschieden, welches Recht gebraucht wird.
function permissionGates(requirePermission) {
  return (req, res, next) => {
    if (needsDeletePermission(req.method, req.path) && !requirePermission(req, res, "doku.delete")) return;
    if (needsExportPermission(req.method, req.path) && !requirePermission(req, res, "doku.export")) return;
    next();
  };
}

module.exports = {
  DELETE_GATED,
  DELETE_GATED_OTHER,
  EXPORT_GATED,
  needsDeletePermission,
  needsExportPermission,
  permissionGates,
};
