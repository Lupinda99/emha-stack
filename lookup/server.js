require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "lookup" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const nodeCrypto = require("crypto");
const path = require("path");
const fs = require("fs");
const dns = require("dns").promises;
const net = require("net");
const tls = require("tls");
const http = require("http");
const https = require("https");
const geoip = require("geoip-lite");
const emailSecurity = require("@emha/stack-core/email-security");
const dnsPropagation = require("./lib/dns-propagation");
const tlsDeep = require("./lib/tls-deep");
const httpScore = require("./lib/http-security-score");
const { createRateLimiter, limitMiddleware } = require("./lib/rate-limit");
const watchlistMerge = require("./lib/watchlist-merge");
const { createWatchTickets } = require("./lib/watch-tickets");
const { wrapRouteMethods, errorHandler } = require("@emha/stack-core/route-safety");
const historyDiff = require("./lib/history-diff");
const domainExpiry = require("./lib/domain-expiry");
const reportPdf = require("./lib/report-pdf");
const blacklist = require("./lib/blacklist");
const PDFDocument = require("pdfkit");
const pathDiagnosis = require("./lib/path-diagnosis");
const { execFile } = require("child_process");
const { BlockedTargetError, isBlockedIp, resolveTarget } = require("./lib/ssrf-guard");
const { createStatusLink, TRANSFER_TYPES, MAX_BULK: MAX_TRANSFER_BULK } = require("./lib/status-link");
const statusReconcile = require("./lib/status-reconcile");
const { createHistoryDb } = require("./lib/history-db");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const { resolveCheckCustomer } = require("./lib/check-context");
const customerSummary = require("./lib/customer-summary");
const { createDigestSchedule } = require("./lib/digest-schedule");
const { createCustomersProxy } = require("./lib/customers-proxy");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const { TRASH_MESSAGE, isTrashed, withoutTrashed, forList } = require("./lib/customer-trash");

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für PDFs/Druckansichten (lib/stack-branding.js, Kopie von settings/client/).
const { createBranding, drawLogos } = require("@emha/stack-core/stack-branding");
const { headerUtf8, appLock } = require("@emha/stack-core/http");
const branding = createBranding({ app: "lookup" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// CSRF-Sperre (Audit-Nachprüfung 2026-12-02, B4/B5): das SSO-Cookie gilt für die ganze Basisdomain,

// eine Kundenseite unter *.sites.<domain> ist „same-site“ und könnte sonst schreibende Anfragen mit

// dem Cookie eines Mitarbeiters auslösen. Dienst-Aufrufe ohne Browser-Kopfzeilen gehen durch.

app.use(require("@emha/stack-core/same-origin").sameOriginGuard);

// Siehe lib/route-safety.js: leitet eine abgelehnte Zusage aus einem async-Handler an die
// Fehler-Middleware am Dateiende weiter, statt die Anfrage haengen zu lassen. Muss vor der
// ersten Routenregistrierung stehen.
wrapRouteMethods(app);

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// --- Kundenakte (L-3) ---
// Der Kundenstamm ruft GET /api/internal/customers/:centralId/summary direkt im Docker-Netz auf und
// sendet dabei sein Dienst-Token, nicht lookups eigenes INTERNAL_SECRET — deshalb eine
// eigene Sperre VOR der normalen (Muster go/routes/internal.js). Falsches Token, unbekannter
// Kunde oder Kunde im Papierkorb: 404, nie 403.
// Seit Paket service-auth: Dienst-Token, Kachel und attention nur vom Kundenstamm (übrige Pfade:
// jede App aus SERVICE_PUBKEYS).
// Welle C: das zentrale Protokoll (P12) holt nur settings ab.
const INTERNAL_CALLERS = [[/^\/customers\/[^/]+\/summary\/?$/, ["customers"]], [/^\/attention\/?$/, ["customers"]], [/^\/audit-export\/?$/, ["settings"]]];
app.use("/api/internal", (req, res, next) => {
  const hit = INTERNAL_CALLERS.find(([re]) => re.test(req.path));
  if (!serviceAuth.authenticateService(req, { app: "lookup", allow: hit ? hit[1] : undefined }).ok) {
    return res.status(404).json({ error: "Nicht gefunden" });
  }
  next();
});
app.get("/api/internal/customers/:centralId/summary", async (req, res) => {
  const centralId = String(req.params.centralId || "").trim();
  const known = await customersProxy.list();
  if (!centralId || (known.available && !known.customers.some((c) => String(c.id) === centralId))) {
    return res.status(404).json({ error: "Nicht gefunden" });
  }
  if ((await customersProxy.trashedIds()).has(centralId)) return res.status(404).json({ error: "Nicht gefunden" });
  // Einträge, deren Kunde inzwischen in diesen zusammengeführt wurde, zählen mit.
  const dir = await customersProxy.directory();
  const endId = (id) => {
    const hit = id && dir.names.get(String(id));
    return hit ? hit.id : id ? String(id) : null;
  };
  const entries = readWatchlist().filter((e) => endId(e.customerCentralId) === centralId);
  const mergedIds = [...dir.names.keys()].filter((id) => endId(id) === centralId);
  const stats = historyDb.customerStats([centralId, ...mergedIds], Date.now() - 30 * customerSummary.DAY_MS);
  res.json(customerSummary.buildCustomerSummary({ centralId, entries, stats, baseUrl: process.env.PUBLIC_BASE_URL || `https://lookup.${DOMAIN}` }));
});
// „Heute“ (Console-Fan-out, L-9): übernommene Einträge, deren Monitor in status gelöscht oder
// pausiert ist (lib/status-reconcile.js). Kunden im Papierkorb fallen weg.
app.get("/api/internal/attention", async (req, res) => {
  const items = statusReconcile.attentionItems(readWatchlist(), {
    baseUrl: process.env.PUBLIC_BASE_URL || `https://lookup.${DOMAIN}`,
    trashed: await customersProxy.trashedIds(),
  });
  res.json({ items });
});
// Zentrales Protokoll (P12): settings holt den Prüfverlauf ab — hinter derselben Sperre wie
// /attention (Dienst-Token), dazu die Aufrufer-Allowlist (nur settings) in
// lib/audit-export.js. historyDb entsteht weiter unten, deshalb erst beim Aufruf ausgewertet.
app.get("/api/internal/audit-export", createAuditExport({ app: "lookup", sources: () => auditSources(historyDb) }));

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
// App-Sperre (Caddy → lookup): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use(appLock(INTERNAL_SECRET));
app.use(express.json());
// Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
// allen Routen; fail-closed: ohne Auskunft von settings (nach Cache) 503 statt Standardrechten.
app.use(perms.middleware(PERM_RULES));
// Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "lookup", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username") }));

// --- Per-user rate limits ---
// Batch mode fires many requests back-to-back (60/min). The expensive single checks (tls-deep,
// blacklist = dozens of DNSBL lookups, whois = execFile, fullcheck = all of them) get their own,
// tighter bucket: a human clicking "Prüfen" never reaches 10/min, a script does.
const batchRateLimiter = createRateLimiter(60, 60000);
const expensiveCheckLimiter = createRateLimiter(10, 60000);

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}

// Rate-limit key: the Authentik username (stable even if the e-mail changes).
function rateLimitKey(req) {
  return headerUtf8(req, "X-Authentik-Username") || currentUser(req);
}

const batchLimit = limitMiddleware(batchRateLimiter, rateLimitKey);
const expensiveLimit = limitMiddleware(expensiveCheckLimiter, rateLimitKey);

branding.mountRoutes(app);
app.get("/api/me", async (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    user: currentUser(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
    // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
    ...(await perms.summary(req)),
  });
});

// --- Zentraler Kundenstamm (Variante B, docs/superpowers/specs/2026-09-21-kundenstamm-design.md) ---
// Kein lokaler Cache, keine Kopie der customers-sync.js-Bibliothek: nur ein Server-Proxy für die
// Kunden-Combobox der Watchlist. Ohne Dienst-Schlüssel läuft lookup unverändert weiter
// (Freitext im Kundenfeld), siehe lib/customers-proxy.js.
const customersProxy = createCustomersProxy({
  app: "lookup",
  baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
});

app.get("/api/customers", async (req, res) => {
  res.json(await customersProxy.list());
});

// Kundenkontext der Prüfungen (L-3, lib/check-context.js): die sieben Prüfungen, die im Verlauf
// landen, nehmen optional `customerCentralId` mit. Geprüft wird VOR der Prüfung; unbekannt oder im
// Papierkorb → 400. `req.checkCustomer` ist danach null oder { id, name } und geht an logHistory.
const HISTORY_CHECK_ROUTES = ["/api/ssl", "/api/tls-deep", "/api/http-check", "/api/email-security", "/api/whois", "/api/blacklist", "/api/fullcheck"];
app.post(HISTORY_CHECK_ROUTES, async (req, res, next) => {
  const r = await resolveCheckCustomer(req.body, customersProxy);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  req.checkCustomer = r.customer;
  next();
});

// Watchlist → dauerhafter Monitor in status (Paket F), siehe lib/status-link.js.
const statusLink = createStatusLink({
  baseUrl: process.env.STATUS_URL || "http://status:3000",
});

// Watchlist-Befund → Ticket (Paket alarm-ticket), siehe lib/watch-tickets.js. Ohne
// Dienst-Schlüssel für tickets aus; der Schalter je Eintrag bleibt dann wirkungslos (die Liste sagt das).
// Re-Audit R3 L-R1: gescheiterte Meldungen warten in der Outbox-Datei auf dem Volume und werden
// alle fünf Minuten in Reihenfolge nachgeholt; die Ticketnummer landet danach am Eintrag.
const watchTickets = createWatchTickets({
  baseUrl: process.env.TICKETS_URL || "http://tickets:3000",
  publicBase: process.env.PUBLIC_BASE_URL || `https://lookup.${process.env.DOMAIN || "localhost"}`,
  outboxFile: () => path.join(DATA_DIR, "ticket-outbox.json"),
  onDelivered: (body, out) => noteDeliveredTicket(body, out),
});

// Accepts a bare host, or forgives a pasted URL by stripping scheme/path — never touches a shell,
// only ever feeds into Node's own dns/net/tls modules as structured arguments, so there is no
// command-injection surface here regardless of what a user pastes in.
function normalizeHost(input) {
  let h = String(input || "").trim();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  h = h.split("/")[0];
  h = h.split(":")[0];
  h = h.replace(/\.$/, "");
  return h;
}

function isValidHost(host) {
  return host.length > 0 && host.length <= 253 && !/\s/.test(host);
}

// A negative or >65535 port made tls.connect throw inside the check and ended as a bare 500.
function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

// SSRF guard (BlockedTargetError, isBlockedIp, resolveTarget) lives in ./lib/ssrf-guard so
// seed-demo.js can call the exact same guard before writing a watchlist entry.

// Maps a guard/resolve failure onto an HTTP response. Returns true if it handled the error.
function handleTargetError(err, res) {
  if (err && err.code === "EBLOCKEDTARGET") {
    res.status(403).json({ error: err.message });
    return true;
  }
  if (err && err.code === "EUNRESOLVED") {
    res.status(400).json({ error: "Host nicht auflösbar" });
    return true;
  }
  return false;
}

const DNS_TYPES = ["A", "AAAA", "MX", "TXT", "NS", "CNAME", "SOA"];

function mapDnsError(err) {
  if (err.code === "ENOTFOUND" || err.code === "ENODATA") return "Kein Eintrag gefunden";
  // Durchklick 2026-12-08: bei ungültigen Namen stand der Rohcode („queryA EBADNAME …") in der Ausgabe.
  if (err.code === "EBADNAME" || err.code === "EBADQUERY" || err.code === "EFORMERR") return "Kein gültiger Domainname";
  if (err.code === "ETIMEOUT" || err.code === "ECONNREFUSED") return "Zeitüberschreitung / DNS-Server nicht erreichbar";
  return err.message || "DNS-Abfrage fehlgeschlagen";
}

