// Bulk-imports the user's existing filled Excel templates (the "neueVorlage...xlsx" style
// customer-IT-documentation spreadsheets) into doku's flat record types
// (general_devices/users/access_credentials/licenses; the old "Provider" template is an alias for
// access_credentials with kategorie='provider', see BULK_IMPORT_ALIASES in server.js).
// Zwei Wege (2026-09-29): parseBulkImport liest EINEN Datentyp (Blatt nach Name, sonst nach
// Überschriften), parseWorkbook die ganze Mappe auf einmal — jedes Blatt seinem Datentyp zugeordnet,
// dazu die Netzwerkangaben aus dem Kopf des Geräteblatts. Die Überschrift wird gesucht (die Vorlage
// hat sie in Zeile 2 bzw. 12), vorbereitete Vorlagezeilen ohne echten Wert fallen heraus.
// Alles läuft lokal im doku-Container: keine Zeile, kein Zellwert geht an einen externen Dienst.
// Same "admin reviews every row before anything is written" philosophy as import-scan.js.
const ExcelJS = require("exceljs");

// --- Zip-bomb guard, runs before ExcelJS ever touches the file ---
// An .xlsx is a ZIP archive; ExcelJS decompresses every entry into memory with no size limit of its
// own, so a small, deliberately crafted file (high-ratio DEFLATE) can exhaust the container's RAM
// long before multer's 5MB *compressed*-upload limit (in server.js) is anywhere near hit. Rather
// than add a zip-parsing dependency, this reads just the ZIP central directory — small, always
// uncompressed, standard format, holds every entry's compressed/uncompressed size — and rejects
// anything absurd up front. ZIP64 (needed only for files near/above 4GB) is deliberately treated as
// "reject" rather than "parse it too": no real .xlsx from Excel/LibreOffice/Google Sheets needs it,
// so seeing it here is itself a red flag, not a legitimate case to support.
const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const MAX_XLSX_UNCOMPRESSED_TOTAL = 50 * 1024 * 1024; // ExcelJS's in-memory Row/Cell object overhead per byte of raw XML is high — 50MB of source XML is already a very large real workbook
const MAX_XLSX_ENTRY_RATIO = 300; // uncompressed:compressed per entry — legitimate XML rarely exceeds ~30-50x
const MAX_XLSX_ENTRIES = 2000; // a real .xlsx has on the order of 10-20 internal parts regardless of sheet size

// Second layer of defense, checked after ExcelJS has parsed the workbook: the zip-level guard above
// bounds the raw decompressed byte count, but ExcelJS's per-cell object overhead means even ~50MB of
// legitimately-shaped XML can expand into a very large object graph if it encodes millions of tiny
// cells. Row/column/cell-value ceilings here catch that shape directly, independent of raw byte size.
const MAX_XLSX_ROWS = 10000;
const MAX_XLSX_COLS = 100;
const MAX_CELL_VALUE_LENGTH = 10000; // generous for real free-text remarks, bounded against a single pathological cell

// Marks an error as our own crafted, safe-to-show validation message (a fixed German string plus
// only numbers — row/column indices, configured limits — never a library-internal detail or the
// content of the file itself) so the route handler in server.js can show it directly instead of
// falling back to a generic message, while still keeping that fallback for any genuine ExcelJS
// parse-internal error that isn't one of these.
function limitError(msg) {
  const err = new Error(msg);
  err.userFacing = true;
  return err;
}

function findEocd(buffer) {
  const maxCommentLen = 65535;
  const searchStart = Math.max(0, buffer.length - 22 - maxCommentLen);
  for (let i = buffer.length - 22; i >= searchStart; i--) {
    if (buffer.length - i >= 4 && buffer.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function assertXlsxSafe(buffer) {
  const eocdOffset = findEocd(buffer);
  if (eocdOffset === -1) throw limitError("Keine gültige ZIP/XLSX-Struktur gefunden.");
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (cdOffset === 0xffffffff || totalEntries === 0xffff) {
    throw limitError("Nicht unterstütztes ZIP64-Format.");
  }
  if (totalEntries > MAX_XLSX_ENTRIES) {
    throw limitError("Datei enthält zu viele ZIP-Einträge.");
  }
  let offset = cdOffset;
  let totalUncompressed = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw limitError("Beschädigte ZIP-Struktur.");
    }
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw limitError("Nicht unterstütztes ZIP64-Format.");
    }
    if (compressedSize === 0 && uncompressedSize > 0) {
      throw limitError("Datei sieht nach einer Zip-Bombe aus (unplausibler Eintrag).");
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_XLSX_ENTRY_RATIO) {
      throw limitError("Datei sieht nach einer Zip-Bombe aus (verdächtiges Kompressionsverhältnis).");
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_XLSX_UNCOMPRESSED_TOTAL) {
      throw limitError("Datei ist entpackt zu groß.");
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
}

function normKey(h) {
  return String(h || "")
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]/g, "");
}

