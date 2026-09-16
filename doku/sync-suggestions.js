// Doku-Vorschläge aus Agent-Daten (Masterplan Kap. 54/55/122).
//
// Rein und ohne Datenbank — dieselbe Vergleichsregel, die der Import-Dialog benutzt
// (device-match.diffFields), nur dass das Ergebnis persistiert wird statt zu verfallen. Was hier
// NICHT passiert: irgendetwas in die Dokumentation schreiben. Das entscheidet ein Mensch am Gerät.
const dm = require("./device-match");

function s(v) {
  return String(v ?? "").trim();
}

// Collector-Vollinventar → Feldobjekt in Doku-Begriffen. Es werden ausschließlich Felder aus
// IMPORT_FIELDS befüllt — damit ist strukturell ausgeschlossen, dass je passwort, username oder
// location_id vorgeschlagen werden, egal was im Inventar steht.
function candidateFromInventory(payload) {
  const srv = (payload && payload.server) || {};
  const facts = [srv.manufacturer, srv.model].map(s).filter(Boolean).join(" ");
  return {
    name: s(srv.hostname),
    ip_adresse: s((srv.ipAddresses || [])[0]),
    mac_adresse: s((srv.macAddresses || [])[0]).toUpperCase(),
    os: s(srv.os),
    geraetetyp: s(srv.deviceType),
    bemerkungen: facts,
    machine_guid: s(srv.machineGuid),
    smbios_uuid: s(srv.smbiosUuid),
    serial: s(srv.serialNumber),
    ad_object_guid: s(srv.adObjectGuid),
  };
}

// Liefert die Vorschläge, die aus candidate gegenüber der dokumentierten Zeile row entstehen.
// kind: fill (Doku-Feld leer), conflict (beide belegt, verschieden), append (Bemerkungen ergänzen).
function buildSuggestions(candidate, row) {
  const safe = {};
  for (const f of dm.IMPORT_FIELD_NAMES) safe[f] = candidate[f];
  const { fills, appends, conflicts } = dm.diffFields(safe, row);
  return [
    ...fills.map((x) => ({ field_name: x.field, documented_value: "", detected_value: x.value, kind: "fill" })),
    ...conflicts.map((x) => ({ field_name: x.field, documented_value: x.oldValue, detected_value: x.newValue, kind: "conflict" })),
    ...appends.map((x) => ({ field_name: x.field, documented_value: s(row[x.field]), detected_value: x.value, kind: "append" })),
  ];
}

// Der Wert, der bei "Übernehmen" ins Feld geschrieben wird. Bemerkungen werden ergänzt, nicht
// ersetzt — dieselbe Regel wie im Import.
function valueToWrite(suggestion) {
  if (suggestion.kind === "append" && suggestion.documented_value) {
    return `${suggestion.documented_value} · ${suggestion.detected_value}`;
  }
  return suggestion.detected_value;
}

module.exports = { candidateFromInventory, buildSuggestions, valueToWrite };
