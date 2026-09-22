// Bulk-imports the user's existing filled Excel templates (the "neueVorlage...xlsx" style
// customer-IT-documentation spreadsheets) into one of doku's flat record types
// (general_devices/users/access_credentials/licenses; the old "Provider" template is an alias for
// access_credentials with kategorie='provider', see BULK_IMPORT_ALIASES in server.js). Does NOT try to
// auto-detect which worksheet/columns map to which record type — the admin picks the record type
// and worksheet explicitly, this module only does the tedious part (fuzzy header matching + row
// extraction), same "admin reviews every row before anything is written" philosophy as
// import-scan.js's network-scan importer. Column-name aliases are a best-effort guess (no real
// sample of the exact original template was available while building this) — expect to extend
// FIELD_ALIASES with whatever the real column headers turn out to be, the same way import-scan.js
// needed real-world adjustment after its first live test.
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
  standort: ["standort", "ort", "location", "raum"],
  username: ["benutzer", "benutzername", "username", "user", "login"],
  benutzer: ["benutzer", "benutzername", "username", "user", "login"],
  passwort: ["passwort", "password", "pw", "kennwort"],
  os: ["betriebssystem", "os", "system"],
  mac_adresse: ["mac", "macadresse", "macaddress"],
  bemerkungen: ["bemerkung", "bemerkungen", "notiz", "notizen", "kommentar", "sonstiges"],
  sonstiges: ["sonstiges", "bemerkung", "bemerkungen", "notiz", "notizen", "kommentar"],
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
  bemerkung_user_passwort: ["bemerkungbenutzerpasswort", "bemerkung", "notiz", "hinweis"],
};

// Reads the FIRST worksheet with any data (real templates are usually one sheet per file/customer)
// and returns its raw header row + data rows as arrays of trimmed strings.
async function readFirstSheetImpl(buffer) {
  assertXlsxSafe(buffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets.find((ws) => ws.rowCount > 1) || workbook.worksheets[0];
  if (!sheet) return { headers: [], rows: [] };
  if (sheet.rowCount > MAX_XLSX_ROWS) {
    throw limitError(`Zu viele Zeilen (max. ${MAX_XLSX_ROWS}).`);
  }
  const rows = [];
  let headers = [];
  let rowsSeen = 0;
  sheet.eachRow((row, rowNumber) => {
    rowsSeen++;
    if (rowsSeen > MAX_XLSX_ROWS) {
      throw limitError(`Zu viele Zeilen (max. ${MAX_XLSX_ROWS}).`);
    }
    if (row.values.length - 1 > MAX_XLSX_COLS) {
      throw limitError(`Zu viele Spalten (max. ${MAX_XLSX_COLS}) in Zeile ${rowNumber}.`);
    }
    const values = row.values.slice(1).map((v) => {
      if (v === null || v === undefined) return "";
      let s;
      if (typeof v === "object" && v.text) s = String(v.text).trim();
      else if (typeof v === "object" && v.result !== undefined) s = String(v.result).trim();
      else if (v instanceof Date) s = v.toISOString().slice(0, 10);
      else s = String(v).trim();
      // Never echo the oversized value itself back into the error — only its location.
      if (s.length > MAX_CELL_VALUE_LENGTH) {
        throw limitError(`Zelle in Zeile ${rowNumber} ist zu groß (max. ${MAX_CELL_VALUE_LENGTH} Zeichen).`);
      }
      return s;
    });
    if (rowNumber === 1) {
      headers = values;
    } else if (values.some((v) => v !== "")) {
      rows.push(values);
    }
  });
  return { headers, rows };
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

async function parseBulkImport(buffer, fields) {
  const { headers, rows } = await readFirstSheetImpl(buffer);
  const columnForField = matchHeaders(headers, fields);
  const matchedCount = Object.keys(columnForField).length;
  const parsedRows = rows.map((row) => {
    const obj = {};
    for (const field of fields) {
      const idx = columnForField[field];
      obj[field] = idx !== undefined ? row[idx] || "" : "";
    }
    return obj;
  });
  const unmatchedColumns = headers.filter((h, i) => h && !Object.values(columnForField).includes(i));
  return { matchedFields: Object.keys(columnForField), unmatchedColumns, rowCount: parsedRows.length, rows: parsedRows };
}

module.exports = { parseBulkImport };
