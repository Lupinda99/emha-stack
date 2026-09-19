// DNSBL-Prüfung: fragt eine IPv4 (oder den ersten A-Record eines Hostnamens) parallel gegen
// mehrere Blacklist-Zonen ab. Das sind reine DNS-Abfragen über den Container-Resolver — es wird
// nie eine Verbindung zu einem vom Admin gewählten Ziel geöffnet, deshalb ohne SSRF-Guard (siehe
// Kopf von lib/ssrf.js). Vertrag wie alle Checker: wirft nie, liefert { up, latencyMs, detail, meta }.
const net = require("net");
const dns = require("dns").promises;

// Acht etablierte, weiterhin betriebene Listen (Reihenfolge = Reihenfolge in detail und meta).
// Weitere lassen sich hier ergänzen, ohne etwas anderes anzufassen.
const DEFAULT_BLACKLISTS = [
  { zone: "zen.spamhaus.org", label: "Spamhaus ZEN" },
  { zone: "b.barracudacentral.org", label: "Barracuda Reputation" },
  { zone: "dnsbl.sorbs.net", label: "SORBS" },
  { zone: "bl.spamcop.net", label: "SpamCop" },
  { zone: "cbl.abuseat.org", label: "CBL" },
  { zone: "psbl.surriel.com", label: "PSBL" },
  { zone: "dnsbl-1.uceprotect.net", label: "UCEPROTECT L1" },
  { zone: "ubl.unsubscore.com", label: "Lashback UBL" },
];

const LABEL_BY_ZONE = new Map(DEFAULT_BLACKLISTS.map((entry) => [entry.zone, entry.label]));

function isLoopbackAnswer(addr) {
  return net.isIPv4(addr) && addr.split(".")[0] === "127";
}

// Spamhaus (und andere) beantworten Abfragen, die über einen öffentlichen oder überlasteten
// Resolver kommen, mit 127.255.255.252–255. Das ist eine abgelehnte Abfrage, keine Listung — wer
// das als Treffer wertet, alarmiert dauerhaft falsch, und zwar für jede beliebige IP.
function isRefusalCode(addr) {
  return /^127\.255\.255\.25[2-5]$/.test(addr);
}

// config.zones ersetzt die Standardliste vollständig; bekannte Zonen behalten ihr Label,
// unbekannte zeigen die Zone selbst an.
function zonesFor(config) {
  const custom = Array.isArray(config.zones)
    ? config.zones.map((zone) => String(zone).trim().toLowerCase()).filter(Boolean)
    : [];
  if (custom.length === 0) return DEFAULT_BLACKLISTS;
  return custom.map((zone) => ({ zone, label: LABEL_BY_ZONE.get(zone) || zone }));
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { isTimeout: true })), timeoutMs);
  });
  // clearTimeout im finally, damit ein schnell beantworteter Check den Prozess nicht bis zum
  // Ablauf des Timers offenhält (der Scheduler läuft alle 20 s).
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function queryZone(reversed, entry, timeoutMs, resolve4) {
  try {
    const answers = await withTimeout(resolve4(`${reversed}.${entry.zone}`), timeoutMs);
    const codes = (answers || []).filter(isLoopbackAnswer);
    // Eigener Zustand „skipped“: eine abgelehnte Abfrage ist weder Listung noch Störung. Über den
    // Resolver des Containers lehnen Spamhaus und Barracuda dauerhaft ab — als Fehler gewertet
    // stünde der Monitor für immer auf „Warnung“ und niemand würde echte Fehler noch beachten.
    if (codes.some(isRefusalCode)) {
      return { zone: entry.zone, label: entry.label, state: "skipped", reason: "Abfrage abgelehnt (öffentlicher Resolver)" };
    }
    // Antworten außerhalb 127/8 kommen von Wildcard-DNS oder einem Resolver, der NXDOMAIN
    // umbiegt — nie als Listung werten.
    if (codes.length === 0) return { zone: entry.zone, label: entry.label, state: "ok" };
    return { zone: entry.zone, label: entry.label, state: "listed", code: codes[0] };
  } catch (err) {
    if (err && err.isTimeout) {
      return { zone: entry.zone, label: entry.label, state: "error", error: "Zeitüberschreitung" };
    }
    const code = err && err.code;
    // Kein Eintrag heißt hier schlicht „nicht gelistet“; alles andere (SERVFAIL, REFUSED …) ist
    // eine fehlende Antwort und darf nicht wie „sauber“ aussehen.
    if (code === "ENOTFOUND" || code === "ENODATA") return { zone: entry.zone, label: entry.label, state: "ok" };
    return {
      zone: entry.zone,
      label: entry.label,
      state: "error",
      error: code ? `DNS-Abfrage fehlgeschlagen (${code})` : "DNS-Abfrage fehlgeschlagen",
    };
  }
}

