// CSV für Import und Export der Kundenliste.
//
// Import: das Trennzeichen wird aus der Kopfzeile erkannt (Semikolon, Komma, Tabulator), ein BOM
// am Dateianfang wird verworfen, Spalten werden über die Kopfzeile zugeordnet — die Reihenfolge
// ist also egal, und deutsche wie englische Überschriften funktionieren.
// Export: BOM + Semikolon, weil Excel eine UTF-8-CSV sonst als Latin-1 in einer Spalte anzeigt.
"use strict";

const DELIMITERS = [";", ",", "\t"];

// Spaltenüberschrift → Feld. Der Schlüssel ist die Überschrift ohne alles, was kein Buchstabe und
// keine Ziffer ist, in Kleinbuchstaben ("USt-ID" → "ustid").
const HEADER_MAP = {
  nummer: "number", kundennummer: "number", nr: "number", number: "number",
  name: "name", kunde: "name", firma: "name", firmenname: "name",
  kurzname: "shortName", kürzel: "shortName", kuerzel: "shortName", shortname: "shortName",
  status: "status",
  branche: "industry", industry: "industry",
  website: "website", webseite: "website", homepage: "website", url: "website",
  email: "email", emailadresse: "email", mail: "email", epost: "email",
  telefon: "phone", tel: "phone", phone: "phone", telefonnummer: "phone",
  straße: "street", strasse: "street", street: "street", adresse: "street", anschrift: "street",
  plz: "zip", postleitzahl: "zip", zip: "zip",
  ort: "city", stadt: "city", city: "city",
  land: "country", country: "country",
  ustid: "vatId", ustidnr: "vatId", umsatzsteuerid: "vatId", vatid: "vatId",
  tags: "tags", schlagworte: "tags", etiketten: "tags",
  notizen: "notes", notiz: "notes", bemerkung: "notes", bemerkungen: "notes", notes: "notes",
};

const EXPORT_COLUMNS = [
  ["Nummer", (c) => c.number],
  ["Name", (c) => c.name],
  ["Kurzname", (c) => c.shortName],
  ["Status", (c) => c.status],
  ["Branche", (c) => c.industry],
  ["Website", (c) => c.website],
  ["E-Mail", (c) => c.email],
  ["Telefon", (c) => c.phone],
  ["Straße", (c) => c.street],
  ["PLZ", (c) => c.zip],
  ["Ort", (c) => c.city],
  ["Land", (c) => c.country],
  ["USt-ID", (c) => c.vatId],
  ["Tags", (c) => (c.tags || []).join(", ")],
  ["Notizen", (c) => c.notes],
];

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function headerKey(raw) {
  return String(raw || "").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
}

// Zusatzfelder (lib/fields.js) hängen als eigene Spalten an, nach ihrer Bezeichnung benannt. Der
// Marker "custom:<key>" unterscheidet sie beim Import von den festen Spalten, ohne dass ihr
// Feldschlüssel mit einer künftigen festen Spalte kollidieren könnte.
function buildHeaderMap(fieldDefs) {
  const map = { ...HEADER_MAP };
  for (const f of fieldDefs || []) {
    const hk = headerKey(f.label);
    if (hk && !map[hk]) map[hk] = `custom:${f.key}`;
  }
  return map;
}

function exportColumns(fieldDefs) {
  return EXPORT_COLUMNS.concat(
    (fieldDefs || []).map((f) => [f.label, (c) => formatCustomValue(f, c.customFields && c.customFields[f.key])])
  );
}

function formatCustomValue(def, value) {
  if (value == null || value === "") return "";
  if (def.type === "bool") return value === true || value === "true" || value === 1 ? "Ja" : "Nein";
  return String(value);
}

// Trennzeichen der Kopfzeile: das häufigste der drei Kandidaten außerhalb von Anführungszeichen.
function detectDelimiter(firstLine) {
  let best = ";";
  let bestCount = -1;
  for (const d of DELIMITERS) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === d) count++;
    }
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return bestCount > 0 ? best : ";";
}