async function resolveDnsType(host, type) {
  switch (type) {
    case "A":
      return await dns.resolve4(host);
    case "AAAA":
      return await dns.resolve6(host);
    case "MX":
      return (await dns.resolveMx(host)).map((r) => `${r.priority} ${r.exchange}`);
    case "TXT":
      return (await dns.resolveTxt(host)).map((chunks) => chunks.join(""));
    case "NS":
      return await dns.resolveNs(host);
    case "CNAME":
      return await dns.resolveCname(host);
    case "SOA": {
      const soa = await dns.resolveSoa(host);
      return [`${soa.nsname} ${soa.hostmaster} serial=${soa.serial} refresh=${soa.refresh} retry=${soa.retry} expire=${soa.expire} minttl=${soa.minttl}`];
    }
    default:
      return [];
  }
}

app.post("/api/dns", async (req, res) => {
  const host = normalizeHost(req.body.host);
  const type = String(req.body.type || "A").toUpperCase();
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  if (!DNS_TYPES.includes(type)) return res.status(400).json({ error: "Ungültiger Record-Typ" });

  try {
    const records = await resolveDnsType(host, type);
    res.json({ host, type, records });
  } catch (err) {
    res.json({ host, type, records: [], error: mapDnsError(err) });
  }
});

// --- DNS-Propagation ---
// Same query, run in parallel against a fixed set of well-known public resolvers plus the
// domain's own authoritative nameservers, so a "did my change actually roll out" check doesn't
// depend on this server's own (possibly cached) resolver. Each resolver gets its own short-lived
// dns.promises.Resolver pointed at a single IP — tries:1 keeps the worst case bounded to the
// timeout instead of Node's default of retrying 4x.
const PUBLIC_RESOLVERS = [
  { label: "Google", ip: "8.8.8.8" },
  { label: "Cloudflare", ip: "1.1.1.1" },
  { label: "Quad9", ip: "9.9.9.9" },
  { label: "Deutsche Telekom", ip: "194.25.0.60" },
];
const PROPAGATION_TYPES = ["A", "AAAA", "MX", "TXT", "NS", "CNAME"];

function formatPropagationRecords(type, raw) {
  if (type === "A" || type === "AAAA") {
    return { records: raw.map((r) => r.address), ttl: raw.length > 0 ? raw[0].ttl : null };
  }
  if (type === "MX") return { records: raw.map((r) => `${r.priority} ${r.exchange}`), ttl: null };
  if (type === "TXT") return { records: raw.map((chunks) => chunks.join("")), ttl: null };
  return { records: raw, ttl: null }; // NS, CNAME
}

async function queryAt(serverIp, host, type) {
  const resolver = new dns.Resolver({ timeout: 4000, tries: 1 });
  resolver.setServers([serverIp]);
  let raw;
  if (type === "A") raw = await resolver.resolve4(host, { ttl: true });
  else if (type === "AAAA") raw = await resolver.resolve6(host, { ttl: true });
  else if (type === "MX") raw = await resolver.resolveMx(host);
  else if (type === "TXT") raw = await resolver.resolveTxt(host);
  else if (type === "NS") raw = await resolver.resolveNs(host);
  else if (type === "CNAME") raw = await resolver.resolveCname(host);
  return formatPropagationRecords(type, raw);
}

app.post("/api/dns-propagation", async (req, res) => {
  const host = normalizeHost(req.body.host);
  const type = String(req.body.type || "A").toUpperCase();
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  if (!PROPAGATION_TYPES.includes(type)) return res.status(400).json({ error: "Ungültiger Record-Typ" });

  const publicResults = await Promise.all(
    PUBLIC_RESOLVERS.map(async (r) => {
      try {
        const { records, ttl } = await queryAt(r.ip, host, type);
        return { label: r.label, server: r.ip, records, ttl, error: null };
      } catch (err) {
        return { label: r.label, server: r.ip, records: [], ttl: null, error: mapDnsError(err) };
      }
    })
  );

  let nsNames = [];
  try {
    nsNames = (await dns.resolveNs(host)).slice(0, 4);
  } catch {
    // No own NS (common for a subdomain without a delegated zone) — authoritative section stays empty.
  }
  const authResults = await Promise.all(
    nsNames.map(async (ns) => {
      try {
        const ip = await resolveTarget(ns); // SSRF guard: an attacker-controlled NS record must not point us at an internal host
        const { records, ttl } = await queryAt(ip, host, type);
        return { label: ns, server: ip, records, ttl, error: null };
      } catch (err) {
        return { label: ns, server: null, records: [], ttl: null, error: err.code === "EBLOCKEDTARGET" ? err.message : mapDnsError(err) };
      }
    })
  );

  res.json({
    host,
    type,
    resolvers: dnsPropagation.annotateConsensus(publicResults),
    authoritative: dnsPropagation.annotateConsensus(authResults),
  });
});

// --- Reverse DNS (PTR) ---
// Accepts either an IP directly, or a hostname (resolved to its first A record first, so typing
// a domain "just works" the intuitive way instead of erroring and asking for an IP).
app.post("/api/reverse-dns", async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  let ip = host;
  if (!net.isIP(host)) {
    try {
      const addrs = await dns.resolve4(host);
      ip = addrs[0];
    } catch (err) {
      return res.json({ host, ip: null, hostnames: [], error: mapDnsError(err) });
    }
  }
  try {
    const hostnames = await dns.reverse(ip);
    res.json({ host, ip, hostnames });
  } catch (err) {
    res.json({ host, ip, hostnames: [], error: mapDnsError(err) });
  }
});

// --- Subnet / CIDR calculator ---
// Pure arithmetic, no I/O and nothing to guard against SSRF-wise — the "target" here is just a
// number, not something the server ever connects to.
function ipToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v < 0 || v > 255) return null;
    n = (n << 8) | v;
  }
  return n >>> 0;
}
function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

app.post("/api/subnet", (req, res) => {
  const input = String(req.body.cidr || "").trim();
  const match = input.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/);
  if (!match) return res.status(400).json({ error: "Format: IP/Prefix, z.B. 192.168.1.10/24" });
  const ip = ipToInt(match[1]);
  const prefix = Number(match[2]);
  if (ip === null || prefix < 0 || prefix > 32) {
    return res.status(400).json({ error: "Ungültige IP-Adresse oder Prefix (0-32)" });
  }
  const maskInt = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = ip & maskInt;
  const broadcast = network | (~maskInt >>> 0);
  const totalHosts = 2 ** (32 - prefix);
  let usableFirst = null;
  let usableLast = null;
  let usableCount = 0;
  if (prefix <= 30) {
    usableFirst = intToIp((network >>> 0) + 1);
    usableLast = intToIp((broadcast >>> 0) - 1);
    usableCount = totalHosts - 2;
  } else if (prefix === 31) {
    // RFC 3021 point-to-point link — both addresses usable, no network/broadcast distinction.
    usableFirst = intToIp(network);
    usableLast = intToIp(broadcast);
    usableCount = 2;
  } else {
    usableFirst = intToIp(network);
    usableLast = intToIp(network);
    usableCount = 1;
  }
  res.json({
    input: match[1] + "/" + prefix,
    networkAddress: intToIp(network),
    broadcastAddress: prefix <= 30 ? intToIp(broadcast) : null,
    subnetMask: intToIp(maskInt),
    wildcardMask: intToIp(~maskInt >>> 0),
    prefix,
    totalHosts,
    usableHosts: usableCount,
    usableFirst,
    usableLast,
  });
});

// --- GeoIP / ASN lookup ---
// Reuses the same geoip-lite MaxMind-derived local database go.emha.app already relies on for its
// click-geo feature — no network call, no new external dependency, works offline.
app.post("/api/geoip", async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  let ip = host;
  if (!net.isIP(host)) {
    try {
      const addrs = await dns.resolve4(host);
      ip = addrs[0];
    } catch (err) {
      return res.status(400).json({ error: "Host nicht auflösbar" });
    }
  }
  const info = geoip.lookup(ip);
  if (!info) return res.json({ host, ip, found: false });
  res.json({
    host,
    ip,
    found: true,
    country: info.country || null,
    region: info.region || null,
    city: info.city || null,
    timezone: info.timezone || null,
    ll: info.ll || null,
  });
});

// --- MAC address vendor (OUI) lookup ---
// Local IEEE OUI database (Wireshark's public "manuf" export, converted at build time — see
// data/mac-vendors.tsv) — replaced the old api.macvendors.com HTTP call (2026-09-14, same change
// as doku.emha.app's identical import-time lookup) so a MAC address entered here never leaves the
// network, and the lookup is instant instead of a live request to a third party.
const MAC_RE = /^([0-9A-Fa-f]{2}[:-]){2,5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f]{6}$/;

const MAC_VENDOR_MAP = new Map();
for (const line of fs.readFileSync(path.join(__dirname, "data", "mac-vendors.tsv"), "utf8").split("\n")) {
  const tab = line.indexOf("\t");
  if (tab === -1) continue;
  MAC_VENDOR_MAP.set(line.slice(0, tab), line.slice(tab + 1).trim());
}

// IEEE allocates MAC prefixes at three sizes (24/28/36-bit) — try the most specific match first
// (36-bit, i.e. the first 9 hex digits), then 28-bit (7 digits), then the standard 24-bit OUI
// (6 digits), same precedence the manuf file itself encodes via its "/28"/"/36" suffixes.
function lookupMacVendor(mac) {
  const hex = String(mac || "")
    .replace(/[^0-9A-Fa-f]/g, "")
    .toUpperCase();
  for (const len of [9, 7, 6]) {
    if (hex.length < len) continue;
    const hit = MAC_VENDOR_MAP.get(hex.slice(0, len));
    if (hit) return hit;
  }
  return null;
}

app.post("/api/mac-vendor", (req, res) => {
  const mac = String(req.body.mac || "").trim();
  if (!MAC_RE.test(mac)) return res.status(400).json({ error: "Ungültige MAC-Adresse" });
  res.json({ mac, vendor: lookupMacVendor(mac) });
});

// --- Port check (also reused by the full-check supertool for its common-ports scan) ---
function checkPortAsync(ip, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish({ open: true, latencyMs: Date.now() - start }));
    socket.once("timeout", () => finish({ open: false, error: "Zeitüberschreitung" }));
    socket.once("error", (err) => finish({ open: false, error: err.code || err.message }));
    socket.connect(port, ip);
  });
}

app.post("/api/port", async (req, res) => {
  const host = normalizeHost(req.body.host);
  const port = parseInt(req.body.port, 10);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return res.status(400).json({ error: "Ungültiger Port (1-65535)" });
  }
  let ip;
  try {
    ip = await resolveTarget(host);
  } catch (err) {
    if (handleTargetError(err, res)) return;
    throw err;
  }
  const result = await checkPortAsync(ip, port, 5000);
  res.json({ host, port, ...result });
});

// --- SSL/TLS check (also reused by the full-check supertool) ---
// Connects to `ip` but presents `servername` for SNI/cert validation, so the certificate that
// comes back is the one for the name the user actually typed.
function checkSslAsync(ip, servername, port = 443, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let done = false;
    let socket;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (socket) socket.destroy();
      resolve(result);
    };
    socket = tls.connect({ host: ip, port, servername, timeout: timeoutMs, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate(false);
      if (!cert || Object.keys(cert).length === 0) return finish({ error: "Kein Zertifikat erhalten" });
      const validTo = new Date(cert.valid_to);
      const daysRemaining = Math.round((validTo.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
      finish({
        subject: (cert.subject && cert.subject.CN) || "",
        issuer: (cert.issuer && cert.issuer.CN) || "",
        validFrom: cert.valid_from,
        validTo: cert.valid_to,
        daysRemaining,
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
      });
    });
    socket.on("timeout", () => finish({ error: "Zeitüberschreitung" }));
    socket.on("error", (err) => finish({ error: err.message }));
  });
}

app.post("/api/ssl", async (req, res) => {
  const host = normalizeHost(req.body.host);
  const port = parseInt(req.body.port, 10) || 443;
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  if (!isValidPort(port)) return res.status(400).json({ error: "Ungültiger Port (1-65535)" });
  let ip;
  try {
    ip = await resolveTarget(host);
  } catch (err) {
    if (handleTargetError(err, res)) return;
    throw err;
  }
  // SNI must carry a name, never an IP literal — omitted when the user typed an address.
  const result = await checkSslAsync(ip, net.isIP(host) ? undefined : host, port, 5000);
  const responseBody = { host, port, ...result };
  logHistory("ssl", host, currentUser(req), { port }, responseBody, req.checkCustomer);
  res.status(result.error ? 502 : 200).json(responseBody);
});

