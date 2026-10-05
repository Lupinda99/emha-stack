"use strict";
// hardware-inventory.js — Inventar-Tiefe ab Agent 2.9 (Spec agent-29 Paket A): der Block `hardware` im
// Vollinventar (Formatversion 4, agent/Emha.Collector/Core/HardwareParse.cs, agent/README.md §2.9).
//
// REIN: keine Datenbank, keine Uhr außer dem übergebenen `now`, keine node_modules.
//
//   normalizeHardware(raw)   ablehnend/begrenzend VOR dem Speichern (Bauregel 16): kein Objekt oder größer
//                            als MAX_BYTES → null (Block verworfen, das übrige Inventar bleibt); sonst Feld für
//                            Feld bereinigt — was nicht passt, wird null bzw. fällt weg, Listen werden gekürzt,
//                            unbekannte Schlüssel fallen weg (vorwärtsverträglich, nichts Unerwartetes landet
//                            in der Datenbank). Gespeichert wird nur das Ergebnis (rmm_device_hardware,
//                            Migration 080, und dieselbe bereinigte Form im Rohinventar).
//   snapshotFields(data)     die Felder für dynamische Gruppen (hw.*, sw.*) und Checks.
//   tpmWord / entraWord      Wörter statt Codes — dieselben in Gruppenregeln, Bericht und Oberfläche.
//   estimateAge(data, …)     Hardwarealter aus BIOS-Datum bzw. Monitor-Baujahr, nur ohne Anschaffungsdatum
//                            und immer als „geschätzt“ gekennzeichnet.
//   eventLists(data)         Fingerabdrücke für die Zeitleiste (Speicherriegel, Platten, Monitore).
//
// Agenten vor 2.9 schicken den Block nicht: es bleibt beim zuletzt gemeldeten Stand (oder bei keinem),
// die Oberfläche sagt „nicht gemeldet (ab Agent 2.9)“.

const net = require("net");

const MIN_AGENT = "2.9.0";
const NOT_REPORTED = "nicht gemeldet (ab Agent 2.9)";
const MAX_BYTES = 256 * 1024;
const LIMITS = Object.freeze({
  slots: 64, disks: 32, nics: 32, ips: 8, monitors: 16, usb: 100, browsers: 10, net: 40, java: 20, features: 300,
  storeApps: 300, notes: 30, text: 200, name: 120, short: 60, version: 40,
});
const MEDIA_TYPES = new Set(["SSD", "HDD", "NVMe", "SCM", ""]);
const USB_CLASSES = new Set(["hub", "storage", "hid", "printer", "audio", "other"]);
const ENTRA_JOINS = new Set(["azureAd", "hybrid", "workplace", "none"]);
const FIRMWARE_TYPES = new Set(["UEFI", "BIOS", ""]);
const PARTS = Object.freeze(["cpu", "memory", "disks", "nics", "bios", "tpm", "secureBoot", "battery", "monitors", "usb", "entra", "os", "lastLogon"]);
const NOTE_KEY_RE = /^[A-Za-z][A-Za-z0-9.]{0,39}$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Text: nur Zeichenketten, Steuerzeichen raus, Leerraum zusammengefasst, gekürzt.
function text(v, max = LIMITS.text) {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max) : s;
}
const textOrNull = (v, max) => (typeof v === "string" ? text(v, max) || null : null);
// Kurzer Text nach festem Muster — nur echte Zeichenketten. String(v) ließe ein Feld ["3.3"] durch und
// speicherte dann die Liste statt des Textes.
const matching = (v, re) => (typeof v === "string" && re.test(v) ? v : "");
// Ganze bzw. gebrochene Zahl in [min, max], sonst null.
function int(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max ? v : null;
}
function num(v, min, max, digits = 1) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
const bool = (v) => (typeof v === "boolean" ? v : null);