// Every key in FIELD_ALIASES must exactly match one of a RECORD_TYPE_REGISTRY entry's `fields`
// entries — this module has no DB/table knowledge of its own, it's handed the field list by the
// caller (server.js), which is the single source of truth for what those fields actually are.
const FIELD_ALIASES = {
  ip_adresse: ["ip", "ipadresse", "ipaddress"],
  name: ["name", "geraetename", "gerätename", "bezeichnung", "hostname"],
  geraetetyp: ["typ", "geraetetyp", "gerätetyp", "art", "kategorie"],
  standort: ["standort", "ort", "location", "raum", "standorthost"],
  username: ["benutzer", "benutzername", "username", "user", "login"],
  benutzer: ["benutzer", "benutzername", "username", "user", "login"],
  passwort: ["passwort", "password", "pw", "kennwort"],
  os: ["betriebssystem", "os", "system"],
  mac_adresse: ["mac", "macadresse", "macaddress"],
  bemerkungen: ["bemerkung", "bemerkungen", "notiz", "notizen", "kommentar", "sonstiges"],
  // Hardwarealter (Migration 073): „Anschaffungsdatum", „Kaufdatum" … — das Datum prüft der Import vor dem Speichern.
  anschaffungsdatum: ["anschaffungsdatum", "anschaffung", "angeschafft", "angeschafftam", "kaufdatum", "gekauftam", "beschafft", "purchasedate"],
  sonstiges: ["sonstiges", "sontiges", "bemerkung", "bemerkungen", "notiz", "notizen", "kommentar"],
  bemerkung: ["bemerkung", "bemerkungen", "notiz", "notizen", "kommentar", "sonstiges"],
  email: ["email", "emailadresse", "mail"],
  geraet: ["geraet", "gerät", "device"],
  kundennummer: ["kundennummer", "kundennr", "vertragsnummer", "kdnr"],
  // „Anbieter"/„Provider" stehen hier, weil die alte Provider-Vorlage seit Migration 021 nach
  // access_credentials importiert wird (Alias-Segment `providers`, siehe server.js): ihre Spalte
  // „Anbieter" ist die heutige „Anwendung", genauso wie Benutzername→benutzer, Link→portal und
  // Sonstiges→bemerkung über die Listen darüber laufen.
  anwendung: ["anwendung", "applikation", "app", "dienst", "anbieter", "provider", "dienstleister"],
  portal: ["portal", "url", "link", "webseite", "website"],
  kategorie: ["kategorie", "art"],
  produkt: ["produkt", "software", "programm"],
  lizenz: ["lizenz", "license", "lizenzkey", "key", "seriennummer"],
  ablaufdatum: ["ablaufdatum", "ablauf", "gueltigbis", "gültigbis", "expiry", "ablaufdatumder"],
  installiert_auf: ["installiertauf", "geraet", "gerät", "rechner", "computer"],
  bemerkung_user_passwort: ["bemerkunguserpasswort", "bemerkungbenutzerpasswort", "bemerkung", "notiz", "hinweis"],
};

// Welches Tabellenblatt zu welchem Datentyp gehört — nach dem Blattnamen der Kundenvorlage
// („Geräte", „Benutzer", „Provider", „Zugangsdaten", „Lizenzen"). Ein Blatt, dessen Name hier nicht
// steht, wird über seine Spaltenüberschriften zugeordnet (siehe parseWorkbook).
const SHEET_ALIASES = {
  "general-devices": ["geräte", "geraete", "gerate", "devices", "hardware", "inventar"],
  users: ["benutzer", "user", "users", "mitarbeiter"],
  providers: ["provider", "anbieter", "dienstleister"],
  "access-credentials": ["zugangsdaten", "zugänge", "zugaenge", "zugange", "passwörter", "passwoerter", "logins", "zugang"],
  licenses: ["lizenzen", "lizenz", "licenses", "software"],
};