// --- TLS-Tiefenprüfung ---
// Walks the full certificate chain the server presents (via the linked issuerCertificate field
// Node exposes on a detailed getPeerCertificate()), then separately probes which protocol
// versions the server accepts. Probing TLS 1.0/1.1 requires lowering *our own* OpenSSL 3.x
// client's default security level (SECLEVEL=0) — without it, Node refuses to even attempt the
// legacy handshake regardless of what the remote supports, which would make every site look like
// it had already dropped TLS 1.0/1.1. This only loosens the outbound probe socket, nothing else.
const TLS_PROTOCOL_VERSIONS = ["TLSv1", "TLSv1.1", "TLSv1.2", "TLSv1.3"];

function getFullChain(ip, servername, port, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const socket = tls.connect({ host: ip, port, servername, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      if (done) return;
      done = true;
      const leaf = socket.getPeerCertificate(true);
      const authorized = socket.authorized;
      const authorizationError = socket.authorizationError ? String(socket.authorizationError) : null;
      const protocol = socket.getProtocol();
      const cipher = socket.getCipher();
      let hostnameMismatch = false;
      if (servername && leaf && Object.keys(leaf).length > 0) {
        hostnameMismatch = !!tls.checkServerIdentity(servername, leaf);
      }
      const chain = [];
      let cur = leaf;
      const seen = new Set();
      while (cur && Object.keys(cur).length > 0 && cur.fingerprint256 && !seen.has(cur.fingerprint256)) {
        seen.add(cur.fingerprint256);
        chain.push({
          subject: (cur.subject && (cur.subject.CN || cur.subject.O)) || "",
          issuer: (cur.issuer && (cur.issuer.CN || cur.issuer.O)) || "",
          validFrom: cur.valid_from,
          validTo: cur.valid_to,
          san: cur.subjectaltname || null,
          selfSigned: !!(cur.issuer && cur.subject && cur.issuer.CN === cur.subject.CN && cur.issuer.O === cur.subject.O),
        });
        if (chain.length >= 8 || cur.issuerCertificate === cur) break; // root cert self-references
        cur = cur.issuerCertificate;
      }
      socket.destroy();
      resolve({ chain, authorized, authorizationError, protocol, cipher: cipher && cipher.name, hostnameMismatch });
    });
    socket.on("timeout", () => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(new Error("Zeitüberschreitung"));
    });
    socket.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function probeProtocol(ip, servername, port, version, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let done = false;
    const socket = tls.connect(
      { host: ip, port, servername, minVersion: version, maxVersion: version, rejectUnauthorized: false, ciphers: "DEFAULT:@SECLEVEL=0", timeout: timeoutMs },
      () => {
        if (done) return;
        done = true;
        const cipher = socket.getCipher();
        socket.destroy();
        resolve({ version, supported: true, cipher: cipher && cipher.name });
      }
    );
    const finishUnsupported = () => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ version, supported: false, cipher: null });
    };
    socket.on("timeout", finishUnsupported);
    socket.on("error", finishUnsupported);
  });
}

// Best-effort: fires the 'OCSPResponse' event with a non-null buffer only if the server actually
// stapled a response. TLS 1.3 moved status requests into extensions Node doesn't surface the same
// way, so this is deliberately pinned to TLS 1.2 for a reliable signal either way.
function checkOcspStapling(ip, servername, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let done = false;
    let stapled = null;
    const socket = tls.connect(
      { host: ip, port, servername, rejectUnauthorized: false, requestOCSP: true, maxVersion: "TLSv1.2", timeout: timeoutMs },
      () => {
        setTimeout(() => {
          if (done) return;
          done = true;
          socket.destroy();
          resolve(stapled === true);
        }, 400); // OCSPResponse (if any) arrives as part of the handshake, just after the connect callback fires
      }
    );
    socket.on("OCSPResponse", (resp) => {
      stapled = resp !== null;
    });
    const finish = () => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(false);
    };
    socket.on("timeout", finish);
    socket.on("error", finish);
  });
}

app.post("/api/tls-deep", expensiveLimit, async (req, res) => {
  const host = normalizeHost(req.body.host);
  const port = parseInt(req.body.port, 10) || 443;
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  if (!isValidPort(port)) return res.status(400).json({ error: "Ungültiger Port (1-65535)" });
  let ip;
  try {
    ip = await resolveTarget(host);
  } catch (err) {
    if (handleTargetError(err, res)) return;
    throw err;
  }
  const sni = net.isIP(host) ? undefined : host;

  let chainResult;
  try {
    chainResult = await getFullChain(ip, sni, port);
  } catch (err) {
    return res.status(502).json({ error: err.message || "TLS-Verbindung fehlgeschlagen" });
  }

  const [protocolResults, ocspStapled] = await Promise.all([
    Promise.all(TLS_PROTOCOL_VERSIONS.map((v) => probeProtocol(ip, sni, port, v))),
    checkOcspStapling(ip, sni, port),
  ]);

  const leaf = chainResult.chain[0] || null;
  const now = Date.now();
  const expired = leaf ? new Date(leaf.validTo).getTime() < now : false;
  const daysRemaining = leaf ? Math.round((new Date(leaf.validTo).getTime() - now) / (1000 * 60 * 60 * 24)) : null;
  const missingIntermediate = tlsDeep.detectChainGap(chainResult.chain);
  const legacyProtocols = protocolResults.filter((p) => (p.version === "TLSv1" || p.version === "TLSv1.1") && p.supported);
  const weakCiphers = protocolResults.filter((p) => p.supported && tlsDeep.isWeakCipher(p.cipher));

  const grade = tlsDeep.gradeTls({
    selfSigned: leaf ? leaf.selfSigned : false,
    hostnameMismatch: chainResult.hostnameMismatch,
    expired,
    missingIntermediate,
    supportsLegacyProtocol: legacyProtocols.length > 0,
    weakCipherFound: weakCiphers.length > 0,
    trusted: chainResult.authorized,
  });

  const issues = [];
  if (leaf && leaf.selfSigned) issues.push("Zertifikat ist selbstsigniert — kein Browser/Client vertraut dem automatisch.");
  if (chainResult.hostnameMismatch) issues.push("Zertifikat passt nicht zum angefragten Hostnamen (SAN/CN stimmt nicht überein).");
  if (expired) issues.push(`Zertifikat ist abgelaufen (seit ${Math.abs(daysRemaining)} Tag(en)).`);
  if (missingIntermediate) issues.push("Zwischenzertifikat fehlt in der Kette — viele Clients können die Vertrauenskette dadurch nicht aufbauen.");
  legacyProtocols.forEach((p) => issues.push(`Veraltetes Protokoll ${p.version} wird noch akzeptiert.`));
  weakCiphers.forEach((p) => issues.push(`Schwache Cipher-Suite unter ${p.version}: ${p.cipher}`));
  if (!chainResult.authorized && !leaf?.selfSigned && !missingIntermediate) {
    issues.push(`Zertifikat ist nicht vertrauenswürdig: ${chainResult.authorizationError || "unbekannter Grund"}`);
  }
  if (!ocspStapled) issues.push("Kein OCSP-Stapling aktiv (optional — inzwischen bei vielen großen Anbietern ohnehin abgeschaltet).");

  const responseBody = {
    host,
    port,
    grade,
    chain: chainResult.chain,
    daysRemaining,
    authorized: chainResult.authorized,
    protocols: protocolResults,
    ocspStapled,
    issues,
  };
  logHistory("tlsdeep", host, currentUser(req), { port }, responseBody, req.checkCustomer);
  res.json(responseBody);
});

// --- HTTP security check ---

function checkHttpsHeaders(ip, hostname) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    const req = https.request(
      {
        host: ip,
        servername: net.isIP(hostname) ? undefined : hostname,
        port: 443,
        path: "/",
        method: "GET",
        timeout: 5000,
        rejectUnauthorized: false,
        headers: { "User-Agent": `${DOMAIN}-lookup`, Host: hostname },
      },
      (response) => {
        // Only the headers matter: close instead of draining — a hostile server could otherwise
        // stream a body forever (the socket timeout is an idle timeout, not a total one).
        response.destroy();
        const h = response.headers;
        finish({
          reachable: true,
          statusCode: response.statusCode,
          hsts: !!h["strict-transport-security"],
          xContentTypeOptions: (h["x-content-type-options"] || "").toLowerCase() === "nosniff",
          xFrameOptions: !!h["x-frame-options"],
          csp: !!h["content-security-policy"],
          referrerPolicy: !!h["referrer-policy"],
          server: h["server"] || null,
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      finish({ reachable: false, error: "Zeitüberschreitung" });
    });
    req.on("error", (err) => finish({ reachable: false, error: err.message }));
    req.end();
  });
}


// Full redirect chain HTTP → HTTPS → (www or not) — each hop re-validated through the SSRF guard
// since a redirect target is attacker-controlled (a malicious site could redirect us anywhere).
// Capped at 5 hops; a chain that doesn't resolve, isn't allowed, or times out just ends the chain
// early with an error entry rather than failing the whole check.
function requestOnce(ip, hostname, port, path, useHttps, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const mod = useHttps ? https : http;
    const req = mod.request(
      { host: ip, servername: useHttps && !net.isIP(hostname) ? hostname : undefined, port, path, method: "GET", timeout: timeoutMs, rejectUnauthorized: false, headers: { Host: hostname, "User-Agent": `${DOMAIN}-lookup` } },
      (response) => {
        response.destroy(); // headers only — see checkHttpsHeaders
        resolve({ statusCode: response.statusCode, headers: response.headers });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Zeitüberschreitung"));
    });
    req.on("error", (err) => reject(new Error(err.message)));
    req.end();
  });
}

async function followRedirectChain(startHost, maxHops = 5) {
  let protocol = "http";
  let host = startHost;
  let port = 80;
  let path = "/";
  const hops = [];
  for (let i = 0; i < maxHops; i++) {
    let ip;
    try {
      ip = await resolveTarget(host);
    } catch (err) {
      hops.push({ url: `${protocol}://${host}${path}`, error: err.code === "EBLOCKEDTARGET" ? err.message : "Host nicht auflösbar" });
      return { hops, final: null, redirectsToHttps: false };
    }
    let result;
    try {
      result = await requestOnce(ip, host, port, path, protocol === "https");
    } catch (err) {
      hops.push({ url: `${protocol}://${host}${path}`, error: err.message });
      return { hops, final: null, redirectsToHttps: false };
    }
    hops.push({ url: `${protocol}://${host}${path}`, statusCode: result.statusCode });
    if (result.statusCode >= 300 && result.statusCode < 400 && result.headers.location) {
      try {
        const parsed = new URL(result.headers.location, `${protocol}://${host}${path}`);
        protocol = parsed.protocol.replace(":", "");
        host = parsed.hostname;
        port = parsed.port ? Number(parsed.port) : protocol === "https" ? 443 : 80;
        path = parsed.pathname + parsed.search;
        continue;
      } catch {
        return { hops, final: null, redirectsToHttps: false };
      }
    }
    const h = result.headers;
    return {
      hops,
      final: {
        host,
        statusCode: result.statusCode,
        hsts: !!h["strict-transport-security"],
        csp: !!h["content-security-policy"],
        xContentTypeOptions: (h["x-content-type-options"] || "").toLowerCase() === "nosniff",
        xFrameOptions: !!h["x-frame-options"],
        referrerPolicy: !!h["referrer-policy"],
        permissionsPolicy: !!h["permissions-policy"],
        server: h["server"] || null,
        setCookie: h["set-cookie"] || [],
      },
      redirectsToHttps: protocol === "https",
    };
  }
  hops.push({ url: `${protocol}://${host}${path}`, error: "Zu viele Weiterleitungen (>5)" });
  return { hops, final: null, redirectsToHttps: false };
}

