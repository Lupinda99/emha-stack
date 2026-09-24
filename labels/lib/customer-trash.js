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

// Inaktive und zusammengeführte Kunden in Listen (2026-09-24). `dir` kommt aus
// customersProxy.directory(): Datensätze eines Kunden mit Status „inaktiv“ fallen wie der
// Papierkorb aus der Liste, außer der Nutzer blendet sie ein (?inactive=1); jeder Datensatz zeigt
// den AKTUELLEN Namen seines Endkunden (nach Umbenennen oder Zusammenführen) und trägt
// `customerInactive`, damit die Oberfläche das Wort „inaktiv“ daneben schreiben kann.
function hiddenIds(trashed, dir, includeInactive) {
  if (includeInactive || !dir || !dir.inactive || dir.inactive.size === 0) return trashed;
  return new Set([...(trashed || []), ...dir.inactive]);
}

function presentCustomer(record, dir, nameKey) {
  const id = record && record.customerCentralId;
  const hit = id && dir && dir.names && dir.names.get(String(id));
  if (!hit) return record;
  return { ...record, customerCentralId: hit.id, [nameKey]: hit.name || record[nameKey], customerInactive: dir.inactive.has(String(id)) };
}

function forList(records, trashed, dir, { includeInactive = false, nameKey = "customerName" } = {}) {
  return withoutTrashed(records, hiddenIds(trashed, dir, includeInactive)).map((r) => presentCustomer(r, dir, nameKey));
}

module.exports = { TRASH_MESSAGE, isTrashed, withoutTrashed, hiddenIds, presentCustomer, forList };