function validDay(v) {
  const s = typeof v === "string" ? v.trim() : "";
  const m = DAY_RE.exec(s);
  if (!m) return "";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || y < 1980 || y > 2100) return "";
  return s;
}
// ISO-Zeitpunkt (der Agent schreibt „…Z“), nicht mehr als eine Stunde in der Zukunft; sonst null.
function isoTime(v, now) {
  if (typeof v !== "string" || v.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t > Number(now) + 3600000 || t < Date.UTC(1980, 0, 1)) return null;
  return new Date(t).toISOString();
}
function list(v, max, map) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const item of v) {
    if (out.length >= max) break;
    const x = map(item);
    if (x !== null && x !== undefined) out.push(x);
  }
  return out;
}
const versionText = (v) => text(v, LIMITS.version);

function cpu(raw) {
  if (!isObj(raw)) return null;
  const name = text(raw.name, LIMITS.name);
  const out = {
    name,
    cores: int(raw.cores, 1, 4096),
    logicalProcessors: int(raw.logicalProcessors, 1, 8192),
    maxClockMHz: int(raw.maxClockMHz, 1, 100000),
    sockets: int(raw.sockets, 1, 64),
  };
  return name || out.cores ? out : null;
}

function memory(raw) {
  if (!isObj(raw)) return null;
  const slots = list(raw.slots, LIMITS.slots, (s) => (isObj(s) ? {
    bankLabel: text(s.bankLabel, LIMITS.short * 2),
    capacityGb: num(s.capacityGb, 0, 65536),
    speedMHz: int(s.speedMHz, 1, 100000),
    manufacturer: text(s.manufacturer, LIMITS.short),
    partNumber: text(s.partNumber, LIMITS.short),
  } : null)) || [];
  return { totalGb: num(raw.totalGb, 0, 1048576), slotsTotal: int(raw.slotsTotal, 1, 1000), slots };
}

function disk(d) {
  if (!isObj(d)) return null;
  const model = text(d.model, LIMITS.name);
  const mediaType = typeof d.mediaType === "string" && MEDIA_TYPES.has(d.mediaType) ? d.mediaType : "";
  return {
    model, serial: text(d.serial, 80), sizeGb: num(d.sizeGb, 0, 10000000, 0), mediaType,
    busType: text(d.busType, 30), firmware: text(d.firmware, LIMITS.version),
  };
}

function ip(v, family) {
  if (typeof v !== "string" || v.length > 45) return null;
  const s = v.trim();
  return net.isIP(s) === family ? s : null;
}

function nic(n) {
  if (!isObj(n)) return null;
  const mac = typeof n.mac === "string" && MAC_RE.test(n.mac.trim().toUpperCase()) ? n.mac.trim().toUpperCase() : "";
  return {
    name: text(n.name, LIMITS.name), description: text(n.description, LIMITS.text), mac,
    ipv4: list(n.ipv4, LIMITS.ips, (x) => ip(x, 4)) || [],
    ipv6: list(n.ipv6, LIMITS.ips, (x) => ip(x, 6)) || [],
    dhcp: bool(n.dhcp), speedMbps: int(n.speedMbps, 0, 10000000), up: n.up === true, driverVersion: text(n.driverVersion, LIMITS.short),
  };
}

function bios(raw) {
  if (!isObj(raw)) return null;
  return {
    vendor: text(raw.vendor, LIMITS.name), version: text(raw.version, 80), releaseDate: validDay(raw.releaseDate),
    smbiosVersion: matching(raw.smbiosVersion, /^\d{1,2}\.\d{1,2}$/),
    firmwareType: typeof raw.firmwareType === "string" && FIRMWARE_TYPES.has(raw.firmwareType) ? raw.firmwareType : "",
  };
}

function tpm(raw) {
  if (!isObj(raw) || typeof raw.present !== "boolean") return null;
  return {
    present: raw.present,
    version: matching(raw.version, /^\d\.\d{1,2}$/),
    ready: raw.present ? bool(raw.ready) : false,
    manufacturer: text(raw.manufacturer, 20),
  };
}

