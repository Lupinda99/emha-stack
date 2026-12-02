// Die eine Quelle für „welche Monitor-Arten gibt es" und „welches Intervall ist je Art erlaubt".
// Server (Validierung, Standardwert beim Anlegen) und Oberfläche (GET /api/kinds → Formular)
// lesen dieselben Zahlen, damit ein Whois-Monitor nicht mit 60-Sekunden-Takt angelegt werden kann,
// nur weil das Formular großzügiger war als die Validierung.
//
// `internal` fehlt bewusst: solche Monitore legt niemand über die API an, sie kommen aus der
// Migration und sind gesperrt (locked).
const MONITOR_KINDS = ["http", "tcp", "ping", "dns", "tls", "blacklist", "domain", "emailsec", "dnsdrift", "smtp", "dmarc", "heartbeat"];

const MINUTE = 60;
const HOUR = 60 * MINUTE;

// min/max/default in Sekunden. Die Grenzen richten sich danach, was das Ziel verträgt: Whois- und
// DNSBL-Abfragen sind bei fremden Betreibern zu Gast (Minutentakt wäre Missbrauch), ein Mailserver
// verträgt dagegen denselben 5-Minuten-Takt wie ein HTTP-Ziel.
const KIND_INTERVALS = {
  http: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  tcp: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  ping: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  dns: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  tls: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  blacklist: { min: 15 * MINUTE, max: 24 * HOUR, default: 6 * HOUR },
  domain: { min: 1 * HOUR, max: 24 * HOUR, default: 24 * HOUR },
  emailsec: { min: 15 * MINUTE, max: 24 * HOUR, default: 6 * HOUR },
  dnsdrift: { min: 5 * MINUTE, max: 24 * HOUR, default: 1 * HOUR },
  smtp: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  // Wertet nur gespeicherte Berichte aus (kommen höchstens täglich) — stündlich reicht.
  dmarc: { min: 15 * MINUTE, max: 24 * HOUR, default: 1 * HOUR },
  // Heartbeats prüfen keine Gegenstelle, sondern nur die Frische des letzten Signals — das
  // Intervall ist hier nur der Takt, in dem der Scheduler nachsieht.
  heartbeat: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
};

function intervalBoundsFor(kind) {
  return KIND_INTERVALS[kind] || KIND_INTERVALS.http;
}

// „90 Minuten" liest sich schlechter als „1,5 Stunden" — der Fehlertext nennt die Grenze in der
// Einheit, in der ein Mensch sie im Kopf hat.
function formatSeconds(seconds) {
  if (seconds < HOUR) {
    const minutes = Math.round(seconds / MINUTE);
    return minutes === 1 ? "1 Minute" : `${minutes} Minuten`;
  }
  const hours = seconds / HOUR;
  const rounded = Math.round(hours * 10) / 10;
  const text = String(rounded).replace(".", ",");
  return rounded === 1 ? "1 Stunde" : `${text} Stunden`;
}

function intervalErrorFor(kind) {
  const { min, max } = intervalBoundsFor(kind);
  return `Intervall muss zwischen ${formatSeconds(min)} und ${formatSeconds(max)} liegen`;
}

// --- Konfigurationsprüfung je Art -------------------------------------------------------------
// Ablehnender Schritt vor dem Persistieren, kein stilles Zurechtbiegen: was hier durchfällt, wird
// mit 400 abgewiesen. Ohne diese Prüfung landet jedes Feld aus `req.body.config` ungeprüft in der
// Datenbank — insbesondere `blacklist.zones` (der Scheduler fragt dann im Takt eine fremde Zone
// nach der geprüften IP, ein sauberer DNS-Abflusskanal) und `smtp.port` (wiederkehrende
// Verbindungsversuche auf einen beliebigen Port; der SSRF-Guard deckt die IP ab, nicht den Port).
//
// Die Zonenliste kommt direkt aus dem Checker, damit beide nicht auseinanderlaufen.
const { DEFAULT_BLACKLISTS } = require("./checkers/blacklist");
const { DRIFT_TYPES } = require("./checkers/dnsdrift");

