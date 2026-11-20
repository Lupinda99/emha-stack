// Verlauf (audit_log) und daraus abgeleitete Ereignisse — aus server.js hierher gezogen, damit es
// sich testen lässt (server.js ruft am Dateiende initDb()/listen() auf und lässt sich nicht laden).
//
// Kept independent of the audited row (see schema: customer_id is ON DELETE SET NULL) so deleting
// a customer doesn't take its own history down with it — customer_name is captured at write time
// so the log still reads sensibly afterwards.
// Seit Migration 006 (Kap. 112) zusaetzlich: result (ok | denied | error), Geraet/Agent/Standort
// als reine Zahlen ohne Fremdschluessel (ueberleben das Loeschen, Kap. 113) und automatisch die
// Anfragekennung, Herkunft und Sitzung der laufenden Anfrage aus request-context.js. Die Tabelle
// ist fuer die App-Rolle append-only — UPDATE/DELETE wuerden hier mit "permission denied" enden.
// recordTable/recordId (Migration 045): welcher Datensatz gemeint ist — gesetzt vom
// Passwort-Einzelabruf, damit das Offboarding weiß, welche Kennwörter jemand gesehen hat.
//
// Transaktionen (Kunden-Starter, 2026-11-20): `db` darf ein pg-Client in einer offenen Transaktion
// sein — dann rollt der Verlaufseintrag mit zurück. Das Ereignis dagegen geht über den Pool hinaus
// und ließe sich nicht zurückholen; deshalb schreibt ein Aufrufer in einer Transaktion mit
// { emit: false }, sammelt die Einträge und ruft nach dem COMMIT flushAudits(entries).
"use strict";

const requestContext = require("../request-context");
const dokuEvents = require("./doku-events");

async function logAudit(db, { customerId, customerName, entityType, entityName, action, detail, actor,
  result, deviceId, agentId, locationId, recordTable, recordId }, { emit = true } = {}) {
  const ctx = requestContext.current();
  // Öffentliche API (lib/rmm-api.js viaApiMiddleware): jeder Eintrag dieser Anfrage nennt den Schlüssel.
  if (ctx.via) detail = [detail, ctx.via].filter(Boolean).join(" · ");
  await db.query(
    `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor,
                            request_id, session_id, source_ip, result, device_id, agent_id, location_id,
                            record_table, record_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [customerId || null, customerName || "", entityType, entityName || "", action, detail || "", actor || "unbekannt",
     ctx.requestId, ctx.sessionId, ctx.sourceIp, result || "ok",
     Number.isInteger(deviceId) ? deviceId : null, Number.isInteger(agentId) ? agentId : null,
     Number.isInteger(locationId) ? locationId : null,
     recordTable ? String(recordTable) : null, Number.isInteger(recordId) ? recordId : null]
  );
  // Ereignis-Rückgrat (2026-10-01): device.created, device.linked, credential.viewed entstehen aus
  // dem Verlauf — so erfasst jeder Weg (Formular, Import, Agent, Netzwerk-Scan) sie ohne eigene
  // Aufrufstelle. Über den Pool, nicht über die Transaktion des Aufrufers; nicht abgewartet.
  if (emit) emitFor({ customerId, entityType, entityName, action, actor, deviceId, recordTable, recordId });
}

function emitFor({ customerId, entityType, entityName, action, actor, deviceId, recordTable, recordId }) {
  dokuEvents.fromAudit({ customerId, entityType, entityName, action, actor, deviceId, recordTable, recordId });
}

// Die Ereignisse zu Einträgen, die mit { emit: false } in einer inzwischen bestätigten Transaktion
// geschrieben wurden. Nur nach COMMIT aufrufen — nach ROLLBACK die Einträge einfach verwerfen.
function flushAudits(entries) {
  for (const entry of entries || []) emitFor(entry);
}

module.exports = { logAudit, flushAudits };
