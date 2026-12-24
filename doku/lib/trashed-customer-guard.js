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
  "rack-rooms": "SELECT customer_id FROM rack_rooms WHERE id = $1",
  // Gerät tauschen (2026-12-24, rack-swap-routes.js).
  "device-swaps": "SELECT customer_id FROM device_swaps WHERE id = $1",
  // Schrank vor Ort prüfen (2026-12-24, rack-check-routes.js).
  "rack-checks": "SELECT customer_id FROM rack_checks WHERE id = $1",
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

// Kundenkreis (Rechte je Kunde, Paket P1, 2026-12-07): dieselbe Auflösung „Pfad → Kunde" für die
// Routen unter /api/rmm/<ding>/:id, die vorher in KEINER Tabelle standen (Spec 1.3: das Pfadmuster
// griff nur auf das erste Segment). Schlüssel = Pfadsegmente nach /api/ bis vor die ID. Damit
// schließt der Papierkorb-Riegel nebenbei diese Lücke, und der Kundenkreis-Riegel (lib/scope-map.js)
// nutzt genau dieselbe Tabelle.
const RMM_LOOKUPS = {
  "rmm/customers": "SELECT id AS customer_id FROM customers WHERE id = $1",
  "rmm/agents": "SELECT customer_id FROM rmm_agents WHERE id = $1",
  "rmm/alerts": "SELECT customer_id FROM rmm_alerts WHERE id = $1",
  "rmm/incidents": "SELECT customer_id FROM rmm_incidents WHERE id = $1",
  // customer_id NULL = kundenübergreifender Job/Lauf: für Beschränkte unbekannt (kein GLOBAL_OK).
  "rmm/jobs": "SELECT customer_id FROM rmm_jobs WHERE id = $1",
  "rmm/job-runs": "SELECT customer_id FROM rmm_job_runs WHERE id = $1",
  "rmm/holds": "SELECT customer_id FROM rmm_holds WHERE id = $1",
  "rmm/checks": "SELECT customer_id FROM rmm_checks WHERE id = $1",
  "rmm/automation/rules": "SELECT customer_id FROM rmm_automation_rules WHERE id = $1",
  "rmm/maintenance": "SELECT customer_id FROM rmm_maintenance WHERE id = $1",
  "rmm/groups": "SELECT customer_id FROM rmm_device_groups WHERE id = $1",
  "rmm/notification-rules": "SELECT customer_id FROM rmm_notification_rules WHERE id = $1",
  "rmm/scripts": "SELECT customer_id FROM rmm_scripts WHERE id = $1",
  "rmm/backups/jobs": "SELECT a.customer_id FROM rmm_backup_jobs j JOIN rmm_agents a ON a.id = j.agent_id WHERE j.id = $1",
  "rmm/av/agents": "SELECT customer_id FROM rmm_agents WHERE id = $1",
  "rmm/health-score/agents": "SELECT customer_id FROM rmm_agents WHERE id = $1",
  "rmm/health-score/customers": "SELECT id AS customer_id FROM customers WHERE id = $1",
  "m365/suggestions": "SELECT customer_id FROM m365_suggestions WHERE id = $1",
  // Papierkorb-Einträge (record_trash): nur für den Kundenkreis; der Papierkorb-Riegel lässt sie aus
  // (NOT_CUSTOMER_SCOPED.trash, trash.js prüft selbst).
  trash: "SELECT customer_id FROM record_trash WHERE id = $1",
};

// Zeilen, deren customer_id NULL sein darf und dann „für alle Kunden" heißt (globale Checks,
// Gerätegruppen, Benachrichtigungsregeln, Automatik-Regeln, Skripte): für den Kundenkreis GLOBAL
// (lesen ja, ändern nur Unbeschränkte, Spec 4.2).
const GLOBAL_OK = new Set(["rmm/checks", "rmm/groups", "rmm/notification-rules", "rmm/automation/rules", "rmm/scripts"]);

