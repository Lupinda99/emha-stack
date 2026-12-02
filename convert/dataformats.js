// CSV <-> JSON <-> XLSX <-> XML <-> YAML. Alle vier laufen intern über dieselbe Zwischenform —
// eine flache Liste von Datensätzen (Array aus Objekten mit einfachen Werten) — das deckt jeden
// klassischen Tabellenexport ab; echte verschachtelte JSON/XML/YAML-Strukturen ohne erkennbare
// "Liste von Zeilen"-Form lassen sich damit bewusst nicht abbilden (Fehlermeldung statt Rateraten).
const { parse: parseCsvSync } = require("csv-parse/sync");
const ExcelJS = require("exceljs");
const yaml = require("js-yaml");
const { XMLParser, XMLBuilder } = require("fast-xml-parser");
const { isValidUtf8 } = require("./lib");
const { assertZipWithinLimits } = require("./ziplimits");

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

function decodeBuffer(buf) {
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const body = hasBom ? buf.subarray(3) : buf;
  return isValidUtf8(body) ? body.toString("utf8") : body.toString("latin1");
}

function sniffDelimiter(sample) {
  const candidates = [",", ";", "\t", "|"];
  const firstLine = sample.split(/\r?\n/, 1)[0] || "";
  let best = ",";
  let bestCount = -1;
  for (const d of candidates) {
    const count = firstLine.split(d).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = d;
    }
  }
  return best;
}

function parseCsv(buf) {
  const text = decodeBuffer(buf);
  const delimiter = sniffDelimiter(text.slice(0, 4096));
  const rows = parseCsvSync(text, { delimiter, columns: true, skip_empty_lines: true, trim: true, relax_column_count: true });
  return { rows, delimiter };
}

async function parseXlsx(buf) {
  await assertZipWithinLimits(buf);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  if (!ws) return { rows: [] };
  const allRows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const values = row.values.slice(1);
    allRows.push(values.map((v) => cellToString(v)));
  });
  if (allRows.length < 1) return { rows: [] };
  const header = allRows[0].map((c, i) => String(c || `Spalte${i + 1}`));
  const rows = allRows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? "" : r[i]])));
  return { rows };
}

function cellToString(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if (v.text) return v.text;
    if (v.result !== undefined) return String(v.result);
    if (v.richText) return v.richText.map((t) => t.text).join("");
  }
  return String(v);
}

// Finds the first array-of-objects nested anywhere in a parsed JSON/XML/YAML value — that's the
// "rows" this whole module works with. A bare top-level array is used as-is; a bare object with
// no such array becomes a single one-row table.
function findRowsIn(value, depth = 0) {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    // Prefer an array of plain objects directly at this level (the common "list of rows" shape)…
    for (const v of Object.values(value)) {
      if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x))) return v;
    }
    // …then any array at this level…
    for (const v of Object.values(value)) {
      if (Array.isArray(v)) return v;
    }
    // …then recurse into nested single objects (e.g. XML wraps everything in one root element).
    for (const v of Object.values(value)) {
      if (v && typeof v === "object") {
        const found = findRowsIn(v, depth + 1);
        if (found) return found;
      }
    }
  }
  return null;
}

function flattenRow(row) {
  if (row === null || typeof row !== "object") return { value: row };
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) out[k] = "";
    else if (typeof v === "object") out[k] = JSON.stringify(v);
    else out[k] = v;
  }
  return out;
}

function parseJson(buf) {
  let data;
  try {
    data = JSON.parse(decodeBuffer(buf));
  } catch {
    throw userErr("Datei ist kein gültiges JSON.");
  }
  const found = findRowsIn(data) || [data];
  return { rows: found.map(flattenRow) };
}

function parseYaml(buf) {
  let data;
  try {
    data = yaml.load(decodeBuffer(buf));
  } catch {
    throw userErr("Datei ist kein gültiges YAML.");
  }
  const found = findRowsIn(data) || [data];
  return { rows: found.map(flattenRow) };
}

function parseXml(buf) {
  let data;
  try {
    const parser = new XMLParser({ ignoreAttributes: false, textNodeName: "#text", isArray: (name) => name === "row" });
    data = parser.parse(decodeBuffer(buf));
  } catch {
    throw userErr("Datei ist kein gültiges XML.");
  }
  const found = findRowsIn(data);
  if (!found) throw userErr("In diesem XML wurde keine Liste von Datensätzen gefunden.");
  return { rows: found.map(flattenRow) };
}

async function parseInput(buf, ext) {
  const e = (ext || "").toLowerCase().replace(/^\./, "");
  if (e === "csv" || e === "txt") return parseCsv(buf);
  if (e === "json") return parseJson(buf);
  if (e === "yaml" || e === "yml") return parseYaml(buf);
  if (e === "xml") return parseXml(buf);
  if (["xlsx", "xls", "xlsm"].includes(e)) return parseXlsx(buf);
  throw userErr(`Dateityp .${e || "?"} wird nicht unterstützt.`);
}

function columnsOf(rows) {
  const cols = [];
  const seen = new Set();
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (!seen.has(k)) {
        seen.add(k);
        cols.push(k);
      }
    }
  }
  return cols;
}

function applyColumnFilter(rows, columns) {
  if (!columns || columns.length === 0) return rows;
  return rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] === undefined ? "" : r[c]])));
}

function buildCsv(rows, delimiter) {
  const d = delimiter || ",";
  const cols = columnsOf(rows);
  const esc = (v) => {
    const s = v === undefined || v === null ? "" : String(v);
    return new RegExp(`["${d}\\n]`).test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map(esc).join(d)];
  for (const r of rows) lines.push(cols.map((c) => esc(r[c])).join(d));
  return Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
}

async function buildXlsx(rows) {
  const cols = columnsOf(rows);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Daten");
  ws.addRow(cols);
  for (const r of rows) ws.addRow(cols.map((c) => r[c]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function buildJson(rows) {
  return Buffer.from(JSON.stringify(rows, null, 2), "utf8");
}

function buildYaml(rows) {
  return Buffer.from(yaml.dump(rows, { lineWidth: -1 }), "utf8");
}

function buildXml(rows) {
  const builder = new XMLBuilder({ format: true, arrayNodeName: "row" });
  const xml = builder.build({ rows: { row: rows } });
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${xml}`, "utf8");
}

async function buildOutput(rows, targetExt, { delimiter, columns } = {}) {
  const filtered = applyColumnFilter(rows, columns);
  const e = (targetExt || "").toLowerCase().replace(/^\./, "");
  if (e === "csv") return buildCsv(filtered, delimiter);
  if (e === "json") return buildJson(filtered);
  if (e === "yaml" || e === "yml") return buildYaml(filtered);
  if (e === "xml") return buildXml(filtered);
  if (e === "xlsx") return buildXlsx(filtered);
  throw userErr("Ungültiges Zielformat.");
}

module.exports = { parseInput, buildOutput, columnsOf };