app.post("/api/http-check", async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });

  const chain = await followRedirectChain(host);
  const cookies = httpScore.analyzeCookies(chain.final ? chain.final.setCookie : []);
  const insecureCookieFound = cookies.some((c) => !c.secure);
  const leaksVersion = httpScore.serverLeaksVersion(chain.final && chain.final.server);
  const grade = httpScore.gradeHttpSecurity({
    reachable: !!chain.final,
    redirectsToHttps: chain.redirectsToHttps,
    hsts: chain.final && chain.final.hsts,
    csp: chain.final && chain.final.csp,
    xContentTypeOptions: chain.final && chain.final.xContentTypeOptions,
    xFrameOptions: chain.final && chain.final.xFrameOptions,
    referrerPolicy: chain.final && chain.final.referrerPolicy,
    permissionsPolicy: chain.final && chain.final.permissionsPolicy,
    serverLeaksVersion: leaksVersion,
    insecureCookieFound,
  });

  const issues = [];
  if (!chain.final) issues.push("Konnte keine finale Antwort ermitteln (Weiterleitungskette fehlgeschlagen oder blockiert).");
  else {
    if (!chain.redirectsToHttps) issues.push("Die Weiterleitungskette endet nicht auf HTTPS — Zugriffe können unverschlüsselt bleiben.");
    if (!chain.final.hsts) issues.push("Kein Strict-Transport-Security-Header (HSTS) gesetzt.");
    if (!chain.final.csp) issues.push("Keine Content-Security-Policy gesetzt.");
    if (!chain.final.xContentTypeOptions) issues.push("X-Content-Type-Options fehlt oder ist nicht auf „nosniff“ gesetzt.");
    if (!chain.final.xFrameOptions) issues.push("X-Frame-Options fehlt — die Seite kann in ein fremdes iframe eingebettet werden (Clickjacking).");
    if (!chain.final.referrerPolicy) issues.push("Keine Referrer-Policy gesetzt.");
    if (!chain.final.permissionsPolicy) issues.push("Keine Permissions-Policy gesetzt.");
    if (leaksVersion) issues.push(`Server-Header verrät eine Versionsnummer: „${chain.final.server}“ — erleichtert gezielte Angriffe auf bekannte Schwachstellen dieser Version.`);
    if (insecureCookieFound) issues.push("Mindestens ein Cookie wird ohne „Secure“-Flag gesetzt — kann über eine unverschlüsselte Verbindung mitgelesen werden.");
    cookies.filter((c) => !c.httpOnly).forEach((c) => issues.push(`Cookie „${c.name}“ hat kein HttpOnly-Flag (per JavaScript auslesbar — nur relevant, falls es sich um ein Session-/Auth-Cookie handelt).`));
  }

  const responseBody = { host, grade, chain: chain.hops, redirectsToHttps: chain.redirectsToHttps, final: chain.final, cookies, issues };
  logHistory("httpcheck", host, currentUser(req), {}, responseBody, req.checkCustomer);
  res.json(responseBody);
});

// --- E-Mail-Sicherheits-Check ---
// SPF/DKIM/DMARC/MTA-STS/TLS-RPT/BIMI sind alle reine TXT-Lookups (kein SSRF-Risiko, siehe DNS-Typen
// oben). Nur die MTA-STS-Policy-Datei (HTTPS) und der STARTTLS-Test (Port 25 auf dem MX-Host) öffnen
// eine echte Verbindung und laufen deshalb durch resolveTarget().

function fetchMtaStsPolicy(ip, hostname, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: ip,
        servername: hostname,
        port: 443,
        path: "/.well-known/mta-sts.txt",
        method: "GET",
        timeout: timeoutMs,
        rejectUnauthorized: true, // MTA-STS verlangt ausdrücklich ein gültiges Zertifikat für den Policy-Host
        headers: { Host: hostname, "User-Agent": `${DOMAIN}-lookup` },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return reject(new Error(`HTTP ${response.statusCode}`));
        }
        let body = "";
        response.on("data", (chunk) => {
          body += chunk.toString("utf8");
          if (body.length > 8192) {
            response.destroy();
            reject(new Error("Policy-Datei zu groß"));
          }
        });
        response.on("end", () => resolve(body));
        response.on("error", reject);
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Zeitüberschreitung"));
    });
    req.on("error", (err) => reject(new Error(err.message)));
    req.end();
  });
}

// Minimal SMTP state machine: wait for the 220 greeting, send EHLO, look for STARTTLS in the
// capability list. Many hosting providers (including this VPS's) block outbound port 25 to fight
// spam, so a timeout here is an expected, non-error outcome — reported as "nicht prüfbar", not a fail.
const SMTP_MAX_RESPONSE = 16 * 1024;
function checkStarttls(ip, timeoutMs = 6000) {
  return new Promise((resolve) => {
    let done = false;
    let stage = "greeting";
    let buffer = "";
    const socket = net.createConnection({ host: ip, port: 25 });
    const finish = (result) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.on("timeout", () => finish({ supported: null, error: "Zeitüberschreitung (Port 25 evtl. vom Hoster blockiert)" }));
    socket.on("error", (err) => finish({ supported: null, error: err.code || err.message }));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      // A real greeting/EHLO answer is a few hundred bytes; the idle timeout never fires on a
      // server that keeps streaming, so cap the buffer instead of growing it without bound.
      if (buffer.length > SMTP_MAX_RESPONSE) return finish({ supported: null, error: "SMTP-Antwort zu lang" });
      if (stage === "greeting" && buffer.includes("\r\n")) {
        if (!/^220[ -]/.test(buffer)) {
          return finish({ supported: null, error: "Unerwartete SMTP-Antwort: " + buffer.split("\r\n")[0].slice(0, 100) });
        }
        stage = "ehlo";
        buffer = "";
        socket.write(`EHLO lookup.${DOMAIN}\r\n`);
        return;
      }
      if (stage === "ehlo" && /(^|\r\n)250 /.test(buffer)) {
        finish({ supported: /STARTTLS/i.test(buffer), error: null });
      }
    });
  });
}

const DKIM_SELECTOR_RE = /^[a-zA-Z0-9._-]{1,63}$/;

app.post("/api/email-security", async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  const customSelector = String(req.body.selector || "").trim();
  const selectorsChecked =
    customSelector && DKIM_SELECTOR_RE.test(customSelector) ? [customSelector, ...emailSecurity.COMMON_DKIM_SELECTORS] : emailSecurity.COMMON_DKIM_SELECTORS;

  const dnsResolver = { resolveTxt: (d) => dns.resolveTxt(d) };

  const [spfState, dkimFound, dmarcTxts, mtaStsTxts, tlsRptTxts, bimiTxts, mxRecords] = await Promise.all([
    emailSecurity.resolveSpfChain(host, dnsResolver).catch((err) => ({ lookups: 0, issues: [err.message || "SPF-Prüfung fehlgeschlagen"], top: null })),
    emailSecurity.checkDkimSelectors(host, dnsResolver, selectorsChecked),
    dns.resolveTxt(`_dmarc.${host}`).then((r) => r.map((c) => c.join(""))).catch(() => []),
    dns.resolveTxt(`_mta-sts.${host}`).then((r) => r.map((c) => c.join(""))).catch(() => []),
    dns.resolveTxt(`_smtp._tls.${host}`).then((r) => r.map((c) => c.join(""))).catch(() => []),
    dns.resolveTxt(`default._bimi.${host}`).then((r) => r.map((c) => c.join(""))).catch(() => []),
    dns.resolveMx(host).catch(() => []),
  ]);

  const spf = emailSecurity.evaluateSpf(spfState);
  const dkim = emailSecurity.evaluateDkim(dkimFound, selectorsChecked);
  const dmarcRecord = dmarcTxts.find((t) => /^v=DMARC1(\s|;|$)/i.test(t)) || null;
  const dmarc = emailSecurity.evaluateDmarc(dmarcRecord);

  const mtaStsRecord = mtaStsTxts.find((t) => /^v=STSv1(\s|;|$)/i.test(t)) || null;
  let mtaStsPolicy = null;
  let mtaStsError = null;
  if (mtaStsRecord) {
    try {
      const mtaHost = `mta-sts.${host}`;
      const ip = await resolveTarget(mtaHost);
      const body = await fetchMtaStsPolicy(ip, mtaHost);
      mtaStsPolicy = emailSecurity.parseMtaStsPolicyFile(body);
    } catch (err) {
      mtaStsError = err.message || "Policy-Datei nicht erreichbar";
    }
  }
  const mtaSts = emailSecurity.evaluateMtaSts(mtaStsRecord, mtaStsPolicy, mtaStsError);

  const tlsRptRecord = tlsRptTxts.find((t) => /^v=TLSRPTv1(\s|;|$)/i.test(t)) || null;
  const tlsRpt = emailSecurity.evaluateTlsRpt(tlsRptRecord);

  const bimiRecord = bimiTxts.find((t) => /^v=BIMI1(\s|;|$)/i.test(t)) || null;
  const bimi = emailSecurity.evaluateBimi(bimiRecord, dmarc.parsed && dmarc.parsed.p);

  const sortedMx = mxRecords.slice().sort((a, b) => a.priority - b.priority);
  const mxList = sortedMx.map((m) => `${m.priority} ${m.exchange}`);
  let mxStatus = "info";
  let mxRecommendation = "Diese Domain hat keine MX-Records — sie empfängt vermutlich keine E-Mails direkt.";
  let starttls = null;
  if (sortedMx.length > 0) {
    const best = sortedMx[0];
    try {
      const ip = await resolveTarget(best.exchange);
      const result = await checkStarttls(ip);
      starttls = { mxHost: best.exchange, supported: result.supported, error: result.error };
      if (result.supported === true) {
        mxStatus = "ok";
        mxRecommendation = "STARTTLS wird unterstützt — Mailübertragung zu diesem Server kann verschlüsselt werden.";
      } else if (result.supported === false) {
        mxStatus = "fail";
        mxRecommendation = `Mailserver ${best.exchange} unterstützt kein STARTTLS — E-Mails werden unverschlüsselt übertragen.`;
      } else {
        mxStatus = "info";
        mxRecommendation = `STARTTLS konnte nicht geprüft werden (${result.error || "unbekannt"}).`;
      }
    } catch (err) {
      starttls = { mxHost: best.exchange, supported: null, error: err.message };
      mxStatus = "info";
      mxRecommendation = `STARTTLS konnte nicht geprüft werden: ${err.message}`;
    }
  }
  const mx = { records: mxList, starttls, status: mxStatus, recommendation: mxRecommendation, issues: [] };

  const responseBody = { host, spf, dkim, dmarc, mtaSts, tlsRpt, bimi, mx };
  logHistory("emailsec", host, currentUser(req), { selector: customSelector || null }, responseBody, req.checkCustomer);
  res.json(responseBody);
});

// --- Pfad-Diagnose ---
// Shells out to the system `ping` and `mtr` binaries (both work unprivileged in this image — see
// the Dockerfile) rather than reimplementing ICMP in Node. Never touches a shell: execFile with an
// argument array, and the only "host" ever passed is the already-resolved, SSRF-guarded IP, not
// raw user input. Both commands self-limit their own runtime via -c/-w flags; the `timeout` option
// is a second, Node-side safety net.
function execFileCapture(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ stdout: stdout || "", stderr: stderr || "", err });
    });
  });
}

// Each call spawns ping (up to 15 s) and mtr (up to 20 s) — same expensive bucket as whois/tls-deep.
app.post("/api/path-diagnosis", expensiveLimit, async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  let ip;
  try {
    ip = await resolveTarget(host);
  } catch (err) {
    if (handleTargetError(err, res)) return;
    throw err;
  }

  const [pingResult, mtrResult] = await Promise.all([
    execFileCapture("ping", ["-c", "10", "-W", "2", ip], 15000),
    execFileCapture("mtr", ["-r", "-w", "-b", "-c", "5", "--json", ip], 20000),
  ]);

  const ping = pathDiagnosis.parsePingOutput(pingResult.stdout);
  let hops = [];
  let mtrError = null;
  try {
    const mtrJson = JSON.parse(mtrResult.stdout);
    hops = pathDiagnosis.parseMtrHops(mtrJson).map((h) => ({ ...h, geo: h.ip ? geoip.lookup(h.ip) || null : null }));
  } catch {
    mtrError = "Pfad-Analyse nicht verfügbar";
  }

  res.json({ host, ip, ping, hops, mtrError });
});

