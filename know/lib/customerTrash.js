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

module.exports = { TRASH_MESSAGE, trashFilterClause, isTrashedRow, withoutTrashed };