const ALLOWED_BLACKLIST_ZONES = new Set(DEFAULT_BLACKLISTS.map((entry) => entry.zone));
const DKIM_SELECTOR_RE = /^[a-z0-9._-]{1,63}$/i;
const HELO_RE = /^[a-z0-9.-]{1,253}$/i;
const MAX_DKIM_SELECTORS = 20;
const SMTP_PORTS = [25, 465, 587, 2525];

// Whitelist je Art. Alles, was hier nicht steht, wird beim Speichern verworfen — so kann eine
// veraltete oder erfundene Option nicht dauerhaft und unsichtbar in der Konfiguration stehen.
const CONFIG_KEYS = {
  http: ["method", "keyword", "basicAuthUser", "basicAuthPass", "maxLatencyMs", "expectedStatus", "timeoutMs"],
  tcp: ["port", "timeoutMs"],
  ping: ["timeoutMs"],
  dns: ["dnsType", "dnsExpected", "timeoutMs"],
  tls: ["tlsWarnDays", "timeoutMs"],
  blacklist: ["zones", "timeoutMs"],
  domain: ["domainWarnDays", "timeoutMs"],
  emailsec: ["dkimSelectors", "requireDkim", "requireDmarcEnforce", "timeoutMs"],
  dnsdrift: ["types", "baseline", "baselineAt", "timeoutMs"],
  smtp: ["port", "starttls", "requirePtr", "heloName", "tlsWarnDays", "timeoutMs"],
  dmarc: ["dmarcWindowDays", "dmarcMaxFailPercent"],
  heartbeat: ["heartbeatToken", "heartbeatIntervalSec", "heartbeatGraceSec"],
};

function intInRange(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max;
}

