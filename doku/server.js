require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "doku" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const nodeCrypto = require("crypto");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { Pool } = require("pg");
const Anthropic = require("@anthropic-ai/sdk");
const { encryptField, decryptField, fieldAad, aadParts, isDecryptFailure } = require("./crypto-fields");
const permissions = require("./permissions");
const stackPerms = require("@emha/stack-core/stack-perms");
const { headerUtf8 } = require("@emha/stack-core/http");
const fieldValidate = require("./lib/field-validate");
const secretRoutes = require("./secret-routes");
const { maskSecret } = secretRoutes;
const commandState = require("./rmm/command-state");
const commandGuard = require("./lib/command-guard");
const ASSISTANT_HANDOFF = require("@emha/stack-core/assistant-handoff");
const commandQueue = require("./rmm/command-queue");
const policyStore = require("./rmm/policy-store");
const policies = require("./rmm/policies");
const featureFlags = require("./feature-flags");
const metrics = require("./metrics");
const queueMetrics = require("./lib/queue-metrics");
const rmmMonitor = require("./rmm/rmm-monitor");
const attachmentsRoutes = require("./attachments-routes");
const userNavRoutes = require("./user-nav-routes");
const registerRackRoutes = require("./rack-routes");
const centralCustomers = require("./central-customers");
const dokuEvents = require("./lib/doku-events");
// Verlauf schreiben (logAudit) und Ereignisse nachreichen (flushAudits, Kunden-Starter).
const { logAudit, flushAudits } = require("./lib/audit-log");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { runDataMigrations } = require("./data-migrations");
const { migratePostgres } = require("@emha/stack-core/migrate");
const { createCustomerSync, pgAdapter, CustomersUnavailableError } = require("@emha/stack-core/customers-sync");
const { createGroupsSync } = require("./lib/customer-groups-sync");
const requestContext = require("./request-context");
const { idParam } = require("./id-param");
const { computeAssetVersion, versionAssetUrls } = require("./lib/asset-version");

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Whitelabel: Basisdomain und Produktname kommen aus der Umgebung (docker-compose reicht sie an
// jeden Dienst durch), damit im Quelltext kein Hostname und kein Markenname mehr steht. Beide
// haben einen Default, damit die App auch ohne gesetzte Variablen startet.
const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für PDFs/Druckansichten (lib/stack-branding.js, Kopie von settings/client/).
const { createBranding, drawLogos } = require("@emha/stack-core/stack-branding");
const branding = createBranding({ app: "doku" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// Gemeinsamer Kontext der ausgelagerten Module (routes/, rmm/): jeder Eintrag ist ein Getter und
// wird erst beim Zugriff ausgewertet — so dürfen die Module auch Namen nutzen, die hier erst weiter
// unten angelegt werden (wie früher die Closures im selben File).
const deps = {
  get ASSISTANT_HANDOFF() { return ASSISTANT_HANDOFF; }, get BRAND_NAME() { return BRAND_NAME; },
  get SERVICE_READY() { return SERVICE_READY; },
  get CUSTOMERS_URL() { return CUSTOMERS_URL; }, get CUSTOMER_COLUMNS() { return CUSTOMER_COLUMNS; },
  get CustomersUnavailableError() { return CustomersUnavailableError; },
  get DATE_FIELD_LABELS() { return DATE_FIELD_LABELS; }, get DEVICE_TYPES() { return DEVICE_TYPES; },
  get DOMAIN() { return DOMAIN; }, get MAC_RE() { return MAC_RE; }, get PDF_ACCENT() { return PDF_ACCENT; },
  get PDF_ACCENT_LIGHT() { return PDF_ACCENT_LIGHT; }, get PDF_BORDER() { return PDF_BORDER; },
  get PDF_MARGIN() { return PDF_MARGIN; }, get PDF_MUTED() { return PDF_MUTED; },
  get PDF_TEXT() { return PDF_TEXT; }, get RECORD_TYPE_REGISTRY() { return RECORD_TYPE_REGISTRY; },
  get TYPED_FIELD_LABELS() { return TYPED_FIELD_LABELS; }, get UPLOAD_DIR() { return UPLOAD_DIR; },
  get agentFileInfo() { return agentFileInfo; }, get anthropic() { return anthropic; },
  get assertUniqueInCustomer() { return assertUniqueInCustomer; },
  get auditSecretReveal() { return auditSecretReveal; },
  get autoLinkGeneralDevice() { return autoLinkGeneralDevice; }, get branding() { return branding; },
  get briefPermissionSet() { return briefPermissionSet; }, get callerScope() { return callerScope; },
  get buildItDokuPdfBuffer() { return buildItDokuPdfBuffer; },
  get buildRackPdfBuffer() { return buildRackPdfBuffer; },
  get buildWindowsImportPreview() { return buildWindowsImportPreview; },
  get commandForClient() { return commandForClient; },
  get consoleMayViewAgents() { return consoleMayViewAgents; },
  get consolePermissionSet() { return consolePermissionSet; },
  get createAuditExport() { return createAuditExport; }, get currentUser() { return currentUser; },
  get customerNameOf() { return customerNameOf; }, get dateFieldValue() { return dateFieldValue; },
  get decryptIfAllowed() { return decryptIfAllowed; },
  get deleteAttachmentsFor() { return deleteAttachmentsFor; },
  get denySecretChange() { return denySecretChange; }, get drawLogos() { return drawLogos; },
  get enumFieldValue() { return enumFieldValue; },
  get expiringCredentialRows() { return expiringCredentialRows; },
  get expiringLicenseRows() { return expiringLicenseRows; }, get fkFieldValue() { return fkFieldValue; },
  get getPermissions() { return getPermissions; }, get getRackFullData() { return getRackFullData; },
  get globalSearch() { return globalSearch; }, get hasPermission() { return hasPermission; },
  get headerUtf8() { return headerUtf8; }, get insertRecordRow() { return insertRecordRow; },
  get ipInDhcpRange() { return ipInDhcpRange; }, get isAdminReq() { return isAdminReq; },
  get isLikelyUserDevice() { return isLikelyUserDevice; }, get locationInfo() { return locationInfo; },
  get logAudit() { return logAudit; }, get flushAudits() { return flushAudits; }, get lookupMacVendor() { return lookupMacVendor; },
  get maskSecret() { return maskSecret; }, get mergeDeviceRows() { return mergeDeviceRows; },
  get meshClient() { return meshClient; }, get meshUsers() { return meshUsers; },
  get migrationsReady() { return migrationsReady; }, get normName() { return normName; },
  get packageAvailability() { return packageAvailability; }, get parseDhcpRange() { return parseDhcpRange; },
  get pdfBrandingFor() { return pdfBrandingFor; }, get pdfFooter() { return pdfFooter; },
  get pdfHeaderBand() { return pdfHeaderBand; }, get pdfNewDoc() { return pdfNewDoc; },
  get pdfSectionHeading() { return pdfSectionHeading; }, get pdfTable() { return pdfTable; },
  get pdfToBuffer() { return pdfToBuffer; }, get pickImportLocation() { return pickImportLocation; },
  get pool() { return pool; }, get publicBaseUrl() { return publicBaseUrl; },
  get purgeDeletedCustomers() { return purgeDeletedCustomers; },
  get racksForCustomer() { return racksForCustomer; }, get roomsForCustomer() { return roomsForCustomer; },
  get connectionsForCustomer() { return connectionsForCustomer; }, get rackPatchData() { return rackPatchData; },
  get rackOverlaps() { return rackOverlaps; }, get createRackPorts() { return createRackPorts; },
  get insertWlan() { return insertWlan; },
  get registerAttachmentRoutes() { return registerAttachmentRoutes; },
  get registerRecordType() { return registerRecordType; },
  get requirePermission() { return requirePermission; },
  get scopes() { return scopes; },
  get resolveLocationId() { return resolveLocationId; },
  get revokeRemoteForAgents() { return revokeRemoteForAgents; },
  get revokeRemoteForLock() { return revokeRemoteForLock; }, get safeUrl() { return safeUrl; },
  get sendFieldError() { return sendFieldError; }, get serviceAuth() { return serviceAuth; },
  get setEntityTags() { return setEntityTags; }, get stackPerms() { return stackPerms; },
  get sync() { return sync; }, get tagsForEntities() { return tagsForEntities; },
  get tagsForEntity() { return tagsForEntity; }, get toolsApi() { return toolsApi; },
  get typedFieldValue() { return typedFieldValue; }, get uploadScan() { return uploadScan; },
  get upsertNetworkOverviewPartial() { return upsertNetworkOverviewPartial; },
  get validateRecordFields() { return validateRecordFields; }, get viaAssistant() { return viaAssistant; },
};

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
// nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
// --- Kundenstamm: Cockpit-Endpunkt für customers ------------------------------------------------
// Eigene, frühe Middleware/Routen NUR für /api/internal/customers/*: geprüft wird ausschließlich
// ein Dienst-Token mit erlaubtem Absender (nicht das App-eigene INTERNAL_SECRET weiter unten), und sie läuft VOR
// der normalen Internal-Auth-Sperre — sonst käme der Kundenstamm nie durch, er kennt das
// App-eigene Secret nicht (gleiches Muster wie tickets/server.js, siehe docs/module/customers.md).
//
// `getPool: () => pool` statt `pool` direkt: `pool` wird erst weiter unten als `const` angelegt
// (nach den Migrationen, wo die Datei sie schon immer hatte) — an dieser frühen Stelle referenziert
// zu werden träfe die zeitliche Initialisierungszone (TDZ). Die Pfeilfunktion wird erst beim
// tatsächlichen Request ausgewertet, zu dem Zeitpunkt ist `pool` längst zugewiesen (dasselbe
// Hoisting, auf das sich /metrics weiter unten schon verlässt).
const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
const SERVICE_READY = serviceAuth.canCall("customers");

// Interne Dienst-Endpunkte vor der App-Sperre (Kundenstamm, Console, Bericht, Rückkanäle) → routes/internal.js
require("./routes/internal")(app, deps);

const RMM_API_NONCE = nodeCrypto.randomBytes(24).toString("base64url");
let rmmApiLoopback = null;
// Verlauf nennt den Besitzer mit Mailadresse wie die Oberfläche (Review rl-w1, Befund 9).
const rmmApiOwnerEmail = require("./lib/rmm-api").createOwnerEmail({ fetchUsers: () => require("./lib/settings-users").fetchUsers() });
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
    // Kundenkreis des Besitzers (P6): Lesen gefiltert wie in der Oberfläche; Handlungen laufen über
    // den Selbstaufruf ohnehin durch den Riegel.
    ownerScope: (username, uid) => apiOwnerScope(username, uid),
    ownerEmail: (username) => rmmApiOwnerEmail(username),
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
    scheduleText: (schedule) => require("./rmm/job-schedule").describe(schedule),
  })
);

