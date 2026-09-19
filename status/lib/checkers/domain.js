"use strict";

// Domain expiry monitor. Same two-step whois lookup lookup/server.js does (ask IANA which
// registry is authoritative for the TLD, then ask that registry), reduced to the one question
// this monitor answers: when does the registration run out? Follows the checker contract from
// lib/checkers.js — returns { up, latencyMs, detail, meta } and never throws.
//
// Only Node builtins and ../ssrf are required here on purpose, so the test file runs with
// `node --test` without node_modules present.
const net = require("net");
const { resolveGuardedTarget, BlockedTargetError } = require("../ssrf");

const IANA_WHOIS_SERVER = "whois.iana.org";
const WHOIS_PORT = 43;
const WHOIS_TIMEOUT_MS = 6000;
// Whois answers are a handful of header lines; anything past this is either a very chatty
// registry legal notice or a server streaming at us, and we never need it.
const MAX_WHOIS_BYTES = 64 * 1024;

const DEFAULT_WARN_DAYS = 30;
const MIN_WARN_DAYS = 1;
const MAX_WARN_DAYS = 180;

// Most registries answer with RFC-3339-ish timestamps Date() already handles; a few older ccTLD
// registries still use "DD-Mon-YYYY", which Date() does not parse reliably. Same table and same
// two-step parse as lookup/lib/domain-expiry.js.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function parseWhoisExpiry(raw) {
  if (!raw) return { valid: false, date: null };
  // "DD-Mon-YYYY" is tried first and pinned to UTC: Date() does accept that spelling but reads it
  // as local midnight, which shifts the shown expiry day by one in any container that is not on
  // UTC. lookup only ever displayed the parsed value; here it feeds the detail text and the
  // remaining-days count, so the timezone must not decide the answer.
  const legacy = String(raw).match(/^(\d{1,2})[-\/]([A-Za-z]{3})[-\/](\d{4})/);
  let d = legacy && MONTHS[legacy[2].toLowerCase()] !== undefined
    ? new Date(Date.UTC(Number(legacy[3]), MONTHS[legacy[2].toLowerCase()], Number(legacy[1])))
    : new Date(raw);
  if (isNaN(d.getTime())) return { valid: false, date: null };
  return { valid: true, date: d.toISOString() };
}

// Aufgerundet, nicht gerundet: „noch 1 Tag" muss heißen „die Registrierung läuft noch", nicht
// „sie ist seit 11 Stunden weg". Mit Math.round wäre eine Domain, die in 10 Stunden abläuft,
// bereits bei 0 gelandet und der Monitor hätte einen halben Tag zu früh „GESTÖRT" gemeldet.
// Damit gilt: daysRemaining > 0 ⇔ noch gültig, <= 0 ⇔ abgelaufen.
function daysUntil(isoDate, now = Date.now()) {
  const days = Math.ceil((new Date(isoDate).getTime() - now) / (1000 * 60 * 60 * 24));
  return days === 0 ? 0 : days; // Math.ceil liefert für knapp negative Werte -0
}

// Eine Whois-Antwort ohne erkanntes Ablaufdatum hat drei sehr verschiedene Ursachen, und ein
// Ablaufmonitor darf sie nicht in einen Topf werfen: „die Registry veröffentlicht grundsätzlich
// keins" ist in Ordnung, „wir wurden abgewiesen" ist es nicht. Steht eine .de-Domain fünf Tage
// vor dem Ablauf und antwortet DENIC in dieser Woche mit einem Rate-Limit, darf der Monitor nicht
// durchgehend grün bleiben.
const MIN_PLAUSIBLE_WHOIS_CHARS = 40;
// Wortgrenzen, damit ein Registrar namens „… Limited" nicht als Rate-Limit-Abweisung gilt.
const WHOIS_REFUSAL_RE = /\b(limit|exceeded|quota|denied|blocked)\b|too many/i;
// „Die Domain gibt es nicht (mehr)" — der schlimmste Fall für einen Ablaufmonitor und der
// einzige, der hier wirklich „gestört" heißt. Am Zeilenanfang verankert, damit ein beiläufiges
// „not found" in einem Disclaimer nicht zählt. DENIC schreibt „Status: free".
const WHOIS_NOT_REGISTERED_RE = /^(No match|NOT FOUND|No entries found|Status:\s*free|Domain not found)/im;