// Felder, von denen mindestens eines einen echten Wert haben muss, damit eine Zeile ein Eintrag ist.
// Die Kundenvorlage hat vorbereitete Zeilen, in denen nur eine laufende Nummer („1", „2" …) oder
// ein Beispielwert in einer Nebenspalte steht — die sollen gar nicht erst in der Vorschau landen.
const IDENTIFYING_FIELDS = ["name", "ip_adresse", "mac_adresse", "benutzer", "email", "anwendung", "portal", "produkt", "lizenz", "vlan_id"];

// Platzhalter, die in Vorlagen stehen, aber keinen Wert bedeuten.
const PLACEHOLDER_VALUES = new Set(["-", "--", "–", "—", "x", "xx", "xxx", "?", "??", "...", "…", "n/a", "na", "k.a.", "ka", "tbd", "todo", "beispiel", "muster", "platzhalter", "0"]);

function isPlaceholder(value) {
  const v = String(value || "").trim().toLowerCase();
  if (!v) return true;
  if (PLACEHOLDER_VALUES.has(v)) return true;
  // Laufende Nummer der Vorlage (in der Spalte „IP-Adresse" der Geräteliste).
  return /^\d{1,4}\.?$/.test(v);
}

// Zellwert als Text. ExcelJS liefert je nach Zelle eine Zahl, ein Datum, Rich-Text, einen Link,
// eine Formel mit Ergebnis oder einen Fehlerwert (#NV) — Letzterer ist leer, nie „[object Object]".
function cellText(v) {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text || "").join("").trim();
    if (v.text !== undefined) return cellText(v.text);
    if (v.result !== undefined) return cellText(v.result);
    if (v.hyperlink) return String(v.hyperlink).trim();
    return "";
  }
  return String(v).trim();
}

// Alle Zeilen eines Blatts als Arrays aus Text, mit Zeilennummer. Die Grenzen (Zeilen, Spalten,
// Zellgröße) gelten je Blatt, die Meldungen nennen nur Nummern, nie Dateiinhalt.
function readSheet(sheet) {
  if (sheet.rowCount > MAX_XLSX_ROWS) throw limitError(`Zu viele Zeilen (max. ${MAX_XLSX_ROWS}).`);
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rows.length >= MAX_XLSX_ROWS) throw limitError(`Zu viele Zeilen (max. ${MAX_XLSX_ROWS}).`);
    if (row.values.length - 1 > MAX_XLSX_COLS) {
      throw limitError(`Zu viele Spalten (max. ${MAX_XLSX_COLS}) in Zeile ${rowNumber}.`);
    }
    const values = row.values.slice(1).map((v) => {
      const s = cellText(v);
      // Never echo the oversized value itself back into the error — only its location.
      if (s.length > MAX_CELL_VALUE_LENGTH) {
        throw limitError(`Zelle in Zeile ${rowNumber} ist zu groß (max. ${MAX_CELL_VALUE_LENGTH} Zeichen).`);
      }
      return s;
    });
    rows.push({ rowNumber, values });
  });
  return rows;
}

