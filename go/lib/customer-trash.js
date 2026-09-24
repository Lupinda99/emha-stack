// Papierkorb des Kundenstamms in go (Variante B, 2026-09-22). go hat keine Kundentabelle; Kampagnen,
// Links, Pixel, Bilder, Dateien, Websites und Mailings tragen den Kunden als `customer_central_id`
// (+ Freitextname). Liegt dieser Kunde im zentralen Papierkorb, gilt dieselbe Regel wie in
// tickets/status (tickets/lib/visibility.js):
//   - in keiner Liste, keiner Kennzahl/Statistik, keiner Console-Suche mehr,
//   - Direktaufruf per Kennung: 404 „Kunde im Papierkorb" (Hinweis statt Daten),
//   - öffentliche Pfade (Kurzlink, Pixel, Bild, Datei, Website-Beacon): 404, kein Treffer erfasst.
// Die Kennungen kommen aus lib/customers.js (trashedIds(): 60 s Cache, leer bei Ausfall — dann wird
// nichts ausgeblendet). Datensätze ohne central_id (Freitext) sind nie betroffen.
"use strict";

const TRASH_MESSAGE = "Kunde im Papierkorb";

const CARRIER_TABLES = { link: "links", pixel: "pixels", image: "images", file: "files", site: "sites" };

function idList(trashed) {
  return trashed ? [...trashed].map(String) : [];
}

// WHERE-Fragment „Kunde dieser Zeile ist nicht im Papierkorb" für eine Tabelle mit
// customer_central_id. `idx` ist der nächste freie Platzhalter. Ohne Papierkorb-Kunden: TRUE.
function trashClause(trashed, idx, column = "customer_central_id") {
  const ids = idList(trashed);
  if (ids.length === 0) return { sql: "TRUE", params: [], next: idx };
  return { sql: `(${column} IS NULL OR NOT (${column} = ANY($${idx}::text[])))`, params: [ids], next: idx + 1 };
}

// Dasselbe für Treffer (`hits`): ein Treffer gehört über carrier_type/carrier_id zu einem Träger,
// der Träger zum Kunden. Bare Spaltennamen, damit es auch im JOIN conversions/hits eindeutig bleibt.
function hitsTrashClause(trashed, idx) {
  const ids = idList(trashed);
  if (ids.length === 0) return { sql: "TRUE", params: [], next: idx };
  const union = Object.entries(CARRIER_TABLES)
    .map(([type, table]) => `SELECT '${type}'::text, id FROM ${table} WHERE customer_central_id = ANY($${idx}::text[])`)
    .join(" UNION ALL ");
  return { sql: `(carrier_type::text, carrier_id) NOT IN (${union})`, params: [ids], next: idx + 1 };
}

function isTrashed(row, trashed) {
  const id = row && row.customer_central_id;
  return Boolean(id && trashed && trashed.has(String(id)));
}

function withoutTrashed(rows, trashed) {
  if (!Array.isArray(rows)) return [];
  if (!trashed || trashed.size === 0) return rows;
  return rows.filter((r) => !isTrashed(r, trashed));
}

// Für Detail-Routen: true = weiter; false = 404 „Kunde im Papierkorb" ist schon gesendet.
function guardRow(row, trashed, res) {
  if (!isTrashed(row, trashed)) return true;
  res.status(404).json({ error: TRASH_MESSAGE });
  return false;
}

// Inaktive und zusammengeführte Kunden in Listen (2026-09-24). `dir` kommt aus
// sharedCustomersProxy().directory(): Zeilen eines Kunden mit Status „inaktiv“ fallen wie der Papierkorb aus der
// Liste (hiddenIds() in die WHERE-Klausel oben statt der reinen Papierkorb-Menge), außer der
// Nutzer blendet sie ein (?inactive=1). presentRow() zeigt den AKTUELLEN Namen des Endkunden
// (nach Umbenennen oder Zusammenführen) und setzt `customer_inactive` für das Wort „inaktiv“.
function hiddenIds(trashed, dir, includeInactive) {
  if (includeInactive || !dir || !dir.inactive || dir.inactive.size === 0) return trashed;
  return new Set([...(trashed || []), ...dir.inactive]);
}

function presentRow(row, dir, nameKey = "customer_name") {
  const id = row && row.customer_central_id;
  const hit = id && dir && dir.names && dir.names.get(String(id));
  if (!hit) return row;
  return { ...row, customer_central_id: hit.id, [nameKey]: hit.name || row[nameKey], customer_inactive: dir.inactive.has(String(id)) };
}

module.exports = { TRASH_MESSAGE, CARRIER_TABLES, trashClause, hitsTrashClause, isTrashed, withoutTrashed, guardRow, hiddenIds, presentRow };