function classifyMissingExpiry(raw, fromIana) {
  const text = String(raw || "").trim();
  // Zuerst: eine nicht registrierte Domain sieht sonst wie eine harmlose Auskunft ohne
  // Ablaufdatum aus („Status: free" träfe auch den by-design-Zweig).
  if (WHOIS_NOT_REGISTERED_RE.test(text)) return "not-registered";
  if (text.length < MIN_PLAUSIBLE_WHOIS_CHARS || WHOIS_REFUSAL_RE.test(text)) return "unusable";
  // DENIC & Co. führen eine eigene `Status:`-Zeile am Zeilenanfang (gTLD-Registries schreiben
  // stattdessen „Domain Status:"), und eine TLD ohne klassischen Port-43-Dienst (.app) lässt es
  // bei der IANA-Antwort bewenden. Beides sind reguläre Auskünfte ohne Ablaufdatum.
  if (/^Status:/im.test(text) || fromIana) return "no-expiry-by-design";
  return "unknown";
}

// Best-effort field extraction across registries — label spellings vary a lot, so this tries the
// known ones and returns null (not an error) when none match, which is a legitimate answer for
// registries like DENIC that simply do not publish an expiry date.
function extractWhoisFields(raw) {
  const text = String(raw || "");
  const expiryMatch = text.match(/(?:Registry Expiry Date|Registrar Registration Expiration Date|Expiry Date|Expiration Date|paid-till)\s*:\s*(.+)/i);
  const registrarMatch = text.match(/Registrar\s*:\s*(.+)/i);
  return {
    expiryDate: expiryMatch ? expiryMatch[1].trim() : null,
    registrar: registrarMatch ? registrarMatch[1].trim() : null,
  };
}

// Accepts what an admin is likely to paste (URL, host with port, trailing dot) and reduces it to
// the bare registrable name the whois protocol expects.
function normalizeDomain(input) {
  let h = String(input || "").trim().toLowerCase();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  h = h.split("/")[0];
  h = h.split(":")[0];
  h = h.replace(/\.$/, "");
  return h;
}

function isValidDomain(host) {
  if (!host || host.length > 253) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host);
}

// Plain-text line protocol over raw TCP, no shell involved. The server name may come out of
// IANA's answer, i.e. from outside, so it goes through the same SSRF guard as admin input rather
// than dialling whatever it names.
async function queryWhois(server, query, options = {}) {
  const resolveTarget = options.resolveTarget || resolveGuardedTarget;
  const port = options.port || WHOIS_PORT;
  const timeoutMs = options.timeoutMs || WHOIS_TIMEOUT_MS;
  const ip = await resolveTarget(normalizeDomain(server));
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: ip, port });
    let data = "";
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => socket.write(query + "\r\n"));
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.length >= MAX_WHOIS_BYTES) finish(null, data.slice(0, MAX_WHOIS_BYTES));
    });
    socket.on("end", () => finish(null, data));
    // A registry that resets the connection after sending its answer would otherwise surface as
    // "not reachable" even though we already have the fields.
    socket.on("close", () => finish(null, data));
    socket.on("timeout", () => finish(Object.assign(new Error("Zeitüberschreitung"), { isTimeout: true })));
    socket.on("error", (err) => (data ? finish(null, data) : finish(err)));
  });
}

// Match only within the "whois:" line itself (anchored, single-line) — some TLDs (e.g. .app)
// leave this field blank because they don't run a classic port-43 whois service, and a
// cross-line match here previously picked up the next field's label as a bogus hostname.
function referredWhoisServer(ianaResponse) {
  const match = String(ianaResponse || "").match(/^whois:[ \t]*(\S+)?[ \t]*$/m);
  return match && match[1] ? match[1] : null;
}

// Liefert `fromIana` mit: ob die Antwort von der Registry selbst kam oder ob es bei der
// IANA-Auskunft blieb (kein Referral-Server) — das entscheidet mit darüber, ob eine Antwort ohne
// Ablaufdatum in Ordnung ist oder nicht (siehe classifyMissingExpiry).
async function lookupWhois(domain, queryFn) {
  const ianaResult = await queryFn(IANA_WHOIS_SERVER, domain);
  const referred = referredWhoisServer(ianaResult);
  if (!referred) return { raw: String(ianaResult || ""), fromIana: true };
  return { raw: String((await queryFn(referred, domain)) || ""), fromIana: false };
}

