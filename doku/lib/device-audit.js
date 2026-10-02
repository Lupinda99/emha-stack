"use strict";

// Der Verlauf eines Doku-Geräts aus audit_log – eine Stelle für die Geräteseite (Aktivitäten, GET
// /api/general-devices/:id/detail) und die Scan-Seite (GET /api/scan/:token).
//
// Zwei Teile, getrennt nach Recht (Nachbesserung Welle H, Hinweis 8):
//   Dokumentation  Änderungen an den Feldern des Geräts – beide Schreibweisen des Datensatztyps (Bearbeiten
//                  schreibt „general_device“, das Anlegen aus einem Agenten „general_devices“). Für jeden
//                  doku-Nutzer.
//   RMM            alles, was Befehle, Agenten, Alarme und Wartung mit device_id an das Gerät gehängt haben
//                  (Befehl angelegt, Alarm bestätigt, Fernsteuerung …). Nur mit rmm.view.
// Ohne rmm.view fehlt der device_id-Zweig ganz im SQL – die Zeilen werden nicht erst geladen und dann
// ausgeblendet. Unklares (kein ausdrückliches true) gilt als „ohne Recht“.
//
// Alles im SQL-Text ist fester Code; Kunde, Gerätename und -id kommen nur als Platzhalter $1–$3.

const DEFAULT_LIMIT = 50;
const DEFAULT_COLUMNS = "action, detail, actor, created_at";

const DOKU_WHERE = "(entity_type IN ('general_device', 'general_devices') AND entity_name = $2)";
const RMM_WHERE = "device_id = $3";

const withRmm = (rmm) => rmm === true;

function limitOf(limit) {
  const n = Number(limit);
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : DEFAULT_LIMIT;
}

// columns: feste Spaltenliste des Aufrufers (nie aus einer Anfrage).
function sql({ rmm, limit = DEFAULT_LIMIT, columns = DEFAULT_COLUMNS } = {}) {
  const where = withRmm(rmm) ? `(${DOKU_WHERE} OR ${RMM_WHERE})` : DOKU_WHERE;
  return `SELECT ${columns} FROM audit_log WHERE customer_id = $1 AND ${where} ORDER BY created_at DESC LIMIT ${limitOf(limit)}`;
}

// Postgres lehnt mehr Parameter ab, als der SQL-Text nennt – ohne Recht gibt es $3 nicht.
function params({ rmm, customerId, name, deviceId }) {
  return withRmm(rmm) ? [customerId, name, deviceId] : [customerId, name];
}

async function rows(db, { customerId, name, deviceId, rmm, limit, columns }) {
  return (await db.query(sql({ rmm, limit, columns }), params({ rmm, customerId, name, deviceId }))).rows;
}

module.exports = { sql, params, rows, DEFAULT_LIMIT };
