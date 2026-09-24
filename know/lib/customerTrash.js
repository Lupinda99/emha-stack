"use strict";
// Papierkorb des Kundenstamms in know (Variante B, 2026-09-22): know hat keine eigene
// Kundentabelle, ein Eintrag trägt den Kunden nur als Text + `customer_central_id`. Liegt dieser
// Kunde im zentralen Papierkorb, verschwindet der Eintrag überall -- Liste, Suche, Tags-Zähler,
// Assistent, Prüf-Listen, Export, Console-Suche/Attention -- und ein Direktaufruf (Detail, PDF,
// Freigabe-Link) antwortet 404 „Kunde im Papierkorb", dieselbe Regel wie in tickets/status
// (tickets/lib/visibility.js).
//
// Die Menge der Kennungen kommt aus lib/customersProxy.js (trashedIds(), 60 s Cache). Ist der
// Kundenstamm nicht erreichbar, ist sie leer: dann wird nichts ausgeblendet, statt alles.
//
// Einträge ohne central_id (Freitext-Kunde, intern, alle) sind nie betroffen -- ein Name allein
// reicht nicht, um einen Kunden sicher zuzuordnen.
const TRASH_MESSAGE = "Kunde im Papierkorb";

// WHERE-Fragment „Kunde dieser Zeile ist nicht im Papierkorb". `paramOffset` ist die Nummer des
// nächsten freien Platzhalters, `column` optional mit Tabellen-Alias ("e.customer_central_id").
function trashFilterClause(trashed, paramOffset, column = "customer_central_id") {
  const ids = trashed ? [...trashed] : [];
  if (ids.length === 0) return { sql: "TRUE", params: [] };
  return {
    sql: `(${column} IS NULL OR NOT (${column} = ANY($${paramOffset}::text[])))`,
    params: [ids],
  };
}

function isTrashedRow(row, trashed) {
  const id = row && row.customer_central_id;
  return Boolean(id && trashed && trashed.has(String(id)));
}

// Für Stellen, die schon eine Zeilenliste in der Hand haben (z. B. nach einem JOIN).
function withoutTrashed(rows, trashed) {
  if (!trashed || trashed.size === 0) return rows;
  return rows.filter((r) => !isTrashedRow(r, trashed));
}

// Inaktive und zusammengeführte Kunden in Listen (2026-09-24). `dir` kommt aus
// customersProxy.directory(): Zeilen eines Kunden mit Status „inaktiv“ fallen wie der Papierkorb aus der
// Liste (hiddenIds() in die WHERE-Klausel oben statt der reinen Papierkorb-Menge), außer der
// Nutzer blendet sie ein (?inactive=1). presentRow() zeigt den AKTUELLEN Namen des Endkunden
// (nach Umbenennen oder Zusammenführen) und setzt `customer_inactive` für das Wort „inaktiv“.
function hiddenIds(trashed, dir, includeInactive) {
  if (includeInactive || !dir || !dir.inactive || dir.inactive.size === 0) return trashed;
  return new Set([...(trashed || []), ...dir.inactive]);
}

function presentRow(row, dir, nameKey = "customer") {
  const id = row && row.customer_central_id;
  const hit = id && dir && dir.names && dir.names.get(String(id));
  if (!hit) return row;
  return { ...row, customer_central_id: hit.id, [nameKey]: hit.name || row[nameKey], customer_inactive: dir.inactive.has(String(id)) };
}

module.exports = { TRASH_MESSAGE, trashFilterClause, isTrashedRow, withoutTrashed, hiddenIds, presentRow };