// Zeilenweiser Parser mit Anführungszeichen ("" ist ein Anführungszeichen im Feld) und
// eingebetteten Zeilenumbrüchen.
function parseRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === delimiter) { row.push(field); field = ""; continue; }
    if (ch === "\r") continue;
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

// { error } oder { value: { delimiter, columns, rows: [{ name, … , _line, customFields? }] } }
// `fieldDefs` (optional): aktuelle Zusatzfeld-Definitionen, deren Bezeichnung als zusätzliche Spalte
// erkannt wird (buildHeaderMap). Ohne Angabe verhält sich der Parser wie zuvor (nur feste Spalten).
function parseCustomerCsv(text, fieldDefs) {
  const clean = stripBom(String(text == null ? "" : text));
  if (!clean.trim()) return { error: "Die Datei ist leer" };
  const firstLine = clean.split(/\r?\n/, 1)[0] || "";
  const delimiter = detectDelimiter(firstLine);
  const rows = parseRows(clean, delimiter);
  if (!rows.length) return { error: "Die Datei ist leer" };
  const headerMap = buildHeaderMap(fieldDefs);
  const header = rows[0].map(headerKey);
  const columns = header.map((h) => headerMap[h] || null);
  if (!columns.includes("name")) return { error: 'Spalte "Name" fehlt in der Kopfzeile' };
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const record = { _line: i + 1 };
    for (let c = 0; c < columns.length; c++) {
      const key = columns[c];
      if (!key) continue;
      const value = rows[i][c] == null ? "" : String(rows[i][c]).trim();
      if (value === "") continue;
      if (key.startsWith("custom:")) {
        record.customFields = record.customFields || {};
        record.customFields[key.slice(7)] = value;
      } else {
        record[key] = value;
      }
    }
    out.push(record);
  }
  return { value: { delimiter, columns: columns.filter(Boolean), rows: out } };
}

// Schutz gegen CSV-Formelinjektion (wie tickets/lib/report.js): ein Name oder eine Notiz, die mit
// = + - @ oder Tab beginnt, würde Excel sonst als Formel ausführen. Reine Zahlen und Telefonnummern
// („+49 731 123-45") bleiben unberührt, sonst bekäme jeder Import-Rundlauf ein Apostroph davor.
function csvCell(value) {
  let s = value == null ? "" : String(value);
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s()/.,-]+$/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// BOM voran, Semikolon als Trenner, CRLF als Zeilenende — so öffnet Excel die Datei richtig.
// `fieldDefs` (optional): hängt je aktiver Zusatzfeld-Definition eine weitere Spalte an.
function customersToCsv(customers, fieldDefs) {
  const cols = exportColumns(fieldDefs);
  const lines = [cols.map(([label]) => csvCell(label)).join(";")];
  for (const c of customers) {
    lines.push(cols.map(([, get]) => csvCell(get(c))).join(";"));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function csvTemplate(fieldDefs) {
  const cols = exportColumns(fieldDefs);
  const sample = ["", "Musterbau GmbH", "Musterbau", "aktiv", "Handwerk", "https://musterbau.example", "it@musterbau.example", "0731 1234560", "Industriestraße 4", "89073", "Ulm", "DE", "", "Wartungsvertrag, Bau", "Beispielzeile — darf gelöscht werden"]
    .concat((fieldDefs || []).map(() => ""));
  return "﻿" + cols.map(([label]) => csvCell(label)).join(";") + "\r\n" + sample.map(csvCell).join(";") + "\r\n";
}

module.exports = {
  parseCustomerCsv, customersToCsv, csvTemplate, detectDelimiter, parseRows, stripBom, headerKey,
  HEADER_MAP, EXPORT_COLUMNS, buildHeaderMap, exportColumns, formatCustomValue, csvCell,
};