async function loadWorkbook(buffer) {
  assertXlsxSafe(buffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

// Maps a worksheet's actual header row onto `fields` (the target record type's own field-name
// list) using FIELD_ALIASES — each source column is used for at most one target field (first
// match wins), and a field with no matching column is simply left blank per row rather than
// failing the whole import.
function matchHeaders(headers, fields) {
  const normalizedHeaders = headers.map(normKey);
  const columnForField = {};
  const usedColumns = new Set();
  for (const field of fields) {
    const aliases = (FIELD_ALIASES[field] || [field]).map(normKey);
    const colIndex = normalizedHeaders.findIndex((h, i) => !usedColumns.has(i) && aliases.includes(h));
    if (colIndex !== -1) {
      columnForField[field] = colIndex;
      usedColumns.add(colIndex);
    }
  }
  return columnForField;
}

// Die Überschriftenzeile steht nicht immer in Zeile 1: die Kundenvorlage hat über der Geräteliste
// einen Block mit Netzwerkangaben, über den anderen Listen eine Titelzeile. Gesucht wird in den
// ersten 40 Zeilen die Zeile, die die meisten Felder trifft (bei Gleichstand die obere).
const HEADER_SCAN_ROWS = 40;
function findHeader(rows, fields) {
  let best = null;
  for (const r of rows.slice(0, HEADER_SCAN_ROWS)) {
    const columnForField = matchHeaders(r.values, fields);
    const score = Object.keys(columnForField).length;
    if (score > 0 && (!best || score > best.score)) best = { row: r, columnForField, score };
  }
  return best;
}

// Zeilen unter der Überschrift → Datensätze. Übersprungen wird, was kein Eintrag ist: leere Zeilen,
// eine wiederholte Überschrift und vorbereitete Zeilen ohne echten Wert in einem der
// identifizierenden Felder (nur laufende Nummer, „-", „xxx" …).
function extractRows(rows, header, fields) {
  const { columnForField } = header;
  const identifying = fields.filter((f) => IDENTIFYING_FIELDS.includes(f) && columnForField[f] !== undefined);
  const headerKey = header.row.values.map(normKey).join("|");
  const out = [];
  let skipped = 0;
  for (const r of rows) {
    if (r.rowNumber <= header.row.rowNumber) continue;
    if (!r.values.some((v) => v !== "")) continue;
    if (r.values.map(normKey).join("|") === headerKey) continue;
    const obj = {};
    for (const field of fields) {
      const idx = columnForField[field];
      let v = idx !== undefined ? r.values[idx] || "" : "";
      if (PLACEHOLDER_VALUES.has(v.toLowerCase())) v = "";
      // Laufende Nummer in der IP-Spalte ist keine Adresse.
      if (field === "ip_adresse" && /^\d{1,4}\.?$/.test(v)) v = "";
      obj[field] = v;
    }
    const check = identifying.length ? identifying : Object.keys(columnForField);
    if (!check.some((f) => !isPlaceholder(obj[f]))) {
      skipped++;
      continue;
    }
    out.push({ rowNumber: r.rowNumber, values: obj });
  }
  return { rows: out, skipped };
}

function parseSheetFor(rows, fields) {
  const header = findHeader(rows, fields);
  if (!header) return { header: null, matchedFields: [], unmatchedColumns: [], rows: [], skipped: 0 };
  const { rows: parsed, skipped } = extractRows(rows, header, fields);
  const used = new Set(Object.values(header.columnForField));
  return {
    header,
    headerRow: header.row.rowNumber,
    matchedFields: Object.keys(header.columnForField),
    unmatchedColumns: header.row.values.filter((h, i) => h && !used.has(i)),
    rows: parsed,
    skipped,
  };
}

function sheetKeyByName(name) {
  const n = normKey(name);
  for (const [key, aliases] of Object.entries(SHEET_ALIASES)) {
    if (aliases.some((a) => normKey(a) === n)) return key;
  }
  return null;
}

// Einzel-Import eines Datentyps (Reiter „Excel-Import" in einer Liste). `key` ist das URL-Segment
// des Datentyps; gewählt wird das Blatt mit passendem Namen, sonst das mit den meisten erkannten
// Spalten — nicht mehr blind das erste Blatt mit Daten.
async function parseBulkImport(buffer, fields, key) {
  const workbook = await loadWorkbook(buffer);
  let best = null;
  for (const sheet of workbook.worksheets) {
    const parsed = parseSheetFor(readSheet(sheet), fields);
    const byName = key && sheetKeyByName(sheet.name) === key;
    const score = (byName ? 1000 : 0) + (parsed.header ? parsed.header.score : 0);
    if (!best || score > best.score) best = { score, sheet, parsed };
  }
  if (!best) return { sheet: "", matchedFields: [], unmatchedColumns: [], rowCount: 0, skipped: 0, rows: [] };
  const p = best.parsed;
  return {
    sheet: best.sheet.name,
    headerRow: p.headerRow || null,
    matchedFields: p.matchedFields,
    unmatchedColumns: p.unmatchedColumns,
    rowCount: p.rows.length,
    skipped: p.skipped,
    rows: p.rows.map((r) => r.values),
  };
}

// Netzwerkangaben aus dem Kopfblock des Geräteblatts („Gateway", „DNS", „Domänen Admin" …): das
// Etikett steht in einer Zelle, der Wert in einer der zwei Zellen rechts daneben. Nur oberhalb der
// Überschrift der Geräteliste gesucht, damit keine Gerätezeile als Netzwerkangabe gelesen wird.
const OVERVIEW_LABELS = {
  telefonanlage: "telefonanlage",
  mailsystem: "mailsystem",
  azurconnect: "azure_connect",
  azureconnect: "azure_connect",
  öffentlicheip: "oeffentliche_ip",
  oeffentlicheip: "oeffentliche_ip",
  ipadressbereich: "ip_adressbereich",
  dhcpbereich: "dhcp_bereich",
  dns: "dns",
  gateway: "gateway",
  domäne: "domaene",
  domänen: "domaene",
  domaene: "domaene",
  domaenen: "domaene",
  domänenadmin: "domaenen_admin",
  domaenenadmin: "domaenen_admin",
  passwortdomänenadmin: "domaenen_admin_passwort",
  passwortdomaenenadmin: "domaenen_admin_passwort",
  domänenadminpasswort: "domaenen_admin_passwort",
  backup: "backup",
  managedservice: "managed_service",
  cloudbundle: "cloud_bundle",
};

function parseOverview(rows, beforeRow) {
  const out = {};
  for (const r of rows) {
    if (beforeRow && r.rowNumber >= beforeRow) break;
    r.values.forEach((cell, i) => {
      const field = OVERVIEW_LABELS[normKey(cell)];
      if (!field || out[field]) return;
      for (let j = i + 1; j <= i + 2 && j < r.values.length; j++) {
        const v = r.values[j];
        if (!v) continue;
        if (OVERVIEW_LABELS[normKey(v)] || normKey(v) === normKey(cell)) break; // nächstes Etikett, kein Wert
        if (!isPlaceholder(v)) out[field] = v;
        break;
      }
    });
  }
  return out;
}

// Gesamt-Import: jedes Blatt der Mappe wird einem Datentyp zugeordnet (Blattname, sonst die
// Überschriften mit mindestens zwei Treffern) und wie beim Einzel-Import gelesen. `targets` =
// { key: fields } für alle Datentypen, die der Gesamt-Import kennt. Ein Blatt ohne Zuordnung
// oder ohne Einträge steht mit Grund in `skippedSheets` — nichts verschwindet still.
async function parseWorkbook(buffer, targets) {
  const workbook = await loadWorkbook(buffer);
  const sections = [];
  const skippedSheets = [];
  let overview = {};
  for (const sheet of workbook.worksheets) {
    const rows = readSheet(sheet);
    let key = sheetKeyByName(sheet.name);
    if (key && !targets[key]) key = null;
    let parsed = key ? parseSheetFor(rows, targets[key]) : null;
    if (!key) {
      for (const [k, fields] of Object.entries(targets)) {
        const p = parseSheetFor(rows, fields);
        if (p.header && p.header.score >= 2 && (!parsed || p.header.score > parsed.header.score)) {
          key = k;
          parsed = p;
        }
      }
    }
    if (key === "general-devices" || (!key && Object.keys(overview).length === 0)) {
      const found = parseOverview(rows, parsed && parsed.headerRow);
      if (Object.keys(found).length) overview = { ...found, ...overview };
    }
    if (!key || !parsed || !parsed.header) {
      if (rows.some((r) => r.values.some((v) => v))) skippedSheets.push({ sheet: sheet.name, reason: "Keine bekannten Spalten" });
      continue;
    }
    if (parsed.rows.length === 0) {
      skippedSheets.push({ sheet: sheet.name, key, reason: parsed.skipped ? `Nur Vorlagezeilen (${parsed.skipped})` : "Keine Einträge" });
      continue;
    }
    sections.push({
      key,
      sheet: sheet.name,
      headerRow: parsed.headerRow,
      matchedFields: parsed.matchedFields,
      unmatchedColumns: parsed.unmatchedColumns,
      skipped: parsed.skipped,
      rowNumbers: parsed.rows.map((r) => r.rowNumber),
      rows: parsed.rows.map((r) => r.values),
    });
  }
  return { sections, skippedSheets, overview };
}

module.exports = { parseBulkImport, parseWorkbook, _test: { cellText, isPlaceholder, findHeader, parseOverview } };
