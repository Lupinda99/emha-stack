// Allgemeiner Kontakte-Konverter: vCard (3.0/4.0) <-> Google-CSV <-> Outlook-CSV <-> XLSX <-> LDIF.
// Bewusst getrennt von contacts.js (das bleibt der 3CX-spezifische Weg mit fester Spaltenform,
// Umlaut-Vereinfachung und "Amtsholung entfernen") — hier bleiben Umlaute und Originalnamen
// erhalten, weil jedes Zielformat hier UTF-8 kann. Gemeinsame Bausteine (normNumber, splitName,
// normKey, dedupe) kommen aus contacts.js statt dupliziert zu werden.
const { normNumber, splitName, normKey, parseCsvBuffer, parseXlsxBuffer } = require("./contacts");

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

function emptyRecord() {
  return { firstName: "", lastName: "", company: "", title: "", department: "", emails: [], phones: [], notes: "" };
}

// --- vCard ---

function unfoldVCard(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out = [];
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length) out[out.length - 1] += line.slice(1);
    else out.push(line);
  }
  return out;
}

function unescapeVCardValue(v) {
  return v.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

function splitVCardLine(line) {
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\") { i += 2; continue; }
    if (line[i] === ":") break;
    i++;
  }
  const left = line.slice(0, i);
  const value = line.slice(i + 1);
  const parts = left.split(";");
  const propRaw = parts[0];
  const prop = (propRaw.includes(".") ? propRaw.split(".").pop() : propRaw).toUpperCase();
  const params = {};
  for (const p of parts.slice(1)) {
    const [k, v] = p.split("=");
    if (k) params[k.toUpperCase()] = (v || "").toUpperCase();
  }
  return { prop, params, value };
}

function phoneTypeFromParams(params) {
  const type = params.TYPE || "";
  if (type.includes("CELL") || type.includes("MOBILE")) return "mobile";
  if (type.includes("FAX")) return "fax";
  if (type.includes("HOME")) return "home";
  if (type.includes("WORK")) return "work";
  return "other";
}

function parseVCard(text) {
  const lines = unfoldVCard(text);
  const records = [];
  let cur = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^BEGIN:VCARD$/i.test(line)) {
      cur = emptyRecord();
      continue;
    }
    if (/^END:VCARD$/i.test(line)) {
      if (cur) records.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const { prop, params, value } = splitVCardLine(line);
    const val = unescapeVCardValue(value);
    if (prop === "N") {
      const parts = val.split(";");
      cur.lastName = cur.lastName || parts[0] || "";
      cur.firstName = cur.firstName || parts[1] || "";
    } else if (prop === "FN") {
      if (!cur.firstName && !cur.lastName) {
        const s = splitName(val);
        cur.firstName = s.first;
        cur.lastName = s.last;
      }
    } else if (prop === "ORG") {
      cur.company = cur.company || val.split(";")[0];
    } else if (prop === "TITLE") {
      cur.title = cur.title || val;
    } else if (prop === "EMAIL") {
      if (val) cur.emails.push(val.trim());
    } else if (prop === "TEL") {
      const num = normNumber(val.replace(/^tel:/i, ""));
      if (num) cur.phones.push({ type: phoneTypeFromParams(params), number: num });
    } else if (prop === "NOTE") {
      cur.notes = cur.notes ? cur.notes + "\n" + val : val;
    }
  }
  if (records.length === 0) throw userErr("Keine vCard-Einträge (BEGIN:VCARD) gefunden.");
  return records;
}