// Pfade, deren :id NICHT die Tabelle des ersten Segments meint: unter /api/devices/:id/… sind
// incident, wake, metrics und snmp Allgemeine Geräte (general_devices), keine Schrankgeräte.
// Vorher fragte der Papierkorb-Riegel dort die falsche Tabelle.
const SUBPATH_LOOKUPS = [
  { re: /^\/api\/devices\/(\d{1,9})\/(incident|wake|metrics|snmp)$/, key: "general-devices", sql: "SELECT customer_id FROM general_devices WHERE id = $1" },
];

const NUM_RE = /^\d{1,9}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Gemeinsame, reine Auflösung Pfad → { key, sql, id, rest } (ohne Datenbank). Der kürzeste passende
// Schlüssel gewinnt: /api/rmm/customers/5/grundschutz/agents/7 → rmm/customers, ID 5.
function refFor(path) {
  const p = String(path || "").toLowerCase().replace(/\/+$/, "");
  for (const s of SUBPATH_LOOKUPS) {
    const m = s.re.exec(p);
    if (m) return { key: s.key, sql: s.sql, id: Number(m[1]), rest: `/${m[2]}`, globalOk: false };
  }
  if (!p.startsWith("/api/")) return null;
  const segs = p.slice(5).split("/");
  for (let i = 1; i < Math.min(segs.length, 4); i += 1) {
    const key = segs.slice(0, i).join("/");
    const raw = segs[i];
    const rest = segs.length > i + 1 ? `/${segs.slice(i + 1).join("/")}` : "";
    if (NUM_RE.test(raw)) {
      const sql = LOOKUPS[key] || RMM_LOOKUPS[key];
      if (sql) return { key, sql, id: Number(raw), rest, globalOk: GLOBAL_OK.has(key) };
    } else if (UUID_RE.test(raw) && UUID_LOOKUPS[key]) {
      return { key, sql: UUID_LOOKUPS[key], id: raw, rest, globalOk: false };
    }
  }
  return null;
}

// Kunde zu einer Auflösung: { found: false } = Datensatz unbekannt; { found: true, customerId }
// (customerId null = Zeile ohne Kunden).
async function customerOfRef(pool, ref) {
  const { rows } = await pool.query(ref.sql, [ref.id]);
  if (!rows.length) return { found: false, customerId: null };
  return { found: true, customerId: rows[0].customer_id == null ? null : Number(rows[0].customer_id) };
}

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

// Reine Auswertung des Pfads, ohne Datenbank — für den Test. Express routet ohne Groß-/
// Kleinschreibung und mit Schrägstrich am Ende — dieselbe Sicht in refFor().
function lookupFor(method, path) {
  const ref = refFor(path);
  if (!ref || NOT_CUSTOMER_SCOPED[ref.key]) return null;
  if (ref.key === "customers" && CUSTOMER_ALLOW.some((a) => a.method === method && a.rest === ref.rest)) return null;
  return { sql: ref.sql, id: ref.id };
}

// scopeOf(req) (optional, Review W1 Nr. 6): Kundenkreis der Anfrage. Liegt der Kunde im Papierkorb
// UND außerhalb des Kreises, kommt dieselbe 404 wie für eine fremde/unbekannte ID beim Riegel
// („Nicht gefunden") — sonst verriete der Papierkorb-Hinweis, dass die fremde ID existiert.
function trashedCustomerGuard(getPool, { scopeOf = null } = {}) {
  return async (req, res, next) => {
    const hit = lookupFor(req.method, req.path);
    if (!hit) return next();
    try {
      const { rows } = await getPool().query(
        `SELECT c.id, c.deleted_at IS NOT NULL AS trashed FROM customers c WHERE c.id = (${hit.sql})`,
        [hit.id]
      );
      if (rows.length > 0 && rows[0].trashed) {
        if (scopeOf) {
          const sc = await scopeOf(req);
          if (sc && !sc.has(rows[0].id)) return res.status(404).json({ error: "Nicht gefunden" });
        }
        return res.status(404).json({ error: "Nicht gefunden — der Kunde liegt im Papierkorb." });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  trashedCustomerGuard, lookupFor, refFor, customerOfRef,
  LOOKUPS, UUID_LOOKUPS, RMM_LOOKUPS, GLOBAL_OK, SUBPATH_LOOKUPS, NOT_CUSTOMER_SCOPED,
};
