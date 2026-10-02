// Parses a "Geräte"-export from the customer's RMM tool (not every customer has one, but many
// do — a German-labeled CSV: Organisation/Standort/Anzeigename/Typ/Gerätefunktion/IP/MAC/OS/
// Domain/Seriennummer/Prozessor/Speicher/Garantie/letzte Anmeldung, one row per managed device).
// Much richer than a plain network scan (OS, domain, serial, warranty, disk usage, last-seen) —
// and critically, "Letzte Anmeldung" ("DOMAIN\username") tells us exactly who last used each
// device, which is used to auto-suggest a user↔device link on import (see mergeDeviceSources in
// windows-import.js's merged-import route).
const { parse: parseCsvSync } = require("csv-parse/sync");
const iconv = require("iconv-lite");
const { importDate } = require("./lib/import-date");

function normKey(h) {
  return (h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function s(v) {
  return String(v ?? "").trim();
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

function decodeBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  if (isValidUtf8(buf)) return buf.toString("utf8");
  return iconv.decode(buf, "windows-1252");
}

function sniffDelimiter(sample) {
  const firstLine = sample.split(/\r?\n/, 1)[0] || "";
  const candidates = [",", ";", "\t"];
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

// "Windows Desktop" -> "PC", "Windows Laptop" -> "Notebook", "Windows Server" -> "Server" — the
// RMM's own "Gerätefunktion"/"Typ" wording observed so far; anything unrecognized is passed
// through as-is rather than dropped, since it's still a useful hint even if not one of these three.
const TYPE_MAP = {
  "windows desktop": "PC",
  "windows laptop": "Notebook",
  "windows server": "Server",
  "mac": "Mac",
  "linux": "Linux-Gerät",
};
function mapDeviceType(raw) {
  const key = (raw || "").toLowerCase().trim();
  return TYPE_MAP[key] || s(raw);
}

// A handful of vendor tools write a literal placeholder instead of leaving a serial/asset field
// blank — treat those the same as empty rather than polluting every device's Bemerkungen with
// "Seriennummer: Default string" on every single machine that doesn't report a real one.
const PLACEHOLDER_VALUES = new Set([
  "default string", "to be filled by o.e.m.", "none", "unbekannt", "unknown", "n/a", "",
]);
function realValue(v) {
  const t = s(v);
  return PLACEHOLDER_VALUES.has(t.toLowerCase()) ? "" : t;
}

function firstOf(commaList) {
  return s((commaList || "").split(",")[0]);
}

// "DOMAIN\username" or "WORKGROUP\Administrator" -> "username" (the part after the last
// backslash) — this is what gets fuzzy-matched against it_users.benutzer for auto-linking.
// Deliberately not filtered for generic names like "administrator" here — an unmatched or
// ambiguous name just fails to link later, same as any other auto-link miss.
function lastLogonUsername(raw) {
  const text = s(raw);
  if (!text) return "";
  const idx = text.lastIndexOf("\\");
  return idx === -1 ? text : text.slice(idx + 1).trim();
}

function parseRmmExport(buf) {
  const text = decodeBuffer(buf);
  const delimiter = sniffDelimiter(text.slice(0, 4096));
  let records;
  try {
    records = parseCsvSync(text, {
      delimiter,
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
      bom: true,
    });
  } catch (err) {
    throw new Error("CSV-Datei konnte nicht gelesen werden — ist es ein gültiger RMM-Export?");
  }

  const devices = [];
  for (const record of records) {
    const headerMap = new Map();
    for (const key of Object.keys(record)) headerMap.set(normKey(key), record[key]);
    const get = (...keys) => {
      for (const k of keys) {
        const nk = normKey(k);
        if (headerMap.has(nk) && headerMap.get(nk)) return headerMap.get(nk);
      }
      return "";
    };

    const name = s(get("Anzeigename", "Systemname", "Name"));
    if (!name) continue;

    const macList = s(get("Mac-Adressen", "MacAdressen", "MAC"))
      .split(",")
      .map((m) => m.trim().toUpperCase())
      .filter(Boolean);

    const make = realValue(get("Gerät Make", "GerätMake"));
    const model = realValue(get("Gerätemodell"));
    const serial = realValue(get("BIOS-Seriennummer", "Seriennummer"));
    const warrantyEnd = s(get("Enddatum der Garantie_Formatiert", "EnddatumDerGarantieFormatiert"));
    const os = [s(get("Name des Betriebssystems", "NameDesBetriebssystems")), s(get("OS-Architektur", "OSArchitektur"))]
      .filter(Boolean)
      .join(", ");

    // Kept to just the static hardware facts (make/model, serial, warranty) that are actually
    // worth looking up later — CPU, RAM, disk usage % and "zuletzt online" were dropped: they
    // change constantly (or are one click away in the RMM tool itself) and only made this column
    // an unreadable wall of text on every row.
    const bemerkungenParts = [
      [make, model].filter(Boolean).join(" "),
      serial ? `SN: ${serial}` : "",
      warrantyEnd ? `Garantie bis: ${warrantyEnd}` : "",
    ].filter(Boolean);

    devices.push({
      name,
      ip_adresse: firstOf(get("IPv4-Adressen", "IPv4Adressen", "IP-Adressen")),
      mac_adresse: macList[0] || "",
      macList,
      os,
      geraetetyp: mapDeviceType(get("Gerätefunktion", "Typ")),
      standort: s(get("Standort")),
      bemerkungen: bemerkungenParts.join(" · "),
      // Hardwarealter (Migration 073): nur, wenn der Export eine Kaufdatum-Spalte hat und sie ein echtes Datum enthält.
      anschaffungsdatum: importDate(get("Kaufdatum", "Anschaffungsdatum", "Kaufdatum_Formatiert", "KaufdatumFormatiert")),
      lastLogonUser: lastLogonUsername(get("Letzte Anmeldung", "LetzteAnmeldung")),
    });
  }

  // De-dupe by MAC (any NIC in common), falling back to normalized name — an RMM agent can
  // legitimately re-report the same device across export runs.
  const seen = new Set();
  const deduped = [];
  for (const d of devices) {
    const key = d.macList[0] || `name:${d.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(d);
  }
  return { count: deduped.length, devices: deduped };
}

module.exports = { parseRmmExport };
