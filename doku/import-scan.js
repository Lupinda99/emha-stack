// Parses a network-scan export (Advanced IP Scanner: File > Save as... > .csv or .xml) into a
// flat list of candidate devices for the general_devices import-preview flow. Also guesses a
// device type from the MAC vendor/manufacturer string, purely as a starting suggestion — the
// admin reviews and corrects every row before anything is written to the database.
const { parse: parseCsvSync } = require("csv-parse/sync");
const { XMLParser } = require("fast-xml-parser");
const iconv = require("iconv-lite");

function normKey(h) {
  return (h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const IP_KEYS = ["ip", "ipaddress", "ipadresse"].map(normKey);
const NAME_KEYS = ["name", "hostname", "hostname", "computername", "netbiosname", "devicename", "geraetename"].map(normKey);
const MAC_KEYS = ["mac", "macaddress", "macadresse", "hardwareaddress", "physicaladdress"].map(normKey);
const MANUFACTURER_KEYS = ["manufacturer", "hersteller", "vendor"].map(normKey);
const STATUS_KEYS = ["status", "alive", "online", "state"].map(normKey);
const COMMENT_KEYS = ["comment", "comments", "kommentar", "kommentare", "notiz", "notes", "bemerkung"].map(normKey);

const MAC_RE = /^[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}$/;
const DEAD_STATUS_VALUES = new Set(["dead", "offline", "0", "false", "nichterreichbar", "nicht erreichbar", "aus"]);

function normalizeMac(raw) {
  const s = (raw || "").trim();
  if (!MAC_RE.test(s)) return "";
  return s.replace(/-/g, ":").toUpperCase();
}

// Case-insensitive substring match against the manufacturer/MAC-vendor string, first hit wins.
// Deliberately conservative for ambiguous vendors (plain "Dell"/"HP"/"Lenovo" could be a laptop
// just as easily as a server) — those fall through to "Sonstiges" rather than guessing wrong with
// false confidence; the admin corrects it in the review step either way.
const TYPE_RULES = [
  ["securepoint", "Firewall"],
  ["fortinet", "Firewall"],
  ["sophos", "Firewall"],
  ["watchguard", "Firewall"],
  ["sonicwall", "Firewall"],
  ["barracuda", "Firewall"],
  ["lanner", "Firewall/Appliance"],
  ["advantech", "Firewall/Appliance"],
  ["aaeon", "Firewall/Appliance"],
  ["avm audiovisuelles", "Router"],
  ["bintec", "Router"],
  ["supermicro", "Server"],
  ["super micro", "Server"],
  ["dell emc", "Server"],
  ["netapp", "Server/Storage"],
  ["synology", "NAS"],
  ["qnap", "NAS"],
  ["vmware", "Server (VM)"],
  ["hewlett packard enterprise", "Server"],
  ["hpe", "Server"],
  ["mikrotik", "Router"],
  ["ubiquiti", "Netzwerkgerät (Ubiquiti)"],
  ["cisco", "Switch/Router"],
  ["juniper", "Switch/Router"],
  ["extreme networks", "Switch"],
  ["aruba", "Switch/Access Point"],
  ["netgear", "Netzwerkgerät"],
  ["tp-link", "Netzwerkgerät"],
  ["d-link", "Netzwerkgerät"],
  ["zyxel", "Netzwerkgerät"],
  ["apc", "USV"],
  ["eaton", "USV"],
  ["tripp lite", "USV"],
  ["axis communications", "Kamera"],
  ["hikvision", "Kamera"],
  ["dahua", "Kamera"],
  ["xerox", "Drucker"],
  ["canon", "Drucker"],
  ["brother", "Drucker"],
  ["kyocera", "Drucker"],
  ["konica minolta", "Drucker"],
  ["ricoh", "Drucker"],
  ["epson", "Drucker"],
  ["lexmark", "Drucker"],
  ["poly", "Telefon (VoIP)"],
  ["polycom", "Telefon (VoIP)"],
  ["yealink", "Telefon (VoIP)"],
  ["snom", "Telefon (VoIP)"],
  ["gigaset", "Telefon (VoIP)"],
  ["grandstream", "Telefon (VoIP)"],
  ["raspberry pi", "Sonstiges (Raspberry Pi)"],
  ["apple", "Sonstiges (Apple)"],
  // Ergänzt 2026-09-16 anhand der Hersteller, die im ersten echten Import tatsächlich vorkamen:
  // von 61 Geräten ohne Typ ließ sich mit der Liste davor genau EINES einordnen, obwohl der
  // Hersteller bei 40 davon bekannt war — die Regeln kannten schlicht die falschen Firmen.
  // Kassen/Zahlung/Waagen stehen hier bewusst weit oben: in einer Bäckerei ist das die Mehrheit
  // der Geräte, die weder im AD noch im RMM auftauchen.
  ["vectron", "Kassensystem"],
  ["sunmi", "Kassensystem"],
  ["pax computer", "Kartenterminal"],
  ["ingenico", "Kartenterminal"],
  ["verifone", "Kartenterminal"],
  ["bizerba", "Waage"],
  ["ishida", "Waage"],
  ["mettler-toledo", "Waage"],
  ["zebra technologies", "Drucker (Etiketten)"],
  ["reolink", "Kamera"],
  ["mobotix", "Kamera"],
  ["ubnt", "Netzwerkgerät (Ubiquiti)"],
  ["cyberpower", "USV"],
  ["buffalo", "NAS"],
  ["western digital", "NAS"],
  ["la crosse", "Sensor/Wetterstation"],
  ["espressif", "Sensor/IoT"],
  ["allterco", "Sensor/IoT (Shelly)"],
  ["sma ", "Wechselrichter (Solar)"],
  ["fronius", "Wechselrichter (Solar)"],
  ["amazon technologies", "Sonstiges (Amazon)"],
  ["google", "Sonstiges (Google)"],
  ["sonos", "Sonstiges (Audio)"],
  ["samsung", "Sonstiges (Samsung)"],
  ["lenovo", "PC"],
  ["longcheer", "Mobilgerät"],
];

// MAC-Präfixe, die mehr verraten als der Herstellername: 00:15:5D ist der Bereich, den Hyper-V
// seinen virtuellen Netzwerkkarten gibt — als Hersteller steht dort nur "Microsoft Corporation",
// was für sich genommen alles Mögliche sein könnte.
const MAC_PREFIX_RULES = [["00:15:5D", "Server (VM)"], ["00:50:56", "Server (VM)"], ["00:0C:29", "Server (VM)"], ["08:00:27", "Server (VM)"]];

function guessDeviceType(manufacturer, mac) {
  const prefix = String(mac || "").toUpperCase().slice(0, 8);
  if (prefix) {
    for (const [needle, type] of MAC_PREFIX_RULES) {
      if (prefix === needle) return type;
    }
  }
  const m = (manufacturer || "").toLowerCase();
  if (!m) return "";
  for (const [needle, type] of TYPE_RULES) {
    if (m.includes(needle)) return type;
  }
  return "";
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

// Windows export tools (Advanced IP Scanner included) commonly write CSV as UTF-16LE with a BOM
// rather than UTF-8 — check for that first, then fall back to the same UTF-8/windows-1252
// detection already used for the contacts-import feature in convert/contacts.js.
function decodeBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return buf.subarray(2).swap16().toString("utf16le");
  }
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const body = hasBom ? buf.subarray(3) : buf;
  if (isValidUtf8(body)) return body.toString("utf8");
  return iconv.decode(body, "windows-1252");
}

function sniffDelimiter(sample) {
  const candidates = [";", ",", "\t", "|"];
  const firstLine = sample.split(/\r?\n/, 1)[0] || "";
  let best = ";";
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

function rowFromFields(fields) {
  const ip = fields.ip || "";
  const mac = normalizeMac(fields.mac || "");
  if (!ip && !mac) return null;
  const status = (fields.status || "").trim();
  // Only drop a row for an unambiguous "this is gone" status. Advanced IP Scanner's own most
  // common non-alive status is "Keine Reaktion" ("no response") — real exports show this on a
  // large fraction of otherwise perfectly real devices (anything that blocks ping/ARP-probing),
  // so it must NOT be treated as dead. Surfacing the raw status to the review screen instead lets
  // the admin judge case by case.
  if (status && DEAD_STATUS_VALUES.has(status.toLowerCase())) return null;
  const manufacturer = (fields.manufacturer || "").trim();
  return {
    ip,
    name: (fields.name || "").trim(),
    mac,
    manufacturer,
    status,
    comment: (fields.comment || "").trim(),
    suggestedType: guessDeviceType(manufacturer, mac),
  };
}

function parseCsv(buf) {
  const text = decodeBuffer(buf);
  const delimiter = sniffDelimiter(text.slice(0, 4096));
  const records = parseCsvSync(text, {
    delimiter,
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
    bom: true,
  });
  const rows = [];
  for (const record of records) {
    const headerMap = new Map();
    for (const key of Object.keys(record)) headerMap.set(normKey(key), record[key]);
    const pick = (keys) => {
      for (const k of keys) if (headerMap.has(k) && headerMap.get(k)) return headerMap.get(k);
      return "";
    };
    const row = rowFromFields({
      ip: pick(IP_KEYS),
      name: pick(NAME_KEYS),
      mac: pick(MAC_KEYS),
      manufacturer: pick(MANUFACTURER_KEYS),
      status: pick(STATUS_KEYS),
      comment: pick(COMMENT_KEYS),
    });
    if (row) rows.push(row);
  }
  return rows;
}

// Advanced IP Scanner's exact XML element/attribute names aren't pinned down here, so this walks
// the whole parsed tree generically instead of matching fixed tag names: any object carrying a
// MAC-shaped value (in its own attributes/children, case-insensitively keyed) is treated as one
// device record. Tolerates whatever the real schema turns out to be, at the cost of being a bit
// more permissive than a schema-exact parser would be.
function parseXml(buf) {
  const text = decodeBuffer(buf);
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });
  const doc = parser.parse(text);
  const rows = [];

  function flatten(node) {
    if (Array.isArray(node)) {
      for (const item of node) flatten(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    const headerMap = new Map();
    let hasMacLike = false;
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === "object") continue; // descend into these separately below
      const nk = normKey(key);
      headerMap.set(nk, String(val ?? ""));
      if (MAC_KEYS.includes(nk) && MAC_RE.test(String(val || "").trim())) hasMacLike = true;
    }
    if (hasMacLike) {
      const pick = (keys) => {
        for (const k of keys) if (headerMap.has(k) && headerMap.get(k)) return headerMap.get(k);
        return "";
      };
      const row = rowFromFields({
        ip: pick(IP_KEYS),
        name: pick(NAME_KEYS),
        mac: pick(MAC_KEYS),
        manufacturer: pick(MANUFACTURER_KEYS),
        status: pick(STATUS_KEYS),
        comment: pick(COMMENT_KEYS),
      });
      if (row) rows.push(row);
    }
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === "object") flatten(val);
    }
  }

  flatten(doc);
  return rows;
}

