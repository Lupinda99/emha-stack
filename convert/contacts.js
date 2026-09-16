// Kontakte -> 3CX-Import-CSV. Direct port of the "kontakte-3cx" Claude Skill's convert.py —
// same rules, same edge cases, same test cases (see contacts.test.js). Ported to JS rather than
// shelling out to Python so this fits the rest of the stack (every other app here is Node) and
// doesn't need a second language runtime baked into the image for one feature.
//
// Phone-number logic background (why a single leading "0" gets stripped from a "+"-less number):
// old phone-system exports store numbers WITH the trunk-prefix digit ("Amtsholung", almost always
// a single "0") in front of the real number, which itself starts with its own "0". Naively
// collapsing "00" -> "0" (an easy mistake) destroys the real area code. See the skill's
// references/nummern.md for the full derivation with worked examples.
const { parse: parseCsvSync } = require("csv-parse/sync");
const iconv = require("iconv-lite");
const ExcelJS = require("exceljs");

const TARGET_COLUMNS = [
  "FirstName", "LastName", "Company", "Mobile", "Mobile2", "Home",
  "Title", "Business", "Business2", "Email", "Other",
  "BusinessFax", "Department", "Pager",
];

const UMLAUT_MAP = { ä: "ae", ö: "oe", ü: "ue", ß: "ss", Ä: "Ae", Ö: "Oe", Ü: "Ue" };
const SALUTATIONS = new Set(["hr", "herr", "frau", "fr", "herrn"]);
const NAME_TITLES = new Set(["dr", "prof", "dipl", "ing", "med"]);

const FIRST_KEYS = ["firstname", "first", "vorname", "givenname"];
const LAST_KEYS = ["lastname", "last", "nachname", "surname", "familyname"];
const FULLNAME_KEYS = ["name", "displayname", "fullname", "anzeigename", "kontakt", "ansprechpartner", "contact"];
const COMPANY_KEYS = ["company", "firma", "organization", "organisation", "unternehmen"];
const EMAIL_KEYS = ["email", "e-mail", "mail", "emailaddress"];
const TITLE_KEYS = ["title", "titel", "position", "jobtitle"];
const DEPT_KEYS = ["department", "abteilung", "dept"];

const MOBILE_HINT = ["mobil", "mobile", "handy", "cell", "cellphone", "gsm"];
const FAX_HINT = ["fax", "telefax"];
const PHONE_HINT = [
  "phone", "tel", "telefon", "nummer", "number", "rufnummer",
  "festnetz", "home", "business", "arbeit", "privat", "geschaeft", "geschäft", "büro", "buero", "office",
];

function stripUmlauts(text) {
  if (text === null || text === undefined) return "";
  let s = String(text);
  for (const [k, v] of Object.entries(UMLAUT_MAP)) s = s.split(k).join(v);
  return s;
}

function normNumber(raw) {
  if (raw === null || raw === undefined) return "";
  const s = String(raw).trim();
  if (!s) return "";

  const plus = s.includes("+");
  let digits = s.replace(/\D/g, "");
  if (digits.length < 4) return "";

  if (plus) {
    if (digits.startsWith("49")) return "0" + digits.slice(2);
    return "00" + digits;
  }

  // Rein numerischer Export: ein fuehrendes '0' = Amtsholung -> entfernen.
  if (digits.startsWith("0")) digits = digits.slice(1);

  if (digits.startsWith("049")) return "0" + digits.slice(3);
  if (digits.startsWith("00")) return digits;
  if (digits.startsWith("0")) return digits;
  return "0" + digits;
}

function isMobile(num) {
  return /^01[5-7]\d/.test(num);
}

