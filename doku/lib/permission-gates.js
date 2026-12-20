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
// ohne abschließenden Schrägstrich, `[^/]+` für die Kennung (siehe apiPath).
const DELETE_GATED = [
  /^racks\/[^/]+$/,
  /^rack-rooms\/[^/]+$/,
  /^devices\/[^/]+$/,
  /^general-devices\/[^/]+$/,
  /^access-credentials\/[^/]+$/,
  /^licenses\/[^/]+$/,
  /^users\/[^/]+$/,
  /^vlans\/[^/]+$/,
  /^documents\/[^/]+$/,
  /^assets\/[^/]+$/,
  /^locations\/[^/]+$/,
  /^wlans\/[^/]+$/,
  /^attachments\/[^/]+$/,
  // Neu (Befund 17):
  /^connections\/[^/]+$/,
  /^relations\/[^/]+$/,
  /^document-links\/[^/]+$/,
  /^device-relations\/[^/]+$/,
  /^tags\/[^/]+$/,
  /^sync-rules\/[^/]+$/,
  /^device-templates\/[^/]+$/,
];

// Nicht-DELETE-Anfragen, die trotzdem Datensätze entfernen. Die Gerätezusammenführung legt die
// zusammengeführten Zeilen in den Papierkorb, braucht also dasselbe Recht wie ein Löschen.
const DELETE_GATED_OTHER = [
  { method: "POST", pattern: /^customers\/[^/]+\/general-devices\/merge$/ },
];

// GET-Pfade, die Daten als Datei aus der App herausgeben und deshalb `doku.export` brauchen.
const EXPORT_GATED = [
  /^customers\/[^/]+\/export-all$/,
  /^customers\/[^/]+\/notfallblatt$/,
  /^customers\/[^/]+\/network-plan\/export\.(svg|pdf)$/,
  /^customers\/[^/]+\/assets\/export\.csv$/,
  /^documents\/[^/]+\/export\.(md|pdf)$/,
];

// Express prüft Routen gegen den kodierten Pfad, dekodiert aber `:id` — `/api/racks/%31` trifft
// also die Route für Schrank 1. Deshalb hier genauso je Segment dekodieren (Review 2026-09-26),
// und an Kennungsstellen jeden Wert sperren (`[^/]+`), nicht nur Ziffern: ein doppelt kodierter
// Wert (`%2531` → `%31`) ist dann ebenfalls gesperrt. Nicht dekodierbar → BAD_PATH (400).
const BAD_PATH = Symbol("bad-path");
function apiPath(reqPath) {
  let decoded;
  try {
    const segs = String(reqPath || "").split("/").map((seg) => decodeURIComponent(seg));
    // Ein kodierter Schrägstrich (%2F) in einem Segment ist nie eine gültige Kennung.
    if (segs.some((seg) => seg.includes("/"))) return BAD_PATH;
    decoded = segs.join("/");
  } catch {
    return BAD_PATH;
  }
  const p = decoded.toLowerCase().replace(/\/+$/, "");
  return p.startsWith("/api/") ? p.slice(5) : null;
}

function needsDeletePermission(method, reqPath) {
  const p = apiPath(reqPath);
  if (p === null) return false;
  if (p === BAD_PATH) return true;
  const m = String(method || "").toUpperCase();
  if (m === "DELETE") return DELETE_GATED.some((re) => re.test(p));
  return DELETE_GATED_OTHER.some((g) => g.method === m && g.pattern.test(p));
}

function needsExportPermission(method, reqPath) {
  const m = String(method || "").toUpperCase();
  if (m !== "GET" && m !== "HEAD") return false;
  const p = apiPath(reqPath);
  if (p === BAD_PATH) return true;
  return p !== null && EXPORT_GATED.some((re) => re.test(p));
}

// Express-Middleware. `requirePermission(req, res, name)` antwortet selbst mit 403 und schreibt
// den Verlauf (server.js); hier wird nur entschieden, welches Recht gebraucht wird.
function permissionGates(requirePermission) {
  return (req, res, next) => {
    if (String(req.path || "").startsWith("/api/") && apiPath(req.path) === BAD_PATH) {
      return res.status(400).json({ error: "Ungültige Adresse." });
    }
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
