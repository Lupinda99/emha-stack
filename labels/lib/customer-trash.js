"use strict";

// Papierkorb des Kundenstamms (Variante B, 2026-09-22): ein Datensatz trägt den Kunden als Freitext
// plus additiv `customerCentralId`. Liegt dieser Kunde im zentralen Papierkorb, verschwindet der
// Datensatz aus Listen und Hintergrundjobs, und ein Direktaufruf per Kennung antwortet 404
// „Kunde im Papierkorb" -- dieselbe Regel wie tickets/status (tickets/lib/visibility.js).
//
// Die Kennungen kommen aus lib/customers-proxy.js (trashedIds(), 60 s Cache). Ist der Kundenstamm
// nicht erreichbar, ist die Menge leer: dann wird nichts ausgeblendet, statt alles. Datensätze ohne
// customerCentralId (Freitext) sind nie betroffen.

const TRASH_MESSAGE = "Kunde im Papierkorb";

function isTrashed(record, trashed) {
  const id = record && record.customerCentralId;
  return Boolean(id && trashed && trashed.has(String(id)));
}

function withoutTrashed(records, trashed) {
  if (!Array.isArray(records)) return [];
  if (!trashed || trashed.size === 0) return records;
  return records.filter((r) => !isTrashed(r, trashed));
}

module.exports = { TRASH_MESSAGE, isTrashed, withoutTrashed };
