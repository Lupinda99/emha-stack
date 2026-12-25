const { parse } = require("csv-parse/sync");

// Tausend: Kabel und Dosen dürfen so viele Zeilen haben (lib/labelEntries.js MAX_ENTRIES_LONG); die
// Oberfläche kürzt je Art auf deren Grenze und sagt es.
const MAX_ENTRIES = 1000;
const MAX_FIELD_LEN = 120;

// Words that plausibly label a column across every label type's field set — used only to decide
// whether row 0 is a header to strip, not to map columns (that's left to the user, since the same
// word can mean different things per type and column ORDER varies per export).
const HEADER_WORDS =
  /^(titel|title|name|bezeichnung|zusatz|subtitle|ssid|passwort|password|url|inventarnummer|seriennummer|ger[äa]t|hostname|ip|ip-adresse|code|von|nach|nr|nr\.|nummer|kabelnummer|dose|dosen-nr|raum|patchport|firma|company|telefon|phone|e-?mail)$/i;

// Parses a label-import CSV into {headers, rows, totalRows, truncated}: `headers` is the trimmed
// first row if it looks like column labels (else null, meaning "no header, use positional column
// numbers"), `rows` is every remaining row (capped at MAX_ENTRIES) as an array of trimmed,
// length-capped string cells — column MEANING is left entirely to the caller (the frontend's
// per-type column-mapping UI), this only extracts cells. `totalRows` is the count BEFORE the cap,
// `truncated` says whether the cap actually cut something off — A7-Audit: a CSV with more than
// MAX_ENTRIES data rows used to lose the extra ones silently (no count, no header, no warning).
function parseCsvRows(text) {
  const rows = parse(text, { skip_empty_lines: true, trim: true, relax_column_count: true });
  if (rows.length === 0) return { headers: null, rows: [], totalRows: 0, truncated: false };
  const looksLikeHeader = rows[0].some((c) => HEADER_WORDS.test(String(c || "").trim()));
  const headers = looksLikeHeader ? rows[0].map((c) => String(c || "").trim()) : null;
  const dataRowsAll = looksLikeHeader ? rows.slice(1) : rows;
  const dataRows = dataRowsAll.slice(0, MAX_ENTRIES).map((r) => r.map((c) => String(c ?? "").trim().slice(0, MAX_FIELD_LEN)));
  return { headers, rows: dataRows, totalRows: dataRowsAll.length, truncated: dataRowsAll.length > MAX_ENTRIES };
}

module.exports = { MAX_ENTRIES, MAX_FIELD_LEN, parseCsvRows };