// --- Whois ---
// Two-step lookup: ask IANA which registry is authoritative for this TLD, then ask that
// registry. Plain-text line protocol over raw TCP, no shell involved.
const WHOIS_MAX_RESPONSE = 64 * 1024;
async function queryWhois(server, query, port = 43) {
  // The referred registry server comes out of IANA's response, i.e. from outside — run it
  // through the same guard as user input rather than dialling whatever it names.
  const serverIp = await resolveTarget(normalizeHost(server));
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: serverIp, port });
    let data = "";
    socket.setTimeout(6000);
    socket.on("connect", () => socket.write(query + "\r\n"));
    // Real whois answers are a few KB; only the first 8000 characters are ever shown. Cap the
    // buffer so a server that never closes the connection can't grow it without bound.
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.length > WHOIS_MAX_RESPONSE) {
        socket.destroy();
        resolve(data);
      }
    });
    socket.on("end", () => resolve(data));
    socket.on("timeout", () => {
      socket.destroy();
      reject(new Error("Zeitüberschreitung"));
    });
    socket.on("error", reject);
  });
}

async function checkWhoisAsync(host) {
  const ianaResult = await queryWhois("whois.iana.org", host);
  // Match only within the "whois:" line itself (anchored, single-line) — some TLDs (e.g. .app)
  // leave this field blank because they don't run a classic port-43 whois service, and a
  // cross-line match here previously picked up the next field's label as a bogus "hostname".
  const match = ianaResult.match(/^whois:[ \t]*(\S+)?[ \t]*$/m);
  const referredServer = match && match[1] ? match[1] : null;
  return referredServer ? await queryWhois(referredServer, host) : ianaResult;
}

// Best-effort field extraction across registries — formats vary a lot, so this tries several
// known label spellings and simply returns null (not an error) if none match. Used only by the
// full-check supertool's summary; the Whois tab always shows the complete raw text regardless.
function extractWhoisFields(raw) {
  const expiryMatch = raw.match(/(?:Registry Expiry Date|Registrar Registration Expiration Date|Expiry Date|Expiration Date|paid-till)\s*:\s*(.+)/i);
  const registrarMatch = raw.match(/Registrar\s*:\s*(.+)/i);
  return {
    expiryDate: expiryMatch ? expiryMatch[1].trim() : null,
    registrar: registrarMatch ? registrarMatch[1].trim() : null,
  };
}

app.post("/api/whois", expensiveLimit, async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  try {
    const raw = await checkWhoisAsync(host);
    const responseBody = { host, raw: raw.slice(0, 8000) };
    logHistory("whois", host, currentUser(req), {}, responseBody, req.checkCustomer);
    res.json(responseBody);
  } catch (err) {
    res.status(502).json({ error: err.message || "Whois-Abfrage fehlgeschlagen" });
  }
});

// --- Blacklist / RBL check ---
// Standard reversed-octet DNSBL query format (A-record lookup against <reversed-ip>.<zone>) —
// works identically across all of these. Eight well-established, still-operational lists as of
// this writing; more can be added here without touching anything else.
const BLACKLISTS = [
  { zone: "zen.spamhaus.org", label: "Spamhaus ZEN" },
  { zone: "b.barracudacentral.org", label: "Barracuda Reputation" },
  { zone: "dnsbl.sorbs.net", label: "SORBS" },
  { zone: "bl.spamcop.net", label: "SpamCop" },
  { zone: "cbl.abuseat.org", label: "Composite Blocking List (CBL)" },
  { zone: "psbl.surriel.com", label: "Passive Spam Block List (PSBL)" },
  { zone: "dnsbl-1.uceprotect.net", label: "UCEPROTECT Level 1" },
  { zone: "ubl.unsubscore.com", label: "Lashback UBL" },
];

async function checkBlacklistsAsync(host) {
  let ip = host;
  if (!net.isIP(host)) {
    const addrs = await dns.resolve4(host);
    ip = addrs[0];
  }
  const reversed = ip.split(".").reverse().join(".");
  // Auswertung in lib/blacklist.js: Ablehnungscodes und Fehler zählen weder als Listung noch als sauber.
  const results = await Promise.all(BLACKLISTS.map((bl) => blacklist.checkZone(reversed, bl, (name) => dns.resolve4(name))));
  return { ip, results };
}

app.post("/api/blacklist", expensiveLimit, async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  try {
    const { ip, results } = await checkBlacklistsAsync(host);
    const responseBody = { host, ip, results };
    logHistory("blacklist", host, currentUser(req), {}, responseBody, req.checkCustomer);
    res.json(responseBody);
  } catch (err) {
    res.status(502).json({ error: err.message || "Blacklist-Prüfung fehlgeschlagen (Host nicht auflösbar?)" });
  }
});

// --- Full check ("Supertool") ---
// Runs every check above in parallel against one host and adds a couple of things that only
// make sense as part of a combined view: SPF/DMARC presence (cheap TXT lookups) and a scan of
// common ports. Every sub-check is individually best-effort (.catch) so one slow/broken piece
// (e.g. no MX record, or a host that blocks port scans) never fails the whole report — it just
// shows as unavailable in that section while everything else still comes back.
const COMMON_PORTS = [
  { port: 21, label: "FTP" },
  { port: 22, label: "SSH" },
  { port: 23, label: "Telnet" },
  { port: 25, label: "SMTP" },
  { port: 53, label: "DNS" },
  { port: 80, label: "HTTP" },
  { port: 110, label: "POP3" },
  { port: 143, label: "IMAP" },
  { port: 443, label: "HTTPS" },
  { port: 3306, label: "MySQL" },
  { port: 3389, label: "RDP" },
  { port: 5432, label: "PostgreSQL" },
  { port: 8080, label: "HTTP-Alt" },
  { port: 8443, label: "HTTPS-Alt" },
];
const RISKY_OPEN_PORTS = new Set([21, 23, 3306, 3389, 5432]);

// Extracted so the SSL-Watchlist's weekly digest can reuse the exact same checks/issue logic as
// the interactive Gesamt-Check tab, instead of a second, drifting copy. `ip` is passed in by the
// caller (both call sites already need it resolved+guarded before this runs).
async function runFullCheck(host, ip) {
  const sni = net.isIP(host) ? undefined : host;

  const [aRecords, mxRecords, nsRecords, txtRecords, dmarcRecords, ports, ssl, httpResult, whoisRaw, blacklistData] = await Promise.all([
    dns.resolve4(host).catch(() => []),
    dns.resolveMx(host).then((r) => r.map((m) => `${m.priority} ${m.exchange}`)).catch(() => []),
    dns.resolveNs(host).catch(() => []),
    dns.resolveTxt(host).then((r) => r.map((c) => c.join(""))).catch(() => []),
    dns
      .resolveTxt(`_dmarc.${host}`)
      .then((r) => r.map((c) => c.join("")))
      .catch(() => []),
    Promise.all(COMMON_PORTS.map(async (p) => ({ ...p, ...(await checkPortAsync(ip, p.port, 3000)) }))),
    checkSslAsync(ip, sni, 443, 5000),
    checkHttpsHeaders(ip, host),
    checkWhoisAsync(host).catch(() => ""),
    checkBlacklistsAsync(host).catch(() => ({ ip: null, results: [] })),
  ]);

  const spf = txtRecords.find((t) => t.toLowerCase().startsWith("v=spf1")) || null;
  const dmarc = dmarcRecords.find((t) => t.toLowerCase().startsWith("v=dmarc1")) || null;
  const whois = whoisRaw ? extractWhoisFields(whoisRaw) : { expiryDate: null, registrar: null };

  const issues = [];
  if (httpResult.reachable) {
    if (!httpResult.hsts) issues.push({ severity: "warn", text: "Kein HSTS-Header gesetzt" });
    if (!httpResult.csp) issues.push({ severity: "info", text: "Keine Content-Security-Policy gesetzt" });
  } else {
    issues.push({ severity: "warn", text: "HTTPS (Port 443) antwortet nicht auf HTTP-Ebene" });
  }
  if (ssl.error) {
    issues.push({ severity: "warn", text: `Kein gültiges TLS-Handshake auf Port 443 (${ssl.error})` });
  } else {
    if (!ssl.authorized) issues.push({ severity: "warn", text: "TLS-Zertifikat ist nicht vertrauenswürdig (selbstsigniert o.ä.)" });
    if (ssl.daysRemaining <= 14) issues.push({ severity: "critical", text: `TLS-Zertifikat läuft in ${ssl.daysRemaining} Tag(en) ab` });
    else if (ssl.daysRemaining <= 30) issues.push({ severity: "warn", text: `TLS-Zertifikat läuft in ${ssl.daysRemaining} Tagen ab` });
  }
  if (mxRecords.length > 0 && !spf) issues.push({ severity: "warn", text: "Mailserver vorhanden, aber kein SPF-Record" });
  if (mxRecords.length > 0 && !dmarc) issues.push({ severity: "warn", text: "Mailserver vorhanden, aber kein DMARC-Record" });
  ports
    .filter((p) => p.open && RISKY_OPEN_PORTS.has(p.port))
    .forEach((p) => issues.push({ severity: "warn", text: `Port ${p.port} (${p.label}) ist von außen erreichbar` }));
  (blacklistData.results || [])
    .filter((r) => r.listed)
    .forEach((r) => issues.push({ severity: "critical", text: `Auf Blacklist gelistet: ${r.label}` }));

  return {
    host,
    dns: { a: aRecords, mx: mxRecords, ns: nsRecords, spf, dmarc },
    ports,
    ssl,
    http: httpResult,
    whois,
    blacklist: blacklistData,
    issues,
  };
}

app.post("/api/fullcheck", expensiveLimit, async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  let ip;
  try {
    ip = await resolveTarget(host);
  } catch (err) {
    if (handleTargetError(err, res)) return;
    throw err;
  }
  const responseBody = await runFullCheck(host, ip);
  logHistory("full", host, currentUser(req), {}, responseBody, req.checkCustomer);
  res.json(responseBody);
});

// --- SSL-Watchlist ---
// A small persisted list of domains to keep an eye on, re-checked in the background. Flat JSON
// file on a named volume, same pattern as speak's library.json — this doesn't need a real
// database. View-only: no email/Slack alerting exists yet in this stack (see the security audit
// memory's D4 note), so this is a dashboard you check, not a paging system.
const DATA_DIR = "/data";
const WATCHLIST_FILE = path.join(DATA_DIR, "watchlist.json");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(WATCHLIST_FILE)) fs.writeFileSync(WATCHLIST_FILE, "[]");

function readWatchlist() {
  try {
    return JSON.parse(fs.readFileSync(WATCHLIST_FILE, "utf8"));
  } catch {
    return [];
  }
}
// Write-to-temp-then-rename so a crash mid-write can never leave a truncated/corrupt file behind.
function saveWatchlist(list) {
  const tmp = WATCHLIST_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, WATCHLIST_FILE);
}

async function refreshWatchlistEntry(entry) {
  entry.lastChecked = new Date().toISOString();
  try {
    if (entry.type === "domain") {
      const raw = await checkWhoisAsync(entry.host);
      const fields = extractWhoisFields(raw);
      entry.ssl = null;
      if (!fields.expiryDate) {
        entry.domainExpiry = null;
        entry.error = "Kein Ablaufdatum im Whois-Eintrag gefunden";
      } else {
        const parsed = domainExpiry.parseWhoisExpiry(fields.expiryDate);
        if (!parsed.valid) {
          entry.domainExpiry = { raw: fields.expiryDate };
          entry.error = `Ablaufdatum konnte nicht interpretiert werden: ${fields.expiryDate}`;
        } else {
          entry.domainExpiry = { date: parsed.date, daysRemaining: domainExpiry.daysUntil(parsed.date), registrar: fields.registrar };
          entry.error = null;
        }
      }
    } else {
      const ip = await resolveTarget(entry.host);
      const result = await checkSslAsync(ip, entry.host, 443, 5000);
      entry.domainExpiry = null;
      if (result.error) {
        entry.ssl = null;
        entry.error = result.error;
      } else {
        entry.ssl = { issuer: result.issuer, validTo: result.validTo, daysRemaining: result.daysRemaining, authorized: result.authorized };
        entry.error = null;
      }
    }
  } catch (err) {
    entry.ssl = null;
    entry.domainExpiry = null;
    entry.error = err.message || "Prüfung fehlgeschlagen";
  }
  return entry;
}