function vEscape(s) {
  return String(s || "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function buildVCard(records, version) {
  const v = version === "4.0" ? "4.0" : "3.0";
  const blocks = records.map((r) => {
    const lines = ["BEGIN:VCARD", `VERSION:${v}`, `N:${vEscape(r.lastName)};${vEscape(r.firstName)};;;`];
    const fn = [r.firstName, r.lastName].filter(Boolean).join(" ") || r.company || "Unbekannt";
    lines.push(`FN:${vEscape(fn)}`);
    if (r.company) lines.push(`ORG:${vEscape(r.company)}`);
    if (r.title) lines.push(`TITLE:${vEscape(r.title)}`);
    for (const e of r.emails || []) lines.push(`EMAIL;TYPE=INTERNET:${vEscape(e)}`);
    for (const p of r.phones || []) lines.push(`TEL;TYPE=${p.type === "mobile" ? "CELL" : p.type.toUpperCase()}:${vEscape(p.number)}`);
    if (r.notes) lines.push(`NOTE:${vEscape(r.notes)}`);
    lines.push("END:VCARD");
    return lines.join("\r\n");
  });
  return blocks.join("\r\n") + "\r\n";
}

// --- LDIF ---

function unfoldLdif(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  for (const line of lines) {
    if (line.startsWith(" ") && out.length) out[out.length - 1] += line.slice(1);
    else out.push(line);
  }
  return out;
}

function parseLDIF(text) {
  const lines = unfoldLdif(text);
  const records = [];
  let cur = null;
  let any = false;
  const flush = () => {
    if (cur && (cur.firstName || cur.lastName || cur.company || cur.emails.length)) records.push(cur);
  };
  for (const raw of lines) {
    if (raw.trim() === "") {
      flush();
      cur = null;
      continue;
    }
    if (raw.startsWith("#")) continue;
    if (!cur) cur = emptyRecord();
    const m = raw.match(/^([\w;-]+)(::?)\s?(.*)$/);
    if (!m) continue;
    any = true;
    const [, attrRaw, sep, rawVal] = m;
    const attr = attrRaw.toLowerCase();
    const value = sep === "::" ? Buffer.from(rawVal, "base64").toString("utf8") : rawVal;
    if (attr === "givenname") cur.firstName = value;
    else if (attr === "sn") cur.lastName = value;
    else if (attr === "cn" && !cur.firstName && !cur.lastName) {
      const s = splitName(value);
      cur.firstName = s.first;
      cur.lastName = s.last;
    } else if (attr === "o" || attr === "organizationname") cur.company = value;
    else if (attr === "title") cur.title = value;
    else if (attr === "departmentnumber" || attr === "ou") cur.department = cur.department || value;
    else if (attr === "mail") cur.emails.push(value);
    else if (attr === "mobile" || attr === "cellphone") {
      const n = normNumber(value);
      if (n) cur.phones.push({ type: "mobile", number: n });
    } else if (attr === "telephonenumber") {
      const n = normNumber(value);
      if (n) cur.phones.push({ type: "work", number: n });
    } else if (attr === "homephone") {
      const n = normNumber(value);
      if (n) cur.phones.push({ type: "home", number: n });
    } else if (attr === "facsimiletelephonenumber") {
      const n = normNumber(value);
      if (n) cur.phones.push({ type: "fax", number: n });
    } else if (attr === "description" || attr === "info") {
      cur.notes = cur.notes ? cur.notes + "\n" + value : value;
    }
  }
  flush();
  if (!any) throw userErr("Keine LDIF-Attribute (attr: value) gefunden.");
  return records;
}

function ldifSafe(v) {
  const s = String(v || "");
  if (/^[\x20-\x7e]*$/.test(s) && !/^[: ]/.test(s) && s === s.trim()) return `: ${s}`;
  return `:: ${Buffer.from(s, "utf8").toString("base64")}`;
}

function buildLDIF(records) {
  const blocks = records.map((r, i) => {
    const cn = [r.firstName, r.lastName].filter(Boolean).join(" ") || r.company || `Kontakt ${i + 1}`;
    const dnSafe = cn.replace(/,/g, " ");
    const lines = [
      `dn${ldifSafe(`cn=${dnSafe}`)}`,
      "objectClass: top",
      "objectClass: person",
      "objectClass: organizationalPerson",
      "objectClass: inetOrgPerson",
      `cn${ldifSafe(cn)}`,
      `sn${ldifSafe(r.lastName || cn)}`,
    ];
    if (r.firstName) lines.push(`givenName${ldifSafe(r.firstName)}`);
    if (r.company) lines.push(`o${ldifSafe(r.company)}`);
    if (r.title) lines.push(`title${ldifSafe(r.title)}`);
    if (r.department) lines.push(`ou${ldifSafe(r.department)}`);
    for (const e of r.emails || []) lines.push(`mail${ldifSafe(e)}`);
    for (const p of r.phones || []) {
      const attr = p.type === "mobile" ? "mobile" : p.type === "fax" ? "facsimileTelephoneNumber" : p.type === "home" ? "homePhone" : "telephoneNumber";
      lines.push(`${attr}${ldifSafe(p.number)}`);
    }
    if (r.notes) lines.push(`description${ldifSafe(r.notes)}`);
    return lines.join("\n");
  });
  return blocks.join("\n\n") + "\n\n";
}

// --- Generic header-mapped CSV/XLSX (Outlook export, Google export, or a plain spreadsheet) ---

const FIRST_KEYS = ["firstname", "first", "vorname", "givenname"];
const LAST_KEYS = ["lastname", "last", "nachname", "surname", "familyname"];
const FULLNAME_KEYS = ["name", "displayname", "fullname", "anzeigename", "kontakt", "ansprechpartner", "contact"];
const COMPANY_KEYS = ["company", "firma", "organization", "organisation", "unternehmen", "organizationname"];
const TITLE_KEYS = ["title", "titel", "position", "jobtitle", "organizationtitle"];
const DEPT_KEYS = ["department", "abteilung", "dept"];
const NOTES_KEYS = ["notes", "notizen", "bemerkung", "bemerkungen", "comment", "kommentar"];
const FAX_HINT = ["fax", "telefax"];
const MOBILE_HINT = ["mobil", "mobile", "handy", "cell", "gsm"];
const HOME_HINT = ["home", "privat"];
const WORK_HINT = ["work", "business", "arbeit", "geschaeft", "geschäft", "office", "büro", "buero"];
const PHONE_HINT = ["phone", "tel", "telefon", "nummer", "rufnummer", "festnetz"];
const EMAIL_HINT = ["email", "mail"];

function pickCol(hmap, keys) {
  for (const k of keys) if (hmap.has(k)) return hmap.get(k);
  return null;
}

// Google Takeout/Contacts export uses paired numbered columns: "Phone 1 - Type"/"Phone 1 - Value".
function googlePairedColumns(header, kind) {
  const re = new RegExp(`^${kind}\\s*\\d+\\s*-\\s*(type|value)$`, "i");
  const byIndex = new Map();
  header.forEach((h) => {
    const m = h.trim().match(new RegExp(`^(${kind}\\s*(\\d+)\\s*-\\s*(type|value))$`, "i"));
    if (!m) return;
    const idx = m[2];
    const slot = m[3].toLowerCase();
    if (!byIndex.has(idx)) byIndex.set(idx, {});
    byIndex.get(idx)[slot] = h;
  });
  return [...byIndex.values()].filter((v) => v.value);
}

function phoneTypeFromLabel(label) {
  const l = (label || "").toLowerCase();
  if (l.includes("mobile") || l.includes("cell")) return "mobile";
  if (l.includes("fax")) return "fax";
  if (l.includes("home")) return "home";
  if (l.includes("work")) return "work";
  return "other";
}

function rowsToRecords(header, rows) {
  const hmap = new Map(header.map((h) => [normKey(h), h]));
  const colFirst = pickCol(hmap, FIRST_KEYS);
  const colLast = pickCol(hmap, LAST_KEYS);
  const colFull = pickCol(hmap, FULLNAME_KEYS);
  const colComp = pickCol(hmap, COMPANY_KEYS);
  const colTitle = pickCol(hmap, TITLE_KEYS);
  const colDept = pickCol(hmap, DEPT_KEYS);
  const colNotes = pickCol(hmap, NOTES_KEYS);

  const googlePhones = googlePairedColumns(header, "Phone");
  const googleEmails = [...googlePairedColumns(header, "E-mail"), ...googlePairedColumns(header, "Email")];

  const used = new Set([colFirst, colLast, colFull, colComp, colTitle, colDept, colNotes].filter(Boolean));
  googlePhones.forEach((p) => { used.add(p.value); used.add(p.type); });
  googleEmails.forEach((p) => { used.add(p.value); used.add(p.type); });

  const faxCols = [], mobileCols = [], homeCols = [], workCols = [], phoneCols = [], emailCols = [];
  for (const h of header) {
    if (used.has(h)) continue;
    const nk = normKey(h);
    if (FAX_HINT.some((x) => nk.includes(x))) faxCols.push(h);
    else if (MOBILE_HINT.some((x) => nk.includes(x))) mobileCols.push(h);
    else if (HOME_HINT.some((x) => nk.includes(x))) homeCols.push(h);
    else if (WORK_HINT.some((x) => nk.includes(x))) workCols.push(h);
    else if (PHONE_HINT.some((x) => nk.includes(x))) phoneCols.push(h);
    else if (EMAIL_HINT.some((x) => nk.includes(x))) emailCols.push(h);
  }

  const records = rows
    .map((row) => {
      const g = (col) => (col ? String(row[col] ?? "").trim() : "");
      let first = g(colFirst), last = g(colLast);
      if (!first && !last && colFull) {
        const s = splitName(g(colFull));
        first = s.first;
        last = s.last;
      }
      const emails = [];
      for (const e of googleEmails) { const v = g(e.value); if (v) emails.push(v); }
      for (const c of emailCols) { const v = g(c); if (v) emails.push(v); }

      const phones = [];
      for (const p of googlePhones) {
        const num = normNumber(g(p.value));
        if (num) phones.push({ type: phoneTypeFromLabel(g(p.type)), number: num });
      }
      for (const c of mobileCols) { const num = normNumber(g(c)); if (num) phones.push({ type: "mobile", number: num }); }
      for (const c of faxCols) { const num = normNumber(g(c)); if (num) phones.push({ type: "fax", number: num }); }
      for (const c of homeCols) { const num = normNumber(g(c)); if (num) phones.push({ type: "home", number: num }); }
      for (const c of workCols) { const num = normNumber(g(c)); if (num) phones.push({ type: "work", number: num }); }
      for (const c of phoneCols) { const num = normNumber(g(c)); if (num) phones.push({ type: "other", number: num }); }

      return { firstName: first, lastName: last, company: g(colComp), title: g(colTitle), department: g(colDept), emails: [...new Set(emails)], phones, notes: g(colNotes) };
    })
    .filter((r) => r.firstName || r.lastName || r.company || r.emails.length || r.phones.length);

  if (records.length === 0) throw userErr("Keine verwertbaren Kontakte in dieser Tabelle gefunden.");
  return records;
}

function recordsToRows(records) {
  return records.map((r) => {
    const byType = (t) => (r.phones || []).filter((p) => p.type === t).map((p) => p.number);
    return {
      FirstName: r.firstName || "",
      LastName: r.lastName || "",
      Company: r.company || "",
      Title: r.title || "",
      Department: r.department || "",
      "Email 1": (r.emails || [])[0] || "",
      "Email 2": (r.emails || [])[1] || "",
      Mobile: byType("mobile")[0] || "",
      Home: byType("home")[0] || "",
      Work: byType("work")[0] || byType("other")[0] || "",
      Fax: byType("fax")[0] || "",
      Notes: r.notes || "",
    };
  });
}

// --- Dedupe ---

// Merges records that share the same normalized (first + last + company) — the common shape of a
// duplicate from combining two exports — keeping every distinct email/phone from both.
function dedupeRecords(records) {
  const groups = new Map();
  records.forEach((r, i) => {
    const key = `${(r.firstName || "").toLowerCase().trim()}|${(r.lastName || "").toLowerCase().trim()}|${(r.company || "").toLowerCase().trim()}`;
    const k = key === "||" ? `__unique_${i}` : key;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  });
  const merged = [];
  let mergedCount = 0;
  for (const group of groups.values()) {
    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }
    mergedCount += group.length - 1;
    const base = { ...group[0] };
    const emails = new Set(base.emails || []);
    const phoneNums = new Set((base.phones || []).map((p) => p.number));
    const phones = [...(base.phones || [])];
    for (const other of group.slice(1)) {
      for (const e of other.emails || []) emails.add(e);
      for (const p of other.phones || []) {
        if (!phoneNums.has(p.number)) {
          phoneNums.add(p.number);
          phones.push(p);
        }
      }
      base.title = base.title || other.title;
      base.department = base.department || other.department;
      base.notes = [base.notes, other.notes].filter(Boolean).join(" / ");
    }
    base.emails = [...emails];
    base.phones = phones;
    merged.push(base);
  }
  return { records: merged, mergedCount };
}