function battery(raw) {
  if (!isObj(raw) || typeof raw.present !== "boolean") return null;
  if (!raw.present) return { present: false, designCapacity: null, fullChargeCapacity: null, cycleCount: null, healthPercent: null };
  return {
    present: true,
    designCapacity: int(raw.designCapacity, 1, 10000000),
    fullChargeCapacity: int(raw.fullChargeCapacity, 0, 10000000),
    cycleCount: int(raw.cycleCount, 0, 100000),
    healthPercent: int(raw.healthPercent, 0, 100),
  };
}

function monitor(m) {
  if (!isObj(m)) return null;
  const out = {
    manufacturer: text(m.manufacturer, LIMITS.short), model: text(m.model, LIMITS.short), serial: text(m.serial, LIMITS.short),
    yearOfManufacture: int(m.yearOfManufacture, 1990, 2100), sizeInches: num(m.sizeInches, 1, 200),
  };
  return out.manufacturer || out.model ? out : null;
}

function usb(u) {
  if (!isObj(u)) return null;
  const vendorId = matching(u.vendorId, /^[0-9A-F]{4}$/i).toUpperCase();
  const productId = matching(u.productId, /^[0-9A-F]{4}$/i).toUpperCase();
  if (!vendorId || !productId) return null;
  return { name: text(u.name, LIMITS.name), vendorId, productId, class: USB_CLASSES.has(u.class) ? u.class : "other" };
}

function entra(raw) {
  if (!isObj(raw) || !ENTRA_JOINS.has(raw.joined)) return null;
  const guid = (v) => (typeof v === "string" && GUID_RE.test(v.trim()) ? v.trim().toLowerCase() : null);
  const joined = raw.joined;
  const member = joined !== "none";
  return {
    joined,
    tenantId: member ? guid(raw.tenantId) : null,
    tenantName: member ? textOrNull(raw.tenantName, LIMITS.name) : null,
    deviceId: member ? guid(raw.deviceId) : null,
  };
}

function os(raw, now) {
  if (!isObj(raw)) return null;
  const stringList = (v, max, len = LIMITS.name) => list(v, max, (x) => text(x, len) || null);
  return {
    edition: text(raw.edition, LIMITS.short),
    displayVersion: text(raw.displayVersion, 20),
    build: matching(raw.build, /^[0-9][0-9.]{0,29}$/),
    installDate: isoTime(raw.installDate, now),
    lastBootTime: isoTime(raw.lastBootTime, now),
    locale: matching(raw.locale, /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,3}$/),
    timeZone: text(raw.timeZone, 80),
    netVersions: stringList(raw.netVersions, LIMITS.net, LIMITS.short),
    powershellVersion: versionText(raw.powershellVersion),
    powershellCoreVersion: versionText(raw.powershellCoreVersion),
    officeVersion: versionText(raw.officeVersion),
    officeProduct: text(raw.officeProduct, LIMITS.name),
    browsers: list(raw.browsers, LIMITS.browsers, (b) => (isObj(b) && text(b.name, LIMITS.short) ? { name: text(b.name, LIMITS.short), version: versionText(b.version) } : null)),
    javaVersions: stringList(raw.javaVersions, LIMITS.java, LIMITS.short),
    windowsFeatures: stringList(raw.windowsFeatures, LIMITS.features),
    storeApps: list(raw.storeApps, LIMITS.storeApps, (a) => (isObj(a) && text(a.name, LIMITS.name)
      ? { name: text(a.name, LIMITS.name), version: versionText(a.version), publisher: text(a.publisher, LIMITS.name) } : null)),
  };
}

function lastLogon(raw, now) {
  if (!isObj(raw)) return null;
  const user = text(raw.user, 250);
  const at = isoTime(raw.at, now);
  return user && at ? { user, at } : null;
}

function notes(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (Object.keys(out).length >= LIMITS.notes) break;
    if (!NOTE_KEY_RE.test(k) || typeof v !== "string") continue;
    const t = text(v, LIMITS.text);
    if (t) out[k] = t;
  }
  return out;
}