// Ereignis-Rückgrat (2026-10-01): Zustand der Outbox und „Erneut zustellen" (Karte „Ereignisse"
// in settings über customers). Dieselbe Prüfung wie die Fan-out-Endpunkte darüber (Dienst-Token
// nur von customers, sonst 404) — daher ebenfalls VOR der Sperre.
{
  const outboxRoutes = dokuEvents.outboxHandlers();
  const fanoutSecretOk = (req) => centralCustomers.secretMatches(req, ["customers"]);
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
  if (!serviceAuth.hasLegacySecret(req, INTERNAL_SECRET) && !metricsByService(req)) {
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
  // Wartend = ein echter Agent könnte abholen: ohne Demo-Kunden und ohne abgelaufene Befehle (lib/queue-metrics.js).
  const q = await queueMetrics.queueGauges(pool);
  res.type("text/plain; version=0.0.4").send(metrics.render({
    commands_queued: q.queued,
    commands_oldest_queued_seconds: q.oldest,
    db_pool_total: pool.totalCount, db_pool_idle: pool.idleCount, db_pool_waiting: pool.waitingCount,
  }));
});
// 1 MB reicht für alles, was ein Formular dieser App je sendet, und ist gleichzeitig die Grenze,
// die ein versehentlich oder absichtlich riesiger Request nicht überschreiten soll. Das Inventar
// eines Domain Controllers mit tausend Benutzern ist um Größenordnungen größer und bringt seine
// eigene, ausdrückliche Grenze mit (siehe agent-api.js) — es muss diesen Parser deshalb umgehen,
// sonst würde es hier abgewiesen, bevor die zuständige Stelle es überhaupt sieht.
const globalJson = express.json({ limit: "1mb" });
// Agent-Pfade sind vor dem Lesen noch nicht angemeldet: dort nie entpacken (Audit F4 — der Agent
// schickt kein gzip; 1 MB komprimiert würde sonst zu einem Vielfachen im Speicher). gzip → 415.
const agentJson = express.json({ limit: "1mb", inflate: false });
app.use((req, res, next) => {
  if (req.path === "/api/agent/v1/inventory") return next();
  // Werkzeug-Ergebnisse (Prozesslisten, Ereignisse) bringen ihre eigene Grenze von 2 MB mit.
  if (/^\/api\/agent\/v1\/commands\/[^/]+\/result$/.test(req.path)) return next();
  if (req.path.startsWith("/api/agent/v1/")) return agentJson(req, res, next);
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
  notify: (note) => ticketNote.notifyTicket(note, { ticketsUrl: process.env.TICKETS_URL || "http://tickets:3000" }),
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
    // Mit Authentik-Uid (Kundenkreis, Spec 7.5): ein neu angelegtes Konto mit altem Namen erbt nichts.
    req.rolePerms = await stackPerms.permissionsFor(headerUtf8(req, "X-Authentik-Username"), stackPerms.uidOf(req));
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
// Review W1 Nr. 6: mit dem Kundenkreis (scopes steht weiter unten, wird erst je Anfrage gebraucht).
app.use(require("./lib/trashed-customer-guard").trashedCustomerGuard(() => pool, { scopeOf: (req) => scopes.load(req) }));
// „Einträge in den Papierkorb legen" und „Exporte" (Rollen, 2026-09-25): je ein Recht für alle
// Lösch- bzw. Exportwege, statt es an jeder Route einzeln zu prüfen. Die Pfadlisten stehen in
// lib/permission-gates.js, permission-gates.test.js hält sie vollständig.
app.use(require("./lib/permission-gates").permissionGates(requirePermission));

// --- Kundenkreis (Rechte je Kunde, Spec 4.2, Paket P1) ---------------------------------------------
// Ein Riegel vor allen Routen: lib/scope-map.js ordnet jede Route ein, der Kunde zu einer ID kommt aus
// derselben Tabelle wie beim Papierkorb-Riegel direkt darüber. Für unbeschränkte Konten, Superuser und
// SCOPE_ENFORCE=off tut er nichts. Fremde und unbekannte IDs bekommen für Beschränkte dieselbe 404.
const scopes = require("@emha/stack-core/stack-scope").createScope({
  app: "doku",
  isAdmin: (req) => isAdminReq(req),
  username: (req) => headerUtf8(req, "X-Authentik-Username"),
  // Rollen und Kundenkreis kommen aus derselben Antwort (oben je Anfrage geladen, mit Uid).
  permissions: (req) => req.rolePerms || stackPerms.permissionsFor(headerUtf8(req, "X-Authentik-Username"), stackPerms.uidOf(req)),
  localCustomers: async (centrals) => (await pool.query(
    `SELECT id, central_id FROM customers WHERE central_id::text = ANY($1::text[])`, [centrals])).rows,
  notFound: (req, res) => res.status(404).json({ error: "Nicht gefunden" }),
  onDeny: scopeDenied,
});
// Ablehnungen in den Verlauf (result 'denied', Spec 4.3), gedrosselt je Benutzer/Grund/Pfad (60 s),
// damit Ausprobieren auffällt, ohne den Verlauf zu fluten. Im Probebetrieb (log) nur die Konsole.
const scopeDeniedSeen = new Map();
function scopeDenied(req, info) {
  const key = `${info.user}|${info.reason}|${info.method} ${info.path}|${info.enforced}`;
  const now = Date.now();
  if (scopeDeniedSeen.has(key) && now - scopeDeniedSeen.get(key) < 60 * 1000) return;
  if (scopeDeniedSeen.size > 500) scopeDeniedSeen.clear();
  scopeDeniedSeen.set(key, now);
  const cust = info.customer == null ? "" : ` kunde=${[].concat(info.customer).join(",")}`;
  console.warn(`kundenkreis: ${info.enforced ? "verweigert" : "würde verweigern"} (${info.reason}) ${info.method || ""} ${info.path || ""} user=${info.user || "-"}${cust}`);
  if (!info.enforced || !req) return;
  logAudit(pool, {
    entityType: "request", entityName: `${info.method} ${info.path}`, action: "denied",
    detail: `Kundenkreis: ${info.reason}`, actor: currentUser(req), result: "denied",
  }).catch((e) => console.error("audit:", e.message));
}
// Ohne Authentik-Identität erreicht nur GET /api/customers (go) diese Stelle (IDENTITYLESS_GET_PATHS):
// ausdrücklich der Kreis „System", wie bisher die ganze Liste. Die aufrufende App filtert selbst.
app.use((req, res, next) => {
  if (!hasAuthentikIdentity(req) && req.method === "GET" && req.path === "/api/customers") req.scope = scopes.SYSTEM;
  next();
});
app.use(scopes.guard(require("./lib/scope-map").createScopeMap({
  pool: () => pool,
  attachmentCustomer: (id) => registerAttachmentRoutes.customerOf(id),
  scanCustomer: async (token) => {
    const data = await require("./lib/scan-routes").loadScan(pool, token, { rmm: false });
    return data && data.customer ? data.customer.id : null;
  },
  ownerSql: require("./assets-routes").OWNER_SQL,
})));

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
// über sync.* IMMER zuerst zentral — aber nur, wenn der Dienst-Schlüssel da ist (serviceAuth.canCall). Fehlt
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
  // listLocal ohne Papierkorb-Zeilen: sonst wuerde die Adoption beim ersten Start jeden soft-
  // geloeschten doku-Kunden (z. B. "Bopp") als AKTIVEN Kunden im Kundenstamm anlegen, und alle
  // anderen Apps bekaemen ihn per Pull zurueck. Ein spaeteres Restore holt die Zeile ueber
  // sync.adopt() nach (siehe Restore-Route).
  adapter: (() => {
    const base = pgAdapter(pool, { table: "customers", refs: [], activeType: "bool" });
    return {
      ...base,
      listLocal: async () => (await base.listLocal()).filter((r) => !r.deleted_at),
      // Zentraler Purge (purgedAt): erst Anhänge und Papierkorb-Dateien, dann die Zeile (Audit E1) —
      // derselbe Datei-Teil wie der eigene 30-Tage-Lauf (routes/customers.js purgeCustomerFiles).
      purge: async (localId) => {
        await purgeCustomerFiles(localId);
        await base.purge(localId);
      },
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
          console.warn(`customers-sync: Merge-Notiz konnte nicht geschrieben werden: ${err.message}`);
        }
      },
    };
  })(),
  log: console,
});