// Gibt einen deutschen Fehlertext zurück oder null, wenn die Konfiguration in Ordnung ist.
function validateKindConfig(kind, config) {
  const cfg = config && typeof config === "object" && !Array.isArray(config) ? config : {};

  if (cfg.timeoutMs !== undefined && !intInRange(cfg.timeoutMs, 1000, 20000)) {
    return "Zeitlimit muss zwischen 1000 und 20000 ms liegen";
  }
  if (cfg.tlsWarnDays !== undefined && !intInRange(cfg.tlsWarnDays, 1, 180)) {
    return "Warnung vor Zertifikatsablauf muss zwischen 1 und 180 Tagen liegen";
  }

  if (kind === "blacklist" && cfg.zones !== undefined) {
    if (!Array.isArray(cfg.zones) || cfg.zones.length === 0) return "Blacklist-Zonen müssen eine nicht-leere Liste sein";
    const unknown = cfg.zones.find((zone) => !ALLOWED_BLACKLIST_ZONES.has(String(zone).trim().toLowerCase()));
    if (unknown) return `Unbekannte Blacklist-Zone: ${String(unknown).slice(0, 60)}`;
  }

  if (kind === "domain" && cfg.domainWarnDays !== undefined && !intInRange(cfg.domainWarnDays, 1, 180)) {
    return "Warnung vor Domain-Ablauf muss zwischen 1 und 180 Tagen liegen";
  }

  if (kind === "emailsec") {
    if (cfg.dkimSelectors !== undefined) {
      if (!Array.isArray(cfg.dkimSelectors)) return "DKIM-Selektoren müssen eine Liste sein";
      if (cfg.dkimSelectors.length > MAX_DKIM_SELECTORS) return `Höchstens ${MAX_DKIM_SELECTORS} DKIM-Selektoren`;
      const bad = cfg.dkimSelectors.find((s) => !DKIM_SELECTOR_RE.test(String(s).trim()));
      if (bad !== undefined) return `Ungültiger DKIM-Selektor: ${String(bad).slice(0, 60)}`;
    }
    for (const key of ["requireDkim", "requireDmarcEnforce"]) {
      if (cfg[key] !== undefined && typeof cfg[key] !== "boolean") return `„${key}“ muss ja oder nein sein`;
    }
  }

  if (kind === "dnsdrift" && cfg.types !== undefined) {
    if (!Array.isArray(cfg.types)) return "Eintragstypen müssen eine Liste sein";
    const unknown = cfg.types.find((t) => !DRIFT_TYPES.includes(String(t).trim().toUpperCase()));
    if (unknown !== undefined) return `Unbekannter Eintragstyp: ${String(unknown).slice(0, 20)}`;
  }

  if (kind === "smtp") {
    if (cfg.port !== undefined && !SMTP_PORTS.includes(Number(cfg.port))) {
      return `SMTP-Port muss ${SMTP_PORTS.join(", ")} sein`;
    }
    if (cfg.heloName !== undefined && !HELO_RE.test(String(cfg.heloName))) {
      return "HELO-Name darf nur Buchstaben, Ziffern, Punkt und Bindestrich enthalten";
    }
    if (cfg.starttls !== undefined && typeof cfg.starttls !== "boolean") return "„starttls“ muss ja oder nein sein";
    if (cfg.requirePtr !== undefined && typeof cfg.requirePtr !== "boolean") return "„requirePtr“ muss ja oder nein sein";
  }

  if (kind === "dmarc") {
    if (cfg.dmarcWindowDays !== undefined && !intInRange(cfg.dmarcWindowDays, 1, 30)) {
      return "Zeitraum muss zwischen 1 und 30 Tagen liegen";
    }
    if (cfg.dmarcMaxFailPercent !== undefined) {
      const n = Number(cfg.dmarcMaxFailPercent);
      if (!Number.isFinite(n) || n < 0 || n > 100) return "Grenze für durchgefallene Mails muss zwischen 0 und 100 % liegen";
    }
  }

  return null;
}

// Verwirft alles, was nicht in der Whitelist der Art steht. Läuft nach validateKindConfig.
function pickKnownConfigKeys(kind, config) {
  const allowed = CONFIG_KEYS[kind];
  if (!allowed) return { ...(config || {}) };
  const out = {};
  for (const key of allowed) {
    if (config && Object.prototype.hasOwnProperty.call(config, key)) out[key] = config[key];
  }
  return out;
}

// Audit C20 (2026-12-02): ein gespeichertes Basic-Auth-Passwort gilt nur für das Ziel, für das es
// eingetragen wurde. Ändert ein PUT den Ursprung (Schema/Host/Port) und setzt kein neues Passwort,
// fällt das alte weg — sonst konnte, wer Monitore bearbeiten darf, es per „Testen“ an einen eigenen
// Host schicken, obwohl die API es ihm nie zeigt. `bodyConfig` = vom Client geschickte config.
function originOf(target) {
  try {
    return new URL(String(target || "").trim()).origin;
  } catch {
    return null;
  }
}
function dropCredentialsOnNewOrigin(config, { oldTarget, newTarget, bodyConfig } = {}) {
  if (!config || !config.basicAuthPass) return config;
  const sentNewPass = bodyConfig && typeof bodyConfig.basicAuthPass === "string" && bodyConfig.basicAuthPass !== "";
  if (sentNewPass) return config;
  const before = originOf(oldTarget);
  if (before && before === originOf(newTarget)) return config;
  const out = { ...config };
  delete out.basicAuthPass;
  return out;
}

module.exports = {
  dropCredentialsOnNewOrigin,
  MONITOR_KINDS,
  KIND_INTERVALS,
  intervalBoundsFor,
  formatSeconds,
  intervalErrorFor,
  validateKindConfig,
  pickKnownConfigKeys,
  CONFIG_KEYS,
  SMTP_PORTS,
};