function listWord(count) {
  return count === 1 ? "Liste" : "Listen";
}

async function checkBlacklist(target, config = {}, deps = { resolve4: dns.resolve4 }) {
  const startedAt = Date.now();
  const resolve4 = (deps && deps.resolve4) || dns.resolve4;
  const host = String(target || "").trim();
  if (!host) return { up: false, latencyMs: null, detail: "Kein Ziel angegeben", meta: null };
  if (net.isIPv6(host)) {
    return { up: false, latencyMs: null, detail: "Nur IPv4-Adressen werden von DNSBLs geführt", meta: null };
  }

  const timeoutMs = Math.min(Math.max(config.timeoutMs || 6000, 1000), 15000);

  let ip = host;
  if (!net.isIPv4(host)) {
    try {
      const addrs = await withTimeout(resolve4(host), timeoutMs);
      ip = (addrs || [])[0] || null;
    } catch {
      ip = null;
    }
    if (!ip) return { up: false, latencyMs: Date.now() - startedAt, detail: "Ziel nicht auflösbar", meta: null };
  }

  const zones = zonesFor(config);
  const reversed = ip.split(".").reverse().join(".");
  const results = await Promise.all(zones.map((entry) => queryZone(reversed, entry, timeoutMs, resolve4)));

  const listed = results.filter((r) => r.state === "listed").map(({ zone, label, code }) => ({ zone, label, code }));
  const errors = results.filter((r) => r.state === "error").map(({ zone, label, error }) => ({ zone, label, error }));
  const skipped = results.filter((r) => r.state === "skipped").map(({ zone, label, reason }) => ({ zone, label, reason }));
  // Nur Zonen mit verwertbarer Antwort zählen als geprüft — abgelehnte und gestörte Abfragen
  // sagen über die IP nichts aus.
  const checked = zones.length - errors.length - skipped.length;
  const up = listed.length === 0;

  // Hat keine einzige Zone geantwortet, ist „nicht gelistet" keine Auskunft, sondern das Fehlen
  // einer Auskunft. Das Ziel selbst ist deshalb nicht gestört (up bleibt true), aber der Monitor
  // muss sagen, dass er nichts weiß — sonst steht er grün, obwohl er nichts geprüft hat (etwa
  // wenn ein Admin config.zones auf Spamhaus/Barracuda einschränkt, die über öffentliche
  // Resolver dauerhaft ablehnen).
  const nothingChecked = checked === 0;
  let detail;
  if (!up) detail = `Gelistet: ${listed.map((l) => l.label).join(", ")} · IP ${ip}`;
  else if (nothingChecked) detail = `Keine Liste abfragbar · IP ${ip}`;
  else detail = `Nicht gelistet · ${checked} ${listWord(checked)} · IP ${ip}`;
  if (errors.length > 0) detail += ` · ${errors.length} ${listWord(errors.length)} ohne Antwort`;
  if (skipped.length > 0) detail += ` · ${skipped.length} ${listWord(skipped.length)} nicht abfragbar`;

  return {
    up,
    latencyMs: Date.now() - startedAt,
    detail,
    meta: { ip, checked, listed, errors, skipped, warn: up && (errors.length > 0 || nothingChecked) },
  };
}

module.exports = { checkBlacklist, DEFAULT_BLACKLISTS };
