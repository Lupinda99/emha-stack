require("./lib/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("./lib/customers-caller").install({ app: "doku" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("./lib/service-auth");
const express = require("express");
const nodeCrypto = require("crypto");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { parseBulkImport, parseWorkbook } = require("./bulk-import");
const { Pool } = require("pg");
const QRCode = require("qrcode");
const Anthropic = require("@anthropic-ai/sdk");
const { encryptField, decryptField, fieldAad, aadParts, isDecryptFailure } = require("./crypto-fields");
const { parseScanFile, guessDeviceType, diffAgainstExisting } = require("./import-scan");
const { parseWindowsExport, mergeDeviceSources } = require("./windows-import");
const { importDate } = require("./lib/import-date");
const deviceSearchQueries = require("./lib/device-search-queries");
const { parseRmmExport } = require("./rmm-import");
const deviceMatch = require("./device-match");
const deviceMerge = require("./device-merge");
const syncSuggestions = require("./sync-suggestions");
const permissions = require("./permissions");
const stackPerms = require("./lib/stack-perms");
const fieldValidate = require("./lib/field-validate");
const secretRoutes = require("./secret-routes");
const secretHistory = require("./lib/secret-history");
const { maskSecret } = secretRoutes;
const commandState = require("./command-state");
const commandBus = require("./lib/command-bus");
const commandGuard = require("./lib/command-guard");
const rmmHold = require("./lib/rmm-hold");
const overviewText = require("./lib/rmm-overview-text");
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
const ASSISTANT_HANDOFF = require("./lib/assistant-handoff");
const assistantForeign = require("./lib/assistant-foreign");
const commandQueue = require("./command-queue");
// Signierte RMM-Befehle (Paket H2): WebAuthn-Signaturen, Vertrauensliste, Modi (lib/signing.js).
const signing = require("./lib/signing");
const enrollGuard = require("./lib/enroll-guard");
const auditRedact = require("./lib/audit-redact");
const policyStore = require("./policy-store");
const policies = require("./policies");
const featureFlags = require("./feature-flags");
const rateLimit = require("./rate-limit");
const metrics = require("./metrics");
const rmmMonitor = require("./rmm-monitor");
const rmmRoutes = require("./rmm-routes");
const rmmReconcile = require("./lib/rmm-reconcile");
const agentApi = require("./agent-api");
const documentsRoutes = require("./documents-routes");
const assetsRoutes = require("./assets-routes");
const attachmentsRoutes = require("./attachments-routes");
const userNavRoutes = require("./user-nav-routes");
const registerRackRoutes = require("./rack-routes");
const toolsRoutes = require("./tools-routes");
const centralCustomers = require("./central-customers");
const dokuEvents = require("./lib/doku-events");
const { createExportHandler: createAuditExport } = require("./lib/audit-export");
const { auditSources } = require("./lib/audit-source");
const { runDataMigrations } = require("./data-migrations");
const searchLinks = require("./lib/search-links");
const { createCustomerSync, pgAdapter, CustomersUnavailableError } = require("./lib/customers-sync");
const { createGroupsSync } = require("./lib/customer-groups-sync");
const requestContext = require("./request-context");
const trash = require("./trash");
const { idParam } = require("./id-param");
const { parseBulkLocationTarget } = require("./lib/bulk-location");
const anthropicGuard = require("./lib/anthropic-guard");
const { computeAssetVersion, versionAssetUrls } = require("./lib/asset-version");
const PDFDocument = require("pdfkit");
const archiver = require("archiver");

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Whitelabel: Basisdomain und Produktname kommen aus der Umgebung (docker-compose reicht sie an
// jeden Dienst durch), damit im Quelltext kein Hostname und kein Markenname mehr steht. Beide
// haben einen Default, damit die App auch ohne gesetzte Variablen startet.
const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für PDFs/Druckansichten (lib/stack-branding.js, Kopie von settings/client/).
const { createBranding, drawLogos } = require("./lib/stack-branding");
const branding = createBranding({ app: "doku" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

const app = express();

// Caddy is the only thing that can ever reach this container (see the internal-secret gate below),
// and it always sets X-Forwarded-For/-Proto — trusting it here makes req.ip report the real client
// IP instead of Caddy's own container address. Needed for the assistant rate limiter's IP fallback
// below; harmless otherwise (no other code in this file relies on req.protocol/req.ip today).
app.set("trust proxy", true);

// Express 4's router does not catch a promise rejected inside an async handler — left alone, that
// request just hangs forever (no response ever sent) instead of failing cleanly, and previously
// depended entirely on the best-effort process-wide `unhandledRejection` net far below (which stops
// the *process* crashing but does nothing for the *request*, see the comment on that net). Wrapping
// app.get/post/patch/put/delete here, once, before any route is registered below, means every
// async handler's rejection is instead forwarded to Express's own error-handling middleware
// (registered near the bottom of this file) — with zero changes needed at each individual route.
["get", "post", "put", "patch", "delete"].forEach((method) => {
  const original = app[method].bind(app);
  app[method] = (routePath, ...handlers) => {
    const wrapped = handlers.map((h) =>
      typeof h === "function" && h.length < 4
        ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
        : h
    );
    return original(routePath, ...wrapped);
  };
});

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// Bereitschaft (Kap. 158): "lebt" ist nicht "kann arbeiten". Ohne Datenbank oder mit fehlenden
// Migrationen antwortet der Prozess zwar, darf aber keinen Verkehr bekommen — Compose und
// status.emha.app fragen deshalb hier, nicht bei /healthz.
let migrationsReady = false;
// Befund 7d: stimmt der Schluessel nicht, ist der Dienst nicht arbeitsfaehig — jeder Versuch,
// einen Datensatz mit Passwort zu speichern, wuerde abgewiesen, und jede Anzeige eines
// Passworts waere Schrott. Das gehoert nach /readyz und nicht nur ins Log: Compose nimmt den
// Container dann aus dem gesunden Zustand, statt ihn stillschweigend weiterlaufen zu lassen.
let encryptionReady = true;
let encryptionProblem = "";
app.get("/readyz", async (req, res) => {
  if (!migrationsReady) return res.status(503).json({ ready: false, reason: "Migrationen laufen noch" });
  if (!encryptionReady) return res.status(503).json({ ready: false, reason: `Feldverschlüsselung: ${encryptionProblem}` });
  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000)),
    ]);
    res.status(200).json({ ready: true });
  } catch (err) {
    res.status(503).json({ ready: false, reason: err.message === "timeout" ? "Datenbank antwortet nicht" : "Datenbank nicht erreichbar" });
  }
});

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im web-Netz kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
// --- Kundenstamm: Cockpit-Endpunkt für customers ------------------------------------------------
// Eigene, frühe Middleware/Routen NUR für /api/internal/customers/*: geprüft wird ausschließlich
// CUSTOMERS_INTERNAL_SECRET (nicht das App-eigene INTERNAL_SECRET weiter unten), und sie läuft VOR
// der normalen Internal-Auth-Sperre — sonst käme der Kundenstamm nie durch, er kennt das
// App-eigene Secret nicht (gleiches Muster wie tickets/server.js, siehe docs/module/customers.md).
//
// `getPool: () => pool` statt `pool` direkt: `pool` wird erst weiter unten als `const` angelegt
// (nach den Migrationen, wo die Datei sie schon immer hatte) — an dieser frühen Stelle referenziert
// zu werden träfe die zeitliche Initialisierungszone (TDZ). Die Pfeilfunktion wird erst beim
// tatsächlichen Request ausgewertet, zu dem Zeitpunkt ist `pool` längst zugewiesen (dasselbe
// Hoisting, auf das sich /metrics weiter unten schon verlässt).
const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
const CUSTOMERS_INTERNAL_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";

// Ansprechpartner aus dem Kundenstamm für buildEmergencyFacts (Notfallplan-Übernahme, K2,
// 2026-09-24 Live-Test-Befund): dieselbe interne Route, mit der auch der Kundenstamm-Abgleich und
// die Kundenakte selbst ihre Kontakte holen (customers/server.js, GET /api/internal/customers/:id/
// contacts). Reines Lesen, 3 s Zeitlimit — schlägt der Aufruf fehl (Kundenstamm down, Zeitlimit,
// kein Secret), liefert diese Funktion eine leere Liste statt zu werfen: central-customers.js'
// buildEmergencyFacts darf davon nie die übrigen Fakten (Geräte/Netz/Backup/M365) mit abbrechen.
async function fetchCentralContacts(centralId) {
  if (!CUSTOMERS_INTERNAL_SECRET || !centralId) return [];
  try {
    const res = await serviceAuth.serviceFetch("customers", `${CUSTOMERS_URL.replace(/\/+$/, "")}/api/internal/customers/${encodeURIComponent(centralId)}/contacts`, {
      iss: "doku",
      legacySecret: CUSTOMERS_INTERNAL_SECRET,
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.contacts) ? data.contacts : [];
  } catch {
    return [];
  }
}

app.use(
  "/api/internal/customers",
  centralCustomers.internalCustomersRouter({
    getPool: () => pool,
    secret: CUSTOMERS_INTERNAL_SECRET,
    domain: DOMAIN,
    expiringAssets: assetsRoutes.expiringAssets,
    expiringLicenses: expiringLicenseRows,
    expiringCredentials: expiringCredentialRows,
    // Kachel Doku-Reifegrad (Uebersicht-Runde 2026-09-22). toolsApi entsteht erst weiter unten
    // (toolsRoutes.register) - die Pfeilfunktion wird aber erst beim Request ausgewertet.
    completenessScore: (customerId) => toolsApi.completenessScore(customerId),
    fetchCentralContacts,
    // Kachel „RMM-Abdeckung" (Inventar-Abgleich, Paket P6). Erst beim Request ausgewertet (pool, TDZ).
    rmmCoverage: (customerId) => rmmReconcile.coverageForCustomer(pool, customerId),
    // Kachel „Gesundheitsscore" und Feld `health` (Paket D1). Erst beim Request ausgewertet (pool, TDZ).
    healthScore: (customerId, url) => require("./lib/health-score-store").summaryTile(pool, customerId, { url }),
    // Kachel „Grundschutz" und Feld `grundschutz` (Paket G2). Erst beim Request ausgewertet (pool, TDZ).
    grundschutz: (customerId, url) => require("./lib/compliance-store").summaryTile(pool, customerId, { url }),
  })
);

// --- Export-Paket der Kundenakte (Paket P13 on-offboarding) ------------------------------------
// Dieselben PDFs wie „Alles exportieren" (IT-Doku + Schränke), IMMER ohne Passwörter, nur für den
// Kundenstamm (lib/customer-export-internal.js). VOR der App-Sperre, Geheimnis wie die Cockpit-
// Routen. Die PDF-Helfer stehen weiter unten — die Pfeilfunktionen werden erst beim Request
// ausgewertet (TDZ, wie getPool).
app.get(
  "/api/internal/export",
  require("./lib/customer-export-internal").customerExportHandler({
    getPool: () => pool,
    secret: CUSTOMERS_INTERNAL_SECRET,
    version: require("./package.json").version,
    buildItDokuPdf: (req, customerId, customerName) => buildItDokuPdfBuffer(req, customerId, customerName),
    getRackFullData: (rackId) => getRackFullData(rackId),
    buildRackPdf: (data, customerName) => buildRackPdfBuffer(data, customerName),
    logAudit: (...args) => logAudit(...args),
  })
);

// --- Ops-Console: Fan-out-Endpunkte (Vertrag 2.2, 2026-09-22) -----------------------------------
// Dasselbe Muster und dasselbe Geheimnis wie der Cockpit-Router darüber: der Kundenstamm ruft an,
// stempelt mit CUSTOMERS_INTERNAL_SECRET, und alles, was nicht passt, bekommt 404. Muss ebenfalls
// VOR der App-eigenen Internal-Auth-Sperre stehen. `search` reicht genau die Funktion herein, die
// auch GET /api/search bedient (Sicherheitsbericht 3.3: keine zweite Suchimplementierung) —
// die Redaktion (keine Zugangsdaten, keine Hardware-Kennungen) passiert in central-customers.js.
app.use(
  "/api/internal",
  centralCustomers.internalConsoleRouter({
    getPool: () => pool,
    secret: CUSTOMERS_INTERNAL_SECRET,
    domain: DOMAIN,
    search: async (q, req) => globalSearch(q, { includeAgents: await consoleMayViewAgents(req) }),
    expiringAssets: assetsRoutes.expiringAssets,
    expiringLicenses: expiringLicenseRows,
    expiringCredentials: expiringCredentialRows,
    // Garantieende der Geräte (Paket P17 fristen): Attention ab 30 Tagen vor Ablauf. Erst beim Request
    // ausgewertet (pool, TDZ).
    expiringWarranties: (days, customerId) => require("./lib/warranty").expiringWarranties(pool, { days, customerId }),
    // GET /api/internal/deadlines (Paket P17 fristen): dieselbe Zusammenstellung wie GET /api/ablauf,
    // nur aktive Kunden (Papierkorb und inaktive fallen weg, wie im Erinnerungstakt).
    collectAblauf: (opts) => assetsRoutes.collectAblaufItems(pool, {
      ...opts,
      expiringLicenses: expiringLicenseRows,
      expiringCredentials: expiringCredentialRows,
      activeOnly: true,
    }),
    // „n Geräte ohne Agent" je Kunde (Inventar-Abgleich, Paket P6).
    rmmOrphanCounts: () => rmmReconcile.orphanCountsByCustomer(pool),
    // Zentrales Protokoll (P12): settings holt audit_log ab (Feld-Allowlist lib/audit-source.js).
    auditExport: createAuditExport({ app: "doku", sources: auditSources(() => pool) }),
    // „Kunde unter 60: n Geräte kritisch" (Gesundheitsscore, Paket D1).
    healthAttention: (opts) => require("./lib/health-score-store").attentionItems(pool, opts),
    // „n Geräte mit verbotener Software" (Grundschutz, Paket G2).
    grundschutzAttention: (opts) => require("./lib/compliance-store").attentionItems(pool, opts),
    // „Dauerwartung prüfen“: Einzelfenster über 7 Tage (Wartung-Delta, Paket G1).
    maintenanceAttention: (opts) => require("./lib/maintenance").attentionItems(pool, opts),
    // „n Skripte unsigniert – Automatik ausgesetzt“ / „n unsignierte Befehle in 24 h“ (Paket H2).
    signatureAttention: (opts) => require("./lib/signing").attentionItems(pool, opts),
  })
);

// „Verknüpft" (Paket objektref, 2026-10-01): Verknüpfungen einer Objektreferenz für den Chip
// (lib/related.js). Dasselbe Geheimnis und dieselbe Stelle wie die Console-Endpunkte darüber (VOR
// der Sperre, sonst 404). Rechte des Aufrufers: consolePermissionSet() — ohne tool-doku leer,
// Alarme/Agent nur mit rmm.view, Zugangsdaten nur als Zahl und nur mit doku.secrets.
app.use(
  "/api/internal/related",
  require("./lib/related").relatedRouter({ getPool: () => pool, secret: CUSTOMERS_INTERNAL_SECRET, domain: DOMAIN, permissionsOf: (req) => consolePermissionSet(req) })
);
// Gerätekarte der Ticketakte (Paket rmm-im-ticket, D4): GET /api/internal/devices/:key/brief. Absender
// nur tickets (Dienst-Token, im Übergang CUSTOMERS_INTERNAL_SECRET), VOR der Sperre wie die Endpunkte
// darüber. Der Nutzer des Tickets kommt als ?user= und X-Console-Groups; die Rechtemenge rechnet
// briefPermissionSet() — ohne Aufrufer oder tool-doku antwortet die Route `{}` (lib/device-brief.js).
app.use(
  "/api/internal/devices",
  require("./lib/device-brief").briefRouter({ getPool: () => pool, secret: CUSTOMERS_INTERNAL_SECRET, permissionsOf: (req) => briefPermissionSet(req) })
);
// Aktionskatalog für den Assistenten (Paket P5): Übergabe-Ziele dieser App. Gleiches Geheimnis und
// gleiche Stelle wie die Fan-out-Endpunkte darüber (vor der App-Sperre), sonst 404.
app.get("/api/internal/assistant-catalog", (req, res) => {
  if (!centralCustomers.secretMatches(req, CUSTOMERS_INTERNAL_SECRET, ["customers"])) return res.status(404).end();
  res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS });
});
// Kundenbericht (P10 monatsbericht): RMM-Kennzahlen eines Kunden und Monats für den Monatsbericht im
// Service Desk, GET /api/internal/report/monthly?customer=<central>&month=JJJJ-MM. Gleiches Muster und
// Geheimnis wie die Fan-out-Routen darüber, also ebenfalls VOR der App-Sperre. Die Zahlen kommen aus
// dem vorhandenen RMM-Monatsbericht (lib/customer-report.js); require erst beim Request (TDZ von
// rmmMonthlyReportRoutes weiter unten, schwere Module erst bei Bedarf).
// Paket G2 (2026-10-02): `app.use(` und die schließende Klammer fehlten seit dem Merge der Welle C — der
// Ausdruck lief als wirkungsloser Komma-Ausdruck, die Route war nie eingehängt (Abschnitt „Geräte und
// Sicherheit“ im Kundenbericht blieb leer). Wächter: server-wiring.test.js.
app.use(
  "/api/internal/report",
  require("./lib/customer-report").monthlyReportRouter({
    getPool: () => pool,
    secret: CUSTOMERS_INTERNAL_SECRET,
    // Absender nur der Service Desk (Kanten-Tabelle, Paket service-auth).
    secretMatches: (req, secret) => centralCustomers.secretMatches(req, secret, ["tickets"]),
    findLocalId: centralCustomers.findLocalId,
    buildReport: (db, customerId, month, opts) => require("./rmm-monthly-report-routes").buildMonthlyReport(db, customerId, month, opts),
    coverageFor: (customerId) => rmmReconcile.coverageForCustomer(pool, customerId),
  })
);

// Rückkanal tickets → doku (Re-Audit R1, N9): Alarm-Ticket gelöst/geschlossen → passende Alarme
// auflösen. Eigenes Geheimnis TICKETS_ALERTS_SECRET (lib/alert-tickets.js), daher VOR der
// App-eigenen Sperre; ohne gesetztes Geheimnis 404.
app.use(
  "/api/internal/rmm/alert-ticket-closed",
  require("./lib/alert-tickets").ticketClosedRouter({ express, getPool: () => pool, logAudit: (...args) => logAudit(...args) })
);

// Gerätezustand für die RMM-Automationsregeln in tickets (2026-09-29, lib/rmm-status-internal.js).
// Dasselbe Geheimnis wie der Rückkanal oben (TICKETS_ALERTS_SECRET), daher ebenfalls VOR der Sperre.
app.use(
  "/api/internal/rmm/devices",
  require("./lib/rmm-status-internal").rmmStatusRouter({ express, getPool: () => pool })
);

// Öffentliche API, RMM-Teil (Paket api-rmm, lib/rmm-api.js): tickets ruft hier im Namen des
// Schlüssel-Besitzers. Nur Dienst-Token von tickets (kein Übergang über ein altes Geheimnis), daher
// VOR der Sperre. Lesen über dieselben Bausteine wie die Oberfläche; jede Handlung geht über die Route
// der Oberfläche (Aufruf der eigenen App über 127.0.0.1 mit dem Besitzer, Marke RMM_API_NONCE) —
// alles erst beim Request aufgelöst (TDZ: INTERNAL_SECRET, jobEngine stehen weiter unten).
const RMM_API_NONCE = nodeCrypto.randomBytes(24).toString("base64url");
let rmmApiLoopback = null;
app.use(
  "/api/internal/rmm/api",
  express.json({ limit: "64kb" }),
  require("./lib/rmm-api").rmmApiRouter({
    getPool: () => pool,
    dispatch: (args) => {
      if (!rmmApiLoopback) rmmApiLoopback = require("./lib/rmm-api").createLoopback(app, { secret: INTERNAL_SECRET, nonce: RMM_API_NONCE });
      return rmmApiLoopback.call(args);
    },
    ownerPermissions: (username) => apiOwnerPermissions(username),
    demoAmong: (db, ids) => require("./lib/demo-customers").among(db, ids),
    haltState: (db, agent) => commandGuard.haltState(db, agent),
    incidentPaused: (db, deviceId) => require("./lib/incidents").automationPausedFor(db, deviceId),
    flagEnabled: (db, flag, ctx) => featureFlags.isEnabled(db, flag, ctx),
    flagOffText: (flag) => featureFlags.offSentence(flag),
    effectivePolicy: (db, agent) => policyStore.effectiveForAgent(db, agent),
    policyAllows: (values, cap, level) => policies.allows(values, cap, level),
    policySettings: policies.SETTINGS,
    roleOf: (agent) => policyStore.roleOf(agent),
    refusal: (db, agent, type, opts) => commandQueue.refusal(db, agent, type, opts),
    commandDef: (type) => commandState.commandDef(type),
    isSpecialAlert: (kind) => require("./lib/alert-kinds").isSpecial(kind),
    resolveRefusal: (alert) => require("./lib/alert-kinds").resolveRefusal(alert),
    healthOf: async (db, agent, { now }) => {
      const store = require("./lib/health-score-store");
      const rows = await store.loadAgents(db, { agentIds: [agent.id] });
      if (!rows.length) return { inputs: null, health: null };
      const inputs = (await store.loadInputs(db, rows, { now })).get(rows[0].id) || null;
      return { inputs, health: inputs ? require("./lib/health-score").computeScore(inputs, { now }) : null };
    },
    customerSummary: async (db, customerId) => {
      const rmmHealth = require("./lib/rmm-health");
      return rmmHealth.summaryFor(await rmmHealth.loadHealth(db), customerId);
    },
    customerHealth: (db, customerId) => require("./lib/health-score-store").customerHealth(db, customerId),
    resolveJobTargets: (db, job, { groupId } = {}) => jobEngine.resolveTargets(db, groupId ? { ...job, target: { groupId } } : job, { groupMembers: rmmMonitor.groupMembers }),
    scheduleText: (schedule) => require("./job-schedule").describe(schedule),
  })
);

// Ereignis-Rückgrat (2026-10-01): Zustand der Outbox und „Erneut zustellen" (Karte „Ereignisse"
// in settings über customers). Dieselbe Prüfung wie die Fan-out-Endpunkte darüber (Dienst-Token
// nur von customers, im Übergang CUSTOMERS_INTERNAL_SECRET, sonst 404) — daher ebenfalls VOR der Sperre.
{
  const outboxRoutes = dokuEvents.outboxHandlers();
  const fanoutSecretOk = (req) => centralCustomers.secretMatches(req, CUSTOMERS_INTERNAL_SECRET, ["customers"]);
  app.get("/api/internal/events/outbox-status", (req, res) => {
    if (!outboxRoutes || !fanoutSecretOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    outboxRoutes.status(req, res);
  });
  app.post("/api/internal/events/outbox-retry", (req, res) => {
    if (!outboxRoutes || !fanoutSecretOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    outboxRoutes.retry(req, res);
  });
}

const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
// App-Sperre (Caddy → doku): dauerhaft das Geheimnis INTERNAL_SECRET (= DOKU_INTERNAL_SECRET),
// kein Dienst-Token — Ausnahme nur GET /metrics für status (lib/metrics-access.js).
const { metricsByService } = require("./lib/metrics-access");
app.use((req, res, next) => {
  if (!serviceAuth.hasLegacySecret(req, INTERNAL_SECRET) && !metricsByService(req, { customersSecret: CUSTOMERS_INTERNAL_SECRET })) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
// Anfragekennung, Herkunft und Sitzung fuer Verlauf und Logs (Kap. 112, 158). Nach der Sperre
// oben, damit ein abgewiesener Fremdaufruf keinen Kontext bekommt, und vor allem anderen, damit
// jeder Verlaufseintrag und jede Ablehnung darunter die Kennung traegt.
app.use(requestContext.middleware);
// Aufrufe der öffentlichen API über lib/rmm-api.js (Marke RMM_API_NONCE): Befehle mit source 'api',
// Verlaufseinträge mit „via api (<Schlüsselname>)". Eine fremde Marke bleibt wirkungslos.
app.use(require("./lib/rmm-api").viaApiMiddleware(RMM_API_NONCE));
const commandSource = require("./lib/rmm-api").commandSource;
// Zugriffsprotokoll und Metriken (Kap. 158): eine JSON-Zeile je API-Anfrage mit Kennung, nie mit
// Body oder Secret (Kap. 155.11). Statische Dateien und die Gesundheitspfade bleiben still.
app.use((req, res, next) => {
  if (req.path === "/healthz" || req.path === "/readyz" || req.path === "/metrics") return next();
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    metrics.observeRequest(res.statusCode, ms);
    if (req.path.startsWith("/api/")) {
      console.log(JSON.stringify({
        ts: new Date().toISOString(), rid: req.ctx.requestId, method: req.method, path: req.path,
        status: res.statusCode, ms: Math.round(ms),
        user: req.path.startsWith("/api/agent/") ? "agent" : currentUser(req),
      }));
    }
  });
  next();
});

// --- Nur Secret ist kein Ausweis (Befund 11) -------------------------------------------------
// Das gemeinsame Geheimnis oben beweist bloß, dass ein Aufruf aus dem eigenen Docker-Netz kommt.
// Die Nachbardienste go und status besitzen es (go braucht die Kundenliste für seine Auswahl,
// status die /metrics-Kachel) — damit war bis hierher aus deren Containern heraus JEDE Datenroute
// von doku ohne Anmeldung und an der gesamten Rechte-Matrix vorbei erreichbar.
//
// Eine Anfrage ohne Authentik-Identität darf deshalb nur noch genau das, was die Nachbarn
// wirklich abrufen. Die Liste ist bewusst eine feste Aufzählung und kein Präfix: /api/customers
// ist die bloße Kundenliste, /api/customers/18/general-devices ein Unterpfad davon und damit
// gesperrt.
//
// Ausgenommen: /api/agent/v1/* hat seine eigene Authentifizierung (Bearer-Credential je Gerät)
// und kommt über Caddy absichtlich ohne Identitätsheader an. /healthz und /readyz stehen ohnehin
// vor der Secret-Sperre und erreichen diese Stelle nie.
function hasAuthentikIdentity(req) {
  return !!(
    headerUtf8(req, "X-Authentik-Username") ||
    headerUtf8(req, "X-Authentik-Email") ||
    headerUtf8(req, "X-Authentik-Uid")
  );
}
const IDENTITYLESS_GET_PATHS = new Set(["/metrics", "/api/customers"]);
app.use((req, res, next) => {
  if (hasAuthentikIdentity(req)) return next();
  if (req.path.startsWith("/api/agent/v1/")) return next();
  if (req.method === "GET" && IDENTITYLESS_GET_PATHS.has(req.path)) return next();
  return res.status(403).json({ error: "Ohne angemeldete Sitzung nicht erlaubt." });
});

// CSRF-Schutz (Audit 2026-09-23, Muster aus settings/server.js): jede ändernde Anfrage muss aus
// derselben Origin kommen. Ohne diese Sperre genügte eine Seite auf einer anderen Subdomain derselben
// Site (Cookies mit SameSite=Lax gehen dorthin mit) für ein Formular-POST ohne Body — etwa auf
// /api/customers-deleted/purge oder einen Anhang-Upload. Sec-Fetch-Site kann eine Webseite nicht
// fälschen; fehlt er, entscheidet Origin gegen den weitergereichten Host. Ausgenommen ist nur die
// Agent-API: sie hat ihr eigenes Bearer-Credential und kommt nie aus einem Browser.
app.use((req, res, next) => {
  if (!WRITE_METHODS.has(req.method)) return next();
  if (req.path.startsWith("/api/agent/v1/")) return next();
  if (requestContext.sameOrigin(req)) return next();
  return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt." });
});

// Nur für status.emha.app (interner Aufruf ohne Authentik-Identität). Ein angemeldeter Nutzer
// bekommt hier bewusst nichts — Betriebszahlen sind kein Doku-Inhalt.
app.get("/metrics", async (req, res) => {
  if (headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username")) return res.status(404).end();
  const q = await pool.query(
    `SELECT count(*)::int AS queued,
            COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at))), 0)::int AS oldest
       FROM rmm_commands WHERE status = 'queued'`
  );
  res.type("text/plain; version=0.0.4").send(metrics.render({
    commands_queued: q.rows[0].queued,
    commands_oldest_queued_seconds: q.rows[0].oldest,
    db_pool_total: pool.totalCount, db_pool_idle: pool.idleCount, db_pool_waiting: pool.waitingCount,
  }));
});
// 1 MB reicht für alles, was ein Formular dieser App je sendet, und ist gleichzeitig die Grenze,
// die ein versehentlich oder absichtlich riesiger Request nicht überschreiten soll. Das Inventar
// eines Domain Controllers mit tausend Benutzern ist um Größenordnungen größer und bringt seine
// eigene, ausdrückliche Grenze mit (siehe agent-api.js) — es muss diesen Parser deshalb umgehen,
// sonst würde es hier abgewiesen, bevor die zuständige Stelle es überhaupt sieht.
const globalJson = express.json({ limit: "1mb" });
app.use((req, res, next) => {
  if (req.path === "/api/agent/v1/inventory") return next();
  // Werkzeug-Ergebnisse (Prozesslisten, Ereignisse) bringen ihre eigene Grenze von 2 MB mit.
  if (/^\/api\/agent\/v1\/commands\/[^/]+\/result$/.test(req.path)) return next();
  return globalJson(req, res, next);
});

// Rückkanal doku → Ticket (Paket rmm-im-ticket, D4): kommt eine Handlung (Neustart anfragen, Skript
// starten, Fernzugriff öffnen) mit dem Kopf X-Via-Ticket aus der Ticketakte, meldet doku sie nach
// der erfolgreichen Antwort an tickets (interne Notiz im Ticket). Best effort — ein Ausfall von
// tickets berührt die Handlung nicht (lib/ticket-note.js).
const ticketNote = require("./lib/ticket-note");
app.use(ticketNote.viaTicketMiddleware({
  getPool: () => pool,
  currentUser: (req) => currentUser(req),
  notify: (note) => ticketNote.notifyTicket(note, { ticketsUrl: process.env.TICKETS_URL || "http://tickets:3000", secret: CUSTOMERS_INTERNAL_SECRET }),
}));

// Everything under /api is doku's own data — block any mutation for a "doku-readonly" user here,
// once, instead of at each of the ~30 individual routes below (missing even one there would be a
// real permission bypass). /api/assistant/interpret is the one deliberate exception: it's a POST
// that only ever proposes an action for the user to confirm (see its handler) and never itself
// writes anything, so gating it here would just make the assistant unusable for read-only users
// without actually protecting any data — the real write, when confirmed, still goes through this
// same gate at its own endpoint.
// Rollen aus den Einstellungen (lib/stack-perms.js, Nutzerwunsch 2026-09-25): einmal je Anfrage
// laden, getPermissions() liest sie dann synchron. Ohne Rolle gilt weiter die Gruppenlogik aus
// permissions.js (doku-readonly, doku-no-secrets, rmm-operator/-admin). Die Agent-API und die
// internen Pfade kennen keine Authentik-Nutzer.
app.use(async (req, res, next) => {
  if (!req.path.startsWith("/api/") || req.path.startsWith("/api/agent/v1/") || req.path.startsWith("/api/internal/")) return next();
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  if (groups.includes("admins")) return next();
  try {
    req.rolePerms = await stackPerms.permissionsFor(headerUtf8(req, "X-Authentik-Username"));
  } catch {
    // Fail-closed (Opus-Review portal-rechte): ein Fehler beim Laden heißt "gesperrt", nie die
    // offenere Gruppenlogik.
    req.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
  }
  next();
});

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
app.use((req, res, next) => {
  if (
    WRITE_METHODS.has(req.method) &&
    req.path.startsWith("/api/") &&
    req.path !== "/api/assistant/interpret" &&
    // Passwort-Einzelabruf (secret-routes.js): ein POST, der nichts schreibt — er prüft sein
    // eigenes Recht (doku.secrets) und protokolliert jeden Abruf.
    !secretRoutes.isRevealPath(req.path) &&
    // Die Agent-API hat ihre eigene Authentifizierung und kennt keine Authentik-Benutzer. Ohne
    // diese Ausnahme entschiede hier die Auswertung leerer Gruppen-Header darüber, ob ein Agent
    // schreiben darf — das ergibt zufällig das richtige Ergebnis und wäre trotzdem falsch.
    !req.path.startsWith("/api/agent/v1/") &&
    // Favoriten, „Zuletzt besucht" und Einstellungen der Seitenleiste (user-nav-routes.js): persönliche
    // Einstellungen des Benutzers, keine Doku-Daten — auch Lesende dürfen einen Stern setzen.
    !userNavRoutes.isUserNavPath(req.path) &&
    !getPermissions(req).canWrite
  ) {
    // Bewusst nicht awaited: die Ablehnung soll nicht am Verlauf haengen. Fehler landen im Log.
    logAudit(pool, { entityType: "request", entityName: `${req.method} ${req.path}`, action: "denied",
      detail: "Keine Schreibrechte", actor: currentUser(req), result: "denied" }).catch((e) => console.error("audit:", e.message));
    return res.status(403).json({ error: "Keine Schreibrechte." });
  }
  next();
});

// Numerische Pfad-Parameter zentral prüfen (id-param.js): "abc" oder "99999999999" als :id
// endeten bisher als 500 aus Postgres, jetzt als 400 "Ungültige ID", bevor eine Abfrage läuft.
// Gilt für jede Route auf diesem app-Objekt — auch die aus rmm-routes.js. Die beiden UUID-Routen
// der Befehlsverwaltung nimmt id-param.js selbst aus.
app.param(["id", "uploadId"], idParam);

const uploadScan = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// Vor den Anhang-Routen deklariert (Review Runde 1, Important 2): die brauchen `pool` schon beim
// Aufbau (nicht erst lazy in einem Request-Handler wie fast überall sonst hier), also muss die
// Zuweisung selbst vor diesem Block stehen, nicht nur als Closure erreichbar sein.
// Poolgröße, Wartegrenze und Fehler-Handler: lib/db-pool.js (Tiefe-Runde P0-1).
const dbPool = require("./lib/db-pool");
const pool = dbPool.attachErrorLog(new Pool({
  host: process.env.PGHOST || "postgresql",
  user: process.env.PGUSER || "doku",
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE || "doku",
  ...dbPool.poolOptions(process.env),
}));

// Datensätze eines Kunden im Papierkorb sind auch per ID nicht erreichbar (lib/trashed-customer-guard.js).
// Vor allen Routen, damit keine einzelne ID-Route die Prüfung vergessen kann.
app.use(require("./lib/trashed-customer-guard").trashedCustomerGuard(() => pool));
// „Einträge in den Papierkorb legen" und „Exporte" (Rollen, 2026-09-25): je ein Recht für alle
// Lösch- bzw. Exportwege, statt es an jeder Route einzeln zu prüfen. Die Pfadlisten stehen in
// lib/permission-gates.js, permission-gates.test.js hält sie vollständig.
app.use(require("./lib/permission-gates").permissionGates(requirePermission));

// --- Datei-Anhänge (Racks, Rack-Geräte, die fünf registerRecordType()-Typen, Dokumente, Assets) ---
// Ausgelagert nach attachments-routes.js (Review Runde 1, Important 2): server.js' eigene DB-Tests
// bauten die Registrierung bisher von Hand nach, ohne die echte Funktion zu laden — ein Tippfehler
// an einer Aufrufstelle wäre so nie aufgefallen. `registerAttachmentRoutes` ist jetzt die von
// server.js aus RECORD_TYPE_REGISTRY heraus (und über documents-routes.js/assets-routes.js für
// Dokumente/Assets) mehrfach aufgerufene, ECHTE Funktion.
const UPLOAD_DIR = "/app/uploads";
const registerAttachmentRoutes = attachmentsRoutes.makeAttachmentRoutes(app, {
  pool, uploadDir: UPLOAD_DIR, currentUser, logAudit, customerNameOf,
  canViewSecrets: (req) => getPermissions(req).canViewSecrets,
});
// Weiterhin unter diesem Namen: deleteAttachmentsFor("device", id) usw. an den bestehenden
// Aufrufstellen (racks/devices-DELETE, purgeDeletedCustomers) bleibt unverändert lesbar.
const deleteAttachmentsFor = (entityType, entityId) =>
  attachmentsRoutes.deleteAttachmentsFor(pool, UPLOAD_DIR, entityType, entityId);

registerAttachmentRoutes(
  "racks", "rack",
  (id) => pool.query(`SELECT customer_id, name FROM racks WHERE id = $1`, [id]).then((r) => r.rows[0] || null),
  "Schrank"
);
registerAttachmentRoutes(
  "devices", "device",
  (id) => pool.query(
    `SELECT r.customer_id, dv.name FROM devices dv JOIN racks r ON r.id = dv.rack_id WHERE dv.id = $1`, [id]
  ).then((r) => r.rows[0] || null),
  "Rack-Gerät"
);

// --- Kundenstamm-Abgleich (customers-sync.js) ----------------------------------------------------
// doku bleibt Cache: gelesen wird immer lokal, geschrieben (anlegen/umbenennen/deaktivieren) geht
// über sync.* IMMER zuerst zentral — aber nur, wenn CUSTOMERS_INTERNAL_SECRET gesetzt ist. Fehlt
// es, ist der Abgleich komplett aus und die Kundenrouten bleiben rein lokal wie vor der Anbindung
// (Auftrag: "App läuft wie bisher"), damit doku ohne den Kundenstamm-Dienst voll benutzbar bleibt.
//
// refs: [] (Design 2026-09-21, Abschnitt "Client-Bibliothek"): general_devices/assets/… hängen an
// customers.id und bleiben so, wenn der Kundenstamm zwei Kunden zusammenführt. Automatisches
// Umbiegen wäre bei echten Kundendaten das größere Risiko — stattdessen markiert pull() die
// Quellzeile inaktiv, und der eigene Poll unten warnt im Log, dass von Hand nachgezogen werden muss.
const sync = createCustomerSync({
  app: "doku",
  baseUrl: CUSTOMERS_URL,
  secret: CUSTOMERS_INTERNAL_SECRET,
  // listLocal ohne Papierkorb-Zeilen: sonst wuerde die Adoption beim ersten Start jeden soft-
  // geloeschten doku-Kunden (z. B. "Bopp") als AKTIVEN Kunden im Kundenstamm anlegen, und alle
  // anderen Apps bekaemen ihn per Pull zurueck. Ein spaeteres Restore holt die Zeile ueber
  // sync.adopt() nach (siehe Restore-Route).
  adapter: (() => {
    const base = pgAdapter(pool, { table: "customers", refs: [], activeType: "bool" });
    return {
      ...base,
      listLocal: async () => (await base.listLocal()).filter((r) => !r.deleted_at),
      // Merge-Befund festhalten (Migration 019, Architektur Z4). `remapRefs` ist die eine Stelle,
      // an der die Bibliothek sagt „die Datensätze dieser lokalen Zeile gehören jetzt zu jener" —
      // bei pull() nach einem Merge im Kundenstamm und bei adopt(), wenn zwei lokale Zeilen auf
      // denselben zentralen Kunden zeigen. Mit `refs: []` tut der Basis-Adapter dabei nichts;
      // statt des (bei echten Kundendaten gefährlichen) automatischen Umhängens schreiben wir den
      // Befund in die Kundenzeile, damit die Oberfläche ihn anbieten und GET
      // /api/internal/reconcile ihn melden kann. Die Bibliothek selbst bleibt unverändert
      // (byte-identische Kopie, Dateihoheit Customers-Agent).
      remapRefs: async (fromLocalId, toLocalId) => {
        await base.remapRefs(fromLocalId, toLocalId);
        try {
          await pool.query(
            `UPDATE customers src
                SET merged_into_central_id = tgt.central_id, merge_seen_at = now()
               FROM customers tgt
              WHERE src.id = $1 AND tgt.id = $2 AND tgt.central_id IS NOT NULL
                AND src.merged_into_central_id IS DISTINCT FROM tgt.central_id`,
            [fromLocalId, toLocalId]
          );
        } catch (err) {
          // Der Abgleich darf an der Notiz nicht scheitern — sie ist Anzeige, nicht Datenbestand.
          console.warn(`customers-sync (doku): Merge-Notiz konnte nicht geschrieben werden: ${err.message}`);
        }
      },
    };
  })(),
  log: console,
});

// Kundengruppen (Migration 074): eigener, schlanker Abgleich neben der gemeinsamen Bibliothek, die das Feld
// `groups` nicht kennt (lib/customer-groups-sync.js). Läuft nach jedem Kunden-Abgleich.
const groupsSync = createGroupsSync({ pool, baseUrl: CUSTOMERS_URL, secret: CUSTOMERS_INTERNAL_SECRET, log: console });

// Die Bibliothek bietet keinen Haken für "es wurde gerade etwas zusammengeführt" — ihr eigener
// Hintergrund-Timer (sync.start()) schluckt das Ergebnis jedes Pulls stillschweigend. sync.stop()
// direkt nach dem ersten Pull (in initDb(), unten) kappt diesen Timer wieder; von da an treibt
// dieser eigene, ebenfalls unref'te Poll den Abgleich, und zwar mit sync.pull() statt safePull(),
// damit merges sichtbar werden.
let customersSyncTimer = null;
async function pollCentralCustomers(reason) {
  try {
    const result = await sync.pull();
    await groupsSync.pull();
    if (result && result.merges > 0) {
      console.warn(
        `customers-sync (doku): ${result.merges} Kunde(n) wurden im Kundenstamm zusammengeführt — ` +
          `Fremdschlüssel in doku bleiben unverändert (refs: []), die Quellzeile ist jetzt inaktiv. ` +
          `Der Befund steht ab jetzt zusätzlich in customers.merged_into_central_id (Migration 019): ` +
          `in doku unter "Verwaltung → Abgleich" nachziehen, GET /api/internal/reconcile meldet ihn.`
      );
    }
  } catch (err) {
    console.warn(`customers-sync (doku): Abgleich fehlgeschlagen (${reason}): ${err.message}`);
  }
}
async function startCentralCustomerSync() {
  if (!CUSTOMERS_INTERNAL_SECRET) {
    console.warn("doku: CUSTOMERS_INTERNAL_SECRET nicht gesetzt — Kundenstamm-Abgleich ist aus, Kunden bleiben lokal.");
    return;
  }
  await sync.start(); // Übernahme (adopt) + erster Pull
  await groupsSync.pull();
  sync.stop(); // Timer kappen — ab hier treibt pollCentralCustomers, siehe Kommentar oben
  customersSyncTimer = setInterval(() => pollCentralCustomers("timer"), 60000);
  if (typeof customersSyncTimer.unref === "function") customersSyncTimer.unref();
}

// Schema-Migrationen (Masterplan Kap. 150).
//
// Vorher lag das ganze Schema in einer einzigen idempotenten schema.sql, die bei jedem
// Containerstart komplett neu lief. Das hat für den bisherigen Umfang funktioniert, skaliert aber
// nicht auf die RMM-Tabellen: jede Änderung musste selbst-schützend formuliert werden
// ("ADD COLUMN IF NOT EXISTS", "DO $$ IF EXISTS ... $$"), und es gab keine Möglichkeit zu sehen,
// welcher Stand auf einer Datenbank tatsächlich angewendet ist.
//
// Ab hier gilt: nummerierte Dateien in migrations/, jede genau einmal angewendet, jede nach der
// Anwendung unveränderlich. 001_baseline.sql ist die alte schema.sql unverändert — sie ist
// idempotent und darf deshalb auch auf der bestehenden Produktionsdatenbank normal durchlaufen;
// ein Sonderweg "als bereits angewendet markieren" wäre nur eine zusätzliche Fehlerquelle.
//
// Jede Migration läuft in genau einer Transaktion zusammen mit ihrem eigenen Eintrag in
// schema_migrations: bricht sie ab, ist weder die Schemaänderung noch der Eintrag da, und der
// nächste Start versucht es unverändert erneut. Es gibt bewusst keinen Teilzustand.
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

async function runMigrations() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL DEFAULT '',
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();

  const { rows } = await pool.query(`SELECT version, checksum FROM schema_migrations`);
  const applied = new Map(rows.map((r) => [r.version, r.checksum]));

  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const checksum = nodeCrypto.createHash("sha256").update(sql).digest("hex");

    if (applied.has(file)) {
      // Eine bereits angewendete Migration nachträglich zu ändern ist der Fehler, den Kap. 150
      // ausdrücklich verbietet: die Produktionsdatenbank bekommt die Änderung nie zu sehen, eine
      // frisch aufgesetzte dagegen schon — zwei Datenbanken, die sich stillschweigend
      // unterscheiden. Lieber hier hart anhalten als mit dem Unterschied weiterlaufen.
      const known = applied.get(file);
      if (known && known !== checksum) {
        throw new Error(
          `Migration ${file} wurde nach ihrer Anwendung verändert (Prüfsumme weicht ab). ` +
            `Bereits angewendete Migrationen sind unveränderlich — die Änderung gehört in eine neue Datei.`
        );
      }
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(`INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`, [file, checksum]);
      await client.query("COMMIT");
      console.log(`Migration angewendet: ${file}`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`Migration ${file} fehlgeschlagen: ${err.message}`);
    } finally {
      client.release();
    }
  }
}

// Befund 7d: Selbsttest der Feldverschluesselung beim Start.
//
// Zwei Stufen, weil sie zwei verschiedene Fehler finden:
//   1. Hin und zurueck mit dem aktuellen Schluessel — faellt auf, wenn DOKU_ENCRYPTION_KEY fehlt
//      oder kein brauchbarer Hex-Schluessel ist.
//   2. Ein paar ECHTE gespeicherte Chiffrate probeweise entschluesseln — nur das findet den Fall,
//      der Passwoerter kostet: ein an sich gueltiger, aber FALSCHER Schluessel (.env aus einer
//      alten Sicherung, Rotation ohne Eintrag in DOKU_ENCRYPTION_KEYS_RETIRED).
//
// Nicht bereit wird der Dienst nur, wenn KEINE der Stichproben aufgeht — das ist das Muster
// "falscher Schluessel". Schlaegt nur ein Teil fehl, sind einzelne Datensaetze beschaedigt; dann
// waere es falsch, den ganzen Dienst lahmzulegen. Entschluesselte Werte werden nur gezaehlt,
// nie geloggt.
async function encryptionSelfTest() {
  try {
    const probe = "doku-selbsttest";
    const aad = fieldAad("selftest", "probe", 0);
    if (decryptField(encryptField(probe, aad), aad) !== probe) {
      throw new Error("Hin- und Rückweg ergeben nicht denselben Wert");
    }
  } catch (err) {
    encryptionReady = false;
    encryptionProblem = `Schlüssel unbrauchbar (${err.message})`;
    console.error("FELDVERSCHLUESSELUNG:", encryptionProblem);
    return;
  }

  // Dieselbe Liste, die auch die Übernahme umschlüsselt (takeoverEncryptedColumns unten) —
  // seit Review 2, Befund D4 gibt es nur noch eine. Die beiden handgepflegten Listen waren
  // bereits auseinandergelaufen: `wlans` stand nur in einer von beiden.
  let tried = 0;
  let failed = 0;
  try {
    for (const spec of takeoverEncryptedColumns()) {
      // Tabellen- und Spaltenname stammen aus der Registry in dieser Datei, nie aus einer Anfrage.
      const rows = await centralCustomers.encryptedSampleRows(pool, spec, 3);
      for (const row of rows) {
        tried++;
        if (isDecryptFailure(decryptField(row.v, fieldAad(spec.table, spec.column, row.customer_id)))) failed++;
      }
    }
  } catch (err) {
    // Eine Abfrage, die hier scheitert, ist ein Datenbankproblem und keins des Schluessels —
    // den Start davon abhaengig zu machen waere die schlechtere Wette.
    console.error("Selbsttest der Feldverschlüsselung konnte nicht laufen:", err.message);
    return;
  }

  // Zwei unabhaengige Werte, die beide nicht aufgehen, sind der falsche Schluessel — ein einzelner
  // kaputter Wert ist ein kaputter Wert. Deshalb zwei und nicht einer: eine junge Installation hat
  // oft nur ein einziges verschluesseltes Feld, und daran soll der ganze Dienst nicht haengen.
  if (tried >= 2 && failed === tried) {
    encryptionReady = false;
    encryptionProblem = `keiner von ${tried} gespeicherten Werten ließ sich entschlüsseln — sehr wahrscheinlich der falsche DOKU_ENCRYPTION_KEY`;
    console.error("FELDVERSCHLUESSELUNG:", encryptionProblem);
  } else if (failed > 0) {
    console.error(
      `FELDVERSCHLUESSELUNG: ${failed} von ${tried} Stichproben nicht entschlüsselbar. Der Schlüssel als solcher passt — betroffen sind einzelne Datensätze.`
    );
  } else {
    console.log(`Selbsttest Feldverschlüsselung: in Ordnung (${tried} Stichproben).`);
  }
}

async function initDb() {
  await runMigrations();
  // Datenschritte zu den Migrationen (Runde 3, §4.2): was eine SQL-Migration nicht kann, weil
  // Passwort-Chiffrate an ihre Tabelle gebunden sind (AAD) — Begründung im Kopf von
  // data-migrations.js. Läuft vor dem Selbsttest, damit dessen Stichproben schon die neuen Zeilen
  // sehen, und vor listen(): eine halb überführte Datenbank soll nie Anfragen beantworten.
  await runDataMigrations(pool, { encryptField, decryptField, fieldAad, logAudit });
  await encryptionSelfTest();
  migrationsReady = true;
  // Ereignis-Rückgrat: Outbox (Migration 059) und Versand an den Kundenstamm (lib/doku-events.js).
  dokuEvents.start(pool);
  // Nach den Migrationen (Auftrag Punkt 1): erst ab hier existieren central_id/number/active.
  // Läuft absichtlich fire-and-forget-artig weiter, aber awaited: startCentralCustomerSync() wirft
  // nie (Fehler werden intern geloggt), ein Scheitern des Kundenstamm-Abgleichs darf den Start von
  // doku selbst nicht verhindern (siehe "App läuft wie bisher").
  await startCentralCustomerSync().catch((err) => console.warn("doku: Kundenstamm-Abgleich konnte nicht starten:", err.message));
}

// Authentik sends UTF-8 header values, but Node's http parser decodes headers as latin1 —
// re-decode to fix mangled umlauts etc. in names.
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}

function isAdminReq(req) {
  return headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins");
}

// Authentik groups an admin can hand out beyond the "admins" superuser group, e.g. for Azubis who
// shouldn't see passwords, or people who should only be able to look things up. Independent flags,
// freely combinable in Authentik — "admins" always bypasses both, same as every other admin-gated
// check in this file.
function getPermissions(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  // Seit D2 (2026-09-16) kommt alles aus der Matrix in permissions.js; die drei bekannten Flags
  // bleiben als Abkürzung erhalten, damit keine der bestehenden Aufrufstellen umgebaut werden muss.
  // Rollen, Standard-Rolle und der gesperrte Rückfall (Tiefe-Audit A4: settings nicht erreichbar →
  // nur lesen, ohne Passwörter, ohne RMM) stehen in permissions.resolvePermissions (Paket H1).
  const set = permissions.resolvePermissions(groups, req.rolePerms);
  return {
    isAdmin: groups.includes("admins"),
    canWrite: set.has("doku.write"),
    canViewSecrets: set.has("doku.secrets"),
    set,
  };
}

function hasPermission(req, name) {
  return getPermissions(req).set.has(name);
}

// Prüft ein Recht, antwortet bei Ablehnung selbst (403) und schreibt die Ablehnung in den Verlauf
// (Kap. 155.15). Rückgabe false = Handler muss sofort mit `return;` aussteigen.
function requirePermission(req, res, name) {
  if (hasPermission(req, name)) return true;
  metrics.inc("audit_denied_total");
  logAudit(pool, {
    entityType: "request", entityName: `${req.method} ${req.path}`, action: "denied",
    detail: `Recht ${name} fehlt`, actor: currentUser(req), result: "denied",
  }).catch((e) => console.error("audit:", e.message));
  // permission/permissionLabel: die 403-Seite der Oberfläche nennt damit das fehlende Recht (Live-Check H6).
  res.status(403).json({ error: "Dafür fehlt das Recht.", permission: name, permissionLabel: stackPerms.labelOf(name) });
  return false;
}

// „Passwörter ändern" (Rollen, 2026-09-25) für JEDEN Schreibweg eines Geheimnisses: true heißt
// abgelehnt, die Antwort ist dann schon gesendet. Ein unverändert zurückgeschicktes Passwort ist
// keine Änderung (das Formular schickt es vorbefüllt mit); wer Passwörter nicht sehen darf, bekommt
// ein leeres Feld, und leer heißt bei ihm „unverändert". Ein ausdrücklich geleertes Passwort ist
// dagegen eine Änderung (Review 2026-09-25: sonst ließe es sich ohne das Recht löschen).
function denySecretChange(req, res, submitted, currentEnc, aad) {
  if (submitted === undefined || hasPermission(req, "doku.secrets-edit")) return false;
  const value = String(submitted || "").trim();
  const current = currentEnc ? String(decryptField(currentEnc, aad) || "").trim() : "";
  const unchanged = getPermissions(req).canViewSecrets ? value === current : !value;
  if (unchanged) return false;
  requirePermission(req, res, "doku.secrets-edit");
  return true;
}

const SECRET_PLACEHOLDER = "•••••• (kein Zugriff)";

// Seit dem Paket doku-passwort NUR noch für die Exporte (IT-Dokumentation-PDF, Notfallblatt mit
// Passwörtern): jede API-Antwort liefert statt des Werts has_secret (secret-routes.js maskSecret),
// der Klartext kommt über den Einzelabruf. secret-exposure.test.js hält diese Liste fest.
//
// Only ever called on fields the caller has already identified as an actual secret (passwords,
// not e.g. a VLAN's free-text "Bemerkung" that happens to reuse the same encryption pipeline) —
// returns the real decrypted value when allowed, otherwise a fixed placeholder that still shows
// *whether* something is set, without ever exposing it.
function decryptIfAllowed(req, encrypted, aad) {
  if (!getPermissions(req).canViewSecrets) return encrypted ? SECRET_PLACEHOLDER : "";
  const value = decryptField(encrypted, aad);
  if (encrypted) auditSecretReveal(req, aad);
  return value;
}

// AP-7 (Sicherheitsbericht 2026-09-22, Abschnitt 5): das LESEN eines Passworts war die einzige
// Handlung an echten Kundendaten, die keine Spur hinterlassen hat. Ab hier schreibt jeder
// erfolgreiche Reveal einen Verlaufseintrag `secret-revealed` — mit Tabelle, Feld und Kunde,
// NIE mit dem Wert und nie mit einem Teil davon.
//
// Entprellt je Anfrage: eine Listenansicht entschlüsselt 30 Zeilen derselben Tabelle in einem
// einzigen Aufruf und soll dafür eine Zeile im Verlauf erzeugen, nicht dreißig. Der Merker hängt
// an `req` und verschwindet mit der Anfrage — kein prozessweiter Speicher, der wachsen könnte.
// Der Eintrag wird bewusst nicht abgewartet (kein await): ein Fehler im Verlauf darf eine
// Leseanfrage nicht scheitern lassen, aber auch nicht still verschwinden (Konsolenausgabe).
function auditSecretReveal(req, aad) {
  const parts = aadParts(aad);
  if (!parts) return;
  if (!req._revealAudited) req._revealAudited = new Set();
  if (req._revealAudited.has(parts.key)) return;
  req._revealAudited.add(parts.key);
  logAudit(pool, {
    customerId: parts.customerId,
    entityType: parts.table || "unbekannt",
    entityName: parts.field || "",
    action: "secret-revealed",
    detail: `Geheimes Feld ${parts.table || "?"}.${parts.field || "?"} entschlüsselt angezeigt`,
    actor: currentUser(req),
  }).catch((e) => console.error("audit (secret-revealed):", e.message));
}

// Prefer a fixed configured origin over req.get("host") for anything embedded in a generated
// artifact (QR codes) — Caddy only forwards requests for the domains it's actually configured to
// route to this app, so the header can't currently be spoofed with a legitimate response in front
// of it, but a QR code baking in whatever Host a client happened to send is still one config change
// away from pointing at the wrong place. Falls back to the previous behavior if unset, so this
// ships safely before the env var is added to docker-compose.yml.
function publicBaseUrl(req) {
  return (process.env.PUBLIC_BASE_URL || `https://${req.get("host")}`).replace(/\/+$/, "");
}

const DEVICE_TYPES = ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"];

// Kept independent of the audited row (see schema: customer_id is ON DELETE SET NULL) so deleting
// a customer doesn't take its own history down with it — customer_name is captured at write time
// so the log still reads sensibly afterwards.
// Seit Migration 006 (Kap. 112) zusaetzlich: result (ok | denied | error), Geraet/Agent/Standort
// als reine Zahlen ohne Fremdschluessel (ueberleben das Loeschen, Kap. 113) und automatisch die
// Anfragekennung, Herkunft und Sitzung der laufenden Anfrage aus request-context.js. Die Tabelle
// ist fuer die App-Rolle append-only — UPDATE/DELETE wuerden hier mit "permission denied" enden.
// recordTable/recordId (Migration 045): welcher Datensatz gemeint ist — gesetzt vom
// Passwort-Einzelabruf, damit das Offboarding weiß, welche Kennwörter jemand gesehen hat.
async function logAudit(db, { customerId, customerName, entityType, entityName, action, detail, actor,
  result, deviceId, agentId, locationId, recordTable, recordId }) {
  const ctx = requestContext.current();
  // Öffentliche API (lib/rmm-api.js viaApiMiddleware): jeder Eintrag dieser Anfrage nennt den Schlüssel.
  if (ctx.via) detail = [detail, ctx.via].filter(Boolean).join(" · ");
  await db.query(
    `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor,
                            request_id, session_id, source_ip, result, device_id, agent_id, location_id,
                            record_table, record_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [customerId || null, customerName || "", entityType, entityName || "", action, detail || "", actor || "unbekannt",
     ctx.requestId, ctx.sessionId, ctx.sourceIp, result || "ok",
     Number.isInteger(deviceId) ? deviceId : null, Number.isInteger(agentId) ? agentId : null,
     Number.isInteger(locationId) ? locationId : null,
     recordTable ? String(recordTable) : null, Number.isInteger(recordId) ? recordId : null]
  );
  // Ereignis-Rückgrat (2026-10-01): device.created, device.linked, credential.viewed entstehen aus
  // dem Verlauf — so erfasst jeder Weg (Formular, Import, Agent, Netzwerk-Scan) sie ohne eigene
  // Aufrufstelle. Über den Pool, nicht über die Transaktion des Aufrufers; nicht abgewartet.
  dokuEvents.fromAudit({ customerId, entityType, entityName, action, actor, deviceId, recordTable, recordId });
}

// Rendered as a real <a href> in the rack view — restrict to http(s) so a saved value can never
// become a javascript:/data: URI. All current users are equally-trusted internal staff (no
// per-user ACL, by original design), but this costs nothing and closes the gap regardless.
function safeUrl(input) {
  const trimmed = (input || "").trim();
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}

// Every mutating endpoint that the assistant widget can call sends this header on its own
// fetch — appended to the audit detail so the log reads e.g. "... (via Assistent)" and stays
// distinguishable from a manual click, without needing a separate code path for either.
function viaAssistant(req, detail) {
  const suffix = req.header("X-Via-Assistant") ? "via Assistent" : "";
  return [detail, suffix].filter(Boolean).join(" · ");
}

function parseVlanList(input) {
  if (!input) return "";
  const nums = String(input)
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 4094);
  return [...new Set(nums)].sort((a, b) => a - b).join(",");
}

branding.mountRoutes(app);
app.get("/api/me", (req, res) => {
  const perms = getPermissions(req);
  res.json({
    user: currentUser(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: perms.isAdmin,
    canWrite: perms.canWrite,
    canViewSecrets: perms.canViewSecrets,
    // Nur zum Ein-/Ausblenden von Knöpfen — entscheiden tut jede Route selbst.
    permissions: [...perms.set].sort(),
  });
});

// Favoriten, „Zuletzt besucht" und Einstellungen der Seitenleiste je Benutzer (Ninja-Rahmen Welle 1,
// Migration 056). Die globale Schreibsperre oben nimmt diese Pfade aus (isUserNavPath).
userNavRoutes.register(app, { pool, currentUser, hasPermission });

app.get("/api/device-types", (req, res) => {
  res.json({ types: DEVICE_TYPES });
});

// --- Customers ---

// Spalten des Kundenstamm-Caches (Auftrag Punkt 1): central_id/number/active reisen ab hier mit
// jeder Kundenzeile mit, damit die Oberfläche die Nummer zeigen, "Im Kundenstamm öffnen" verlinken
// und zentral inaktive Kunden mit dem Wort "inaktiv" kennzeichnen kann (nie nur per Farbe).
const CUSTOMER_COLUMNS = "id, name, notes, created_at, central_id, number, active";

app.get("/api/customers", async (req, res) => {
  // Vor jeder Kundenliste (Design 2026-09-21): holt nach, wenn der letzte Abgleich älter als 30 s
  // ist. Ein Fehler dabei wird von der Bibliothek selbst geschluckt — der Cache bleibt stehen.
  if (CUSTOMERS_INTERNAL_SECRET) await sync.ensureFresh();
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.notes, c.created_at, c.central_id, c.number, c.active, count(r.id)::int AS rack_count
     FROM customers c LEFT JOIN racks r ON r.customer_id = c.id
     WHERE c.deleted_at IS NULL
     GROUP BY c.id ORDER BY c.name`
  );
  res.json({ customers: rows });
});

app.post("/api/customers", async (req, res) => {
  const name = (req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const notes = String(req.body.notes || "").trim();
  // Ops-Console 2026-09-22, Auftrag Punkt 1: der frühere rein lokale Rückfall ist weg. Er legte
  // ohne CUSTOMERS_INTERNAL_SECRET stillschweigend Kunden an, die es im Kundenstamm nie gab —
  // genau die Dubletten, die der Abgleich hinterher nicht auflösen kann. Ohne Kundenstamm gibt es
  // in doku keinen neuen Kunden mehr, sondern eine klare Ansage.
  if (!CUSTOMERS_INTERNAL_SECRET) {
    return res.status(503).json({
      error: "Kundenstamm nicht konfiguriert — neue Kunden werden im Kundenstamm angelegt und hier angebunden.",
    });
  }
  let local;
  try {
    // Anlegen geht IMMER zuerst zentral; erst wenn das gelingt, entsteht die lokale Zeile.
    local = await sync.create({ name, actor: currentUser(req) });
  } catch (err) {
    if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
    if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
    throw err;
  }
  // notes ist ein rein lokales Feld (der Kundenstamm kennt es nicht) — nach dem zentralen Anlegen
  // separat gesetzt, nie zusammen mit dem zentral gelieferten Namen überschrieben.
  if (notes) await pool.query(`UPDATE customers SET notes = $1 WHERE id = $2`, [notes, local.id]);
  const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [local.id]);
  const customer = rows[0];
  await logAudit(pool, { customerId: customer.id, customerName: customer.name, entityType: "customer", entityName: customer.name, action: "created", actor: currentUser(req) });
  res.status(201).json({ customer });
});

// Risiken und letzte Aktivität je Kunde (Auftrag Punkt 1: „Risiken und letzte Aktivität zuerst,
// dann Bestand"). Eigene Route statt einer Erweiterung von GET /api/customers: die Kundenliste
// soll sofort da sein, die Risikozeile darf nachwachsen. Sie liefert nur Zahlen und Zeitpunkte —
// kein Gerätename, kein Feldwert, kein Geheimnis.
app.get("/api/customer-risks", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id,
            (SELECT count(*)::int FROM rmm_agents a
              WHERE a.customer_id = c.id AND a.status <> 'revoked')                                  AS agents_total,
            (SELECT count(*)::int FROM rmm_agents a
              WHERE a.customer_id = c.id AND a.status <> 'revoked'
                AND (COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)
                       < now() - interval '1 hour' OR a.last_seen_at IS NULL))                       AS agents_offline,
            (SELECT count(*)::int FROM rmm_alerts al
              WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged'))                  AS open_alerts,
            (SELECT count(*)::int FROM rmm_sync_suggestions s
              WHERE s.customer_id = c.id AND s.status = 'pending')                                   AS pending_suggestions,
            (SELECT count(*)::int FROM licenses l
              WHERE l.customer_id = c.id
                AND ${fieldValidate.safeDateSql("l.ablaufdatum")} <= (now() + interval '30 days')::date) AS expiring_licenses,
            (SELECT count(*)::int FROM access_credentials ac
              WHERE ac.customer_id = c.id AND ac.rotation_interval_days IS NOT NULL
                AND (COALESCE(ac.last_rotated_at, ac.created_at)::date
                       + (ac.rotation_interval_days || ' days')::interval)::date
                      <= (now() + interval '30 days')::date)                                         AS credentials_due,
            (SELECT max(al2.created_at) FROM audit_log al2 WHERE al2.customer_id = c.id)             AS last_activity_at,
            c.merged_into_central_id IS NOT NULL                                                     AS merge_pending
       FROM customers c WHERE c.deleted_at IS NULL`
  );
  res.json({
    risks: rows.map((r) => ({
      id: r.id,
      agentsTotal: r.agents_total,
      agentsOffline: r.agents_offline,
      openAlerts: r.open_alerts,
      pendingSuggestions: r.pending_suggestions,
      expiring: r.expiring_licenses + r.credentials_due,
      mergePending: r.merge_pending,
      lastActivityAt: r.last_activity_at ? new Date(r.last_activity_at).toISOString() : null,
    })),
  });
});

// „Kunde anbinden" (Auftrag Punkt 1): die Auswahl kommt aus dem Kundenstamm, nicht aus einem
// Namensfeld. Der Kundenstamm-Cache dieser App enthält nach jedem Pull ohnehin jeden aktiven
// zentralen Kunden — diese Route frischt ihn auf und liefert die Auswahlliste mitsamt der
// Information, ob in doku zu diesem Kunden schon etwas dokumentiert ist.
app.get("/api/customers/anbindbar", async (req, res) => {
  if (!CUSTOMERS_INTERNAL_SECRET) {
    return res.status(503).json({ error: "Kundenstamm nicht konfiguriert." });
  }
  try {
    await sync.ensureFresh();
  } catch {
    // Ein fehlgeschlagener Abgleich ist kein Grund, die Auswahl zu verweigern — der Cache steht.
  }
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.number, c.central_id, c.active,
            (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id) AS device_count,
            (SELECT count(*)::int FROM racks r WHERE r.customer_id = c.id) AS rack_count
       FROM customers c
      WHERE c.deleted_at IS NULL AND c.central_id IS NOT NULL
      ORDER BY c.name`
  );
  res.json({ customers: rows });
});

// Eine zentrale Kunden-ID auf die lokale Zeile abbilden — die Auflösung hinter der
// Deep-Link-Konvention `?customer=<uuid>` (Vertrag Punkt 4). Bewusst eine eigene, kleine Route:
// die Oberfläche braucht sie beim allerersten Rendern, bevor sie irgendeine Liste geladen hat.
app.get("/api/customers/by-central/:centralId", async (req, res) => {
  const localId = await centralCustomers.findLocalId(pool, req.params.centralId);
  if (!localId) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [localId]);
  res.json({ customer: rows[0] });
});

// Den ausgewählten Kunden wirklich anbinden: frischt den Abgleich auf und liefert die lokale
// Zeile. Legt selbst nichts Zentrales an — „Neuen Kunden im Kundenstamm anlegen" führt in den
// Kundenstamm, nicht in ein zweites Anlageformular hier.
app.post("/api/customers/anbinden", async (req, res) => {
  if (!requirePermission(req, res, "doku.write")) return;
  if (!CUSTOMERS_INTERNAL_SECRET) {
    return res.status(503).json({ error: "Kundenstamm nicht konfiguriert." });
  }
  const centralId = String(req.body?.centralId || "").trim();
  if (!centralId) return res.status(400).json({ error: "Kunde fehlt" });
  try {
    await sync.pull();
  } catch (err) {
    return res.status(503).json({ error: `Kundenstamm nicht erreichbar: ${err.message}` });
  }
  const localId = await centralCustomers.findLocalId(pool, centralId);
  if (!localId) return res.status(404).json({ error: "Dieser Kunde steht im Kundenstamm nicht (mehr) bereit." });
  const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [localId]);
  await logAudit(pool, {
    customerId: localId,
    customerName: rows[0].name,
    entityType: "customer",
    entityName: rows[0].name,
    action: "updated",
    detail: "Aus dem Kundenstamm angebunden",
    actor: currentUser(req),
  });
  res.status(201).json({ customer: rows[0] });
});

// --- Abgleich: Merge-Befunde aus dem Kundenstamm (Migration 019, Architektur Z4) ----------------
//
// Führt der Kundenstamm zwei Kunden zusammen, bleiben dokus Datensätze beim Quellkunden stehen
// (`refs: []`, siehe createCustomerSync oben). Die drei Routen hier machen daraus eine bewusste
// Handlung mit Vorschau statt eines Automatismus: ansehen, zählen, bestätigen, übernehmen.

// Tabellen, die beim Übernehmen NICHT stumpf umgehängt werden.
// - audit_log: für die App-Rolle append-only (Migration 008) — ein UPDATE endete mit
//   "permission denied" und risse die ganze Transaktion mit. Der Verlauf gehört ohnehin zum
//   Zeitpunkt, an dem er entstand, und trägt den Kundennamen als Text mit.
// - tags: UNIQUE (customer_id, lower(name)) — gleichnamige Tags auf beiden Seiten kollidierten.
//   Sie werden weiter unten eigens behandelt.
const TAKEOVER_SKIP_TABLES = new Set(["customers", "audit_log", "tags"]);

// Welche Tabellen überhaupt ein customer_id tragen, wird zur Laufzeit aus dem Katalog gelesen
// statt hier als Liste gepflegt: eine vergessene Tabelle wäre ein Kunde, dessen Datensätze nach
// der Übernahme unsichtbar beim inaktiven Quellkunden liegen bleiben.
async function takeoverTables(db) {
  const { rows } = await db.query(
    `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.column_name = 'customer_id'
      ORDER BY c.table_name`
  );
  return rows.map((r) => r.table_name).filter((t) => !TAKEOVER_SKIP_TABLES.has(t));
}

// --- Umschlüsselung bei der Übernahme (Review 1, Befund A1 — P1) --------------------------------
//
// Die AES-GCM-AAD jedes verschlüsselten Feldes ist `table:field:customerId` (crypto-fields.js).
// Ein reines `UPDATE … SET customer_id = <ziel>` ändert damit den Schlüsselkontext, ohne das
// Chiffrat anzufassen: jedes Passwort des Quellkunden wäre danach **dauerhaft** nicht mehr
// entschlüsselbar. Die Umschlüsselung selbst steht in central-customers.js (dort ohne Datenbank
// mit echten Chiffraten prüfbar); hier steht nur, WELCHE Spalten betroffen sind — dafür braucht
// es die RECORD_TYPE_REGISTRY, die es nur in dieser Datei gibt.
//
// DIE eine Stelle, an der diese Datei sagt, welche Spalten AAD-gebunden verschlüsselt sind
// (Review 2, Befund D4). Beide Verwender in server.js — die Stichprobe des Startselbsttests
// (`encryptionSelfTest`) und die Umschlüsselung bei der Übernahme — rufen genau diese Funktion.
// Vorher waren es zwei handgepflegte Listen, und sie wichen bereits ab: `wlans` fehlte in der
// Stichprobe. Eine künftige neue verschlüsselte Spalte gehört ausschließlich in
// `ENCRYPTED_SPECIAL_COLUMNS` (central-customers.js) bzw. in die RECORD_TYPE_REGISTRY.
//
// Lazy als Funktion und nicht als Modulkonstante: RECORD_TYPE_REGISTRY wird erst weiter unten von
// den registerRecordType()-Aufrufen gefüllt; zur Ladezeit wäre die Liste leer.
function takeoverEncryptedColumns() {
  return centralCustomers.encryptedColumnsFor(RECORD_TYPE_REGISTRY);
}

async function takeoverPreview(db, sourceId, targetId) {
  const tables = await takeoverTables(db);
  const counts = [];
  let total = 0;
  for (const table of tables) {
    // Der Tabellenname stammt aus dem Systemkatalog, nie aus der Anfrage; der Kunde bleibt
    // Platzhalter.
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM "${table}" WHERE customer_id = $1`, [sourceId]);
    if (rows[0].n > 0) {
      counts.push({ table, n: rows[0].n });
      total += rows[0].n;
    }
  }
  const { rows: tagRows } = await db.query(`SELECT count(*)::int AS n FROM tags WHERE customer_id = $1`, [sourceId]);
  if (tagRows[0].n > 0) {
    counts.push({ table: "tags", n: tagRows[0].n });
    total += tagRows[0].n;
  }
  // wlans hängt am Standort, nicht am Kunden — sie zieht mit um, taucht aber in keiner
  // customer_id-Tabelle auf und fehlte deshalb in der Zählung.
  const { rows: wlanRows } = await db.query(
    `SELECT count(*)::int AS n FROM wlans w JOIN locations l ON l.id = w.location_id WHERE l.customer_id = $1`,
    [sourceId]
  );
  if (wlanRows[0].n > 0) {
    counts.push({ table: "wlans", n: wlanRows[0].n });
    total += wlanRows[0].n;
  }
  const encrypted = await centralCustomers.countEncryptedForTakeover(db, takeoverEncryptedColumns(), sourceId);
  // Frühere Passwort-Fassungen werden mit umgeschlüsselt (lib/secret-history.js) — in der
  // Vorschau als eigene Zeile, damit die Zahl der angefassten Chiffrate stimmt.
  const { rows: histRows } = await db.query(`SELECT count(*)::int AS n FROM secret_history WHERE customer_id = $1`, [sourceId]);
  if (histRows[0].n > 0) {
    encrypted.perColumn.push({ column: "secret_history.value_enc", n: histRows[0].n });
    encrypted.total += histRows[0].n;
  }
  return { tables, counts, total, encrypted };
}

app.get("/api/customers/merge-befunde", async (req, res) => {
  const data = await centralCustomers.buildReconcile(pool);
  res.json(data);
});

app.get("/api/customers/:id/uebernahme-vorschau", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Dafür fehlt das Recht." });
  const sourceId = Number(req.params.id);
  const targetId = Number(req.query.target);
  if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
    return res.status(400).json({ error: "Quelle und Ziel müssen zwei verschiedene Kunden sein." });
  }
  const { rows } = await pool.query(
    `SELECT id, name FROM customers WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
    [[sourceId, targetId]]
  );
  if (rows.length !== 2) return res.status(404).json({ error: "Kunde nicht gefunden" });
  // Demo-Kunden (Marke von seed-demo.js, lib/demo-customers.js) nie übernehmen oder als Ziel nehmen:
  // erfundene Agenten, Alarme und Fristen dürften sonst an einem echten Kunden landen — oder echte
  // Daten an einem Kunden, den Check-Lauf und Benachrichtigungen überspringen.
  if ((await require("./lib/demo-customers").among(pool, [sourceId, targetId])).size) {
    return res.status(409).json({ error: "Demo-Kunden lassen sich weder übernehmen noch als Ziel einer Übernahme wählen." });
  }
  const source = rows.find((r) => r.id === sourceId);
  const target = rows.find((r) => r.id === targetId);
  const { counts, total, encrypted } = await takeoverPreview(pool, sourceId, targetId);
  res.json({ source, target, counts, total, encrypted });
});

app.post("/api/customers/:id/uebernehmen", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Dafür fehlt das Recht." });
  const sourceId = Number(req.params.id);
  const targetId = Number(req.body?.targetId);
  if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
    return res.status(400).json({ error: "Quelle und Ziel müssen zwei verschiedene Kunden sein." });
  }
  const { rows } = await pool.query(
    `SELECT id, name FROM customers WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
    [[sourceId, targetId]]
  );
  if (rows.length !== 2) return res.status(404).json({ error: "Kunde nicht gefunden" });
  // Demo-Kunden (Marke von seed-demo.js, lib/demo-customers.js) nie übernehmen oder als Ziel nehmen:
  // erfundene Agenten, Alarme und Fristen dürften sonst an einem echten Kunden landen — oder echte
  // Daten an einem Kunden, den Check-Lauf und Benachrichtigungen überspringen.
  if ((await require("./lib/demo-customers").among(pool, [sourceId, targetId])).size) {
    return res.status(409).json({ error: "Demo-Kunden lassen sich weder übernehmen noch als Ziel einer Übernahme wählen." });
  }
  const source = rows.find((r) => r.id === sourceId);
  const target = rows.find((r) => r.id === targetId);
  // Bestätigung mit dem Objekt selbst (Sicherheitsbericht 4, Punkt 4): der Name des QUELLkunden
  // muss abgetippt werden. Ein Klick allein reicht für eine Handlung nicht, die Kundendaten
  // dauerhaft einem anderen Kunden zuordnet.
  if (String(req.body?.confirm || "").trim() !== source.name) {
    return res.status(400).json({ error: `Zum Bestätigen den Namen "${source.name}" genau so eintippen.` });
  }

  const client = await pool.connect();
  let moved = 0;
  let rekeyed = 0;
  let rekeyFailed = false;
  try {
    await client.query("BEGIN");
    // ZUERST umschlüsseln (Review 1, Befund A1): die AAD jedes Chiffrats enthält die Kunden-ID.
    // Solange die Zeilen noch am Quellkunden hängen, sind sie auffindbar; danach nicht mehr.
    rekeyed = await centralCustomers.rekeyEncryptedForTakeover(client, takeoverEncryptedColumns(), sourceId, targetId);
    // Papierkorb-Einträge ebenso, sonst hätte ein später wiederhergestellter Datensatz ein
    // unlesbares Passwort (trash.js, Kopfkommentar „KUNDENÜBERNAHME").
    const trashRekey = await centralCustomers.rekeyTrashForTakeover(client, takeoverEncryptedColumns(), sourceId, targetId);
    rekeyed += trashRekey.rekeyed;
    // Passwort-Historie (Migration 036) ebenso: ihre AAD hängt am Kunden. Die customer_id selbst
    // hängt takeoverTables() weiter unten generisch um.
    const historyRekey = await secretHistory.rekeyForTakeover(client, sourceId, targetId);
    rekeyed += historyRekey.rekeyed;
    // Zwei Kollisionen sind vorher aufzulösen, sonst bricht die ganze Übernahme an einem
    // partiellen UNIQUE-Index ab (Migration 014 bzw. 007):
    // 1. documents (customer_id, slug): gleicher Dokumentname bei beiden Kunden. Der Quellname
    //    bekommt ein Suffix, damit kein Dokument verloren geht oder überschrieben wird.
    await client.query(
      `UPDATE documents d SET slug = d.slug || '-' || $1::text
        WHERE d.customer_id = $1 AND d.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM documents t
                       WHERE t.customer_id = $2 AND t.deleted_at IS NULL AND t.slug = d.slug)`,
      [sourceId, targetId]
    );
    // 2. rmm_sync_field_rules kundenweit: die Regel des ZIELkunden gilt weiter, die der Quelle
    //    entfällt — eine Übernahme darf die Einstellungen des Ziels nicht überschreiben.
    await client.query(
      `DELETE FROM rmm_sync_field_rules s
        WHERE s.customer_id = $1 AND s.general_device_id IS NULL
          AND EXISTS (SELECT 1 FROM rmm_sync_field_rules t
                       WHERE t.customer_id = $2 AND t.general_device_id IS NULL AND t.field_name = s.field_name)`,
      [sourceId, targetId]
    );
    // 3. rmm_health_customer_daily (customer_id, day): abgeleitete Tageswerte des Gesundheitsscores
    //    (Migration 065). Der Verlauf der Quelle entfällt — beide Kunden hätten für denselben Tag
    //    eine Zeile; der nächste Tageslauf rechnet den zusammengeführten Kunden neu.
    await client.query(`DELETE FROM rmm_health_customer_daily WHERE customer_id = $1`, [sourceId]);
    const tables = await takeoverTables(client);
    for (const table of tables) {
      const r = await client.query(`UPDATE "${table}" SET customer_id = $1 WHERE customer_id = $2`, [targetId, sourceId]);
      moved += r.rowCount || 0;
    }
    // Tags: gleichnamige Tags beim Ziel weiterverwenden (die Zuordnungen hängen am Tag, nicht am
    // Kunden), nur die übrigen umhängen. Ohne das schlüge UNIQUE (customer_id, lower(name)) zu.
    await client.query(
      `UPDATE tag_assignments ta SET tag_id = tgt.id
         FROM tags src JOIN tags tgt ON tgt.customer_id = $1 AND lower(tgt.name) = lower(src.name)
        WHERE src.customer_id = $2 AND ta.tag_id = src.id
          AND NOT EXISTS (SELECT 1 FROM tag_assignments x
                           WHERE x.tag_id = tgt.id AND x.entity_type = ta.entity_type AND x.entity_id = ta.entity_id)`,
      [targetId, sourceId]
    );
    // Was jetzt noch auf einen Quell-Tag zeigt, wäre eine Dublette beim Ziel — die Zuordnung gibt
    // es dort schon.
    await client.query(
      `DELETE FROM tag_assignments ta USING tags src
        WHERE src.customer_id = $1 AND ta.tag_id = src.id
          AND EXISTS (SELECT 1 FROM tags tgt WHERE tgt.customer_id = $2 AND lower(tgt.name) = lower(src.name))`,
      [sourceId, targetId]
    );
    await client.query(
      `DELETE FROM tags src WHERE src.customer_id = $1
         AND EXISTS (SELECT 1 FROM tags tgt WHERE tgt.customer_id = $2 AND lower(tgt.name) = lower(src.name))`,
      [sourceId, targetId]
    );
    const tagRes = await client.query(`UPDATE tags SET customer_id = $1 WHERE customer_id = $2`, [targetId, sourceId]);
    moved += tagRes.rowCount || 0;
    // Die Quellzeile bleibt stehen (kein DELETE bei echten Kundendaten) — nur inaktiv und mit
    // frischem Zeitstempel. GET /api/internal/reconcile meldet sie ab jetzt nicht mehr, weil sie
    // keine Datensätze mehr trägt.
    await client.query(`UPDATE customers SET active = false, merge_seen_at = now() WHERE id = $1`, [sourceId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    rekeyFailed = err.rekeyFailed === true;
    console.error("Übernahme fehlgeschlagen:", err.message);
    // Eine fehlgeschlagene Umschlüsselung ist kein Serverfehler, sondern ein Befund über die
    // Daten — sie gehört dem Menschen im Klartext gesagt, samt betroffener Spalte.
    await logAudit(pool, {
      customerId: sourceId,
      customerName: source.name,
      entityType: "customer",
      entityName: source.name,
      action: "denied",
      detail: `Übernahme nach "${target.name}" (#${targetId}) abgebrochen: ${err.message}`,
      actor: currentUser(req),
      result: "error",
    }).catch(() => {});
    return res.status(rekeyFailed ? 409 : 500).json({
      error: rekeyFailed ? err.message : "Übernahme fehlgeschlagen — es wurde nichts verändert.",
    });
  }
  client.release();

  await logAudit(pool, {
    customerId: targetId,
    customerName: target.name,
    entityType: "customer",
    entityName: target.name,
    action: "updated",
    detail:
      `Datensätze von "${source.name}" (#${sourceId}) übernommen: ${moved} Zeilen, ` +
      `${rekeyed} verschlüsselte Felder umgeschlüsselt`,
    actor: currentUser(req),
  });
  res.json({ moved, rekeyed, source, target });
});

app.get("/api/customers/:id", async (req, res) => {
  const customerRes = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
    req.params.id,
  ]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  // Schrankliste inkl. used_u (Spec Runde 3 §5.4) — eine Abfrage, die auch rack-db.test.js prüft.
  const racks = await racksForCustomer(req.params.id);
  const locationsRes = await pool.query(
    `SELECT l.id, l.name, l.notes, l.created_at, count(r.id)::int AS rack_count
     FROM locations l LEFT JOIN racks r ON r.location_id = l.id
     WHERE l.customer_id = $1 GROUP BY l.id ORDER BY l.name`,
    [req.params.id]
  );
  res.json({ customer: customerRes.rows[0], racks, locations: locationsRes.rows });
});

app.patch("/api/customers/:id", async (req, res) => {
  const name = (req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const notes = String(req.body.notes || "").trim();
  const before = await pool.query(`SELECT name FROM customers WHERE id = $1`, [req.params.id]);
  if (before.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const renamed = before.rows[0].name !== name;
  if (CUSTOMERS_INTERNAL_SECRET) {
    try {
      // Nur bei einer echten Namensänderung geht ein Aufruf zum Kundenstamm raus (gleiches Muster
      // wie tickets/server.js) — reines Notizen-Bearbeiten bleibt so unabhängig vom Dienst.
      if (renamed) await sync.rename(req.params.id, name, currentUser(req));
    } catch (err) {
      if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
      if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
      throw err;
    }
    await pool.query(`UPDATE customers SET notes = $1 WHERE id = $2`, [notes, req.params.id]);
  } else {
    await pool.query(`UPDATE customers SET name = $1, notes = $2 WHERE id = $3`, [name, notes, req.params.id]);
  }
  const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [req.params.id]);
  const customer = rows[0];
  await logAudit(pool, {
    customerId: customer.id,
    customerName: customer.name,
    entityType: "customer",
    entityName: customer.name,
    action: "updated",
    detail: renamed ? `Umbenannt von "${before.rows[0].name}"` : "",
    actor: currentUser(req),
  });
  res.json({ customer });
});

// The one truly irreversible, catastrophic action in doku (wipes a customer's entire IT
// documentation — racks, devices, credentials, access credentials, licenses — in one shot with no
// recovery path), so it's the one delete restricted to admins; every other delete here stays open
// to any staff member since it's individually recoverable and already fully audit-logged.
// Seit A5 (Kap. 34) wird hier nur markiert. Alles bleibt in der Datenbank, verschwindet aber aus
// jeder Liste und jedem Detail; ein Admin holt den Kunden 30 Tage lang zurück. Danach räumt
// purgeDeletedCustomers() endgültig auf — inklusive der Anhänge auf der Platte.
const CUSTOMER_PURGE_DAYS = 30;
app.delete("/api/customers/:id", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Nur Admins können einen Kunden löschen." });
  if (CUSTOMERS_INTERNAL_SECRET) {
    try {
      // Deaktiviert zentral (Soft-Delete im Kundenstamm) und setzt die lokale Zeile auf inaktiv —
      // dokus EIGENER Papierkorb (deleted_at, unten) bleibt zusätzlich bestehen, siehe Auftrag.
      await sync.remove(req.params.id, currentUser(req));
    } catch (err) {
      if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
  }
  const { rows } = await pool.query(
    `UPDATE customers SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id, name`,
    [req.params.id, currentUser(req)]
  );
  if (rows.length === 0) return res.status(204).end();
  // Offene Alarme dieses Kunden schließen (Zusatzauftrag 2026-09-21, "Bopp taucht im RMM weiterhin
  // auf"): loadSnapshots() (rmm-monitor.js) meldet Geräte gelöschter Kunden nicht mehr, also
  // entstehen ab jetzt keine neuen Alarme — bestehende offene/bestätigte/unterdrückte bleiben ohne
  // diesen Schritt aber stehen, weil runChecks() sie nur schließt, wenn es das Gerät noch
  // auswertet. Ein einziger Verlaufseintrag für alle geschlossenen Alarme, nicht je Alarm einer.
  const closedAlerts = await pool.query(
    `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'system-customer-deleted'
      WHERE customer_id = $1 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
    [rows[0].id]
  );
  // Gruppen-Mitglieder liegen 60 s im Speicher (rmm-monitor.js). Eine kundenübergreifende Gruppe
  // ist nach dem Löschen weiter abrufbar (sie gehört keinem Kunden) und hätte die Geräte dieses
  // Kunden sonst noch eine Minute lang mitgeführt — genau das, was hier nicht mehr passieren soll.
  rmmMonitor.invalidateGroupCache();
  await logAudit(pool, {
    customerId: rows[0].id,
    customerName: rows[0].name,
    entityType: "customer",
    entityName: rows[0].name,
    action: "deleted",
    detail:
      `In den Papierkorb — ${CUSTOMER_PURGE_DAYS} Tage wiederherstellbar` +
      (closedAlerts.rows.length > 0 ? `; ${closedAlerts.rows.length} offene(r) RMM-Alarm(e) geschlossen` : ""),
    actor: currentUser(req),
  });
  res.status(204).end();
});

app.get("/api/customers-deleted", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Nur für Admins." });
  const { rows } = await pool.query(
    `SELECT id, name, deleted_at, deleted_by,
            (deleted_at + ($1 || ' days')::interval) AS purge_at,
            (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id) AS device_count
       FROM customers c WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
    [String(CUSTOMER_PURGE_DAYS)]
  );
  res.json({ items: rows });
});

app.post("/api/customers/:id/restore", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Nur Admins können einen Kunden wiederherstellen." });
  const { rows } = await pool.query(
    `UPDATE customers SET deleted_at = NULL, deleted_by = '' WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id, name, central_id`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Nicht im Papierkorb." });
  const restored = rows[0];
  // Gegenstück zum Löschen: ohne das blieben die Geräte des Kunden bis zu 60 s aus den
  // Gruppen-Mitgliedern verschwunden, obwohl er wieder da ist.
  rmmMonitor.invalidateGroupCache();
  // Ein Kunde, der schon vor der Kundenstamm-Anbindung im Papierkorb lag, hat noch keine
  // central_id (die Adoption laesst geloeschte Zeilen aus) — jetzt nachholen, dann reaktivieren.
  if (CUSTOMERS_INTERNAL_SECRET && !restored.central_id) {
    try {
      await sync.adopt();
      const { rows: again } = await pool.query(`SELECT central_id FROM customers WHERE id = $1`, [restored.id]);
      restored.central_id = again[0] && again[0].central_id;
    } catch (err) {
      console.warn(`doku: Uebernahme in den Kundenstamm beim Wiederherstellen fehlgeschlagen (Kunde ${restored.id}):`, err.message);
    }
  }
  if (CUSTOMERS_INTERNAL_SECRET && restored.central_id) {
    try {
      // Die Client-Bibliothek kennt kein "reaktivieren" (nur create/rename/remove) — direkter
      // Aufruf über central-customers.js. Best-effort: dokus eigener Papierkorb bleibt die
      // verlässliche Quelle für diese Aktion, ein nicht erreichbarer Kundenstamm darf das lokale
      // Wiederherstellen nicht verhindern (siehe central-customers.js für die bekannte Grenze:
      // ein zentral bereits gelöschter Kunde bleibt dort trotzdem gelöscht).
      await centralCustomers.reactivateCentral({ baseUrl: CUSTOMERS_URL, secret: CUSTOMERS_INTERNAL_SECRET, centralId: restored.central_id, actor: currentUser(req) });
      await pool.query(`UPDATE customers SET active = true WHERE id = $1`, [restored.id]);
    } catch (err) {
      console.warn(`doku: Reaktivierung im Kundenstamm fehlgeschlagen (Kunde ${restored.id}):`, err.message);
    }
  }
  await logAudit(pool, { customerId: restored.id, customerName: restored.name, entityType: "customer", entityName: restored.name,
    action: "restored", detail: "Aus dem Papierkorb zurückgeholt", actor: currentUser(req) });
  const { rows: full } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [restored.id]);
  res.json({ customer: full[0] });
});

// Endgültig: erst die Anhänge (kein FK, sonst Leichen auf der Platte — der alte Löschpfad hatte
// genau das gelernt), dann der Kunde per CASCADE. Läuft aus dem Aufräumjob.
async function purgeDeletedCustomers() {
  const due = await pool.query(
    `SELECT id, name, central_id FROM customers WHERE deleted_at IS NOT NULL AND deleted_at < now() - ($1 || ' days')::interval`,
    [String(CUSTOMER_PURGE_DAYS)]
  );
  for (const c of due.rows) {
    // Anhänge haben KEINEN Fremdschlüssel auf ihren Datensatz (entity_type/entity_id ist reine
    // eigene Buchführung, siehe attachments-routes.js) — CASCADE räumt beim DELETE FROM customers
    // unten also nur die Datensätze selbst weg, nie ihre Anhänge (Review Runde 1, Important 1: vor
    // dieser Änderung blieben general_device/it_user/access_credential/license/vlan/document/
    // asset-Anhänge einer gelöschten Kundin für immer liegen, Zeile UND Datei). Racks/Rack-Geräte
    // zuerst (wie bisher), dann die fünf registerRecordType()-Typen generisch über
    // RECORD_TYPE_REGISTRY, dann Dokumente/Assets.
    const racks = await pool.query(`SELECT id FROM racks WHERE customer_id = $1`, [c.id]);
    for (const r of racks.rows) {
      const devices = await pool.query(`SELECT id FROM devices WHERE rack_id = $1`, [r.id]);
      for (const d of devices.rows) await deleteAttachmentsFor("device", d.id);
      await deleteAttachmentsFor("rack", r.id);
    }
    for (const rt of RECORD_TYPE_REGISTRY) {
      const rows = await pool.query(`SELECT id FROM ${rt.table} WHERE customer_id = $1`, [c.id]);
      for (const row of rows.rows) await deleteAttachmentsFor(rt.entityType, row.id);
    }
    const docs = await pool.query(`SELECT id FROM documents WHERE customer_id = $1`, [c.id]);
    for (const d of docs.rows) await deleteAttachmentsFor("document", d.id);
    const purgeAssets = await pool.query(`SELECT id FROM assets WHERE customer_id = $1`, [c.id]);
    for (const a of purgeAssets.rows) await deleteAttachmentsFor("asset", a.id);

    // Anhang-DATEIEN, die nur noch im Papierkorb dieser Kundin hängen (record_trash.payload.
    // attachments — die zugehörige `attachments`-Zeile ist beim Löschen des Datensatzes schon in
    // dieses JSON gewandert, trash.moveToTrash). record_trash selbst hat ON DELETE CASCADE auf
    // customers und verschwindet gleich von allein mit dem DELETE unten — die referenzierten
    // Dateien auf der Platte aber nicht, die JSON-Zeile nimmt sie beim Verschwinden einfach mit.
    // Task 3, als Minor geparkt: hier nachgeholt.
    const trashRows = await pool.query(`SELECT payload FROM record_trash WHERE customer_id = $1`, [c.id]);
    for (const tr of trashRows.rows) {
      // Auch die Anhänge der Rack-Geräte eines gelöschten Schranks (payload.children).
      for (const filename of trash.payloadAttachmentFiles(tr.payload)) {
        attachmentsRoutes.unlinkAttachmentFile(UPLOAD_DIR, filename);
      }
    }

    // Paket H1: die doku-Kopie im zentralen Protokoll (settings) schwärzen — vormerken, bevor die
    // Zeile mit der zentralen Kennung verschwindet; gemeldet wird unten bzw. im Aufräumlauf.
    const redactQueued = await auditRedact.queue(pool, c.central_id).catch((err) => {
      console.error("Schwärzung vormerken:", err.message);
      return false;
    });
    await pool.query(`DELETE FROM customers WHERE id = $1`, [c.id]);
    await logAudit(pool, { customerId: null, customerName: c.name, entityType: "customer", entityName: c.name,
      action: "purged", detail: `Endgültig entfernt, ${CUSTOMER_PURGE_DAYS} Tage nach dem Löschen${redactQueued ? "; Details im zentralen Protokoll werden geschwärzt" : ""}`, actor: "system" });
  }
  if (due.rows.length) await auditRedact.flush(pool).catch((err) => console.error("Schwärzung melden:", err.message));
  return due.rows.length;
}

// "Jetzt endgültig aufräumen" — für Admins, die nicht bis zum nächsten Stundenlauf warten wollen,
// und für Tests. Entfernt nur, was die 30 Tage bereits hinter sich hat.
app.post("/api/customers-deleted/purge", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Nur für Admins." });
  res.json({ purged: await purgeDeletedCustomers() });
});

// --- Standorte (locations) ---
// A customer can have more than one physical site; Schränke (racks) and the Netzwerkübersicht
// both belong to a location now (see schema.sql's 2026-09-15 migration). Kept deliberately thin —
// name + free-text notes — everything site-specific that actually needs structure lives on the
// location's own network-overview/WLANs, not here.

app.get("/api/customers/:id/locations", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.id, l.name, l.notes, l.created_at, count(r.id)::int AS rack_count
     FROM locations l LEFT JOIN racks r ON r.location_id = l.id
     WHERE l.customer_id = $1 GROUP BY l.id ORDER BY l.name`,
    [req.params.id]
  );
  res.json({ locations: rows });
});

app.post("/api/customers/:id/locations", async (req, res) => {
  const name = (req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const customerRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [req.params.id]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const { rows } = await pool.query(
    `INSERT INTO locations (customer_id, name, notes) VALUES ($1, $2, $3) RETURNING id, name, notes, created_at`,
    [req.params.id, name, (req.body.notes || "").trim()]
  );
  const location = rows[0];
  await logAudit(pool, {
    customerId: req.params.id,
    customerName: customerRes.rows[0].name,
    entityType: "location",
    entityName: location.name,
    action: "created",
    actor: currentUser(req),
  });
  res.status(201).json({ location });
});

app.patch("/api/locations/:id", async (req, res) => {
  const name = (req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const before = await pool.query(
    `SELECT l.name, l.customer_id, c.name AS customer_name FROM locations l JOIN customers c ON c.id = l.customer_id WHERE l.id = $1`,
    [req.params.id]
  );
  if (before.rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
  const { rows } = await pool.query(
    `UPDATE locations SET name = $1, notes = $2 WHERE id = $3 RETURNING id, name, notes, created_at`,
    [name, (req.body.notes || "").trim(), req.params.id]
  );
  await logAudit(pool, {
    customerId: before.rows[0].customer_id,
    customerName: before.rows[0].customer_name,
    entityType: "location",
    entityName: name,
    action: "updated",
    detail: before.rows[0].name !== name ? `Umbenannt von "${before.rows[0].name}"` : "",
    actor: currentUser(req),
  });
  res.json({ location: rows[0] });
});

// Was beim Löschen eines Standorts mitgeht — für die Rückfrage im Frontend („2 WLANs, Netzwerkdaten
// mit Domänen-Admin-Passwort, 3 Schränke verlieren ihren Standort"). Nur Zahlen, nie Werte.
app.get("/api/locations/:id/delete-preview", async (req, res) => {
  const loc = await locationInfo(req.params.id);
  if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM wlans WHERE location_id = $1) AS wlans,
            (SELECT count(*)::int FROM racks WHERE location_id = $1) AS racks,
            (SELECT count(*)::int FROM general_devices WHERE location_id = $1) AS devices,
            EXISTS (SELECT 1 FROM network_overview WHERE location_id = $1) AS network_overview,
            EXISTS (SELECT 1 FROM network_overview WHERE location_id = $1 AND domaenen_admin_passwort <> '') AS domain_admin_password`,
    [req.params.id]
  );
  res.json({ name: loc.name, ...rows[0] });
});

// Papierkorb statt endgültig (Tiefen-Audit A1, Befund 3): bisher löschte die Kaskade die
// Netzwerkübersicht samt Domänen-Admin-Passwort und alle WLANs samt Passwörtern unwiderruflich.
// Jetzt wandert der Standort mit diesen Kindern (Chiffrat unverändert, AAD bleibt der Kunde), den
// Standort-Richtlinien des RMM und der Liste der Zeilen, die ihren Standort verlieren, in
// record_trash (trash.js). Schränke und Geräte bleiben stehen ("kein Standort", ON DELETE SET NULL)
// und bekommen ihn beim Wiederherstellen zurück.
app.delete("/api/locations/:id", async (req, res) => {
  const loc = await locationInfo(req.params.id);
  if (!loc) return res.status(204).end();
  await trash.moveToTrashTx(pool, { table: "locations", id: req.params.id, customerId: loc.customer_id, actor: currentUser(req) });
  await logAudit(pool, {
    customerId: loc.customer_id,
    customerName: loc.customer_name,
    entityType: "location",
    entityName: loc.name,
    action: "deleted",
    detail: "In den Papierkorb verschoben (mit Netzwerkdaten und WLANs)",
    actor: currentUser(req),
  });
  res.status(204).end();
});

// --- Schränke, Geräte, Ports, Verbindungen ---
//
// Ausgelagert nach rack-routes.js (Spec Runde 3 §5): server.js ruft am Dateiende initDb() und
// app.listen() auf und lässt sich deshalb in keinem Test laden — die gesamte Schrank-Welt war
// damit ungetestet. Die gemeinsamen Helfer kommen von hier; getRackFullData und racksForCustomer
// kommen zurück, weil der PDF-Export und GET /api/customers/:id sie brauchen.
const { getRackFullData, racksForCustomer } = registerRackRoutes(app, {
  pool, logAudit, currentUser, isAdminReq, viaAssistant, safeUrl, parseVlanList,
  publicBaseUrl, deleteAttachmentsFor, resolveLocationId, DEVICE_TYPES,
});

// --- Geräteakte (Paket T, 2026-09-24) ------------------------------------------------------------
// Eigene Datei aus demselben Grund wie rack-routes.js direkt darüber (node --test-Fähigkeit) —
// siehe device-file-routes.js für die drei Routen (kombinierte Geräteliste, Fan-out zu
// tickets/status). Nur `pool` als Abhängigkeit: die beiden Fan-out-Routen lesen ihr Secret/ihre
// Ziel-URL selbst aus der Umgebung (CUSTOMERS_INTERNAL_SECRET ist bereits im Stack vorhanden,
// TICKETS_URL/STATUS_URL fallen wie KNOW_URL oben auf den Docker-Compose-Dienstnamen zurück).
// Der Aufrufer geht an tickets weiter (X-Console-Actor/-Groups); tickets filtert nach seinen eigenen Rechten.
const callerOf = (req) => ({ actor: headerUtf8(req, "X-Authentik-Username"), groups: headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean) });
require("./device-file-routes").register(app, { pool, hasPermission, callerOf });

// --- Reiter-Zähler der Kundenseite (Task 2, Navigations-Umbau Welle 1, 2026-09-28) --------------
// GET /api/customers/:id/tab-counts → { geraete, tickets, alarme }, s. customer-tab-counts.js.
require("./customer-tab-counts").register(app, { pool, hasPermission });

// --- Kunden-IT-Dokumentation (Netzwerk-Übersicht, Geräte, Benutzer, Provider, Zugangsdaten, Lizenzen) ---
// Ported from the customer's existing "neueVorlage040825.xlsx" spreadsheet template. Every entry
// here is scoped to one customer and follows the same audit-log discipline as racks/devices above.

async function customerNameOf(customerId) {
  const { rows } = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
  return rows[0] ? rows[0].name : "";
}

// customer_id + customer_name + location_name for a location — used everywhere a route needs to
// audit-log against the right customer from just a location_id.
// Used by every import route below: the DHCP-range/gateway filtering and the network-overview
// partial-upsert both need to know which Standort they apply to. Resolves silently when
// unambiguous (see resolveLocationId); when a customer has several locations and none was
// specified, responds 409 with the list so the frontend can show a picker and retry — the caller
// must check for a null return and stop (the response has already been sent).
async function pickImportLocation(req, res, customerId) {
  const locationId = await resolveLocationId(customerId, req.body.location_id);
  if (locationId) return locationId;
  const { rows } = await pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [customerId]);
  res.status(409).json({ needsLocation: true, locations: rows });
  return null;
}

async function locationInfo(locationId) {
  const { rows } = await pool.query(
    `SELECT l.id, l.name, l.customer_id, c.name AS customer_name FROM locations l JOIN customers c ON c.id = l.customer_id WHERE l.id = $1`,
    [locationId]
  );
  return rows[0] || null;
}

// Resolves which Standort an operation (creating a rack, running an import) applies to: uses the
// caller's explicit choice if valid, auto-picks the customer's only location if it has exactly
// one, auto-creates a "Hauptstandort" if it has none yet, or returns null (ambiguous — caller must
// ask) if there are several and none was specified.
async function resolveLocationId(customerId, providedId) {
  const wanted = parseInt(providedId, 10) || null;
  if (wanted) {
    const check = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [wanted, customerId]);
    return check.rows.length > 0 ? wanted : null;
  }
  const locs = await pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id`, [customerId]);
  if (locs.rows.length === 1) return locs.rows[0].id;
  if (locs.rows.length === 0) {
    const ins = await pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptstandort') RETURNING id`, [customerId]);
    return ins.rows[0].id;
  }
  return null;
}

// One row per Standort (not a list) — GET creates-on-read with defaults so the frontend never has
// to special-case "no overview yet", PUT upserts. AAD for the two encrypted fields stays keyed by
// customer_id (see schema.sql's comment on network_overview), not location_id.
app.get("/api/locations/:id/network-overview", async (req, res) => {
  const loc = await locationInfo(req.params.id);
  if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
  const { rows } = await pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [req.params.id]);
  const row = rows[0] || {
    telefonanlage: "", telefonanlage_link: "", mailsystem: "", azure_connect: "", oeffentliche_ip: "", ip_adressbereich: "",
    dhcp_bereich: "", dns: "", gateway: "", domaene: "", domaenen_admin: "", domaenen_admin_passwort: "",
    backup: "", managed_service: "", cloud_bundle: "",
  };
  // Nur „gesetzt ja/nein" — der Wert kommt über POST …/network-overview/reveal (secret-routes.js).
  res.json({ overview: maskSecret(row, "domaenen_admin_passwort") });
});

// Netzwerkfelder der Übersicht, die geprüft werden (lib/field-validate.js). DHCP-Bereich bleibt
// Freitext (parseDhcpRange liest ihn nachsichtig), die übrigen Felder sind Beschreibungen.
const NETWORK_OVERVIEW_FIELD_KINDS = {
  oeffentliche_ip: ["ipList", "Öffentliche IP"],
  ip_adressbereich: ["cidrList", "IP-Adressbereich"],
  gateway: ["ip", "Gateway"],
  dns: ["hostList", "DNS"],
};

const NETWORK_OVERVIEW_FIELDS = [
  "telefonanlage", "telefonanlage_link", "mailsystem", "azure_connect", "oeffentliche_ip", "ip_adressbereich",
  "dhcp_bereich", "dns", "gateway", "domaene", "domaenen_admin", "backup", "managed_service", "cloud_bundle",
];

app.put("/api/locations/:id/network-overview", async (req, res) => {
  const loc = await locationInfo(req.params.id);
  if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
  const body = req.body || {};
  // Teil-Update (Tiefen-Audit A1, Befund 7): ein Feld, das gar nicht mitgeschickt wird, bleibt
  // stehen — dieselbe Regel wie beim PATCH der Datensatztypen. Vorher wurde jedes fehlende Feld zu
  // "" und ein Aufruf ohne `domaenen_admin_passwort` (Assistent, älteres Frontend, eigenes Skript)
  // löschte das Domänen-Admin-Passwort. Wer leeren will, schickt "".
  const curRes = await pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [req.params.id]);
  const current = curRes.rows[0] || null;
  // Netzwerkfelder prüfen — ein eigener, ablehnender Schritt vor dem Schreiben (Bauregel 16). Ein
  // unverändert zurückgeschickter Altwert bleibt stehen, auch wenn er die Prüfung nicht bestünde.
  const checked = {};
  for (const [f, [kind, label]] of Object.entries(NETWORK_OVERVIEW_FIELD_KINDS)) {
    if (body[f] === undefined) continue;
    const prev = current ? String(current[f] ?? "").trim() : "";
    if (String(body[f] ?? "").trim() === prev) continue;
    const r = fieldValidate.validateField(kind, body[f]);
    if (!r.ok) return res.status(400).json({ error: `${label}: ${r.error}` });
    checked[f] = r.value;
  }
  const vals = NETWORK_OVERVIEW_FIELDS.map((f) => {
    if (body[f] === undefined) return current ? current[f] ?? "" : "";
    if (f in checked) return checked[f];
    return f === "telefonanlage_link" ? safeUrl(body[f]) : String(body[f] || "").trim();
  });
  const aadNo = fieldAad("network_overview", "domaenen_admin_passwort", loc.customer_id);
  const currentPw = current ? current.domaenen_admin_passwort : null;
  if (denySecretChange(req, res, body.domaenen_admin_passwort, currentPw, aadNo)) return;
  // Same "blank means unchanged" rule as the record-type PATCH above — a "doku-no-secrets" user's
  // form starts this field blank (never pre-filled with a value they can't see), so a blank submit
  // here must not silently wipe the real password.
  const keepPw =
    body.domaenen_admin_passwort === undefined ||
    (!getPermissions(req).canViewSecrets && !String(body.domaenen_admin_passwort || "").trim());
  const domainAdminPw = keepPw ? currentPw ?? encryptField("", aadNo) : encryptField(body.domaenen_admin_passwort, aadNo);
  // Upsert und frühere Fassung in einer Transaktion: kein neues Passwort ohne abgelegtes altes.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (!keepPw) {
      await secretHistory.recordChange(client, {
        customerId: loc.customer_id, table: "network_overview", recordId: Number(req.params.id),
        field: "domaenen_admin_passwort", oldEnc: currentPw, newPlain: body.domaenen_admin_passwort, actor: currentUser(req),
      });
    }
    await client.query(
      `INSERT INTO network_overview (location_id, customer_id, ${NETWORK_OVERVIEW_FIELDS.join(", ")}, domaenen_admin_passwort, updated_at)
       VALUES ($1, $2, ${NETWORK_OVERVIEW_FIELDS.map((_, i) => `$${i + 3}`).join(", ")}, $${NETWORK_OVERVIEW_FIELDS.length + 3}, now())
       ON CONFLICT (location_id) DO UPDATE SET
         ${NETWORK_OVERVIEW_FIELDS.map((f, i) => `${f} = $${i + 3}`).join(", ")},
         domaenen_admin_passwort = $${NETWORK_OVERVIEW_FIELDS.length + 3},
         updated_at = now()`,
      [req.params.id, loc.customer_id, ...vals, domainAdminPw]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await logAudit(pool, {
    customerId: loc.customer_id,
    customerName: loc.customer_name,
    entityType: "network_overview",
    entityName: loc.name,
    action: "updated",
    actor: currentUser(req),
  });
  res.status(204).end();
});

// --- WLANs (per Standort) ---
// Not run through the generic registerRecordType() machinery below — that's hardcoded to
// customer-scoped routes/AAD, and a location-scoped equivalent for just one table wasn't worth
// generalizing it for. Same encryption/permission pattern by hand instead.
app.get("/api/locations/:id/wlans", async (req, res) => {
  const loc = await locationInfo(req.params.id);
  if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
  const { rows } = await pool.query(`SELECT * FROM wlans WHERE location_id = $1 ORDER BY id`, [req.params.id]);
  // Passwort nur als „gesetzt ja/nein"; der Wert kommt über POST /api/wlans/:id/reveal.
  res.json({ items: rows.map((r) => maskSecret(r, "passwort")) });
});

app.post("/api/locations/:id/wlans", async (req, res) => {
  const loc = await locationInfo(req.params.id);
  if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
  const ssid = (req.body.ssid || "").trim();
  if (!ssid) return res.status(400).json({ error: "SSID fehlt" });
  const aad = fieldAad("wlans", "passwort", loc.customer_id);
  if (denySecretChange(req, res, req.body.passwort, null, null)) return;
  const { rows } = await pool.query(
    `INSERT INTO wlans (location_id, ssid, passwort, verschluesselung, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [req.params.id, ssid, encryptField(req.body.passwort, aad), (req.body.verschluesselung || "").trim(), currentUser(req)]
  );
  await logAudit(pool, {
    customerId: loc.customer_id,
    customerName: loc.customer_name,
    entityType: "wlan",
    entityName: `${ssid} (${loc.name})`,
    action: "created",
    actor: currentUser(req),
  });
  res.status(201).json({ item: maskSecret(rows[0], "passwort") });
});

app.patch("/api/wlans/:id", async (req, res) => {
  const existingRes = await pool.query(`SELECT * FROM wlans WHERE id = $1`, [req.params.id]);
  if (existingRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  const existing = existingRes.rows[0];
  const loc = await locationInfo(existing.location_id);
  const ssid = (req.body.ssid || "").trim();
  if (!ssid) return res.status(400).json({ error: "SSID fehlt" });
  const aad = fieldAad("wlans", "passwort", loc.customer_id);
  const secretHidden = !getPermissions(req).canViewSecrets;
  if (denySecretChange(req, res, req.body.passwort, existing.passwort, aad)) return;
  // Nicht mitgeschickt = unverändert (das Formular schickt das Passwort nur, wenn es geändert
  // wurde); leer bei jemandem ohne Passwortrecht ebenso.
  const keepPw = req.body.passwort === undefined || (secretHidden && !String(req.body.passwort || "").trim());
  const passwort = keepPw ? existing.passwort : encryptField(req.body.passwort, aad);
  const verschluesselung = req.body.verschluesselung === undefined ? existing.verschluesselung : String(req.body.verschluesselung || "").trim();
  const client = await pool.connect();
  let rows;
  try {
    await client.query("BEGIN");
    if (!keepPw) {
      await secretHistory.recordChange(client, {
        customerId: loc.customer_id, table: "wlans", recordId: existing.id, field: "passwort",
        oldEnc: existing.passwort, newPlain: req.body.passwort, actor: currentUser(req),
      });
    }
    ({ rows } = await client.query(
      `UPDATE wlans SET ssid = $1, passwort = $2, verschluesselung = $3 WHERE id = $4 RETURNING *`,
      [ssid, passwort, verschluesselung, req.params.id]
    ));
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await logAudit(pool, {
    customerId: loc.customer_id,
    customerName: loc.customer_name,
    entityType: "wlan",
    entityName: `${ssid} (${loc.name})`,
    action: "updated",
    actor: currentUser(req),
  });
  res.json({ item: maskSecret(rows[0], "passwort") });
});

app.delete("/api/wlans/:id", async (req, res) => {
  const existingRes = await pool.query(`SELECT * FROM wlans WHERE id = $1`, [req.params.id]);
  if (existingRes.rows.length === 0) return res.status(204).end();
  const existing = existingRes.rows[0];
  const loc = await locationInfo(existing.location_id);
  if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });
  // Papierkorb statt endgültig (Tiefen-Audit A1, Befund 4) — das Passwort bleibt Chiffrat.
  await trash.moveToTrashTx(pool, {
    table: "wlans", id: req.params.id, customerId: loc.customer_id, actor: currentUser(req),
    displayName: `${existing.ssid} (${loc.name})`,
  });
  if (loc) {
    await logAudit(pool, {
      customerId: loc.customer_id,
      customerName: loc.customer_name,
      entityType: "wlan",
      entityName: `${existing.ssid} (${loc.name})`,
      action: "deleted",
      actor: currentUser(req),
    });
  }
  res.status(204).end();
});

// WIFI: QR format (WIFI:T:<enc>;S:<ssid>;P:<pass>;H:false;;) — every current phone camera scans
// this directly into "Join network?". Gated by canViewSecrets same as any other password reveal;
// a "doku-no-secrets" user gets 403 rather than a QR code encoding a placeholder string as if it
// were the real password.
function wifiQrPayload(ssid, passwort, verschluesselung) {
  const esc = (s) => String(s || "").replace(/([\\;,:"])/g, "\\$1");
  const enc = /wpa/i.test(verschluesselung) ? "WPA" : /wep/i.test(verschluesselung) ? "WEP" : verschluesselung ? "WPA" : "nopass";
  return `WIFI:T:${enc};S:${esc(ssid)};P:${enc === "nopass" ? "" : esc(passwort)};H:false;;`;
}

// Der QR-Code trägt das WLAN-Passwort im Klartext: derselbe Zähler wie der Einzelabruf (Topf
// "secret-reveal") und no-store für jede Antwort (Sicherheits-Review doku-passwort).
app.get("/api/wlans/:id/qrcode.svg", rateLimit.perUser(secretRoutes.REVEAL_PER_MINUTE, "secret-reveal", currentUser), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!getPermissions(req).canViewSecrets) return res.status(403).type("text/plain").send("Forbidden");
  const { rows } = await pool.query(`SELECT * FROM wlans WHERE id = $1`, [req.params.id]);
  if (rows.length === 0) return res.status(404).end();
  const loc = await locationInfo(rows[0].location_id);
  const qrAad = fieldAad("wlans", "passwort", loc ? loc.customer_id : rows[0].location_id);
  const passwort = decryptField(rows[0].passwort, qrAad);
  // Audit 2026-09-23: der QR-Code enthält das WLAN-Passwort im Klartext — er ist ein Reveal wie
  // jeder andere und bekommt denselben Verlaufseintrag (AP-7). Ein nicht entschlüsselbarer Wert
  // wird nicht als Schrott-QR ausgeliefert.
  if (isDecryptFailure(passwort)) return res.status(409).type("text/plain").send("Passwort nicht entschlüsselbar");
  if (rows[0].passwort) auditSecretReveal(req, qrAad);
  const payload = wifiQrPayload(rows[0].ssid, passwort, rows[0].verschluesselung);
  const svg = await QRCode.toString(payload, { type: "svg", margin: 1, width: 220, color: { dark: "#171b20", light: "#ffffff" } });
  res.type("image/svg+xml").send(svg);
});

// Shared shape for the flat, customer-scoped record lists (vlans, general_devices, it_users,
// access_credentials, licenses) — structurally identical (a handful of text columns,
// exactly one of them encrypted, scoped to a customer, full audit trail), so one parameterized
// route-registration function instead of five near-duplicate copies. Column names are always our
// own hardcoded config (never request input) before they ever reach a SQL string; every actual
// value still goes through parameterized placeholders.
// Populated by every registerRecordType() call below — reused by the global cross-customer
// search so its column list can never drift out of sync with the actual CRUD fields.
const RECORD_TYPE_REGISTRY = [];

// Normalizes a name for fuzzy comparison — lowercase, alphanumerics only, so "PC-Büro 1",
// "pc.buero1" and "PC Büro1" all compare equal.
function normName(v) {
  return String(v || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function ipv4ToNum(ip) {
  const m = String(ip || "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1, 5).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3];
}

// The DHCP-Bereich field on Netzwerk-Übersicht is admin-typed prose (e.g. "10.0.1.80 - 10.0.1.200"),
// not a strict format — parsed leniently for a plain "ip - ip" shape; anything else (empty field,
// a CIDR, free text) is treated as "no range configured" so the device-import routes below still
// work for customers who never filled this field in, rather than raising an error.
function parseDhcpRange(text) {
  const m = String(text || "").match(/(\d{1,3}(?:\.\d{1,3}){3})\s*-\s*(\d{1,3}(?:\.\d{1,3}){3})/);
  if (!m) return null;
  const start = ipv4ToNum(m[1]);
  const end = ipv4ToNum(m[2]);
  if (start === null || end === null) return null;
  return start <= end ? [start, end] : [end, start];
}

function ipInDhcpRange(ip, range) {
  if (!range) return false;
  const n = ipv4ToNum(ip);
  return n !== null && n >= range[0] && n <= range[1];
}

// A device sitting in the DHCP range is only worth documenting on import if it's clearly someone's
// workstation — either the RMM's "last logged-on user" or the device's own name (e.g. "PC-TBOPP")
// matches a known/about-to-be-created user. Everything else in that range is throwaway noise
// (guest devices, phones, printers with a dynamic lease) that would just churn every re-import.
function isLikelyUserDevice(device, knownUsernamesNorm) {
  if (device.lastLogonUser) {
    const ln = normName(device.lastLogonUser);
    if (ln && knownUsernamesNorm.includes(ln)) return true;
  }
  const dn = normName(device.name);
  if (!dn) return false;
  return knownUsernamesNorm.some((un) => un && (dn.includes(un) || un.includes(dn)));
}

// Auto-links a user's free-text "Gerät" field to a documented general_devices entry of the same
// (or near-same) name, whenever the admin hasn't already picked one explicitly via the
// "Server/Gerät" dropdown — e.g. a user manually typed "PC-Buero1" in Gerät, and a general_devices
// row named "PC-Buero1" already exists from a network-scan/Windows import. Only auto-links on an
// exact normalized match, or a single unambiguous substring match — multiple candidates or no
// match at all leaves linked_general_device_id untouched rather than guessing wrong. Never
// overrides an already-set link (an explicit dropdown choice always wins).
async function autoLinkGeneralDevice(customerId, body) {
  if (String(body.linked_general_device_id || "").trim()) return body;
  const geraet = String(body.geraet || "").trim();
  if (!geraet) return body;
  const target = normName(geraet);
  if (!target) return body;
  const { rows } = await pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1`, [customerId]);
  let match = rows.find((d) => normName(d.name) === target);
  if (!match) {
    const candidates = rows.filter((d) => {
      const dn = normName(d.name);
      return dn && (target.includes(dn) || dn.includes(target));
    });
    if (candidates.length === 1) match = candidates[0];
  }
  return match ? { ...body, linked_general_device_id: String(match.id) } : body;
}

// --- Tags (2026-09-15) ---
// Free-form labels a customer's Geräte and Lizenzen can be grouped by ("Kasse", "kritisch",
// "Warenwirtschaft") — the scaling answer to "which of these 140 devices belong together", where
// Gerätetyp alone is too coarse. Deliberately per customer (see schema.sql) and deliberately
// created-on-use: typing a new name in the tag field creates the tag, there is no separate
// "tag management" screen to keep in sync.
// Seit Runde 3 (2026-09-22) auch Benutzer und Zugänge: beides sind Listen, die bei einem größeren
// Kunden dieselbe Grenze erreichen wie die Geräte („welche dieser 40 Zugänge gehören zur Kasse").
const TAGGABLE_TYPES = {
  general_device: { table: "general_devices", label: "Gerät" },
  license: { table: "licenses", label: "Lizenz" },
  it_user: { table: "it_users", label: "Benutzer" },
  access_credential: { table: "access_credentials", label: "Zugang" },
};
const MAX_TAGS_PER_ENTITY = 25;
const MAX_TAG_LENGTH = 40;

// Trimmed, whitespace-collapsed, length-capped, de-duplicated case-insensitively — the same
// normalization the unique index enforces, applied before the value ever reaches SQL so "Kasse",
// " kasse " and "Kasse" can't become three chips on one row.
function normalizeTagNames(input) {
  if (!Array.isArray(input)) return [];
  const byLower = new Map();
  for (const raw of input.slice(0, MAX_TAGS_PER_ENTITY)) {
    const name = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TAG_LENGTH);
    if (!name) continue;
    if (!byLower.has(name.toLowerCase())) byLower.set(name.toLowerCase(), name);
  }
  return [...byLower.values()];
}

// Creates the missing ones and returns every id — the ON CONFLICT targets the same
// (customer_id, lower(name)) unique index, so a concurrent create of the same tag resolves to the
// existing row instead of erroring, and the no-op DO UPDATE is what makes RETURNING give that id.
async function ensureTagIds(customerId, names, actor) {
  const ids = [];
  for (const name of names) {
    const { rows } = await pool.query(
      `INSERT INTO tags (customer_id, name, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, lower(name)) DO UPDATE SET name = tags.name
       RETURNING id`,
      [customerId, name, actor]
    );
    ids.push(rows[0].id);
  }
  return ids;
}

async function tagsForEntities(entityType, ids) {
  const map = new Map();
  if (!ids || ids.length === 0) return map;
  const { rows } = await pool.query(
    `SELECT a.entity_id, t.name FROM tag_assignments a JOIN tags t ON t.id = a.tag_id
     WHERE a.entity_type = $1 AND a.entity_id = ANY($2::int[]) ORDER BY lower(t.name)`,
    [entityType, ids]
  );
  for (const r of rows) {
    if (!map.has(r.entity_id)) map.set(r.entity_id, []);
    map.get(r.entity_id).push(r.name);
  }
  return map;
}

async function tagsForEntity(entityType, id) {
  return (await tagsForEntities(entityType, [Number(id)])).get(Number(id)) || [];
}

// Replaces one row's tags with exactly `names` (the shape the edit dialog submits). An empty array
// clears them; the delete-then-insert is scoped to this one entity so nothing else is touched.
async function setEntityTags(customerId, entityType, entityId, names, actor) {
  const wanted = normalizeTagNames(names);
  const ids = await ensureTagIds(customerId, wanted, actor);
  await pool.query(`DELETE FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2 AND NOT (tag_id = ANY($3::int[]))`, [
    entityType,
    entityId,
    ids,
  ]);
  for (const tagId of ids) {
    await pool.query(
      `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
      [tagId, entityType, entityId, actor]
    );
  }
  return wanted;
}

// A customer's whole tag vocabulary + how often each is used, per entity type — feeds both the
// autocomplete list and the record list's filter chips (a chip for a tag nothing carries anymore
// would just be a dead end, so the frontend can skip those).
app.get("/api/customers/:id/tags", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT t.id, t.name,
            count(a.id) FILTER (WHERE a.entity_type = 'general_device')::int AS device_count,
            count(a.id) FILTER (WHERE a.entity_type = 'license')::int AS license_count
     FROM tags t LEFT JOIN tag_assignments a ON a.tag_id = t.id
     WHERE t.customer_id = $1
     GROUP BY t.id ORDER BY lower(t.name)`,
    [req.params.id]
  );
  res.json({ tags: rows });
});

// Bulk assignment on top of the record list's existing multi-select (the same checkboxes bulk
// delete already uses). `add` and `remove` are applied in that order; ids are filtered against the
// customer's own rows first, so a manipulated request can't tag another customer's records.
app.post("/api/customers/:id/tags/bulk", async (req, res) => {
  const spec = Object.prototype.hasOwnProperty.call(TAGGABLE_TYPES, String(req.body.entity_type)) ? TAGGABLE_TYPES[req.body.entity_type] : null;
  if (!spec) return res.status(400).json({ error: "Unbekannter Eintragstyp." });
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : [])
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 1000);
  if (ids.length === 0) return res.status(400).json({ error: "Keine Einträge ausgewählt." });
  const ownRes = await pool.query(`SELECT id FROM ${spec.table} WHERE customer_id = $1 AND id = ANY($2::int[])`, [
    req.params.id,
    ids,
  ]);
  const ownIds = ownRes.rows.map((r) => r.id);
  if (ownIds.length === 0) return res.status(400).json({ error: "Keine passenden Einträge gefunden." });
  const actor = currentUser(req);
  const customerName = await customerNameOf(req.params.id);
  const addNames = normalizeTagNames(req.body.add);
  const removeNames = normalizeTagNames(req.body.remove);

  if (addNames.length > 0) {
    const tagIds = await ensureTagIds(req.params.id, addNames, actor);
    for (const tagId of tagIds) {
      for (const entityId of ownIds) {
        await pool.query(
          `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
          [tagId, req.body.entity_type, entityId, actor]
        );
      }
    }
  }
  if (removeNames.length > 0) {
    await pool.query(
      `DELETE FROM tag_assignments a USING tags t
       WHERE a.tag_id = t.id AND t.customer_id = $1 AND a.entity_type = $2 AND a.entity_id = ANY($3::int[])
         AND lower(t.name) = ANY($4::text[])`,
      [req.params.id, req.body.entity_type, ownIds, removeNames.map((n) => n.toLowerCase())]
    );
  }
  await logAudit(pool, {
    customerId: req.params.id,
    customerName,
    entityType: "tag",
    entityName: [...addNames, ...removeNames].join(", "),
    action: "updated",
    detail: viaAssistant(
      req,
      `${ownIds.length} ${spec.label}(e): ${[addNames.length ? `+${addNames.join(", ")}` : "", removeNames.length ? `−${removeNames.join(", ")}` : ""]
        .filter(Boolean)
        .join(" ")}`
    ),
    actor,
  });
  res.json({ updated: ownIds.length });
});

// Bulk-Standortzuweisung — the companion to the location_id column: existing customers have their
// devices imported long before Standorte existed, with an empty free-text Standort, so nothing can
// be backfilled automatically (verified against the real data: 124 devices, 3 Standorte, no
// free-text value to match on). Without this, assigning them would mean opening 124 dialogs.
app.post("/api/customers/:id/general-devices/bulk-location", async (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : [])
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 1000);
  if (ids.length === 0) return res.status(400).json({ error: "Keine Geräte ausgewählt." });
  // Abschluss-Fixrunde 3 (I1): leere/fehlende Auswahl löscht nie vorhandene Zuordnungen.
  const target = parseBulkLocationTarget(req.body);
  if (target.error) return res.status(400).json({ error: target.error });
  let locationId = null;
  try {
    if (!target.clear) locationId = await fkFieldValue("location_id", target.locationValue, req.params.id);
  } catch (err) {
    if (sendFieldError(res, err)) return;
    throw err;
  }
  const { rowCount } = await pool.query(
    `UPDATE general_devices SET location_id = $1 WHERE customer_id = $2 AND id = ANY($3::int[])`,
    [locationId, req.params.id, ids]
  );
  const loc = locationId ? await locationInfo(locationId) : null;
  await logAudit(pool, {
    customerId: req.params.id,
    customerName: await customerNameOf(req.params.id),
    entityType: "general_device",
    entityName: `${rowCount} Geräte`,
    action: "updated",
    detail: loc ? `Standort gesetzt: ${loc.name}` : "Standortzuordnung entfernt",
    actor: currentUser(req),
  });
  res.json({ updated: rowCount });
});

// Deleting the tag itself (not just one assignment) — cascades its assignments away via the FK.
// The only way to get rid of a typo'd tag, since tags are otherwise created implicitly on use.
app.delete("/api/tags/:id", async (req, res) => {
  const { rows } = await pool.query(`SELECT t.id, t.name, t.customer_id, c.name AS customer_name
     FROM tags t JOIN customers c ON c.id = t.customer_id WHERE t.id = $1`, [req.params.id]);
  if (rows.length === 0) return res.status(204).end();
  await pool.query(`DELETE FROM tags WHERE id = $1`, [req.params.id]);
  await logAudit(pool, {
    customerId: rows[0].customer_id,
    customerName: rows[0].customer_name,
    entityType: "tag",
    entityName: rows[0].name,
    action: "deleted",
    actor: currentUser(req),
  });
  res.status(204).end();
});

// --- Geräte-Beziehungen (2026-09-15) ---
// "Eine kleine Variante" by explicit request: a flat, directed A→B list with a short label, shown
// inside the device dialog. No diagram, no topology view, no transitive/dependency resolution —
// those were considered and deliberately declined.
const RELATION_LABELS = ["hostet", "läuft auf", "hängt an", "versorgt", "Backup von", "ersetzt", "gehört zu"];

// Both directions from one device's point of view: the relations it declared itself, plus the ones
// pointing at it (shown mirrored, e.g. "hostet" on the other side reads as "läuft auf" here only in
// wording chosen by the admin — the label is stored once and displayed as-is with a direction
// marker, never rewritten, since guessing an inverse for free text would be wrong more often than right).
app.get("/api/general-devices/:id/relations", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.id, r.label, 'out' AS direction, g.id AS device_id, g.name AS device_name, g.geraetetyp
       FROM device_relations r JOIN general_devices g ON g.id = r.related_device_id
      WHERE r.general_device_id = $1
     UNION ALL
     SELECT r.id, r.label, 'in' AS direction, g.id AS device_id, g.name AS device_name, g.geraetetyp
       FROM device_relations r JOIN general_devices g ON g.id = r.general_device_id
      WHERE r.related_device_id = $1
     ORDER BY direction, device_name`,
    [req.params.id]
  );
  res.json({ items: rows, labels: RELATION_LABELS });
});

app.post("/api/general-devices/:id/relations", async (req, res) => {
  const relatedId = parseInt(req.body.related_device_id, 10);
  if (!Number.isInteger(relatedId)) return res.status(400).json({ error: "Kein Gerät ausgewählt." });
  if (String(relatedId) === String(req.params.id)) return res.status(400).json({ error: "Ein Gerät kann nicht mit sich selbst verknüpft werden." });
  // Both ends must exist AND belong to the same customer — the id comes from a dropdown the
  // frontend filled from that customer's own devices, but that's a UI convenience, not a guarantee.
  const { rows } = await pool.query(`SELECT id, name, customer_id FROM general_devices WHERE id = ANY($1::int[])`, [
    [parseInt(req.params.id, 10), relatedId],
  ]);
  const self = rows.find((r) => String(r.id) === String(req.params.id));
  const other = rows.find((r) => r.id === relatedId);
  if (!self || !other) return res.status(404).json({ error: "Gerät nicht gefunden." });
  if (self.customer_id !== other.customer_id) return res.status(400).json({ error: "Geräte gehören zu verschiedenen Kunden." });
  const label = String(req.body.label || "").trim().slice(0, 40);
  const customerName = await customerNameOf(self.customer_id);
  const ins = await pool.query(
    `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (general_device_id, related_device_id, label) DO NOTHING RETURNING id`,
    [self.id, other.id, label, currentUser(req)]
  );
  if (ins.rows.length === 0) return res.status(409).json({ error: "Diese Verknüpfung gibt es schon." });
  await logAudit(pool, {
    customerId: self.customer_id,
    customerName,
    entityType: "general_device",
    entityName: self.name,
    action: "updated",
    detail: `Verknüpfung: ${label || "verbunden mit"} „${other.name}"`,
    actor: currentUser(req),
  });
  res.status(201).json({ id: ins.rows[0].id });
});

app.delete("/api/device-relations/:id", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.id, r.label, g.name AS device_name, g.customer_id, o.name AS other_name
       FROM device_relations r JOIN general_devices g ON g.id = r.general_device_id
       JOIN general_devices o ON o.id = r.related_device_id WHERE r.id = $1`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(204).end();
  await pool.query(`DELETE FROM device_relations WHERE id = $1`, [req.params.id]);
  await logAudit(pool, {
    customerId: rows[0].customer_id,
    customerName: await customerNameOf(rows[0].customer_id),
    entityType: "general_device",
    entityName: rows[0].device_name,
    action: "updated",
    detail: `Verknüpfung entfernt: ${rows[0].label || "verbunden mit"} „${rows[0].other_name}"`,
    actor: currentUser(req),
  });
  res.status(204).end();
});

// Die Notizen-Routen (/api/customers/:id/notes, /api/notes/:id, /api/note-steps/:id) sind mit
// Migration 021 entfallen (Spezifikation 2026-09-22-doku-runde3 §4.2): Notizen sind Kundendokumente
// geworden, ihre Schritte Markdown-Aufgabenzeilen (`- [ ]`) mit POST /api/documents/:id/task zum
// Abhaken. Die alten Zeilen stehen als notes_legacy/note_steps_legacy weiter in der Datenbank.

// --- Kunden-Dashboard (2026-09-15) ---
// Everything the customer landing page shows, in one request — the alternative (the page firing
// eight separate list endpoints and counting client-side) would decrypt and ship every password of
// every record just to produce a handful of numbers. Nothing here returns a credential field at all.
app.get("/api/customers/:id/dashboard", async (req, res) => {
  const customerId = req.params.id;
  const customerRes = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

  const [locationsRes, countsRes, unassignedRes, typesRes, expiringRes, recentRes, tagsRes] = await Promise.all([
    pool.query(
      `SELECT l.id, l.name, l.notes,
              (SELECT count(*)::int FROM racks r WHERE r.location_id = l.id) AS rack_count,
              (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.location_id = l.id) AS rack_device_count,
              (SELECT count(*)::int FROM general_devices g WHERE g.location_id = l.id) AS device_count,
              (SELECT count(*)::int FROM wlans w WHERE w.location_id = l.id) AS wlan_count,
              (SELECT count(*)::int FROM network_overview n WHERE n.location_id = l.id AND (n.gateway <> '' OR n.ip_adressbereich <> '' OR n.domaene <> '')) AS overview_filled
       FROM locations l WHERE l.customer_id = $1 ORDER BY l.name`,
      [customerId]
    ),
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) AS devices,
         (SELECT count(*)::int FROM rmm_sync_suggestions WHERE customer_id = $1 AND status = 'pending') AS pending_suggestions,
         (SELECT count(*)::int FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')) AS open_alerts,
         (SELECT severity FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open','acknowledged')
            ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END LIMIT 1) AS worst_alert,
         (SELECT count(*)::int FROM it_users WHERE customer_id = $1) AS users,
         (SELECT count(*)::int FROM licenses WHERE customer_id = $1) AS licenses,
         -- Provider sind seit Migration 021 Zugänge der Kategorie "provider". Der Schlüssel heißt
         -- weiter providers: die Reifegrad-Bewertung (lib/completeness.js) und die Kacheln lesen
         -- ihn, und "wie viele Anbieter sind hinterlegt" bleibt genau dieselbe Aussage.
         (SELECT count(*)::int FROM access_credentials WHERE customer_id = $1 AND kategorie = 'provider') AS providers,
         (SELECT count(*)::int FROM access_credentials WHERE customer_id = $1) AS credentials,
         (SELECT count(*)::int FROM vlans WHERE customer_id = $1) AS vlans,
         (SELECT count(*)::int FROM racks WHERE customer_id = $1) AS racks,
         (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1) AS rack_devices,
         (SELECT count(*)::int FROM it_users WHERE customer_id = $1 AND linked_general_device_id <> '') AS linked_users,
         -- Zähler für die Bereichsgruppe der Kundenakte (Auftrag Punkt 6): Dokumente, Assets und
         -- Standorte fehlten bisher als Zahl, obwohl sie eigene Ansichten haben.
         (SELECT count(*)::int FROM documents WHERE customer_id = $1 AND deleted_at IS NULL) AS documents,
         (SELECT count(*)::int FROM assets WHERE customer_id = $1 AND deleted_at IS NULL) AS assets,
         (SELECT count(*)::int FROM locations WHERE customer_id = $1) AS locations,
         -- Kachel „MFA x/y" (M365-Import, Migration 037): aktive Mitgliedskonten verbundener Tenants.
         (SELECT count(*)::int FROM m365_users u JOIN m365_tenants t ON t.id = u.tenant_row_id
           WHERE u.customer_id = $1 AND t.connected AND u.removed_in_tenant_at IS NULL AND u.account_enabled AND u.user_type = 'Member') AS m365_members,
         (SELECT count(*)::int FROM m365_users u JOIN m365_tenants t ON t.id = u.tenant_row_id
           WHERE u.customer_id = $1 AND t.connected AND u.removed_in_tenant_at IS NULL AND u.account_enabled AND u.user_type = 'Member' AND u.mfa_state = 'registered') AS m365_mfa,
         (SELECT count(*)::int FROM m365_users u JOIN m365_tenants t ON t.id = u.tenant_row_id
           WHERE u.customer_id = $1 AND t.connected AND u.removed_in_tenant_at IS NULL AND u.account_enabled AND u.user_type = 'Member' AND u.mfa_state = 'unknown') AS m365_mfa_unknown`,
      [customerId]
    ),
    pool.query(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1 AND location_id IS NULL`, [customerId]),
    // Gerätetyp is free text, so this groups on the stored value as-is (trimmed) — no keyword
    // bucketing here; the frontend maps a type name to its color the same way the list table does.
    pool.query(
      `SELECT CASE WHEN btrim(geraetetyp) = '' THEN 'Ohne Typ' ELSE btrim(geraetetyp) END AS typ, count(*)::int AS n
       FROM general_devices WHERE customer_id = $1 GROUP BY 1 ORDER BY n DESC, 1`,
      [customerId]
    ),
    // Same guard as /api/licenses/expiring: ablaufdatum is free text in older rows, and one
    // malformed value (even "2026-02-30", which passes a plain regex) must not 500 the dashboard.
    pool.query(
      `SELECT id, produkt, lizenz, ablaufdatum, installiert_auf,
              (${fieldValidate.safeDateSql("ablaufdatum")} - CURRENT_DATE) AS days_left
       FROM licenses
       WHERE customer_id = $1
         AND ${fieldValidate.safeDateSql("ablaufdatum")} <= (CURRENT_DATE + INTERVAL '90 days')
       ORDER BY ablaufdatum ASC LIMIT 8`,
      [customerId]
    ),
    pool.query(
      `SELECT id, entity_type, entity_name, action, detail, result, actor, created_at FROM audit_log
       WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 8`,
      [customerId]
    ),
    pool.query(
      `SELECT t.name, count(a.id)::int AS n FROM tags t JOIN tag_assignments a ON a.tag_id = t.id
       WHERE t.customer_id = $1 GROUP BY t.name ORDER BY n DESC, lower(t.name) LIMIT 8`,
      [customerId]
    ),
  ]);

  // Ablauf-Kachel (2026-09-21): dieselben 90 Tage, aber über BEIDE Quellen — die Lizenzen oben sind
  // auf acht Zeilen begrenzt (Anzeige), die Kachel braucht die echte Gesamtzahl. Die vollständige
  // Liste steht unter #/ablauf; hier stehen nur die Zahl und die nächsten paar Asset-Termine.
  const [licenseExpiries, assetExpiries] = await Promise.all([
    expiringLicenseRows(90, customerId),
    assetsRoutes.expiringAssets(pool, { days: 90, customerId }),
  ]);

  res.json({
    customer: customerRes.rows[0],
    locations: locationsRes.rows,
    counts: { ...countsRes.rows[0], devices_without_location: unassignedRes.rows[0].n },
    deviceTypes: typesRes.rows,
    expiringLicenses: expiringRes.rows,
    expiring: {
      days: 90,
      total: licenseExpiries.length + assetExpiries.length,
      assets: assetExpiries.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8),
    },
    // Die Zeile „Letzte Änderungen" als deutscher Satz — dieselben Texte wie der Feed der Aktivitäten (lib/rmm-overview-text.js), nie „command-created".
    recent: recentRes.rows.map((r) => { const a = overviewText.auditActivity(r); return { ...r, title: a.title, text_detail: a.detail }; }),
    topTags: tagsRes.rows,
  });
});

// --- Echte (nullable) Fremdschlüssel-Felder im generischen Record-CRUD ---
// Every field in registerRecordType's machinery is otherwise a plain trimmed string (see its header
// comment). general_devices.location_id (2026-09-15) is the first real INTEGER FK to ride along:
// writing "" into it would be a type error, and an id belonging to a *different* customer would be
// a cross-customer data leak, so both are resolved here — before anything is persisted, never
// inside a best-effort path (see the standing "validate-before-persist" rule).
const FK_FIELD_SPECS = {
  location_id: {
    error: "Ungültiger Standort.",
    check: async (id, customerId) => {
      const { rows } = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [id, customerId]);
      return rows.length > 0;
    },
  },
};

// Returns the integer to store, or null for "not set". Throws a plain Error carrying `.status` so
// the route's own catch/next path turns it into a 400 instead of a 500.
async function fkFieldValue(field, raw, customerId) {
  const spec = FK_FIELD_SPECS[field];
  const value = raw === undefined || raw === null ? "" : String(raw).trim();
  if (!value) return null;
  if (!/^\d+$/.test(value)) {
    const err = new Error(spec.error);
    err.status = 400;
    throw err;
  }
  if (!(await spec.check(Number(value), customerId))) {
    const err = new Error(spec.error);
    err.status = 400;
    throw err;
  }
  return Number(value);
}

// Reine, optionale Ganzzahlfelder außerhalb des FK-Mechanismus (fkFieldValue/FK_FIELD_SPECS ist
// für echte Fremdschlüssel mit Besitzprüfung gedacht) — bisher nur access_credentials'
// rotation_interval_days ("Erneuerung alle n Tage"). Leer/ungültig wird zu NULL, nie zu einem
// SQL-Fehler auf der INTEGER-Spalte (ein leerer String ließe sich dort gar nicht erst einfügen).
function parseNullableInt(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const n = parseInt(s, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Aufzählungsfelder: der Wert muss aus einer festen Liste kommen. Bisher genau eines —
// access_credentials.kategorie, das den CHECK aus Migration 021 spiegelt. Bewusst ein eigener,
// ABLEHNENDER Schritt vor dem Schreiben (400 mit eigener deutscher Meldung, wie bei fkFieldValue)
// und keine stille Korrektur auf die Vorgabe: ein Tippfehler in einem Import oder einem
// selbstgebauten Aufruf soll auffallen, statt lautlos in der falschen Kategorie zu landen. Leer
// bleibt erlaubt und wird zur Vorgabe — die Spalte ist NOT NULL, ein leerer String verstieße
// gegen den CHECK und gäbe sonst einen 500er aus der Datenbank statt einer Antwort.
const ENUM_FIELD_SPECS = {
  kategorie: {
    values: ["provider", "anwendung", "portal", "sonstiges"],
    fallback: "anwendung",
    error: "Ungültige Kategorie. Erlaubt sind: Provider, Anwendung, Portal, Sonstiges.",
  },
};

function enumFieldValue(field, raw) {
  const spec = ENUM_FIELD_SPECS[field];
  const value = String(raw ?? "").trim().toLowerCase();
  // Ein `enumFields`-Eintrag ohne Spezifikation ist ein Tippfehler in der Registrierung, kein
  // Fehler des Aufrufers. registerRecordType wirft deswegen schon beim Start (siehe unten) — hier
  // steht nur noch die Rückfalllinie, damit ein übersehener Pfad den Wert wie ein gewöhnliches
  // Textfeld behandelt, statt jede Anfrage mit einem 500er zu beantworten.
  if (!spec) return String(raw ?? "").trim();
  if (!value) return spec.fallback;
  if (!spec.values.includes(value)) {
    const err = new Error(spec.error);
    err.status = 400;
    throw err;
  }
  return value;
}

// Shared by the normal single-row POST route below and the Excel bulk-importer's commit step —
// same INSERT + audit-log shape either way, only the audit `detail` text differs.
// opts.lenient (nur die Maschinen-Importe: Windows-Server-Export, kombinierter Geräte-Import):
// eine IP/MAC, die die Feldprüfung nicht besteht, bleibt als Rohtext stehen, statt den ganzen
// Import mitten im Lauf mit 400 abzubrechen — sie stammt aus einem Scan, nicht aus einer Eingabe.
// Datumsfelder bleiben auch dort streng (sie legen sonst die Fristen lahm).
async function insertRecordRow(req, rt, customerId, customerName, body, actor, detail, opts = {}) {
  if (rt.table === "it_users") body = await autoLinkGeneralDevice(customerId, body);
  const fkValues = {};
  for (const f of rt.intFields || []) fkValues[f] = await fkFieldValue(f, body[f], customerId);
  // Vor dem INSERT, nicht mittendrin: wirft enumFieldValue, ist noch nichts geschrieben.
  const enumValues = {};
  for (const f of rt.enumFields || []) enumValues[f] = enumFieldValue(f, body[f]);
  const dateValues = {};
  for (const [f, kind] of Object.entries(rt.fieldKinds || {})) {
    try {
      dateValues[f] = typedFieldValue(f, kind, body[f]);
    } catch (err) {
      if (!(opts.lenient && kind !== "date" && err.status === 400)) throw err;
      dateValues[f] = String(body[f] ?? "").trim();
    }
  }
  await assertUniqueInCustomer(rt, customerId, dateValues, null);
  const values = rt.fields.map((f) => {
    if (f === rt.encryptedField) return encryptField(body[f], fieldAad(rt.table, rt.encryptedField, customerId));
    if (f === rt.urlField) return safeUrl(body[f]);
    if (f in fkValues) return fkValues[f];
    if (f in enumValues) return enumValues[f];
    if (f in dateValues) return dateValues[f];
    if (rt.numberFields.includes(f)) return parseNullableInt(body[f]);
    return String(body[f] || "").trim();
  });
  const { rows } = await pool.query(
    `INSERT INTO ${rt.table} (customer_id, ${rt.fields.join(", ")}, created_by)
     VALUES ($1, ${rt.fields.map((_, i) => `$${i + 2}`).join(", ")}, $${rt.fields.length + 2}) RETURNING *`,
    [customerId, ...values, actor]
  );
  const item = publicRecord(rt, rows[0], customerId);
  await logAudit(pool, {
    customerId,
    customerName,
    entityType: rt.entityType,
    entityName: item[rt.nameField] || rt.entityLabel,
    action: "created",
    detail,
    actor,
    recordTable: rt.table,
    recordId: rows[0].id,
    ...(rt.table === "general_devices" ? { deviceId: rows[0].id } : {}),
  });
  return item;
}

// A validation error raised by fkFieldValue above carries its own German message — the generic
// error middleware at the bottom of this file deliberately flattens every 400 to "Ungültige
// Anfrage.", so the routes that can hit one answer it themselves instead of letting it fall through.
function sendFieldError(res, err) {
  if (err && err.status === 400) {
    res.status(400).json({ error: err.message });
    return true;
  }
  return false;
}

// Datumsfelder (Tiefen-Audit A1, Befund 1/18): ISO oder TT.MM.JJJJ, gespeichert wird immer ISO;
// ein unmögliches Datum ist ein 400, bevor irgendetwas geschrieben wird (Bauregel 16). Wirft wie
// enumFieldValue einen Fehler mit status 400 — sendFieldError beantwortet ihn.
function dateFieldValue(field, raw, label) {
  const r = fieldValidate.normalizeDate(raw);
  if (r.ok) return r.value;
  const err = new Error(`${label || field}: ${r.error}`);
  err.status = 400;
  throw err;
}

const DATE_FIELD_LABELS = { ablaufdatum: "Ablaufdatum", warranty_until: "Garantie bis", anschaffungsdatum: "Anschaffungsdatum" };

// Weitere geprüfte Felder (Paket doku-passwort): IP, MAC, VLAN-ID — dieselbe Regel wie beim Datum,
// nur mit der Feldart aus lib/field-validate.js. Ergebnis ist der normalisierte Wert.
const TYPED_FIELD_LABELS = { ...DATE_FIELD_LABELS, ip_adresse: "IP-Adresse", mac_adresse: "MAC-Adresse", vlan_id: "VLAN-ID" };

function typedFieldValue(field, kind, raw) {
  if (kind === "date") return dateFieldValue(field, raw, DATE_FIELD_LABELS[field]);
  const r = fieldValidate.validateField(kind, raw);
  if (r.ok) return r.value;
  const err = new Error(`${TYPED_FIELD_LABELS[field] || field}: ${r.error}`);
  err.status = 400;
  throw err;
}

// Alle geprüften Felder eines Datensatzes auf einmal — für den Excel-Import, der vor dem ersten
// INSERT jede Zeile prüft, damit kein halber Import stehen bleibt.
function validateRecordFields(rt, body) {
  for (const [f, kind] of Object.entries(rt.fieldKinds || {})) typedFieldValue(f, kind, (body || {})[f]);
}

// Eindeutig je Kunde (bisher nur vlans.vlan_id): ein zweites VLAN 10 beim selben Kunden ist ein
// Tippfehler, kein zweites Netz. Nur für einen neuen oder geänderten Wert geprüft (`values` enthält
// nur solche), ein leerer Wert zählt nicht. Wirft wie typedFieldValue einen 400er.
async function assertUniqueInCustomer(rt, customerId, values, ownId) {
  for (const f of rt.uniqueFields || []) {
    const v = values[f];
    if (v === undefined || v === "" || v === null) continue;
    const { rows } = await pool.query(
      `SELECT 1 FROM ${rt.table} WHERE customer_id = $1 AND ${f} = $2 AND ($3::int IS NULL OR id <> $3) LIMIT 1`,
      [customerId, v, ownId]
    );
    if (rows.length > 0) {
      const err = new Error(`${TYPED_FIELD_LABELS[f] || f} ${v} gibt es bei diesem Kunden schon.`);
      err.status = 400;
      throw err;
    }
  }
}

// Antwortform eines Datensatzes: ein Geheimnis (rt.secret) nur als has_secret, der Klartext kommt
// über POST /api/<segment>/:id/reveal (secret-routes.js). Ein verschlüsseltes Feld, das KEIN
// Geheimnis ist (VLAN-Bemerkung), wird wie bisher entschlüsselt mitgeliefert.
function publicRecord(rt, row, customerId) {
  if (!rt.encryptedField) return { ...row };
  if (rt.secret) return maskSecret(row, rt.encryptedField);
  return { ...row, [rt.encryptedField]: decryptField(row[rt.encryptedField], fieldAad(rt.table, rt.encryptedField, customerId)) };
}

function registerRecordType(app, { table, urlSegment, fields, encryptedField, entityType, entityLabel, nameField, secret, urlField, intFields, taggable, numberFields, enumFields, dateFields, fieldTypes, uniqueFields, rotationTracking }) {
  const rt = {
    table, urlSegment, fields, encryptedField, entityType, entityLabel, nameField, secret: !!secret, urlField,
    intFields: intFields || [], taggable: taggable || null,
    // numberFields: reine optionale Ganzzahlfelder (siehe parseNullableInt). enumFields: Felder mit
    // fester Werteliste (siehe ENUM_FIELD_SPECS). rotationTracking: access_credentials only —
    // stempelt last_rotated_at, wenn ein neues Passwort ankommt (Auftrag Punkt 2), ohne dass jeder
    // andere Record-Typ diese Spalte hätte.
    numberFields: numberFields || [], enumFields: enumFields || [], rotationTracking: !!rotationTracking,
    // dateFields: TEXT-Spalten mit Datum (dateFieldValue) — ISO gespeichert, Unmögliches abgelehnt.
    dateFields: dateFields || [],
    // fieldKinds: jedes geprüfte Feld mit seiner Feldart (lib/field-validate.js VALIDATORS) —
    // Datumsfelder als "date", dazu fieldTypes als Paare [feld, art] (keine geschweiften Klammern im
    // Registrierungsblock — attachments-routes.test.js liest ihn mit [^}]*).
    fieldKinds: Object.fromEntries([...(dateFields || []).map((f) => [f, "date"]), ...(fieldTypes || [])]),
    uniqueFields: uniqueFields || [],
  };
  // Fail fast beim Start statt 500er im Betrieb: ein enumFields-Eintrag ohne Spezifikation wäre
  // ein Tippfehler, der sonst erst beim ersten Anlegen eines Datensatzes auffiele.
  for (const f of rt.enumFields) {
    if (!ENUM_FIELD_SPECS[f]) throw new Error(`registerRecordType(${table}): enumFields "${f}" hat keinen Eintrag in ENUM_FIELD_SPECS`);
    if (!rt.fields.includes(f)) throw new Error(`registerRecordType(${table}): enumFields "${f}" ist kein Feld dieses Datensatztyps`);
  }
  for (const [f, kind] of Object.entries(rt.fieldKinds)) {
    if (!rt.fields.includes(f)) throw new Error(`registerRecordType(${table}): geprüftes Feld "${f}" ist kein Feld dieses Datensatztyps`);
    if (!fieldValidate.VALIDATORS[kind]) throw new Error(`registerRecordType(${table}): unbekannte Feldart "${kind}" für "${f}"`);
  }
  for (const f of rt.uniqueFields) {
    if (!rt.fields.includes(f)) throw new Error(`registerRecordType(${table}): uniqueFields "${f}" ist kein Feld dieses Datensatztyps`);
  }
  RECORD_TYPE_REGISTRY.push(rt);

  // Anhänge (Spezifikation Runde 3 §4.2): dieselbe Registrierung wie bisher nur für Racks/
  // Rack-Geräte, jetzt für jeden Datensatztyp — entity_type ist rt.entityType, exakt der Wert, den
  // auch Tags (taggable) und der Papierkorb (trash.moveToTrash) für dieselbe Zeile benutzen.
  registerAttachmentRoutes(
    urlSegment, entityType,
    (id) => pool.query(`SELECT customer_id, ${nameField} AS name FROM ${table} WHERE id = $1`, [id]).then((r) => r.rows[0] || null),
    entityLabel,
    { secretsOnly: table === "access_credentials" }
  );

  app.get(`/api/customers/:id/${urlSegment}`, async (req, res) => {
    const { rows } = await pool.query(`SELECT * FROM ${table} WHERE customer_id = $1 ORDER BY id`, [req.params.id]);
    // Tags ride along with the rows themselves (one extra query for the whole list, not one per
    // row) so the list table can render badges and build its filter chips without a second
    // round trip per record type.
    const tagsByEntity = rt.taggable ? await tagsForEntities(rt.taggable, rows.map((r) => r.id)) : null;
    res.json({
      // Geheimnisse nur als has_secret (publicRecord) — nie mehr alle Passwörter eines Typs auf einmal.
      items: rows.map((r) => ({
        ...publicRecord(rt, r, req.params.id),
        ...(tagsByEntity ? { tags: tagsByEntity.get(r.id) || [] } : {}),
      })),
    });
  });

  app.post(`/api/customers/:id/${urlSegment}`, async (req, res) => {
    if (encryptedField && denySecretChange(req, res, (req.body || {})[encryptedField], null, null)) return;
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    let item;
    try {
      item = await insertRecordRow(req, rt, req.params.id, customerName, req.body, currentUser(req));
    } catch (err) {
      if (sendFieldError(res, err)) return;
      throw err;
    }
    if (rt.taggable && Array.isArray(req.body.tags)) {
      await setEntityTags(req.params.id, rt.taggable, item.id, req.body.tags, currentUser(req));
      item.tags = await tagsForEntity(rt.taggable, item.id);
    }
    res.status(201).json({ item });
  });

  app.patch(`/api/${urlSegment}/:id`, async (req, res) => {
    const existingRes = await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [req.params.id]);
    if (existingRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const existing = existingRes.rows[0];
    const customerName = await customerNameOf(existing.customer_id);
    const body = table === "it_users" ? await autoLinkGeneralDevice(existing.customer_id, req.body) : req.body;
    const aad = fieldAad(table, encryptedField, existing.customer_id);
    // A "doku-no-secrets" user can never be shown the real current value, so the form field they're
    // editing starts blank instead of pre-filled (see app.js) — submitting it blank here must mean
    // "leave the password alone", not "set it to empty". Only applies to the one encrypted field;
    // every other field on the same submit still updates normally.
    const secretHidden = rt.secret && !getPermissions(req).canViewSecrets;
    const fkValues = {};
    const enumValues = {};
    const dateValues = {};
    try {
      for (const f of rt.intFields) fkValues[f] = await fkFieldValue(f, body[f], existing.customer_id);
      // Ein PATCH, der das Feld gar nicht mitschickt (der Assistent, ein älteres Frontend), lässt
      // die Kategorie stehen, statt sie stillschweigend auf die Vorgabe zurückzusetzen — dasselbe
      // Zugeständnis wie bei `tags` weiter unten. Ein ausdrücklich mitgeschickter falscher Wert
      // ist dagegen ein 400, bevor irgendetwas geschrieben wird.
      for (const f of rt.enumFields) {
        enumValues[f] = body[f] === undefined ? existing[f] : enumFieldValue(f, body[f]);
      }
      // Nicht mitgeschickt oder unverändert zurückgeschickt = stehen lassen: ein alter, ungültiger
      // Wert blockiert das Speichern der übrigen Felder nicht (das Formular schickt ihn mit).
      // Nur ein geänderter Wert wird geprüft (Review 2026-09-26). Gilt für Datum, IP, MAC, VLAN-ID.
      const changedTyped = {};
      for (const [f, kind] of Object.entries(rt.fieldKinds)) {
        if (body[f] === undefined) continue;
        if (String(body[f] ?? "").trim() === String(existing[f] ?? "").trim()) {
          dateValues[f] = existing[f];
          continue;
        }
        dateValues[f] = typedFieldValue(f, kind, body[f]);
        changedTyped[f] = dateValues[f];
      }
      await assertUniqueInCustomer(rt, existing.customer_id, changedTyped, existing.id);
    } catch (err) {
      if (sendFieldError(res, err)) return;
      throw err;
    }
    // Erneuerungs-Erinnerung (Auftrag Punkt 2): ein neues Passwort stempelt last_rotated_at, nie
    // ein bloß mitgeschicktes leeres Feld — das wäre bei einem "doku-no-secrets"-Nutzer (siehe
    // secretHidden oben) sonst jedes Mal ein falscher Rotationszeitpunkt, ohne dass sich am
    // Passwort tatsächlich etwas geändert hätte.
    const newPasswordValue = String(body[encryptedField] || "").trim();
    if (encryptedField && denySecretChange(req, res, body[encryptedField], existing[encryptedField], aad)) return;
    // Wird das Geheimnis in diesem PATCH überhaupt geschrieben? Nicht mitgeschickt oder (ohne
    // Passwortrecht) leer gelassen heißt: bleibt, wie es ist.
    const writesSecret =
      rt.secret && !!encryptedField && body[encryptedField] !== undefined && !(secretHidden && !newPasswordValue);
    const values = fields.map((f) => {
      // Audit 2026-09-23: ein Feld, das gar nicht mitgeschickt wird, bleibt stehen. Vorher wurde es
      // zu "" — ein Teil-PATCH (Assistent, älteres Frontend, Formular ohne dieses Feld) löschte so
      // still Inhalte, beim verschlüsselten Feld sogar das Passwort. Wer leeren will, schickt "".
      // Verknüpfungs- und Auswahlfelder haben oben schon ihre eigene Regel.
      if (body[f] === undefined && !(f in fkValues) && !(f in enumValues)) return existing[f];
      if (f === rt.urlField) return safeUrl(body[f]);
      if (f in fkValues) return fkValues[f];
      if (f in enumValues) return enumValues[f];
      if (f in dateValues) return dateValues[f];
      if (rt.numberFields.includes(f)) return parseNullableInt(body[f]);
      if (f !== encryptedField) return String(body[f] || "").trim();
      if (secretHidden && !newPasswordValue) return existing[encryptedField];
      return encryptField(body[f], aad);
    });
    const setClauses = fields.map((f, i) => `${f} = $${i + 1}`);
    // Frühere Fassung ablegen und Datensatz schreiben in EINER Transaktion (Passwort-Historie,
    // lib/secret-history.js): kein neues Passwort ohne abgelegtes altes und umgekehrt.
    const client = await pool.connect();
    let rows;
    try {
      await client.query("BEGIN");
      const secretChanged = writesSecret
        ? await secretHistory.recordChange(client, {
            customerId: existing.customer_id, table, recordId: existing.id, field: encryptedField,
            oldEnc: existing[encryptedField], newPlain: body[encryptedField], actor: currentUser(req),
          })
        : false;
      // Erneuerungs-Erinnerung: nur ein wirklich geändertes, nicht leeres Passwort stempelt
      // last_rotated_at — ein unverändert zurückgeschicktes nicht mehr (vorher: jedes nicht leere).
      const firstPassword = writesSecret && !existing[encryptedField] && !!newPasswordValue;
      if (rt.rotationTracking && newPasswordValue && (secretChanged || firstPassword)) setClauses.push("last_rotated_at = now()");
      ({ rows } = await client.query(
        `UPDATE ${table} SET ${setClauses.join(", ")} WHERE id = $${fields.length + 1} RETURNING *`,
        [...values, req.params.id]
      ));
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const item = publicRecord(rt, rows[0], existing.customer_id);
    if (rt.taggable) {
      // Only when the client actually sent a tags array — a PATCH from somewhere that doesn't know
      // about tags (the assistant, an older cached frontend) must not silently strip them.
      if (Array.isArray(body.tags)) await setEntityTags(existing.customer_id, rt.taggable, item.id, body.tags, currentUser(req));
      item.tags = await tagsForEntity(rt.taggable, item.id);
    }
    await logAudit(pool, {
      customerId: existing.customer_id,
      customerName,
      entityType,
      entityName: item[nameField] || entityLabel,
      action: "updated",
      actor: currentUser(req),
    });
    res.json({ item });
  });

  app.delete(`/api/${urlSegment}/:id`, async (req, res) => {
    const existingRes = await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [req.params.id]);
    if (existingRes.rows.length === 0) return res.status(204).end();
    const existing = existingRes.rows[0];
    const customerName = await customerNameOf(existing.customer_id);
    // Papierkorb (Migration 021, Spezifikation Runde 3 §4.2): die Zeile samt Tag-Zuweisungen,
    // relations-Kanten und Anhang-Metadaten landet in record_trash, statt einfach zu verschwinden —
    // moveToTrash() übernimmt das (inklusive des DELETE der Hauptzeile), alles in derselben
    // Transaktion, damit nie eine Zeile ohne ihren Papierkorb-Eintrag verschwindet.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await trash.moveToTrash(client, {
        table, id: req.params.id, customerId: existing.customer_id,
        taggable: rt.taggable, entityType, actor: currentUser(req),
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await logAudit(pool, {
      customerId: existing.customer_id,
      customerName,
      entityType,
      entityName: existing[nameField] || entityLabel,
      action: "deleted",
      actor: currentUser(req),
    });
    res.status(204).end();
  });
}

registerRecordType(app, {
  table: "vlans",
  urlSegment: "vlans",
  fields: ["vlan_id", "name", "bemerkung"],
  // VLAN-ID 1–4094, eindeutig je Kunde (Paket doku-passwort, Tiefen-Audit A1 „Feldtypen").
  fieldTypes: [["vlan_id", "vlanId"]],
  uniqueFields: ["vlan_id"],
  encryptedField: "bemerkung",
  entityType: "vlan",
  entityLabel: "VLAN",
  nameField: "vlan_id",
});

registerRecordType(app, {
  table: "general_devices",
  urlSegment: "general-devices",
  fields: [
    "ip_adresse",
    "name",
    "geraetetyp",
    "standort",
    "username",
    "passwort",
    "os",
    "mac_adresse",
    "bemerkungen",
    "linked_device_id",
    "location_id",
    // Geräteakte (Paket T2, 2026-09-24): Migration 032. TEXT wie ablaufdatum; seit dem
    // Tiefen-Audit (Befund 18) über dateFields geprüft und als ISO gespeichert.
    "warranty_until",
    // Hardwarealter (Paket rl-suche-bericht): Migration 073, wie warranty_until ein ISO-Datum als TEXT.
    "anschaffungsdatum",
  ],
  dateFields: ["warranty_until", "anschaffungsdatum"],
  // IP-Adresse(n) v4/v6 oder „DHCP", MAC-Adresse(n) normalisiert auf AA:BB:CC:DD:EE:FF.
  fieldTypes: [["ip_adresse", "ipList"], ["mac_adresse", "macList"]],
  encryptedField: "passwort",
  entityType: "general_device",
  entityLabel: "Gerät",
  nameField: "name",
  secret: true,
  intFields: ["location_id"],
  taggable: "general_device",
});

// All rack-elevation devices for one customer, across every one of their racks — used to populate
// the "Verknüpftes Rack-Gerät" dropdown on a general_devices entry, so a physical device
// documented in both places (the free-text inventory and the patch-panel elevation) can actually
// be linked instead of existing as two unrelated records.
app.get("/api/customers/:id/rack-devices", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.name, r.id AS rack_id, r.name AS rack_name
     FROM devices d JOIN racks r ON r.id = d.rack_id
     WHERE r.customer_id = $1 ORDER BY r.name, d.position_u`,
    [req.params.id]
  );
  res.json({ items: rows });
});

// Lightweight id/name list of a customer's general_devices (the free-text inventory, not the
// rack elevation) — used to populate the "Server/Gerät"-Dropdown on a user entry
// (it_users.linked_general_device_id) without fetching/decrypting every device's full row (which
// the plain GET /api/customers/:id/general-devices route above already does, for the record-list
// table itself).
app.get("/api/customers/:id/general-devices-list", async (req, res) => {
  const { rows } = await pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1 ORDER BY name`, [
    req.params.id,
  ]);
  res.json({ items: rows });
});

// --- Geräteansicht (Master-Detail) --------------------------------------------------------
//
// Zwei Endpunkte statt einem: die linke Liste braucht wenige Felder von VIELEN Geräten, die rechte
// Detailansicht viele Felder von EINEM. Beides in einer Abfrage zu liefern hieße, bei 3000 Geräten
// (Masterplan Kap. 161) jedes Mal alles mitzuschicken, damit eine Seitenleiste einen Punkt in der
// richtigen Farbe malen kann.

// Die Liste links. Bewusst schlank gehalten und ohne Passwortfelder — hier wird nur ausgewählt.
// Seitenweise (Kap. 161): Standard 100, höchstens 500, Suche serverseitig — bei 3000 Geräten darf
// die Liste nicht mehr komplett in den Browser wandern. Ohne Parameter verhält sie sich für
// kleine Kunden wie vorher (alles auf einer Seite).
app.get("/api/customers/:id/devices-overview", async (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const q = String(req.query.q || "").trim().slice(0, 100);
  // Ein Suchfeld für Name, IP, Typ, Betriebssystem, Standort, Seriennummer, MAC, Tags — und mit
  // rmm.view auch Agent-Hostname und zuletzt angemeldeter Benutzer (lib/device-search.js). Jede Zeile
  // sagt über match_reason, warum sie passt, wenn der Grund nicht in der Zeile steht.
  const { items, total } = await deviceSearchQueries.devicesOverview(pool, req.params.id, { q, limit, offset, rmm: hasPermission(req, "rmm.view") });
  res.json({ items, total, offset, limit });
});

// Ein Gerät mit allem, was die Detailansicht zeigt. Die Zugangsdaten hängen an der
// canViewSecrets-Berechtigung wie überall sonst auch (siehe getPermissions).
app.get("/api/general-devices/:id/detail", async (req, res) => {
  const perms = getPermissions(req);
  const { rows } = await pool.query(
    `SELECT gd.*, COALESCE(l.name, '') AS location_name, c.name AS customer_name
       FROM general_devices gd
       LEFT JOIN locations l ON l.id = gd.location_id
       JOIN customers c ON c.id = gd.customer_id
      WHERE gd.id = $1`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Gerät nicht gefunden" });
  // Das Passwort nur als has_secret — der Wert kommt über POST /api/general-devices/:id/reveal
  // (secret-routes.js, Recht + Verlaufseintrag je Abruf). Den Benutzernamen sieht weiterhin nur,
  // wer Passwörter sehen darf.
  const device = maskSecret(rows[0], "passwort");
  if (!perms.canViewSecrets) device.username = "";

  const [relations, tags, audit, metrics, suggestions, liveInventory] = await Promise.all([
    // Beide Richtungen (Auftrag Punkt 6): „versorgt" sind die selbst erfassten Beziehungen,
    // „hängt ab von" die, die auf dieses Gerät zeigen. Ohne die zweite Hälfte fehlte in der
    // Geräteansicht genau die Frage, die man stellt („was bricht weg, wenn das hier ausfällt").
    pool.query(
      `SELECT dr.id, dr.label, 'out' AS direction, dr.related_device_id, gd.name AS related_name, gd.geraetetyp AS related_type
         FROM device_relations dr JOIN general_devices gd ON gd.id = dr.related_device_id
        WHERE dr.general_device_id = $1
       UNION ALL
       SELECT dr.id, dr.label, 'in' AS direction, dr.general_device_id AS related_device_id, gd.name AS related_name, gd.geraetetyp AS related_type
         FROM device_relations dr JOIN general_devices gd ON gd.id = dr.general_device_id
        WHERE dr.related_device_id = $1
        ORDER BY direction, related_name`,
      [device.id]
    ),
    pool.query(
      // entity_type wie beim Speichern (RECORD_TYPES „general_device", setEntityTags) — bis
      // 2026-09-30 stand hier „general_devices", die Tags des Geräts kamen nie an.
      `SELECT t.id, t.name FROM tag_assignments ta JOIN tags t ON t.id = ta.tag_id
        WHERE ta.entity_type = 'general_device' AND ta.entity_id = $1 ORDER BY lower(t.name)`,
      [device.id]
    ),
    // Der Verlauf dieses einen Geräts. entity_name statt einer Fremdschlüsselbeziehung, weil das
    // Audit bewusst denormalisiert ist und einen Löschvorgang überleben soll (Kap. 113).
    // Geräteseite › Aktivitäten (2026-09-30): beide Schreibweisen des Datensatztyps (Bearbeiten
    // schreibt „general_device", das Anlegen aus einem Agenten „general_devices") und alles, was
    // Befehle, Agenten und Wartung mit device_id an dieses Gerät gehängt haben; 50 statt 15.
    pool.query(
      `SELECT action, detail, actor, created_at, entity_type FROM audit_log
        WHERE customer_id = $1
          AND ((entity_type IN ('general_device', 'general_devices') AND entity_name = $2) OR device_id = $3)
        ORDER BY created_at DESC LIMIT 50`,
      [device.customer_id, device.name, device.id]
    ),
    // Der jeweils neueste Messwert — mehr braucht die Geräteansicht nicht. Ein Verlauf über die
    // letzten Stunden kommt, wenn es etwas zu zeichnen gibt; jetzt wäre es eine leere Kurve.
    pool.query(
      `SELECT * FROM rmm_device_metrics WHERE general_device_id = $1 ORDER BY collected_at DESC LIMIT 1`,
      [device.id]
    ),
    // Offene Vorschläge des Agenten (Kap. 122) — das Panel "n erkannte Änderungen".
    pool.query(
      `SELECT s.*, COALESCE(a.hostname, '') AS agent_hostname
         FROM rmm_sync_suggestions s LEFT JOIN rmm_agents a ON a.id = s.agent_id
        WHERE s.general_device_id = $1 AND s.status = 'pending' ORDER BY s.detected_at DESC`,
      [device.id]
    ),
    // Live-Inventar (Kap. 56): das neueste Vollinventar des verknüpften Agenten als eigene,
    // schreibgeschützte Ebene. Bewusst nur server/collector — keine Benutzerlisten (Kap. 163),
    // die bleiben im Prüfpfad des Eingangskorbs.
    pool.query(
      `SELECT u.received_at, u.collector_version, u.payload->'server' AS server, u.payload->'collector' AS collector,
              jsonb_array_length(COALESCE(u.payload->'vms', '[]'::jsonb)) AS n_vms,
              jsonb_array_length(COALESCE(u.payload->'printers', '[]'::jsonb)) AS n_printers,
              jsonb_array_length(COALESCE(u.payload->'computers', '[]'::jsonb)) AS n_computers
         FROM rmm_inventory_uploads u JOIN rmm_agents a ON a.id = u.agent_id
        WHERE a.general_device_id = $1 ORDER BY u.received_at DESC LIMIT 1`,
      [device.id]
    ),
  ]);

  // Der verknüpfte Agent für den Gerätekopf (Kap. 120): Version, letzter Kontakt, Dienst-Modus.
  const agentRes = await pool.query(
    `SELECT id, hostname, customer_id, location_id, agent_version, status, service_mode, last_heartbeat_at, last_seen_at, heartbeat_state, clock_offset_seconds
       FROM rmm_agents WHERE general_device_id = $1 AND status <> 'revoked' ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
    [device.id]
  );
  const alertsRes = await pool.query(
    `SELECT id, title, detail, severity, status, opened_at, acknowledged_by FROM rmm_alerts
      WHERE general_device_id = $1 AND status IN ('open','acknowledged','suppressed') ORDER BY opened_at DESC`,
    [device.id]
  );
  // Verknüpfte Kundendokumente (2026-09-21) gleich mit: es sind ein bis drei Zeilen, und eine
  // zweite Anfrage aus dem Browser wäre eine zusätzliche Wartezeit für genau diese drei Zeilen.
  const documents = await documentsRoutes.documentsFor(pool, "general_device", device.id);
  // P1-5: agenttypische Uhrzeit-Abweichung des Agenten für die Geräteakte (lib/clock-skew.js).
  const lastMetrics = metrics.rows[0] || null;
  if (lastMetrics) lastMetrics.clock_skew_seconds = agentRes.rows[0] ? agentRes.rows[0].clock_offset_seconds ?? null : null;
  res.json({
    device,
    relations: relations.rows,
    tags: tags.rows,
    // `label`: deutsche Überschrift aus derselben Quelle wie der Feed der Aktivitäten (lib/rmm-overview-text.js).
    audit: audit.rows.map((r) => ({ ...r, label: overviewText.auditActionHeading(r.action) })),
    metrics: lastMetrics,
    suggestions: suggestions.rows,
    liveInventory: liveInventory.rows[0] || null,
    agent: agentRes.rows[0] || null,
    alerts: alertsRes.rows,
    documents,
    canViewSecrets: perms.canViewSecrets,
  });
});

// --- Doku-Vorschläge (Masterplan Kap. 54/55/122) -----------------------------------------------
//
// Was ein Agent meldet, wird hier NICHT geschrieben, sondern entschieden. Drei Antworten, wie in
// Kap. 54: übernehmen, ignorieren, oder für dieses Feld künftig automatisch übernehmen (dann legt
// die Agent-API beim nächsten Inventar selbst Hand an — nur für dieses Feld, nur an diesem Gerät).

app.get("/api/general-devices/:id/suggestions", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.*, COALESCE(a.hostname, '') AS agent_hostname
       FROM rmm_sync_suggestions s LEFT JOIN rmm_agents a ON a.id = s.agent_id
      WHERE s.general_device_id = $1 AND s.status = 'pending'
      ORDER BY s.detected_at DESC`,
    [req.params.id]
  );
  res.json({ items: rows });
});

app.post("/api/suggestions/:id/decide", async (req, res) => {
  // Befund 6: hier wird ein vom Agenten gemeldeter Wert in die Dokumentation übernommen — und
  // mit "accept_always" sogar ein stehender Kanal eröffnet, durch den künftig eine Maschine
  // unbeaufsichtigt in general_devices schreibt. Das ist genau dieselbe Vertrauensentscheidung
  // wie bei /api/agents/:id/link ("die Daten dieses Agenten gehören an dieses Gerät"), also
  // dasselbe Recht statt eines neuen.
  if (!requirePermission(req, res, "rmm.agent.link")) return;
  // Die globale Schreibsperre oben fängt doku-readonly bereits ab; hier nur noch die Sachprüfung.
  const decision = String(req.body?.decision || "");
  if (!["accept", "ignore", "accept_always"].includes(decision)) {
    return res.status(400).json({ error: "Ungültige Entscheidung." });
  }
  const actor = currentUser(req);
  const sRes = await pool.query(`SELECT * FROM rmm_sync_suggestions WHERE id = $1 AND status = 'pending'`, [req.params.id]);
  const sgt = sRes.rows[0];
  if (!sgt) return res.status(404).json({ error: "Vorschlag nicht gefunden oder bereits entschieden." });
  // Der Spaltenname steht in der Datenbank, wurde dort aber von der Agent-API aus der festen Liste
  // geschrieben. Trotzdem noch einmal prüfen, bevor er in den SQL-Text darf.
  if (!deviceMatch.IMPORT_FIELD_NAMES.includes(sgt.field_name)) return res.status(400).json({ error: "Unbekanntes Feld." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (decision !== "ignore") {
      await client.query(`UPDATE general_devices SET ${sgt.field_name} = $1 WHERE id = $2`, [
        syncSuggestions.valueToWrite(sgt), sgt.general_device_id,
      ]);
    }
    if (decision === "accept_always") {
      await client.query(
        `INSERT INTO rmm_sync_field_rules (customer_id, general_device_id, field_name, created_by)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [sgt.customer_id, sgt.general_device_id, sgt.field_name, actor]
      );
    }
    await client.query(
      `UPDATE rmm_sync_suggestions SET status = $1, reviewed_at = now(), reviewed_by = $2 WHERE id = $3`,
      [decision === "ignore" ? "ignored" : "accepted", actor, sgt.id]
    );
    const dev = await client.query(`SELECT name FROM general_devices WHERE id = $1`, [sgt.general_device_id]);
    await logAudit(client, {
      customerId: sgt.customer_id,
      entityType: "general_device",
      entityName: dev.rows[0]?.name || "",
      action: decision === "ignore" ? "suggestion-ignored" : "suggestion-accepted",
      deviceId: sgt.general_device_id,
      agentId: sgt.agent_id || undefined,
      detail: `${sgt.field_name}: „${sgt.documented_value}" → „${sgt.detected_value}"${
        decision === "accept_always" ? " (künftig automatisch)" : ""
      }`,
      actor,
    });
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  res.status(204).end();
});

// Feldregeln wieder entfernen können — sonst wäre "künftig automatisch" eine Einbahnstraße.
app.get("/api/customers/:id/sync-rules", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.*, COALESCE(g.name, '') AS device_name FROM rmm_sync_field_rules r
       LEFT JOIN general_devices g ON g.id = r.general_device_id
      WHERE r.customer_id = $1 ORDER BY g.name NULLS FIRST, r.field_name`,
    [req.params.id]
  );
  res.json({ items: rows });
});

app.delete("/api/sync-rules/:id", async (req, res) => {
  const { rows } = await pool.query(`DELETE FROM rmm_sync_field_rules WHERE id = $1 RETURNING customer_id, field_name, general_device_id`, [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "Regel nicht gefunden." });
  await logAudit(pool, {
    customerId: rows[0].customer_id, entityType: "rmm_sync_field_rules", entityName: rows[0].field_name,
    action: "deleted", deviceId: rows[0].general_device_id || undefined,
    detail: "Feldregel „künftig automatisch“ entfernt", actor: currentUser(req),
  });
  res.status(204).end();
});

app.get("/api/customers/:id/suggestions-count", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS pending FROM rmm_sync_suggestions WHERE customer_id = $1 AND status = 'pending'`,
    [req.params.id]
  );
  res.json(rows[0]);
});


// --- Agent-Download -------------------------------------------------------------------------
//
// Die Dateien werden nicht ins Image gebacken, sondern als Verzeichnis eingehängt (siehe
// docker-compose.yml). Sonst müsste doku bei jedem Collector-Build neu gebaut und neu gestartet
// werden — für zwei Dateien, die den Code von doku überhaupt nicht berühren.
const AGENT_DIST_DIR = process.env.AGENT_DIST_DIR || "/app/agent-dist";
const AGENT_FILES = {
  msi: { file: "EmhaCollector.msi", type: "application/x-msi" },
  exe: { file: "EmhaCollector.exe", type: "application/vnd.microsoft.portable-executable" },
};

function agentFileInfo(kind) {
  const entry = AGENT_FILES[kind];
  if (!entry) return null;
  const full = path.join(AGENT_DIST_DIR, entry.file);
  if (!fs.existsSync(full)) return null;
  const stat = fs.statSync(full);
  return { ...entry, full, size: stat.size, mtime: stat.mtime };
}

// Was die Oberfläche über die verfügbaren Dateien wissen muss, damit sie nicht einen Download
// anbietet, den es gar nicht gibt. Die Prüfsumme steht mit dabei: wer eine Installationsdatei auf
// Kundensysteme verteilt, will sie vergleichen können.
app.get("/api/agent/info", async (req, res) => {
  // AP-9: heute ohne praktische Wirkung (jeder Angemeldete hat rmm.view), aber die Stelle muss
  // existieren, BEVOR rmm.view je eingeschränkt wird — sonst bleibt genau hier eine Lücke, die
  // niemand mehr findet. Gilt für alle sechs mit „AP-9" markierten Leserouten in dieser Datei.
  if (!requirePermission(req, res, "rmm.view")) return;
  const out = {};
  for (const kind of Object.keys(AGENT_FILES)) {
    const info = agentFileInfo(kind);
    if (!info) continue;
    out[kind] = {
      size: info.size,
      built: info.mtime.toISOString(),
      sha256: nodeCrypto.createHash("sha256").update(fs.readFileSync(info.full)).digest("hex"),
    };
  }
  // Versionsnummer der bereitgestellten Fassung: build.sh legt sie als VERSION neben die Dateien.
  let version = "";
  try { version = fs.readFileSync(path.join(AGENT_DIST_DIR, "VERSION"), "utf8").trim().slice(0, 20); } catch { /* ältere Bereitstellung ohne Datei */ }
  res.json({ files: out, version, available: Object.keys(out).length > 0 });
});

// Die ROHE Datei, noch mit dem Platzhalter statt einem Token. Wird vom Installationsskript
// benutzt und ist absichtlich NICHT mehr in der Oberflaeche verlinkt: wer sie von Hand
// installiert, bekommt einen Collector, der sich nie melden kann — genau das ist am 2026-09-16
// passiert, weil zwei Knoepfe "MSI" hiessen und nur einer einen Token enthielt.
app.get("/api/agent/download/:kind", async (req, res) => {
  if (!requirePermission(req, res, "rmm.view")) return; // AP-9
  const info = agentFileInfo(req.params.kind);
  if (!info) return res.status(404).send("Diese Datei steht derzeit nicht bereit.");
  res.type(info.type);
  res.download(info.full, info.file);
});

// --- Enrollment-Token verwalten (Technikerseite) ---------------------------------------------
//
// Der Token bestimmt, welchem Kunden und Standort sich ein Gerät zuordnet. Ihn auszustellen ist
// damit eine Rechtevergabe und keine Kleinigkeit — deshalb admin-gebunden, und deshalb wird jede
// Ausstellung und jeder Widerruf auditiert.

// Liste und Ausstellen (Gültigkeit Pflicht, 1–90 Tage, Vorgabe 30): lib/enrollment-routes.js (Paket H1).
require("./lib/enrollment-routes").register(app, {
  pool, requirePermission, rateLimit, currentUser, logAudit, encryptField, fieldAad, agentApi, enrollGuard,
  packageAvailability: (row) => packageAvailability(row),
});

app.post("/api/enrollment-profiles/:id/revoke", async (req, res) => {
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const { rows } = await pool.query(
    `UPDATE rmm_enrollment_profiles SET enabled = false, revoked_at = now()
      WHERE id = $1 AND revoked_at IS NULL RETURNING customer_id, name`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden oder bereits widerrufen." });

  await logAudit(pool, {
    customerId: rows[0].customer_id,
    entityType: "rmm_enrollment_profiles",
    entityName: rows[0].name,
    action: "revoked",
    detail: "Enrollment-Token widerrufen — bereits registrierte Agenten bleiben davon unberührt",
    actor: currentUser(req),
  });
  res.status(204).end();
});

// Freigabe-Modus eines Profils umschalten (Tiefen-Audit A8, P0-5). Gilt für Agenten, die sich ab
// jetzt registrieren; wer schon wartet, bleibt in der Freigabeliste.
app.patch("/api/enrollment-profiles/:id", async (req, res) => {
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  if (typeof req.body?.autoApprove !== "boolean") return res.status(400).json({ error: "autoApprove (true/false) fehlt." });
  const { rows } = await pool.query(
    `UPDATE rmm_enrollment_profiles SET auto_approve = $2 WHERE id = $1 AND purpose <> 'recovery'
      RETURNING customer_id, name, auto_approve`, [Number(req.params.id) || 0, req.body.autoApprove]);
  if (!rows.length) return res.status(404).json({ error: "Nicht gefunden." });
  await logAudit(pool, {
    customerId: rows[0].customer_id, entityType: "rmm_enrollment_profiles", entityName: rows[0].name, action: "updated",
    detail: rows[0].auto_approve ? "Neue Agenten dieses Zugangs sind ab jetzt sofort aktiv (ohne Freigabe)" : "Neue Agenten dieses Zugangs warten ab jetzt auf Freigabe",
    actor: currentUser(req),
  });
  res.json({ autoApprove: rows[0].auto_approve });
});

// „Token geleakt" (Tiefen-Audit A8, P0-5, Szenario 6): Zugang sperren, die seit einem Zeitpunkt
// darüber registrierten Agenten zurück in die Freigabe-Quarantäne, ihre wartenden Befehle
// zurückziehen. Ohne confirm nur die Vorschau. Das Credential bleibt gültig — die echten Geräte
// melden weiter und lassen sich einzeln oder gesammelt wieder freigeben.
app.post("/api/enrollment-profiles/:id/leaked", async (req, res) => {
  if (!requirePermission(req, res, "rmm.agent.quarantine")) return;
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const profileId = Number(req.params.id);
  if (!Number.isInteger(profileId)) return res.status(404).json({ error: "Nicht gefunden." });
  const prof = (await pool.query(
    `SELECT p.id, p.name, p.customer_id, p.created_at, c.name AS customer_name
       FROM rmm_enrollment_profiles p JOIN customers c ON c.id = p.customer_id WHERE p.id = $1`, [profileId])).rows[0];
  if (!prof) return res.status(404).json({ error: "Nicht gefunden." });
  const since = req.body?.since ? new Date(req.body.since) : new Date(prof.created_at);
  if (Number.isNaN(since.getTime())) return res.status(400).json({ error: "Zeitpunkt „seit“ ist ungültig." });
  if (req.body?.confirm !== true) {
    const preview = await enrollGuard.quarantineLeaked(pool, profileId, { since, dryRun: true });
    return res.json({ preview: true, since: since.toISOString(), agents: preview.agents.length,
      hostnames: preview.agents.slice(0, 20).map((a) => a.hostname) });
  }
  const out = await enrollGuard.quarantineLeaked(pool, profileId, { since });
  const actor = currentUser(req);
  revokeRemoteForAgents(out.agents.map((a) => a.id), "quarantaene", actor);
  await logAudit(pool, {
    customerId: prof.customer_id, customerName: prof.customer_name, entityType: "rmm_enrollment_profiles", entityName: prof.name,
    action: "leaked", actor,
    detail: `Token als geleakt gemeldet: Zugang gesperrt, ${out.agents.length} seit ${since.toISOString()} registrierte Agenten zurück in die Freigabe, ${out.cancelledCommands} wartende Befehle zurückgezogen${out.runningCommands ? `; ${out.runningCommands} laufende Befehle laufen zu Ende (Abbrechen erst ab Agent 2.7)` : ""}`,
  });
  for (const a of out.agents) {
    await logAudit(pool, { customerId: a.customer_id, entityType: "rmm_agents", entityName: a.hostname, action: "quarantined",
      agentId: a.id, deviceId: a.general_device_id || undefined, actor,
      detail: `Token „${prof.name}" geleakt — wartet wieder auf Freigabe` });
  }
  res.json({ quarantined: out.agents.length, cancelledCommands: out.cancelledCommands, runningCommands: out.runningCommands });
});

// Agenten sperren (einzeln und Massenwiderruf je Registrierungsprofil) samt Bedenkzeit-Weiche:
// agent-revoke-routes.js.
require("./agent-revoke-routes").register(app, {
  pool, requirePermission, logAudit, currentUser,
  revokeRemoteForLock: (...a) => revokeRemoteForLock(...a), revokeRemoteForAgents: (...a) => revokeRemoteForAgents(...a),
});

// --- Agenten (Technikerseite) ----------------------------------------------------------------

app.get("/api/customers/:id/agents", async (req, res) => {
  if (!requirePermission(req, res, "rmm.view")) return; // AP-9
  const matrix = (await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`)).rows[0];
  const { rows } = await pool.query(
    `SELECT a.id, a.hostname, a.status, a.agent_version, a.enrolled_at, a.last_seen_at,
            a.last_heartbeat_at, a.heartbeat_state, a.service_mode, a.approval_pending_at,
            (SELECT count(*)::int FROM rmm_commands c WHERE c.agent_id = a.id AND c.status IN ('held','queued','delivered','running')) AS open_commands,
            a.general_device_id, a.machine_guid, a.smbios_uuid, a.serial,
            a.os, a.device_type, a.ip_address, a.mac_address,
            COALESCE(g.name, '') AS device_name,
            COALESCE(l.name, '') AS location_name,
            COALESCE(p.name, '') AS profile_name,
            a.link_conflict_device_id, COALESCE(cg.name, '') AS conflict_device_name
       FROM rmm_agents a
       LEFT JOIN general_devices g ON g.id = a.general_device_id
       LEFT JOIN general_devices cg ON cg.id = a.link_conflict_device_id AND a.general_device_id IS NULL
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN rmm_enrollment_profiles p ON p.id = a.profile_id
      WHERE a.customer_id = $1
      ORDER BY (a.general_device_id IS NULL) DESC, lower(a.hostname)`,
    [req.params.id]
  );
  // Befund 5: machine_guid/smbios_uuid/serial SIND die Geräteidentität. Wer sie kennt, kann sich
  // mit einem Enrollment-Token als genau dieses Gerät ausgeben (Befund 4) — sie an jeden
  // Angemeldeten auszuliefern war die halbe Miete für eine Übernahme. Sie bleiben deshalb denen
  // vorbehalten, die Agenten ohnehin Geräten zuordnen dürfen (rmm.agent.link, Admins inklusive).
  // Die Oberfläche zeigt diese drei Felder in der Agentenliste nirgends an — sie funktioniert
  // ohne sie unverändert weiter.
  const maySeeIdentity = hasPermission(req, "rmm.agent.link");
  for (const r of rows) {
    r.version_status = commandState.versionStatus(r.agent_version, matrix);
    // Was dieser Agent kann (Agent 2.7: Abbrechen laufender Befehle, Deinstallation per Befehl …).
    r.features = commandState.agentFeatures(r.agent_version);
    if (!maySeeIdentity) {
      delete r.machine_guid;
      delete r.smbios_uuid;
      delete r.serial;
    }
  }
  res.json({ items: rows, matrix });
});

// --- Wartende Wiederanmeldungen (Befund 4) ---------------------------------------------------
//
// Meldet sich eine Hardware-Identität erneut an, die gerade noch produktiv ist, tauscht die
// Agent-API das Credential NICHT mehr still aus, sondern legt die Anmeldung als "wartet auf
// Freigabe" ab (siehe agent-api.js und Migration 013). Hier wird sie sichtbar und entschieden.
//
// Ein Rechnertausch mit gleicher Hardware-Identität kommt vor — er soll also möglich bleiben,
// nur nicht unbemerkt passieren. Deshalb eine Freigabe und keine Ablehnung als Standard.
app.get("/api/customers/:id/agent-reenrollments", async (req, res) => {
  if (!requirePermission(req, res, "rmm.view")) return;
  const { rows } = await pool.query(
    `SELECT r.id, r.agent_id, r.hostname, r.os, r.device_type, r.ip_address, r.agent_version,
            r.requested_at, r.source_ip,
            a.hostname AS current_hostname, a.status AS agent_status, a.last_seen_at,
            a.general_device_id, COALESCE(g.name, '') AS device_name,
            COALESCE(l.name, '') AS location_name
       FROM rmm_agent_reenrollments r
       JOIN rmm_agents a ON a.id = r.agent_id
       LEFT JOIN general_devices g ON g.id = a.general_device_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE r.customer_id = $1 AND r.status = 'pending'
      ORDER BY r.requested_at DESC`,
    [req.params.id]
  );
  res.json({ items: rows });
});

app.post("/api/agent-reenrollments/:id/decide", async (req, res) => {
  // Dasselbe Recht wie /api/agents/:id/link: hier wird entschieden, welcher Rechner künftig als
  // dieser Agent gilt — die weitreichendere Fassung derselben Zuordnungsfrage.
  if (!requirePermission(req, res, "rmm.agent.link")) return;
  const decision = req.body?.decision === "approve" ? "approve" : req.body?.decision === "reject" ? "reject" : "";
  if (!decision) return res.status(400).json({ error: "Ungültige Entscheidung." });

  const reqRes = await pool.query(
    `SELECT * FROM rmm_agent_reenrollments WHERE id = $1 AND status = 'pending'`,
    [req.params.id]
  );
  const rr = reqRes.rows[0];
  if (!rr) return res.status(404).json({ error: "Anfrage nicht gefunden oder bereits entschieden." });
  const actor = currentUser(req);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (decision === "approve") {
      // Das bereits erzeugte Credential wandert jetzt — und erst jetzt — auf den Agenten. Der
      // anfragende Rechner hält es seit seiner Anmeldung und arbeitet ab hier von selbst weiter.
      //
      // Eine Quarantäne bleibt dabei bestehen: freigegeben wird die Wiederanmeldung, nicht das
      // Gerät. Sonst wäre dieser Knopf ein zweiter, unbeschrifteter Weg aus der Quarantäne.
      await client.query(
        `UPDATE rmm_agents
            SET credential_hash = $2, hostname = $3, machine_guid = $4, smbios_uuid = $5, serial = $6,
                agent_version = $7, os = $8, device_type = $9, ip_address = $10, mac_address = $11,
                profile_id = COALESCE($12, profile_id), location_id = COALESCE(location_id, $13),
                enrolled_at = now(),
                status = CASE WHEN status = 'quarantined' THEN 'quarantined' ELSE 'active' END
          WHERE id = $1`,
        [rr.agent_id, rr.credential_hash, rr.hostname, rr.machine_guid, rr.smbios_uuid, rr.serial,
         rr.agent_version, rr.os, rr.device_type, rr.ip_address, rr.mac_address,
         rr.profile_id, rr.location_id]
      );
      if (rr.profile_id) {
        await client.query(
          `UPDATE rmm_enrollment_profiles SET use_count = use_count + 1, last_used_at = now() WHERE id = $1`,
          [rr.profile_id]
        );
      }
    }
    await client.query(
      `UPDATE rmm_agent_reenrollments SET status = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
      [rr.id, decision === "approve" ? "approved" : "rejected", actor]
    );
    await logAudit(client, {
      customerId: rr.customer_id,
      entityType: "rmm_agents",
      entityName: rr.hostname,
      action: decision === "approve" ? "credential-rotated" : "reenroll-rejected",
      agentId: rr.agent_id,
      result: decision === "approve" ? "ok" : "denied",
      detail: decision === "approve"
        ? `Wiederanmeldung freigegeben — der Agent arbeitet ab jetzt mit dem neuen Credential (Herkunft ${rr.source_ip || "unbekannt"})`
        : `Wiederanmeldung abgelehnt — das bestehende Credential bleibt gültig (Herkunft ${rr.source_ip || "unbekannt"})`,
      actor,
    });
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  res.status(204).end();
});

// Einen meldenden Agenten einem dokumentierten Gerät zuordnen. Das ist die Handlung, die den Fall
// auflöst, in dem das automatische Matching nichts Starkes gefunden hat (Kap. 52) — bewusst ein
// Mensch und kein Automatismus, denn genau hier entscheidet sich, ob Messwerte am richtigen Gerät
// landen.
app.post("/api/agents/:id/link", async (req, res) => {
  if (!requirePermission(req, res, "rmm.agent.link")) return;
  const deviceId = req.body?.generalDeviceId ? Number(req.body.generalDeviceId) : null;

  const agentRes = await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id]);
  if (agentRes.rows.length === 0) return res.status(404).json({ error: "Agent nicht gefunden" });
  const agent = agentRes.rows[0];

  if (deviceId !== null) {
    // Das Gerät muss demselben Kunden gehören — sonst könnte eine Zuordnung die Messwerte eines
    // Kunden an die Dokumentation eines anderen hängen.
    const devRes = await pool.query(`SELECT id, name, customer_id FROM general_devices WHERE id = $1`, [deviceId]);
    if (devRes.rows.length === 0) return res.status(404).json({ error: "Gerät nicht gefunden" });
    if (devRes.rows[0].customer_id !== agent.customer_id) {
      return res.status(400).json({ error: "Gerät gehört zu einem anderen Kunden." });
    }

    // Ein aktiver Agent je Gerät (Tiefe-Audit A8, P0-4, UNIQUE-Index aus Migration 040). Hängt dort
    // schon ein anderer aktiver Agent, wird nicht still ein zweiter danebengelegt — sonst meldet
    // der alte „offline" und der neue „online", und der Offline-Alarm öffnet und schließt sich
    // jede Minute. Stattdessen 409 mit dem Angebot „ersetzen".
    if (agent.status === "active" || agent.status === "quarantined") {
      const other = (await pool.query(
        `SELECT id, hostname, status, last_seen_at, last_heartbeat_at, agent_version FROM rmm_agents
          WHERE general_device_id = $1 AND id <> $2 AND status IN ('active', 'quarantined')`,
        [deviceId, agent.id])).rows[0];
      if (other) {
        const replaceId = Number(req.body?.replaceAgentId);
        if (req.body?.replace !== true || replaceId !== other.id) {
          return res.status(409).json({
            error: `Am Gerät „${devRes.rows[0].name}" hängt schon der aktive Agent „${other.hostname}". Ersetzen nimmt ihn außer Betrieb.`,
            conflict: {
              deviceId, deviceName: devRes.rows[0].name,
              agent: { id: other.id, hostname: other.hostname, status: other.status, lastSeenAt: other.last_heartbeat_at || other.last_seen_at, version: other.agent_version },
            },
          });
        }
        // Ersetzen nimmt einen Agenten außer Betrieb — dasselbe Recht wie /api/rmm/agents/retire.
        if (!requirePermission(req, res, "rmm.agent.revoke")) return;
        return replaceAgentOnDevice(req, res, { agent, device: devRes.rows[0], old: other });
      }
    }

    // Beim Zuordnen wandert die Identität des Agenten in die Dokumentation — ab dann erkennt auch
    // der Import dieses Gerät wieder, nicht nur der Agent. Vorhandene Werte werden dabei nicht
    // überschrieben: steht dort schon eine Seriennummer, ist die von einem früheren Lauf und
    // gehört nicht stillschweigend ersetzt.
    await pool.query(
      `UPDATE general_devices
          SET machine_guid = CASE WHEN machine_guid = '' THEN $2 ELSE machine_guid END,
              smbios_uuid  = CASE WHEN smbios_uuid  = '' THEN $3 ELSE smbios_uuid  END,
              serial       = CASE WHEN serial       = '' THEN $4 ELSE serial       END,
              last_seen_at = COALESCE($5, last_seen_at),
              last_source  = 'Collector'
        WHERE id = $1`,
      [deviceId, agent.machine_guid, agent.smbios_uuid, agent.serial, agent.last_seen_at]
    );
  }

  try {
    // Die Konfliktmarke (Dublettenliste) ist mit jeder Entscheidung erledigt.
    await pool.query(
      `UPDATE rmm_agents SET general_device_id = $1, link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $2`,
      [deviceId, agent.id]);
  } catch (err) {
    // Wettlauf mit einer zweiten Zuordnung zwischen Prüfung und Schreiben: der Index hält.
    if (err.code === "23505" && err.constraint === "uq_agents_one_active_per_device") {
      return res.status(409).json({ error: "An diesem Gerät hängt inzwischen ein anderer aktiver Agent. Bitte neu laden." });
    }
    throw err;
  }

  await logAudit(pool, {
    customerId: agent.customer_id,
    entityType: "rmm_agents",
    entityName: agent.hostname,
    action: deviceId === null ? "unlinked" : "linked",
    detail: deviceId === null ? "Zuordnung zum Gerät aufgehoben" : "Agent einem Gerät zugeordnet",
    agentId: agent.id,
    deviceId: deviceId || agent.general_device_id || undefined,
    actor: currentUser(req),
  });
  res.status(204).end();
});

// Ersetzen (P0-4): der bisherige aktive Agent des Geräts wird außer Betrieb genommen wie über
// POST /api/rmm/agents/retire (Papierkorb, 30 Tage wiederherstellbar — dann in Quarantäne und ohne
// Gerät, falls dort inzwischen ein anderer hängt), der neue übernimmt Gerät und Identität. Die
// Identitätsfelder des Geräts kommen hier ausdrücklich vom NEUEN Agenten (neues Mainboard, neue
// SMBIOS-UUID) — das ist der Unterschied zum normalen Zuordnen, das nur leere Felder füllt.
// Alles in einer Transaktion: ein halber Tausch hinterließe ein Gerät ohne Agent oder mit zweien.
async function replaceAgentOnDevice(req, res, { agent, device, old }) {
  const actor = currentUser(req);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const retired = await client.query(
      `UPDATE rmm_agents SET status = 'revoked', revoked_at = now(), retired_at = now(), retired_by = $2
        WHERE id = $1 AND status IN ('active', 'quarantined') RETURNING id`, [old.id, actor]);
    if (!retired.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Der bisherige Agent hat sich inzwischen geändert. Bitte neu laden." });
    }
    await client.query(
      `UPDATE rmm_commands SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END, finished_at = now()
        WHERE agent_id = $1 AND status IN ('held', 'queued', 'delivered', 'running')`, [old.id]);
    await client.query(
      `UPDATE rmm_agent_credentials SET valid_until = now() WHERE agent_id = $1 AND (valid_until IS NULL OR valid_until > now())`, [old.id]);
    await client.query(
      `UPDATE general_devices
          SET machine_guid = CASE WHEN $2 <> '' THEN $2 ELSE machine_guid END,
              smbios_uuid  = CASE WHEN $3 <> '' THEN $3 ELSE smbios_uuid  END,
              serial       = CASE WHEN $4 <> '' THEN $4 ELSE serial       END,
              last_seen_at = COALESCE($5, last_seen_at),
              last_source  = 'Collector'
        WHERE id = $1`,
      [device.id, agent.machine_guid, agent.smbios_uuid, agent.serial, agent.last_seen_at]);
    await client.query(
      `UPDATE rmm_agents SET general_device_id = $1, link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $2`,
      [device.id, agent.id]);
    await logAudit(client, {
      customerId: agent.customer_id, entityType: "rmm_agents", entityName: old.hostname, action: "retired",
      agentId: old.id, deviceId: device.id, actor,
      detail: `Durch Agent „${agent.hostname}" ersetzt (Papierkorb, 30 Tage wiederherstellbar) — Credential ungültig, offene Befehle abgebrochen`,
    });
    await logAudit(client, {
      customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname, action: "linked",
      agentId: agent.id, deviceId: device.id, actor,
      detail: `Agent dem Gerät „${device.name}" zugeordnet und ersetzt „${old.hostname}"; Identitätsfelder des Geräts vom neuen Agenten übernommen`,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err.code === "23505" && err.constraint === "uq_agents_one_active_per_device") {
      return res.status(409).json({ error: "An diesem Gerät hängt inzwischen ein anderer aktiver Agent. Bitte neu laden." });
    }
    throw err;
  } finally {
    client.release();
  }
  res.status(204).end();
}

// Ein neues Gerät aus einem gemeldeten Agenten anlegen.
//
// Der Gegenpart zum Zuordnen: wenn das Gerät in der Dokumentation noch gar nicht existiert, soll
// man es nicht erst von Hand anlegen müssen, nur um den Agenten daranhängen zu können.
//
// Angelegt wird mit dem, was der Agent bei der Registrierung mitgeteilt hat — Name, Identität,
// Betriebssystem, Geräteart, IP und MAC. Alles Weitere füllt der erste Inventarlauf, der wie
// gehabt durch die Prüfstrecke geht. Passwörter, Standort-Freitext und Tags bleiben leer: das
// sind Angaben, die ein Mensch setzt (Kap. 54).
app.post("/api/agents/:id/create-device", async (req, res) => {
  // Befund 6: diese Route setzt am Ende dasselbe rmm_agents.general_device_id wie die
  // Schwesterroute /link — sie entscheidet also genauso darüber, an welches dokumentierte
  // Gerät die Messwerte eines Agenten gehen. Sie hing bisher nur an der globalen
  // Schreibsperre und war damit der offene Seiteneingang zu einem geprüften Recht.
  if (!requirePermission(req, res, "rmm.agent.link")) return;

  const agentRes = await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id]);
  if (agentRes.rows.length === 0) return res.status(404).json({ error: "Agent nicht gefunden" });
  const agent = agentRes.rows[0];
  if (agent.general_device_id) {
    return res.status(409).json({ error: "Dieser Agent ist bereits einem Gerät zugeordnet." });
  }

  // Bevor etwas angelegt wird: gibt es dieses Gerät vielleicht doch schon? Genau der Fall, den
  // die Identitätsfelder lösen sollen — ein zweites Mal anzulegen wäre der Duplikatfehler, nur
  // von Hand ausgelöst.
  const candidates = await pool.query(
    `SELECT id, name, mac_adresse, machine_guid, smbios_uuid, serial, ad_object_guid
       FROM general_devices WHERE customer_id = $1`,
    [agent.customer_id]
  );
  const hit = deviceMatch.matchExisting(
    {
      name: agent.hostname,
      mac_adresse: agent.mac_address,
      machine_guid: agent.machine_guid,
      smbios_uuid: agent.smbios_uuid,
      serial: agent.serial,
    },
    candidates.rows
  );
  if (hit && deviceMatch.IDENTITY_FIELDS.includes(hit.reason)) {
    return res.status(409).json({
      error: `Dieses Gerät gibt es schon: „${hit.row.name}". Bitte dorthin zuordnen statt neu anzulegen.`,
      existingDeviceId: hit.row.id,
    });
  }

  const actor = currentUser(req);
  const { rows } = await pool.query(
    `INSERT INTO general_devices
       (customer_id, location_id, name, geraetetyp, ip_adresse, mac_adresse, os,
        machine_guid, smbios_uuid, serial, last_seen_at, last_source, created_by, bemerkungen)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Collector',$12,$13)
     RETURNING id, name`,
    [
      agent.customer_id, agent.location_id, agent.hostname, agent.device_type,
      agent.ip_address, agent.mac_address, agent.os,
      agent.machine_guid, agent.smbios_uuid, agent.serial,
      agent.last_seen_at, actor,
      "Vom Agenten angelegt",
    ]
  );
  const device = rows[0];

  await pool.query(`UPDATE rmm_agents SET general_device_id = $1 WHERE id = $2`, [device.id, agent.id]);

  const customerName = await customerNameOf(agent.customer_id);
  await logAudit(pool, {
    customerId: agent.customer_id,
    customerName,
    entityType: "general_devices",
    entityName: device.name,
    action: "created",
    detail: "Aus einem gemeldeten Agenten angelegt",
    actor,
    deviceId: device.id,
    recordTable: "general_devices",
    recordId: device.id,
  });

  res.json({ id: device.id, name: device.name });
});


// --- Feature Flags (Kap. 154): flag-routes.js, registriert weiter unten ----------------------

// Mehrere Agenten auf einmal (Massen-Quarantäne, Profil widerrufen, Abmeldung durch den Agenten).
function revokeRemoteForAgents(ids, reason, actor = "system") {
  for (const id of [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]) {
    revokeRemoteForLock({ scope: "agent", id, level: "all", reason, actor }, { agentId: id, entityName: `Agent ${id}` });
  }
}

// Laufende Fernsteuerungs-Rechte entziehen, wenn ein Notaus umgelegt oder ein Agent in Quarantäne
// gestellt wird (lib/mesh-users.js revokeForLock). Im Hintergrund: MeshCentral darf den Notaus nie
// verzögern oder scheitern lassen; was MeshCentral nicht bestätigt, zieht der Aufräumlauf nach.
function revokeRemoteForLock(opts, auditBase) {
  if (!meshClient.configured() || !process.env.REMOTE_HOST) return;
  meshUsers.revokeForLock(pool, meshClient, opts).then((r) => {
    if (!r.requested && !r.reset) return null;
    return logAudit(pool, {
      ...auditBase, entityType: "rmm_remote_sessions", action: "remote-revoke", result: r.errors.length ? "error" : "ok", actor: opts.actor,
      detail: `Fernsteuerungs-Rechte entzogen (${opts.reason === "notaus" ? `Notaus ${opts.level === "all" ? "alles" : "Skripte und Automatik"}` : ({ gesperrt: "Agent gesperrt", vorfall: "Vorfall geöffnet", abgemeldet: "Agent abgemeldet", profil: "Registrierungsprofil widerrufen" }[opts.reason] || "Quarantäne")}): ${r.revoked} von ${r.requested} von MeshCentral bestätigt${r.reset ? `; offene Sitzungen auf ${r.reset} Gerät(en) werden getrennt` : ""}`,
    });
  }).catch((err) => console.error("Fernsteuerung entziehen:", err.message));
}



// --- Befehle an Agenten (Kap. 18/19, 103, 162) -----------------------------------------------
//
// Ein Befehl entsteht nur hier: mit SSO-Nutzer, geprüftem Recht je Typ, Parametern aus dem
// Katalog und einem Ablauf. Der Agent holt ihn sich beim nächsten Poll.

app.post("/api/agents/:id/commands", rateLimit.perUser(30, "commands", currentUser), async (req, res) => {
  const type = String(req.body?.type || "");
  const def = Object.prototype.hasOwnProperty.call(commandState.COMMAND_TYPES, type) ? commandState.COMMAND_TYPES[type] : null;
  if (!def) return res.status(400).json({ error: "Unbekannter Befehlstyp." });
  // Skripte laufen über ihre eigene Route (scripts-routes.js): nur dort werden Version, Hash und
  // geheime Parameter geprüft.
  if (def.dedicatedRoute) return res.status(400).json({ error: "Dieser Befehl hat eine eigene Oberfläche (Skriptbibliothek, Softwarekatalog, Dateien, Terminal, Fernsteuerung, Netzwerk) und lässt sich hier nicht direkt anlegen." });
  if (!requirePermission(req, res, def.permission)) return;
  const paramError = commandState.validateParams(type, req.body?.params);
  if (paramError) return res.status(400).json({ error: paramError });

  const agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [req.params.id])).rows[0];
  if (!agent) return res.status(404).json({ error: "Agent nicht gefunden" });
  if (agent.status !== "active") return res.status(409).json({ error: commandQueue.agentStatusSentence(agent) });
  if (!agent.service_mode && type !== "RUN_INVENTORY" && type !== "RUN_METRICS") {
    return res.status(409).json({ error: "Dieser Agent läuft nur als geplante Aufgabe — für diesen Befehl ist der Dienst-Modus nötig." });
  }
  if (def.minAgent && commandState.compareVersions(agent.agent_version || "0.0.0", def.minAgent) < 0) {
    return res.status(409).json({
      error: `Dieser Agent (Version ${agent.agent_version || "unbekannt"}) kennt „${def.label}" noch nicht — nötig ist ${def.minAgent} oder neuer.`,
    });
  }
  // Feature Flag (Kap. 154): der Neustart ist standardmäßig aus und wird je Kunde, Standort oder
  // Gerät freigeschaltet. Zusätzlich zum Recht — beides muss stimmen. Welcher Typ an welchem Flag
  // hängt, steht seit dem Agent-Ausbau im Katalog (def.flag), nicht mehr hier.
  const flagFor = def.flag;
  if (flagFor) {
    const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
    if (!(await featureFlags.isEnabled(pool, flagFor, ctx))) {
      await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
        action: "denied", detail: `${type}: Funktion ${flagFor} für dieses Gerät nicht freigeschaltet`, actor: currentUser(req), result: "denied" });
      return res.status(403).json({ error: featureFlags.offSentence(flagFor) });
    }
  }
  // Geräterichtlinie (Kap. 109/110): zweite, vom Nutzerrecht unabhängige Ebene. Skripte, Dateien,
  // Registry sind je Richtlinie aus, bis sie jemand für diesen Kunden/Standort/dieses Gerät
  // einschaltet. Der Agent prüft dasselbe noch einmal (CommandRunner.cs) — beide Seiten müssen
  // zustimmen.
  if (def.capability) {
    const eff = await policyStore.effectiveForAgent(pool, agent);
    const v = eff.values[def.capability];
    if (!policies.allows(eff.values, def.capability, def.capabilityLevel)) {
      await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
        action: "denied", detail: `${type}: Richtlinie ${def.capability}=${JSON.stringify(v)} (${eff.sources[def.capability]?.label || policies.DEFAULT_LABEL})`,
        actor: currentUser(req), result: "denied" });
      return res.status(403).json({
        error: `Die Richtlinie dieses Geräts erlaubt das nicht (${def.capability}, gesetzt durch: ${eff.sources[def.capability]?.label || policies.DEFAULT_LABEL}).`,
        policy: def.capability,
      });
    }
  }
  // Anlegen über dieselbe Stelle wie alle anderen Wege (command-queue.enqueue): Neustart-Bremse
  // unter Advisory-Lock, Ablauf nach Zeitlimit, Audit, Bedenkzeit (lib/rmm-hold.js) — eine
  // Implementierung statt zweier (Review Welle 3). Die Prüfungen oben bleiben für die
  // ausführlichen Meldungen und die „denied"-Einträge im Verlauf.
  const params = req.body?.params && typeof req.body.params === "object" ? req.body.params : {};
  // source 'api' nur über die öffentliche API (lib/rmm-api.js); Bedenkzeit gilt dort genauso.
  // Signierte Befehle (Paket H2): mit dem Signier-Kontext des Browsers (lib/signing.js contextFrom).
  const out = await commandQueue.enqueue(pool, { agent, type, params, createdBy: currentUser(req), logAudit, source: commandSource(req), signing: signing.contextFrom(req, currentUser) });
  if (out.error) return res.status(/Neustarts/.test(out.error) ? 429 : 409).json({ error: out.error });
  // Wartet auf die Signatur des Technikers: 202 mit Nutzlast; die Oberfläche (public/rmm-signing-ui.js)
  // signiert und schickt POST /api/commands/:id/signature — erst dann ist der Befehl zustellbar.
  if (out.awaitingSignature) return res.status(202).json(signing.awaitingResponse(out, { id: out.id, expiresAt: out.expiresAt }));
  if (out.held) {
    const { notice, ...held } = out;
    return res.status(202).json({ ...(await commandForClient(out.id)), ...held });
  }
  const signatureNotice = out.signatureNotice ? { signatureNotice: out.signatureNotice } : {};

  // wait (Sekunden, max 30): für die Werkzeuge der Geräteansicht. Der Techniker klickt „Dienste"
  // und will die Liste sehen, nicht eine Befehls-ID. Kommt in der Zeit nichts, liefert die Antwort
  // den aktuellen Zustand, und die Oberfläche fragt über GET /api/commands/:id weiter.
  const wait = Math.min(30, Math.max(0, parseInt(req.body?.wait, 10) || 0));
  if (wait > 0) {
    await commandBus.waitForCommand(out.id, wait * 1000);
    return res.json({ ...(await commandForClient(out.id)), ...signatureNotice });
  }
  res.json({ id: out.id, expiresAt: out.expiresAt, ...signatureNotice });
});


// Ein Befehl mit Ergebnis, so wie ihn die Oberfläche braucht.
async function commandForClient(id) {
  const { rows } = await pool.query(
    `SELECT c.id, c.agent_id, c.type, c.params, c.status, c.created_by, c.created_at, c.expires_at, c.delivered_at, c.finished_at,
            c.exit_code, c.output, c.result, h.hold_until,
            c.signature_required, c.signature_mode, c.signature_state, c.signature_kid, c.signed_by
       FROM rmm_commands c LEFT JOIN rmm_holds h ON h.command_id = c.id AND h.status = 'waiting' WHERE c.id = $1`,
    [id]
  );
  if (!rows[0]) return null;
  // Signatur (Paket H2): signiert von/Schlüssel und das Ergebnis des Geräts als Wort (ab „warnen").
  await signing.decorate(pool, rows);
  const { signature_required: _r, signature_mode: _m, signature_state: _s, signature_kid: _k, signed_by: _b, ...c } = rows[0];
  return { ...c, expiresAt: c.expires_at, held: c.status === "held", done: ["success", "failed", "warning", "expired", "cancelled"].includes(c.status) };
}

// Nachfragen, ob ein Befehl fertig ist (Oberfläche, nachdem `wait` abgelaufen war). Mit
// ?wait=N wartet auch diese Route bis zu N Sekunden auf das Ergebnis.
app.get("/api/commands/:id", async (req, res) => {
  if (!/^[0-9a-f-]{8,64}$/i.test(req.params.id)) return res.status(404).json({ error: "Befehl nicht gefunden." });
  if (!requirePermission(req, res, "rmm.view")) return;
  let c = await commandForClient(req.params.id);
  if (!c) return res.status(404).json({ error: "Befehl nicht gefunden." });
  // Das Ergebnis (Prozessliste mit Befehlszeilen, Ereignistexte, Skriptausgabe) sieht nur, wer den
  // Befehl auch hätte anlegen dürfen (Review 2026-09-23, Befund 3) — rmm.view hat jeder.
  const def = commandState.commandDef(c.type);
  if (def && !requirePermission(req, res, def.permission)) return;
  const wait = Math.min(30, Math.max(0, parseInt(req.query.wait, 10) || 0));
  if (!c.done && wait > 0) {
    await commandBus.waitForCommand(c.id, wait * 1000);
    c = await commandForClient(c.id);
  }
  res.json(c);
});

app.get("/api/agents/:id/commands", async (req, res) => {
  if (!requirePermission(req, res, "rmm.view")) return; // AP-9
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const agentRow = (await pool.query(`SELECT agent_version FROM rmm_agents WHERE id = $1`, [req.params.id])).rows[0];
  const { rows } = await pool.query(
    `SELECT c.id, c.type, c.params, c.status, c.created_by, c.created_at, c.expires_at, c.delivered_at, c.finished_at, c.exit_code, c.output,
            h.hold_until, c.signature_required, c.signature_mode, c.signature_state, c.signature_kid, c.signed_by
       FROM rmm_commands c LEFT JOIN rmm_holds h ON h.command_id = c.id AND h.status = 'waiting'
      WHERE c.agent_id = $1 ORDER BY c.created_at DESC LIMIT $2`,
    [req.params.id, limit]
  );
  // Signatur (Paket H2): signiert von/Schlüssel und das Ergebnis des Geräts als Wort (ab „warnen").
  await signing.decorate(pool, rows);
  // Ausgaben nur für Typen, die der Nutzer selbst anlegen dürfte (siehe GET /api/commands/:id).
  for (const r of rows) {
    const def = commandState.commandDef(r.type);
    if (def && !hasPermission(req, def.permission)) r.output = r.output ? "(Ausgabe nur mit dem Recht für diesen Befehl sichtbar)" : "";
    for (const k of ["signature_required", "signature_mode", "signature_state", "signature_kid", "signed_by"]) delete r[k];
  }
  res.json({ items: rows, types: commandState.publicCatalog(), features: commandState.agentFeatures(agentRow?.agent_version) });
});

// POST /api/commands/:id/cancel steht seit Agent 2.7 in agent-lifecycle.js: wartende Befehle wie
// bisher sofort, zugestellte und laufende über CANCEL_COMMAND an den Agenten.

// Kompatibilitätsmatrix (Kap. 153) — eine Zeile, vom Betreiber gepflegt.
app.get("/api/rmm/agent-versions", async (req, res) => {
  if (!requirePermission(req, res, "rmm.view")) return; // AP-9
  const { rows } = await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`);
  res.json(rows[0]);
});

app.put("/api/rmm/agent-versions", async (req, res) => {
  if (!requirePermission(req, res, "rmm.versions.edit")) return;
  const v = (x) => String(x || "").trim().slice(0, 20);
  const body = { current: v(req.body?.current_version), recommended: v(req.body?.recommended_version), minimum: v(req.body?.minimum_version) };
  for (const [k, val] of Object.entries(body)) {
    if (val && !/^\d+\.\d+\.\d+$/.test(val)) return res.status(400).json({ error: `Version ${k} muss wie 1.2.3 aussehen.` });
  }
  if (!body.minimum) return res.status(400).json({ error: "Mindestversion ist Pflicht." });
  const { rows } = await pool.query(
    `UPDATE rmm_agent_versions SET current_version = $1, recommended_version = $2, minimum_version = $3,
            updated_by = $4, updated_at = now() WHERE id = 1 RETURNING *`,
    [body.current, body.recommended, body.minimum, currentUser(req)]
  );
  await logAudit(pool, {
    entityType: "rmm_agent_versions", entityName: "Matrix", action: "updated",
    detail: `current=${body.current || "–"} recommended=${body.recommended || "–"} minimum=${body.minimum}`,
    actor: currentUser(req),
  });
  res.json(rows[0]);
});


// Quarantäne (Kap. 116): das Gerät meldet weiter (Heartbeat, Messwerte, Inventar), bekommt aber
// keine Befehle mehr. Für "das kommt mir komisch vor" — ohne gleich das Credential zu verbrennen.
app.post("/api/agents/:id/quarantine", async (req, res) => {
  if (!requirePermission(req, res, "rmm.agent.quarantine")) return;
  const on = req.body?.quarantined !== false;
  // P0-5: wartet der Agent auf Freigabe, ist „Quarantäne aufheben" die Freigabe — mit Verknüpfung
  // des vermuteten Geräts und Onboarding beim nächsten Heartbeat (lib/enroll-guard.js).
  if (!on) {
    const out = await enrollGuard.approveAgents(pool, [Number(req.params.id)], { actor: currentUser(req), logAudit });
    if (out.approved.length) return res.status(204).end();
  }
  const { rows } = await pool.query(
    `UPDATE rmm_agents SET status = $1
      WHERE id = $2 AND status IN ('active', 'quarantined') AND status <> $1
      RETURNING customer_id, hostname, general_device_id`,
    [on ? "quarantined" : "active", req.params.id]
  );
  if (rows.length === 0) return res.status(409).json({ error: "Agent nicht gefunden oder Zustand unverändert." });
  await logAudit(pool, {
    customerId: rows[0].customer_id, entityType: "rmm_agents", entityName: rows[0].hostname,
    action: on ? "quarantined" : "unquarantined", agentId: Number(req.params.id),
    deviceId: rows[0].general_device_id || undefined,
    detail: on ? "Agent in Quarantäne: meldet weiter, führt nichts mehr aus" : "Quarantäne aufgehoben",
    actor: currentUser(req),
  });
  if (on) {
    revokeRemoteForLock({ scope: "agent", id: Number(req.params.id), level: "all", reason: "quarantaene", actor: currentUser(req) },
      { customerId: rows[0].customer_id, agentId: Number(req.params.id), deviceId: rows[0].general_device_id || undefined, entityName: rows[0].hostname });
  }
  res.status(204).end();
});

// --- Eingegangenes Inventar ------------------------------------------------------------------

app.get("/api/customers/:id/inventory-uploads", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.source_host, u.collector_version, u.status, u.received_at,
            u.reviewed_at, u.reviewed_by, COALESCE(l.name, '') AS location_name,
            jsonb_array_length(COALESCE(u.payload->'users', '[]'::jsonb))     AS n_users,
            jsonb_array_length(COALESCE(u.payload->'computers', '[]'::jsonb)) AS n_computers,
            jsonb_array_length(COALESCE(u.payload->'vms', '[]'::jsonb))       AS n_vms,
            jsonb_array_length(COALESCE(u.payload->'printers', '[]'::jsonb))  AS n_printers
       FROM rmm_inventory_uploads u
       LEFT JOIN locations l ON l.id = u.location_id
      WHERE u.customer_id = $1 AND u.status = 'pending'
      ORDER BY u.received_at DESC
      LIMIT 50`,
    [req.params.id]
  );
  res.json({ items: rows });
});

// Dasselbe Review wie beim Hochladen einer Datei — nur dass die Daten schon dastehen.
app.post("/api/customers/:id/inventory-uploads/:uploadId/preview", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT payload FROM rmm_inventory_uploads WHERE id = $1 AND customer_id = $2`,
    [req.params.uploadId, req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Eingang nicht gefunden" });
  try {
    res.json(await buildWindowsImportPreview(req.params.id, Buffer.from(JSON.stringify(rows[0].payload), "utf8")));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/inventory-uploads/:id/status", async (req, res) => {
  // Befund 6, geprüft und bewusst NICHT verschärft: diese Route übernimmt nichts in die
  // Dokumentation. Sie hakt einen Eingang im Korb ab (geprüft/verworfen) — das eigentliche
  // Übernehmen läuft über die Import-Commit-Routen, die ihre eigenen Prüfungen haben. Ein
  // zusätzliches RMM-Recht würde hier nur den Arbeitsablauf eines normalen Doku-Schreibers
  // blockieren, ohne Daten zu schützen. Die globale Schreibsperre reicht.
  const status = req.body?.status === "discarded" ? "discarded" : "reviewed";
  const { rows } = await pool.query(
    `UPDATE rmm_inventory_uploads SET status = $1, reviewed_at = now(), reviewed_by = $2
      WHERE id = $3 AND status = 'pending' RETURNING customer_id, source_host`,
    [status, currentUser(req), req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden oder bereits bearbeitet." });
  await logAudit(pool, {
    customerId: rows[0].customer_id,
    entityType: "rmm_inventory_uploads",
    entityName: rows[0].source_host,
    action: status === "discarded" ? "discarded" : "reviewed",
    detail: status === "discarded" ? "Eingegangenes Inventar verworfen" : "Eingegangenes Inventar als geprüft markiert",
    actor: currentUser(req),
  });
  res.status(204).end();
});

// --- Installationsskript pro Kunde und Standort ----------------------------------------------
//
// Der Token allein hilft niemandem: man muss ihn abtippen oder kopieren, an die richtige Stelle
// einer Befehlszeile setzen und die MSI separat besorgen. Das Skript hier macht daraus eine
// Datei, die man auf den Zielrechner legt und als Administrator startet — Token ist drin,
// Installationspaket holt es sich selbst.

// Wie das Skript an die MSI kommt: über denselben Token. Er berechtigt ohnehin dazu, ein Gerät zu
// registrieren; ihm zusätzlich das Herunterladen des Installationspakets zu erlauben, gibt nichts
// preis, was er nicht schon könnte — und die Alternative wäre, den Download offen ins Netz zu
// stellen oder den Techniker die Datei von Hand mitschleppen zu lassen.
app.get("/api/agent/v1/installer/:kind", async (req, res) => {
  const header = req.get("authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return res.status(401).type("text/plain").send("Token fehlt.");

  const { rows } = await pool.query(
    `SELECT id, enabled, expires_at, revoked_at FROM rmm_enrollment_profiles WHERE token_hash = $1`,
    [agentApi.sha256(match[1])]
  );
  const profile = rows[0];
  const dead = !profile || !profile.enabled || profile.revoked_at
    || (profile.expires_at && new Date(profile.expires_at) < new Date());
  if (dead) return res.status(401).type("text/plain").send("Token ungültig, abgelaufen oder widerrufen.");

  // Bewusst NICHT use_count hochzählen: das Herunterladen ist keine Installation. Sonst wäre eine
  // Obergrenze von 5 nach fünf Downloadversuchen aufgebraucht, ohne dass ein Gerät dazugekommen ist.
  const info = agentFileInfo(req.params.kind);
  if (!info) return res.status(404).type("text/plain").send("Diese Datei steht derzeit nicht bereit.");
  res.type(info.type);
  res.download(info.full, info.file);
});

// Das Skript selbst. Braucht eine angemeldete Sitzung — es enthält den Token im Klartext.
// Ein Paket pro Standort: Installationsdatei UND Skript in einem ZIP. Einmal auf eine Freigabe
// legen, alle Rechner des Standorts installieren von dort. Das Skript darin erkennt die Datei
// neben sich und laedt nichts mehr nach.
//
// Genau dafuer gibt es das: ohne Paket zieht jeder einzelne Rechner dieselben 12 MB ueber die
// Internetleitung des Kunden — bei vierzig Arbeitsplaetzen vierzigmal dieselbe Datei.
// --- Installationsdatei je Standort ----------------------------------------------------------
//
// Der Weg, den ein Techniker tatsächlich geht: Standort aufmachen, eine Datei herunterladen,
// auf dem Rechner doppelklicken. Der Enrollment-Token ist dabei kein Thema, das jemand verwaltet
// — er wird beim ersten Download für diesen Standort angelegt und danach wiederverwendet.
//
// Vorher gab es hier zwei Knöpfe mit der Aufschrift "MSI": einen für die rohe Datei ohne Token
// und einen beim Token. Wer den falschen erwischte, installierte etwas, das sich nie melden
// konnte — und merkte es erst, wenn nichts ankam. Die rohe Datei ist deshalb aus der Oberfläche
// verschwunden.

// Seit 2026-09-28 (Agent 2.7.3): die MSI bleibt byteidentisch (signierbar, AP-1), der Token
// reist im DATEINAMEN mit („…_emha_<43 Zeichen>.msi"). Das Paket reicht seinen eigenen Pfad an
// die Einrichtung weiter, die den Token dort herausliest — Doppelklick genügt, kein Skript. Vorher
// wurde ein Platzhalter in den Bytes ersetzt; seit dessen Entfernung (AP-1) lieferte dieser Knopf
// nur noch einen Fehler 500. Der Token ist 30 Tage gültig und neue Agenten warten auf Freigabe.
function sendMsiWithToken(res, { customerName, locationName, token }) {
  const msi = agentFileInfo("msi");
  if (!msi) return res.status(503).json({ error: "Das Installationspaket steht auf dem Server gerade nicht bereit." });
  const base = `Agent-${slugForFile(customerName)}${locationName ? "-" + slugForFile(locationName) : ""}`;
  res.setHeader("Content-Type", "application/x-msi");
  res.setHeader("Content-Disposition", `attachment; filename="${base}_${token}.msi"`);
  res.setHeader("Content-Length", String(msi.size));
  fs.createReadStream(msi.full).pipe(res);
}

// Holt den gültigen Token dieses Standorts oder legt einen an. Genau ein aktiver Token je
// Standort: mehrere brächten nichts und machten die Widerrufsliste unübersichtlich.
// Ablauf für beiläufig angelegte Zugänge (Befund 3). Ein Standort-Token wird beim Download
// erzeugt und danach jahrelang weiterverwendet; ohne Ablauf bleibt es unbefristet gültig, und ein
// einmal aus einem Installationspaket abgeflossener Token bleibt es ebenso. 30 Tage reichen für
// jeden realen Rollout — läuft er länger, legt der nächste Download automatisch einen neuen an.
// Dieselbe Vorgabe wie das Formular (lib/enrollment-expiry.js, Paket H1).
const AUTO_TOKEN_DAYS = require("./lib/enrollment-expiry").DEFAULT_DAYS;

// Ein Profil taugt nur, wenn sein Token die Form hat, die agent-api beim Registrieren annimmt.
// Der Demo-Seed legte bis 2026-09-28 Tokens ohne "emha_" an; das neueste Profil eines Standorts
// wanderte so ins Installationspaket, und jedes damit installierte Gerät wurde still abgewiesen.
// Solche Profile werden übergangen — gibt es kein anderes, stellt der Aufrufer einen neuen aus.
const STALE_TOKEN_ERROR = "Dieser Token hat ein veraltetes Format und würde bei der Registrierung abgewiesen — bitte einen neuen ausstellen.";

const { packageAvailability: packageAvailabilityOf } = require("./package-availability");
const packageAvailability = (row) => packageAvailabilityOf(row, {
  decrypt: (r) => decryptField(r.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", r.customer_id)),
  isEnrollmentToken: (t) => agentApi.isEnrollmentToken(t),
});

function firstUsableProfile(rows) {
  for (const row of rows) {
    const token = decryptField(row.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", row.customer_id));
    if (agentApi.isEnrollmentToken(token)) return { row, token };
  }
  return null;
}

async function tokenForLocation(customerId, locationId, actor, mayManage) {
  // Befund 2: die Rechteprüfung stand früher NACH dem Frühausstieg für bereits vorhandene
  // Profile — sie griff also nur beim allerersten Aufruf je Standort und danach nie wieder.
  // Sie gehört vor beide Zweige: einen bestehenden Token auszulesen ist genauso eine
  // Rechtevergabe wie einen neuen auszustellen.
  //
  // Geprüft wird das Recht rmm.enrollment.manage und nicht mehr die Gruppe "admins" allein:
  // sonst käme ein rmm-admin, der über alle Geschwisterrouten Token ausstellen und widerrufen
  // darf, ausgerechnet hier nicht durch.
  if (!mayManage) {
    const err = new Error("Für Agent-Zugänge fehlt das Recht.");
    err.status = 403;
    throw err;
  }
  const { rows } = await pool.query(
    `SELECT * FROM rmm_enrollment_profiles
      WHERE customer_id = $1
        AND location_id IS NOT DISTINCT FROM $2
        AND enabled AND revoked_at IS NULL
        AND expires_at > now()
        AND token_enc <> ''
      ORDER BY created_at DESC`,
    [customerId, locationId]
  );
  const usable = firstUsableProfile(rows);
  if (usable) return usable.token;

  const token = agentApi.newToken();
  const name = locationId ? "Standort" : "Kundenweit";
  // max_uses bleibt offen: wie viele Rechner an einem Standort stehen, weiß der Server nicht, und
  // eine geratene Obergrenze würde mitten in einem Rollout stillschweigend das nächste Gerät
  // abweisen — ein Fehler, der wie ein Netzwerkproblem aussieht. Die Begrenzung übernimmt hier
  // der Ablauf; wer eine Zählgrenze braucht, stellt den Token über das Formular aus.
  const expiresAt = new Date(Date.now() + AUTO_TOKEN_DAYS * 86400000);
  // P0-5: auch dieser automatisch angelegte Zugang lässt neue Agenten auf Freigabe warten
  // (umschaltbar in der Agentenliste des Kunden). Bestehende Zugänge behalten ihre Einstellung.
  await pool.query(
    `INSERT INTO rmm_enrollment_profiles
       (customer_id, location_id, name, token_hash, token_enc, expires_at, created_by, auto_approve)
     VALUES ($1,$2,$3,$4,$5,$6,$7,false)`,
    [
      customerId, locationId, name,
      agentApi.sha256(token),
      encryptField(token, fieldAad("rmm_enrollment_profiles", "token_enc", customerId)),
      expiresAt, actor,
    ]
  );
  await logAudit(pool, {
    customerId,
    entityType: "rmm_enrollment_profiles",
    entityName: name,
    action: "created",
    detail: `Enrollment-Token beim Download angelegt, gültig bis ${expiresAt.toISOString().slice(0, 10)}`,
    actor,
  });
  return token;
}

async function serveAgentMsi(req, res, { customerId, locationId }) {
  // Befund 1: diese Datei trägt den Token im Klartext in sich. Sie auszuliefern ist dieselbe
  // Handlung wie den Token auszustellen — also dasselbe Recht.
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const custRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
  if (custRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const customerName = custRes.rows[0].name;

  let locationName = "";
  if (locationId) {
    const locRes = await pool.query(`SELECT name FROM locations WHERE id = $1 AND customer_id = $2`, [
      locationId, customerId,
    ]);
    if (locRes.rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
    locationName = locRes.rows[0].name;
  }

  let token;
  try {
    token = await tokenForLocation(customerId, locationId, currentUser(req), hasPermission(req, "rmm.enrollment.manage"));
  } catch (err) {
    console.error("Agent-MSI:", err.message);
    return res.status(err.status || 500).json({ error: err.message });
  }

  await logAudit(pool, {
    customerId,
    customerName,
    entityType: "rmm_enrollment_profiles",
    entityName: locationName || customerName,
    action: "msi_downloaded",
    detail: `Installationsdatei heruntergeladen für ${[customerName, locationName].filter(Boolean).join(" – ")}`,
    actor: currentUser(req),
  });

  return sendMsiWithToken(res, { customerName, locationName, token });
}

app.get("/api/locations/:id/agent-msi", async (req, res) => {
  const { rows } = await pool.query(`SELECT customer_id FROM locations WHERE id = $1`, [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
  return serveAgentMsi(req, res, { customerId: rows[0].customer_id, locationId: Number(req.params.id) });
});

app.get("/api/customers/:id/agent-msi", async (req, res) =>
  serveAgentMsi(req, res, { customerId: Number(req.params.id), locationId: null })
);

// Dieselbe Datei ueber einen bestimmten Token — fuer den Fall, dass jemand mehrere Zugaenge je
// Standort fuehren will (etwa einen befristeten fuer eine einmalige Aktion).
app.get("/api/enrollment-profiles/:id/msi", async (req, res) => {
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const { rows } = await pool.query(
    `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = $1`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Zugang nicht gefunden" });
  const p = rows[0];
  if (!p.token_enc) {
    return res.status(409).json({ error: "Fuer diesen Zugang laesst sich keine Datei mehr erzeugen — bitte neu anlegen." });
  }
  if (p.revoked_at || !p.enabled) return res.status(410).json({ error: "Dieser Zugang ist widerrufen." });

  const token = decryptField(p.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", p.customer_id));
  if (!agentApi.isEnrollmentToken(token)) return res.status(409).json({ error: STALE_TOKEN_ERROR });

  // Als einzige der drei Download-Routen schrieb diese bisher keinen Verlaufseintrag — eine
  // herausgegebene Installationsdatei mit eingesetztem Token war damit nirgends nachvollziehbar.
  await logAudit(pool, {
    customerId: p.customer_id,
    customerName: p.customer_name,
    entityType: "rmm_enrollment_profiles",
    entityName: p.name,
    action: "msi_downloaded",
    detail: `Installationsdatei heruntergeladen (${[p.customer_name, p.location_name].filter(Boolean).join(" – ")})`,
    actor: currentUser(req),
  });

  return sendMsiWithToken(res, { customerName: p.customer_name, locationName: p.location_name, token });
});

// Der Paket-Weg ist seit dem 2026-09-22 der STANDARDWEG (AP-1, Hinweis 5 des RMM-Agenten): die
// MSI im ZIP ist die unveränderte Datei, der Token reist im `Installieren.ps1` mit. Die
// token-gepatchte MSI (`/api/enrollment-profiles/:id/msi`, `/api/locations/:id/agent-msi`) bleibt
// als Zweitweg erreichbar, verliert aber nach dem nächsten `agent/build.sh` ihren Platzhalter und
// antwortet dann mit einem ehrlichen Fehler. Deshalb führen Standort- und Kundenknopf in der
// Oberfläche ab jetzt hierher.
app.get("/api/enrollment-profiles/:id/package", async (req, res) => {
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const { rows } = await pool.query(
    `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = $1`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Token nicht gefunden" });
  return sendAgentPackage(req, res, rows[0]);
});

// Paket für einen Standort (oder den Kunden ohne Standort), ohne dass jemand vorher von Hand einen
// Zugang ausstellen muss: `tokenForLocation` legt ihn beim ersten Download an oder verwendet den
// vorhandenen wieder — genau die Mechanik, die der MSI-Knopf bisher hatte.
async function servePackageForLocation(req, res, { customerId, locationId }) {
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const custRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [customerId]);
  if (custRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  if (locationId) {
    const locRes = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [locationId, customerId]);
    if (locRes.rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
  }
  try {
    await tokenForLocation(customerId, locationId, currentUser(req), hasPermission(req, "rmm.enrollment.manage"));
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
  const { rows } = await pool.query(
    `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.customer_id = $1 AND p.location_id IS NOT DISTINCT FROM $2
        AND p.enabled AND p.revoked_at IS NULL AND (p.expires_at IS NULL OR p.expires_at > now())
        AND p.token_enc <> ''
      ORDER BY p.created_at DESC`,
    [customerId, locationId]
  );
  const usable = firstUsableProfile(rows);
  if (!usable) return res.status(503).json({ error: "Es konnte kein Zugang für diesen Standort bereitgestellt werden." });
  return sendAgentPackage(req, res, usable.row);
}

app.get("/api/locations/:id/agent-paket", async (req, res) => {
  const { rows } = await pool.query(`SELECT customer_id FROM locations WHERE id = $1`, [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "Standort nicht gefunden" });
  return servePackageForLocation(req, res, { customerId: rows[0].customer_id, locationId: Number(req.params.id) });
});

app.get("/api/customers/:id/agent-paket", async (req, res) =>
  servePackageForLocation(req, res, { customerId: Number(req.params.id), locationId: null })
);

async function sendAgentPackage(req, res, p) {
  if (!p.token_enc) return res.status(409).json({ error: "Für diesen Token ist kein Paket verfügbar — bitte neu ausstellen." });
  if (p.revoked_at || !p.enabled) return res.status(410).json({ error: "Dieser Token ist widerrufen." });

  const msi = agentFileInfo("msi");
  if (!msi) return res.status(503).json({ error: "Das Installationspaket steht auf dem Server gerade nicht bereit." });

  const token = decryptField(p.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", p.customer_id));
  if (!agentApi.isEnrollmentToken(token)) return res.status(409).json({ error: STALE_TOKEN_ERROR });
  const label = [p.customer_name, p.location_name].filter(Boolean).join(" – ");
  const base = `EMHA-Collector-${slugForFile(p.customer_name)}${p.location_name ? "-" + slugForFile(p.location_name) : ""}`;

  await logAudit(pool, {
    customerId: p.customer_id,
    customerName: p.customer_name,
    entityType: "rmm_enrollment_profiles",
    entityName: p.name,
    action: "package_downloaded",
    detail: `Installationspaket heruntergeladen (${label})`,
    actor: currentUser(req),
  });

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${base}.zip"`);

  const archive = archiver("zip", { zlib: { level: 1 } });
  // Stufe 1 statt Standard: die MSI ist bereits komprimiert, staerkeres Packen kostet nur
  // Rechenzeit und bringt praktisch nichts.
  archive.on("error", (err) => {
    console.error("Paket konnte nicht erzeugt werden:", err);
    res.destroy();
  });
  archive.pipe(res);
  archive.file(msi.full, { name: "EmhaCollector.msi" });
  archive.append("\uFEFF" + installScript({ token, label, serverUrl: publicBaseUrl(req) }), { name: "Installieren.ps1" });
  archive.append(packageReadme({ label, base }), { name: "LIESMICH.txt" });
  archive.finalize();
}

function packageReadme({ label, base }) {
  return [
    `EMHA Collector — ${label}`,
    "",
    "Dieses Paket gehoert EINMAL auf eine Freigabe, die alle Rechner dieses Standorts",
    "erreichen. Jeder Rechner installiert dann von dort; nichts wird pro Geraet aus dem",
    "Internet geladen.",
    "",
    "Inhalt",
    "  EmhaCollector.msi   das Installationspaket (fuer alle Kunden identisch)",
    "  Installieren.ps1    dieses Standorts Token, startet die Installation",
    "",
    "Einzelner Rechner",
    "  Rechtsklick auf Installieren.ps1 -> Mit PowerShell ausfuehren (als Administrator).",
    "",
    "Verteilung per Gruppenrichtlinie",
    "  1. Ordner auf eine Freigabe legen, z. B. \\\\server\\software\\emha",
    "  2. Computerkonfiguration -> Richtlinien -> Windows-Einstellungen -> Skripts",
    "     -> Starten -> PowerShell-Skripts -> Hinzufuegen",
    "  3. Als Skript den UNC-Pfad zu Installieren.ps1 eintragen",
    "",
    "  Das Skript erkennt, dass der Collector schon installiert ist, und tut dann nichts.",
    "  Es darf also bei jedem Start laufen.",
    "",
    "Verteilung per Intune",
    "  Die MSI als Win32-App verpacken und als Installationsbefehl angeben:",
    "    msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=<Token aus Installieren.ps1>",
    "",
    "Der Token in Installieren.ps1 gilt nur fuer diesen Kunden und Standort und laesst sich",
    "in doku jederzeit widerrufen.",
    "",
  ].join("\r\n");
}

app.get("/api/enrollment-profiles/:id/script", async (req, res) => {
  if (!requirePermission(req, res, "rmm.enrollment.manage")) return;
  const { rows } = await pool.query(
    `SELECT p.*, c.name AS customer_name, COALESCE(l.name, '') AS location_name
       FROM rmm_enrollment_profiles p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = $1`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Token nicht gefunden" });
  const p = rows[0];

  if (!p.token_enc) {
    return res.status(409).json({
      error:
        "Für diesen Token ist kein Skript mehr verfügbar. Er wurde erzeugt, bevor das Skript eingeführt wurde — " +
        "bitte einen neuen Token ausstellen.",
    });
  }
  if (p.revoked_at || !p.enabled) return res.status(410).json({ error: "Dieser Token ist widerrufen." });

  const token = decryptField(p.token_enc, fieldAad("rmm_enrollment_profiles", "token_enc", p.customer_id));
  if (!agentApi.isEnrollmentToken(token)) return res.status(409).json({ error: STALE_TOKEN_ERROR });
  const label = [p.customer_name, p.location_name].filter(Boolean).join(" – ");

  await logAudit(pool, {
    customerId: p.customer_id,
    customerName: p.customer_name,
    entityType: "rmm_enrollment_profiles",
    entityName: p.name,
    action: "script_downloaded",
    detail: `Installationsskript heruntergeladen (${label})`,
    actor: currentUser(req),
  });

  const filename = `EMHA-Collector-${slugForFile(p.customer_name)}${
    p.location_name ? "-" + slugForFile(p.location_name) : ""
  }.ps1`;

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  // BOM voran: Windows PowerShell 5.1 liest eine Skriptdatei ohne BOM als ANSI, und dann werden
  // aus den Umlauten in den Meldungen Kraut und Rüben. PowerShell 7 ist das egal, 5.1 ist auf
  // Server 2016/2019 aber noch die Vorgabe.
  res.send("﻿" + installScript({ token, label, serverUrl: publicBaseUrl(req) }));
});

function slugForFile(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ä/gi, "ae").replace(/ö/gi, "oe").replace(/ü/gi, "ue").replace(/ß/g, "ss")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}

// Absichtlich ein lesbares Skript und kein undurchsichtiger Einzeiler: wer es auf einem
// Kundenserver als Administrator startet, soll vorher sehen können, was es tut.
function installScript({ token, label, serverUrl }) {
  return `# EMHA Collector — Installation
# ${label}
#
# Als Administrator ausfuehren. Das Skript laedt das Installationspaket, installiert es still
# und richtet die geplanten Aufgaben ein. Danach meldet sich der Rechner alle fuenf Minuten.
#
# Erzeugt von ${serverUrl} — der Token unten gilt nur fuer diesen Kunden und Standort.

$ErrorActionPreference = 'Stop'

$Server = '${serverUrl}'
$Token  = '${token}'

if (-not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
        ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error 'Bitte als Administrator ausfuehren (Rechtsklick auf PowerShell, "Als Administrator ausfuehren").'
    exit 1
}

# Schon eingerichtet? Dann nichts tun. Damit darf dieses Skript als Startskript in einer
# Gruppenrichtlinie bei JEDEM Rechnerstart laufen, ohne jedes Mal neu zu installieren und dabei
# einen weiteren Zaehler am Enrollment-Token zu verbrauchen.
$emhaData = Join-Path (Join-Path $env:ProgramData 'EMHA') 'Collector'
$credential = Join-Path $emhaData 'credential.bin'
if (Test-Path $credential) {
    Write-Host 'Der Collector ist auf diesem Rechner bereits eingerichtet — nichts zu tun.'
    exit 0
}

# Liegt das Installationspaket neben diesem Skript, wird genau das benutzt. Das ist der
# Normalfall bei der Verteilung: EINE Kopie auf einer Freigabe, von der alle Rechner des
# Standorts installieren. Nur wenn keine daneben liegt, wird sie einzeln geholt — sonst zoege
# jeder Rechner dieselben 12 MB ueber die Internetleitung des Kunden.
$local = Join-Path $PSScriptRoot 'EmhaCollector.msi'
$downloaded = $false

if (Test-Path $local) {
    $msi = $local
    Write-Host "Verwende $local"
} else {
    $msi = Join-Path $env:TEMP 'EmhaCollector.msi'
    $downloaded = $true
    Write-Host 'Kein Installationspaket daneben gefunden — lade es einzeln ...'
    try {
        # Der Token dient hier nur als Berechtigung zum Herunterladen; installiert wird er weiter unten.
        Invoke-WebRequest -Uri "$Server/api/agent/v1/installer/msi" \`
            -Headers @{ Authorization = "Bearer $Token" } \`
            -OutFile $msi -UseBasicParsing
    } catch {
        Write-Error "Download fehlgeschlagen: $($_.Exception.Message)"
        Write-Host  'Moegliche Ursachen: kein Internetzugang, oder der Token ist abgelaufen bzw. widerrufen.'
        exit 2
    }
}

Write-Host 'Installiere ...'
$p = Start-Process msiexec.exe -ArgumentList @(
    '/i', "\`"$msi\`"", '/qn', '/norestart',
    "ENROLLMENT_TOKEN=$Token",
    "SERVER_URL=$Server"
) -Wait -PassThru

if ($downloaded) { Remove-Item $msi -ErrorAction SilentlyContinue }

# 3010 heisst "erfolgreich, Neustart empfohlen" — kein Fehler.
if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {
    Write-Error "Installation fehlgeschlagen (Code $($p.ExitCode))."
    exit $p.ExitCode
}

$exePath = Join-Path (Join-Path $env:ProgramFiles 'EMHA') 'Collector'
$exe = Join-Path $exePath 'EmhaCollector.exe'

# War dieselbe Version schon installiert (etwa nach einem Versuch mit abgelaufenem Token), laeuft
# msiexec nur als Wartung durch und die Einrichtung startet nicht. Dann hier nachholen.
if (-not (Test-Path $credential) -and (Test-Path $exe)) {
    Write-Host 'Paket war schon installiert — richte die Registrierung ein ...'
    & $exe --setup --enroll $Token --server $Server --quiet
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Registrierung fehlgeschlagen (Code $LASTEXITCODE) — Protokoll: $(Join-Path $emhaData 'collector.log')"
        exit 3
    }
}

Write-Host ''
Write-Host 'Fertig. Status:'
& $exe --status
Write-Host ''
Write-Host 'Der Rechner sollte jetzt in doku unter diesem Standort auftauchen.'
`;
}

// --- Grundschutz (Paket G2, lib/compliance-store.js) -------------------------------------------
// Abgleich der Soll-Vorgaben: täglich ab 05:45 Berlin (nach dem Gesundheitsscore, der die Abweichungen
// als Abzug liest) und einmal beim Start; nach jedem Inventar und jeder Programmliste gebündelt für das
// Gerät; nach jeder Änderung der Vorgaben im Hintergrund (je Kunde, bei Global/Geräterolle für alle).
const complianceStore = require("./lib/compliance-store");
const grundschutzJob = complianceStore.createDailyJob({ pool });
const grundschutzQueue = complianceStore.createAgentQueue({ pool });
const grundschutzRecheck = complianceStore.createRecheck({ pool });
function runGrundschutz() {
  return grundschutzJob.tick()
    .then((r) => { if (r && r.ran && r.raised) console.log(`Grundschutz: ${r.raised} neue Abweichung(en) mit Schwere hoch gemeldet`); })
    .catch((err) => console.error("Grundschutz-Abgleich fehlgeschlagen:", err.message));
}
setInterval(runGrundschutz, 10 * 60 * 1000).unref();

// --- Die Agent-API selbst --------------------------------------------------------------------
// Eigene Datei, weil die Sicherheitsgrenze auch im Quelltext eine sein soll.
const agentChannels = agentApi.register(app, {
  pool, express, deviceMatch, logAudit, syncSuggestions, commandState, metrics, agentFileInfo,
  onAgentLocked: (ids, reason) => revokeRemoteForAgents(ids, reason),
  onInventory: (agent) => grundschutzQueue.push(agent.id),
});
rmmRoutes.register(app, { pool, requirePermission, logAudit, currentUser, isAdminReq, hasPermission });
require("./policy-routes").register(app, {
  pool, requirePermission, logAudit, currentUser,
  onRulesChanged: ({ scope, customerId }) => grundschutzRecheck.request(scope === "global" || scope === "role" ? {} : { customerId }),
  onPolicyChanged: (actor) => {
    if (!meshClient.configured() || !process.env.REMOTE_HOST) return;
    const remote = require("./remote-routes");
    remote.revokeByPolicy(pool, meshClient, meshUsers, { actor })
      .then((r) => r.requested && console.log(`Fernsteuerung: ${r.requested} Rechte nach Richtlinienänderung entzogen`))
      .catch((err) => console.error("Fernsteuerung (Richtlinie):", err.message));
    // „ohne Rückfrage“ ↔ „mit Zustimmung“: Geräte in MeshCentral gleich in die passende Gruppe.
    if (remote.configured()) {
      remote.syncGroups(pool, meshClient, meshUsers, { logAudit, actor })
        .then((r) => {
          if (r.moved) console.log(`Fernsteuerung: ${r.moved} Geräte nach Richtlinienänderung in eine andere Gruppe verschoben`);
          if (r.errors.length) console.error(`Fernsteuerung (Gruppen): ${r.errors.length} Fehler, nächster Versuch im Aufräumlauf — ${r.errors[0]}`);
        })
        .catch((err) => console.error("Fernsteuerung (Gruppen):", err.message));
    }
  },
});
require("./scripts-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, express, commandSource });
require("./script-library-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
require("./jobs-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
// Automatik „Ereignis → Bedingung → Aktionen“ (Paket P5, Migration 075): Routen, Engine an den
// Ereignissen von doku (lib/doku-events.js, in-process), Minutentakt unten.
require("./automation-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
const automationEngine = require("./lib/automation-engine");
automationEngine.configure({
  pool, logAudit, groupMembers: rmmMonitor.groupMembers,
  baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
});
automationEngine.attach();
// Bedenkzeit für riskante RMM-Aktionen (Härtung Welle 3, lib/rmm-hold.js): Routen, Abhängigkeiten
// und unten der Takt, der fällige Anträge freigibt.
require("./hold-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
// Die Aktionen nach Ablauf registrieren die Module selbst (agent-revoke-routes.js, rmm-routes.js,
// reboot-requests.js — rmmHold.registerAction).
rmmHold.configure({
  logAudit, pool,
  baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
});
require("./patch-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, commandSource });
// Reiter Patching · Software · Aktivitäten und Karte „Ausgeführte Aktionen“ (lesend, Paket D).
require("./rmm-overview-routes").register(app, { pool, requirePermission });
// RMM › Abgleich (Paket P6): unverknüpfte Agenten, verwaiste Geräte, Konflikte (rmm-reconcile-routes.js).
require("./rmm-reconcile-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
// Betriebszustand und Gerätegesundheit für RMM-Dashboard und Kunden-Überblick (Paket C).
require("./lib/rmm-health-routes").register(app, { pool, requirePermission });
// Gesundheitsscore je Gerät und Kunde (Paket D1): Geräteseite, Kundenakte, Lagebild.
require("./lib/health-score-routes").register(app, { pool, requirePermission });
require("./flag-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, revokeRemoteForLock });
const incidentRoutes = require("./incident-routes").register(app, {
  pool, requirePermission, hasPermission, logAudit, currentUser,
  revokeRemote: (deviceId, actor) => revokeRemoteForLock({ scope: "device", id: deviceId, level: "all", reason: "vorfall", actor }, { deviceId, entityName: `Gerät ${deviceId}` }),
});
require("./terminal-routes").register(app, { pool, express, requirePermission, logAudit, currentUser, requireAgent: agentChannels.requireAgent });
// Signierte RMM-Befehle (Paket H2): Signierschlüssel, Vertrauensliste, Signaturen (signing-routes.js).
signing.configure({ domain: DOMAIN, brandName: BRAND_NAME, baseUrl: process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}` });
require("./signing-routes").register(app, {
  pool, requirePermission, logAudit, currentUser, isAdminReq, headerUtf8,
  commandForClient: (id) => commandForClient(id), waitForCommand: (id, ms) => commandBus.waitForCommand(id, ms),
});
// Unsignierte Befehle nach 5 Minuten verwerfen, Sperrprotokoll der Automatik nach 30 Tagen leeren.
setInterval(async () => {
  try {
    const n = await signing.expireAwaiting(pool, { logAudit });
    if (n) console.log(`Signierte Befehle: ${n} nicht signierte Befehle verworfen`);
  } catch (err) {
    console.error("Signierte Befehle (Aufräumen):", err.message);
  }
}, 60 * 1000).unref();
const fileTransfers = require("./files-routes").register(app, {
  pool, express, requirePermission, hasPermission, logAudit, currentUser, requireAgent: agentChannels.requireAgent, uploadDir: UPLOAD_DIR,
});
// Fernsteuerung mit eigenem MeshCentral-Benutzer je Techniker (Paket rmm-p1-offboarding): EIN
// Steuerkanal-Client für Sitzungsstart, Offboarding und den Aufräumlauf unten.
const meshClient = require("./lib/mesh-control").createClient();
const meshUsers = require("./lib/mesh-users");
// Offene Sitzungen trennen, wenn Rechte mit endSessions entzogen werden (Notaus, Quarantäne,
// Rechte entziehen, Offboarding, verschärfte Richtlinie): REMOTE_RESET an den EMHA-Agenten.
meshUsers.onSessionReset((db, agentIds, ctx) =>
  require("./remote-routes").resetSessions(db, agentIds, { ...ctx, logAudit }).then((r) => r.commandIds.length));
require("./remote-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, headerUtf8, isAdminReq, mesh: meshClient, meshUsers });
// Schnellaktionen am Gerät (lib/quick-actions.js): was von den häufigen Befehlen gerade wirklich geht.
require("./lib/quick-actions").register(app, {
  pool, requirePermission, hasPermission, commandQueue, policyStore, policies, remoteRoutes: require("./remote-routes"),
});
// Scan-Seite (Paket P11): Token vom Geräte-Etikett (QR → go /d/<token> → #/scan/<token>) → Gerät.
require("./lib/scan-routes").register(app, { pool, hasPermission, rateLimit, currentUser });
// Beim Start (nach den Migrationen, siehe app.listen unten) und dann alle 5 Minuten: abgelaufene
// Fernsteuerungs-Rechte zurücknehmen, Unbestätigtes in MeshCentral nachziehen, MeshCentral-Konten
// deaktivierter Authentik-Nutzer und lange unbenutzte löschen (lib/mesh-users.js; Advisory-Lock
// gegen doppelte Läufe). Ohne eingerichtete Fernsteuerung läuft nichts.
async function runMeshCleanup() {
  if (!meshClient.configured() || !process.env.REMOTE_HOST) return;
  try {
    const directory = await require("./lib/settings-users").fetchUsers();
    const r = await meshUsers.cleanup(pool, meshClient, { directory, logAudit });
    // Review (S5): Rechte, die die heutige Richtlinie bzw. der Agent-Status nicht mehr erlauben.
    const p = await require("./remote-routes").revokeByPolicy(pool, meshClient, meshUsers, { actor: "Aufräumlauf" });
    if (p.requested) console.log(`Fernsteuerung: ${p.requested} Rechte entzogen (Richtlinie/Agent-Status)`);
    if (r.expired || r.retried || r.deleted.length) console.log(`Fernsteuerung: ${r.expired} Rechte abgelaufen, ${r.retried} nachgezogen, ${r.deleted.length} MeshCentral-Konten gelöscht`);
    // Paket H1: je Gerät mit Grund (ohne Geheimnisse); Paare ohne Knoten in MeshCentral nicht mehr alle
    // 5 Minuten, sondern einmal am Tag (lib/mesh-users.js) — sie stehen in der Aufmerksamkeit
    // „n Geräte nicht abgleichbar“.
    if (r.errors.length) console.error(`Fernsteuerung: ${r.errors.length} Abgleich-Fehler, nächster Versuch in 5 Minuten — ${r.errors.slice(0, 3).join("; ")}${r.errors.length > 3 ? " …" : ""}`);
    if (r.missing.length) console.warn(`Fernsteuerung: ${r.missing.length} Gerät(e) ohne Knoten in MeshCentral — ${r.missing.slice(0, 3).join("; ")}${r.missing.length > 3 ? " …" : ""}; nächster Versuch in ${meshUsers.MISSING_RETRY_HOURS} h`);
    if (r.closed.length) console.log(`Fernsteuerung: ${r.closed.length} Recht(e) ohne Knoten seit ${meshUsers.MISSING_CLOSE_DAYS} Tagen als entzogen abgeschlossen — ${r.closed.slice(0, 3).join("; ")}`);
  } catch (err) {
    console.error("Fernsteuerung aufräumen:", err.message);
  }
  // Gerätegruppe (mit/ohne Rückfrage) gegen die heutige Richtlinie, auch was beim Speichern scheiterte.
  try {
    const remote = require("./remote-routes");
    if (!remote.configured()) return;
    const g = await remote.syncGroups(pool, meshClient, meshUsers, { logAudit, actor: "Aufräumlauf" });
    if (g.moved) console.log(`Fernsteuerung: ${g.moved} Geräte in die von der Richtlinie verlangte Gruppe verschoben`);
    if (g.errors.length) console.error(`Fernsteuerung (Gruppen): ${g.errors.length} Fehler, nächster Versuch in 5 Minuten — ${g.errors[0]}`);
  } catch (err) {
    console.error("Fernsteuerung (Gruppen):", err.message);
  }
}
setInterval(runMeshCleanup, 5 * 60 * 1000).unref();
// Offboarding-Automatik (S1-Audit S6/N14): stündlich Jobs mit Zeitplan ausschalten, deren Besitzer
// in Authentik deaktiviert ist (lib/job-owner-guard.js). Ohne Verzeichnis (settings nicht
// erreichbar) passiert nichts.
async function runJobOwnerGuard() {
  try {
    const directory = await require("./lib/settings-users").fetchUsers();
    const r = await require("./lib/job-owner-guard").pauseJobsOfInactiveOwners(pool, directory, { logAudit });
    if (r.paused.length) console.log(`Offboarding-Abgleich: ${r.paused.length} Job(s) ausgeschaltet (Besitzer deaktiviert)`);
  } catch (err) {
    console.error("Offboarding-Abgleich:", err.message);
  }
}
setInterval(runJobOwnerGuard, 60 * 60 * 1000).unref();
// Agent 2.7: Befehl abbrechen (auch laufend) und Agent deinstallieren.
require("./agent-lifecycle").register(app, { pool, requirePermission, logAudit, currentUser });
require("./software-routes").register(app, { pool, requirePermission, logAudit, currentUser });
// Software-Updates (Drittanbieter, WinGet) als Richtlinie (Welle 1, 2026-09-30): Übersicht je
// Kunde, Freigaben, „Jetzt suchen". Takt unten neben Windows Update.
require("./swupdate-routes").register(app, { pool, requirePermission, logAudit, currentUser });
// Backup-Überwachung als Integration (Welle 2, 2026-09-30): Kunde › RMM › Datensicherung,
// Geräteansicht, Lagebild-Kachel. Takt unten neben den Software-Updates.
require("./backup-routes").register(app, { pool, requirePermission, logAudit, currentUser });
// Virenschutz-Überwachung (Welle 4, 2026-09-30): Kunde › RMM › Virenschutz, Geräteansicht,
// Lagebild-Kachel, Defender-Schnellscan. Takt unten neben der Datensicherung.
require("./av-routes").register(app, { pool, requirePermission, logAudit, currentUser });
require("./network-routes").register(app, { pool, requirePermission, logAudit, currentUser, commandSource });
// RMM-Verwaltung (Portal 2026-09-28): Stand aller Einstellungsbereiche für die Kacheln.
require("./rmm-admin-routes").register(app, { pool, requirePermission });
require("./rmm-report").register(app, { pool, requirePermission, logAudit, currentUser });
require("./notification-routes").register(app, { pool, requirePermission, logAudit, currentUser });
require("./customer-groups-routes").register(app, { pool });
// Agent 2.6: Proben/SNMP/Hilfe/Geheimnisse vom Agenten, Neustart-Rückfragen, Softwarebestand, Schlüssel, SNMP
require("./agent-extras").register(app, { pool, express, requireAgent: agentChannels.requireAgent, logAudit });
// Alarm → Ticket (Paket alarm-ticket): Knopf am Alarm, Auto-Regel je Check (lib/alert-tickets.js).
require("./lib/alert-tickets").register(app, { pool, requirePermission, logAudit, currentUser });
require("./reboot-requests").register(app, { pool, requirePermission, logAudit, currentUser });
require("./software-inventory").register(app, { pool, requirePermission, logAudit, currentUser });
require("./device-secrets-routes").register(app, { pool, requirePermission, logAudit, currentUser });
require("./snmp-routes").register(app, { pool, requirePermission, logAudit, currentUser });
require("./agent-releases").register(app, {
  pool, express, requirePermission, logAudit, currentUser, requireAgent: agentChannels.requireAgent, uploadDir: UPLOAD_DIR, multer,
});
setInterval(() => {
  fileTransfers.purgeExpired().catch((err) => console.error("Übertragungen aufräumen:", err.message));
}, 10 * 60 * 1000).unref();

// --- Hintergrundjobs (Kap. 66–69, 131) --------------------------------------------------------
// Beides im doku-Prozess per Intervall, mit Advisory-Lock in rmm-monitor.js. Ein eigener Worker
// (Kap. 139) kommt, wenn es mehr als diese zwei Schleifen sind.
//
// Checks jede Minute: ein Schnappschuss aller Geräte mit Agent, alle aktiven Checks, Alerts
// öffnen/auflösen. Aufräumen stündlich: Stundenwerte verdichten, Rohwerte/Befehle/Eingänge nach
// retention.js löschen — Audit nie.
const CHECK_INTERVAL_MS = 60 * 1000;
const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

// Wöchentlicher Fristen-Digest (Vertrag Einstellungen 4, `doku.deadlines_weekly`): montags früh an
// tool-doku über settings. Liest nur die Ablauf-Abfragen (dieselben wie GET /api/ablauf), schreibt
// nichts; ohne SETTINGS_INTERNAL_SECRET startet der Takt gar nicht. Details: lib/deadline-digest.js.
const deadlineDigest = require("./lib/deadline-digest").createDigestJob({
  collectDeps: {
    expiringAssets: (opts) => assetsRoutes.expiringAssets(pool, opts),
    expiringLicenses: (days) => expiringLicenseRows(days, null),
    expiringCredentials: (days) => expiringCredentialRows(days, null),
    // Garantieende der Geräte (Paket P17 fristen).
    expiringWarranties: (days) => require("./lib/warranty").expiringWarranties(pool, { days }),
  },
  notify: require("./lib/stack-mail").notify,
  baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
  brandName: BRAND_NAME,
  excludeCustomers: (ids) => require("./lib/demo-customers").among(pool, ids),
});
deadlineDigest.start();

// Fristen-Erinnerungen je Vorlaufstufe (Welle 3, Paket I): ergänzt den Wochen-Digest oben, der
// unverändert weiterläuft. Täglich ab 06:00 Berlin (statt eines engen Fensters wie beim Digest,
// siehe lib/deadline-reminder.js), Empfänger und Versandweg identisch (tool-doku über settings).
// `collectAblaufItems` ist dieselbe Zusammenstellung wie GET /api/ablauf — id/fieldKey/typeId
// machen jede Frist eindeutig identifizierbar. `activeOnly: true` lässt zusätzlich zum Papierkorb
// (schon in expiringAssets/-LicenseRows/-CredentialRows eingebaut) auch inaktive Kunden weg —
// anders als der Digest, der bewusst unverändert bleibt.
const deadlineReminder = require("./lib/deadline-reminder").createReminderJob({
  pool,
  collectDeps: {
    collect: (opts) => assetsRoutes.collectAblaufItems(pool, {
      ...opts,
      expiringLicenses: expiringLicenseRows,
      expiringCredentials: expiringCredentialRows,
      activeOnly: true,
    }),
  },
  notify: require("./lib/stack-mail").notify,
  baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
  brandName: BRAND_NAME,
});
deadlineReminder.start();

// Fehlalarm-Schutz (Tiefen-Audit A8, P0-2): gleich beim Start das letzte Lebenszeichen VOR dem
// Start lesen — lag es länger zurück als eine Eingangslücke, waren wir weg (Ausfall, Restore), und
// die Offline-Zeiten zählen ab jetzt. Scheitert das, rechnet der erste Check-Lauf es aus den
// Agenten nach, die sich bis dahin noch nicht gemeldet haben.
rmmMonitor.noteStartup(pool).catch((err) => console.error("Wiederanlauf-Erkennung:", err.message));
// Eingangslücke (Zertifikat, Route, Netz): EINE Meldung an die kundenübergreifenden Alarmregeln
// statt eines Offline-Alarms je Gerät — und eine Entwarnung, wenn der Eingang wieder da ist.
function notifyIntake(events) {
  const baseUrl = (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, "");
  for (const ev of events || []) {
    if (ev.type !== "gap-start" && ev.type !== "gap-end") continue;
    const a = rmmMonitor.intakeAuditText(ev);
    const event = ev.type === "gap-start"
      ? { kind: "intake-gap", severity: "critical", title: "Agent-Eingang gestört — Offline-Alarme angehalten", text: a.detail }
      : { kind: "intake-restored", severity: "info", title: "Agent-Eingang wieder da", text: a.detail };
    require("./lib/alert-notifier").notifyInternal(pool, event, {
      openSecret: require("./notification-routes").openSecret, stackMail: require("./lib/stack-mail"), baseUrl,
    }).catch((err) => console.error("Meldung Agent-Eingang fehlgeschlagen:", err.message));
  }
}
setInterval(async () => {
  try {
    const r = await rmmMonitor.runChecks(pool, { logAudit });
    if (r && (r.opened || r.resolved)) console.log(`Checks: ${r.evaluated} ausgewertet, ${r.opened} Alerts geöffnet, ${r.resolved} aufgelöst (${r.ms} ms)`);
    if (r && r.intakeEvents && r.intakeEvents.length) {
      for (const ev of r.intakeEvents) console.warn(`Agent-Eingang: ${rmmMonitor.intakeAuditText(ev).detail}`);
      notifyIntake(r.intakeEvents);
    }
  } catch (err) {
    console.error("Check-Lauf fehlgeschlagen:", err.message);
  }
}, CHECK_INTERVAL_MS).unref();
// Alarm-Benachrichtigungen (lib/alert-notifier.js): eigener Takt, versetzt zum Check-Lauf — was
// der gerade geöffnet hat, geht spätestens eine halbe Minute später raus.
const alertNotifier = require("./lib/alert-notifier");
setTimeout(() => setInterval(async () => {
  try {
    const r = await alertNotifier.run(pool, {
      openSecret: require("./notification-routes").openSecret,
      stackMail: require("./lib/stack-mail"),
      baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
    });
    if (r && (r.sent || r.failed)) console.log(`Alarm-Benachrichtigungen: ${r.sent} gesendet, ${r.failed} fehlgeschlagen`);
  } catch (err) {
    console.error("Alarm-Benachrichtigung fehlgeschlagen:", err.message);
  }
}, 60 * 1000).unref(), 30 * 1000).unref();
// Neustart-Rückfragen (reboot-requests.js): jede Minute.
setInterval(async () => {
  try {
    const r = await require("./reboot-requests").tick(pool, { logAudit });
    if (r && (r.prompted || r.done)) console.log(`Neustart-Steuerung: ${r.prompted} Rückfragen, ${r.done} erledigt`);
  } catch (err) {
    console.error("Neustart-Steuerung fehlgeschlagen:", err.message);
  }
}, 60 * 1000).unref();
// Wartungsserien (lib/maintenance-series.js, Paket G1): jede Minute die Termine der nächsten sieben Tage
// anlegen (idempotent, UNIQUE (series_id, starts_at)) und Beginn/Ende der Wartungsfenster als Ereignis
// melden. Erst nach den Migrationen (die Spalten kommen mit 066); der erste Lauf kurz nach dem Start.
const maintenanceSeries = require("./lib/maintenance-series");
async function runMaintenanceSeries() {
  if (!migrationsReady) return;
  try {
    const r = await maintenanceSeries.tick(pool);
    if (r && (r.created || r.started || r.ended)) console.log(`Wartungsserien: ${r.created} Termine angelegt, ${r.started} Fenster begonnen, ${r.ended} beendet`);
  } catch (err) {
    console.error("Wartungsserien fehlgeschlagen:", err.message);
  }
}
setTimeout(runMaintenanceSeries, 20 * 1000).unref();
setInterval(runMaintenanceSeries, 60 * 1000).unref();
// Softwarebestand (software-inventory.js): alle 10 min bis zu 20 Geräte, deren Liste älter als 24 h
// ist; Schwachstellenabgleich mit der NVD alle 2 Stunden (begrenzt, Ratenlimit der NVD).
setInterval(async () => {
  try {
    const r = await require("./software-inventory").tick(pool, { logAudit });
    if (r && r.enqueued) console.log(`Softwarebestand: ${r.enqueued} Abfragen angestoßen`);
  } catch (err) {
    console.error("Softwarebestand fehlgeschlagen:", err.message);
  }
}, 10 * 60 * 1000).unref();
setTimeout(() => {
  const runCve = async () => {
    try {
      const r = await require("./software-inventory").runCve(pool);
      if (r && !r.skipped) console.log(`Schwachstellen: ${r.mapped} Zuordnungen, ${r.checked} Versionen geprüft, ${r.cves} Treffer, ${r.errors} Fehler`);
    } catch (err) {
      console.error("Schwachstellenabgleich fehlgeschlagen:", err.message);
    }
  };
  runCve();
  setInterval(runCve, 2 * 60 * 60 * 1000).unref();
}, 5 * 60 * 1000).unref();
// Gesundheitsscore (Paket D1, lib/health-score-store.js): Tageswert je Gerät und Kunde um 05:30 Berlin;
// fehlt beim Start schon der von gestern, sofort (Nachholen). Der Takt fragt alle 10 Minuten, ob
// heute noch nichts gespeichert ist — ein Lauf je Tag, Advisory-Lock im Lauf.
const healthScoreJob = require("./lib/health-score-store").createDailyJob({ pool });
function runHealthScore() {
  return healthScoreJob.tick()
    .then((r) => { if (r && r.ran && r.dropped) console.log(`Gesundheitsscore: ${r.dropped} Gerät(e) unter 60 gefallen`); })
    .catch((err) => console.error("Gesundheitsscore fehlgeschlagen:", err.message));
}
setInterval(runHealthScore, 10 * 60 * 1000).unref();
// Jobs (job-engine.js): fällige starten, Verpasstes nachziehen, abgelaufene Läufe schließen.
const jobEngine = require("./job-engine");
setInterval(async () => {
  try {
    const r = await jobEngine.tick(pool, { logAudit, groupMembers: rmmMonitor.groupMembers });
    if (r && r.started) console.log(`Jobs: ${r.started} per Zeitplan gestartet`);
  } catch (err) {
    console.error("Job-Lauf fehlgeschlagen:", err.message);
  }
}, 60 * 1000).unref();
// Automatik-Regeln (lib/automation-engine.js): hängende Läufe weiterschalten (Befehlsende verpasst,
// Neustart), nach 24 h aufgeben.
setInterval(async () => {
  try {
    const r = await automationEngine.tick();
    if (r && (r.advanced || r.timedOut)) console.log(`Automatik: ${r.advanced} Läufe weitergeschaltet, ${r.timedOut} nach 24 h aufgegeben`);
  } catch (err) {
    console.error("Automatik-Takt fehlgeschlagen:", err.message);
  }
}, 60 * 1000).unref();
// Bedenkzeit: alle 30 s fällige Anträge freigeben (jeder wird atomar beansprucht).
setInterval(async () => {
  try {
    const r = await rmmHold.releaseDue(pool);
    if (r.length) console.log(`Bedenkzeit: ${r.length} Anträge abgelaufen (${r.filter((x) => x.error).length} nicht ausgeführt)`);
  } catch (err) {
    console.error("Bedenkzeit-Takt fehlgeschlagen:", err.message);
  }
}, 30 * 1000).unref();
// Windows Update (patch-engine.js): alle fünf Minuten fällige Suchen anstoßen und im Wartungsfenster
// installieren.
const patchEngine = require("./patch-engine");
setInterval(async () => {
  try {
    // intakeState: das Gesundheits-Tor kennt den Fehlalarm-Schutz des Check-Laufs (Re-Audit R1, N5).
    const r = await patchEngine.tick(pool, { logAudit, intakeState: rmmMonitor.intakeState() });
    if (r && (r.scans || r.installs || r.released)) {
      console.log(`Patches: ${r.scans} Suchen, ${r.installs} Installationen angestoßen, ${r.released} hängende Installationen freigegeben${r.waiting ? `, ${r.waiting} warten auf ein bevorzugtes Wartungsfenster` : ""}`);
    }
  } catch (err) {
    console.error("Patch-Lauf fehlgeschlagen:", err.message);
  }
}, 5 * 60 * 1000).unref();
// Software-Updates (swupdate-engine.js): alle fünf Minuten im Wartungsfenster der Richtlinie
// freigegebene WinGet-Pakete einreihen, hängende Aktualisierungen zurücksetzen.
setInterval(async () => {
  try {
    const r = await require("./swupdate-engine").tick(pool, { logAudit });
    if (r && (r.installs || r.released)) console.log(`Software-Updates: ${r.installs} Aktualisierungen angestoßen, ${r.released} hängende zurückgesetzt`);
  } catch (err) {
    console.error("Software-Update-Lauf fehlgeschlagen:", err.message);
  }
}, 5 * 60 * 1000).unref();
// Backup-Überwachung (backup-engine.js): fällige Geräte abfragen (Bibliotheksskript backup-monitor)
// und Überfällig-/Fehler-Alarme nachziehen — Überfällig entsteht durch Zeitablauf.
setInterval(async () => {
  try {
    const r = await require("./backup-engine").tick(pool, { logAudit });
    if (r && (r.polls || r.opened || r.resolved)) console.log(`Datensicherung: ${r.polls} Abfragen, ${r.opened} Alarme geöffnet, ${r.resolved} geschlossen`);
  } catch (err) {
    console.error("Backup-Überwachung fehlgeschlagen:", err.message);
  }
}, 5 * 60 * 1000).unref();
// Virenschutz-Überwachung (av-engine.js): fällige Geräte abfragen (Bibliotheksskript av-monitor)
// und Zustandsalarme nachziehen — Signaturen veralten durch Zeitablauf.
setInterval(async () => {
  try {
    const r = await require("./av-engine").tick(pool, { logAudit });
    if (r && (r.polls || r.opened || r.resolved)) console.log(`Virenschutz: ${r.polls} Abfragen, ${r.opened} Alarme geöffnet, ${r.resolved} geschlossen`);
  } catch (err) {
    console.error("Virenschutz-Überwachung fehlgeschlagen:", err.message);
  }
}, 5 * 60 * 1000).unref();
setInterval(async () => {
  // Der Papierkorb-Lauf bekommt ein EIGENES try/catch (Review Runde 1, Befund wichtig 2): scheitert
  // er (z. B. ein einzelner kaputter Dateiname beim Unlink), dürfen rmmMonitor.runRetention() und
  // purgeDeletedCustomers() trotzdem laufen — sonst risse ein Papierkorb-Fehler das ganze restliche
  // stündliche Aufräumen mit. Die Meldung bleibt kurz und ohne Daten (kein Dateiname, kein Payload).
  let trashPurged = 0;
  try {
    // Zuerst (innerhalb des eigenen try/catch), weil er der dateibewusste Lauf ist (räumt seine
    // record_trash-Zeilen samt Anhang-Dateien selbst weg) — retention.js führt für record_trash
    // zusätzlich eine reine SQL-Absicherung mit (siehe dort), die danach nichts mehr vorfindet und
    // nur als Netz dient, falls dieser Aufruf einmal fehlschlägt.
    trashPurged = await trash.purgeTrash(pool, 30, UPLOAD_DIR);
  } catch (err) {
    console.error("Papierkorb aufräumen fehlgeschlagen:", err.message);
  }
  // Passwort-Historie: frühere Fassungen eines endgültig gelöschten Datensatzes gehen mit
  // (lib/secret-history.js purgeOrphans) — nach purgeTrash, damit ein eben abgelaufener
  // Papierkorb-Eintrag seine Fassungen im selben Lauf mitnimmt.
  try {
    const removed = await secretHistory.purgeOrphans(pool);
    if (removed) console.log(`Passwort-Historie aufgeräumt: ${removed} Fassung(en)`);
  } catch (err) {
    console.error("Passwort-Historie aufräumen fehlgeschlagen:", err.message);
  }
  try {
    const out = await rmmMonitor.runRetention(pool);
    const purged = await purgeDeletedCustomers();
    if (out) console.log(`Aufräumen: ${out.join(", ")}${purged ? `, Kunden endgültig ${purged}` : ""}${trashPurged ? `, Papierkorb ${trashPurged}` : ""}`);
  } catch (err) {
    console.error("Aufräumen fehlgeschlagen:", err.message);
  }
  // Paket H1: noch nicht bestätigte Schwärzungen im zentralen Protokoll erneut melden (wirft nie).
  await auditRedact.flush(pool);
}, RETENTION_INTERVAL_MS).unref();

// Distinct domain names documented across a customer's Standorte — used purely as a display hint
// on the Geräte tab (prefixing a plain "jdoe" username as "CONTOSO\jdoe" so the full logon name is
// visible without retyping the domain into every single username field). Usually one value; a
// customer with several differently-domained sites gets all of them and the frontend just doesn't
// guess which applies to which device.
app.get("/api/customers/:id/domains", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT no.domaene FROM network_overview no JOIN locations l ON l.id = no.location_id
     WHERE l.customer_id = $1 AND no.domaene <> '' ORDER BY no.domaene`,
    [req.params.id]
  );
  res.json({ domains: rows.map((r) => r.domaene) });
});

// --- Netzwerk-Scan-Import / Re-Scan (Advanced IP Scanner: File > Save as... > .csv/.xml) ---
const SCAN_IMPORT_EXT = ["csv", "xml", "txt", "html", "htm"];
const MAC_RE = /^[0-9A-Fa-f]{2}:([0-9A-Fa-f]{2}:){4}[0-9A-Fa-f]{2}$/;

// Local IEEE OUI vendor lookup (data/mac-vendors.tsv) — lives in lib/mac-vendor.js since the agent
// network scan (network-routes.js) uses it too.
const { lookupMacVendor } = require("./lib/mac-vendor");

// Step 1: parse the uploaded scan export and diff it against what's already documented — nothing
// is written to the database here. Returns three buckets: brand-new devices, existing devices
// whose IP/name now disagree with the scan (a re-scan), and a count of devices that matched with
// no changes at all (not listed individually, just counted, so the review screen stays focused on
// what actually needs a decision).
app.post("/api/customers/:id/general-devices/import-preview", rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
  const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
  if (!SCAN_IMPORT_EXT.includes(ext)) {
    return res
      .status(400)
      .json({ error: `Dateityp .${ext || "?"} wird nicht unterstützt (CSV, XML oder HTML aus Advanced IP Scanner).` });
  }
  const customerRes = await pool.query(`SELECT id FROM customers WHERE id = $1`, [req.params.id]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  let parsed;
  try {
    parsed = parseScanFile(req.file.buffer, ext);
  } catch (err) {
    console.error("scan import parse error", err);
    return res.status(400).json({ error: "Datei konnte nicht gelesen werden — ist es ein gültiger CSV/XML-Export?" });
  }
  await Promise.all(
    parsed.rows
      .filter((r) => !r.manufacturer && MAC_RE.test(r.mac))
      .map(async (r) => {
        const vendor = await lookupMacVendor(r.mac);
        if (vendor) {
          r.manufacturer = vendor;
          r.suggestedType = guessDeviceType(vendor, r.mac);
        }
      })
  );
  const existingRes = await pool.query(`SELECT id, ip_adresse, name, mac_adresse FROM general_devices WHERE customer_id = $1`, [
    req.params.id,
  ]);
  const diffed = diffAgainstExisting(parsed.rows, existingRes.rows);
  const changedRows = diffed.filter((r) => r.matchStatus === "changed");
  const unchangedCount = diffed.filter((r) => r.matchStatus === "unchanged").length;

  // Newly-found devices sitting in the customer's DHCP range are dropped (dynamic-IP noise, not
  // worth documenting) unless the device's name matches a known user (e.g. "PC-TBOPP" for
  // "t.bopp") — those are kept, with the IP shown as "DHCP" instead of a lease that'll be stale by
  // the next re-scan. Already-documented devices (changedRows/unchangedCount) are untouched — a
  // re-scan must never silently drop something the admin already chose to document.
  const locationId = await pickImportLocation(req, res, req.params.id);
  if (!locationId) return; // 409 with the location list already sent
  const [usersRes, networkRes] = await Promise.all([
    pool.query(`SELECT benutzer FROM it_users WHERE customer_id = $1`, [req.params.id]),
    pool.query(`SELECT dhcp_bereich, gateway FROM network_overview WHERE location_id = $1`, [locationId]),
  ]);
  const knownUsernamesNorm = usersRes.rows.map((r) => normName(r.benutzer)).filter(Boolean);
  const dhcpRange = parseDhcpRange(networkRes.rows[0]?.dhcp_bereich);
  const gateway = (networkRes.rows[0]?.gateway || "").trim();
  const newRows = diffed
    .filter((r) => r.matchStatus === "new")
    .filter((r) => !ipInDhcpRange(r.ip, dhcpRange) || isLikelyUserDevice(r, knownUsernamesNorm))
    .map((r) => {
      let row = ipInDhcpRange(r.ip, dhcpRange) ? { ...r, ip: "DHCP" } : r;
      // A device whose IP is literally the documented Gateway is almost always the
      // router/Firewall-Appliance — a more certain signal than the vendor-based guess above, so it
      // wins even if that guess said something else.
      if (gateway && r.ip === gateway) row = { ...row, suggestedType: "Firewall" };
      return row;
    });

  res.json({ newRows, changedRows, unchangedCount, locationId });
});

// Step 2: "creates" are new devices — one general_devices insert + audit entry each, exactly like
// a manual "+ Neuer Eintrag" would leave. "updates" are re-scan-detected IP/name changes on
// already-documented devices — a targeted UPDATE touching only ip_adresse/name, deliberately never
// the admin-maintained columns (Passwort, Standort, Benutzername, Betriebssystem, Bemerkungen,
// Gerätetyp), which a scan has no data for and must never overwrite.
app.post("/api/customers/:id/general-devices/import-commit", async (req, res) => {
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const creates = Array.isArray(req.body.creates) ? req.body.creates : [];
  const updates = Array.isArray(req.body.updates) ? req.body.updates : [];
  const actor = currentUser(req);
  // Which Standort the imported devices land at — the caller's explicit choice, or the customer's
  // only one. A customer with several Standorte and no choice made leaves them unassigned (null)
  // rather than guessing; the dashboard shows those under "ohne Standort" and they can be assigned
  // afterwards. Never a 409 here: a device import shouldn't be blocked by a question that only
  // affects a grouping.
  const deviceLocationId = await resolveLocationId(req.params.id, req.body.location_id);
  // Ohne „Passwörter ändern" kommen importierte Geräte ohne Passwort an (der Rest des Imports läuft).
  const mayImportSecrets = hasPermission(req, "doku.secrets-edit");
  let created = 0;
  for (const row of creates) {
    if (!mayImportSecrets) row.passwort = "";
    const values = [
      String(row.ip_adresse || "").trim(),
      String(row.name || "").trim(),
      String(row.geraetetyp || "").trim(),
      String(row.standort || "").trim(),
      String(row.username || "").trim(),
      encryptField(row.passwort, fieldAad("general_devices", "passwort", req.params.id)),
      String(row.os || "").trim(),
      String(row.mac_adresse || "").trim(),
      String(row.bemerkungen || "").trim(),
      deviceLocationId,
    ];
    const { rows: inserted } = await pool.query(
      `INSERT INTO general_devices
         (customer_id, ip_adresse, name, geraetetyp, standort, username, passwort, os, mac_adresse, bemerkungen, location_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [req.params.id, ...values, actor]
    );
    const item = inserted[0];
    await logAudit(pool, {
      customerId: req.params.id,
      customerName,
      entityType: "general_device",
      entityName: item.name || "Gerät",
      action: "created",
      detail: "Import via Netzwerk-Scan",
      actor,
      deviceId: item.id,
      recordTable: "general_devices",
      recordId: item.id,
    });
    created++;
  }
  let updated = 0;
  for (const u of updates) {
    const existingRes = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [
      u.id,
      req.params.id,
    ]);
    if (existingRes.rows.length === 0) continue;
    const existing = existingRes.rows[0];
    const newIp = String(u.ip_adresse || existing.ip_adresse).trim();
    const newName = String(u.name || existing.name).trim();
    await pool.query(`UPDATE general_devices SET ip_adresse = $1, name = $2 WHERE id = $3`, [newIp, newName, u.id]);
    const detailParts = [];
    if (newIp !== existing.ip_adresse) detailParts.push(`IP ${existing.ip_adresse || "-"} → ${newIp}`);
    if (newName !== existing.name) detailParts.push(`Name ${existing.name || "-"} → ${newName}`);
    await logAudit(pool, {
      customerId: req.params.id,
      customerName,
      entityType: "general_device",
      entityName: newName || existing.name || "Gerät",
      action: "updated",
      detail: `Re-Scan: ${detailParts.join(", ")}`,
      actor,
    });
    updated++;
  }
  res.status(201).json({ created, updated });
});

// Shared by the Windows-Server-Import and the combined-import commit routes below — only ever
// fills in fields the export actually detected, and only when they're not already blank vs. what
// the admin left in the review form: an explicit empty value here must never clobber an
// already-documented field, so this is a targeted UPDATE of just these columns (COALESCE-by-hand
// via CASE), never a full-row upsert like the plain PUT /network-overview route does.
async function upsertNetworkOverviewPartial(locationId, customerId, customerName, actor, net, detail) {
  if (!net || !net.include) return;
  const domaene = String(net.domaene || "").trim();
  const dns = String(net.dns || "").trim();
  const gateway = String(net.gateway || "").trim();
  const ipAdressbereich = String(net.ip_adressbereich || "").trim();
  const dhcpBereich = String(net.dhcp_bereich || "").trim();
  const oeffentlicheIp = String(net.oeffentliche_ip || "").trim();
  const domaenenAdmin = String(net.domaenen_admin || "").trim();
  await pool.query(
    `INSERT INTO network_overview (location_id, customer_id, domaene, dns, gateway, ip_adressbereich, dhcp_bereich, oeffentliche_ip, domaenen_admin, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (location_id) DO UPDATE SET
       domaene = CASE WHEN $3 <> '' THEN $3 ELSE network_overview.domaene END,
       dns = CASE WHEN $4 <> '' THEN $4 ELSE network_overview.dns END,
       gateway = CASE WHEN $5 <> '' THEN $5 ELSE network_overview.gateway END,
       ip_adressbereich = CASE WHEN $6 <> '' THEN $6 ELSE network_overview.ip_adressbereich END,
       dhcp_bereich = CASE WHEN $7 <> '' THEN $7 ELSE network_overview.dhcp_bereich END,
       oeffentliche_ip = CASE WHEN $8 <> '' THEN $8 ELSE network_overview.oeffentliche_ip END,
       domaenen_admin = CASE WHEN $9 <> '' THEN $9 ELSE network_overview.domaenen_admin END,
       updated_at = now()`,
    [locationId, customerId, domaene, dns, gateway, ipAdressbereich, dhcpBereich, oeffentlicheIp, domaenenAdmin]
  );
  await logAudit(pool, {
    customerId,
    customerName,
    entityType: "network_overview",
    entityName: customerName,
    action: "updated",
    detail,
    actor,
  });
}

// --- Windows-Server-Import (public/export-windows-server.ps1) ---
// The technician runs the shipped PowerShell script on the target server, which reads server
// info + every local/AD user (read-only, no passwords — Windows never exposes those) into one
// JSON file. Same "parse -> admin reviews an editable preview -> explicit commit" shape as the
// network-scan and Excel importers. The one thing unique to this importer: on commit, every
// included user is automatically linked (it_users.linked_general_device_id) to the server device
// they came from, so "import a server with all its users" produces one connected picture instead
// of two disconnected lists the admin would have to cross-reference by hand.
// Aus der Route herausgezogen, damit derselbe Ablauf auch fuer ein Inventar gilt, das ein Agent
// geschickt hat (siehe /inventory-uploads/:id/preview weiter unten). Ein zweiter, fast gleicher
// Pruefpfad fuer dieselben Daten waere genau die Sorte Verdopplung, die spaeter auseinanderlaeuft.
async function buildWindowsImportPreview(customerId, buffer) {
  const parsed = parseWindowsExport(buffer);
  const existingDeviceRes = await pool.query(
    `SELECT id, name FROM general_devices WHERE customer_id = $1 AND lower(name) = lower($2) LIMIT 1`,
    [customerId, parsed.server.name]
  );
  const existingUsersRes = await pool.query(`SELECT benutzer FROM it_users WHERE customer_id = $1`, [customerId]);
  const existingUserNames = new Set(existingUsersRes.rows.map((r) => r.benutzer.toLowerCase()));
  const users = parsed.users.map((u) => ({ ...u, alreadyExists: existingUserNames.has(u.benutzer.toLowerCase()) }));

  const existingDevicesRes = await pool.query(`SELECT name FROM general_devices WHERE customer_id = $1`, [
    customerId,
  ]);
  const existingDeviceNames = new Set(existingDevicesRes.rows.map((r) => r.name.toLowerCase()));
  const computers = parsed.computers.map((c) => ({ ...c, alreadyExists: existingDeviceNames.has(c.name.toLowerCase()) }));

  return {
    server: parsed.server,
    serverExisting: existingDeviceRes.rows[0] || null,
    network: parsed.network,
    users,
    computers,
  };
}

app.post("/api/customers/:id/windows-import/preview", rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
  const customerRes = await pool.query(`SELECT id FROM customers WHERE id = $1`, [req.params.id]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  try {
    res.json(await buildWindowsImportPreview(req.params.id, req.file.buffer));
  } catch (err) {
    // parseWindowsExport wirft ausschliesslich eigene, deutschsprachige Pruefmeldungen ohne
    // Bibliotheks-Interna — die duerfen direkt angezeigt werden, wie jeder andere 400er hier.
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/customers/:id/windows-import/commit", async (req, res) => {
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const actor = currentUser(req);
  const body = req.body || {};
  // Only needed when there's actually a Netzwerkübersicht partial-update to write below — the
  // general_devices/it_users inserts in this route aren't location-scoped, so a customer with
  // several Standorte and no networkOverview data to import never has to disambiguate.
  let locationId = null;
  if (body.networkOverview && body.networkOverview.include) {
    locationId = await pickImportLocation(req, res, req.params.id);
    if (!locationId) return; // 409 with the location list already sent
  }
  const rtDevices = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "general-devices");
  const rtUsers = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "users");
  // Same rule as the Netzwerk-Scan commit: the Standort already picked for the Netzwerkübersicht,
  // else the customer's only one, else unassigned (never a blocking question — see there).
  const deviceLocationId = locationId || (await resolveLocationId(req.params.id, body.location_id));

  let serverDeviceId = "";
  let serverItem = null;
  const s = body.server || {};
  if (s.include) {
    if (s.existingId) {
      const { rows } = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [
        s.existingId,
        req.params.id,
      ]);
      if (rows.length > 0) {
        serverItem = maskSecret(rows[0], "passwort");
        serverDeviceId = String(rows[0].id);
      }
    } else {
      serverItem = await insertRecordRow(
        req,
        rtDevices,
        req.params.id,
        customerName,
        {
          ip_adresse: s.ip_adresse,
          name: s.name,
          geraetetyp: s.geraetetyp || "Server",
          standort: "",
          username: "",
          passwort: "",
          os: s.os,
          mac_adresse: "",
          bemerkungen: s.bemerkungen,
          anschaffungsdatum: importDate(s.anschaffungsdatum),
          linked_device_id: "",
          location_id: deviceLocationId,
        },
        actor,
        "Import via Windows-Server-Export",
        { lenient: true }
      );
      serverDeviceId = String(serverItem.id);
    }
  }

  const usersIn = Array.isArray(body.users) ? body.users : [];
  const createdUsers = [];
  for (const u of usersIn) {
    if (!u.include) continue;
    const item = await insertRecordRow(
      req,
      rtUsers,
      req.params.id,
      customerName,
      {
        benutzer: u.benutzer,
        passwort: u.passwort || "",
        email: u.email,
        geraet: u.geraet || (serverItem ? serverItem.name : ""),
        sonstiges: u.sonstiges,
        linked_general_device_id: serverDeviceId,
      },
      actor,
      "Import via Windows-Server-Export",
      { lenient: true }
    );
    createdUsers.push(item);
  }

  const computersIn = Array.isArray(body.computers) ? body.computers : [];
  const createdComputers = [];
  for (const c of computersIn) {
    if (!c.include) continue;
    const item = await insertRecordRow(
      req,
      rtDevices,
      req.params.id,
      customerName,
      {
        ip_adresse: c.ip_adresse,
        name: c.name,
        geraetetyp: c.geraetetyp || "PC",
        standort: "",
        username: "",
        passwort: "",
        os: c.os,
        mac_adresse: "",
        bemerkungen: c.bemerkungen,
        linked_device_id: "",
        location_id: deviceLocationId,
      },
      actor,
      "Import via Windows-Server-Export",
      { lenient: true }
    );
    createdComputers.push(item);
  }

  if (locationId) {
    await upsertNetworkOverviewPartial(locationId, req.params.id, customerName, actor, body.networkOverview, "Import via Windows-Server-Export");
  }

  res.status(201).json({ server: serverItem, users: createdUsers, computers: createdComputers });
});

// --- Doppelte Geräte zusammenführen ---
// Two rows describing one physical device is the normal end state of years of documentation from
// different sources — and every import makes it likelier. Seit dem Tiefen-Audit A1 (Befund 6) in
// device-merge.js: eine Transaktion, alles wird umgehängt (Verknüpfungen, Dokument-Links, Anhänge,
// RMM-Agent/-Richtlinie/-SNMP-Ziel), die entfernten Zeilen gehen in den Papierkorb und
// device_key_aliases leitet ihre Geräteakte-Schlüssel g<id> auf den Behalter weiter. Zwei Geräte
// mit je eigenem Agenten (Richtlinie, SNMP-Ziel) ergeben einen MergeConflictError → 409.
async function mergeDeviceRows(req, customerId, keepId, dropIds) {
  const result = await deviceMerge.mergeDevicesTx(pool, { customerId: Number(customerId), keepId, dropIds, actor: currentUser(req) });
  if (!result) return null;
  const moved = deviceMerge.movedSummary(result.moved);
  await logAudit(pool, {
    customerId,
    customerName: await customerNameOf(customerId),
    entityType: "general_device",
    entityName: result.keeperName || "Gerät",
    action: "updated",
    detail: `Zusammengeführt mit ${result.losers.map((l) => `„${l.name}"`).join(", ")} (in den Papierkorb)${
      result.filled.length > 0 ? ` · übernommen: ${result.filled.join(", ")}` : ""
    }${moved ? ` · umgehängt: ${moved}` : ""}`,
    actor: currentUser(req),
  });
  return { keepId: result.keepId, merged: result.merged, filled: result.filled, moved: result.moved };
}

// Gerätetypen für schon vorhandene Geräte aus dem MAC-Hersteller nachtragen. Gegenstück zu der
// Erkennung im Import (siehe dort) für alles, was vor dieser Verbesserung hereinkam — füllt
// ausschließlich LEERE Typ-Felder, überschreibt also nie eine Einordnung, die jemand selbst
// vorgenommen hat.
app.post("/api/customers/:id/general-devices/fill-types-from-mac", async (req, res) => {
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const { rows } = await pool.query(
    `SELECT id, name, mac_adresse, bemerkungen FROM general_devices
     WHERE customer_id = $1 AND btrim(geraetetyp) = '' AND mac_adresse <> ''`,
    [req.params.id]
  );
  let filled = 0;
  for (const row of rows) {
    if (!MAC_RE.test(row.mac_adresse)) continue;
    const vendor = await lookupMacVendor(row.mac_adresse);
    if (!vendor) continue;
    const typ = guessDeviceType(vendor, row.mac_adresse);
    if (!typ) continue;
    const bemerkungen = String(row.bemerkungen || "").includes(vendor)
      ? row.bemerkungen
      : [row.bemerkungen, `Hersteller: ${vendor}`].filter(Boolean).join(" · ");
    await pool.query(`UPDATE general_devices SET geraetetyp = $1, bemerkungen = $2 WHERE id = $3`, [typ, bemerkungen, row.id]);
    filled++;
  }
  if (filled > 0) {
    await logAudit(pool, {
      customerId: req.params.id,
      customerName,
      entityType: "general_device",
      entityName: `${filled} Geräte`,
      action: "updated",
      detail: "Gerätetyp aus MAC-Hersteller nachgetragen",
      actor: currentUser(req),
    });
  }
  res.json({ filled, checked: rows.length });
});

// Doppel-Einträge im Bestand suchen — dieselbe Logik, die der Import-Abgleich benutzt, hier als
// eigenes Werkzeug, damit die schon vorhandenen Geräte auch ohne neuen Import aufgeräumt werden können.
app.get("/api/customers/:id/general-devices/duplicates", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT gd.id, gd.name, gd.ip_adresse, gd.mac_adresse, gd.geraetetyp, gd.os, gd.standort, gd.bemerkungen, gd.location_id,
            gd.created_at, gd.created_by,
            EXISTS (SELECT 1 FROM rmm_agents a WHERE a.general_device_id = gd.id AND a.revoked_at IS NULL) AS has_agent
     FROM general_devices gd WHERE gd.customer_id = $1 ORDER BY gd.id`,
    [req.params.id]
  );
  const found = deviceMatch.findDuplicateGroups(rows);
  // Die Vorschau zeigt, was mitwandert (Tiefen-Audit A1): je Gerät Verknüpfungen, Dokument-Links,
  // Anhänge, RMM-Agent … — und ob sich die Gruppe überhaupt zusammenführen lässt.
  const counts = await deviceMerge.attachedCounts(pool, found.flatMap((g) => g.rows.map((r) => r.id)));
  const groups = found.map((g) => {
    const keeper = deviceMatch.pickKeeper(g.rows);
    const others = g.rows.filter((r) => r.id !== keeper.id);
    const groupCounts = new Map(g.rows.map((r) => [r.id, counts.get(r.id)]));
    return {
      reason: g.reason,
      keepId: keeper.id,
      // Only the import-visible fields are previewed here; the merge itself also carries username/
      // password/Standort across (see mergeDeviceRows), which are deliberately not shown in a list
      // that exists to compare devices, not to display credentials.
      fills: deviceMatch.fillsFromDuplicates(keeper, others, deviceMatch.IMPORT_FIELD_NAMES),
      rows: g.rows.map((r) => ({ ...r, carries: counts.get(r.id) })),
      conflicts: deviceMerge.conflictsOf(groupCounts),
    };
  });
  res.json({ groups });
});

app.post("/api/customers/:id/general-devices/merge", async (req, res) => {
  const keepId = parseInt(req.body.keepId, 10);
  const dropIds = (Array.isArray(req.body.dropIds) ? req.body.dropIds : [])
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isInteger(n) && n > 0 && n !== keepId);
  if (!Number.isInteger(keepId) || dropIds.length === 0) return res.status(400).json({ error: "Ungültige Auswahl." });
  let result;
  try {
    result = await mergeDeviceRows(req, req.params.id, keepId, dropIds);
  } catch (err) {
    if (err instanceof deviceMerge.MergeConflictError) return res.status(409).json({ error: err.message });
    throw err;
  }
  if (!result) return res.status(404).json({ error: "Geräte nicht gefunden." });
  res.json(result);
});

// --- Kombinierter Geräte-Import: Windows-Export + Netzwerk-Scan + RMM-Export in einem Rutsch ---
// Accepts up to three optional files in one request and merges their device candidates into one
// deduplicated review list (see windows-import.js's mergeDeviceSources) instead of running three
// separate imports the admin would have to reconcile by hand. The RMM export's "Letzte Anmeldung"
// (last logged-on user) is the one genuinely new capability this unlocks: on commit, a device
// whose last-logon username matches a known/just-created user auto-links them — a much more
// reliable signal than guessing from name similarity, since it's literally "who used this PC last".
const uploadCombinedFields = uploadScan.fields([
  { name: "windowsFile", maxCount: 1 },
  { name: "scanFile", maxCount: 1 },
  { name: "rmmFile", maxCount: 1 },
]);

app.post("/api/customers/:id/combined-import/preview", rateLimit.perUser(10, "import-preview", currentUser), uploadCombinedFields, async (req, res) => {
  const customerRes = await pool.query(`SELECT id FROM customers WHERE id = $1`, [req.params.id]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

  const files = req.files || {};
  let windowsData = null;
  let scanRows = [];
  let rmmDevices = [];
  try {
    if (files.windowsFile?.[0]) windowsData = parseWindowsExport(files.windowsFile[0].buffer);
    if (files.scanFile?.[0]) {
      const f = files.scanFile[0];
      const ext = path.extname(f.originalname).slice(1).toLowerCase();
      scanRows = parseScanFile(f.buffer, ext).rows;
    }
    if (files.rmmFile?.[0]) rmmDevices = parseRmmExport(files.rmmFile[0].buffer).devices;
  } catch (err) {
    // Unlike the single-file windows-import route above, this one also runs parseScanFile — which
    // (unlike the other two parsers here) has no validation throws of its own, so an error reaching
    // this catch could be a raw fast-xml-parser/csv-parse/iconv-lite exception. Log it, show a
    // generic message, same as the standalone scan-import route's equivalent catch.
    console.error("combined-import parse error", err);
    return res.status(400).json({ error: "Eine der hochgeladenen Dateien konnte nicht gelesen werden." });
  }
  if (!windowsData && scanRows.length === 0 && rmmDevices.length === 0) {
    return res.status(400).json({ error: "Keine der hochgeladenen Dateien enthielt verwertbare Daten." });
  }

  const locationId = await pickImportLocation(req, res, req.params.id);
  if (!locationId) return; // 409 with the location list already sent

  // Priority order (most to least trusted): das Skript (AD, our own export — most accurate),
  // dann RMM (rich, richtiger als ein bloßer Netzwerk-Scan), dann der Netzwerk-Scan zuletzt — dessen
  // DNS-Namen stimmen erfahrungsgemäß oft nicht, also nur als Stütze für Felder, die sonst leer
  // blieben (see windows-import.js's mergeDeviceSources: earlier sources win, later ones only fill
  // blanks).
  const sourceLists = [];
  if (windowsData && windowsData.computers.length > 0) {
    sourceLists.push({ label: "AD", items: windowsData.computers });
  }
  // v2-Quellen des Skripts (siehe windows-import.js). Reihenfolge nach Namensqualität: AD und
  // Hyper-V kennen den echten Hostnamen, das RMM ebenso; eine DHCP-Reservierung trägt den Namen,
  // den mal jemand ins DHCP getippt hat; der DNS-Eintrag beweist am wenigsten.
  if (windowsData && windowsData.vms.length > 0) sourceLists.push({ label: "Hyper-V", items: windowsData.vms });
  if (rmmDevices.length > 0) sourceLists.push({ label: "RMM", items: rmmDevices });
  if (windowsData && windowsData.printers.length > 0) sourceLists.push({ label: "Drucker", items: windowsData.printers });
  if (windowsData && windowsData.dhcpReservations.length > 0) {
    sourceLists.push({ label: "DHCP", items: windowsData.dhcpReservations });
  }
  if (scanRows.length > 0) {
    sourceLists.push({
      label: "Netzwerk-Scan",
      items: scanRows
        .filter((r) => r.name)
        .map((r) => ({
          name: r.name,
          ip_adresse: r.ip,
          mac_adresse: r.mac,
          os: "",
          geraetetyp: r.suggestedType,
          standort: "",
          bemerkungen: [r.manufacturer ? `Hersteller: ${r.manufacturer}` : "", r.comment].filter(Boolean).join(" · "),
          lastLogonUser: "",
        })),
    });
  }
  if (windowsData && windowsData.dnsRecords.length > 0) sourceLists.push({ label: "DNS", items: windowsData.dnsRecords });

  const merged = mergeDeviceSources(sourceLists);

  // Gerätetyp aus dem MAC-Hersteller ableiten, wo keine Quelle einen liefert. Das lief bisher NUR
  // im alten Netzwerk-Scan-Import — im kombinierten Import fehlte es, weshalb beim ersten echten
  // Durchlauf 64 von 124 Geräten ohne Typ ankamen (der Scan-Export bringt oft keine
  // Hersteller-Spalte mit, die MAC aber immer). Die Datenbank dafür liegt lokal im Image
  // (data/mac-vendors.tsv, IEEE-OUI) — es geht dabei nichts ins Netz.
  await Promise.all(
    merged
      .filter((d) => !d.geraetetyp && MAC_RE.test(d.mac_adresse || ""))
      .map(async (d) => {
        const vendor = await lookupMacVendor(d.mac_adresse);
        if (!vendor) return;
        d.geraetetyp = guessDeviceType(vendor, d.mac_adresse) || d.geraetetyp;
        if (!String(d.bemerkungen || "").includes(vendor)) {
          d.bemerkungen = [d.bemerkungen, `Hersteller: ${vendor}`].filter(Boolean).join(" · ");
        }
      })
  );
  const [existingDevicesRes, existingUsersRes, networkRes, locationsRes] = await Promise.all([
    pool.query(
      `SELECT id, name, ip_adresse, mac_adresse, geraetetyp, os, standort, bemerkungen, location_id
       FROM general_devices WHERE customer_id = $1 ORDER BY id`,
      [req.params.id]
    ),
    pool.query(`SELECT benutzer FROM it_users WHERE customer_id = $1`, [req.params.id]),
    pool.query(`SELECT dhcp_bereich, gateway FROM network_overview WHERE location_id = $1`, [locationId]),
    pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [req.params.id]),
  ]);
  const existingDevices = existingDevicesRes.rows;
  const existingUserNames = new Set(existingUsersRes.rows.map((r) => r.benutzer.toLowerCase()));
  const knownUsernamesNorm = existingUsersRes.rows
    .map((r) => normName(r.benutzer))
    .concat(windowsData ? windowsData.users.map((u) => normName(u.benutzer)) : [])
    .filter(Boolean);
  const dhcpRange = parseDhcpRange(networkRes.rows[0]?.dhcp_bereich);
  const gateway = (networkRes.rows[0]?.gateway || "").trim();

  // Two definite-signal overrides, applied after the merge so they win regardless of which source
  // originally guessed the type: an OS string that says "server" (VM or physical, either way it's
  // a server — this is what "VM oder Standalone-Server direkt als Server markieren" means in
  // practice, since none of the three import sources has an explicit "is this a VM" flag) marks
  // Server; an IP that matches the documented Gateway marks Firewall (the common case — a plain
  // Router without firewall duties is rare enough on these networks that this is a fine default,
  // same "meist die Firewall" the admin can still correct in the review step).
  for (const d of merged) {
    if (/server/i.test(d.os)) d.geraetetyp = "Server";
    if (gateway && d.ip_adresse === gateway) d.geraetetyp = "Firewall";
  }

  // Same DHCP-range noise filter as the plain network-scan import: drop devices with a
  // dynamic-looking IP unless they're clearly someone's workstation, and show "DHCP" instead of
  // the (about-to-change) lease IP for the ones that are kept.
  // --- DHCP-Regel (ausdrückliche Vorgabe des Nutzers) ---
  // Ein Gerät mit einer DHCP-Adresse wird NICHT importiert, außer es steht auch in der Rechnerliste
  // des Skripts (AD-Computer, der Server selbst, Hyper-V-VMs). Vorher entschied das eine Heuristik
  // über Benutzernamen ("sieht aus wie jemandes Arbeitsplatz") — das war nicht, was verlangt war.
  // Betrifft auch DHCP-Reservierungen: sie sind zwar feste Adressen, aber eben DHCP.
  // Nichts davon verschwindet still: solche Geräte stehen mit Begründung in der Vorschau, nur eben
  // auf "Ignorieren" vorausgewählt, und ein Klick holt sie doch herein.
  const scriptNames = new Set();
  const scriptMacs = new Set();
  if (windowsData) {
    for (const item of [windowsData.server, ...windowsData.computers, ...windowsData.vms]) {
      const n = deviceMatch.normName(item.name);
      if (n) scriptNames.add(n);
      for (const m of deviceMatch.macsOf(item)) scriptMacs.add(m);
    }
  }
  function inScriptList(d) {
    if (deviceMatch.macsOf(d).some((m) => scriptMacs.has(m))) return true;
    const n = deviceMatch.normName(d.name);
    return !!n && scriptNames.has(n);
  }

  const devices = merged
    .map((d) => {
      const dynamicIp = ipInDhcpRange(d.ip_adresse, dhcpRange);
      const isDhcp = dynamicIp || d.staticLease;
      const skipReason =
        isDhcp && !inScriptList(d)
          ? d.staticLease
            ? "DHCP-Reservierung, nicht in der Rechnerliste des Skripts"
            : "DHCP-Adresse, nicht in der Rechnerliste des Skripts"
          : "";
      // Die tatsächliche Lease-Adresse ändert sich beim nächsten Neustart — dokumentiert wird
      // deshalb "DHCP" statt einer Zahl, die morgen falsch ist. Feste Reservierungen behalten ihre.
      const ip = dynamicIp && !d.staticLease ? "DHCP" : d.ip_adresse;
      const candidate = { ...d, ip_adresse: ip, skipReason };
      // Gegen den Bestand abgleichen: MAC → Name → (nur als Verdacht) IP. Siehe device-match.js.
      const match = deviceMatch.matchExisting(candidate, existingDevices);
      const diff = match ? deviceMatch.diffFields(candidate, match.row) : { fills: [], appends: [], conflicts: [] };
      // Der RMM-Export bringt seinen eigenen Standort-Text mit — passt er auf einen angelegten
      // Standort, wird das Gerät gleich dort einsortiert statt "ohne Standort" zu landen.
      const locName = deviceMatch.normName(candidate.standort);
      const suggestedLocation = locName ? locationsRes.rows.find((l) => deviceMatch.normName(l.name) === locName) : null;
      return {
        ...candidate,
        suggestedLocationId: suggestedLocation ? suggestedLocation.id : null,
        match: match ? { id: match.row.id, name: match.row.name, reason: match.reason } : null,
        fills: diff.fills,
        appends: diff.appends,
        conflicts: diff.conflicts,
        // Ein Treffer nur über die IP ist ein Verdacht, kein Beweis (DHCP vergibt Adressen neu) —
        // deshalb ist die Voreinstellung dort "neu anlegen" und der Abgleich nur ein Hinweis.
        defaultMode: match ? (match.reason === "ip" ? "create" : "update") : "create",
        // Abgewählt kommen: Karteileichen (AD-Objekt seit über einem Jahr nicht angemeldet oder
        // deaktiviert) und alles, was die DHCP-Regel oben aussortiert hat.
        includeDefault: !(skipReason || d.disabled || (typeof d.inactiveDays === "number" && d.inactiveDays > 365)),
      };
    });

  let serverExisting = null;
  let users = [];
  if (windowsData) {
    const serverMatch = deviceMatch.matchExisting(windowsData.server, existingDevices);
    serverExisting = serverMatch ? { id: serverMatch.row.id, name: serverMatch.row.name, reason: serverMatch.reason } : null;
    users = windowsData.users.map((u) => ({
      ...u,
      alreadyExists: existingUserNames.has(u.benutzer.toLowerCase()),
      includeDefault: !(u.disabled || (typeof u.inactiveDays === "number" && u.inactiveDays > 365)),
    }));
  }

  // Doppel-Einträge, die schon vor diesem Import im Bestand lagen — im Review-Schritt mit angeboten,
  // weil genau dann jemand hinschaut (und weil ein Import auf einen doppelten Bestand draufzuspielen
  // die Verwirrung nur verdoppelt).
  const duplicateGroups = deviceMatch.findDuplicateGroups(existingDevices).map((g) => {
    const keeper = deviceMatch.pickKeeper(g.rows);
    return {
      reason: g.reason,
      keepId: keeper.id,
      rows: g.rows.map((r) => ({ id: r.id, name: r.name, ip_adresse: r.ip_adresse, mac_adresse: r.mac_adresse, geraetetyp: r.geraetetyp, os: r.os })),
    };
  });

  res.json({
    scriptVersion: windowsData ? windowsData.scriptVersion : null,
    server: windowsData ? windowsData.server : null,
    serverExisting,
    network: windowsData ? windowsData.network : null,
    users,
    devices,
    duplicateGroups,
    locations: locationsRes.rows,
    locationId,
  });
});

// Ein vorhandenes Gerät aus dem Import ergänzen/korrigieren, statt es zu überspringen (das war der
// bisherige Zustand: eine falsch dokumentierte IP blieb für immer falsch).
//
// Der Abgleich wird hier NEU gerechnet, nicht aus der Vorschau übernommen: zwischen Vorschau und
// Speichern kann sich die Zeile geändert haben — im selben Commit sogar garantiert, wenn vorher
// Doppel-Einträge zusammengeführt wurden (der erste Test hat genau das produziert: die
// zusammengeführte Bemerkung "Altlast aus 2019" wurde von einem "Ergänzen" überschrieben, das sich
// auf den leeren Vorher-Zustand bezog). Der Client schickt deshalb nur noch das Kandidaten-Gerät und
// die Entscheidungen zu den Konflikten; was daraus ein Füllen, ein Anhängen oder ein Überschreiben
// wird, entscheidet der Server am aktuellen Datenstand.
//
// Dadurch ist die Feld-Erlaubnisliste auch strukturell dicht: geschrieben wird ausschließlich, was
// diffFields liefert (siehe device-match.js) — Passwort, Benutzername, Standort-Zuordnung und Tags
// kann ein Import so gar nicht erreichen, egal was im Request steht.
async function applyImportUpdate(req, customerId, customerName, actor, id, candidate, rawChoices, sourcesLabel) {
  const { rows } = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [id, customerId]);
  if (rows.length === 0) return null;
  const existing = rows[0];
  const choices = rawChoices && typeof rawChoices === "object" ? rawChoices : {};
  const diff = deviceMatch.diffFields(candidate && typeof candidate === "object" ? candidate : {}, existing);
  const updates = {};
  const changes = [];
  for (const f of diff.fills) {
    updates[f.field] = f.value;
    changes.push(`${f.field}: — → ${f.value}`);
  }
  for (const a of diff.appends) {
    updates[a.field] = a.result;
    changes.push(`${a.field}: ergänzt um ${a.value}`);
  }
  for (const c of diff.conflicts) {
    // Voreinstellung ist die des Review-Fensters (Maschinenfelder: neuer Wert) — eine abweichende
    // Entscheidung des Nutzers kommt als explizites "old"/"new" mit.
    const choice = choices[c.field] || (c.defaultNew ? "new" : "old");
    if (choice !== "new") continue;
    updates[c.field] = c.newValue;
    changes.push(`${c.field}: ${c.oldValue} → ${c.newValue}`);
  }
  const names = Object.keys(updates);
  if (names.length === 0) return { ...existing, unchanged: true };
  const updated = await pool.query(
    `UPDATE general_devices SET ${names.map((f, i) => `${f} = $${i + 1}`).join(", ")} WHERE id = $${names.length + 1} RETURNING *`,
    [...names.map((f) => updates[f]), id]
  );
  await logAudit(pool, {
    customerId,
    customerName,
    entityType: "general_device",
    entityName: updated.rows[0].name || "Gerät",
    action: "updated",
    detail: `Import-Abgleich (${sourcesLabel}): ${changes.join(", ")}`,
    actor,
  });
  return updated.rows[0];
}

app.post("/api/customers/:id/combined-import/commit", async (req, res) => {
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const actor = currentUser(req);
  const body = req.body || {};
  // Zusammenführen legt Geräte in den Papierkorb — dasselbe Recht wie der eigene Merge-Endpunkt
  // (lib/permission-gates.js). Vor jedem Schreibschritt, damit kein halber Import entsteht.
  if (Array.isArray(body.merges) && body.merges.length > 0 && !requirePermission(req, res, "doku.delete")) return;
  let locationId = null;
  if (body.networkOverview && body.networkOverview.include) {
    locationId = await pickImportLocation(req, res, req.params.id);
    if (!locationId) return; // 409 with the location list already sent
  }
  const rtDevices = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "general-devices");
  const rtUsers = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "users");
  // See the Netzwerk-Scan commit route for the rule: picked Standort, else the only one, else null.
  const deviceLocationId = locationId || (await resolveLocationId(req.params.id, body.location_id));

  let serverDeviceId = "";
  let serverItem = null;
  const s = body.server || {};
  if (s.include) {
    if (s.existingId) {
      const { rows } = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [
        s.existingId,
        req.params.id,
      ]);
      if (rows.length > 0) {
        serverItem = maskSecret(rows[0], "passwort");
        serverDeviceId = String(rows[0].id);
      }
    } else {
      serverItem = await insertRecordRow(
        req,
        rtDevices,
        req.params.id,
        customerName,
        {
          ip_adresse: s.ip_adresse,
          name: s.name,
          geraetetyp: s.geraetetyp || "Server",
          standort: "",
          username: "",
          passwort: "",
          os: s.os,
          mac_adresse: "",
          bemerkungen: s.bemerkungen,
          anschaffungsdatum: importDate(s.anschaffungsdatum),
          linked_device_id: "",
          location_id: deviceLocationId,
        },
        actor,
        "Import via kombinierten Geräte-Import",
        { lenient: true }
      );
      serverDeviceId = String(serverItem.id);
    }
  }

  // Deliberately NOT linked to the server here (unlike the standalone Windows-Server-Import,
  // where every AD user links straight to the domain controller since there's no better target
  // available). Here a network-scan/RMM device list is typically also present, and a user's own
  // workstation (matched below via the RMM's "Letzte Anmeldung") is a far more useful link than
  // "everyone points at the DC" — so users start unlinked and only fall back to the server
  // afterwards if no per-device match was found for them.
  const usersIn = Array.isArray(body.users) ? body.users : [];
  const createdUsers = [];
  for (const u of usersIn) {
    if (!u.include) continue;
    const item = await insertRecordRow(
      req,
      rtUsers,
      req.params.id,
      customerName,
      {
        // Deliberately not defaulted to the server name (unlike Windows-Server-Import's own
        // commit route above) -- a non-blank geraet here would make insertRecordRow's own
        // autoLinkGeneralDevice auto-link straight to the server before the device loop below
        // ever gets a chance to link the user to their actual workstation instead.
        benutzer: u.benutzer,
        passwort: u.passwort || "",
        email: u.email,
        geraet: u.geraet || "",
        sonstiges: u.sonstiges,
        linked_general_device_id: "",
      },
      actor,
      "Import via kombinierten Geräte-Import",
      { lenient: true }
    );
    createdUsers.push(item);
  }

  if (locationId) {
    await upsertNetworkOverviewPartial(locationId, req.params.id, customerName, actor, body.networkOverview, "Import via kombinierten Geräte-Import");
  }

  // Username -> {id, hasLink} lookup for the RMM last-logon auto-link below, re-read fresh so it
  // includes both pre-existing users and the ones just created above in this same commit.
  const allUsersRes = await pool.query(`SELECT id, benutzer, linked_general_device_id FROM it_users WHERE customer_id = $1`, [
    req.params.id,
  ]);
  const usernameMap = new Map();
  for (const u of allUsersRes.rows) {
    usernameMap.set(normName(u.benutzer), { id: u.id, hasLink: !!String(u.linked_general_device_id || "").trim() });
  }
  // So the response (and the on-screen/print import summary built from it) reflects the links set
  // below rather than each user's stale just-inserted state.
  const createdUserById = new Map(createdUsers.map((u) => [u.id, u]));

  // Doppel-Einträge zuerst zusammenführen, dann importieren: sonst gleicht der Import gegen einen
  // Bestand ab, in dem dasselbe Gerät zweimal steht, und verteilt seine Korrekturen auf beide.
  const mergeResults = [];
  const mergeErrors = [];
  for (const m of Array.isArray(body.merges) ? body.merges : []) {
    const keepId = parseInt(m.keepId, 10);
    const dropIds = (Array.isArray(m.dropIds) ? m.dropIds : [])
      .map((v) => parseInt(v, 10))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== keepId);
    if (!Number.isInteger(keepId) || dropIds.length === 0) continue;
    // Ein Konflikt (zwei Geräte mit je eigenem Agenten …) hält den Import nicht auf: diese Gruppe
    // bleibt unzusammengeführt und wird in der Antwort genannt.
    try {
      const result = await mergeDeviceRows(req, req.params.id, keepId, dropIds);
      if (result) mergeResults.push(result);
    } catch (err) {
      if (!(err instanceof deviceMerge.MergeConflictError)) throw err;
      mergeErrors.push({ keepId, error: err.message });
    }
  }

  const devicesIn = Array.isArray(body.devices) ? body.devices : [];
  const createdDevices = [];
  const updatedDevices = [];
  // name (lowercased) -> id of every device this commit touched, so the Hyper-V VMs can be linked
  // to their host afterwards regardless of whether they were created now or already existed.
  const touchedByName = new Map();
  let autoLinkedCount = 0;
  for (const d of devicesIn) {
    if (!d.include) continue;
    const sourcesLabel = Array.isArray(d.sources) ? d.sources.join("+") : "?";
    if (d.mode === "update" && d.matchId) {
      const updated = await applyImportUpdate(
        req,
        req.params.id,
        customerName,
        actor,
        parseInt(d.matchId, 10),
        d.candidate,
        d.choices,
        sourcesLabel
      );
      // Target gone (merged away or deleted between preview and commit) — skipped on purpose rather
      // than created, which would reintroduce exactly the duplicate this whole flow exists to avoid.
      if (!updated) continue;
      if (!updated.unchanged) updatedDevices.push(updated);
      touchedByName.set(String(updated.name || "").toLowerCase(), updated.id);
      continue;
    }
    const item = await insertRecordRow(
      req,
      rtDevices,
      req.params.id,
      customerName,
      {
        ip_adresse: d.ip_adresse,
        name: d.name,
        geraetetyp: d.geraetetyp,
        standort: d.standort,
        username: "",
        passwort: "",
        os: d.os,
        mac_adresse: d.mac_adresse,
        bemerkungen: d.bemerkungen,
        anschaffungsdatum: importDate(d.anschaffungsdatum),
        linked_device_id: "",
        // Der vom RMM-Standort abgeleitete Vorschlag gewinnt vor dem pauschalen Import-Standort —
        // insertRecordRow prüft ohnehin, dass die Location zu diesem Kunden gehört.
        location_id: d.location_id || deviceLocationId,
      },
      actor,
      `Import via kombinierten Geräte-Import (${sourcesLabel})`,
      { lenient: true }
    );
    createdDevices.push(item);
    touchedByName.set(String(item.name || "").toLowerCase(), item.id);
    if (d.lastLogonUser) {
      const match = usernameMap.get(normName(d.lastLogonUser));
      if (match && !match.hasLink) {
        await pool.query(`UPDATE it_users SET linked_general_device_id = $1, geraet = $3 WHERE id = $2`, [
          String(item.id),
          match.id,
          item.name,
        ]);
        match.hasLink = true;
        autoLinkedCount++;
        const cu = createdUserById.get(match.id);
        if (cu) {
          cu.linked_general_device_id = String(item.id);
          cu.geraet = item.name;
        }
      }
    }
  }

  // Fallback: any created user still unlinked after the per-device pass above (no RMM last-logon
  // match — e.g. a shared/group account, or no RMM export was even uploaded) gets connected to
  // the server instead, same as the standalone Windows-Server-Import always does — better than
  // being left orphaned, just no longer the first choice now that a specific PC link is possible.
  if (serverDeviceId) {
    for (const cu of createdUsers) {
      const entry = usernameMap.get(normName(cu.benutzer));
      if (entry && !entry.hasLink) {
        await pool.query(
          `UPDATE it_users SET linked_general_device_id = $1, geraet = CASE WHEN geraet = '' THEN $3 ELSE geraet END WHERE id = $2`,
          [serverDeviceId, entry.id, serverItem ? serverItem.name : ""]
        );
        entry.hasLink = true;
        cu.linked_general_device_id = serverDeviceId;
        if (!cu.geraet && serverItem) cu.geraet = serverItem.name;
      }
    }
  }

  // Hyper-V-VMs mit ihrem Host verknüpfen (device_relations, Label "hostet") — der Grund, warum VMs
  // überhaupt als eigene Geräte importiert werden statt als Zeile in den Bemerkungen des Hosts.
  // Braucht beide Seiten als echte Zeilen, läuft deshalb erst hier, nachdem alles angelegt wurde.
  let vmLinks = 0;
  if (serverDeviceId) {
    for (const d of devicesIn) {
      if (!d.include || !d.isVm) continue;
      const vmId = touchedByName.get(String(d.name || "").toLowerCase());
      if (!vmId || String(vmId) === String(serverDeviceId)) continue;
      const ins = await pool.query(
        `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by) VALUES ($1, $2, 'hostet', $3)
         ON CONFLICT (general_device_id, related_device_id, label) DO NOTHING RETURNING id`,
        [parseInt(serverDeviceId, 10), vmId, actor]
      );
      if (ins.rows.length > 0) vmLinks++;
    }
  }

  res.status(201).json({
    server: serverItem,
    users: createdUsers,
    devices: createdDevices,
    updatedDevices,
    merges: mergeResults,
    mergeErrors,
    vmLinks,
    autoLinkedCount,
  });
});

registerRecordType(app, {
  table: "it_users",
  urlSegment: "users",
  fields: ["benutzer", "passwort", "email", "geraet", "sonstiges", "linked_general_device_id"],
  encryptedField: "passwort",
  // entityType "user" (attachments.entity_type, audit entity_type, relations a_type/b_type) ist
  // historisch kürzer als der Tabellenname — taggable "it_user" (tag_assignments.entity_type, seit
  // Runde 3 Task 2) folgt dagegen der neueren Konvention "Tabellenname im Singular". Zwei
  // verschiedene Zeichenketten für dieselbe Zeile, beide fest und je an ihrer eigenen Stelle
  // benutzt — keine der beiden ist ein Tippfehler.
  entityType: "user",
  entityLabel: "Benutzer",
  nameField: "benutzer",
  secret: true,
  taggable: "it_user",
});

// Retroactive bulk version of autoLinkGeneralDevice — a "Geräte automatisch verknüpfen" button on
// the Benutzer-Tab runs this once over every already-existing, still-unlinked user (e.g. the 34
// users a Windows-Server-Import's Excel/Re-Scan sibling created before this feature existed, or
// any manually-typed "Gerät" text that happens to now match a device documented afterwards).
// Same exact/unambiguous-substring matching rule, never overrides an existing link.
app.post("/api/customers/:id/users/auto-link-devices", async (req, res) => {
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const devicesRes = await pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1`, [req.params.id]);
  const devices = devicesRes.rows;
  const usersRes = await pool.query(
    `SELECT id, geraet FROM it_users WHERE customer_id = $1 AND (linked_general_device_id IS NULL OR linked_general_device_id = '') AND geraet <> ''`,
    [req.params.id]
  );
  let linked = 0;
  for (const u of usersRes.rows) {
    const target = normName(u.geraet);
    if (!target) continue;
    let match = devices.find((d) => normName(d.name) === target);
    if (!match) {
      const candidates = devices.filter((d) => {
        const dn = normName(d.name);
        return dn && (target.includes(dn) || dn.includes(target));
      });
      if (candidates.length === 1) match = candidates[0];
    }
    if (!match) continue;
    await pool.query(`UPDATE it_users SET linked_general_device_id = $1 WHERE id = $2`, [String(match.id), u.id]);
    linked++;
  }
  if (linked > 0) {
    await logAudit(pool, {
      customerId: req.params.id,
      customerName,
      entityType: "user",
      entityName: customerName,
      action: "updated",
      detail: `Automatische Geräte-Verknüpfung: ${linked} Benutzer verknüpft`,
      actor: currentUser(req),
    });
  }
  res.json({ linked, checked: usersRes.rows.length });
});

// Zugänge (Migration 021, Spezifikation 2026-09-22-doku-runde3 §4.2). Den früheren eigenen
// Datensatztyp `providers` gibt es nicht mehr: ein Provider ist ein Zugang der Kategorie
// "provider", mit `kundennummer` als eigenem Feld. Die Routen /api/customers/:id/providers und
// /api/providers/:id sind damit weg (404) — der Alias im Excel-Import unten bleibt.
registerRecordType(app, {
  table: "access_credentials",
  urlSegment: "access-credentials",
  fields: ["anwendung", "portal", "benutzer", "passwort", "bemerkung", "rotation_interval_days", "kategorie", "kundennummer"],
  encryptedField: "passwort",
  entityType: "access_credential",
  entityLabel: "Zugang",
  nameField: "anwendung",
  secret: true,
  numberFields: ["rotation_interval_days"],
  enumFields: ["kategorie"],
  rotationTracking: true,
  taggable: "access_credential",
});

registerRecordType(app, {
  table: "licenses",
  urlSegment: "licenses",
  fields: ["produkt", "lizenz", "ablaufdatum", "sonstiges", "installiert_auf", "bemerkung_user_passwort"],
  dateFields: ["ablaufdatum"],
  encryptedField: "bemerkung_user_passwort",
  entityType: "license",
  entityLabel: "Lizenz",
  nameField: "produkt",
  secret: true,
  taggable: "license",
});

// Passwort-Einzelabruf + Passwort-Historie (secret-routes.js) — erst hier, weil die Routen je
// geheimem Datensatztyp aus der jetzt gefüllten RECORD_TYPE_REGISTRY entstehen.
const secretRouteInfo = secretRoutes.register(app, { pool, requirePermission, logAudit, currentUser, registry: RECORD_TYPE_REGISTRY, rateLimit });

// Offboarding: Techniker scheidet aus, Kunde kündigt (Paket rmm-p1-offboarding, offboarding-routes.js).
// Braucht die Geheimnis-Arten aus secret-routes (welcher Datensatz wurde aufgedeckt) — deshalb hier.
require("./offboarding-routes").register(app, {
  pool, isAdminReq, logAudit, currentUser, mesh: meshClient, meshUsers,
  secretKinds: secretRouteInfo.kinds,
  fetchUsers: () => require("./lib/settings-users").fetchUsers(),
  fetchExternal: require("./offboarding-routes").externalFetcher(),
});

// Papierkorb-Routen (Migration 021, Spezifikation Runde 3 §4.2): einmal registriert, nachdem alle
// fünf registerRecordType()-Aufrufe RECORD_TYPE_REGISTRY gefüllt haben — die relationType-Zuordnung
// (a_type/b_type-Wert aus relations, z. B. access_credentials→"credential") lebt in trash.js selbst
// und wird hier nur je Tabelle angehängt.
trash.registerTrashRoutes(app, {
  pool,
  logAudit,
  currentUser,
  registry: RECORD_TYPE_REGISTRY.map((rt) => ({
    table: rt.table,
    entityType: rt.entityType,
    entityLabel: rt.entityLabel,
    nameField: rt.nameField,
    taggable: rt.taggable,
    relationType: trash.RELATION_TYPE_BY_TABLE[rt.table] || null,
  })),
});

// --- Bulk-Import aus alten Excel-Vorlagen ---
// Scope decision: only the flat record-list types (general_devices/users/access-credentials/
// licenses), NOT network_overview — that's a single per-customer form, already
// fast to fill by hand, so a bulk importer adds no real value there. The admin explicitly picks
// which record type + which uploaded file map together (no auto-detection of "which sheet is
// which") — see bulk-import.js's header comment for why, and expect FIELD_ALIASES there to need
// real-world tweaking the first time this runs against an actual filled template, the same way
// import-scan.js needed adjustment after its first real Advanced IP Scanner export.
// Alias-Segmente: ein Datentyp, den es als Reiter nicht mehr gibt, dessen Excel-Vorlage aber noch
// in Umlauf ist. `providers` ist der einzige (Migration 021) — die Vorlage „Provider" wird zu
// Zugängen der Kategorie `provider`, die Spaltennamen der alten Vorlage (Anbieter, Benutzername,
// Link, Sonstiges) fängt FIELD_ALIASES in bulk-import.js ab. `defaults` gewinnt gegen den
// Dateiinhalt: eine Provider-Vorlage bringt ausschließlich Provider mit.
const BULK_IMPORT_ALIASES = {
  providers: { urlSegment: "access-credentials", defaults: { kategorie: "provider" } },
};

function bulkImportTarget(urlSegment) {
  const alias = BULK_IMPORT_ALIASES[urlSegment];
  const rt = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === (alias ? alias.urlSegment : urlSegment));
  if (!rt) return null;
  const defaults = alias ? alias.defaults : {};
  // Ein vorbelegtes Feld taucht in der Vorschau nicht als Spalte auf — es ist keine Entscheidung,
  // die der Administrator in der Tabelle noch treffen könnte.
  return { rt, defaults, fields: rt.fields.filter((f) => !(f in defaults)) };
}

// Meldungen für die Vorschau: je Zeile und Aufzählungsspalte ein Eintrag, wenn der Wert aus der
// Datei nicht in der festen Werteliste steht. `value` ist der Zellwert, den die Vorschau ohnehin
// schon in derselben Antwort mitschickt — hier kommt nichts dazu, was nicht ohnehin zurückginge.
// `row` ist der Index in `rows` (0-basiert), also genau die Zeile, die die Oberfläche anzeigt.
function enumPreviewErrors(target, rows) {
  const felder = target.fields.filter((f) => target.rt.enumFields.includes(f));
  if (felder.length === 0) return [];
  const out = [];
  rows.forEach((row, index) => {
    for (const f of felder) {
      try {
        enumFieldValue(f, row[f]);
      } catch (err) {
        if (err.status !== 400) throw err;
        out.push({ row: index, field: f, value: String(row[f] ?? ""), error: err.message });
      }
    }
  });
  return out;
}

// Fehler beim Lesen der Datei → Antwort. bulk-import.js markiert eigene, inhaltsfreie Meldungen
// (Grenzen, Zip-Prüfung) mit err.userFacing; alles andere ist ein interner ExcelJS-Fehler, der
// allgemein bleibt, weil seine Meldung Bibliotheksdetails enthalten könnte. Nie den Dateiinhalt loggen.
function sendExcelReadError(res, err, label) {
  console.error(label, err.userFacing ? err.message : err);
  const msg = err.userFacing ? err.message : "Excel-Datei konnte nicht gelesen werden. Ist es eine gültige .xlsx-Datei?";
  res.status(400).json({ error: msg });
}

app.post(`/api/customers/:id/bulk-import/:urlSegment/preview`, rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
  const target = bulkImportTarget(req.params.urlSegment);
  if (!target) return res.status(404).json({ error: "Unbekannter Datentyp" });
  if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
  try {
    // Unlike the global-search endpoint, the encrypted field IS included here — we're populating
    // it (e.g. a password column), not searching ciphertext. It gets encrypted at commit time by
    // insertRecordRow, same as a manually-typed entry; the preview just shows it in the clear
    // while the admin still has a chance to review/correct it before that happens.
    // Das URL-Segment wählt das passende Blatt der Mappe (Blattname, sonst Überschriften).
    const result = await parseBulkImport(req.file.buffer, target.fields, req.params.urlSegment);
    // Aufzählungsspalten schon in der Vorschau prüfen. Der Commit lehnt einen falschen Wert
    // ohnehin ab (enumFieldValue, 400) — aber erst, nachdem die Zeilen davor schon geschrieben
    // sind. Hier steht noch nichts in der Datenbank, und der Administrator sieht, WELCHE Zeile
    // er korrigieren muss, statt nur „irgendwo war eine ungültige Kategorie".
    result.fieldErrors = enumPreviewErrors(target, result.rows);
    res.json(result);
  } catch (err) {
    sendExcelReadError(res, err, "bulk-import preview error");
  }
});

// Prüft alle Zeilen eines Datentyps VOR dem ersten INSERT (Tiefen-Audit A1, Befund 1): ein
// unmögliches Datum in Zeile 40 soll nicht 39 geschriebene Zeilen hinterlassen. Eindeutige Felder
// (VLAN-ID) ebenso: gegen den Bestand UND innerhalb der Datei — sonst bräche der Import an der
// zweiten „VLAN 10" mitten im Lauf ab (Sicherheits-Review doku-passwort). Wirft 400 mit Zeilennummer.
async function validateBulkRows(target, customerId, rows, prefix = "") {
  const seenUnique = new Map();
  for (let i = 0; i < rows.length; i++) {
    try {
      validateRecordFields(target.rt, rows[i]);
      const merged = { ...rows[i], ...target.defaults };
      const uniqueValues = {};
      for (const f of target.rt.uniqueFields || []) {
        const kind = target.rt.fieldKinds[f];
        const v = kind ? typedFieldValue(f, kind, merged[f]) : String(merged[f] ?? "").trim();
        if (v === "") continue;
        const key = `${f}:${v}`;
        if (seenUnique.has(key)) {
          const err = new Error(`${TYPED_FIELD_LABELS[f] || f} ${v} steht schon in Zeile ${seenUnique.get(key)} dieser Datei.`);
          err.status = 400;
          throw err;
        }
        seenUnique.set(key, i + 1);
        uniqueValues[f] = v;
      }
      await assertUniqueInCustomer(target.rt, customerId, uniqueValues, null);
    } catch (err) {
      if (err && err.status === 400) {
        const wrapped = new Error(`${prefix}Zeile ${i + 1}: ${err.message}`);
        wrapped.status = 400;
        throw wrapped;
      }
      throw err;
    }
  }
}

app.post(`/api/customers/:id/bulk-import/:urlSegment/commit`, async (req, res) => {
  const target = bulkImportTarget(req.params.urlSegment);
  if (!target) return res.status(404).json({ error: "Unbekannter Datentyp" });
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  if (rows.length === 0) return res.status(400).json({ error: "Keine Zeilen zum Importieren" });
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const actor = currentUser(req);
  try {
    await validateBulkRows(target, req.params.id, rows);
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  }
  const items = [];
  try {
    for (const row of rows) {
      items.push(
        await insertRecordRow(req, target.rt, req.params.id, customerName, { ...row, ...target.defaults }, actor, "Import via Excel-Vorlage")
      );
    }
  } catch (err) {
    // Ein abgelehntes Feld (z. B. eine unbekannte Kategorie) ist eine 400 mit eigener Meldung,
    // kein 500er — die schon geschriebenen Zeilen bleiben stehen, genau wie bisher bei jedem
    // anderen Fehler mitten im Import (der Import ist bewusst keine Transaktion: der
    // Administrator sieht in der Antwort, wie weit er gekommen ist).
    if (sendFieldError(res, err)) return;
    throw err;
  }
  res.status(201).json({ items });
});

// --- Gesamt-Import einer Excel-Mappe (2026-09-29) ---
// Eine Datei, alle Blätter: Geräte, Benutzer, Provider, Zugangsdaten, Lizenzen und die
// Netzwerkangaben aus dem Kopf des Geräteblatts in EINER Vorschau. Gelesen wird lokal
// (bulk-import.js) — kein Zellwert geht an einen externen Dienst. Die Netzwerkangaben speichert die
// Oberfläche danach über PUT /api/locations/:id/network-overview (dort Prüfung + Passwort-Verlauf).
const BULK_ALL_KEYS = ["general-devices", "users", "providers", "access-credentials", "licenses"];
const BULK_ALL_LABELS = { "general-devices": "Geräte", users: "Benutzer", providers: "Provider", "access-credentials": "Zugänge", licenses: "Lizenzen" };

app.post(`/api/customers/:id/bulk-import-all/preview`, rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
  const targets = Object.fromEntries(BULK_ALL_KEYS.map((k) => [k, bulkImportTarget(k)]).filter(([, t]) => t));
  try {
    const parsed = await parseWorkbook(req.file.buffer, Object.fromEntries(Object.entries(targets).map(([k, t]) => [k, t.fields])));
    for (const section of parsed.sections) section.fieldErrors = enumPreviewErrors(targets[section.key], section.rows);
    res.json(parsed);
  } catch (err) {
    sendExcelReadError(res, err, "bulk-import-all preview error");
  }
});

// { sections: [{ key, rows }] } — erst ALLE Abschnitte prüfen, dann schreiben. Die Reihenfolge ist
// die der Datentypen oben: Geräte vor Benutzern, damit „Gerät" eines Benutzers das eben
// angelegte Gerät finden kann (autoLinkGeneralDevice in insertRecordRow).
app.post(`/api/customers/:id/bulk-import-all/commit`, async (req, res) => {
  const input = Array.isArray(req.body.sections) ? req.body.sections : [];
  const sections = [];
  for (const s of input) {
    const target = s && BULK_ALL_KEYS.includes(s.key) ? bulkImportTarget(s.key) : null;
    if (!target) return res.status(400).json({ error: "Unbekannter Datentyp" });
    const rows = Array.isArray(s.rows) ? s.rows.filter((r) => r && typeof r === "object") : [];
    if (rows.length) sections.push({ key: s.key, target, rows });
  }
  if (sections.length === 0) return res.status(400).json({ error: "Keine Zeilen zum Importieren" });
  sections.sort((a, b) => BULK_ALL_KEYS.indexOf(a.key) - BULK_ALL_KEYS.indexOf(b.key));
  const customerName = await customerNameOf(req.params.id);
  if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const actor = currentUser(req);
  try {
    for (const s of sections) await validateBulkRows(s.target, req.params.id, s.rows, `${BULK_ALL_LABELS[s.key]}, `);
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  }
  const result = {};
  try {
    for (const s of sections) {
      result[s.key] = [];
      for (const row of s.rows) {
        result[s.key].push(
          await insertRecordRow(req, s.target.rt, req.params.id, customerName, { ...row, ...s.target.defaults }, actor, "Import via Excel-Mappe")
        );
      }
    }
  } catch (err) {
    if (sendFieldError(res, err)) return;
    throw err;
  }
  res.status(201).json({ items: result });
});

// Global, cross-customer view — everything expiring within `days` (default 60, generous enough to
// give a technician real lead time) OR already expired, oldest/most-urgent first. Deliberately
// view-only: no email/Slack alerting infra exists yet (see the security audit's D4 note), this is
// a dashboard you check, same posture as lookup's SSL-Watchlist.
//
// Als eigene Funktion, weil das Ablauf-Dashboard (GET /api/ablauf in assets-routes.js) dieselben
// Zeilen braucht und diese Abfrage nicht ein zweites Mal abgeschrieben werden soll — mitsamt ihrem
// Schutz gegen krumme Freitext-Datumsangaben, der genau einmal richtig sein muss.
// `customerId` ist optional: ohne ihn über alle Kunden, mit ihm über einen. `activeOnly`
// (Fristen-Erinnerungen, Welle 3 Paket I): zusätzlich inaktive Kunden ausschließen — s. die gleiche
// Begründung bei assetsRoutes.expiringAssets. Nicht gesetzt lässt das bestehende Verhalten (Digest,
// /api/ablauf, /api/licenses/expiring) unverändert.
async function expiringLicenseRows(days, customerId, activeOnly) {
  const params = [days];
  let filter = "";
  if (customerId) {
    params.push(customerId);
    filter = ` AND l.customer_id = $${params.length}`;
  }
  // ablaufdatum is free-text (it rides the same generic string CRUD path as every other field —
  // see registerRecordType's header comment), so a stray non-date value must be excluded here
  // rather than cast: an unfiltered ::date cast previously meant one bad row anywhere would 500
  // this cross-customer view for every customer, not just the one with the bad entry.
  const { rows } = await pool.query(
    `SELECT l.id, l.produkt, l.lizenz, l.ablaufdatum, l.installiert_auf, c.id AS customer_id, c.name AS customer_name
     FROM licenses l JOIN customers c ON c.id = l.customer_id
     WHERE ${fieldValidate.safeDateSql("l.ablaufdatum")} <= (now() + ($1 || ' days')::interval)::date
       AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}
     ORDER BY l.ablaufdatum ASC`,
    params
  );
  return rows;
}

app.get("/api/licenses/expiring", async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 60, 1), 365);
  res.json({ items: await expiringLicenseRows(days, null) });
});

// Erneuerungs-Erinnerung für Zugangsdaten (Auftrag Punkt 2): dieselbe Idee wie
// expiringLicenseRows oben, aber ohne Freitext-Datum — die Fälligkeit wird aus last_rotated_at
// (oder ersatzweise created_at, wenn noch nie rotiert wurde) plus rotation_interval_days
// errechnet. Nur Datensätze mit gesetztem Intervall liefern überhaupt eine Zeile: ein Zugangsdaten-
// Eintrag ohne Intervall soll nicht als "läuft nie ab" erscheinen, sondern einfach gar nicht in
// dieser Liste. to_char statt eines rohen DATE-Werts, damit das Ergebnis genau wie ablaufdatum ein
// ISO-String ist (assets.daysUntil erwartet das, siehe assets-routes.js).
async function expiringCredentialRows(days, customerId, activeOnly) {
  const params = [days];
  let filter = "";
  if (customerId) {
    params.push(customerId);
    filter = ` AND a.customer_id = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT a.id, a.anwendung, a.rotation_interval_days, c.id AS customer_id, c.name AS customer_name,
            to_char(COALESCE(a.last_rotated_at, a.created_at)::date + (a.rotation_interval_days || ' days')::interval, 'YYYY-MM-DD') AS rotate_date
     FROM access_credentials a JOIN customers c ON c.id = a.customer_id
     WHERE a.rotation_interval_days IS NOT NULL
       AND (COALESCE(a.last_rotated_at, a.created_at)::date + (a.rotation_interval_days || ' days')::interval)::date
             <= (now() + ($1 || ' days')::interval)::date
       AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}
     ORDER BY rotate_date ASC`,
    params
  );
  return rows;
}

// --- Globale Suche (über alle Kunden) ---
// Searches every record type's own non-encrypted columns (never the encrypted one — it's
// ciphertext, searching it would be meaningless and would also mean decrypting every row just to
// filter, which this deliberately avoids) plus rack devices and customers themselves. Column
// names come only from RECORD_TYPE_REGISTRY (our own hardcoded config, populated at startup by
// registerRecordType — never request input) before ever reaching SQL text; the search term itself
// is always a parameterized placeholder.
// Als eigene Funktion statt nur als Routenrumpf (Ops-Console 2026-09-22, Sicherheitsbericht 3.3):
// GET /api/internal/search des Kundenstamms muss GENAU diese Suche benutzen und nicht eine zweite
// danebenstellen — die Redaktion für die Console (keine Zugangsdaten, keine Hardware-Kennungen)
// sitzt danach in central-customers.js' redactConsoleSearch, nicht in einer Parallelabfrage.
async function globalSearch(q, { includeAgents = false } = {}) {
  if (String(q || "").trim().length < 2) return [];
  // Audit 2026-09-23: % und _ aus der Eingabe sind Text, keine Platzhalter; Länge begrenzt.
  const like = `%${String(q).trim().slice(0, 200).replace(/[\\%_]/g, (c) => "\\" + c)}%`;
  const results = [];

  const customerRows = await pool.query(
    `SELECT id, name FROM customers WHERE deleted_at IS NULL AND (name ILIKE $1 OR notes ILIKE $1) LIMIT 10`,
    [like]
  );
  customerRows.rows.forEach((c) =>
    results.push({ type: "Kunde", label: c.name, customerId: c.id, customerName: c.name, link: `/kunden/${c.id}` })
  );

  const deviceRows = await pool.query(
    `SELECT d.id, d.name, r.id AS rack_id, r.customer_id, c.name AS customer_name
     FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
     WHERE d.name ILIKE $1 LIMIT 10`,
    [like]
  );
  deviceRows.rows.forEach((d) =>
    results.push({
      type: "Rack-Gerät",
      label: d.name,
      customerId: d.customer_id,
      customerName: d.customer_name,
      link: searchLinks.rackDeviceHitLink(d.customer_id, d.id),
    })
  );

  for (const rt of RECORD_TYPE_REGISTRY) {
    // intFields are real INTEGER columns (general_devices.location_id), and "col ILIKE $1" against
    // one is a Postgres type error that would take the whole search down — they carry no
    // searchable text anyway (the Standort's *name* is found via the Kunde/Standort itself).
    // enumFields (access_credentials.kategorie) fliegen aus demselben Grund raus, aus dem sie eine
    // feste Werteliste haben: sie sind Einordnung, kein Text. „portal" als Suchwort brächte sonst
    // jeden Zugang dieser Kategorie als Treffer und verdeckte den einen, der wirklich gemeint war.
    const searchableFields = rt.fields.filter(
      (f) => f !== rt.encryptedField && !rt.intFields.includes(f) && !rt.numberFields.includes(f) && !rt.enumFields.includes(f)
    );
    if (searchableFields.length === 0) continue;
    // Every field must stay qualified with "t." here — several of these tables have their own
    // "name"-ish column that collides with customers.name once joined (crashed the whole process
    // the first time this shipped: an unqualified "name ILIKE $1" against general_devices was
    // ambiguous against customers.name, and Express 4 doesn't catch a rejected async handler, so
    // the uncaught error took the entire service down, not just this one request).
    const whereClause = searchableFields.map((f) => `t.${f} ILIKE $1`).join(" OR ");
    const { rows } = await pool.query(
      `SELECT t.id, t.customer_id, t.${rt.nameField} AS name, c.name AS customer_name
       FROM ${rt.table} t JOIN customers c ON c.id = t.customer_id AND c.deleted_at IS NULL
       WHERE ${whereClause} LIMIT 10`,
      [like]
    );
    rows.forEach((r) =>
      results.push({
        type: rt.entityLabel,
        // Der stabile Bezeichner neben der (übersetzbaren, umbenennbaren) Beschriftung: die
        // Redaktion für die Ops-Console sperrt danach, nicht nach `type` — eine Umbenennung des
        // Reiters darf den Riegel aus Sicherheitsbericht 3.3 nicht öffnen. Er verlässt doku nie:
        // consoleSearchResult() in central-customers.js baut die Antwort aus einer festen
        // Feldliste, in der `entityType` nicht vorkommt.
        entityType: rt.entityType,
        label: r.name,
        customerId: r.customer_id,
        customerName: r.customer_name,
        // Opens straight into the matching tab instead of always defaulting to Netzwerk-Übersicht,
        // so a "Zugangsdaten"-Treffer doesn't leave the user hunting for it themselves.
        // IT-Dokumentation lives at /kunden/:id/it-doku again (2026-09-15) — the bare /kunden/:id
        // is the Kunden-Dashboard, which is not where a specific record hit belongs.
        // VLANs sind die eine Ausnahme: sie sind seit 2026-09-15 KEIN Reiter der
        // IT-Dokumentation mehr, sondern eine eigene Seite (app.js, renderVlansPage). Ein
        // `?tab=vlans` landete deshalb stillschweigend auf dem Vorgabereiter Netzwerk — der
        // Treffer war sichtbar, führte aber nirgendwohin.
        // Geräte führen direkt auf die Geräteseite (lib/search-links.js).
        link: searchLinks.recordHitLink(rt.urlSegment, r.customer_id, r.id),
      })
    );
  }

  // Vertiefte Gerätesuche (Paket rl-suche-bericht): Geräte, die nur über MAC (aa:bb wie AA-BB wie aabb),
  // Tag, und mit rmm.view auch Seriennummer, Agent-Hostname oder angemeldeten Benutzer passen. Die
  // Registry-Suche oben fand sie nicht; was sie schon fand (gleicher Link), steht nicht doppelt da.
  // Zeile: Kunde · Gerät · Treffergrund (matchReason, in der Console-Antwort als „Treffer: …").
  try {
    const known = new Set(results.filter((r) => r.entityType === "general_device").map((r) => r.link));
    for (const d of await deviceSearchQueries.extraDeviceHits(pool, q, { rmm: includeAgents, serial: includeAgents })) {
      const link = searchLinks.recordHitLink("general-devices", d.customer_id, d.id);
      if (known.has(link)) continue;
      results.push({ type: "Gerät", entityType: "general_device", label: d.name, customerId: d.customer_id, customerName: d.customer_name, link, matchReason: d.match_reason });
    }
  } catch (err) {
    console.error("Zusatzsuche Geräte fehlgeschlagen:", err.message);
  }

  // Reine Agent-Geräte (Nutzermeldung 2026-09-29): ein Rechner, der nur als RMM-Agent existiert, hat
  // keine general_devices-Zeile und blieb deshalb unauffindbar. Nur Agenten OHNE verknüpftes
  // Doku-Gerät (sonst doppelte Treffer neben dem Gerät) und nicht gesperrt/deinstalliert (die
  // Geräteliste zeigt sie ebenfalls nicht, device-list-merge.js). Nur mit dem Recht rmm.view; die
  // Console-Suche fragt ohne Nutzer und schließt sie aus. Nur der Hostname — keine Kennungen.
  if (includeAgents) {
    try {
      const { rows } = await pool.query(
        `SELECT a.id, a.customer_id, a.hostname, c.name AS customer_name
         FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
         WHERE a.general_device_id IS NULL AND a.status NOT IN ('revoked', 'disabled') AND a.revoked_at IS NULL
           AND a.hostname ILIKE $1
         ORDER BY lower(a.hostname) LIMIT 10`,
        [like]
      );
      rows.forEach((a) =>
        results.push({
          type: "Gerät (Agent)",
          label: a.hostname,
          customerId: a.customer_id,
          customerName: a.customer_name,
          link: searchLinks.agentHitLink(a.customer_id, a.id),
        })
      );
    } catch (err) {
      console.error("Agent-Suche fehlgeschlagen:", err.message);
    }
  }

  // Kundendokumente (2026-09-21): echte Volltextsuche über Titel UND Text, nicht ILIKE wie oben —
  // ein Dokument ist Fließtext, und "Backup" soll auch "Backups" und "Backup-Konzept" finden. Der
  // GIN-Index aus Migration 014 trägt das; siehe documents-routes.js, searchDocuments.
  try {
    for (const hit of await documentsRoutes.searchDocuments(pool, q, 10)) results.push(hit);
  } catch (err) {
    // Die Suche darf an einem Teilbereich nicht ganz scheitern: die übrigen Treffer stehen schon.
    console.error("Dokumentsuche fehlgeschlagen:", err.message);
  }

  // Flexible Assets (2026-09-21): ebenfalls echte Volltextsuche, über Name UND alle Feldwerte —
  // ein Asset hat keine festen Spalten, die man wie oben einzeln mit ILIKE abfragen könnte. Der
  // GIN-Index aus Migration 015 trägt das; siehe assets-routes.js, searchAssets.
  try {
    for (const hit of await assetsRoutes.searchAssets(pool, q, 10)) results.push(hit);
  } catch (err) {
    console.error("Asset-Suche fehlgeschlagen:", err.message);
  }

  return results.slice(0, 60);
}

// Strg+K (Befehlspalette des Kundenstamms): der Aufrufer reist als X-Console-Actor/-Groups mit.
// Dieselbe Rechteberechnung wie getPermissions() (Gruppen + Rolle aus den Einstellungen,
// fail-closed) — nur für die reinen Agent-Treffer, die sonst an rmm.view hängen.
async function consoleMayViewAgents(req) {
  // Nutzer/Gruppen nur vom Kundenstamm (Dienst-Token iss customers; im Übergang wie bisher).
  if (!serviceAuth.trustCallerContext(req, ["customers"])) return false;
  const username = headerUtf8(req, "X-Console-Actor");
  if (!username) return false;
  const rawGroups = req.header("X-Console-Groups") || "";
  const view = { header: (name) => (/^x-authentik-groups$/i.test(name) ? rawGroups : "") };
  if (!headerUtf8(view, "X-Authentik-Groups").split("|").includes("admins")) {
    try {
      view.rolePerms = await stackPerms.permissionsFor(username);
    } catch {
      view.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
    }
  }
  return hasPermission(view, "rmm.view");
}

// Dieselbe Rechteberechnung für „Verknüpft" (Paket objektref): die ganze Rechtemenge des Aufrufers
// oder null, wenn keiner genannt ist oder er doku gar nicht sehen darf (admins/tool-doku, zweiter
// Filter neben dem des Kundenstamms). Fail-closed wie getPermissions().
async function consolePermissionSet(req) {
  // Nutzer-Kopfzeilen gelten nur vom Kundenstamm (Paket service-auth, wie consoleMayViewAgents).
  if (!serviceAuth.trustCallerContext(req, ["customers"])) return null;
  return permissionSetFor(headerUtf8(req, "X-Console-Actor"), req.header("X-Console-Groups") || "");
}

// Gerätekarte der Ticketakte (Paket rmm-im-ticket): dieselbe Rechtemenge, nur kommt der Nutzer von
// tickets als ?user= (seine Gruppen als X-Console-Groups) — und nur tickets darf ihn benennen.
async function briefPermissionSet(req) {
  if (!serviceAuth.trustCallerContext(req, ["tickets"])) return null;
  return permissionSetFor(String((req.query && req.query.user) || "").trim().slice(0, 150), req.header("X-Console-Groups") || "");
}

// Öffentliche API (lib/rmm-api.js): Rechte des Schlüssel-Besitzers genau so, wie getPermissions()
// sie für dieselbe Anfrage über die eigene App (Nutzer ohne Gruppen) rechnet — Rolle aus den
// Einstellungen, sonst Standard-Rolle; fail-closed. Nie der Admin-Bypass (Gruppen sind ohne
// Anmeldung nicht prüfbar, wie bei den Schlüsseln in tickets).
async function apiOwnerPermissions(username) {
  const view = { header: () => "" };
  try {
    view.rolePerms = await stackPerms.permissionsFor(String(username || ""));
  } catch {
    view.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
  }
  return getPermissions(view).set;
}

async function permissionSetFor(username, rawGroups) {
  if (!username) return null;
  const view = { header: (name) => (/^x-authentik-groups$/i.test(name) ? rawGroups : "") };
  const groups = headerUtf8(view, "X-Authentik-Groups").split("|").filter(Boolean);
  if (!groups.includes("admins") && !groups.includes("tool-doku")) return null;
  if (!groups.includes("admins")) {
    try {
      view.rolePerms = await stackPerms.permissionsFor(username);
    } catch {
      view.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
    }
  }
  return getPermissions(view).set;
}

app.get("/api/search", async (req, res) => {
  res.json({ results: await globalSearch(req.query.q, { includeAgents: hasPermission(req, "rmm.view") }) });
});

// --- Audit log ---

const AUDIT_LOG_PAGE_SIZE = 100;

app.get("/api/audit-log", async (req, res) => {
  const customerId = req.query.customer_id ? parseInt(req.query.customer_id, 10) : null;
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const requestId = String(req.query.request_id || "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64);
  const where = [];
  const params = [];
  if (customerId) { params.push(customerId); where.push(`customer_id = $${params.length}`); }
  if (requestId) { params.push(requestId); where.push(`request_id = $${params.length}`); }
  params.push(AUDIT_LOG_PAGE_SIZE, offset);
  const { rows } = await pool.query(
    `SELECT * FROM audit_log ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  // source_ip nur fuer Admins (Kap. 163: Herkunftsdaten sind personenbeziehbar).
  if (!isAdminReq(req)) for (const r of rows) r.source_ip = "";
  res.json({ entries: rows, hasMore: rows.length === AUDIT_LOG_PAGE_SIZE });
});

// --- Ops assistant ---
// The assistant only ever proposes a structured action; it never executes anything itself. The
// widget (shared/assistant-widget.js) calls the real REST endpoint on confirm, from the user's own
// already-authenticated browser — identical to a manual UI action, so it inherits every existing
// validation/audit/permission path with no separate privileged code path of its own. The one thing
// this endpoint controls (and the model never does) is which real endpoint a given action maps to.
//
// `risk` (Vertrag 2.4, 2026-09-22) reist mit dem Vorschlag zum Widget: `read` darf ohne
// Rückfrage ausgeführt werden (es liest nur), `write` braucht die normale Bestätigung,
// `critical` verlangt die ausgeschriebene Eingabe „AUSFÜHREN". Es ist eine Anzeige-Angabe —
// entschieden wird weiterhin ausschließlich serverseitig an der echten Route.
const ASSISTANT_ACTIONS = {
  create_connection: { method: "POST", path: () => "/api/connections", risk: "write" },
  delete_connection: { method: "DELETE", path: (p) => `/api/connections/${p.connection_id}`, risk: "write" },
  rename_device: { method: "PATCH", path: (p) => `/api/devices/${p.device_id}`, risk: "write" },
  add_device: { method: "POST", path: (p) => `/api/racks/${p.rack_id}/devices`, risk: "write" },
  // Lesende Fähigkeiten (Auftrag Punkt 5): beantworten „was hängt woran" und „wo fehlt
  // Dokumentation" über die vorhandenen, rechtegeprüften Routen — keine eigene Datenstrecke.
  device_dependencies: { method: "GET", path: (p) => `/api/general-devices/${p.device_id}/relations`, risk: "read" },
  doku_gaps: { method: "GET", path: (p) => `/api/customers/${p.customer_id}/doku-luecken`, risk: "read" },
  // Fernwartung bleibt ein VORSCHLAG: der Assistent legt den Befehl nie selbst an, das Widget
  // ruft nach ausdrücklicher Bestätigung die reguläre Route auf, und die prüft Recht +
  // Feature Flag + Dienstmodus + Mengenbremse wie bei jedem Klick in der Oberfläche.
  prepare_reboot: { method: "POST", path: (p) => `/api/agents/${p.agent_id}/commands`, risk: "critical" },
};

// Vertrag 2.4: ohne Profil zeigt das Widget einen generischen Text. doku hat eins — mit
// Beispielen, die zu dieser App passen, und einer ehrlichen Risikoangabe je Fähigkeit.
app.get("/api/assistant/profile", (req, res) => {
  const perms = getPermissions(req);
  const capabilities = [
    { key: "search", label: "Geräte, Standorte und Dokumente finden", risk: "read" },
    { key: "device_dependencies", label: "Abhängigkeiten eines Geräts erklären", risk: "read" },
    { key: "doku_gaps", label: "Lücken in der Dokumentation eines Kunden benennen", risk: "read" },
    { key: "knowledge", label: "Fragen aus der Wissensdatenbank beantworten", risk: "read" },
  ];
  if (perms.canWrite) {
    capabilities.push(
      { key: "add_device", label: "Gerät in einem Schrank anlegen", risk: "write" },
      { key: "create_connection", label: "Verbindung zwischen zwei Ports vorschlagen", risk: "write" },
      { key: "rename_device", label: "Gerät umbenennen", risk: "write" }
    );
  }
  if (perms.set.has("rmm.command.reboot")) {
    capabilities.push({ key: "prepare_reboot", label: "Neustart eines Geräts vorbereiten (nur Vorschlag)", risk: "critical" });
  }
  res.json({
    title: "Dokumentations-Assistent",
    intro:
      "Frag nach Geräten, Standorten, Abhängigkeiten oder fehlender Dokumentation. " +
      "Schreibende Schritte schlägt der Assistent nur vor — ausgeführt wird erst nach deiner Bestätigung.",
    placeholder: "Was möchtest du wissen oder vorbereiten?",
    examples: [
      "Finde das Gerät sw-core-01",
      "Erkläre die Abhängigkeiten von <Server>",
      "Welche Dokumentation von <Kunde> ist veraltet?",
      "Bereite einen Neustart von <Gerät> vor (nur Vorschlag)",
      "Welche Systeme hängen an <Switch>?",
      "Öffne die Etikettenerstellung für <Gerät>",
    ],
    capabilities,
  });
});

// Lesende Auskunft „wo fehlt Dokumentation" (Fähigkeit doku_gaps oben, und die Grundlage für die
// Risiko-Zeile in der Kundenübersicht). Reine Zählungen über vorhandene Tabellen — kein Feldwert,
// kein Geheimnis, keine neue Datenstrecke.
app.get("/api/customers/:id/doku-luecken", async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const { rows } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1
          AND location_id IS NULL AND btrim(COALESCE(standort, '')) = '')            AS geraete_ohne_standort,
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1
          AND btrim(COALESCE(geraetetyp, '')) = '')                                  AS geraete_ohne_typ,
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1
          AND btrim(COALESCE(ip_adresse, '')) = '')                                  AS geraete_ohne_ip,
       (SELECT count(*)::int FROM access_credentials WHERE customer_id = $1
          AND rotation_interval_days IS NULL)                                        AS zugangsdaten_ohne_intervall,
       (SELECT count(*)::int FROM documents WHERE customer_id = $1 AND deleted_at IS NULL
          AND updated_at < now() - interval '365 days')                              AS dokumente_veraltet,
       (SELECT count(*)::int FROM locations WHERE customer_id = $1
          AND NOT EXISTS (SELECT 1 FROM racks r WHERE r.location_id = locations.id)) AS standorte_ohne_schrank`,
    [customerId]
  );
  const g = rows[0];
  const items = [
    { key: "geraete_ohne_standort", label: "Geräte ohne Standort", value: g.geraete_ohne_standort },
    { key: "geraete_ohne_typ", label: "Geräte ohne Gerätetyp", value: g.geraete_ohne_typ },
    { key: "geraete_ohne_ip", label: "Geräte ohne IP-Adresse", value: g.geraete_ohne_ip },
    { key: "zugangsdaten_ohne_intervall", label: "Zugangsdaten ohne Erneuerungs-Intervall", value: g.zugangsdaten_ohne_intervall },
    { key: "dokumente_veraltet", label: "Dokumente seit über einem Jahr unverändert", value: g.dokumente_veraltet },
    { key: "standorte_ohne_schrank", label: "Standorte ohne Schrank", value: g.standorte_ohne_schrank },
  ];
  res.json({ items, total: items.reduce((s, i) => s + i.value, 0) });
});

// --- Strict server-side validation of the model's `params` output ---
// The model's JSON response is untrusted input, no different from a request body from an anonymous
// client — the system prompt asking for "Zahl"/"string" is a hint to the model, not a guarantee.
// This matters here specifically because delete_connection/rename_device/add_device interpolate a
// param straight into a URL *path* above (e.g. `/api/connections/${p.connection_id}`): an
// unvalidated value like "5/../../customers" would let the model redirect the browser's later
// confirm-click fetch() to a completely different endpoint than the one described to the user (URL
// path resolution normalizes ".." segments). Each validator below returns a fresh object containing
// ONLY the fields it explicitly checked — any other field the model added is silently dropped, never
// forwarded — or `null` if the params don't fit, which /api/assistant/interpret below treats as
// "not understood" rather than building a proposal from bad data. This is defense-in-depth: the real
// REST endpoints the widget calls on confirm (POST /api/connections, PATCH /api/devices/:id, etc.)
// already validate their own bodies independently and remain the actual authority — this layer only
// stops a bad value from ever reaching the path-building step or the confirmation dialog's text.
function strictInt(v) {
  if (Number.isInteger(v)) return v;
  if (typeof v === "string" && /^-?\d+$/.test(v)) return Number(v);
  return null; // deliberately no parseInt()/Number() fallback — "5abc" or "5.5" must not silently become 5
}
function posInt(v, max) {
  const n = strictInt(v);
  if (n === null || n <= 0) return null;
  if (max !== undefined && n > max) return null;
  return n;
}
function nonNegInt(v, max, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  const n = strictInt(v);
  if (n === null || n < 0) return null;
  if (max !== undefined && n > max) return null;
  return n;
}
function reqString(v, maxLen) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > maxLen) return null;
  return s;
}
function optString(v, maxLen, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  return typeof v === "string" && v.length <= maxLen ? v : null;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  return v === true || v === false ? v : null;
}

const ASSISTANT_PARAM_VALIDATORS = {
  create_connection(p) {
    const port_a_id = posInt(p.port_a_id);
    const port_b_id = posInt(p.port_b_id);
    const vlan = nonNegInt(p.vlan, 4094, "");
    const speed = optString(p.speed, 20, "");
    const cable_type = optString(p.cable_type, 40, "");
    const note = optString(p.note, 500, "");
    const trunk = optBool(p.trunk, false);
    const tagged_vlans = optString(p.tagged_vlans, 200, "");
    if ([port_a_id, port_b_id, vlan, speed, cable_type, note, trunk, tagged_vlans].some((v) => v === null)) return null;
    return { port_a_id, port_b_id, vlan, speed, cable_type, note, trunk, tagged_vlans };
  },
  delete_connection(p) {
    const connection_id = posInt(p.connection_id);
    return connection_id === null ? null : { connection_id };
  },
  rename_device(p) {
    const device_id = posInt(p.device_id);
    const name = reqString(p.name, 200);
    return device_id === null || name === null ? null : { device_id, name };
  },
  device_dependencies(p) {
    const device_id = posInt(p.device_id);
    return device_id === null ? null : { device_id };
  },
  doku_gaps(p) {
    const customer_id = posInt(p.customer_id);
    return customer_id === null ? null : { customer_id };
  },
  // `agent_id` landet im Pfad, `type` im Body — beide streng geprüft. `type` ist eine feste
  // Positivliste mit genau den zwei Befehlen, die ein Vorschlag überhaupt anstoßen darf; alles
  // andere (Inventar, Messwerte) ist ohnehin harmlos und braucht keinen Assistenten.
  prepare_reboot(p) {
    const agent_id = posInt(p.agent_id);
    const type = p.type === "RESTART_SERVICE" ? "RESTART_SERVICE" : p.type === "REBOOT" ? "REBOOT" : null;
    if (agent_id === null || type === null) return null;
    if (type === "RESTART_SERVICE") {
      const service = reqString(p.service, 100);
      if (service === null) return null;
      return { agent_id, type, params: { service } };
    }
    return { agent_id, type, params: {} };
  },
  add_device(p) {
    const rack_id = posInt(p.rack_id);
    const name = reqString(p.name, 200);
    const type = typeof p.type === "string" && DEVICE_TYPES.includes(p.type) ? p.type : null;
    const height_u = posInt(p.height_u, 60); // no real rack exceeds ~60 HE
    const position_u = posInt(p.position_u, 200);
    const port_count = nonNegInt(p.port_count, 512, 0);
    const sfp_port_count = nonNegInt(p.sfp_port_count, 64, 0);
    const poe = optBool(p.poe, false);
    if ([rack_id, name, type, height_u, position_u, port_count, sfp_port_count, poe].some((v) => v === null)) return null;
    return { rack_id, name, type, height_u, position_u, port_count, sfp_port_count, poe };
  },
};

// Server-to-server call over the internal Docker network (doku and know share the `internal`
// network) — never a browser cross-origin request, so this needs no CORS/cookie handling at all.
// Read-only fallback: reuses know's own existing KB-assistant endpoint rather than reimplementing
// retrieval+answering here.
// Zeitgrenze 8 s (Architekturbericht 2026-09-22, Wunsch 1): das war der einzige fetch() im ganzen
// Stack ohne AbortController — antwortet know nicht, hing die Assistenten-Anfrage bis zum
// Node-Standard-Timeout und blockierte den Rückfall auf „Aktion kenne ich nicht". Gleiche Größe
// wie tickets/lib/know-search.js.
const KNOW_TIMEOUT_MS = 8000;
// Seit 2026-09-24 über know's internen Pfad mit CUSTOMERS_INTERNAL_SECRET — /api/assistant liegt
// hinter know's eigener Sperre (Caddy-Geheimnis) und antwortete doku immer mit 403.
async function searchKnow(question, askedBy) {
  if (!CUSTOMERS_INTERNAL_SECRET) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), KNOW_TIMEOUT_MS);
  let res;
  try {
    res = await serviceAuth.serviceFetch("know", `${process.env.KNOW_URL || "http://know:3000"}/api/internal/assistant`, {
      iss: "doku",
      legacySecret: CUSTOMERS_INTERNAL_SECRET,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Wie die Authentik-Header: UTF-8-Bytes als latin1, know liest sie mit headerUtf8().
        "X-Asked-By": Buffer.from(String(askedBy || "unbekannt").slice(0, 200), "utf8").toString("latin1"),
      },
      body: JSON.stringify({ question, history: [] }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`know request failed (${res.status})`);
  return res.json();
}

// `scopeCustomerId`, when given, limits the rack/device/port/connection detail to that one
// customer — the assistant previously always received every customer's full topology regardless of
// which page the question was actually asked from. The customer name list itself stays unscoped
// (cheap, low-sensitivity — just company names, needed either way so the assistant can recognize a
// request about a *different* customer and decline it rather than silently act on stale/no data).
// Falls back to the full topology when no scope is given (e.g. asked from the customer-list page,
// where the request might reasonably be about any customer).
// Ohne Kundenbezug (Gutachten 2026-09-26, Befund 4) gehen nur die Kundennamen an die API, keine
// Schränke, Geräte, Ports oder Verbindungen: vorher las ein Aufruf ohne customerId die Topologie
// ALLER Kunden und schickte sie mit — mehr Kundendaten nach außen, als eine Frage je braucht.
// Der Assistent fragt dann nach dem Kunden; mit geöffnetem Kunden gilt der Filter unten.
async function buildAssistantContext(scopeCustomerId) {
  const scoped = Number.isInteger(scopeCustomerId) && scopeCustomerId > 0;
  if (!scoped) {
    const { rows } = await pool.query(`SELECT id, name FROM customers WHERE deleted_at IS NULL ORDER BY name`);
    return (
      rows.map((c) => `Kunde "${c.name}" (customer_id=${c.id})\n`).join("") +
      "\nKEIN KUNDE GEÖFFNET: Schränke, Geräte, Ports und Verbindungen werden nur mit Kundenbezug mitgeschickt. " +
      "Braucht die Anfrage sie, antworte mit understood=false und bitte darum, zuerst den Kunden zu öffnen.\n"
    );
  }
  const id = [scopeCustomerId];
  const [customers, racks, devices, ports, connections] = await Promise.all([
    // Alle Namen (ohne Topologie) bleiben drin: nur so erkennt das Modell, dass eine Anfrage einen
    // ANDEREN Kunden meint, statt sie auf die Schränke des geöffneten zu legen.
    pool.query(`SELECT id, name FROM customers WHERE deleted_at IS NULL ORDER BY name`),
    pool.query(`SELECT id, customer_id, name, height_u FROM racks WHERE customer_id = $1 ORDER BY name`, id),
    pool.query(
      `SELECT d.id, d.rack_id, d.name, d.type, d.position_u, d.height_u
       FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 ORDER BY d.rack_id, d.position_u`,
      id
    ),
    pool.query(
      `SELECT p.id, p.device_id, p.port_number, p.kind
       FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
       WHERE r.customer_id = $1 ORDER BY p.device_id, p.kind, p.port_number`,
      id
    ),
    pool.query(
      `SELECT c.id, c.port_a_id, c.port_b_id, c.vlan
       FROM connections c
       JOIN ports pa ON pa.id = c.port_a_id JOIN devices da ON da.id = pa.device_id JOIN racks ra ON ra.id = da.rack_id
       WHERE ra.customer_id = $1`,
      id
    ),
  ]);
  const connectedPortIds = new Set();
  connections.rows.forEach((c) => {
    connectedPortIds.add(c.port_a_id);
    connectedPortIds.add(c.port_b_id);
  });

  // Computed here (deterministic server code), not left for the model to work out from raw
  // positions — free-slot arithmetic is exactly the kind of thing an LLM gets subtly wrong.
  function freeSlots(rackDevices, rackHeight) {
    const occupied = new Array(rackHeight + 1).fill(false);
    for (const d of rackDevices) {
      for (let u = d.position_u; u < d.position_u + d.height_u; u++) occupied[u] = true;
    }
    const ranges = [];
    let start = null;
    for (let u = 1; u <= rackHeight; u++) {
      if (!occupied[u] && start === null) start = u;
      if ((occupied[u] || u === rackHeight) && start !== null) {
        const end = occupied[u] ? u - 1 : u;
        ranges.push(end > start ? `HE ${start}-${end}` : `HE ${start}`);
        start = null;
      }
    }
    return ranges;
  }

  let text = "";
  for (const c of customers.rows) {
    text += `Kunde "${c.name}" (customer_id=${c.id}):\n`;
    for (const r of racks.rows.filter((r) => r.customer_id === c.id)) {
      const rackDevices = devices.rows.filter((d) => d.rack_id === r.id);
      const free = freeSlots(rackDevices, r.height_u);
      text += `  Schrank "${r.name}" (rack_id=${r.id}, ${r.height_u} HE, freie Positionen: ${
        free.length > 0 ? free.join(", ") : "keine"
      }):\n`;
      for (const d of rackDevices) {
        text += `    Gerät "${d.name}" (device_id=${d.id}, Typ ${d.type}, HE ${d.position_u}-${d.position_u + d.height_u - 1}):\n`;
        for (const p of ports.rows.filter((p) => p.device_id === d.id)) {
          text += `      Port ${p.port_number} (port_id=${p.id}, ${p.kind}, ${connectedPortIds.has(p.id) ? "belegt" : "frei"})\n`;
        }
      }
    }
  }
  if (connections.rows.length > 0) {
    text += "\nBestehende Verbindungen:\n";
    for (const c of connections.rows) {
      text += `  connection_id=${c.id}: port_a_id=${c.port_a_id} <-> port_b_id=${c.port_b_id}${c.vlan ? ", VLAN " + c.vlan : ""}\n`;
    }
  }
  return text;
}

// --- Rate limiting, /api/assistant/interpret only ---
// This is the one route in this file that makes a real, billed Anthropic API call per request —
// every other endpoint here is a plain DB-backed CRUD operation with no external cost or rate limit
// of its own, so this limiter is deliberately scoped to just this route rather than applied
// globally. Single-container deployment (see docker-compose.yml — one `doku` replica), so a simple
// in-process fixed-window counter is sufficient; no Redis/shared store needed.
const ASSISTANT_RATE_LIMIT = 15; // requests
const ASSISTANT_RATE_WINDOW_MS = 60 * 1000; // per rolling window, reset per key
const assistantRateState = new Map(); // key -> { count, windowStart }

function assistantRateKey(req) {
  const email = headerUtf8(req, "X-Authentik-Email");
  if (email) return "user:" + email;
  // Only reached if Authentik's own header is ever missing on an authenticated request (shouldn't
  // happen in normal operation, since Caddy's forward_auth sets it before this app ever sees the
  // request) — falls back to the client IP (trustworthy: app.set("trust proxy", true) above, and
  // Caddy is the only thing that can reach this container).
  return "ip:" + (req.ip || "unknown");
}

// Plain fixed-window counter, not a sliding log — doesn't need to retain individual request
// timestamps (bounded memory per key), at the cost of allowing a short burst right at a window
// boundary. That trade-off is fine for "stop runaway/accidental cost", which is what this is for.
// Zweiter Versuch, wenn die Modellantwort kein JSON war (einmal, zählt im Mengenbegrenzer mit).
const ASSISTANT_JSON_RETRY =
  "Deine letzte Antwort war kein gültiges JSON. Antworte jetzt NUR mit dem JSON-Objekt nach den Regeln oben — " +
  "ohne Text davor oder danach, ohne Markdown.";

// Geöffnetes Gerät aus dem Seitenkontext gegen die Datenbank: nur ein Gerät DIESES Kunden zählt.
// device = { key, name } aus assistantForeign.pageDevice(); Ergebnis { key, name } mit dem Namen aus
// der Datenbank, sonst null.
async function assistantDeviceOfCustomer(customerId, device) {
  if (!device) return null;
  const id = Number(device.key.slice(1));
  const { rows } = device.key[0] === "g"
    ? await pool.query(`SELECT name FROM general_devices WHERE id = $1 AND customer_id = $2`, [id, customerId])
    : await pool.query(`SELECT d.name FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1 AND r.customer_id = $2`, [id, customerId]);
  return rows[0] ? { key: device.key, name: String(rows[0].name || "") } : null;
}

// Gerätename → Schlüssel innerhalb eines Kunden (Übergaben des Assistenten, assistant-handoff.js
// nameResolvers): genau ein Gerät mit diesem Namen (ohne Groß-/Kleinschreibung) oder genau ein
// Teiltreffer → { key }; mehrere → { candidates } für die Rückfrage; nichts → null
// (assistantForeign.pickByName).
const likePattern = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);
async function assistantDeviceByName(customerId, name) {
  const text = String(name || "").trim();
  if (!text) return null;
  const { rows } = await pool.query(
    `SELECT 'g' || gd.id AS key, gd.name, lower(btrim(gd.name)) = lower($2) AS exact
       FROM general_devices gd
      WHERE gd.customer_id = $1 AND gd.name ILIKE '%' || $3 || '%'
     UNION ALL
     SELECT 'r' || d.id AS key, d.name, lower(btrim(d.name)) = lower($2) AS exact
       FROM devices d JOIN racks r ON r.id = d.rack_id
      WHERE r.customer_id = $1 AND d.name ILIKE '%' || $3 || '%'
      ORDER BY 3 DESC, 2 LIMIT 6`,
    [customerId, text, likePattern(text)]
  );
  return assistantForeign.pickByName(rows, text);
}

// Zahl statt Schlüssel (das Modell liest device_id=5 aus der Schrankliste): Schrankgerät r<n> des
// Kunden, sonst allgemeines Gerät g<n> des Kunden, sonst null.
async function assistantDeviceByNumber(customerId, n) {
  if (!Number.isInteger(n) || n <= 0) return null;
  for (const key of [`r${n}`, `g${n}`]) {
    if (await assistantDeviceOfCustomer(customerId, { key })) return { key };
  }
  return null;
}

// Kundenname → lokale Kundennummer (dieselbe Menge wie die Kundenliste im Prompt: deleted_at IS NULL).
async function assistantCustomerByName(name) {
  const text = String(name || "").trim();
  if (!text) return null;
  const { rows } = await pool.query(
    `SELECT id::text AS key, name, lower(btrim(name)) = lower($1) AS exact
       FROM customers WHERE deleted_at IS NULL AND name ILIKE '%' || $2 || '%'
      ORDER BY 3 DESC, 2 LIMIT 6`,
    [text, likePattern(text)]
  );
  return assistantForeign.pickByName(rows, text);
}

function assistantRateLimited(req) {
  const key = assistantRateKey(req);
  const now = Date.now();
  const entry = assistantRateState.get(key);
  if (!entry || now - entry.windowStart >= ASSISTANT_RATE_WINDOW_MS) {
    assistantRateState.set(key, { count: 1, windowStart: now });
    return false;
  }
  entry.count++;
  return entry.count > ASSISTANT_RATE_LIMIT;
}

// Without this, assistantRateState would grow by one entry per distinct user/IP forever and never
// shrink (a real memory leak over the container's lifetime, however slow) — sweep anything whose
// window has long since expired. .unref() so this timer alone never keeps the process alive.
setInterval(() => {
  const cutoff = Date.now() - ASSISTANT_RATE_WINDOW_MS * 2;
  for (const [key, entry] of assistantRateState) {
    if (entry.windowStart < cutoff) assistantRateState.delete(key);
  }
}, ASSISTANT_RATE_WINDOW_MS).unref();

// Obergrenze je Nachricht (und je Verlaufseintrag) an den Assistenten — eine Anfrage ist ein Satz,
// kein Dokument; ohne Grenze bezahlte jede Anfrage bis zu 1 MB Eingabetokens.
const ASSISTANT_MAX_CHARS = 4000;
// Sammel-Katalog des Assistenten (Paket P5, Welle A): serverseitig vom Kundenstamm für den
// angemeldeten Nutzer (Dienst-Token, Allowlist doku in customers/lib/caller-auth.js), kurz gecacht.
// Ein Feld `assistantCatalog` im Browser-Request wird ignoriert.
const assistantCatalogClient = ASSISTANT_HANDOFF.createCatalogClient({ app: "doku" });
const loadAssistantCatalog = (req) => assistantCatalogClient.forUser(
  headerUtf8(req, "X-Authentik-Username"),
  headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean)
);
app.post("/api/assistant/interpret", rateLimit.perUser(15, "assistant", currentUser), async (req, res) => {
  if (!anthropicGuard.requireConfigured(req, res)) return;
  const message = String(req.body.message || "").trim();
  if (!message) return res.status(400).json({ error: "Nachricht fehlt" });
  if (message.length > ASSISTANT_MAX_CHARS) return res.status(400).json({ error: "Nachricht ist zu lang." });
  if (assistantRateLimited(req)) {
    return res.status(429).json({ error: "Zu viele Anfragen an den Assistenten. Bitte kurz warten und erneut versuchen." });
  }

  try {
    // The host page (doku's own app.js) sends which customer/rack the user is currently looking
    // at, if any — only a bare integer id is trusted from it, and buildAssistantContext filters via
    // a parameterized WHERE, so a garbage/forged value just falls back to "no scope" (= customer
    // names only, no topology) rather than being usable to probe anything.
    // Sammel-Katalog vom Kundenstamm (Paket P5), hier noch einmal vollständig geprüft — der Host
    // entsteht später aus Slug + DOMAIN, nie aus einer Antwort oder dem Request.
    const assistantEntries = ASSISTANT_HANDOFF.sanitizeCatalog(await loadAssistantCatalog(req));
    const pageContext = req.body.pageContext || {};
    const rawCustomerId = pageContext.customerId;
    let scopeCustomerId = Number.isInteger(rawCustomerId) ? rawCustomerId : parseInt(rawCustomerId, 10);
    // Aktiver Kunde der Ops-Console (Vertrag 2.5): die Shell reicht die ZENTRALE Kunden-ID durch
    // (`context.customer`, uuid). Sie begrenzt den Kontext auf diesen einen Kunden — sie ist
    // ausdrücklich KEINE Autorisierungsquelle (Vertrag 1.1, Invariante): sie schränkt nur ein,
    // was der Assistent überhaupt zu sehen bekommt, und jede echte Route prüft weiterhin selbst.
    if (!Number.isInteger(scopeCustomerId) && typeof pageContext.customer === "string" && pageContext.customer) {
      scopeCustomerId = await centralCustomers.findLocalId(pool, pageContext.customer);
    }
    const context = await buildAssistantContext(Number.isInteger(scopeCustomerId) ? scopeCustomerId : undefined);
    // Geöffnetes Gerät (device-page-ui.js): zählt nur, wenn es zum Kunden im Blick gehört — sonst
    // weiß der Assistent nichts davon („dieses Gerät“ führt dann zur Rückfrage).
    const openDevice = Number.isInteger(scopeCustomerId)
      ? await assistantDeviceOfCustomer(scopeCustomerId, assistantForeign.pageDevice(pageContext.device))
      : null;
    // Audit 2026-09-23: history kam ungeprüft durch — kein Array ergab einen TypeError, ein Objekt
    // als content einen 400 der API, und die Länge war nur durch die 1-MB-Grenze gedeckelt (Kosten).
    const history = (Array.isArray(req.body.history) ? req.body.history : [])
      .slice(-6)
      .filter((m) => m && typeof m.content === "string" && m.content.trim())
      .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content.slice(0, ASSISTANT_MAX_CHARS) }));

    const system =
        "Du bist ein Aktions-Assistent für \"doku\", eine interne App zur Dokumentation von Kunden-Serverschränken " +
        "(Patchfelder, Switches, Verbindungen, VLANs). Du FÜHRST NIE selbst etwas aus — du übersetzt eine Anfrage in " +
        "GENAU EINEN konkreten Vorschlag, den ein Mensch danach noch bestätigen muss.\n\n" +
        "Verfügbare Aktionen und ihre params:\n" +
        "- create_connection: port_a_id, port_b_id (Pflicht, Zahlen), vlan (optional, Zahl), speed (optional, string), " +
        "cable_type (optional, string), note (optional, string), trunk (optional, bool), tagged_vlans (optional, " +
        "kommagetrennter string)\n" +
        "- delete_connection: connection_id (Pflicht, Zahl)\n" +
        "- rename_device: device_id (Pflicht, Zahl), name (Pflicht, string — der NEUE Name)\n" +
        "- add_device: rack_id (Pflicht, Zahl), name (Pflicht, string), type (Pflicht, einer von: switch, patchpanel, " +
        "firewall, router, server, ups, other), height_u (Pflicht, Zahl, HE-Höhe), position_u (Pflicht, Zahl, Position " +
        "von oben gezählt — nenne der Nutzer keine, wähle aus den unten pro Schrank aufgeführten 'freien Positionen' " +
        "einen Bereich, der mindestens height_u HE groß ist, und setze position_u auf dessen Anfang), " +
        "port_count (optional, Zahl, Standard 0), " +
        "sfp_port_count (optional, Zahl, Standard 0), poe (optional, bool)\n" +
        "- device_dependencies: device_id (Pflicht, Zahl) — LESEND, beantwortet \"woran hängt dieses " +
        "Gerät / welche Systeme hängen daran\" aus den erfassten Verknüpfungen\n" +
        "- doku_gaps: customer_id (Pflicht, Zahl) — LESEND, beantwortet \"welche Dokumentation ist " +
        "unvollständig oder veraltet\"\n" +
        "- prepare_reboot: agent_id (Pflicht, Zahl), type (Pflicht, REBOOT oder RESTART_SERVICE), " +
        "service (Pflicht NUR bei RESTART_SERVICE, string) — bereitet den Befehl VOR; ausgeführt " +
        "wird er erst nach ausdrücklicher Bestätigung durch den Menschen\n\n" +
        // Aktionen anderer Apps (Paket P5): nur, wenn das Widget den Sammel-Katalog mitgeschickt hat.
        assistantForeign.promptSection(assistantEntries) +
        "Aktuelle Daten (Kunden/Schränke/Geräte/Ports mit ihren echten IDs, sowie bestehende Verbindungen):\n" +
        context +
        assistantForeign.deviceContextText(openDevice) +
        "\nRegeln:\n" +
        "- Antworte AUSSCHLIESSLICH mit validem JSON — kein Markdown, keine ```-Zäune, kein Text davor oder danach.\n" +
        "- Erfinde NIEMALS eine ID, die nicht oben im Kontext steht.\n" +
        "- Nenne in description und message NIE interne IDs (wie customer_id=33 oder port_a_id=4) — nur Namen, " +
        "die ein Mensch kennt. IDs gehören ausschließlich in params.\n" +
        // Optionale Angaben einer Übergabe (z. B. Ticket ohne Problemtext) sind kein Grund zur Rückfrage.
        assistantForeign.promptRules(assistantEntries) +
        "- Ist ein belegter Port als Ziel für create_connection gemeint, oder ist ein Kunde/Schrank/Gerät nicht " +
        "eindeutig auflösbar, oder passt die Anfrage zu keiner der obigen Aktionen: " +
        '{"understood": false, "message": "<kurze, freundliche Erklärung oder Rückfrage auf Deutsch>"}\n' +
        "- Kannst du eindeutig auflösen: " +
        '{"understood": true, "action": "<einer der obigen Aktionsnamen>", ' +
        '"description": "<eine für Menschen verständliche Zusammenfassung auf Deutsch, was passieren würde>", ' +
        '"params": {...}}';
    const ask = async (turns) => {
      const msg = await anthropic.messages.create({ model: "claude-haiku-4-5-20251001", max_tokens: 1000, system, messages: turns });
      return ((msg.content && msg.content[0] && msg.content[0].text) || "").trim();
    };
    const turns = [...history, { role: "user", content: message }];
    let raw = await ask(turns);
    // Zäune, Vorrede, rohe Umbrüche und Kommas zu viel repariert die Bibliothek; eine abgeschnittene
    // Antwort zählt nur als Übergabe (Vorbefüllung), nie als eigene Aktion (Live-Check 2026-10-02).
    // Protokolliert wird nur die FORM der Antwort, nie ihr Inhalt (Kundendaten).
    let parsed = ASSISTANT_HANDOFF.parseAssistantJson(raw);
    // Nicht verwertbar: EINMAL mit dem ausdrücklichen Hinweis „nur JSON“ nachfragen. Der zweite
    // Aufruf zählt im Mengenbegrenzer mit — ist das Kontingent erschöpft, bleibt es bei der Meldung.
    if (!parsed && !assistantRateLimited(req)) {
      console.warn(`doku: Assistent-Antwort war kein JSON, frage einmal nach ${JSON.stringify(ASSISTANT_HANDOFF.describeModelText(raw))}`);
      raw = await ask([...turns, { role: "assistant", content: raw.slice(0, 2000) || "(leer)" }, { role: "user", content: ASSISTANT_JSON_RETRY }]);
      parsed = ASSISTANT_HANDOFF.parseAssistantJson(raw);
    }
    if (!parsed) {
      // Kaputte oder abgeschnittene Modellantwort weich abfangen statt als 500 zu enden (Bauregel
      // 17): die Anfrage war legitim, nur die Antwort nicht verwertbar. Gleiche Form wie eine
      // ehrliche Rückfrage, damit das Widget sie ohne Sonderfall anzeigt.
      console.error(`doku: Assistent-Antwort war kein JSON ${JSON.stringify(ASSISTANT_HANDOFF.describeModelText(raw))}`);
      return res.json({
        understood: false,
        message: "Die Antwort des Assistenten war nicht verwertbar. Bitte die Anfrage anders formulieren oder erneut versuchen.",
      });
    }
    // Interne Kennungen nie im Text für Menschen (Prompt-Regel oben, hier der Nachfilter).
    if (typeof parsed.description === "string") parsed.description = ASSISTANT_HANDOFF.scrubIds(parsed.description);
    if (typeof parsed.message === "string") parsed.message = ASSISTANT_HANDOFF.scrubIds(parsed.message);

    // Aktion einer ANDEREN App („know.create_entry“): Übergabe statt API-Aufruf. Name und Parameter
    // gegen den Katalog geprüft, URL aus Slug + DOMAIN gebaut — nie aus dem Modelltext (Paket P5).
    const scoped = Number.isInteger(scopeCustomerId);
    // Fragt das Modell bei „Lege ein Ticket zu diesem Gerät an“ nach dem Problem (Live-Check 2026-10-02),
    // obwohl Kunde und Gerät bekannt sind: Übergabe ohne Betreff, der Mensch tippt ihn im Ticketdialog.
    // Rückfragen zu Gerät oder Kunde bleiben unberührt.
    const rescued = assistantForeign.ticketHandoffFromQuestion({
      parsed, message, entries: assistantEntries, openDevice, scopeCustomerId: scoped ? scopeCustomerId : null,
    });
    if (rescued) console.info("doku: Assistent-Rückfrage nach dem Problem in Übergabe ohne Betreff umgewandelt");
    const handoffParsed = rescued || parsed;
    const handoffBody = await assistantForeign.handoffResponse({
      parsed: handoffParsed, entries: assistantEntries, domain: DOMAIN, log: console,
      // Dieselbe Menge wie die Kundenliste im Prompt (buildAssistantContext: deleted_at IS NULL) — nie
      // eine Kennung, die das Modell nicht gesehen haben kann.
      centralIdOf: async (localId) => {
        const { rows } = await pool.query(`SELECT central_id FROM customers WHERE id = $1 AND deleted_at IS NULL`, [localId]);
        return rows[0] && rows[0].central_id ? String(rows[0].central_id) : null;
      },
      customerByName: assistantCustomerByName,
      // Gerät (Name, Zahl, „dieses Gerät“) nur innerhalb des Kunden im Blick; ein Schlüssel, der nicht
      // zu ihm gehört, fällt weg. Ohne Kunde im Blick gibt es keine Geräteauflösung.
      openDevice,
      scopeCustomerId: scoped ? scopeCustomerId : null,
      deviceByName: scoped ? (name) => assistantDeviceByName(scopeCustomerId, name) : null,
      deviceByNumber: scoped ? (n) => assistantDeviceByNumber(scopeCustomerId, n) : null,
      deviceOfCustomer: scoped ? async (key) => ((await assistantDeviceOfCustomer(scopeCustomerId, { key })) ? key : null) : null,
    });
    if (handoffBody) return res.json(handoffBody);

    if (parsed.understood && typeof parsed.action === "string" && Object.prototype.hasOwnProperty.call(ASSISTANT_ACTIONS, parsed.action)) {
      const endpoint = ASSISTANT_ACTIONS[parsed.action];
      const validParams = ASSISTANT_PARAM_VALIDATORS[parsed.action](
        parsed.params && typeof parsed.params === "object" ? parsed.params : {}
      );
      if (!validParams) {
        // Protokoll mit Aktion und Feldnamen, nie Werten (Live-Check 2026-10-02).
        console.warn(`doku: Assistent-Vorschlag abgelehnt ${JSON.stringify(ASSISTANT_HANDOFF.rejectionInfo({ key: parsed.action, params: parsed.params, result: { error: "invalid_params" } }))}`);
        return res.json({
          understood: false,
          message: "Der Assistent hat ungültige Parameter für diese Aktion vorgeschlagen. Bitte die Anfrage präziser formulieren.",
        });
      }
      // From here on, params is the validator's own whitelist-constructed object — never the raw
      // model output — so both the confirmation text sent to the client and the path built below
      // are always derived from known-good, type-checked values.
      parsed.params = validParams;
      parsed.api = { method: endpoint.method, path: endpoint.path(validParams) };
      // Risiko reist mit (Vertrag 2.4): `critical` lässt das Widget die ausgeschriebene Eingabe
      // „AUSFÜHREN" verlangen statt eines einfachen Klicks. Die Angabe kommt aus der festen
      // Tabelle oben, nie aus der Modellantwort.
      parsed.risk = endpoint.risk || "write";
      return res.json(parsed);
    }

    // Not a doku action — before giving up, try know.emha.app's knowledge base as a read-only
    // fallback (e.g. "wie setze ich einen SIP-Trunk bei einer 3CX auf" isn't a doku action at all,
    // it's a KB question). Safe to do without confirmation since it's pure retrieval, nothing is
    // ever written.
    try {
      const knowResult = await searchKnow(message, currentUser(req));
      if (knowResult && knowResult.found) {
        return res.json({
          understood: true,
          source: "know",
          description: knowResult.answer,
          sources: knowResult.sources || [],
        });
      }
    } catch (err) {
      console.error("know fallback error", err);
    }

    parsed.understood = false;
    parsed.message = parsed.message || "Diese Aktion kenne ich noch nicht.";
    res.json(parsed);
  } catch (err) {
    console.error("assistant interpret error", err);
    res.status(500).json({ understood: false, message: "Der Assistent konnte die Anfrage gerade nicht verarbeiten." });
  }
});

// --- "Alles exportieren": IT-Dokumentation + je ein Schrank-PDF, gebündelt als ZIP ---
// Real downloadable files a technician can file away or attach to an email — unlike the
// window.print()-based "Drucken"/"Drucken / Exportieren" buttons elsewhere in this app, which only
// ever open the browser's own print dialog and can't produce a file on their own. Built with
// pdfkit (pure JS, no headless-browser dependency), same brand palette/header-band/footer
// convention as know.emha.app's single-entry PDF export so a PDF from either app reads as the
// same product. Landscape, not portrait: these are wide record tables (up to 6-10 columns), and a
// first cut at portrait A4 made column headers wrap letter-by-letter ("BENUTZE\nR") — landscape
// plus per-column weights (below) fixes that with room to spare.
const PDF_ACCENT = "#1f4e79";
const PDF_ACCENT_LIGHT = "#cfe0ee";
const PDF_TEXT = "#171b20";
const PDF_MUTED = "#586573";
const PDF_BORDER = "#dce2e8";
const PDF_MARGIN = 40;

// Alpine's font-dejavu package (installed in the Dockerfile) — an actual embedded Unicode TTF,
// used everywhere below instead of pdfkit's built-in "Helvetica". The standard font only carries
// WinAnsiEncoding with no ToUnicode CMap, so a German umlaut renders as a real glyph but extracts
// as "�" via pdftotext or copy-paste in some viewers; an embedded TTF has neither problem.
const PDF_FONT_DIR = "/usr/share/fonts/dejavu";
// `layout` ist neu (Kundendokumente, 2026-09-21): breite Datensatztabellen brauchen Querformat,
// ein Fließtext-Dokument dagegen Hochformat — 800 pt breite Textzeilen liest niemand gern.
// Ohne Argument bleibt es beim bisherigen Querformat, alle bestehenden Aufrufe sind unverändert.
// `size` ist neu (Netzwerkplan, Paket R 2026-09-24): A4 oder A3, beide quer wählbar — alle
// bestehenden Aufrufe lassen den Parameter weg und bekommen wie bisher A4.
function pdfNewDoc(layout, size) {
  const doc = new PDFDocument({ size: size || "A4", layout: layout || "landscape", margin: PDF_MARGIN, bufferPages: true });
  doc.registerFont("Body", `${PDF_FONT_DIR}/DejaVuSans.ttf`);
  doc.registerFont("Body-Bold", `${PDF_FONT_DIR}/DejaVuSans-Bold.ttf`);
  return doc;
}

// Logos (IT-Betrieb links, Kunde rechts) kommen aus doc.stackBranding — der Aufrufer setzt es nach
// pdfNewDoc() über pdfBrandingFor(customerId). Ohne Logos bleibt das Band wie bisher.
function pdfHeaderBand(doc, title, subtitle) {
  const pageWidth = doc.page.width;
  doc.rect(0, 0, pageWidth, 76).fill(PDF_ACCENT);
  const logos = drawLogos(doc, doc.stackBranding, { x: PDF_MARGIN, y: 12, width: pageWidth - PDF_MARGIN * 2, height: 52 });
  const textX = PDF_MARGIN + logos.leftWidth;
  const textW = pageWidth - PDF_MARGIN * 2 - logos.leftWidth - logos.rightWidth;
  doc.fillColor("white").font("Body-Bold").fontSize(11).text((doc.stackBranding && doc.stackBranding.companyName) || `doku.${DOMAIN}`, textX, 22, { lineBreak: false, width: textW, ellipsis: true });
  doc.font("Body").fontSize(9).fillColor(PDF_ACCENT_LIGHT).text(subtitle, textX, 38, { lineBreak: false, width: textW, ellipsis: true });
  doc
    .fillColor(PDF_TEXT)
    .font("Body-Bold")
    .fontSize(16)
    .text(title, PDF_MARGIN, 100, { width: pageWidth - PDF_MARGIN * 2 });
  doc.moveDown(0.5);
  doc
    .moveTo(PDF_MARGIN, doc.y)
    .lineTo(pageWidth - PDF_MARGIN, doc.y)
    .strokeColor(PDF_BORDER)
    .lineWidth(1)
    .stroke();
  doc.moveDown(0.5);
}

// Added to every buffered page only once the final page count is known — see know.emha.app's own
// copy of this pattern for why every call here needs an explicit x/y with lineBreak:false (a
// footer sitting inside the bottom margin otherwise trips pdfkit's own "does this fit" check and
// silently inserts blank pages).
function pdfFooter(doc) {
  const pageWidth = doc.page.width;
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const footerY = doc.page.height - 34;
    doc
      .moveTo(PDF_MARGIN, footerY)
      .lineTo(pageWidth - PDF_MARGIN, footerY)
      .strokeColor(PDF_BORDER)
      .lineWidth(0.75)
      .stroke();
    doc.font("Body").fontSize(8).fillColor(PDF_MUTED);
    doc.text(`Generiert am ${new Date().toLocaleDateString("de-DE")}`, PDF_MARGIN, footerY + 7, { lineBreak: false });
    const pageLabel = `Seite ${i - range.start + 1} / ${range.count}`;
    doc.text(pageLabel, pageWidth - PDF_MARGIN - doc.widthOfString(pageLabel), footerY + 7, { lineBreak: false });
  }
}

function pdfSectionHeading(doc, label) {
  if (doc.y > doc.page.height - doc.page.margins.bottom - 50) doc.addPage();
  doc.moveDown(0.8);
  // Immer am linken Rand: nach einer Tabelle steht doc.x sonst noch auf der letzten Spalte.
  doc.x = PDF_MARGIN;
  doc.font("Body-Bold").fontSize(9).fillColor(PDF_ACCENT).text(label.toUpperCase(), { characterSpacing: 0.6 });
  doc.moveDown(0.25);
}

// Zwischenüberschrift innerhalb eines Abschnitts (die Kategorien im Abschnitt „Zugänge", siehe
// EXPORT_RECORD_TYPES.groupBy). Bewusst kleiner und gedeckt statt in Akzentfarbe, damit auf einen
// Blick erkennbar bleibt, was Abschnitt und was Unterteilung ist.
function pdfSubHeading(doc, label) {
  if (doc.y > doc.page.height - doc.page.margins.bottom - 50) doc.addPage();
  doc.moveDown(0.45);
  doc.x = PDF_MARGIN;
  doc.font("Body-Bold").fontSize(8).fillColor(PDF_MUTED).text(label, { characterSpacing: 0.4 });
  doc.moveDown(0.2);
}

// Minimal manually-paginated table — pdfkit has no table primitive of its own. `columns` is
// [{ label, weight }], each column's pixel width is its share of `weight` out of the total. A
// row is `{ cells: string[], extra?: string }` — `extra`, when given, prints as one small muted
// line under the row (used for a record type's lower-priority fields, the PDF's equivalent of the
// on-screen "⋯" popover for the same fields — see RECORD_TYPES' `compact` flag in app.js).
function pdfTable(doc, { x, width, columns, rows }) {
  const totalWeight = columns.reduce((s, c) => s + c.weight, 0);
  const colWidths = columns.map((c) => (c.weight / totalWeight) * width);
  const cellPad = 6;

  // Alle Kopfzellen auf dieselbe Zeile: doc.text() schiebt doc.y nach jeder Zelle weiter, deshalb
  // die Startzeile festhalten und danach um die höchste Zelle weiterrücken (sonst Treppenstufen).
  function drawHeaderRow() {
    doc.font("Body-Bold").fontSize(7.5).fillColor(PDF_ACCENT);
    const top = doc.y;
    let cx = x;
    let tallest = 0;
    columns.forEach((c, i) => {
      const label = c.label.toUpperCase();
      doc.text(label, cx, top, { width: colWidths[i] - cellPad });
      tallest = Math.max(tallest, doc.heightOfString(label, { width: colWidths[i] - cellPad }));
      cx += colWidths[i];
    });
    doc.x = x;
    doc.y = top + tallest;
    doc.moveDown(0.5);
    doc.moveTo(x, doc.y).lineTo(x + width, doc.y).strokeColor(PDF_BORDER).lineWidth(0.75).stroke();
    doc.moveDown(0.3);
  }

  if (rows.length === 0) {
    doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text("Keine Einträge.");
    doc.moveDown(0.6);
    return;
  }

  drawHeaderRow();
  for (const row of rows) {
    const cellTexts = row.cells.map((v) => (v === null || v === undefined || v === "" ? "—" : String(v)));
    doc.font("Body").fontSize(8.5);
    const cellHeights = cellTexts.map((t, i) => doc.heightOfString(t, { width: colWidths[i] - cellPad }));
    const rowHeight = Math.max(...cellHeights, 11);
    const extraHeight = row.extra
      ? doc.font("Body").fontSize(7.5).heightOfString(row.extra, { width: width - cellPad }) + 4
      : 0;
    const totalHeight = rowHeight + extraHeight;
    if (doc.y + totalHeight + 8 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      drawHeaderRow();
    }
    const rowTop = doc.y;
    let cx = x;
    doc.font("Body").fontSize(8.5).fillColor(PDF_TEXT);
    cellTexts.forEach((t, i) => {
      doc.text(t, cx, rowTop, { width: colWidths[i] - cellPad });
      cx += colWidths[i];
    });
    let y = rowTop + rowHeight;
    if (row.extra) {
      doc.font("Body").fontSize(7.5).fillColor(PDF_MUTED).text(row.extra, x, y + 3, { width: width - cellPad });
      y += extraHeight;
    }
    doc.y = y + 8;
    doc.moveTo(x, doc.y - 4).lineTo(x + width, doc.y - 4).strokeColor(PDF_BORDER).lineWidth(0.4).stroke();
  }
  doc.x = x;
  doc.moveDown(0.5);
}

function pdfToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

const NETWORK_OVERVIEW_GROUPS_EXPORT = [
  { key: "network", label: "Netzwerk" },
  { key: "domain", label: "Domäne" },
  { key: "systems", label: "Systeme & Dienste" },
];
// WLANs moved to their own table (2026-09-15, see the `wlans` schema/routes) — rendered as its own
// small table right after these groups in buildItDokuPdfBuffer, not as fields here.
const NETWORK_OVERVIEW_LAYOUT_EXPORT = [
  { name: "oeffentliche_ip", label: "Öffentliche IP", group: "network" },
  { name: "ip_adressbereich", label: "IP-Adressbereich", group: "network" },
  { name: "dhcp_bereich", label: "DHCP-Bereich", group: "network" },
  { name: "dns", label: "DNS", group: "network" },
  { name: "gateway", label: "Gateway", group: "network" },
  { name: "domaene", label: "Domäne", group: "domain" },
  { name: "domaenen_admin", label: "Domänen-Admin", group: "domain" },
  { name: "domaenen_admin_passwort", label: "Domänen-Admin-Passwort", group: "domain" },
  { name: "telefonanlage", label: "Telefonanlage", group: "systems" },
  { name: "telefonanlage_link", label: "Telefonanlage-Link", group: "systems" },
  { name: "mailsystem", label: "Mailsystem", group: "systems" },
  { name: "azure_connect", label: "Azure Connect", group: "systems" },
  { name: "backup", label: "Backup", group: "systems" },
  { name: "managed_service", label: "Managed Service", group: "systems" },
  { name: "cloud_bundle", label: "Cloud-Bundle", group: "systems" },
];

// Mirrors app.js's RECORD_TYPES field/label/compact config (kept in sync by hand — small and
// rarely changes) so the PDF's tables read the same as the on-screen ones, without needing a
// shared module between the browser bundle and this server file. `encryptedField` must match the
// same table's registerRecordType() call above exactly — it is the only column actually decrypted.
// `compact` fields (mirroring the on-screen "⋯" popover fields) print as a muted sub-line under
// each row instead of their own column — general_devices/it_users have too many fields to all fit
// as columns even in landscape.
const EXPORT_RECORD_TYPES = [
  {
    table: "vlans",
    label: "VLANs",
    encryptedField: "bemerkung",
    fields: [
      { name: "vlan_id", label: "VLAN-ID", weight: 0.6 },
      { name: "name", label: "Name / Zweck", weight: 1.4 },
      { name: "bemerkung", label: "Bemerkung", weight: 2.4 },
    ],
  },
  {
    table: "general_devices",
    label: "Geräte",
    encryptedField: "passwort",
    secret: true,
    fields: [
      { name: "name", label: "Name", weight: 1.4 },
      { name: "ip_adresse", label: "IP-Adresse", weight: 1 },
      { name: "geraetetyp", label: "Typ", weight: 1 },
      { name: "location_id", label: "Standort", resolve: "location", weight: 1 },
      { name: "username", label: "Benutzer", weight: 1 },
      { name: "passwort", label: "Passwort", weight: 1 },
      { name: "id", label: "Tags", resolve: "tags", tagType: "general_device", compact: true },
      { name: "standort", label: "Standort (Import)", compact: true },
      { name: "os", label: "OS", compact: true },
      { name: "mac_adresse", label: "MAC", compact: true },
      { name: "bemerkungen", label: "Bemerkungen", compact: true },
      { name: "linked_device_id", label: "Rack-Gerät", resolve: "rackDevice", compact: true },
    ],
  },
  {
    table: "it_users",
    label: "Benutzer",
    encryptedField: "passwort",
    secret: true,
    fields: [
      { name: "benutzer", label: "Benutzer", weight: 1.2 },
      { name: "passwort", label: "Passwort", weight: 1 },
      { name: "linked_general_device_id", label: "Gerät", resolve: "generalDevice", weight: 1.4 },
      { name: "email", label: "E-Mail", compact: true },
      { name: "sonstiges", label: "Sonstiges", compact: true },
      { name: "id", label: "Tags", resolve: "tags", tagType: "it_user", compact: true },
    ],
  },
  // Zugänge (Migration 021): ein Abschnitt statt der früheren zwei („Provider" und
  // „Zugangsdaten"), innerhalb davon eine eigene Tabelle je Kategorie. Ohne die Gruppierung stünden
  // Internetanbieter und Firewall-Konto in derselben Liste — genau die Übersicht, die die
  // Zusammenlegung sonst kostet. `kundennummer` ist die Spalte, die vom Provider-Datensatz
  // übriggeblieben ist; für die anderen Kategorien bleibt sie meist leer.
  {
    table: "access_credentials",
    label: "Zugänge",
    encryptedField: "passwort",
    secret: true,
    groupBy: {
      field: "kategorie",
      order: ["provider", "anwendung", "portal", "sonstiges"],
      labels: { provider: "Provider", anwendung: "Anwendung", portal: "Portal", sonstiges: "Sonstiges" },
    },
    fields: [
      { name: "anwendung", label: "Anwendung / Anbieter", weight: 1.2 },
      { name: "portal", label: "Portal / URL", weight: 1.4 },
      { name: "benutzer", label: "Benutzer", weight: 1 },
      { name: "passwort", label: "Passwort", weight: 1 },
      { name: "kundennummer", label: "Kundennr.", weight: 0.9 },
      { name: "bemerkung", label: "Bemerkung", weight: 1.6 },
      { name: "id", label: "Tags", resolve: "tags", tagType: "access_credential", compact: true },
    ],
  },
  {
    table: "licenses",
    label: "Lizenzen",
    encryptedField: "bemerkung_user_passwort",
    secret: true,
    fields: [
      { name: "produkt", label: "Produkt", weight: 1.2 },
      { name: "lizenz", label: "Lizenz / Key", weight: 1.4 },
      { name: "ablaufdatum", label: "Läuft ab", date: true, weight: 0.8 },
      { name: "installiert_auf", label: "Installiert auf", weight: 1.2 },
      { name: "sonstiges", label: "Sonstiges", weight: 1.2 },
      { name: "bemerkung_user_passwort", label: "Bemerkung", weight: 1.4 },
      { name: "id", label: "Tags", resolve: "tags", tagType: "license", compact: true },
    ],
  },
];

function exportFieldValue(item, f, maps) {
  if (f.resolve === "rackDevice") {
    const d = maps.rackDevices.get(String(item[f.name]));
    return d ? `${d.rack_name} · ${d.name}` : "";
  }
  if (f.resolve === "generalDevice") {
    const d = maps.generalDevices.get(String(item[f.name]));
    return d ? d.name : "";
  }
  if (f.resolve === "location") {
    const l = maps.locations.get(String(item[f.name]));
    return l ? l.name : "";
  }
  if (f.resolve === "tags") return (maps.tags.get(`${f.tagType}:${item.id}`) || []).join(", ");
  if (f.date) return item[f.name] ? new Date(item[f.name]).toLocaleDateString("de-DE") : "";
  return item[f.name] || "";
}

// Logos für einen doku-Kunden (lokale id → central_id → stack-branding). Scheitert still.
async function pdfBrandingFor(customerId) {
  try {
    const { rows } = await pool.query("SELECT central_id FROM customers WHERE id = $1", [customerId]);
    const [b, companyName] = await Promise.all([
      branding.load(rows[0] ? rows[0].central_id : null),
      require("./lib/stack-mail").companyName(),
    ]);
    return b ? { ...b, companyName } : { companyName };
  } catch {
    return null;
  }
}

async function buildItDokuPdfBuffer(req, customerId, customerName) {
  const [locationsRes, rackDevicesRes, generalDevicesRes] = await Promise.all([
    pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [customerId]),
    pool.query(
      `SELECT d.id, d.name, r.name AS rack_name FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1`,
      [customerId]
    ),
    pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1`, [customerId]),
  ]);
  // Tags for every taggable row of this customer in one query, keyed "<entity_type>:<id>" — the
  // export renders them as a muted sub-line (see EXPORT_RECORD_TYPES), so a handed-over PDF carries
  // the same grouping the app shows rather than silently dropping it.
  const tagRows = await pool.query(
    `SELECT a.entity_type, a.entity_id, t.name FROM tag_assignments a JOIN tags t ON t.id = a.tag_id
     WHERE t.customer_id = $1 ORDER BY lower(t.name)`,
    [customerId]
  );
  const tagMap = new Map();
  for (const r of tagRows.rows) {
    const key = `${r.entity_type}:${r.entity_id}`;
    if (!tagMap.has(key)) tagMap.set(key, []);
    tagMap.get(key).push(r.name);
  }
  const maps = {
    rackDevices: new Map(rackDevicesRes.rows.map((d) => [String(d.id), d])),
    generalDevices: new Map(generalDevicesRes.rows.map((d) => [String(d.id), d])),
    locations: new Map(locationsRes.rows.map((l) => [String(l.id), l])),
    tags: tagMap,
  };

  const doc = pdfNewDoc();
  doc.stackBranding = await pdfBrandingFor(customerId);
  const bufferPromise = pdfToBuffer(doc);
  pdfHeaderBand(doc, "IT-Dokumentation", customerName);
  const contentWidth = doc.page.width - PDF_MARGIN * 2;

  // One Netzwerkübersicht per Standort now (2026-09-15) — a customer with just the one
  // auto-created "Hauptstandort" (the common case) gets no extra heading noise; more than one
  // location gets its own named sub-heading so the export stays unambiguous about which site each
  // block of fields belongs to.
  for (const loc of locationsRes.rows) {
    const { rows } = await pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [loc.id]);
    const overview = rows[0] || {};
    const groups = NETWORK_OVERVIEW_GROUPS_EXPORT.map((g) => ({
      ...g,
      fields: NETWORK_OVERVIEW_LAYOUT_EXPORT.filter((f) => f.group === g.key)
        .map((f) => ({
          ...f,
          value: f.name === "domaenen_admin_passwort" ? decryptIfAllowed(req, overview[f.name], fieldAad("network_overview", f.name, customerId)) : overview[f.name],
        }))
        .filter((f) => f.value),
    })).filter((g) => g.fields.length > 0);
    if (groups.length === 0) continue;
    if (locationsRes.rows.length > 1) pdfSectionHeading(doc, `Standort: ${loc.name}`);
    for (const g of groups) {
      const withValues = g.fields;
      pdfSectionHeading(doc, g.label);
      // Two-up grid (landscape has room) rather than one label:value pair per line.
      const colWidth = contentWidth / 2 - 12;
      for (let i = 0; i < withValues.length; i += 2) {
        const pair = [withValues[i], withValues[i + 1]].filter(Boolean);
        const rowHeight = Math.max(
          ...pair.map((f) => doc.font("Body-Bold").fontSize(9.5).heightOfString(f.value, { width: colWidth })),
          14
        );
        if (doc.y + rowHeight + 22 > doc.page.height - doc.page.margins.bottom) doc.addPage();
        const rowTop = doc.y;
        pair.forEach((f, j) => {
          const cx = PDF_MARGIN + j * (colWidth + 24);
          doc.font("Body").fontSize(7.5).fillColor(PDF_MUTED).text(f.label, cx, rowTop, { width: colWidth, lineBreak: false });
          doc.font("Body-Bold").fontSize(9.5).fillColor(PDF_TEXT).text(f.value, cx, rowTop + 11, { width: colWidth });
        });
        doc.y = rowTop + rowHeight + 20;
      }
    }
    // WLANs (2026-09-15): own small table per Standort, right after its Netzwerkübersicht groups.
    const wlanRes = await pool.query(`SELECT * FROM wlans WHERE location_id = $1 ORDER BY id`, [loc.id]);
    if (wlanRes.rows.length > 0) {
      pdfSectionHeading(doc, "WLAN");
      const wlanAad = fieldAad("wlans", "passwort", customerId);
      pdfTable(doc, {
        x: PDF_MARGIN,
        width: contentWidth,
        columns: [
          { label: "SSID", weight: 1.4 },
          { label: "Passwort", weight: 1 },
          { label: "Verschlüsselung", weight: 1 },
        ],
        rows: wlanRes.rows.map((w) => ({
          cells: [w.ssid, decryptIfAllowed(req, w.passwort, wlanAad), w.verschluesselung],
        })),
      });
    }
  }

  for (const rt of EXPORT_RECORD_TYPES) {
    const { rows } = await pool.query(`SELECT * FROM ${rt.table} WHERE customer_id = $1 ORDER BY id`, [customerId]);
    const rtAad = fieldAad(rt.table, rt.encryptedField, customerId);
    const decrypted = rows.map((r) => ({
      ...r,
      [rt.encryptedField]: rt.secret ? decryptIfAllowed(req, r[rt.encryptedField], rtAad) : decryptField(r[rt.encryptedField], rtAad),
    }));
    const mainFields = rt.fields.filter((f) => !f.compact);
    const extraFields = rt.fields.filter((f) => f.compact);
    const renderTable = (items) =>
      pdfTable(doc, {
        x: PDF_MARGIN,
        width: contentWidth,
        columns: mainFields.map((f) => ({ label: f.label, weight: f.weight || 1 })),
        rows: items.map((item) => ({
          cells: mainFields.map((f) => exportFieldValue(item, f, maps)),
          extra:
            extraFields.length > 0
              ? extraFields
                  .map((f) => `${f.label}: ${exportFieldValue(item, f, maps) || "—"}`)
                  .join("   ·   ")
              : undefined,
        })),
      });

    pdfSectionHeading(doc, rt.label);
    if (!rt.groupBy) {
      renderTable(decrypted);
      continue;
    }
    // Eine Tabelle je Kategorie, in fester Reihenfolge; leere Kategorien bleiben ganz weg, statt
    // eine Überschrift über eine leere Tabelle zu setzen. Ein Wert außerhalb der Liste kann es
    // wegen des CHECK aus Migration 021 nicht geben — sollte er doch einmal auftauchen, landet er
    // unter „Sonstiges" und fällt damit nicht aus dem Export heraus.
    const groups = new Map(rt.groupBy.order.map((k) => [k, []]));
    const fallbackKey = rt.groupBy.order[rt.groupBy.order.length - 1];
    for (const item of decrypted) {
      const key = String(item[rt.groupBy.field] || "");
      (groups.get(key) || groups.get(fallbackKey)).push(item);
    }
    for (const key of rt.groupBy.order) {
      const items = groups.get(key);
      if (items.length === 0) continue;
      pdfSubHeading(doc, `${rt.groupBy.labels[key]} (${items.length})`);
      renderTable(items);
    }
  }

  pdfFooter(doc);
  doc.end();
  return bufferPromise;
}

function findPortInfo(devices, portId) {
  for (const d of devices) {
    const p = d.ports.find((p) => p.id === portId);
    if (p) return { device: d, port: p };
  }
  return null;
}

async function buildRackPdfBuffer(rackData, customerName) {
  const { rack, devices, connections } = rackData;
  const doc = pdfNewDoc();
  doc.stackBranding = await pdfBrandingFor(rack.customer_id);
  const bufferPromise = pdfToBuffer(doc);
  pdfHeaderBand(doc, `Schrank: ${rack.name}`, `${customerName} · ${rack.height_u} HE`);
  const contentWidth = doc.page.width - PDF_MARGIN * 2;

  pdfSectionHeading(doc, "Geräte");
  pdfTable(doc, {
    x: PDF_MARGIN,
    width: contentWidth,
    columns: [
      { label: "Position", weight: 0.7 },
      { label: "Name", weight: 1.6 },
      { label: "Typ", weight: 1 },
      { label: "Ports", weight: 0.9 },
    ],
    rows: devices.map((d) => ({
      cells: [
        d.height_u > 1 ? `${d.position_u}–${d.position_u + d.height_u - 1}` : String(d.position_u),
        d.name,
        d.type,
        String(d.port_count || 0) + (d.sfp_port_count ? ` + ${d.sfp_port_count} SFP` : ""),
      ],
    })),
  });

  pdfSectionHeading(doc, "Verbindungen");
  const connRows = connections.map((c) => {
    const a = findPortInfo(devices, c.port_a_id);
    const b = findPortInfo(devices, c.port_b_id);
    const vlanInfo = c.trunk
      ? `Trunk · native ${c.vlan || "—"}${c.tagged_vlans ? " · getaggt " + c.tagged_vlans : ""}`
      : c.vlan
      ? `VLAN ${c.vlan}`
      : "";
    return {
      cells: [
        a ? `${a.device.name} · Port ${a.port.port_number}` : "—",
        b ? `${b.device.name} · Port ${b.port.port_number}` : "—",
        vlanInfo,
        c.speed,
        c.cable_type,
        c.note,
      ],
    };
  });
  pdfTable(doc, {
    x: PDF_MARGIN,
    width: contentWidth,
    columns: [
      { label: "Von", weight: 1.4 },
      { label: "Nach", weight: 1.4 },
      { label: "VLAN", weight: 1.3 },
      { label: "Geschw.", weight: 0.9 },
      { label: "Kabel", weight: 0.9 },
      { label: "Notiz", weight: 1.3 },
    ],
    rows: connRows,
  });

  pdfFooter(doc);
  doc.end();
  return bufferPromise;
}

function sanitizeExportFilename(name) {
  return String(name || "Export").replace(/[^a-zA-Z0-9äöüÄÖÜß _-]/g, "_").trim() || "Export";
}

app.get("/api/customers/:id/export-all", rateLimit.perUser(3, "export", currentUser), async (req, res) => {
  if (!requirePermission(req, res, "doku.export")) return;
  const customerRes = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [req.params.id]);
  if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
  const customer = customerRes.rows[0];
  const racksRes = await pool.query(`SELECT id, name FROM racks WHERE customer_id = $1 ORDER BY name`, [req.params.id]);

  try {
    const itDokuBuffer = await buildItDokuPdfBuffer(req, customer.id, customer.name);
    const rackBuffers = [];
    for (const r of racksRes.rows) {
      const data = await getRackFullData(r.id);
      if (data) rackBuffers.push({ name: r.name, buffer: await buildRackPdfBuffer(data, customer.name) });
    }

    res.attachment(`${sanitizeExportFilename(customer.name)} - Export.zip`);
    const archive = archiver("zip");
    archive.on("error", (err) => {
      console.error("export-all zip error", err);
      if (!res.headersSent) res.status(500).end();
    });
    archive.pipe(res);
    archive.append(itDokuBuffer, { name: "IT-Dokumentation.pdf" });
    for (const rb of rackBuffers) {
      archive.append(rb.buffer, { name: `Schrank - ${sanitizeExportFilename(rb.name)}.pdf` });
    }
    await archive.finalize();
    // Logged after finalize() (which just means the ZIP was fully handed to the response stream,
    // not that the browser finished saving it) rather than before building it — an audit entry
    // for an export that then failed mid-build would be misleading. This pulls every credential
    // on file for the customer into one downloadable file, worth its own trail entry distinct
    // from a plain read, same reasoning as every create/update/delete already being logged here.
    await logAudit(pool, {
      customerId: customer.id,
      customerName: customer.name,
      entityType: "customer",
      entityName: customer.name,
      action: "exported",
      // „mit Passwörtern" (Paket doku-passwort): der Export ist der einzige Weg, auf dem alle
      // Passwörter eines Kunden auf einmal herauskommen — er braucht doku.export (permission-gates)
      // und zeigt Klartext nur mit doku.secrets; der Verlauf sagt, welcher der beiden Fälle es war.
      detail: `${getPermissions(req).canViewSecrets ? "Export mit Passwörtern" : "Export ohne Passwörter"}: Alles exportieren (IT-Dokumentation + ${rackBuffers.length} Schrank-PDF${rackBuffers.length === 1 ? "" : "s"})`,
      actor: currentUser(req),
    });
  } catch (err) {
    console.error("export-all error", err);
    if (!res.headersSent) res.status(500).json({ error: "Export fehlgeschlagen" });
  }
});

// --- Kundendokumente (2026-09-21) -------------------------------------------------------------
// Erst hier registriert, nicht oben bei agentApi/rmmRoutes: die PDF-Hilfen und ihre Farbkonstanten
// stehen weiter oben in diesem Abschnitt und sind `const` — ein Zugriff vor ihrer Definition wäre
// ein ReferenceError beim Start (TDZ), nicht erst beim ersten Export.
documentsRoutes.register(app, {
  pool,
  logAudit,
  currentUser,
  isAdminReq,
  customerNameOf,
  viaAssistant,
  registerAttachmentRoutes,
  pdf: {
    newDoc: pdfNewDoc,
    headerBand: pdfHeaderBand,
    brandingFor: pdfBrandingFor,
    footer: pdfFooter,
    toBuffer: pdfToBuffer,
    margin: PDF_MARGIN,
    colors: { accent: PDF_ACCENT, accentLight: PDF_ACCENT_LIGHT, text: PDF_TEXT, muted: PDF_MUTED, border: PDF_BORDER },
  },
});

// --- RMM-Monatsbericht (Ausbau-Playbook 2026-09-24, Paket E) -----------------------------------
// Ebenfalls erst hier registriert, aus demselben Grund wie documentsRoutes direkt darüber (TDZ der
// PDF-Farbkonstanten). Geräte/Patchstand/Alarme/Speicherplatz je Kunde als PDF mit Logos — Route
// in der RMM-Ansicht eines Kunden und als ZIP für alle Kunden; automatischer Versand am 1. jedes
// Monats (Muster wie deadlineDigest oben, hier mit eigenen PDF-Abhängigkeiten).
const rmmMonthlyReportRoutes = require("./rmm-monthly-report-routes");
const RMM_MONTHLY_REPORT_PDF = {
  newDoc: pdfNewDoc,
  headerBand: pdfHeaderBand,
  brandingFor: pdfBrandingFor,
  footer: pdfFooter,
  toBuffer: pdfToBuffer,
  table: pdfTable,
  sectionHeading: pdfSectionHeading,
  margin: PDF_MARGIN,
  colors: { accent: PDF_ACCENT, accentLight: PDF_ACCENT_LIGHT, text: PDF_TEXT, muted: PDF_MUTED, border: PDF_BORDER },
};
rmmMonthlyReportRoutes.register(app, { pool, requirePermission, logAudit, currentUser, pdf: RMM_MONTHLY_REPORT_PDF });
// Grundschutz lesen und als PDF nachweisen (Paket G2): dieselben PDF-Hilfen wie der Monatsbericht.
require("./lib/compliance-routes").register(app, { pool, requirePermission, logAudit, currentUser, pdf: RMM_MONTHLY_REPORT_PDF });
// Köderdateien lesen (Paket H4): Karte der Geräteseite. Die Meldungen nimmt agent-extras.js an.
require("./lib/canary-routes").register(app, { pool, requirePermission });
const rmmMonthlyReportJob = rmmMonthlyReportRoutes.createMonthlyReportJob({
  listCustomers: () => rmmMonthlyReportRoutes.customersWithAgents(pool),
  buildReport: (customerId, month, opts) => rmmMonthlyReportRoutes.buildMonthlyReport(pool, customerId, month, opts),
  buildPdf: (report) => rmmMonthlyReportRoutes.buildReportPdf(RMM_MONTHLY_REPORT_PDF, report),
  notify: require("./lib/stack-mail").notify,
  baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
});
rmmMonthlyReportJob.start();

// --- Netzwerkplan (Ausbau-Playbook 2026-09-24, Paket R) -----------------------------------------
// Ebenfalls erst hier registriert, aus demselben Grund wie documentsRoutes/rmmMonthlyReportRoutes
// direkt darüber (TDZ der PDF-Farbkonstanten). Reines Lesen (JSON + SVG-/PDF-Export), keine eigene
// Rechteprüfung — siehe network-plan-routes.js Dateikopf.
const networkPlanRoutes = require("./network-plan-routes");
networkPlanRoutes.register(app, {
  pool,
  logAudit,
  currentUser,
  viaAssistant,
  pdf: {
    newDoc: pdfNewDoc,
    headerBand: pdfHeaderBand,
    brandingFor: pdfBrandingFor,
    footer: pdfFooter,
    toBuffer: pdfToBuffer,
    margin: PDF_MARGIN,
    colors: { accent: PDF_ACCENT, accentLight: PDF_ACCENT_LIGHT, text: PDF_TEXT, muted: PDF_MUTED, border: PDF_BORDER, ok: "#3f7d4e", danger: "#b42332", unwiredBorder: "#b45309" },
  },
});

// --- Flexible Assets, Verknüpfungen, Ablauf (2026-09-21) ---------------------------------------
// expiringLicenses/expiringCredentials reichen die vorhandene Ablauflogik herein, statt sie im
// neuen Modul ein zweites Mal hinzuschreiben (siehe expiringLicenseRows/expiringCredentialRows
// weiter oben).
assetsRoutes.register(app, {
  pool,
  logAudit,
  currentUser,
  isAdminReq,
  customerNameOf,
  viaAssistant,
  registerAttachmentRoutes,
  expiringLicenses: expiringLicenseRows,
  expiringCredentials: expiringCredentialRows,
});

// --- Fristen-Erinnerungen: Fristart-Vorgaben + Frist-Überschreibungen (Welle 3, Paket I) -------
require("./deadline-reminder-routes").register(app, { pool, logAudit, currentUser, isAdminReq });

// --- Microsoft 365 (Tiefe-Runde, Paket M365): Abgleich über settings, nur Vorschläge -----------
// createRecord legt über denselben Weg wie die Oberfläche an (insertRecordRow: Verschlüsselung,
// Verlauf) — der Import schreibt it_users/licenses ausschließlich, wenn ein Mensch übernimmt.
{
  const m365 = require("./lib/m365-sync");
  const settingsM365 = m365.createSettingsM365Client();
  const m365Sync = m365.createM365Sync({ pool, settings: settingsM365, logAudit });
  require("./m365-routes").register(app, {
    pool, requirePermission, hasPermission, logAudit, currentUser, sync: m365Sync, settings: settingsM365,
    createRecord: async (req, urlSegment, customerId, body, detail) => {
      const rt = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === urlSegment);
      return insertRecordRow(req, rt, customerId, await customerNameOf(customerId), body, currentUser(req), detail);
    },
    // Ändern auf demselben Weg wie PATCH /api/<typ>/:id: nur Felder des Datensatztyps (nie das
    // verschlüsselte), Datumsfelder über dateFieldValue, derselbe Verlaufseintrag "updated".
    updateRecord: async (req, urlSegment, id, fields, detail) => {
      const rt = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === urlSegment);
      const existing = (await pool.query(`SELECT * FROM ${rt.table} WHERE id = $1`, [id])).rows[0];
      if (!existing) return null;
      const keys = Object.keys(fields).filter((f) => rt.fields.includes(f) && f !== rt.encryptedField);
      if (!keys.length) return existing;
      const values = keys.map((f) => (rt.dateFields.includes(f) ? dateFieldValue(f, fields[f], DATE_FIELD_LABELS[f]) : String(fields[f] ?? "").trim()));
      const { rows } = await pool.query(
        `UPDATE ${rt.table} SET ${keys.map((f, i) => `${f} = $${i + 1}`).join(", ")} WHERE id = $${keys.length + 1} RETURNING *`,
        [...values, id]
      );
      await logAudit(pool, {
        customerId: existing.customer_id, customerName: await customerNameOf(existing.customer_id),
        entityType: rt.entityType, entityName: rows[0][rt.nameField] || rt.entityLabel,
        action: "updated", detail, actor: currentUser(req),
      });
      return rows[0];
    },
  });
  m365Sync.start();
}

// --- Werkzeuge: IP-Plan, Reifegrad, Notfallblatt, Checklisten (Spec Runde 3 §6) -----------------
// Wie die beiden Router darüber: Rechte, Verlauf und Entschlüsselung kommen von hier herein, damit
// es genau eine Rechteprüfung und genau ein Audit gibt. expiringLicenses ist dieselbe Funktion,
// die assetsRoutes bekommt — die Ablauflogik existiert nur einmal.
const toolsApi = toolsRoutes.register(app, {
  pool,
  logAudit,
  currentUser,
  getPermissions,
  decryptIfAllowed,
  decryptField,
  fieldAad,
  customerNameOf,
  viaAssistant,
  expiringLicenses: expiringLicenseRows,
  // Rückverweis Notfallblatt -> emergency (Paket K, 2026-09-24): nur der Domain-Name, der Link
  // selbst entsteht in tools-routes.js aus central_id — kein neuer Endpunkt, keine Abhängigkeit
  // von emergency zur Laufzeit (derselbe Deep-Link, den emergency selbst für seine
  // Kundenstamm-Kachel benutzt: https://emergency.<domain>/?customer=<centralId>).
  domain: DOMAIN,
});

// index.html nie ungeprüft aus dem Browser-Cache, alle eigenen Skripte mit Inhaltsversion
// (lib/asset-version.js erklärt den Erstaufruf-Fehler nach einem Deploy, der das behebt). Die
// Version wird einmal beim Start berechnet — public/ ändert sich nur mit einem neuen Image.
const PUBLIC_DIR = path.join(__dirname, "public");
const ASSET_VERSION = computeAssetVersion(PUBLIC_DIR);
const INDEX_HTML = versionAssetUrls(fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8"), ASSET_VERSION);
function sendIndexHtml(req, res) {
  res.set("Cache-Control", "no-cache");
  res.type("html").send(INDEX_HTML);
}
app.get(["/", "/index.html"], sendIndexHtml);
app.use(express.static(PUBLIC_DIR, { maxAge: "5m", index: false }));
// Ein unbekannter /api-Pfad ist ein Fehler, keine Oberfläche. Ohne diese Zeile beantwortete der
// SPA-Auffangpfad darunter auch GET /api/… mit index.html und HTTP 200 — eine entfallene Route
// (seit Migration 021 etwa /api/customers/:id/providers) sähe für einen Aufrufer damit aus wie
// eine erfolgreiche Antwort, und der Fehler fiele erst beim JSON-Auswerten auf.
//
// ACHTUNG: neue API-Routen gehören OBERHALB dieser Zeile. Alles, was danach registriert wird,
// ist unerreichbar — diese Middleware beantwortet jeden /api-Pfad, der bis hierher durchkommt.
//
// OPTIONS ist die Ausnahme (Re-Audit R4, Bug D2): eine Route, die nur mit app.post() registriert
// ist, bekommt Express' eigene automatische OPTIONS-Antwort (200, Allow-Header mit den dort
// registrierten Methoden) nur, wenn KEINE frühere Middleware den Pfad zuerst beantwortet — dieses
// app.use lief bisher für jede Methode, auch OPTIONS, und lieferte 404 statt der automatischen
// Antwort. shared/assistant-widget.js prüft genau darüber (OPTIONS statt GET, weil ein
// SPA-Auffangpfad jedes GET mit 200 beantwortet), ob der Assistent-Knopf erscheinen soll — mit
// next() statt 404 fällt OPTIONS durch bis zu Express' eigener Antwort, für /api/assistant/interpret
// dann Allow: POST.
app.use("/api", (req, res, next) => {
  if (req.method === "OPTIONS") return next();
  res.status(404).json({ error: "Unbekannter Endpunkt" });
});
app.get("*", sendIndexHtml);

// Centralized error handler — every async route's rejection now lands here (see the app.get/post/
// patch/put/delete wrapping near the top of this file) instead of hanging the request. Registered
// last, as Express requires for error-handling middleware (4-arg signature). Logs the real error
// server-side but never forwards err.message to the client: a rejection reaching this generic
// handler is by definition one no specific route already turned into its own clear German message,
// so it's exactly the kind of internal/library detail (stack traces, SQL fragments, parser
// internals) that shouldn't leak into an API response.
app.use((err, req, res, next) => {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  // Audit 2026-09-23: Upload-Grenzen von multer (Datei > 5 MB, unerwartetes Dateifeld) tragen kein
  // err.status und endeten deshalb als "interner Fehler" samt Verlaufseintrag — es ist aber eine
  // abgelehnte Eingabe, und der Nutzer soll erfahren, woran es lag.
  if (err && err.name === "MulterError") {
    const tooLarge = err.code === "LIMIT_FILE_SIZE";
    return res.status(tooLarge ? 413 : 400).json({
      error: tooLarge ? "Datei ist zu groß (höchstens 5 MB)." : "Upload abgelehnt.",
      requestId: requestContext.current().requestId,
    });
  }
  // A malformed request body (express.json()'s own parse-failure error, the one case reaching this
  // handler that isn't "our" bug) already carries a meaningful 4xx via err.status — keep that
  // instead of flattening every error to 500.
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const requestId = requestContext.current().requestId;
  if (status === 500) {
    // Nur Klasse und Route, nie Stacktrace oder Body in den Verlauf (Kap. 155.11).
    logAudit(pool, { entityType: "request", entityName: `${req.method} ${req.path}`, action: "error",
      detail: String(err && err.name || "Error").slice(0, 80), actor: currentUser(req), result: "error" })
      .catch((e) => console.error("audit:", e.message));
  }
  // err.expose heisst: diese Meldung ist bewusst fuer den Aufrufer geschrieben (heute der
  // Sentinel-Schutz der Feldverschluesselung, Befund 7b). Ohne das wuerde sie hier zu
  // "Ungueltige Anfrage." verflacht — und der Nutzer bekaeme ausgerechnet fuer den Fall
  // "dein Schluessel stimmt nicht" keinen brauchbaren Hinweis.
  const exposed = err && err.expose && typeof err.message === "string" ? err.message : "";
  res.status(status).json({
    error: status === 500 ? `Ein interner Fehler ist aufgetreten (Kennung ${requestId}).` : exposed || "Ungültige Anfrage.",
    requestId,
  });
});

// Last-resort safety net for a rejection genuinely outside any request (e.g. a stray background
// promise) — the error handler above now covers the request path itself, so this should rarely
// fire, but costs nothing to keep as defense-in-depth against the process crashing outright.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (outside any request, service kept running):", err);
});

const PORT = process.env.PORT || 3000;
initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`doku listening on ${PORT}`));
    // Fernsteuerung: erster Aufräumlauf gleich nach dem Start — Abgelaufenes und Unbestätigtes aus
    // der Zeit vor einem Neustart soll nicht bis zu 5 Minuten in MeshCentral gelten.
    runMeshCleanup();
    runJobOwnerGuard();
    // Gesundheitsscore: beim ersten Start des Tages nachholen (nach den Migrationen, Ereignisse laufen schon).
    runHealthScore();
    // Grundschutz: beim Start einmal abgleichen (neue Vorgaben/Code nach einem Deploy), danach ab 05:45.
    setTimeout(runGrundschutz, 30 * 1000).unref();
    // Feinschliff A (E11): Abschlüsse von Vorfällen an emergency nachtragen (idempotent) — beim
    // Start alles der letzten 400 Tage, danach täglich die der letzten zwei Tage (Abschluss während
    // emergency nicht erreichbar war).
    const syncClosed = (days) => incidentRoutes.syncClosedIncidents({ days })
      .then((r) => { if (r.closed) console.log(`Vorfälle: ${r.closed} Abschluss/Abschlüsse an emergency nachgetragen`); })
      .catch((err) => console.error("Vorfälle: Abschlüsse nicht an emergency nachgetragen:", err.message));
    setTimeout(() => syncClosed(400), 60 * 1000).unref();
    setInterval(() => syncClosed(2), 24 * 60 * 60 * 1000).unref();
  })
  .catch((err) => {
    console.error("DB init failed", err);
    process.exit(1);
  });