// E.164 from normNumber's German-normalized output ("0..." national or "00..." international).
function toE164(normalized) {
  if (!normalized) return "";
  if (normalized.startsWith("00")) return "+" + normalized.slice(2);
  if (normalized.startsWith("0")) return "+49" + normalized.slice(1);
  return normalized;
}

// --- Orchestration ---

const FORMAT_EXT = { vcard: "vcf", csv: "csv", xlsx: "xlsx", ldif: "ldif" };

async function parseToRecords(buf, ext) {
  const e = (ext || "").toLowerCase().replace(/^\./, "");
  if (e === "vcf" || e === "vcard") return parseVCard(buf.toString("utf8"));
  if (e === "ldif") return parseLDIF(buf.toString("utf8"));
  if (["xlsx", "xls", "xlsm"].includes(e)) {
    const { header, rows } = await parseXlsxBuffer(buf);
    if (!header) throw userErr("Diese Tabelle braucht eine Kopfzeile (Vorname/Nachname/E-Mail o. ä.).");
    return rowsToRecords(header, rows);
  }
  if (e === "csv") {
    const { header, rows } = parseCsvBuffer(buf);
    if (!header) throw userErr("Diese CSV-Datei braucht eine Kopfzeile (Vorname/Nachname/E-Mail o. ä.).");
    return rowsToRecords(header, rows);
  }
  throw userErr(`Dateityp .${e || "?"} wird nicht unterstützt.`);
}

async function buildFromRecords(records, targetFormat, opts = {}) {
  if (targetFormat === "vcard") return { buf: Buffer.from(buildVCard(records, opts.version), "utf8"), ext: FORMAT_EXT.vcard };
  if (targetFormat === "ldif") return { buf: Buffer.from(buildLDIF(records), "utf8"), ext: FORMAT_EXT.ldif };
  if (targetFormat === "csv" || targetFormat === "xlsx") {
    const rows = recordsToRows(records);
    const dataformats = require("./dataformats");
    return { buf: await dataformats.buildOutput(rows, targetFormat), ext: FORMAT_EXT[targetFormat] };
  }
  throw userErr("Ungültiges Zielformat.");
}

module.exports = {
  parseVCard, buildVCard, parseLDIF, buildLDIF, rowsToRecords, recordsToRows,
  dedupeRecords, toE164, parseToRecords, buildFromRecords,
};