// Formatted in UTC rather than via toLocaleDateString so the shown day never depends on the
// container's timezone or ICU build, and reads as DD.MM.YYYY like the rest of the UI.
function formatDateDe(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

async function checkDomain(target, config = {}, deps = { queryWhois, now: Date.now }) {
  const startedAt = Date.now();
  const queryFn = deps.queryWhois || queryWhois;
  const nowFn = deps.now || Date.now;
  const domain = normalizeDomain(target);
  if (!isValidDomain(domain)) return { up: false, latencyMs: null, detail: "Ungültige Domain", meta: null };

  const warnDays = Math.min(Math.max(Number(config.domainWarnDays) || DEFAULT_WARN_DAYS, MIN_WARN_DAYS), MAX_WARN_DAYS);

  let whois;
  try {
    whois = await lookupWhois(domain, queryFn);
  } catch (err) {
    if (err instanceof BlockedTargetError || err.code === "EBLOCKEDTARGET") {
      return { up: false, latencyMs: Date.now() - startedAt, detail: err.message, meta: null };
    }
    return { up: false, latencyMs: Date.now() - startedAt, detail: "Whois nicht erreichbar", meta: null };
  }

  const latencyMs = Date.now() - startedAt;
  const { raw, fromIana } = whois;
  // The raw text never goes into meta: it is long, varies per registry and would bloat every
  // state row and alert payload. Only the extracted fields are kept.
  const { expiryDate, registrar } = extractWhoisFields(raw);
  const parsed = parseWhoisExpiry(expiryDate);

  if (!parsed.valid) {
    const verdict = classifyMissingExpiry(raw, fromIana);
    if (verdict === "not-registered") {
      return { up: false, latencyMs, detail: "Domain nicht registriert (Whois: No match)", meta: null };
    }
    if (verdict === "unusable") {
      return { up: false, latencyMs, detail: "Whois-Antwort nicht auswertbar (Rate-Limit?)", meta: null };
    }
    if (verdict === "no-expiry-by-design") {
      // DENIC (.de) and registries without a classic port-43 service (.app) answer without an
      // expiry date at all. That is not a failure — the domain is fine as far as we can tell.
      return {
        up: true,
        latencyMs,
        detail: "Registry veröffentlicht kein Ablaufdatum (Whois erreichbar)",
        meta: { expiresAt: null, unknownExpiry: true, registrar, warn: false },
      };
    }
    // Plausible Registry-Antwort, aber keine bekannte Ablauf-Feldbeschriftung. Der Text sagt das
    // offen, aber ohne `warn`: nic.at (.at), SWITCH (.ch), .eu und .nl veröffentlichen
    // grundsätzlich kein Ablaufdatum und führen auch keine `Status:`-Zeile — eine Warnung hier
    // wäre je solchem Monitor ein Alarm und danach ein Badge, das nie wieder verschwindet.
    // Die wirklich gefährlichen Fälle (Abweisung, nicht registriert) sind oben abgefangen.
    return {
      up: true,
      latencyMs,
      detail: "Ablaufdatum nicht erkannt (Whois erreichbar)",
      meta: { expiresAt: null, unknownExpiry: true, registrar, warn: false },
    };
  }

  const daysRemaining = daysUntil(parsed.date, nowFn());
  const up = daysRemaining > 0;
  let detail;
  if (up) detail = `läuft ab am ${formatDateDe(parsed.date)} (noch ${daysRemaining} Tage)`;
  // Mit Math.ceil heißt 0 nicht mehr „läuft irgendwann heute ab", sondern „ist innerhalb der
  // letzten 24 Stunden abgelaufen" — der Text muss das sagen.
  else if (daysRemaining === 0) detail = `abgelaufen (heute, ${formatDateDe(parsed.date)})`;
  else detail = `abgelaufen seit ${Math.abs(daysRemaining)} Tagen`;
  if (registrar) detail += ` · Registrar ${registrar}`;

  return {
    up,
    latencyMs,
    detail,
    meta: { expiresAt: parsed.date, daysRemaining, registrar, warn: up && daysRemaining <= warnDays },
  };
}

module.exports = {
  checkDomain,
  queryWhois,
  lookupWhois,
  referredWhoisServer,
  parseWhoisExpiry,
  daysUntil,
  extractWhoisFields,
  normalizeDomain,
  DEFAULT_WARN_DAYS,
};