// Ergebnis: bereinigter Block mit allen Teilen (null = nicht gemeldet/nicht lesbar) und collectedAt — oder
// null, wenn der Block abgelehnt wird (dann gilt weiter der zuletzt gespeicherte Stand).
function normalizeHardware(raw, { now = Date.now() } = {}) {
  if (!isObj(raw)) return null;
  let size;
  try {
    size = Buffer.byteLength(JSON.stringify(raw), "utf8");
  } catch {
    return null;
  }
  if (size > MAX_BYTES) return null;
  return {
    cpu: cpu(raw.cpu),
    memory: memory(raw.memory),
    disks: list(raw.disks, LIMITS.disks, disk),
    nics: list(raw.nics, LIMITS.nics, nic),
    bios: bios(raw.bios),
    tpm: tpm(raw.tpm),
    secureBoot: bool(raw.secureBoot),
    battery: battery(raw.battery),
    monitors: list(raw.monitors, LIMITS.monitors, monitor),
    usb: list(raw.usb, LIMITS.usb, usb),
    entra: entra(raw.entra),
    os: os(raw.os, now),
    lastLogon: lastLogon(raw.lastLogon, now),
    notes: notes(raw.notes),
    collectedAt: isoTime(raw.collectedAt, now),
  };
}

// --- Wörter ---------------------------------------------------------------------------------------

// TPM: bereit | nicht bereit | vorhanden (Bereitschaft unbekannt) | fehlt; null = nicht gemeldet/nicht lesbar.
function tpmWord(t) {
  if (!isObj(t) || typeof t.present !== "boolean") return null;
  if (!t.present) return "fehlt";
  if (t.ready === true) return "bereit";
  if (t.ready === false) return "nicht bereit";
  return "vorhanden";
}

const ENTRA_WORDS = Object.freeze({ azureAd: "entra", hybrid: "hybrid", workplace: "registriert", none: "keine" });
const ENTRA_LABELS = Object.freeze({
  azureAd: "Entra ID (Cloud)", hybrid: "Entra ID hybrid (mit Domäne)", workplace: "nur registriert (Arbeitsplatz)", none: "kein Beitritt",
});
function entraWord(e) {
  return isObj(e) && ENTRA_WORDS[e.joined] ? ENTRA_WORDS[e.joined] : null;
}

// Felder für dynamische Gruppen (device-groups.js hw.* / sw.*) und die Hardware-Checks. Ohne Block: {}.
function snapshotFields(data) {
  if (!isObj(data)) return { hw: {}, sw: {} };
  const hw = {};
  const tw = tpmWord(data.tpm);
  if (tw) hw.tpm = tw;
  if (typeof data.secureBoot === "boolean") hw.secureBoot = data.secureBoot;
  const ew = entraWord(data.entra);
  if (ew) hw.entra = ew;
  if (isObj(data.battery) && data.battery.present === true && Number.isInteger(data.battery.healthPercent)) hw.batteryHealth = data.battery.healthPercent;
  if (isObj(data.cpu) && data.cpu.name) hw.cpuName = data.cpu.name;
  const sw = {};
  if (isObj(data.os) && data.os.officeVersion) sw.officeVersion = data.os.officeVersion;
  return { hw, sw };
}

// --- Hardwarealter (geschätzt) ----------------------------------------------------------------------

const DAY_MS = 86400000;
function yearsBetween(fromIso, toIso) {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) return null;
  return Math.round(((b - a) / DAY_MS / 365.25) * 10) / 10;
}

