// Feldprüfung für Datumsfelder der IT-Dokumentation (Tiefen-Audit A1, Befund 1 und 18).
//
// `licenses.ablaufdatum` und `general_devices.warranty_until` sind TEXT-Spalten. Ein Wert wie
// `2026-02-30` passte auf die Regex-Wache der Fristen-Abfragen, danach scheiterte der Cast
// `::date` mit einem 500er — Ablauf-Dashboard, Kundenliste, Kunden-Dashboard und Cockpit fielen
// damit für ALLE Kunden aus. Ein deutsches Datum wie `31.12.2026` fiel dagegen still aus allen
// Fristen heraus.
//
// Deshalb zwei Schritte:
//   1. Beim Speichern (server.js insertRecordRow/PATCH, Excel-Import): normalizeDate() nimmt ISO
//      oder TT.MM.JJJJ an, speichert immer ISO und lehnt ein unmögliches Datum mit 400 ab —
//      ein eigener, ablehnender Schritt VOR dem Schreiben (Bauregel 16).
//   2. Beim Lesen (Altbestand): safeDateSql() castet nur, was wirklich ein Datum ist.
"use strict";

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

function isRealDate(y, m, d) {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function iso(y, m, d) {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Ergebnis: { ok: true, value } mit ISO-Datum oder "" (leer bleibt erlaubt), sonst
// { ok: false, error } mit deutscher Meldung. Wirft nie.
function normalizeDate(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: true, value: "" };
  // Ein vollständiger Zeitstempel (z. B. aus einer Excel-Zelle) zählt mit seinem Datumsteil.
  const isoPart = /^\d{4}-\d{2}-\d{2}T/.test(text) ? text.slice(0, 10) : text;
  let m = ISO_RE.exec(isoPart);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (isRealDate(y, mo, d)) return { ok: true, value: iso(y, mo, d) };
    return { ok: false, error: `„${text}" ist kein gültiges Datum.` };
  }
  m = DE_RE.exec(text);
  if (m) {
    const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (isRealDate(y, mo, d)) return { ok: true, value: iso(y, mo, d) };
    return { ok: false, error: `„${text}" ist kein gültiges Datum.` };
  }
  return { ok: false, error: `„${text}" ist kein Datum. Erlaubt sind JJJJ-MM-TT oder TT.MM.JJJJ.` };
}

// SQL-Ausdruck, der eine TEXT-Spalte nur dann als DATE liefert, wenn sie ein echtes ISO-Datum
// enthält, sonst NULL. Bewusst CASE statt `regex AND spalte::date …` in der WHERE-Klausel:
// Postgres garantiert für AND keine Auswertungsreihenfolge, der Cast kann also VOR der Wache
// laufen. CASE wertet die Bedingung zuerst aus. pg_input_is_valid gibt es ab Postgres 16.
// `column` ist immer ein fester Spaltenname aus dem Code, nie eine Eingabe.
function safeDateSql(column) {
  if (!/^[a-z_][a-z0-9_.]*$/i.test(column)) throw new Error(`safeDateSql: ungültiger Spaltenname ${column}`);
  return `(CASE WHEN ${column} ~ '^\\d{4}-\\d{2}-\\d{2}$' AND pg_input_is_valid(${column}, 'date') THEN ${column}::date END)`;
}

// --- Netzwerkfelder (Paket doku-passwort, Tiefen-Audit A1 „Feldtypen und Validierung") ---------
//
// Dieselbe Form wie normalizeDate: { ok: true, value } mit normalisiertem Wert (leer bleibt
// erlaubt) oder { ok: false, error } mit deutscher Meldung. Keine wirft. Die Prüfung ist bewusst
// eng (echte Adressen, keine Hostnamen in IP-Feldern), aber sie greift nur für NEUE oder GEÄNDERTE
// Werte — server.js lässt einen unverändert zurückgeschickten Altwert stehen, damit ein alter
// Freitext das Speichern der übrigen Felder nicht blockiert.
const net = require("net");

// Listenfelder: Komma, Semikolon oder Leerzeichen trennen; gespeichert wird „a, b".
function splitList(text) {
  return String(text ?? "")
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isIp(s) {
  return net.isIP(String(s)) !== 0;
}

// IPv6 in Kleinbuchstaben, IPv4 unverändert (net.isIP lehnt führende Nullen bei IPv4 ab).
function normIp(s) {
  return net.isIPv6(s) ? s.toLowerCase() : s;
}

// Eine oder mehrere IP-Adressen (v4/v6). Das Wort „DHCP" ist als Angabe erlaubt — in einer
// IT-Dokumentation steht es oft genau dort, wo keine feste Adresse vergeben ist.
function normalizeIpList(raw, { single = false } = {}) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: true, value: "" };
  if (/^dhcp$/i.test(text)) return { ok: true, value: "DHCP" };
  const parts = splitList(text);
  if (single && parts.length > 1) return { ok: false, error: `„${text}" enthält mehrere Adressen — hier ist genau eine erlaubt.` };
  const bad = parts.filter((p) => !isIp(p));
  if (bad.length) return { ok: false, error: `„${bad[0]}" ist keine gültige IP-Adresse (IPv4 oder IPv6).` };
  return { ok: true, value: parts.map(normIp).join(", ") };
}

// Netz in CIDR-Schreibweise (192.168.10.0/24, 2001:db8::/48), auch als Liste. Ein gesetztes
// Hostbit (192.168.10.5/24) wird nicht still „korrigiert", sondern abgelehnt — sonst stünde danach
// ein anderes Netz in der Doku als eingegeben.
function parseCidr(s) {
  const m = /^([^/]+)\/(\d{1,3})$/.exec(s);
  if (!m) return null;
  const addr = m[1];
  const prefix = Number(m[2]);
  const family = net.isIP(addr);
  if (!family) return null;
  const max = family === 4 ? 32 : 128;
  if (prefix < 0 || prefix > max) return null;
  return { addr, prefix, family };
}