// Einträge eines Kunden im zentralen Papierkorb erscheinen nicht (lib/customer-trash.js); sie
// bleiben in der Datei stehen und kommen zurück, sobald der Kunde wiederhergestellt ist. Einträge
// inaktiver Kunden nur mit ?inactive=1; der Kundenname ist der aktuelle aus dem Kundenstamm.
app.get("/api/watchlist", async (req, res) => {
  // L-9: höchstens alle fünf Minuten mit status abgleichen, damit ein dort gelöschter Monitor
  // nicht bis zum nächsten Stundenlauf als „in status überwacht“ dasteht.
  await reconcileStatusMonitors().catch((err) => console.error("Abgleich mit status fehlgeschlagen", err));
  const entries = forList(readWatchlist(), await customersProxy.trashedIds(), await customersProxy.directory(), {
    includeInactive: req.query.inactive === "1",
  });
  res.json({ entries });
});

// Direktaufruf (Prüfen/Digest) eines Eintrags, dessen Kunde im Papierkorb liegt: 404 mit Hinweis.
async function guardTrashedEntry(id, res) {
  const entry = readWatchlist().find((e) => e.id === id);
  if (entry && isTrashed(entry, await customersProxy.trashedIds())) {
    res.status(404).json({ error: TRASH_MESSAGE });
    return false;
  }
  return true;
}

const WATCHLIST_TYPES = ["ssl", "domain"];

app.post("/api/watchlist", async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
  const type = WATCHLIST_TYPES.includes(req.body.type) ? req.body.type : "ssl";
  const customer = String(req.body.customer || "").trim().slice(0, 100) || null;
  // Additiv zum Freitext-Kundenfeld: gesetzt, wenn das Auswahlfeld einen Treffer aus dem
  // Kundenstamm-Proxy (GET /api/customers) übernommen hat. Bleibt null bei Freitext oder wenn der
  // Kundenstamm nicht erreichbar war — dann funktioniert die Watchlist wie zuvor.
  const customerCentralId = String(req.body.customerCentralId || "").trim() || null;
  // Ablehnend vor dem Speichern: eine mitgeschickte Kundenkennung muss im Kundenstamm existieren
  // und darf nicht im Papierkorb liegen — sie wirkt bis in status (`to-status` gibt sie weiter).
  // Ist der Kundenstamm nicht erreichbar, bleibt es beim bisherigen Verhalten (Freitext zählt).
  if (customerCentralId) {
    const known = await customersProxy.list();
    if (known.available && !known.customers.some((c) => String(c.id) === customerCentralId)) {
      return res.status(400).json({ error: "Unbekannter Kunde" });
    }
    if (isTrashed({ customerCentralId }, await customersProxy.trashedIds())) return res.status(400).json({ error: TRASH_MESSAGE });
  }
  const list = readWatchlist();
  // Same host can appear once per type (SSL-Ablauf and Domain-Ablauf are independent things worth
  // watching separately), just not twice with the same type.
  if (list.some((e) => e.host === host && (e.type || "ssl") === type)) {
    return res.status(400).json({ error: "Host ist mit diesem Typ bereits auf der Watchlist" });
  }
  // Validate the target is even allowed BEFORE adding it — a blocked target must be rejected
  // outright, not silently added with a permanent error state sitting on the watchlist forever.
  try {
    await resolveTarget(host);
  } catch (err) {
    if (handleTargetError(err, res)) return;
    throw err;
  }
  let entry = {
    id: nodeCrypto.randomUUID(),
    host,
    type,
    customer,
    customerCentralId,
    addedBy: currentUser(req),
    addedAt: new Date().toISOString(),
    lastChecked: null,
    ssl: null,
    domainExpiry: null,
    error: null,
  };
  entry = await refreshWatchlistEntry(entry);
  // Re-read after the (slow) check: the list may have changed meanwhile, and the snapshot from
  // before the await must never be written back wholesale (would revive deleted entries).
  const current = readWatchlist();
  if (current.some((e) => e.host === host && (e.type || "ssl") === type)) {
    return res.status(400).json({ error: "Host ist mit diesem Typ bereits auf der Watchlist" });
  }
  current.push(entry);
  saveWatchlist(current);
  res.status(201).json(entry);
});

// Shared plumbing for every "check, then write back" path: only the checked fields of the one
// entry are merged into the then-current list (see lib/watchlist-merge.js for the why).
const watchlistStore = { readList: readWatchlist, saveList: saveWatchlist };
// Re-Audit R3 L-R1: EIN Schloss für den gemerkten Ticket-Zustand (`ticketAlerts`) — Stundenlauf,
// Wochen-Digest, Einzelprüfung, Schalter und Löschen melden und schreiben nacheinander, jeweils aus
// dem dann aktuellen Zustand (lib/watchlist-merge.js commitChecked).
const ticketLock = watchlistMerge.createLock();
const processTickets = (entry) => watchTickets.process(entry);

// Blacklist im Stundenlauf (Re-Audit R3 L-R1) statt erst im Wochen-Digest — nur für Einträge mit
// „Ticket bei Befund“ (nur DNSBL, ein paar DNS-Abfragen). `unknown`: keine Liste hat verwertbar
// geantwortet (abgelehnt/Zeitüberschreitung) — dann weder Befund noch Entwarnung.
async function refreshBlacklistEntry(entry) {
  if (!entry.ticketOnFinding) return entry;
  const checkedAt = new Date().toISOString();
  try {
    const { ip, results } = await checkBlacklistsAsync(entry.host);
    const answered = results.filter((r) => r.state === "ok" || r.state === "listed");
    entry.blacklist = { checkedAt, ip, listed: results.filter((r) => r.listed).map((r) => r.label), unknown: answered.length === 0 };
  } catch (err) {
    entry.blacklist = { checkedAt, listed: [], unknown: true, error: (err && err.message) || "Prüfung fehlgeschlagen" };
  }
  return entry;
}

// Nach jeder Prüfung: Befundwechsel an tickets melden (nur mit „Ticket bei Befund"); der gemerkte
// Zustand `ticketAlerts` wird unter ticketLock mit den Prüffeldern je ID zurückgemergt.
const sslRefresh = {
  ...watchlistStore,
  refreshEntry: async (entry) => refreshBlacklistEntry(await refreshWatchlistEntry(entry)),
  process: processTickets,
  lock: ticketLock,
  fields: watchlistMerge.CHECK_FIELDS,
};

// Nachgeholte Zustellung aus der Outbox: Ticketnummer am Eintrag vermerken, wenn der Befund noch
// im gemeldeten Zustand steht.
async function noteDeliveredTicket(body, out) {
  const m = /^watch:(.+):(expiry|blacklist)$/.exec(String(body.externalId || ""));
  if (!m || !out.ticket || !out.ticket.label) return;
  await ticketLock(async () => {
    const list = readWatchlist();
    const cur = list.find((e) => e.id === m[1]);
    const alert = cur && cur.ticketAlerts && cur.ticketAlerts[m[2]];
    if (!alert || alert.state !== body.state) return;
    cur.ticketAlerts = { ...cur.ticketAlerts, [m[2]]: { ...alert, ticket: { label: out.ticket.label, url: out.ticket.url || null }, pending: false } };
    saveWatchlist(list);
  });
}
setInterval(() => watchTickets.retryPending().catch((err) => console.error("ticket outbox failed", err)), 5 * 60 * 1000).unref();

app.delete("/api/watchlist/:id", async (req, res) => {
  // Wie Prüfen/Bericht: ein Eintrag eines Kunden im Papierkorb ist nicht erreichbar (er kommt mit
  // dem Kunden zurück oder geht beim endgültigen Löschen mit).
  if (!(await guardTrashedEntry(req.params.id, res))) return;
  // Re-Audit R3 L-R1: noch feuernde Befunde gehen als „resolved“ an tickets (sonst bliebe das Ticket
  // ohne Quelle offen); scheitert das, übernimmt die Outbox. Unter ticketLock, damit kein
  // gleichzeitiger Lauf den Eintrag danach mit altem Zustand zurückschreibt.
  const removed = await ticketLock(async () => {
    const entry = readWatchlist().find((e) => e.id === req.params.id);
    if (!entry) return false;
    await watchTickets.process({ ...entry }, { disable: true, reason: "Eintrag wurde von der Watchlist gelöscht." });
    const list = readWatchlist();
    const next = list.filter((e) => e.id !== req.params.id);
    if (next.length === list.length) return false;
    saveWatchlist(next);
    return true;
  });
  if (!removed) return res.status(404).json({ error: "Nicht gefunden" });
  res.status(204).end();
});

app.post("/api/watchlist/:id/recheck", async (req, res) => {
  if (!(await guardTrashedEntry(req.params.id, res))) return;
  const entry = await watchlistMerge.refreshOne({ ...sslRefresh, id: req.params.id });
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  res.json(entry);
});

// „Dauerhaft überwachen": legt in status einen Zertifikats- bzw. Domain-Monitor an. Nur für
// Admins, weil status Monitore ebenfalls nur von Admins anlegen lässt. Die Monitor-Kennung wird
// am Eintrag vermerkt, damit die Liste danach „In status überwacht" zeigt.
// L-1 (Tiefe-Paket lookup-go-tiefe): nach der Übernahme prüft lookup den Eintrag NICHT mehr selbst
// (Stundenlauf und Wochenbericht überspringen ihn, siehe skipForRuns) — keine Doppelüberwachung.
// Stand „Ticket bei Befund“ geht als „Ticket anlegen“ an den Monitor; noch gemeldete Befunde aus
// lookup gehen als erledigt an tickets, weitere Meldungen kommen von status.
async function transferEntry(id) {
  const entry = readWatchlist().find((e) => e.id === id);
  if (!entry) return { ok: false, status: 404, error: "Nicht gefunden" };
  const result = await statusLink.createMonitor({
    host: entry.host,
    type: entry.type || "ssl",
    customerCentralId: entry.customerCentralId,
    createTicket: !!entry.ticketOnFinding,
  });
  if (!result.ok) return { ok: false, status: 502, error: result.error };
  // Unter ticketLock und frisch gelesen: ein Hintergrundlauf während des Aufrufs bleibt erhalten.
  await ticketLock(async () => {
    const cur = readWatchlist().find((e) => e.id === id);
    if (!cur) return;
    let alerts = cur.ticketAlerts;
    if (cur.ticketOnFinding) {
      // "Monitoring" statt Slug "status" — Anzeigename aus APP_NAMES (shared/links.js), landet als
      // Text am Ticket, kein server-seitiger Zugriff auf shared/ moeglich (eigenes Image).
      const checked = await watchTickets.process({ ...cur }, { disable: true, reason: "In Monitoring übernommen — weitere Meldungen kommen vom Monitor in Monitoring." });
      alerts = checked.ticketAlerts;
    }
    const list = readWatchlist();
    const found = list.find((e) => e.id === id);
    if (!found) return;
    found.statusMonitorId = result.monitor.id;
    found.statusTransferredAt = new Date().toISOString();
    delete found.statusLost;
    delete found.statusInactiveSince;
    found.ticketOnFinding = false;
    if (alerts) found.ticketAlerts = alerts;
    saveWatchlist(list);
  });
  return { ok: true, monitor: result.monitor, existing: result.existing };
}

// L-9: Hinweis „Monitor in status gelöscht“ ausblenden (lookup prüft den Eintrag ohnehin wieder
// selbst). Erneut übernehmen geht über /to-status und nimmt den Hinweis ebenfalls weg.
app.post("/api/watchlist/:id/status-lost/dismiss", async (req, res) => {
  const found = await ticketLock(async () => {
    const list = readWatchlist();
    const entry = list.find((e) => e.id === req.params.id);
    if (!entry) return null;
    if (entry.statusLost) {
      delete entry.statusLost;
      saveWatchlist(list);
    }
    return entry;
  });
  if (!found) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ entry: found });
});

app.post("/api/watchlist/:id/to-status", async (req, res) => {
  // Recht „lookup.nach-status“ prüft die Regeltabelle (lib/permissions.js); vorher nur admins.
  if (!(await guardTrashedEntry(req.params.id, res))) return;
  const r = await transferEntry(req.params.id);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ monitor: r.monitor, existing: r.existing });
});