function dedupe(nums) {
  const seen = new Set();
  const out = [];
  for (const n of nums) {
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function assignNumbers(rec, nums) {
  const mobiles = nums.filter(isMobile);
  const landlines = nums.filter((n) => !isMobile(n));

  if (mobiles.length) rec.Mobile = mobiles.shift();
  else if (landlines.length) rec.Mobile = landlines.shift();

  if (mobiles.length) rec.Mobile2 = mobiles.shift();

  for (const slot of ["Business", "Business2", "Home"]) {
    if (landlines.length) rec[slot] = landlines.shift();
  }

  const rest = [...mobiles, ...landlines];
  if (rest.length) rec.Other = rest.join(";");
}

function splitName(fullRaw) {
  let full = (fullRaw || "").trim();
  if (!full) return { first: "", last: "", title: "" };

  let paren = "";
  const m = full.match(/\s*(\([^)]*\))/);
  if (m) {
    paren = m[1];
    full = (full.slice(0, m.index) + full.slice(m.index + m[0].length)).trim();
  }
  const tokens = full.split(/\s+/).filter(Boolean);
  let title = "";
  while (tokens.length && SALUTATIONS.has(tokens[0].toLowerCase().replace(/\.$/, ""))) {
    tokens.shift();
  }
  while (tokens.length && NAME_TITLES.has(tokens[0].toLowerCase().replace(/\.$/, ""))) {
    title = (title + " " + tokens.shift()).trim();
  }
  if (!tokens.length) return { first: paren, last: "", title };
  let first = tokens[0];
  if (paren) first = (first + " " + paren).trim();
  if (tokens.length === 1) return { first, last: "", title };
  return { first, last: tokens.slice(1).join(" "), title };
}

function normKey(h) {
  return (h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pick(headerMap, keys) {
  for (const k of keys) {
    if (headerMap.has(k)) return headerMap.get(k);
  }
  return null;
}

// True if the row looks like data (a phone number sitting in some cell), not a header —
// mirrors the skill's own "headerless positional export" detection.
function looksLikeHeader(cells) {
  for (const c of cells) {
    const s = (c === null || c === undefined ? "" : String(c)).trim();
    if (/^[\d+\-/()\s]{5,}$/.test(s)) return false;
  }
  return true;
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

function decodeBuffer(buf) {
  // UTF-8 with BOM is the common case for modern exports; older TK-Anlagen/CRM exports are
  // frequently Windows-1252 (a superset of ISO-8859-1) instead. utf8-validate the buffer first —
  // Node's Buffer.toString("utf8") silently replaces invalid sequences rather than throwing, so a
  // manual byte-level check is needed to actually detect the mismatch instead of just mangling it.
  let hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const body = hasBom ? buf.subarray(3) : buf;
  if (isValidUtf8(body)) return body.toString("utf8");
  return iconv.decode(body, "windows-1252");
}

function isValidUtf8(buf) {
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    let n;
    if (b <= 0x7f) n = 0;
    else if ((b & 0xe0) === 0xc0) n = 1;
    else if ((b & 0xf0) === 0xe0) n = 2;
    else if ((b & 0xf8) === 0xf0) n = 3;
    else return false;
    for (let j = 1; j <= n; j++) {
      if (i + j >= buf.length || (buf[i + j] & 0xc0) !== 0x80) return false;
    }
    i += n + 1;
  }
  return true;
}

function parseCsvBuffer(buf) {
  const text = decodeBuffer(buf);
  const delimiter = sniffDelimiter(text.slice(0, 4096));
  const allRows = parseCsvSync(text, { delimiter, relax_column_count: true, skip_empty_lines: true, trim: false });
  if (allRows.length === 0) return { header: null, rows: [] };
  const firstRow = allRows[0];
  if (!looksLikeHeader(firstRow)) {
    return { header: null, rows: allRows };
  }
  const header = firstRow.map((c) => (c === undefined ? "" : String(c)));
  const rows = allRows.slice(1).map((r) => {
    const obj = {};
    header.forEach((h, i) => (obj[h] = r[i]));
    return obj;
  });
  return { header, rows };
}

async function parseXlsxBuffer(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  if (!ws) return { header: null, rows: [] };
  const allRows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const values = row.values.slice(1); // ExcelJS rows are 1-indexed with a leading undefined
    allRows.push(values.map((v) => (v === null || v === undefined ? "" : cellToString(v))));
  });
  if (allRows.length === 0) return { header: null, rows: [] };
  const firstRow = allRows[0];
  if (!looksLikeHeader(firstRow)) {
    return { header: null, rows: allRows };
  }
  const header = firstRow.map((c) => String(c));
  const rows = allRows.slice(1).map((r) => {
    const obj = {};
    header.forEach((h, i) => (obj[h] = r[i]));
    return obj;
  });
  return { header, rows };
}

function cellToString(v) {
  if (typeof v === "object" && v !== null) {
    if (v.text) return v.text;
    if (v.result !== undefined) return String(v.result);
    if (v.richText) return v.richText.map((t) => t.text).join("");
  }
  return String(v);
}

function convertHeaderless(rows) {
  const outRows = [];
  for (const cellsRaw of rows) {
    const cells = cellsRaw.map((c) => (c === null || c === undefined ? "" : String(c)));
    const company = cells.length > 0 ? stripUmlauts(cells[0].trim()) : "";
    const contact = cells.length > 1 ? cells[1].trim() : "";
    const { first, last, title } = splitName(stripUmlauts(contact));

    const nums = dedupe(cells.slice(2).map(normNumber));
    const rec = Object.fromEntries(TARGET_COLUMNS.map((c) => [c, ""]));
    rec.Company = company;
    rec.FirstName = first;
    rec.LastName = last;
    rec.Title = title;
    assignNumbers(rec, nums);

    if (rec.FirstName || rec.LastName || rec.Company || rec.Mobile) outRows.push(rec);
  }
  return outRows;
}

function convertWithHeader(header, rows) {
  const hmap = new Map(header.map((h) => [normKey(h), h]));
  const colFirst = pick(hmap, FIRST_KEYS);
  const colLast = pick(hmap, LAST_KEYS);
  const colFull = pick(hmap, FULLNAME_KEYS);
  const colComp = pick(hmap, COMPANY_KEYS);
  const colEmail = pick(hmap, EMAIL_KEYS);
  const colTitle = pick(hmap, TITLE_KEYS);
  const colDept = pick(hmap, DEPT_KEYS);

  const used = new Set([colFirst, colLast, colFull, colComp, colEmail, colTitle, colDept].filter(Boolean));
  const mobileCols = [];
  const faxCols = [];
  const phoneCols = [];
  for (const h of header) {
    if (used.has(h)) continue;
    const nk = normKey(h);
    if (FAX_HINT.some((x) => nk.includes(x))) faxCols.push(h);
    else if (MOBILE_HINT.some((x) => nk.includes(x))) mobileCols.push(h);
    else if (PHONE_HINT.some((x) => nk.includes(x))) phoneCols.push(h);
  }

  const outRows = [];
  for (const row of rows) {
    const g = (col) => (col ? stripUmlauts(String(row[col] === undefined || row[col] === null ? "" : row[col]).trim()) : "");

    let first = g(colFirst);
    let last = g(colLast);
    let title = g(colTitle);
    if (!first && !last && colFull) {
      const split = splitName(g(colFull));
      first = split.first;
      last = split.last;
      title = title || split.title;
    }

    const rec = Object.fromEntries(TARGET_COLUMNS.map((c) => [c, ""]));
    rec.FirstName = first;
    rec.LastName = last;
    rec.Company = g(colComp);
    rec.Email = colEmail ? String(row[colEmail] === undefined || row[colEmail] === null ? "" : row[colEmail]).trim() : "";
    rec.Title = title;
    rec.Department = g(colDept);

    const mob = dedupe(mobileCols.map((c) => normNumber(row[c])));
    const oth = dedupe(phoneCols.map((c) => normNumber(row[c])));
    const fax = dedupe(faxCols.map((c) => normNumber(row[c])));
    assignNumbers(rec, dedupe([...mob, ...oth]));
    if (fax.length) rec.BusinessFax = fax[0];

    if (rec.FirstName || rec.LastName || rec.Company || rec.Mobile) outRows.push(rec);
  }
  return outRows;
}

function toCsv(rows) {
  const esc = (v) => {
    const s = v === undefined || v === null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [TARGET_COLUMNS.join(",")];
  for (const r of rows) lines.push(TARGET_COLUMNS.map((c) => esc(r[c])).join(","));
  return lines.join("\r\n") + "\r\n";
}

// Entry point: raw uploaded file bytes + its extension in, {count, preview, csv} out.
async function convertContacts(buf, ext) {
  const e = ext.toLowerCase().replace(/^\./, "");
  let header, rows;
  if (["xlsx", "xls", "xlsm"].includes(e)) {
    ({ header, rows } = await parseXlsxBuffer(buf));
  } else {
    ({ header, rows } = parseCsvBuffer(buf));
  }
  const outRows = header === null ? convertHeaderless(rows) : convertWithHeader(header, rows);
  return { count: outRows.length, preview: outRows.slice(0, 5), csv: toCsv(outRows) };
}

module.exports = {
  convertContacts,
  // exported for the test file
  stripUmlauts, normNumber, isMobile, assignNumbers, dedupe, splitName, normKey, looksLikeHeader, TARGET_COLUMNS,
};