function stripTags(html) {
  return html.replace(/<[^>]*>/g, "");
}

function decodeHtmlEntities(s) {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function cellText(raw) {
  return decodeHtmlEntities(stripTags(raw)).replace(/\s+/g, " ").trim();
}

// Advanced IP Scanner's "File > Save as... > HTML" export: one <table>, a header row of <th>
// (Status/Name/IP/Hersteller/MAC-Adresse/Kommentare — exact wording is locale-dependent, matched
// via the same header-key tables as the CSV path), then per device a data <tr> with one <td> per
// header column, immediately followed by zero or more separate "service detail" <tr> rows (open
// ports, Radmin/HTTP probe results) that belong to the device above but aren't devices
// themselves. Those are distinguished from data rows purely by column count (they render as one
// or two <td> total, one of them colspanned) rather than by hardcoding a CSS class name, since a
// different Advanced IP Scanner version could easily use different class names for the same shape.
function parseHtml(buf) {
  const text = decodeBuffer(buf);
  const trMatches = [...text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (trMatches.length === 0) return [];

  let headerCells = null;
  let dataStart = 0;
  for (let i = 0; i < trMatches.length; i++) {
    const ths = [...trMatches[i][1].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => normKey(cellText(m[1])));
    if (ths.length > 0) {
      headerCells = ths;
      dataStart = i + 1;
      break;
    }
  }
  if (!headerCells) return [];

  const colIndex = (keys) => {
    for (const k of keys) {
      const idx = headerCells.indexOf(k);
      if (idx !== -1) return idx;
    }
    return -1;
  };
  const ipIdx = colIndex(IP_KEYS);
  const nameIdx = colIndex(NAME_KEYS);
  const macIdx = colIndex(MAC_KEYS);
  const manufacturerIdx = colIndex(MANUFACTURER_KEYS);
  const statusIdx = colIndex(STATUS_KEYS);
  const commentIdx = colIndex(COMMENT_KEYS);

  const rows = [];
  for (let i = dataStart; i < trMatches.length; i++) {
    const tds = [...trMatches[i][1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cellText(m[1]));
    if (tds.length !== headerCells.length) continue; // a service-detail row, not a device
    const get = (idx) => (idx >= 0 && idx < tds.length ? tds[idx] : "");
    const row = rowFromFields({
      ip: get(ipIdx),
      name: get(nameIdx),
      mac: get(macIdx),
      manufacturer: get(manufacturerIdx),
      status: get(statusIdx),
      comment: get(commentIdx),
    });
    if (row) rows.push(row);
  }
  return rows;
}

function parseScanFile(buf, ext) {
  const head = buf.subarray(0, 300).toString("utf8").toLowerCase();
  let format;
  if (ext === "html" || ext === "htm") format = "html";
  else if (ext === "xml") format = "xml";
  else if (ext === "csv" || ext === "txt") format = "csv";
  else if (head.includes("<!doctype html") || head.includes("<html")) format = "html";
  else if (head.trim().startsWith("<")) format = "xml";
  else format = "csv";
  const rows = format === "html" ? parseHtml(buf) : format === "xml" ? parseXml(buf) : parseCsv(buf);
  // A device can legitimately appear twice in a raw scan (multiple NICs sharing one hostname,
  // or a rescan appended to the same export) — de-dupe by MAC (falling back to IP when a row has
  // no MAC at all) so the review screen doesn't show the same physical device twice.
  const seen = new Set();
  const deduped = [];
  for (const row of rows) {
    const key = row.mac || `ip:${row.ip}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }
  return { count: deduped.length, rows: deduped };
}

// Re-Scan support: match each scanned row against already-documented devices (by MAC — the only
// identifier a scan and a stored device can be reliably matched on) and mark whether it's brand
// new, matches an existing device with no changes, or matches one whose IP/name now disagree with
// what's on file. Only IP and name are ever compared/updatable this way — every other column
// (Passwort, Standort, Benutzername, Betriebssystem, Bemerkungen, Gerätetyp) is admin-maintained
// and a scan has no opinion on it, so a re-scan must never touch those.
function diffAgainstExisting(rows, existingDevices) {
  const byMac = new Map();
  for (const d of existingDevices) {
    if (d.mac_adresse) byMac.set(d.mac_adresse.toUpperCase(), d);
  }
  return rows.map((row) => {
    const existing = row.mac ? byMac.get(row.mac) : null;
    // Named matchStatus, not status — row.status is already taken by the scanner's own
    // alive/no-response reading (see rowFromFields), and silently overwriting that here was a
    // real bug: the review screen showed literally "new"/"changed"/"unchanged" in the Status
    // column instead of "On"/"Keine Reaktion".
    if (!existing) return { ...row, matchStatus: "new" };
    const changes = {};
    if (row.ip && row.ip !== existing.ip_adresse) changes.ip = { old: existing.ip_adresse, new: row.ip };
    if (row.name && row.name !== existing.name) changes.name = { old: existing.name, new: row.name };
    const matchStatus = Object.keys(changes).length > 0 ? "changed" : "unchanged";
    return { ...row, matchStatus, existingId: existing.id, changes };
  });
}

module.exports = { parseScanFile, guessDeviceType, normalizeMac, diffAgainstExisting };
