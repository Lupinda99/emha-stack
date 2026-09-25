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
};

// Methode + Pfadrest nach /api/customers/:id, die für einen Papierkorb-Kunden erlaubt bleiben.
const CUSTOMER_ALLOW = [
  { method: "DELETE", rest: "" },
  { method: "POST", rest: "/restore" },
];

const PATH_RE = /^\/api\/([a-z-]+)\/(\d{1,9})(\/.*)?$/;

// Reine Auswertung des Pfads, ohne Datenbank — für den Test.
function lookupFor(method, path) {
  // Express routet ohne Groß-/Kleinschreibung und mit Schrägstrich am Ende — dieselbe Sicht hier.
  const m = PATH_RE.exec(String(path || "").toLowerCase().replace(/\/+$/, ""));
  if (!m) return null;
  const [, segment, id, rest = ""] = m;
  const sql = LOOKUPS[segment];
  if (!sql) return null;
  if (segment === "customers" && CUSTOMER_ALLOW.some((a) => a.method === method && a.rest === rest)) return null;
  return { sql, id: Number(id) };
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

module.exports = { trashedCustomerGuard, lookupFor, LOOKUPS };