// Nur ohne Anschaffungsdatum (general_devices.anschaffungsdatum, Migration 073 — das bleibt die einzige Quelle
// für Berichte, Suche und „älter als 5 Jahre“). Aus dem BIOS-Datum, sonst dem ältesten Monitor-Baujahr
// (All-in-one ohne lesbares BIOS-Datum). Das BIOS-Datum ist das der installierten BIOS-Version: nach einem
// BIOS-Update ist das Gerät älter als geschätzt — deshalb „mindestens“.
function estimateAge(data, { purchaseDate = "", today } = {}) {
  if (validDay(purchaseDate) || !isObj(data) || !validDay(today)) return null;
  const biosDay = isObj(data.bios) ? validDay(data.bios.releaseDate) : "";
  if (biosDay) {
    const years = yearsBetween(biosDay, today);
    if (years !== null) return { years, source: "bios", date: biosDay, text: `mindestens ${String(years).replace(".", ",")} Jahre (geschätzt aus dem BIOS-Datum)` };
  }
  const monitorYears = (data.monitors || []).map((m) => m && m.yearOfManufacture).filter((y) => Number.isInteger(y));
  if (monitorYears.length) {
    const year = Math.min(...monitorYears);
    const years = yearsBetween(`${year}-07-01`, today);
    if (years !== null) return { years, source: "monitor", date: String(year), text: `etwa ${String(years).replace(".", ",")} Jahre (geschätzt aus dem Baujahr des Monitors)` };
  }
  return null;
}

// --- Zeitleiste -------------------------------------------------------------------------------------

const lastFour = (s) => (s && s.length > 4 ? `…${s.slice(-4)}` : s || "");
// Steckbare Datenträger (USB-Stick, externe Platte, SD-Karte, eingehängte VHD) wechseln ständig — kein Ein-/Ausbau.
// Werte wie HardwareParse.BusTypeName bzw. Win32_DiskDrive.InterfaceType im Rückfall.
const REMOVABLE_BUS = new Set(["usb", "sd", "mmc", "ieee 1394", "1394", "virtuell (datei)"]);
// Je Liste ein sortierter Satz von Fingerabdrücken {key, text}; key vergleicht, text steht im Ereignis.
// Teil null (nicht gelesen) → undefined: dann bleibt der gemerkte Stand stehen (device-events.js). Ebenso eine
// LEERE Monitorliste: ein Arbeitsplatz ohne aktiven Monitor hat ihn fast immer nur aus/im Ruhezustand (DisplayPort
// meldet ihn dann ab) — sonst stünde je nach Uhrzeit des Inventars täglich „entfernt“/„angeschlossen“ in der Zeitleiste.
function eventLists(data) {
  if (!isObj(data)) return {};
  const out = {};
  if (isObj(data.memory) && Array.isArray(data.memory.slots)) {
    out.ram = data.memory.slots.filter((s) => s.capacityGb).map((s) => {
      const label = [s.bankLabel, `${s.capacityGb} GB`, [s.manufacturer, s.partNumber].filter(Boolean).join(" ")].filter(Boolean);
      return { key: `${s.bankLabel}|${s.capacityGb}|${s.partNumber}`.toLowerCase(), text: label.length > 1 ? `${label[0]}: ${label.slice(1).join(" ")}` : label.join("") };
    });
  }
  if (Array.isArray(data.disks)) {
    out.pdisks = data.disks.filter((d) => !REMOVABLE_BUS.has(String(d.busType || "").toLowerCase())).map((d) => ({
      key: `${d.model}|${d.serial}`.toLowerCase(),
      text: `${d.model || "Platte"} (${[d.mediaType, d.sizeGb ? `${d.sizeGb} GB` : "", d.serial ? `S/N ${lastFour(d.serial)}` : ""].filter(Boolean).join(", ")})`,
    }));
  }
  if (Array.isArray(data.monitors) && data.monitors.length) {
    out.monitors = data.monitors.map((m) => ({
      key: `${m.manufacturer}|${m.model}|${m.serial}`.toLowerCase(),
      text: `${[m.manufacturer, m.model].filter(Boolean).join(" ")}${m.serial ? ` (S/N ${lastFour(m.serial)})` : ""}`,
    }));
  }
  for (const k of Object.keys(out)) out[k] = out[k].slice(0, 64).sort((a, b) => a.key.localeCompare(b.key));
  return out;
}

module.exports = {
  MIN_AGENT, NOT_REPORTED, MAX_BYTES, LIMITS, PARTS, ENTRA_WORDS, ENTRA_LABELS,
  normalizeHardware, tpmWord, entraWord, snapshotFields, estimateAge, eventLists, validDay,
};