// Massenübernahme (L-1): alle noch selbst geprüften Einträge eines Kunden (`customerCentralId`,
// "none" = ohne Kunde) oder eine Liste von Kennungen. Angebot in der Oberfläche, nie automatisch.
// Einträge von Kunden im Papierkorb und schon übernommene werden übersprungen.
app.post("/api/watchlist/to-status", async (req, res) => {
  const body = req.body || {};
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : null;
  const customer = body.customerCentralId == null ? null : String(body.customerCentralId);
  if (!ids && customer === null && body.all !== true) return res.status(400).json({ error: "ids, customerCentralId oder all angeben" });
  const trashed = await customersProxy.trashedIds();
  const picked = readWatchlist().filter((e) => {
    if (e.statusMonitorId || isTrashed(e, trashed)) return false;
    if (ids) return ids.includes(e.id);
    if (customer === "none") return !e.customerCentralId;
    if (customer !== null) return String(e.customerCentralId || "") === customer;
    return true;
  });
  if (picked.length > MAX_TRANSFER_BULK) return res.status(400).json({ error: `Höchstens ${MAX_TRANSFER_BULK} Einträge auf einmal` });
  const results = [];
  for (const e of picked) {
    const r = await transferEntry(e.id);
    results.push({ id: e.id, host: e.host, type: e.type || "ssl", ok: r.ok, error: r.ok ? null : r.error, monitor: r.monitor || null, existing: !!r.existing });
  }
  res.json({ results, transferred: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
});

// Übernahme aus den Ergebnisreitern (L-1): SSL, Whois (Domain-Ablauf), Blacklist, E-Mail-Sicherheit
// und DNS. Steht derselbe Host mit derselben Art (ssl/domain) schon auf der Watchlist, wird der
// Eintrag mit übernommen, statt daneben einen zweiten Weg zu haben.
async function transferFromResult({ host: rawHost, type }, customer) {
  const host = normalizeHost(rawHost);
  if (!isValidHost(host)) return { ok: false, status: 400, error: "Ungültiger Host" };
  if (!Object.prototype.hasOwnProperty.call(TRANSFER_TYPES, type)) return { ok: false, status: 400, error: "Unbekannte Überwachungsart" };
  const customerId = customer ? customer.id : null;
  const onList = readWatchlist().find((e) => e.host === host && (e.type || "ssl") === type && (e.customerCentralId || null) === customerId && !e.statusMonitorId);
  if (onList) return { ...(await transferEntry(onList.id)), watchlistId: onList.id };
  const r = await statusLink.createMonitor({ host, type, customerCentralId: customerId });
  return r.ok ? r : { ok: false, status: 502, error: r.error };
}

app.post("/api/status-monitors", async (req, res) => {
  const c = await resolveCheckCustomer(req.body, customersProxy);
  if (!c.ok) return res.status(c.status).json({ error: c.error });
  const r = await transferFromResult(req.body || {}, c.customer);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.status(r.existing ? 200 : 201).json({ monitor: r.monitor, existing: r.existing, watchlistId: r.watchlistId || null });
});

app.post("/api/status-monitors/bulk", async (req, res) => {
  const items = Array.isArray(req.body && req.body.items) ? req.body.items : null;
  if (!items || items.length === 0) return res.status(400).json({ error: "Keine Einträge" });
  if (items.length > MAX_TRANSFER_BULK) return res.status(400).json({ error: `Höchstens ${MAX_TRANSFER_BULK} Einträge auf einmal` });
  const c = await resolveCheckCustomer(req.body, customersProxy);
  if (!c.ok) return res.status(c.status).json({ error: c.error });
  const results = [];
  for (const item of items) {
    const r = await transferFromResult({ host: item && item.host, type: item && item.type }, c.customer);
    results.push({ host: String((item && item.host) || ""), type: String((item && item.type) || ""), ok: r.ok, error: r.ok ? null : r.error, monitor: r.monitor || null, existing: !!r.existing });
  }
  res.json({ results, transferred: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
});

// „Ticket bei Befund" je Eintrag (Paket alarm-ticket, Vorgabe aus). Beim Einschalten wird ein schon
// bestehender Befund sofort gemeldet (aus dem letzten Prüfergebnis, ohne neue Prüfung).
app.put("/api/watchlist/:id/ticket-rule", async (req, res) => {
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled muss ein Wahrheitswert sein" });
  if (!(await guardTrashedEntry(req.params.id, res))) return;
  // Ausschalten meldet noch offene Befunde als erledigt, Einschalten meldet bestehende sofort —
  // unter ticketLock wie alle Schreiber von `ticketAlerts` (Re-Audit R3 L-R1).
  const cur = await ticketLock(async () => {
    const entry = readWatchlist().find((e) => e.id === req.params.id);
    if (!entry) return null;
    const checked = await watchTickets.process({ ...entry, ticketOnFinding: req.body.enabled }, { disable: !req.body.enabled });
    const list = readWatchlist();
    const found = list.find((e) => e.id === req.params.id);
    if (!found) return null;
    found.ticketOnFinding = req.body.enabled;
    if (checked.ticketAlerts) found.ticketAlerts = checked.ticketAlerts;
    saveWatchlist(list);
    return found;
  });
  if (!cur) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ entry: cur, intake: watchTickets.enabled });
});

// Background refresh — hourly is plenty for a certificate-expiry watchlist; each entry is
// independently best-effort so one unreachable host never blocks the others. Only the checked
// fields are merged back per entry, so a POST/DELETE during the (minutes-long) pass survives.
// Hintergrundläufe prüfen keine Einträge von Kunden im Papierkorb und keine, die nach status
// übernommen sind (L-1: dort überwacht der Monitor, lookup prüft nicht doppelt).
// L-9: ein in status PAUSIERTER Monitor zählt nicht — dann prüft lookup solange selbst mit.
async function skipForRuns() {
  const trashed = await customersProxy.trashedIds();
  return (entry) => isTrashed(entry, trashed) || statusReconcile.checkedByStatus(entry);
}

// L-9 (Tiefe-Audit T1): Abgleich der übernommenen Einträge mit status. Gelöschte Monitore geben
// den Eintrag an lookup zurück (mit Hinweis), pausierte lassen lookup mitprüfen. Ist status nicht
// erreichbar, bleibt alles, wie es ist. Ohne `force` höchstens alle fünf Minuten.
const RECONCILE_MIN_GAP_MS = 5 * 60 * 1000;
let lastReconcileAt = 0;
async function reconcileStatusMonitors({ force = false } = {}) {
  if (!force && Date.now() - lastReconcileAt < RECONCILE_MIN_GAP_MS) return null;
  lastReconcileAt = Date.now();
  const ids = readWatchlist().filter((e) => e.statusMonitorId).map((e) => Number(e.statusMonitorId));
  if (ids.length === 0) return null;
  const r = await statusLink.monitorStates(ids);
  if (!r.ok) return null;
  const queried = new Set(ids);
  return ticketLock(async () => {
    const list = readWatchlist();
    const subset = list.filter((e) => e.statusMonitorId && queried.has(Number(e.statusMonitorId)));
    const out = statusReconcile.applyStatusStates(subset, r.states, new Date().toISOString());
    if (out.lost || out.paused || out.resumed) {
      saveWatchlist(list);
      console.log(`Abgleich mit status: ${out.lost} Monitor(e) gelöscht, ${out.paused} pausiert, ${out.resumed} wieder aktiv`);
    }
    return out;
  });
}

// L-10 (Tiefe-Audit T1): Kunden, die im Kundenstamm endgültig gelöscht sind (Papierkorb-Frist
// abgelaufen), verlieren in lookup Verlauf und Watchlist-Einträge. Nur mit erreichbarem
// Kundenstamm — ohne Antwort ist die Menge leer und nichts wird gelöscht.
async function purgeCustomerData() {
  const purged = await customersProxy.purgedIds();
  if (!purged || purged.size === 0) return { history: 0, watchlist: 0 };
  const history = historyDb.purgeCustomers(purged);
  const watchlist = await ticketLock(async () => {
    const list = readWatchlist();
    const next = list.filter((e) => !(e.customerCentralId && purged.has(String(e.customerCentralId))));
    if (next.length !== list.length) saveWatchlist(next);
    return list.length - next.length;
  });
  if (history || watchlist) console.log(`Endgültig gelöschte Kunden: ${history} Verlaufseinträge und ${watchlist} Watchlist-Einträge entfernt`);
  return { history, watchlist };
}

async function runHourlyRefresh() {
  await purgeCustomerData().catch((err) => console.error("Kundendaten-Löschung fehlgeschlagen", err));
  await reconcileStatusMonitors({ force: true }).catch((err) => console.error("Abgleich mit status fehlgeschlagen", err));
  watchlistMerge.runRefreshPass({ ...sslRefresh, skip: await skipForRuns() }).catch((err) => console.error("watchlist refresh failed", err));
}
// Erster Lauf wenige Minuten nach dem Start statt erst nach einer Stunde — sonst verschob jeder
// Deploy die Prüfung um eine volle Stunde.
setTimeout(() => runHourlyRefresh().catch((err) => console.error("watchlist refresh failed", err)), 5 * 60 * 1000).unref();
setInterval(() => runHourlyRefresh().catch((err) => console.error("watchlist refresh failed", err)), 60 * 60 * 1000).unref();

// Weekly "domain health digest" — reuses the exact same Gesamt-Check logic the interactive tab
// uses, run automatically for every watchlisted domain instead of only on demand. View-only, same
// as the rest of the watchlist: no email/Slack alerting infra exists yet, so this stores the last
// result for the UI to show rather than pushing it anywhere.
async function refreshDigestEntry(entry) {
  try {
    const ip = await resolveTarget(entry.host);
    const result = await runFullCheck(entry.host, ip);
    entry.digest = { generatedAt: new Date().toISOString(), issues: result.issues };
  } catch (err) {
    entry.digest = { generatedAt: new Date().toISOString(), issues: [], error: err.message || "Prüfung fehlgeschlagen" };
  }
  return entry;
}

const digestRefresh = {
  ...watchlistStore,
  refreshEntry: refreshDigestEntry,
  process: processTickets,
  lock: ticketLock,
  fields: watchlistMerge.DIGEST_FIELDS,
};

async function runWeeklyDigests() {
  return watchlistMerge.runRefreshPass({ ...digestRefresh, skip: await skipForRuns() });
}
// Der letzte Lauf steht auf dem Volume (lib/digest-schedule.js) — ein Neustart setzt die Woche
// nicht mehr zurück. Stündlich (und kurz nach dem Start) wird geprüft, ob ein Lauf fällig ist.
// Erster Lauf 10 min nach dem allerersten Start statt erst nach einer Woche (Re-Audit R3 L-R1).
const digestSchedule = createDigestSchedule({ file: path.join(DATA_DIR, "digest-state.json"), run: runWeeklyDigests, firstRunDelayMs: 10 * 60 * 1000 });
const checkDigest = () => digestSchedule.checkAndRun().catch((err) => console.error("weekly digest failed", err));
setTimeout(checkDigest, 10 * 60 * 1000).unref();
setInterval(checkDigest, 60 * 60 * 1000).unref();

app.post("/api/watchlist/:id/digest", async (req, res) => {
  if (!(await guardTrashedEntry(req.params.id, res))) return;
  const entry = await watchlistMerge.refreshOne({ ...digestRefresh, id: req.params.id });
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  res.json(entry);
});

// --- Verlauf ---
// Every domain-security check (not the quick network utilities like port/subnet/MAC) is logged
// here: who ran it, when, a short ampel summary, and the full result for later comparison. Same
// Seit dem Tiefe-Paket lookup-go-tiefe (L-2) in SQLite (/data/lookup.db, lib/history-db.js) statt
// history.json: Filter nach Host/Art/Kunde/Nutzer, Seiten, 180 Tage Aufbewahrung. Der Altbestand
// aus history.json wird beim ersten Start einmal übernommen; die Datei bleibt als Sicherung liegen.
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const historyDb = createHistoryDb({ file: path.join(DATA_DIR, "lookup.db"), legacyFile: HISTORY_FILE });
try {
  const { imported } = historyDb.importLegacy();
  if (imported) console.log(`Verlauf: ${imported} Einträge aus history.json übernommen`);
} catch (err) {
  console.error("Verlauf: Übernahme aus history.json fehlgeschlagen", err);
}
const pruneHistory = () => {
  try {
    historyDb.prune();
  } catch (err) {
    console.error("Verlauf: Aufräumen fehlgeschlagen", err);
  }
  // L-10: Sicherung history.json 30 Tage nach der Übernahme löschen.
  try {
    if (historyDb.removeLegacyBackup().removed) console.log("Verlauf: Sicherung history.json 30 Tage nach der Übernahme gelöscht");
  } catch (err) {
    console.error("Verlauf: Sicherung history.json nicht gelöscht", err);
  }
};
pruneHistory();
setInterval(pruneHistory, 24 * 60 * 60 * 1000).unref();
const appendHistory = (entry) => historyDb.append(entry);
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    try {
      historyDb.close();
    } finally {
      process.exit(0);
    }
  });
}