// Kundengruppen (Migration 074): eigener, schlanker Abgleich neben der gemeinsamen Bibliothek, die das Feld
// `groups` nicht kennt (lib/customer-groups-sync.js). Läuft nach jedem Kunden-Abgleich.
const groupsSync = createGroupsSync({ pool, baseUrl: CUSTOMERS_URL, log: console });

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
        `customers-sync: ${result.merges} Kunde(n) wurden im Kundenstamm zusammengeführt — ` +
          `Fremdschlüssel bleiben unverändert (refs: []), die Quellzeile ist jetzt inaktiv. ` +
          `Der Befund steht ab jetzt zusätzlich in customers.merged_into_central_id (Migration 019): ` +
          `unter "Verwaltung → Abgleich" nachziehen, GET /api/internal/reconcile meldet ihn.`
      );
    }
  } catch (err) {
    console.warn(`customers-sync: Abgleich fehlgeschlagen (${reason}): ${err.message}`);
  }
}
async function startCentralCustomerSync() {
  if (!SERVICE_READY) {
    console.warn("doku: Dienst-Schlüssel SERVICE_KEY_DOKU fehlt — Kundenstamm-Abgleich ist aus, Kunden bleiben lokal.");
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
const LEGACY_MIGRATION_RE = /^\d{3}_.+\.sql$/;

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
    .filter((f) => LEGACY_MIGRATION_RE.test(f))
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
  // Ab 2026-11-19 (Architektur-Review M3): runMigrations()/data-migrations.js oben sind eingefroren
  // (NNN_*.sql bis 080). Neue Schemaänderungen als YYYYMMDDHHMM_name.sql|js im selben Ordner, der
  // gemeinsame Runner führt sie in stack_migrations; JS-Schritte bekommen die Feldverschlüsselung
  // als ctx (docs/betrieb/migrationen.md).
  await migratePostgres(pool, {
    dir: MIGRATIONS_DIR,
    legacy: LEGACY_MIGRATION_RE,
    ctx: { encryptField, decryptField, fieldAad, logAudit },
  });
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
    // Gespeichert bleibt der Spaltenname (Gruppierung im Offboarding, Ereignis-Betreff); in Worten erst bei der Anzeige
    // (lib/rmm-overview-text.js auditActivity/auditDetailText, customers lib/console/timeline.js).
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

// Kunden: Liste, Anlage, Risiken, Anbindung, Übernahme, Papierkorb → routes/customers.js
const { CUSTOMER_COLUMNS, purgeDeletedCustomers, purgeCustomerFiles, takeoverEncryptedColumns } = require("./routes/customers")(app, deps);

// Kunden-Starter: Entwürfe und Prüfung → routes/starter-drafts.js
const starterDrafts = require("./routes/starter-drafts")(app, deps);

// Standorte → routes/locations.js
require("./routes/locations")(app, deps);

// --- Schränke, Geräte, Ports, Verbindungen ---
//
// Ausgelagert nach rack-routes.js (Spec Runde 3 §5): server.js ruft am Dateiende initDb() und
// app.listen() auf und lässt sich deshalb in keinem Test laden — die gesamte Schrank-Welt war
// damit ungetestet. Die gemeinsamen Helfer kommen von hier; getRackFullData und racksForCustomer
// kommen zurück, weil der PDF-Export und GET /api/customers/:id sie brauchen.
const { getRackFullData, racksForCustomer, connectionsForCustomer, roomsForCustomer, patchData: rackPatchData, overlaps: rackOverlaps, createPorts: createRackPorts } = registerRackRoutes(app, {
  pool, logAudit, currentUser, isAdminReq, viaAssistant, safeUrl, parseVlanList,
  publicBaseUrl, deleteAttachmentsFor, resolveLocationId, DEVICE_TYPES, hasPermission, requirePermission,
});

// --- Geräteakte (Paket T, 2026-09-24) ------------------------------------------------------------
// Eigene Datei aus demselben Grund wie rack-routes.js direkt darüber (node --test-Fähigkeit) —
// siehe device-file-routes.js für die drei Routen (kombinierte Geräteliste, Fan-out zu
// tickets/status). Nur `pool` als Abhängigkeit: die beiden Fan-out-Routen lesen ihr Secret/ihre
// Ziel-URL selbst aus der Umgebung (Dienst-Token per serviceFetch,
// TICKETS_URL/STATUS_URL fallen wie KNOW_URL oben auf den Docker-Compose-Dienstnamen zurück).
// Der Aufrufer geht an tickets weiter (X-Console-Actor/-Groups); tickets filtert nach seinen eigenen Rechten.
const callerOf = (req) => ({ actor: headerUtf8(req, "X-Authentik-Username"), groups: headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean), uid: headerUtf8(req, "X-Authentik-Uid") });
require("./device-file-routes").register(app, { pool, hasPermission, callerOf, centralPermission: require("./lib/central-permission").createCentralPermission(deps) });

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

// Netzwerk-Übersicht und WLANs je Standort, Import-Hilfen → routes/network.js
const { RECORD_TYPE_REGISTRY, autoLinkGeneralDevice, insertWlan, ipInDhcpRange, isLikelyUserDevice, normName,
  parseDhcpRange } = require("./routes/network")(app, deps);

// Tags und Standort-Massenzuordnung → routes/tags.js
const { setEntityTags, tagsForEntities, tagsForEntity } = require("./routes/tags")(app, deps);

// Geräte-Beziehungen und Kunden-Dashboard → routes/relations-dashboard.js
require("./routes/relations-dashboard")(app, deps);

// Generisches Record-CRUD (registerRecordType) und Gerätelisten → routes/records.js
const { DATE_FIELD_LABELS, TYPED_FIELD_LABELS, assertUniqueInCustomer, dateFieldValue, enumFieldValue,
  fkFieldValue, insertRecordRow, registerRecordType, sendFieldError, typedFieldValue, validateRecordFields } = require("./routes/records")(app, deps);

// Geräteansicht und Doku-Vorschläge → routes/devices-overview.js
require("./routes/devices-overview")(app, deps);

// RMM: Agent-Download und Enrollment-Token → rmm/agent-download.js
const { agentFileInfo } = require("./rmm/agent-download")(app, deps);

// RMM: Agenten, Wiederanmeldungen, Verknüpfen mit Geräten → rmm/agents.js
const { revokeRemoteForAgents, revokeRemoteForLock } = require("./rmm/agents")(app, deps);

// RMM: Befehle an Agenten, Agent-Versionen, Quarantäne, eingegangenes Inventar → rmm/commands.js
const { commandForClient } = require("./rmm/commands")(app, deps);

// RMM: Installationsskript, MSI und Paket je Standort → rmm/installer.js
const { packageAvailability } = require("./rmm/installer")(app, deps);

// RMM: Grundschutz, Agent-API, Hintergrundjobs und Engines → rmm/engines.js
const { incidentRoutes, jobEngine, meshClient, meshUsers, runGrundschutz, runHealthScore, runJobOwnerGuard,
  runMeshCleanup } = require("./rmm/engines")(app, deps);

// Domains, Netzwerk-Scan-Import, Windows-Server-Import, Duplikate → routes/import-scan.js
const { MAC_RE, buildWindowsImportPreview, lookupMacVendor, mergeDeviceRows, upsertNetworkOverviewPartial } = require("./routes/import-scan")(app, deps);

// Kombinierter Geräte-Import → routes/import-combined.js
require("./routes/import-combined")(app, deps);

// Weitere Record-Typen und Benutzer-Geräte-Verknüpfung → routes/record-types.js
require("./routes/record-types")(app, deps);

// Bulk-Import aus Excel-Vorlagen → routes/bulk-import.js
require("./routes/bulk-import")(app, deps);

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
  // Kundenkreis (P1): Zeilen tragen customer_id.
  res.json({ items: req.scope.filterRows(await expiringLicenseRows(days, null), "customer_id") });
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

// Globale Suche, Rechtemengen für Dienstaufrufe, Verlauf → routes/search.js
const { apiOwnerPermissions, apiOwnerScope, briefPermissionSet, callerScope, consoleMayViewAgents, consolePermissionSet, globalSearch } = require("./routes/search")(app, deps);

// Ops-Assistent → routes/assistant.js
require("./routes/assistant")(app, deps);

// Export: IT-Doku-PDF, Schrank-PDFs, ZIP → routes/export.js
const { PDF_ACCENT, PDF_ACCENT_LIGHT, PDF_BORDER, PDF_MARGIN, PDF_MUTED, PDF_TEXT, buildItDokuPdfBuffer,
  buildRackPdfBuffer, pdfBrandingFor, pdfFooter, pdfHeaderBand, pdfNewDoc, pdfSectionHeading, pdfTable,
  pdfToBuffer } = require("./routes/export")(app, deps);

// Eingehängte Fachmodule: Dokumente, Monatsbericht, Netzwerkplan, Assets, Fristen, M365, Werkzeuge → routes/feature-modules.js
const { toolsApi } = require("./routes/feature-modules")(app, deps);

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

// req.scope.require() im Handler wirft bei fremdem Kunden → dieselbe 404 wie der Riegel.
app.use(scopes.errorHandler());

// Centralized error handler — every async route's rejection now lands here (see the app.get/post/
// patch/put/delete wrapping near the top of this file) instead of hanging the request. Registered
// last, as Express requires for error-handling middleware (4-arg signature). Logs the real error
// server-side but never forwards err.message to the client: a rejection reaching this generic
// handler is by definition one no specific route already turned into its own clear German message,
// so it's exactly the kind of internal/library detail (stack traces, SQL fragments, parser
// internals) that shouldn't leak into an API response.
app.use(require("./lib/deadlock").onDeadlock);
app.use((err, req, res, next) => {
  // Ein unlesbarer JSON-Rumpf trägt den Rohtext in err.body — der kann Kennwörter enthalten (lokale
  // Benutzer, Abgleich Nr. 32). Ins Protokoll nur Art, Methode und Pfad.
  if (err && err.type === "entity.parse.failed") console.error("Unlesbarer Anfrage-Rumpf:", req.method, req.path);
  else console.error("Unhandled route error:", err);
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
    // Kunden-Starter: Entwürfe älter als 30 Tage löschen — beim Start und danach täglich.
    const purgeStarterDrafts = () => starterDrafts.purgeOldDrafts()
      .then((n) => { if (n) console.log(`Kunden-Starter: ${n} alte(r) Entwurf/Entwürfe gelöscht`); })
      .catch((err) => console.error("Kunden-Starter: alte Entwürfe nicht gelöscht:", err.message));
    purgeStarterDrafts();
    setInterval(purgeStarterDrafts, 24 * 60 * 60 * 1000).unref();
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
