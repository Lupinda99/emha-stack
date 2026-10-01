// trashed-customer-guard.js — Datensätze eines Kunden im Papierkorb sind auch per ID nicht mehr
// erreichbar (offener Audit-Punkt, entschieden 2026-09-25).
//
// Anlass: die Listen blendeten Papierkorb-Kunden längst aus (alive-customer.js), aber wer eine ID
// kannte (Lesezeichen, Verlauf, alter Deep-Link), las `GET /api/racks/12` oder schrieb per
// `PATCH /api/access-credentials/40` weiter an einem Kunden, der gelöscht ist. Jede der gut hundert
// ID-Routen einzeln abzusichern hieße, eine davon zu vergessen — deshalb EINE Middleware vor allen
// Routen: sie leitet aus dem Pfad die Tabelle und die ID ab, sucht den Kunden dazu und antwortet 404,
// wenn er im Papierkorb liegt.
//
// Ausnahmen sind nur die Wege, die einen Papierkorb-Kunden gerade behandeln sollen: endgültig
// löschen und wiederherstellen.
"use strict";

// Pfadsegment → SQL, das zur ID die customer_id liefert. Nur feste Texte, nie aus der Anfrage.
const LOOKUPS = {
  customers: "SELECT id AS customer_id FROM customers WHERE id = $1",
  racks: "SELECT customer_id FROM racks WHERE id = $1",
  devices: "SELECT r.customer_id FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1",
  ports: "SELECT r.customer_id FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE p.id = $1",
  locations: "SELECT customer_id FROM locations WHERE id = $1",
  wlans: "SELECT l.customer_id FROM wlans w JOIN locations l ON l.id = w.location_id WHERE w.id = $1",
  documents: "SELECT customer_id FROM documents WHERE id = $1",
  assets: "SELECT customer_id FROM assets WHERE id = $1",
  "general-devices": "SELECT customer_id FROM general_devices WHERE id = $1",
  "access-credentials": "SELECT customer_id FROM access_credentials WHERE id = $1",
  licenses: "SELECT customer_id FROM licenses WHERE id = $1",
  users: "SELECT customer_id FROM it_users WHERE id = $1",
  "it-users": "SELECT customer_id FROM it_users WHERE id = $1",
  vlans: "SELECT customer_id FROM vlans WHERE id = $1",
  agents: "SELECT customer_id FROM rmm_agents WHERE id = $1",
  // Passwort-Historie (Migration 036): eine frühere Fassung gehört zum Kunden ihres Datensatzes.
  "secret-history": "SELECT customer_id FROM secret_history WHERE id = $1",
  // BitLocker/LAPS (Migration 030): das Geheimnis trägt seinen Kunden selbst.
  "device-secrets": "SELECT customer_id FROM rmm_device_secrets WHERE id = $1",
  // Härtung 2026-09-26: die übrigen kundengebundenen ID-Routen. Vorher fehlten sie hier, und z. B.
  // `GET /api/document-versions/7` oder `POST /api/commands/3/cancel` gingen an einem Kunden im
  // Papierkorb durch. trashed-customer-guard.test.js hält die Liste gegen alle Routendateien vollständig.
  tags: "SELECT customer_id FROM tags WHERE id = $1",
  "device-relations":
    "SELECT g.customer_id FROM device_relations r JOIN general_devices g ON g.id = r.general_device_id WHERE r.id = $1",
  relations: "SELECT customer_id FROM relations WHERE id = $1",
  connections:
    "SELECT r.customer_id FROM connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE c.id = $1",
  "document-versions": "SELECT d.customer_id FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = $1",
  "document-links": "SELECT d.customer_id FROM document_links l JOIN documents d ON d.id = l.document_id WHERE l.id = $1",
  "secret-rotation-flags": "SELECT customer_id FROM secret_rotation_flags WHERE id = $1",
  suggestions: "SELECT customer_id FROM rmm_sync_suggestions WHERE id = $1",
  "sync-rules": "SELECT customer_id FROM rmm_sync_field_rules WHERE id = $1",
  "enrollment-profiles": "SELECT customer_id FROM rmm_enrollment_profiles WHERE id = $1",
  "agent-reenrollments": "SELECT customer_id FROM rmm_agent_reenrollments WHERE id = $1",
  "inventory-uploads": "SELECT customer_id FROM rmm_inventory_uploads WHERE id = $1",
  alerts: "SELECT customer_id FROM rmm_alerts WHERE id = $1",
  "reboot-requests": "SELECT customer_id FROM rmm_reboot_requests WHERE id = $1",
};

// Dasselbe für Routen, deren ID eine UUID ist (Befehle, Dateiübertragungen, Terminal-Sitzungen).
const UUID_LOOKUPS = {
  commands: "SELECT customer_id FROM rmm_commands WHERE id = $1::uuid",
  transfers: "SELECT customer_id FROM rmm_file_transfers WHERE id = $1::uuid",
  terminal: "SELECT customer_id FROM rmm_terminal_sessions WHERE id = $1::uuid",
};

// ID-Routen, die bewusst NICHT über LOOKUPS laufen — mit Grund. Der Test gleicht LOOKUPS + diese
// Liste gegen jede `/api/<segment>/:param`-Route der App ab: eine neue kundengebundene Route ohne
// Eintrag hier oder oben wird rot.
const NOT_CUSTOMER_SCOPED = {
  trash: "Papierkorb-Einträge haben ihre eigene Prüfung (trash.js)",
  attachments: "prüft Datensatz, Kunde im Papierkorb und doku.secrets selbst (attachments-routes.js checkAttachmentAccess)",
  "document-templates": "global, ohne Kunde",
  "device-templates": "global, ohne Kunde",
  "asset-types": "global, ohne Kunde",
  scan: "löst den Token vom Geräte-Etikett selbst auf und schließt Kunden im Papierkorb in der Abfrage aus (lib/scan-routes.js)",
};

// Methode + Pfadrest nach /api/customers/:id, die für einen Papierkorb-Kunden erlaubt bleiben.
const CUSTOMER_ALLOW = [
  { method: "DELETE", rest: "" },
  { method: "POST", rest: "/restore" },
];

const PATH_RE = /^\/api\/([a-z-]+)\/(\d{1,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/.*)?$/;

// Reine Auswertung des Pfads, ohne Datenbank — für den Test.
function lookupFor(method, path) {
  // Express routet ohne Groß-/Kleinschreibung und mit Schrägstrich am Ende — dieselbe Sicht hier.
  const m = PATH_RE.exec(String(path || "").toLowerCase().replace(/\/+$/, ""));
  if (!m) return null;
  const [, segment, id, rest = ""] = m;
  const isUuid = id.includes("-");
  const sql = isUuid ? UUID_LOOKUPS[segment] : LOOKUPS[segment];
  if (!sql) return null;
  if (segment === "customers" && CUSTOMER_ALLOW.some((a) => a.method === method && a.rest === rest)) return null;
  return { sql, id: isUuid ? id : Number(id) };
}

function trashedCustomerGuard(getPool) {
  return async (req, res, next) => {
    const hit = lookupFor(req.method, req.path);
    if (!hit) return next();
    try {
      const { rows } = await getPool().query(
        `SELECT c.deleted_at IS NOT NULL AS trashed FROM customers c WHERE c.id = (${hit.sql})`,
        [hit.id]
      );
      if (rows.length > 0 && rows[0].trashed) {
        return res.status(404).json({ error: "Nicht gefunden — der Kunde liegt im Papierkorb." });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { trashedCustomerGuard, lookupFor, LOOKUPS, UUID_LOOKUPS, NOT_CUSTOMER_SCOPED };