function ipv4Bits(addr) {
  return addr.split(".").reduce((acc, o) => (acc << 8n) | BigInt(Number(o)), 0n);
}

function ipv6Bits(addr) {
  // `::` auffüllen, eingebettetes IPv4 (::ffff:1.2.3.4) in zwei Gruppen umrechnen.
  let a = addr.toLowerCase();
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) {
    const n = ipv4Bits(v4[1]);
    a = a.slice(0, -v4[1].length) + `${((n >> 16n) & 0xffffn).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const [head, tail] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  const groups = a.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || "0", 16)), 0n);
}

function hostBitsSet({ addr, prefix, family }) {
  const width = family === 4 ? 32n : 128n;
  const bits = family === 4 ? ipv4Bits(addr) : ipv6Bits(addr);
  const hostMask = (1n << (width - BigInt(prefix))) - 1n;
  return (bits & hostMask) !== 0n;
}

function ipv4NetworkOf({ addr, prefix }) {
  const hostMask = (1n << BigInt(32 - prefix)) - 1n;
  const n = ipv4Bits(addr) & ~hostMask & 0xffffffffn;
  return [24n, 16n, 8n, 0n].map((s) => String((n >> s) & 0xffn)).join(".");
}

function normalizeCidrList(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: true, value: "" };
  const out = [];
  for (const p of splitList(text)) {
    const c = parseCidr(p);
    if (!c) return { ok: false, error: `„${p}" ist kein Netz in CIDR-Schreibweise (z. B. 192.168.10.0/24).` };
    if (hostBitsSet(c)) {
      const hint = c.family === 4 ? ` Gemeint ist wohl ${ipv4NetworkOf(c)}/${c.prefix}.` : "";
      return { ok: false, error: `„${p}": Die Adresse ist nicht die Netzadresse dieses Präfixes.${hint}` };
    }
    out.push(`${normIp(c.addr)}/${c.prefix}`);
  }
  return { ok: true, value: out.join(", ") };
}

// MAC-Adressen: AA:BB:CC:DD:EE:FF, aa-bb-…, aabb.ccdd.eeff (Cisco) oder zwölf Hexziffern am Stück —
// gespeichert wird immer die Form mit Doppelpunkten in Großbuchstaben (wie import-scan.js). Eine
// Liste ist erlaubt (Geräte mit mehreren Netzwerkkarten).
const MAC_FORMS = [
  /^[0-9a-f]{2}([:-])[0-9a-f]{2}(\1[0-9a-f]{2}){4}$/i,
  /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i,
  /^[0-9a-f]{12}$/i,
];

function normalizeMac(s) {
  if (!MAC_FORMS.some((re) => re.test(s))) return null;
  const hex = s.replace(/[^0-9a-f]/gi, "").toUpperCase();
  return hex.match(/.{2}/g).join(":");
}

function normalizeMacList(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: true, value: "" };
  const out = [];
  for (const p of splitList(text)) {
    const mac = normalizeMac(p);
    if (!mac) return { ok: false, error: `„${p}" ist keine gültige MAC-Adresse (z. B. AA:BB:CC:DD:EE:FF).` };
    out.push(mac);
  }
  return { ok: true, value: [...new Set(out)].join(", ") };
}

// VLAN-ID: ganze Zahl 1–4094 (0 und 4095 sind reserviert).
function normalizeVlanId(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, error: "Die VLAN-ID fehlt." };
  if (!/^\d{1,4}$/.test(text)) return { ok: false, error: `„${text}" ist keine VLAN-ID (ganze Zahl von 1 bis 4094).` };
  const n = Number(text);
  if (n < 1 || n > 4094) return { ok: false, error: `VLAN-ID ${n} liegt außerhalb von 1 bis 4094.` };
  return { ok: true, value: String(n) };
}

// DNS-Server: IP-Adressen oder Hostnamen (dc01.firma.local) — hier steht in der Praxis beides.
const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
function normalizeHostList(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: true, value: "" };
  const parts = splitList(text);
  const bad = parts.filter((p) => !isIp(p) && !(HOSTNAME_RE.test(p) && !/^[\d.]+$/.test(p)));
  if (bad.length) return { ok: false, error: `„${bad[0]}" ist weder eine IP-Adresse noch ein Hostname.` };
  return { ok: true, value: parts.map((p) => (isIp(p) ? normIp(p) : p)).join(", ") };
}

// Ein Name je Feldart, damit server.js eine Tabelle { feld: art } pflegen kann statt je Feld eine
// eigene Funktion aufzurufen.
const VALIDATORS = {
  date: normalizeDate,
  ip: (raw) => normalizeIpList(raw, { single: true }),
  ipList: (raw) => normalizeIpList(raw),
  cidrList: normalizeCidrList,
  macList: normalizeMacList,
  vlanId: normalizeVlanId,
  hostList: normalizeHostList,
};

function validateField(kind, raw) {
  const fn = VALIDATORS[kind];
  if (!fn) throw new Error(`validateField: unbekannte Feldart ${kind}`);
  return fn(raw);
}

module.exports = {
  normalizeDate, safeDateSql, isRealDate,
  normalizeIpList, normalizeCidrList, normalizeMacList, normalizeVlanId, normalizeHostList,
  validateField, VALIDATORS,
};
