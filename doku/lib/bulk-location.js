"use strict";
// „Standort zuweisen" für mehrere Geräte (Navigations-Umbau, Abschluss-Fixrunde 3 I1): eine leere
// oder fehlende Auswahl darf nie vorhandene Zuordnungen löschen. Entfernen geht nur ausdrücklich
// ({ clear: true }). Ablehnende Prüfung VOR dem Speichern (Bauregel 16) — rein, getestet.
function parseBulkLocationTarget(body) {
  const b = body || {};
  if (b.clear === true) return { clear: true };
  const v = b.location_id;
  if (v === undefined || v === null || String(v).trim() === "") {
    return { error: "Bitte einen Standort wählen (zum Entfernen „Standortzuordnung entfernen“)." };
  }
  if (!/^\d+$/.test(String(v).trim())) return { error: "Ungültiger Standort." };
  return { locationValue: String(v).trim() };
}

module.exports = { parseBulkLocationTarget };