const HISTORY_TYPE_LABELS = {
  full: "Gesamt-Check",
  emailsec: "E-Mail-Sicherheit",
  tlsdeep: "TLS-Tiefenprüfung",
  httpcheck: "HTTP-Sicherheit",
  ssl: "SSL-Zertifikat",
  whois: "Whois",
  blacklist: "Blacklist",
};

function logHistory(type, host, user, params, data, customer = null) {
  let status = "info";
  let summary = "";
  try {
    if (type === "full") {
      const critical = (data.issues || []).filter((i) => i.severity === "critical").length;
      const warn = (data.issues || []).filter((i) => i.severity === "warn").length;
      status = critical > 0 ? "fail" : warn > 0 ? "warn" : "ok";
      summary = critical > 0 ? `${critical} kritisch, ${warn} Warnung(en)` : warn > 0 ? `${warn} Warnung(en)` : "Keine Probleme";
    } else if (type === "emailsec") {
      const statuses = [data.spf.status, data.dmarc.status, data.mtaSts.status, data.tlsRpt.status, data.bimi.status, data.mx.status];
      status = statuses.includes("fail") ? "fail" : statuses.includes("warn") ? "warn" : "ok";
      summary = `SPF ${data.spf.status}, DMARC ${data.dmarc.status}`;
    } else if (type === "tlsdeep") {
      status = data.grade === "A" || data.grade === "B" ? "ok" : data.grade === "C" ? "warn" : "fail";
      summary = `Bewertung ${data.grade}`;
    } else if (type === "httpcheck") {
      status = data.grade === "A" || data.grade === "B" ? "ok" : data.grade === "C" ? "warn" : "fail";
      summary = `Bewertung ${data.grade}`;
    } else if (type === "ssl") {
      if (data.error) {
        status = "fail";
        summary = data.error;
      } else {
        status = data.daysRemaining <= 14 ? "fail" : data.daysRemaining <= 30 ? "warn" : "ok";
        summary = `${data.daysRemaining} Tage gültig`;
      }
    } else if (type === "whois") {
      status = "info";
      summary = "Whois abgefragt";
    } else if (type === "blacklist") {
      const listed = (data.results || []).some((r) => r.listed);
      status = listed ? "fail" : "ok";
      summary = listed ? "Gelistet" : "Sauber";
    }
  } catch {
    // Summarizing is best-effort cosmetics for the history list — never let it block logging or
    // (worse) the actual API response the user is waiting on.
  }
  const customerFields = customer ? { customerCentralId: customer.id, customerName: customer.name } : {};
  appendHistory({ id: nodeCrypto.randomUUID(), type, host, params: params || {}, user, timestamp: new Date().toISOString(), status, summary, result: data, ...customerFields });
}

// Verlaufseintrag eines Kunden im Papierkorb: weder in der Liste noch per Kennung erreichbar.
async function visibleHistoryEntry(id) {
  const entry = historyDb.find(id);
  if (!entry) return null;
  if (isTrashed(entry, await customersProxy.trashedIds())) return null;
  return entry;
}

app.get("/api/history", async (req, res) => {
  const host = req.query.host ? normalizeHost(String(req.query.host)) : null;
  const type = req.query.type ? String(req.query.type) : null;
  const customer = req.query.customer ? String(req.query.customer).slice(0, 100) : null;
  const user = req.query.user ? String(req.query.user).slice(0, 100) : null;
  const page = historyDb.list({
    host,
    type,
    customer,
    user,
    limit: parseInt(req.query.limit, 10) || 50,
    offset: parseInt(req.query.offset, 10) || 0,
    hiddenCustomers: await customersProxy.trashedIds(),
  });
  // Aktueller Kundenname (nach Umbenennen/Zusammenführen) statt des Namens zum Prüfzeitpunkt.
  const dir = await customersProxy.directory();
  res.json({
    total: page.total,
    limit: page.limit,
    offset: page.offset,
    entries: page.entries.map((e) => {
      const cur = e.customerCentralId && dir.names.get(String(e.customerCentralId));
      return { ...e, customerName: cur ? cur.name : e.customerName, typeLabel: HISTORY_TYPE_LABELS[e.type] || e.type };
    }),
  });
});

app.get("/api/history/:id", async (req, res) => {
  const entry = await visibleHistoryEntry(req.params.id);
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  res.json(entry);
});

app.post("/api/history/compare", async (req, res) => {
  const a = await visibleHistoryEntry(String(req.body.idA || ""));
  const b = await visibleHistoryEntry(String(req.body.idB || ""));
  if (!a || !b) return res.status(404).json({ error: "Eintrag nicht gefunden" });
  const diff = historyDiff.diffResults(a.result, b.result);
  const meta = (e) => ({ id: e.id, type: e.type, typeLabel: HISTORY_TYPE_LABELS[e.type] || e.type, host: e.host, timestamp: e.timestamp, summary: e.summary });
  res.json({ a: meta(a), b: meta(b), diff });
});

// --- Batch-Modus ---
// One domain per request, driven sequentially by the frontend (it awaits each response before
// starting the next) — deliberately NOT a single endpoint that fans out to all domains at once,
// so a 50-domain list doesn't open 200 simultaneous outbound connections. Per domain, the selected
// checks run in parallel (bounded to at most 4). Reuses the same building blocks as the single-
// domain tabs — the lighter "does SPF/DMARC exist" check here, not the full email-security chain
// walk, to keep a large batch reasonably fast.
async function runBatchCheck(host, checks) {
  const result = { host };
  const tasks = [];
  if (checks.ssl) {
    tasks.push(
      (async () => {
        try {
          const ip = await resolveTarget(host);
          const r = await checkSslAsync(ip, net.isIP(host) ? undefined : host, 443, 5000);
          if (r.error) result.ssl = { status: "fail", error: r.error };
          else result.ssl = { status: r.daysRemaining <= 14 ? "fail" : r.daysRemaining <= 30 ? "warn" : "ok", daysRemaining: r.daysRemaining, authorized: r.authorized };
        } catch (err) {
          result.ssl = { status: "fail", error: err.code === "EBLOCKEDTARGET" ? err.message : err.message || "Fehlgeschlagen" };
        }
      })()
    );
  }
  if (checks.email) {
    tasks.push(
      (async () => {
        try {
          const [spfTxts, dmarcTxts] = await Promise.all([
            dns.resolveTxt(host).then((r) => r.map((c) => c.join(""))).catch(() => []),
            dns.resolveTxt(`_dmarc.${host}`).then((r) => r.map((c) => c.join(""))).catch(() => []),
          ]);
          const spf = spfTxts.some((t) => /^v=spf1(\s|$)/i.test(t));
          const dmarc = dmarcTxts.some((t) => /^v=DMARC1(\s|;|$)/i.test(t));
          result.email = { status: spf && dmarc ? "ok" : !spf && !dmarc ? "fail" : "warn", spf, dmarc };
        } catch (err) {
          result.email = { status: "fail", error: err.message || "Fehlgeschlagen" };
        }
      })()
    );
  }
  if (checks.http) {
    tasks.push(
      (async () => {
        try {
          const chain = await followRedirectChain(host);
          const cookies = httpScore.analyzeCookies(chain.final ? chain.final.setCookie : []);
          const grade = httpScore.gradeHttpSecurity({
            reachable: !!chain.final,
            redirectsToHttps: chain.redirectsToHttps,
            hsts: chain.final && chain.final.hsts,
            csp: chain.final && chain.final.csp,
            xContentTypeOptions: chain.final && chain.final.xContentTypeOptions,
            xFrameOptions: chain.final && chain.final.xFrameOptions,
            referrerPolicy: chain.final && chain.final.referrerPolicy,
            permissionsPolicy: chain.final && chain.final.permissionsPolicy,
            serverLeaksVersion: httpScore.serverLeaksVersion(chain.final && chain.final.server),
            insecureCookieFound: cookies.some((c) => !c.secure),
          });
          result.http = { status: grade === "A" || grade === "B" ? "ok" : grade === "C" ? "warn" : "fail", grade };
        } catch (err) {
          result.http = { status: "fail", error: err.message || "Fehlgeschlagen" };
        }
      })()
    );
  }
  if (checks.blacklist) {
    tasks.push(
      (async () => {
        try {
          const { results } = await checkBlacklistsAsync(host);
          const listed = results.some((r) => r.listed);
          result.blacklist = { status: listed ? "fail" : "ok", listed };
        } catch (err) {
          result.blacklist = { status: "fail", error: err.message || "Host nicht auflösbar" };
        }
      })()
    );
  }
  await Promise.all(tasks);
  return result;
}

app.post("/api/batch-check", batchLimit, async (req, res) => {
  const host = normalizeHost(req.body.host);
  if (!isValidHost(host)) return res.json({ host: req.body.host, error: "Ungültiger Host" });
  const checks = req.body.checks || {};
  const result = await runBatchCheck(host, { ssl: !!checks.ssl, email: !!checks.email, http: !!checks.http, blacklist: !!checks.blacklist });
  res.json(result);
});

// --- Teilbarer PDF-Bericht ---
// One shared renderer for every check's "hand this to the customer" report, instead of one PDF
// builder per check type: the frontend already knows how to turn its own result into the generic
// {title, host, summaryLine, sections} shape (see build*PdfPayload() in app.js), so the server side
// only needs to know how to lay that shape out on a page. Reserves a logo box at the top — no
// upload/branding config exists yet, so it's just visually reserved space for now.
const REPORT_STATUS_COLORS = { ok: "#16a34a", warn: "#d97706", fail: "#dc2626", info: "#475569" };

app.post("/api/report-pdf", async (req, res) => {
  const report = reportPdf.sanitizeReportPayload(req.body);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="bericht-${(report.host || "bericht").replace(/[^a-z0-9.-]/gi, "_")}.pdf"`);

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  doc.pipe(res);

  // Logo des IT-Betriebs (Einstellungen → Unternehmen); ohne Logo bleibt die Stelle frei.
  drawLogos(doc, { company: await branding.companyLogo(), customer: null }, { x: 50, y: 40, width: 200, height: 45 }, { padding: 0 });

  doc.y = 40;
  doc.fontSize(18).fillColor("#111827").text(report.title, { align: "right" });
  doc.fontSize(11).fillColor("#4b5563").text(report.host, { align: "right" });
  doc.fontSize(9).fillColor("#9ca3af").text(new Date(report.generatedAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" }), { align: "right" });

  doc.y = 100;
  doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor("#e5e7eb").stroke();
  doc.moveDown();

  if (report.summaryLine) {
    doc.fontSize(13).fillColor(REPORT_STATUS_COLORS[report.summaryLine.status] || "#111827").text(report.summaryLine.text);
    doc.moveDown();
  }

  for (const section of report.sections) {
    if (section.heading) {
      doc.fontSize(13).fillColor("#111827").text(section.heading);
      doc.moveTo(50, doc.y + 2).lineTo(545, doc.y + 2).strokeColor("#e5e7eb").stroke();
      doc.moveDown(0.5);
    }
    for (const row of section.rows) {
      doc.fontSize(10).fillColor("#111827").text(`${row.label}: ${row.value}`);
    }
    for (const issue of section.issues) {
      doc.fontSize(9).fillColor("#dc2626").text(`• ${issue}`);
    }
    doc.moveDown();
  }

  doc.end();
});

// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Zentrale Fehler-Middleware, als letztes registriert (siehe lib/route-safety.js): antwortet mit
// 500 statt die Anfrage haengen zu lassen, und gibt dabei nie err.message nach aussen.
app.use(errorHandler);

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`lookup listening on ${PORT}`));
