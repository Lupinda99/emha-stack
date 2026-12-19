require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// tickets — Service Desk mit Zeiterfassung, Wartungsverträgen und Leistungsnachweis. Routen und
// Verdrahtung; die Logik (SLA, Periodenfenster, Validierung, Bericht) liegt in lib/.
//
// PUBLIC PATHS: (ohne Anmeldung erreichbar, Caddy-@public-Matcher; alle rate-limitiert)
//   GET  /f/*                          Meldeformular-Seite (public/form.html)
//   GET  /form.css /form.js            Assets der Formularseite
//   GET  /api/public/form/:token       Kundenname zum Formular-Token
//   POST /api/public/form/:token       Ticket per Formular anlegen
//   GET  /t/*                          Statusseite für den Melder (public/status.html)
//   GET  /status.css /status.js        Assets der Statusseite
//   GET  /api/public/ticket/:token     Status, öffentliche Kommentare
//   POST /api/public/ticket/:token     Antwort des Melders als öffentlicher Kommentar
//
// GET /api/internal/customers/:centralId/summary läuft VOR der normalen Internal-Auth-Sperre und
// prüft ausschließlich ein Dienst-Token (Cockpit-Kachel für den zentralen Kundenstamm,
// siehe docs/module/customers.md); alle anderen /api/*-Pfade bleiben hinter INTERNAL_SECRET.
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "tickets" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const { appName } = require("@emha/stack-core/app-names");
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");

const PDFDocument = require("pdfkit");

const { getDb, nextTicketNumber, attachmentsDir, unassignedCustomerId, deactivateUnassignedCentrally, newPublicToken, UNASSIGNED_CUSTOMER } = require("./lib/db");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("@emha/stack-core/customers-sync");
const { createCustomerAutomation } = require("@emha/stack-core/customer-automation");
const { rateLimiter } = require("./lib/ratelimit");
const { computeDueDates, slaBaseOf, keepBreaches, ticketSla, DEFAULT_SLA, slaHoursFor, parseHours, calendarModeFor, remainingOf } = require("./lib/sla");
const BC = require("@emha/stack-core/business-calendar");
const { contractUsage, renewalState, todayIso } = require("./lib/contracts");
const CONTRACT_REMINDERS = require("./lib/contract-reminders");
const V = require("./lib/validate");
const mailModule = require("./lib/mail");
const { emailAvailable, notify, ticketLabel, sendReply, replySubject, fromAddress, mailRoute, envSmtpAvailable, startCentralStatusPolling, refreshCentralStatus, centralStatus } = require("./lib/mail");
const { leistungsnachweis, toCsv, validateRange, materialCents } = require("./lib/report");
const settings = require("./lib/settings");
const A = require("./lib/attachments");
const TRASH = require("./lib/ticket-trash");
const { lookupCustomerByEmail, GENERIC_DOMAINS } = require("./lib/customer-lookup");
const inbound = require("./lib/mail-inbound");
const MB = require("./lib/mailboxes");
const { staffRecipients } = require("./lib/staff-recipients");
const THREECX = require("./lib/threecx-routes");
const ORTUNG = require("./lib/ortung-routes");
const PHONE = require("./lib/phone");
const mailboxPoll = require("./lib/mailbox-poll");
const mailboxSecrets = require("./lib/mailbox-secrets");
const N = require("./lib/notify");
const R = require("./lib/reports");
const recurring = require("./lib/recurring");
const AU = require("./lib/automations");
const RMM_RULES = require("./lib/rmm-rules");
const DOKU_RMM = require("./lib/doku-rmm");
const dokuDevices = require("./lib/doku-devices");
const deviceBrief = require("./lib/device-brief");
const runbooksClient = require("./lib/runbooks-client");
const dokuSubjects = require("./lib/doku-subjects");
const AT = require("./lib/activity-types");
const knowSearch = require("./lib/know-search");
const sharesClient = require("./lib/shares-client");
const knowEntry = require("./lib/know-entry");
const secretScrub = require("./lib/secret-scrub");
const knowPrompt = require("./lib/know-prompt");
const nachweisPdf = require("./lib/nachweis-pdf");
const PRICING = require("./lib/pricing");
const BILLING = require("./lib/billing");
const UP = require("./lib/unit-pricing");
const CONTACT_SCRUB = require("./lib/contact-scrub");
const { registerBillingRoutes } = require("./lib/billing-routes");
const QUOTES = require("./lib/quotes");
const QUOTE_ROUTES = require("./lib/quotes-routes");
const { createTemplateClient } = require("./lib/billing-templates");
const { headerUtf8, appLock, sendNotFoundPage } = require("@emha/stack-core/http");
const { createScope, SYSTEM } = require("@emha/stack-core/stack-scope");
// Ohne „Preise sehen" kommen beim Anlegen eines Vertrags keine Beträge an.
const NO_PRICES = { hourlyRate: null, hourlyRateCents: null, periodFeeCents: null, overageRateCents: null, unitPricing: null };
const MR = require("./lib/monthly-report");
// Freigegebene Monatsberichte als Dateien (Paket H1, Migration 55).
const REPORT_FILES = require("./lib/report-files");
const monthlyReportPdf = require("./lib/monthly-report-pdf");
const CUSTOMER_REPORT = require("./lib/customer-report");
const REPORT_SOURCES = require("./lib/report-sources");
const REPORT_RUNS = require("./lib/report-runs");
const { buildZip } = require("./lib/simple-zip");
const stackMail = require("@emha/stack-core/stack-mail");
const assistant = require("./lib/assistant");
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
const ASSISTANT_HANDOFF = require("@emha/stack-core/assistant-handoff");
const anthropicGuard = require("./lib/anthropic-guard");
const AI = require("./lib/ai-triage");
const VIS = require("./lib/visibility");
const CONSOLE = require("./lib/console");
const OBJECT_REF = require("@emha/stack-core/object-ref");
const RELATED = require("./lib/related");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const APPT = require("./lib/appointments");
const DISPATCH = require("./lib/dispatch");
const PROT = require("./lib/protocols");
const PERMISSIONS = require("./lib/permissions");
const PROJECTS = require("./lib/projects");
const { createProfileClient } = require("./lib/profile-client");
const { createCompanySource, renderSignature, hasPlaceholders, addressLine } = require("@emha/stack-core/stack-company");
const PORTAL_INTERNAL = require("./lib/portal-internal");
const PORTAL_STATUS = require("./lib/customer-portal-status");
const PORTAL_LINK = require("./lib/portal-link");
const portalNotifyMail = require("./lib/portal-notify-mail");
const CSAT = require("./lib/csat");
const VIEWS = require("./lib/saved-views");
const USER_NAV = require("./lib/user-nav");
const TXT = require("./lib/text-templates");
const ARTICLES = require("./lib/articles");
const REPLY = require("./lib/reply-templates");
const ALERTS = require("./lib/alerts");
// Export-Paket der Kundenakte (Paket P13): Vertrag in lib/customer-export-kit.js.
const EXPORT_KIT = require("@emha/stack-core/customer-export-kit");
const { buildTicketsExport } = require("./lib/customer-export");
const RECUR = require("./lib/recurrence");
const { createRecurrenceApi } = require("./lib/recurrence-routes");
// Ereignisse (Vertrag 2.3). Die Bibliothek legt der Customers-Agent als byteidentische Kopie unter
// lib/stack-events.js ab. Solange sie fehlt, läuft tickets vollständig weiter — es werden dann nur
// keine Ereignisse ausgeliefert (siehe Bericht docs/plans/2026-09-22-umsetzung-tickets.md).
let stackEvents = null;
try {
  stackEvents = require("@emha/stack-core/stack-events");
} catch {
  stackEvents = null;
}

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für PDFs/Druckansichten (lib/stack-branding.js, Kopie von settings/client/).
const { createBranding, drawLogos } = require("@emha/stack-core/stack-branding");
const branding = createBranding({ app: "tickets" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://tickets.${DOMAIN}`;
// Kundenportal Schritt 3: Adresse fürs Verlinken auf einen Vorgang im Portal statt auf den
// öffentlichen Statuslink (siehe contactLinkFor() weiter unten) — kein eigenes Geheimnis, nur die
// Domain, die tickets ohnehin schon kennt.
const PORTAL_PUBLIC_URL = process.env.PORTAL_PUBLIC_URL || `https://portal.${DOMAIN}`;
// Öffentliche Adresse des Kundenstamms — nur für den Link „im Kundenstamm ansehen" bei einem
// Kunden im Papierkorb. Wiederhergestellt wird dort, nicht hier.
const CUSTOMERS_PUBLIC_URL = process.env.CUSTOMERS_PUBLIC_URL || `https://customers.${DOMAIN}`;
const PAGE_SIZE = 50;

// Statuswörter für Benachrichtigungstexte und Mails. Die Oberfläche hat ihre eigene Tabelle;
// diese hier geht in E-Mails und muss deshalb serverseitig existieren.
const STATUS_WORDS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };

function ticketUrl(ticket) {
  return `${PUBLIC_BASE_URL}/#/tickets/${ticket.id}`;
}
// Öffentlicher Statuslink für den Melder. Steht in der Bestätigungsmail; wer ihn hat, sieht
// Nummer, Titel, Status und die öffentlichen Kommentare dieses EINEN Tickets — sonst nichts.
function statusUrl(ticket) {
  return ticket && ticket.public_token ? `${PUBLIC_BASE_URL}/t/${ticket.public_token}` : null;
}

// Download-Kopfzeilen für eine erzeugte Datei (CSV, PDF, Anhang). Header-Werte müssen Latin-1
// sein (Node wirft sonst ERR_INVALID_CHAR): ASCII-Fallback im `filename`, der echte Name
// UTF-8-kodiert im `filename*` (RFC 5987), das Browser bevorzugen.
function sendAsAttachment(res, filename, contentType) {
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
}

// Ein pdfkit-Dokument (bufferPages: true) als Puffer statt in eine Antwort geschrieben — für den
// ZIP-Sammelbericht und den Mailanhang des automatischen Versands. Die Zuhörer MÜSSEN vor dem
// ersten Schreiben angemeldet sein (siehe lib/nachweis-pdf.js/doku documentPdfBuffer-Muster),
// deshalb ruft der Aufrufer dies auf, BEVOR er render() aufruft und doc.end() aufruft.
function pdfToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

// true, wenn der Browser die Anfrage erkennbar von einer fremden Origin schickt.
function crossSite(req) {
  const site = String(req.get("sec-fetch-site") || "").toLowerCase();
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return !host || new URL(origin).host.toLowerCase() !== host;
  } catch {
    return true;
  }
}
function authUser(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  const username = headerUtf8(req, "X-Authentik-Username");
  const email = headerUtf8(req, "X-Authentik-Email");
  return {
    username: username || email || "",
    name: headerUtf8(req, "X-Authentik-Name"),
    email,
    groups,
    isAdmin: groups.includes("admins"),
    // Recht aus den Rollen (req.perms setzt lib/permissions.js vor allen Routen); Admins immer.
    can: (key) => groups.includes("admins") || !!(req.perms && req.perms.has(key)),
  };
}

// Der vom Browser gelieferte Dateiname kommt als Latin-1-Bytefolge an (busboy dekodiert Header
// so); moderne Browser schicken darin UTF-8. Nur umdeuten, wenn überhaupt Bytes > 0x7F drin sind
// und dabei etwas Gültiges herauskommt — sonst bliebe aus "Prüfprotokoll.pdf" Unsinn.
function decodeFilename(name) {
  const s = String(name || "");
  if (!/[-ÿ]/.test(s)) return s;
  const decoded = Buffer.from(s, "latin1").toString("utf8");
  return decoded.includes("�") ? s : decoded;
}

function createApp(options = {}) {
  const app = express();
  // Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).
  app.use(require("@emha/stack-core/http").apiPathGuard());
  const db = getDb();
  const ATTACHMENTS_DIR = attachmentsDir();

  // Express 4's router does not catch a promise rejected inside an async handler — left alone,
  // such a request just hangs forever with no response ever sent. Wrapping the route methods here,
  // once and before any route is registered, forwards every async rejection to the central error
  // middleware at the bottom of this file instead (same pattern as status/profile).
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

  app.get("/healthz", (req, res) => res.status(200).send("ok"));

  // --- Kundenstamm: Cockpit-Endpunkt für customers -----------------------------------------------
  // Eigene, frühe Middleware/Route NUR für /api/internal/*: geprüft wird ausschließlich ein
  // Dienst-Token (nicht das App-eigene INTERNAL_SECRET weiter unten), und sie läuft
  // VOR der normalen Internal-Auth-Sperre — sonst käme der Kundenstamm nie durch, er kennt das
  // App-eigene Secret nicht. Antwortet immer 404, nie 403: ohne gültiges Token, bei
  // fremdem Absender oder bei unbekannter central_id — ein falscher Aufrufer kann so
  // nicht unterscheiden, was genau nicht passte.
  const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
  const CENTRAL_READY = serviceAuth.canCall("customers"); // eigener Dienst-Schlüssel → Kundenstamm & Co. angebunden

  // Ansprechpartner liegen nur im Arbeitsspeicher der Sync-Bibliothek. Solange der erste
  // vollstaendige Abgleich nach einem Neustart nicht fertig ist, wartet jede API-Anfrage darauf
  // (3CX-Kontaktsuche, Anrufer-Popup, Ansprechpartner-Auswahl) -- sonst hiesse es "unbekannt",
  // obwohl der Kontakt im Kundenstamm steht (Live-Test 2026-09-30, B1). Wirft nie; ist der
  // Kundenstamm nicht erreichbar, geht die Anfrage nach hoechstens einem Timeout weiter.
  app.use("/api", (req, res, next) => {
    if (!CENTRAL_READY || !app.customerSync || app.customerSync.status().contactsLoaded) return next();
    app.customerSync.ensureContacts().then(() => next(), () => next());
  });

  // Dieselbe Prüfung für alle Console-Endpunkte. Immer 404, nie 403 (siehe oben). Seit Paket
  // service-auth: Dienst-Token, dessen Absender in `allow` steht (ohne allow: jede App aus
  // SERVICE_PUBKEYS). Kein anderer Weg.
  function consoleAuthOk(req, allow) {
    return serviceAuth.authenticateService(req, { app: "tickets", allow }).ok;
  }
  // Nutzer/Gruppen (X-Console-Actor/-Groups) gelten nur vom legitimen Absender: customers (Console)
  // und doku (reicht sie für die Geräteakte durch). Von jedem anderen Dienst: ignoriert und protokolliert.
  const CONSOLE_CONTEXT_FROM = ["customers", "doku"];
  const consoleHeader = (req, name) => (serviceAuth.trustCallerContext(req, CONSOLE_CONTEXT_FROM) ? headerUtf8(req, name) : "");
  // Der Kundenstamm reicht den Aufrufer durch (X-Console-Actor/-Groups, Vertrag 1.1). tickets hat
  // keine feinere Sichtbarkeit als „darf die App sehen" — wer hier ankommt, darf alles sehen, was
  // auf einer Ticketliste steht. Der Kontext wird deshalb nur protokolliert, damit im Zweifel
  // nachvollziehbar ist, für wen der Kundenstamm gefragt hat.
  function logConsoleCaller(req, what) {
    const actor = consoleHeader(req, "X-Console-Actor");
    if (!actor) return;
    const groups = consoleHeader(req, "X-Console-Groups");
    console.log(`tickets: ${what} für ${actor}${groups ? ` (${groups})` : ""}`);
  }

  // Seit den Rollen (2026-09-25) gibt es doch eine feinere Sichtbarkeit: ohne „Alle Tickets sehen"
  // filtert die Console dieselben Tickets heraus wie die Liste (lib/permissions.js). Liefert eine
  // Prüffunktion je Ticket-ID oder null (alles sichtbar).
  async function consoleVisibility(req) {
    const actor = consoleHeader(req, "X-Console-Actor");
    const groups = consoleHeader(req, "X-Console-Groups").split("|").filter(Boolean);
    if (!actor || groups.includes("admins")) return null;
    const perms = (await PERMISSIONS.PERMS.permissionsFor(actor, consoleUid(req))).permissions;
    if (perms.has("tickets.alle-sehen")) return null;
    const row = db.prepare("SELECT assignee, created_by FROM tickets WHERE id = ? AND deleted_at IS NULL");
    return (id) => PERMISSIONS.ticketVisible({ perms }, row.get(Number(id)), actor);
  }

  // Kundenkreis auf Dienstpfaden (Spec 4.5, Welle 2 P6). Mit genanntem Aufrufer (X-Console-Actor vom
  // legitimen Absender): dessen Kreis, gerechnet wie für eine Browser-Anfrage. Die Authentik-Uid reist
  // als X-Console-Uid; fehlt sie, wertet settings eine Benutzerzeile mit gespeicherter Uid als
  // „beschränkt, leer" (strenger, nie offener). Ohne Aufrufer: SYSTEM — verantwortlich ist dann die
  // aufrufende Route der anderen App (Liste im Bericht w4-kk2-tickets).
  function consoleUid(req) {
    return consoleHeader(req, "X-Console-Uid") || undefined;
  }
  function consoleScope(req) {
    const actor = consoleHeader(req, "X-Console-Actor");
    if (!actor) return Promise.resolve(SYSTEM);
    const groups = consoleHeader(req, "X-Console-Groups").split("|").filter(Boolean);
    return scopes.forUser(actor, groups, consoleUid(req));
  }
  // Wie consoleScope, aber bei nicht erreichbarer Rechteverwaltung (Modus on) 503 statt offener
  // Antwort; liefert dann null.
  async function consoleScopeOr503(req, res) {
    try {
      return await consoleScope(req);
    } catch (err) {
      console.error("tickets: Kundenkreis des Console-Aufrufers nicht prüfbar:", err && err.message);
      res.status(503).json({ error: "Kundenkreis nicht prüfbar" });
      return null;
    }
  }
  // Ticket-Prüffunktion (oder null) um den Kundenkreis ergänzt: ein Ticket eines fremden Kunden gilt
  // als unsichtbar. Für unbeschränkte Kreise und SYSTEM bleibt `visible` unverändert.
  function scopedVisible(visible, sc) {
    if (!sc.restricted) return visible;
    const stmt = db.prepare("SELECT customer_id FROM tickets WHERE id = ? AND deleted_at IS NULL");
    return (id) => {
      const row = stmt.get(Number(id));
      return !!row && sc.has(row.customer_id) && (!visible || visible(id));
    };
  }

  // Zentrales Protokoll (P12): settings holt ticket_events (Änderungsarten), api_audit,
  // webhook_admin_log und automation_log ab — dieselbe Prüfung wie die Console-Routen, dazu die
  // Aufrufer-Allowlist (nur settings) in lib/audit-export.js; Feld-Allowlist in lib/audit-source.js.
  app.get("/api/internal/audit-export", createAuditExport({ app: "tickets", auth: consoleAuthOk, sources: auditSources(db) }));

  app.get("/api/internal/attention", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    logConsoleCaller(req, "attention");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const visible = await consoleVisibility(req);
    let items = CONSOLE.attentionItems(db, { baseUrl: PUBLIC_BASE_URL, names: userDisplayNames(), scope: sc });
    // Wiederkehrende Störungen (Paket D2) tragen ihre Vorfälle in ticketIds: sichtbar, wenn einer davon
    // sichtbar ist. Das Feld bleibt intern.
    if (visible) items = items.filter((it) => { if (Array.isArray(it.ticketIds)) return it.ticketIds.some((id) => visible(id)); const m = /:ticket:(\d+)$/.exec(String(it.id || "")); return !m || visible(m[1]); });
    items = items.map(({ ticketIds, ...rest }) => rest);
    return res.json({ items });
  });

  // Aktionskatalog für den Assistenten (Paket P5): Übergabe-Ziele dieser App. Gleicher Schutz wie
  // attention/search (Dienst-Token, sonst 404); customers sammelt die Kataloge ein.
  app.get("/api/internal/assistant-catalog", (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS });
  });

  // Fristen der Verträge (Paket P17 fristen): Normalform {kind, title, due, daysLeft, url, severity}
  // je Vertrag mit Ablaufdatum, für die Fristen-Zentrale der Kundenakte und den Monatsbericht.
  // Ohne `customer` alle Kunden (Dashboard-Kachel). Keine Beträge, keine Konditionen.
  app.get("/api/internal/deadlines", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    const raw = String(req.query.customer || "").trim();
    if (raw && !/^[0-9a-f-]{8,64}$/i.test(raw)) return res.status(400).json({ error: "Ungültiger Kunde" });
    const rawDays = req.query.days === undefined ? "90" : String(req.query.days);
    const days = /^\d{1,3}$/.test(rawDays) ? Number(rawDays) : NaN;
    if (!(days >= 1 && days <= 365)) return res.status(400).json({ error: "days muss zwischen 1 und 365 liegen" });
    logConsoleCaller(req, "deadlines");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const items = CONTRACT_REMINDERS.deadlineItems(db, { customerCentralId: raw || null, days, baseUrl: PUBLIC_BASE_URL, scope: sc });
    items.sort((a, b) => a.daysLeft - b.daysLeft || a.title.localeCompare(b.title, "de"));
    return res.json({ items, days, customer: raw || null });
  });

  // Startseite „Meine Tickets": zwei Zahlen für den Aufrufer (X-Console-Actor). Ohne Aufrufer gibt
  // es nichts zu zählen — 404 wie bei jedem anderen Fehlschlag dieser Endpunkte.
  app.get("/api/internal/my-tickets", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    const actor = consoleHeader(req, "X-Console-Actor");
    if (!actor) return res.status(404).end();
    const raw = String(req.query.customer || "").trim();
    const customerCentralId = /^[0-9a-f-]{8,64}$/i.test(raw) ? raw : null;
    if (raw && !customerCentralId) return res.status(400).json({ error: "Ungültiger Kunde" });
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const visible = await consoleVisibility(req);
    // canCreate: die Startseite zeigt „Ticket anlegen“ nur mit dem Recht dazu (sonst Knopf ins Leere).
    const groups = consoleHeader(req, "X-Console-Groups").split("|").filter(Boolean);
    const canCreate = groups.includes("admins") || (await PERMISSIONS.PERMS.permissionsFor(actor, consoleUid(req))).permissions.has("tickets.anlegen");
    return res.json({ ...CONSOLE.myTicketCounts(db, { username: actor, customerCentralId, visible, scope: sc }), canCreate });
  });

  app.get("/api/internal/search", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    logConsoleCaller(req, "search");
    const q = String(req.query.q || "").trim();
    if (q.length < 2) return res.json({ results: [] });
    const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 20));
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const visible = await consoleVisibility(req);
    let results = CONSOLE.searchResults(db, { q, limit, baseUrl: PUBLIC_BASE_URL, scope: sc });
    if (visible) results = results.filter((r) => { const m = /#\/tickets\/(\d+)/.exec(String(r.url || "")); return !m || visible(m[1]); });
    return res.json({ results });
  });

  // Kundenportal (Spec §1.2, Schritt 1+2): nur lesende Endpunkte, nur Dienst-Token von portal,
  // in lib/portal-internal.js geprüft — NICHT INTERNAL_SECRET (das App-Gate hinter Caddy, siehe
  // unten). Muss VOR
  // der allgemeinen INTERNAL_SECRET-Sperre weiter unten registriert werden, sonst würde die den
  // Aufruf des Portal-Containers (der TICKETS_INTERNAL_SECRET gar nicht kennt) schon abweisen,
  // bevor der eigene Router überhaupt prüfen kann — dasselbe Muster wie die Endpunkte oben.
  // Schritt 3 (Schreiben): createTicket/addEvent/announceNewTicket/storeBuffer sind unten als
  // gewöhnliche Funktionsdeklarationen definiert -- Function-Hoisting macht sie an dieser Stelle
  // schon verfügbar, obwohl sie textlich weiter unten stehen (dieselbe Reihenfolge wie bei den
  // Console-Endpunkten direkt darüber).
  // Angebote (lib/quotes.js, lib/quotes-routes.js): die Portal-Seite hängt sich unten per `extend` in den
  // Portal-Router, die Mitarbeiter-Routen werden weiter unten hinter Anmeldung und Rechteprüfung
  // registriert (quoteApi.register). Alle Abhängigkeiten sind Funktionen und laufen erst zur Anfragezeit.
  const quoteApi = QUOTE_ROUTES.createQuoteApi({
    db, brandName: BRAND_NAME, branding, drawLogos, portalUrl: PORTAL_PUBLIC_URL, ticketUrl,
    companyInfo: () => stackMail.companyInfo(),
    listContacts: (customerId) => {
      const c = q.customer.get(customerId);
      return c && c.central_id ? sync.listContacts(c.central_id) : [];
    },
    portalEnabledFor: async (customerId) => {
      const c = q.customer.get(customerId);
      if (!c || !c.central_id) return false;
      const info = await PORTAL_STATUS.customerPortalInfo(c.central_id, { baseUrl: CUSTOMERS_URL });
      return !!(info && info.enabled);
    },
    createTicket: (...args) => createTicket(...args),
    insertMaterial: (...args) => insertMaterial(...args),
    addEvent: (...args) => addEvent(...args),
    announceNewTicket: (...args) => announceNewTicket(...args),
    notifyStaff: (ticket, text) => {
      if (!ticket) return;
      N.notifyTicket(db, { ticket, kind: "mail", event: N.EVENTS.customerReply, text, actor: null, url: ticketUrl(ticket), now: Date.now() })
        .catch((err) => console.error("tickets: Hinweis zum Angebot fehlgeschlagen:", err && err.message));
    },
  });
  PORTAL_INTERNAL.registerPortalRoutes(app, {
    extend: quoteApi.portalExtend,
    db, attachmentsDir: ATTACHMENTS_DIR, userDisplayNames, brandName: BRAND_NAME,
    createTicket: (...args) => createTicket(...args),
    addEvent: (...args) => addEvent(...args),
    announceNewTicket: (...args) => announceNewTicket(...args),
    storeBuffer: (...args) => storeBuffer(...args),
    portalCategories: () => settings.portalCategories(db),
    onCustomerReply: (...args) => onCustomerReply(...args),
    // Kontakte des Kunden aus dem Sync-Cache (kein Netzaufruf) -- für den Absendernamen einer
    // Mailantwort im Portal (Tiefe-Audit A4, portal Befund 2).
    customerContacts: (localCustomerId) => {
      const c = q.customer.get(localCustomerId);
      return c && c.central_id ? sync.listContacts(c.central_id).filter((k) => k && !k.deletedAt) : [];
    },
    // Tiefe-Runde portal-inhalte: „Problem gelöst“ bestätigen / selbst schließen.
    setStatus: (...args) => setStatus(...args),
    notifyStaff: (ticket, text) => {
      if (!ticket) return;
      N.notifyTicket(db, { ticket, kind: "mail", event: N.EVENTS.customerReply, text, actor: null, url: ticketUrl(ticket), now: Date.now() })
        .catch((err) => console.error("tickets: Hinweis zur Portal-Aktion fehlgeschlagen:", err && err.message));
    },
    // P16 csat: Bewertung im Portal -> Ereignis ticket.csat_answered (Score und Kennzeichen "schlecht",
    // nie der Kommentar). Läuft in der Transaktion der Bewertung (Outbox), wirft nie.
    onRated: ({ ticket, score, now }) => emitTicketEvent("ticket.csat_answered", ticket, { actor: null, now, data: { score, bad: CSAT.isBad(score) } }),
  });

  // Zählbasis der Pauschalen je Gerät/Benutzer aus doku (lib/doku-devices.js fetchBillingCounts).
  // Tests ersetzen sie über options.fetchUnitCounts.
  const fetchUnitCounts = options.fetchUnitCounts || (async (customerId) => {
    const customer = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(customerId);
    if (!customer || !customer.central_id) return { available: false, reason: "keine-central-id" };
    return dokuDevices.fetchBillingCounts(customer.central_id, { baseUrl: process.env.DOKU_URL || "http://doku:3000", timeoutMs: 5000 });
  });

  app.get("/api/internal/customers/:centralId/summary", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    logConsoleCaller(req, "summary");
    const row = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row) return res.status(404).end();
    // Fremder Kunde des Aufrufers: dieselbe Antwort wie ein unbekannter.
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    if (!sc.has(row.id)) return res.status(404).end();
    const visible = await consoleVisibility(req);
    // Projektzeilen nur mit „projekte.sehen" (wie die Angebote unten); Betragsprozent nur zusätzlich mit „preise.sehen".
    const canProjects = await consoleHasPerm(req, "projekte.sehen");
    const projects = canProjects ? { withPrices: await consoleHasPerm(req, "preise.sehen") } : null;
    let items = CONSOLE.summaryItems(db, { customer: row, baseUrl: PUBLIC_BASE_URL, projects });
    if (visible) items = items.filter((it) => { const m = /#\/tickets\/(\d+)/.exec(String(it.url || "")); return !m || visible(m[1]); });
    // Kundenakte (Welle 3): aktuelle Gerätezählung und voraussichtlicher Monatsbetrag je Vertrag mit
    // Pauschalen je Gerät/Benutzer — direkt hinter den Verträgen (Acht-Elemente-Kappung). Den Betrag
    // nur mit „Preise sehen" des Aufrufers.
    // Kundenakte: Zähler „Offene Angebote" direkt hinter den drei Zählern (Acht-Elemente-Kappung), nur
    // für Aufrufer mit „Angebote ansehen" und nur, wenn der Kunde überhaupt Angebote hat.
    const quoteInfo = QUOTES.openSummary(db, row.id);
    if (quoteInfo.total && await consoleHasPerm(req, "angebote.sehen")) {
      let at = items.map((it) => it.kind).lastIndexOf("count");
      at = at < 0 ? 0 : at + 1;
      items.splice(at, 0, { kind: "count", label: "Offene Angebote", value: quoteInfo.open, url: CONSOLE.absUrl(PUBLIC_BASE_URL, "/#/angebote", row.central_id) });
    }
    // Zufriedenheit (P16 csat): Kachel direkt hinter den Zählern, nur mit dem Recht der Berichte (wie die
    // Auswertung selbst) und nur, wenn es etwas zu zeigen gibt.
    const csatItem = CSAT.summaryItem(db, row, { url: CONSOLE.absUrl(PUBLIC_BASE_URL, "/#/stats", row.central_id), scope: sc });
    if (csatItem && await consoleHasPerm(req, "abrechnung.sehen")) {
      let at = items.map((it) => it.kind).lastIndexOf("count");
      at = at < 0 ? 0 : at + 1;
      items.splice(at, 0, csatItem);
    }
    // Kundenakte (Paket D2): „Wiederkehrende Muster" hinter den Zählern, nur wenn es welche gibt
    // (Acht-Elemente-Kappung des Cockpits); der Link führt in die Auswertung, deshalb nur mit deren Recht.
    const recurrences = RECUR.activeCount(db, row.id);
    if (recurrences && await consoleHasPerm(req, "abrechnung.sehen")) {
      let at = items.map((it) => it.kind).lastIndexOf("count");
      at = at < 0 ? 0 : at + 1;
      items.splice(at, 0, { kind: "count", label: "Wiederkehrende Muster", value: recurrences, url: CONSOLE.absUrl(PUBLIC_BASE_URL, "/#/wiederkehrend", row.central_id) });
    }
    const unitItems = await unitSummaryItems(req, row);
    if (unitItems.length) {
      let at = items.map((it) => it.kind).lastIndexOf("contract");
      at = at < 0 ? items.length : at + 1;
      items.splice(at, 0, ...unitItems);
    }
    res.json({ items });
  });

  // Recht des Aufrufers der Console-Endpunkte (Kundenstamm reicht Nutzer und Gruppen durch); Admins
  // immer, bei nicht erreichbarer Rechteverwaltung fail-closed.
  async function consoleHasPerm(req, key) {
    const actor = consoleHeader(req, "X-Console-Actor");
    if (!actor) return false;
    const groups = consoleHeader(req, "X-Console-Groups").split("|").filter(Boolean);
    if (groups.includes("admins")) return true;
    try {
      const answer = await PERMISSIONS.PERMS.permissionsFor(actor, consoleUid(req));
      return !PERMISSIONS.PERMS.isLocked(answer) && answer.permissions.has(key);
    } catch {
      return false;
    }
  }

  async function unitSummaryItems(req, customer) {
    const contracts = db.prepare("SELECT * FROM contracts WHERE customer_id = ? AND active = 1 AND unit_pricing IS NOT NULL ORDER BY id").all(customer.id);
    if (!contracts.length) return [];
    const actor = consoleHeader(req, "X-Console-Actor");
    const groups = consoleHeader(req, "X-Console-Groups").split("|").filter(Boolean);
    let withPrices = false;
    if (actor) {
      try {
        if (groups.includes("admins")) withPrices = true;
        else {
          const answer = await PERMISSIONS.PERMS.permissionsFor(actor, consoleUid(req));
          // fail-closed: bei nicht erreichbarer Rechteverwaltung (gesperrte Antwort) kein Betrag
          withPrices = !PERMISSIONS.PERMS.isLocked(answer) && answer.permissions.has("preise.sehen");
        }
      } catch {
        withPrices = false;
      }
    }
    const today = todayIso();
    const url = `${PUBLIC_BASE_URL}/#/contracts`;
    return contracts.map((c) => {
      const ov = UP.currentOverview(db, c, today);
      if (!ov) return null;
      return {
        kind: "contract", label: `${c.name}: Pauschalen je Gerät/Benutzer`, value: UP.summaryText(ov, { withPrices }), url,
        meta: { unitCounts: Object.fromEntries(ov.lines.map((l) => [l.cls, l.counted])), countDay: ov.count ? ov.count.countDay : null, provisional: ov.count ? ov.count.provisional : null },
      };
    }).filter(Boolean);
  }

  // --- DSGVO-Auskunft (customers, Tiefe-Runde 2026-09-26) ----------------------------------------
  // Welche Tickets hängen an diesem zentralen Kontakt (Ansprechpartner, Portal-Antworten) oder an
  // seiner Adresse (Melder)? Nur Nummer, Titel, Status und Rolle — keine Inhalte; die Auskunft
  // nennt, WO Daten liegen. Dieselbe Auth wie die Console-Endpunkte oben (immer 404).
  app.get("/api/internal/contacts/:contactId/auskunft", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    logConsoleCaller(req, "auskunft");
    // Mit genanntem Aufrufer nur Tickets seines Kundenkreises (Spec 4.5); ohne Aufrufer alle.
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const id = String(req.params.contactId || "").slice(0, 64);
    const email = String(req.query.email || "").trim().toLowerCase().slice(0, 254);
    const rows = db.prepare(
      `SELECT t.number, t.title, t.status, t.created_at AS createdAt,
              (t.contact_central_id = @id) AS asContact,
              (@email != '' AND lower(t.reporter_email) = @email) AS asReporter,
              EXISTS (SELECT 1 FROM ticket_comments c WHERE c.ticket_id = t.id AND c.origin_contact_id = @id) AS asAuthor
         FROM tickets t
        WHERE (t.contact_central_id = @id
           OR (@email != '' AND lower(t.reporter_email) = @email)
           OR EXISTS (SELECT 1 FROM ticket_comments c WHERE c.ticket_id = t.id AND c.origin_contact_id = @id))
          AND ${sc.sql("t.customer_id")} /* mit Papierkorb: Auskunft (Art. 15) nennt alles Gespeicherte */
        ORDER BY t.number ASC LIMIT 1000`
    ).all({ id, email });
    return res.json({
      tickets: rows.map((r) => ({
        nummer: r.number, titel: r.title, status: r.status, angelegt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
        rolle: [r.asContact ? "Ansprechpartner" : null, r.asReporter ? "Melder" : null, r.asAuthor ? "Antwort im Portal" : null].filter(Boolean),
      })),
    });
  });

  // --- Geräteakte (doku, Paket T 2026-09-24): Tickets eines Geräts --------------------------------
  //
  // Dieselbe Auth wie die drei Console-Endpunkte oben (Dienst-Token, immer 404 statt
  // 403/400 bei jedem Fehlschlag — auch bei unbekanntem Kunden oder fehlendem Parameter, aus
  // demselben Grund: die Route soll nicht verraten, was genau nicht passte).
  //
  // `device` ist der Geräteakte-Schlüssel (`g<id>`/`r<id>`, siehe lib/doku-devices.js). Ein Ticket
  // vor Paket T hat kein `key`-Feld im gespeicherten device_ref_json — COALESCE bildet dieselbe
  // Rückwärtskompatibilitätsregel wie sanitizeRef nach (ohne key gilt g<deviceId>), damit ein
  // Klassiker-Ticket ohne erneutes Speichern gefunden wird.
  const DEVICE_TICKET_CLOSED = new Set(["geloest", "geschlossen"]);
  app.get("/api/internal/devices/tickets", async (req, res) => {
    if (!consoleAuthOk(req, ["doku"])) return res.status(404).end();
    const centralId = String(req.query.customer || "").trim();
    const deviceKey = String(req.query.device || "").trim().slice(0, 40);
    if (!centralId || !deviceKey) return res.status(404).end();
    logConsoleCaller(req, "devices/tickets");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    // Fremder Kunde des Aufrufers: dieselbe Antwort wie ein unbekannter (Spec 4.5).
    const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
    if (!customer || !sc.has(customer.id)) return res.json({ open: [], closed: [], canCreate: await consoleHasPerm(req, "tickets.anlegen") });
    // Sichtbarkeit des Aufrufers (X-Console-Actor/-Groups): ohne „Alle Tickets sehen“ nur die eigenen
    // bzw. die der Rolle — dieselbe Regel wie die Ticketliste.
    const visible = await consoleVisibility(req);
    // Darf der Aufrufer ein Ticket anlegen? doku blendet „Ticket anlegen“ danach ein oder deaktiviert es.
    const canCreate = await consoleHasPerm(req, "tickets.anlegen");
    const rows = db
      .prepare(
        `SELECT id, number, title, status, updated_at, resolved_at, closed_at FROM tickets
          WHERE customer_id = ? AND deleted_at IS NULL
            AND COALESCE(NULLIF(json_extract(device_ref_json, '$.key'), ''), 'g' || json_extract(device_ref_json, '$.deviceId')) = ?
          ORDER BY updated_at DESC`
      )
      .all(customer.id, deviceKey)
      .filter((r) => !visible || visible(r.id));
    const toItem = (r) => ({
      id: r.id, number: r.number, label: ticketLabel(r.number), title: r.title,
      status: r.status, statusWord: STATUS_WORDS[r.status] || r.status, url: `${PUBLIC_BASE_URL}/#/tickets/${r.id}`,
    });
    const open = rows.filter((r) => !DEVICE_TICKET_CLOSED.has(r.status)).map(toItem);
    const closed = rows
      .filter((r) => DEVICE_TICKET_CLOSED.has(r.status))
      .sort((a, b) => (b.resolved_at || b.closed_at || b.updated_at) - (a.resolved_at || a.closed_at || a.updated_at))
      .slice(0, 10)
      .map(toItem);
    return res.json({ open, closed, canCreate });
  });

  // --- Wiederkehrende Störungen (Paket D2): Hinweis auf der doku-Geräteseite ----------------------
  // „Alarm 4× in 30 Tagen – Problem-Ticket T-…“. Nur Absender doku (Dienst-Token, im Übergang das
  // Console-Geheimnis), immer 404 statt 403; Kunde UND Gerät sind Pflicht (ohne Kunde gibt es nichts).
  // Nur nicht ignorierte Muster, deren letztes Vorkommen im Zeitfenster liegt; Vorfälle und das
  // Problem-Ticket nach der Sichtbarkeit des durchgereichten Aufrufers (wie devices/tickets).
  app.get("/api/internal/recurrences", async (req, res) => {
    if (!consoleAuthOk(req, ["doku"])) return res.status(404).end();
    const centralId = String(req.query.customer || "").trim().slice(0, 64);
    const deviceKey = String(req.query.device || "").trim().toLowerCase();
    if (!centralId || !/^[gr][1-9][0-9]{0,11}$/.test(deviceKey)) return res.status(404).end();
    logConsoleCaller(req, "recurrences");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
    if (!customer || !VIS.isActiveCustomerId(db, customer.id) || !sc.has(customer.id)) return res.json({ items: [] });
    const visible = await consoleVisibility(req);
    const now = Date.now();
    const rows = db
      .prepare(`SELECT * FROM ticket_recurrences WHERE customer_id = ? AND device_key = ? AND dismissed_at IS NULL AND last_at >= ? - window_days * 86400000 ORDER BY last_at DESC LIMIT 10`)
      .all(customer.id, deviceKey, now);
    const items = [];
    for (const row of rows) {
      const view = RECUR.viewRecurrence(db, row, { ticketLabel, statusWord: (s) => STATUS_WORDS[s] || s, visible: visible ? (t) => visible(t.id) : null });
      if (!view.incidents.length) continue;
      const problem = view.problem && (!visible || visible(view.problem.id))
        ? { label: view.problem.label, title: view.problem.title, word: view.problem.word, statusWord: view.problem.statusWord, url: `${PUBLIC_BASE_URL}/#/tickets/${view.problem.id}` }
        : null;
      items.push({
        id: view.id, kind: view.kind, kindWord: view.kindWord, title: view.title, count: view.count, windowDays: view.windowDays, countText: view.countText,
        lastAt: view.lastAt, problem, url: `${PUBLIC_BASE_URL}/#/wiederkehrend?id=${view.id}`,
      });
    }
    res.json({ items });
  });

  // --- „Verknüpft" (Paket objektref, 2026-10-01): Verknüpfungen einer Objektreferenz ------------
  // Fan-out des Kundenstamms (customers/lib/console/related.js). Dieselbe Auth wie die Console-
  // Endpunkte oben (immer 404), die Abfrage wird als eigener Schritt geprüft (ungültig: 400). Ohne
  // Aufrufer gibt es nichts — die Console fragt immer mit X-Console-Actor; ohne Recht antwortet die
  // Route leer statt mit 403 (lib/related.js: ein unsichtbares Ticket verrät nicht einmal den Kunden).
  app.get("/api/internal/related", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    const query = OBJECT_REF.parseRelatedQuery(req.query);
    if (!query.ok) return res.status(400).json({ error: query.error });
    if (!consoleHeader(req, "X-Console-Actor")) return res.json({ groups: [] });
    logConsoleCaller(req, "related");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    // Kundenkreis (Spec 4.5): Tickets fremder Kunden gelten als unsichtbar; ein fremder Kunde als
    // Bezug liefert nichts (auch keine Vertragsnamen), wie ein unbekannter.
    if (sc.restricted && query.ref.app === "customers" && query.ref.type === "customer") {
      const local = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(String(query.ref.id));
      if (!local || !sc.has(local.id)) return res.json({ groups: [] });
    }
    const [visible, canQuotes, canProjects] = await Promise.all([
      consoleVisibility(req), consoleHasPerm(req, "angebote.sehen"), consoleHasPerm(req, "projekte.sehen"),
    ]);
    return res.json({ groups: RELATED.relatedGroups(db, query, { baseUrl: PUBLIC_BASE_URL, domain: DOMAIN, visible: scopedVisible(visible, sc), canQuotes, canProjects }) });
  });

  // --- Offboarding (doku, Paket rmm-p1-offboarding): offene Tickets eines Technikers -----------
  // Nur lesend, dieselbe Auth/Antwortregel wie oben. `user` ist der Anmeldename (tickets.assignee).
  // Umgehängt wird in tickets selbst (Liste gefiltert nach Zuständigem → Sammelaktion), deshalb
  // liefert die Antwort den passenden Link mit.
  // `user` ist der Techniker, um den es geht — nicht der Aufrufer. Mit genanntem Aufrufer
  // (X-Console-Actor) nur Tickets aus dessen Kundenkreis (Spec 4.5).
  app.get("/api/internal/offboarding", async (req, res) => {
    if (!consoleAuthOk(req, ["doku"])) return res.status(404).end();
    const user = String(req.query.user || "").trim().slice(0, 150);
    if (!user) return res.status(404).end();
    logConsoleCaller(req, "offboarding");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const rows = db
      .prepare(
        `SELECT t.id, t.number, t.title, t.status, t.updated_at, c.name AS customer_name FROM tickets t
           LEFT JOIN customers c ON c.id = t.customer_id
          WHERE lower(t.assignee) = lower(?) AND t.deleted_at IS NULL AND ${sc.sql("t.customer_id")} ORDER BY t.updated_at DESC`
      )
      .all(user)
      .filter((r) => !DEVICE_TICKET_CLOSED.has(r.status));
    return res.json({
      count: rows.length,
      items: rows.slice(0, 50).map((r) => ({
        id: r.id, label: ticketLabel(r.number), title: r.title, customer: r.customer_name || "",
        statusWord: STATUS_WORDS[r.status] || r.status, url: `${PUBLIC_BASE_URL}/#/tickets/${r.id}`,
      })),
      listUrl: `${PUBLIC_BASE_URL}/#/tickets?assignee=${encodeURIComponent(user)}`,
    });
  });

  // --- Export-Paket der Kundenakte (Paket P13 on-offboarding) -----------------------------------
  // Tickets, Kommentare (ohne interne), Zeiten, Verträge, Angebote (JSON + CSV) und
  // Einsatzprotokolle (PDF) eines Kunden. Geheimnis wie oben (404), danach nur der Kundenstamm als
  // Aufrufer, 3 Exporte je Kunde und Stunde (lib/customer-export-kit.js).
  // Mit genanntem Aufrufer (Spec 4.5): ein Kunde außerhalb seines Kreises antwortet wie ein
  // unbekannter (envelope.notFound). Die Drossel ist eine für alle Anfragen.
  const exportLimiter = EXPORT_KIT.createExportLimiter();
  const exportVersion = require("./package.json").version;
  app.get("/api/internal/export", async (req, res) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    logConsoleCaller(req, "export");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    return EXPORT_KIT.exportHandler({
      app: "tickets",
      version: exportVersion,
      limiter: exportLimiter,
      build: (centralId, envelope) => {
        const local = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
        if (local && !sc.has(local.id)) return envelope.notFound();
        return buildTicketsExport(db, centralId, envelope, { brandName: BRAND_NAME });
      },
    })(req, res);
  });

  // --- Geräteliste (doku, Paket T2 2026-09-24): offene Tickets je Gerät, gebündelt ---------------
  //
  // Dieselbe Auth/Antwortregel wie oben. `devices` ist eine kommagetrennte Liste von
  // Geräteakte-Schlüsseln (g<id>/r<id>), höchstens 200 — die Geräteliste eines oder aller Kunden
  // (Spec „Zentrale Geräteliste") braucht EINEN Sammelaufruf für die Spalte „offene Tickets" statt
  // eines Aufrufs je Zeile. Nur die Zahl, keine Titel/Nummern: mehr braucht die Listenspalte nicht.
  app.get("/api/internal/devices/tickets-by-device", async (req, res) => {
    if (!consoleAuthOk(req, ["doku"])) return res.status(404).end();
    const centralId = String(req.query.customer || "").trim();
    const keys = String(req.query.devices || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[gr][1-9][0-9]*$/.test(s))
      .slice(0, 200);
    if (!centralId || keys.length === 0) return res.json({ items: [] });
    logConsoleCaller(req, "devices/tickets-by-device");
    const sc = await consoleScopeOr503(req, res);
    if (!sc) return undefined;
    const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
    if (!customer || !sc.has(customer.id)) return res.json({ items: keys.map((k) => ({ device: k, open: 0 })) });
    const placeholders = keys.map(() => "?").join(",");
    const visible = await consoleVisibility(req);
    const rows = db
      .prepare(
        `SELECT id, COALESCE(NULLIF(json_extract(device_ref_json, '$.key'), ''), 'g' || json_extract(device_ref_json, '$.deviceId')) AS device_key,
                status
           FROM tickets
          WHERE customer_id = ? AND deleted_at IS NULL
            AND COALESCE(NULLIF(json_extract(device_ref_json, '$.key'), ''), 'g' || json_extract(device_ref_json, '$.deviceId')) IN (${placeholders})`
      )
      .all(customer.id, ...keys);
    const counts = new Map();
    for (const r of rows) {
      if (DEVICE_TICKET_CLOSED.has(r.status)) continue;
      if (visible && !visible(r.id)) continue;
      counts.set(r.device_key, (counts.get(r.device_key) || 0) + 1);
    }
    return res.json({ items: keys.map((k) => ({ device: k, open: counts.get(k) || 0 })) });
  });

  // --- Wissensdatenbank (know, Ausbau-Runde 2026-09-24 "Rückverweise"): welche(s) Ticket(s) hat
  // diesen Wissensartikel erzeugt ("Verwendet in Tickets" in der know-Artikelansicht) -----------
  //
  // Dieselbe Auth/Antwortregel wie oben (Dienst-Token, immer 404 statt 403/400).
  // know_entry_id ist heute 1:1 (ein Ticket erzeugt höchstens einen Artikel über
  // POST /api/tickets/:id/know-entry, siehe unten) -- die Route liefert trotzdem eine Liste, damit
  // sich daran künftig nichts ändern müsste, sollte ein Artikel einmal von mehreren Tickets aus
  // referenziert werden können.
  app.get("/api/internal/tickets/by-know-entry/:entryId", (req, res) => {
    if (!consoleAuthOk(req, ["know"])) return res.status(404).end();
    const entryId = Number(req.params.entryId);
    if (!Number.isInteger(entryId) || entryId <= 0) return res.status(404).end();
    logConsoleCaller(req, "tickets/by-know-entry");
    const rows = db.prepare(`SELECT id, number, title, status FROM tickets WHERE know_entry_id = ? AND deleted_at IS NULL`).all(entryId);
    const tickets = rows.map((r) => ({
      id: r.id,
      number: r.number,
      label: ticketLabel(r.number),
      title: r.title,
      status: r.status,
      statusWord: STATUS_WORDS[r.status] || r.status,
      url: `${PUBLIC_BASE_URL}/#/tickets/${r.id}`,
    }));
    res.json({ tickets });
  });

  // --- Zentraler E-Mail-Eingang (Vertrag Einstellungen 5.5) ----------------------------------------
  // settings holt das zentrale Postfach ab und reicht jede Nachricht geparst hierher. Wie die
  // Console-Endpunkte VOR der Internal-Auth-Sperre: settings kennt INTERNAL_SECRET nicht, es weist
  // sich mit seinem Dienst-Token aus; nur iss settings ist zugelassen — keine andere App kann
  // Kundenmails einschleusen (Sicherheitsreview 2026-09-23). Ohne gültiges Token 404. Die Antwort steuert, was settings mit der Nachricht tut:
  //   2xx  verarbeitet (auch „verworfen" — Dublette, Auto-Antwort, Schleife …) → als gelesen markieren
  //   4xx  dauerhaft kaputt (Format) → als gelesen markieren, im Protokoll vermerken
  //   5xx  später erneut (Datenbank klemmt; oder Eingang „durch Umgebung belegt", s. u.)
  // „Durch Umgebung belegt": Ist TICKETS_IMAP_* gesetzt, läuft tickets' eigener Abruf weiter und
  // der zentrale Eingang wird NICHT angenommen. Bewusst 503 statt 4xx: settings lässt die Nachricht
  // dann ungelesen liegen — zeigen beide auf dasselbe Postfach, holt der eigene Abruf sie ab, statt
  // dass settings sie als gelesen markiert und sie so dem eigenen Abruf entzieht.
  function settingsAuth(req, res) {
    if (!serviceAuth.authenticateService(req, { app: "tickets", allow: ["settings"] }).ok) {
      res.status(404).end();
      return false;
    }
    return true;
  }
  function inboundState() {
    return inbound.imapConfigured() ? { accepting: false, reason: "durch-umgebung-belegt" } : { accepting: true, reason: null };
  }
  app.get("/api/internal/mail/inbound", (req, res) => {
    if (!settingsAuth(req, res)) return;
    res.json(inboundState());
  });
  // Erst das Secret, DANN den bis zu 30 MB großen Rumpf lesen — ein fremder Aufrufer soll den
  // Dienst nicht mit großen Anfragen beschäftigen können.
  const settingsAuthFirst = (req, res, next) => (settingsAuth(req, res) ? next() : undefined);
  app.post("/api/internal/mail/inbound", settingsAuthFirst, express.json({ limit: "30mb" }), async (req, res) => {
    const state = inboundState();
    if (!state.accepting) {
      res.setHeader("Retry-After", "300");
      return res.status(503).json({ error: state.reason });
    }
    const parsed = inbound.fromContract(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    let result;
    try {
      result = await inbound.handleMail(parsed.mail, mailHooks);
    } catch (err) {
      console.error("tickets: Nachricht aus dem zentralen Eingang nicht verarbeitet:", err.message);
      return res.status(500).json({ error: "verarbeitung-fehlgeschlagen" });
    }
    res.json({ ok: true, action: result.action, ticketId: result.ticketId || null });
  });

  // --- Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket; lib/alerts.js) ------------------------------
  // status, doku (RMM) und lookup melden Alarme hierher. Nur Dienst-Tokens dieser drei
  // Dienste — nicht INTERNAL_SECRET (das App-Gate hinter Caddy). Wie die Endpunkte oben VOR der
  // allgemeinen Sperre und immer 404 statt 403.
  // Erst das Token, dann der (kleine) Rumpf; dazu eine Mengenbremse je Aufrufer.
  const ALERTS_READY = serviceAuth.isReady(); // Empfänger: eigener Schlüssel genügt
  const alertsAuthFirst = serviceAuth.serviceAuth({ app: "tickets", allow: ["status", "doku", "lookup"], rejectStatus: 404 });
  const alertIntake = ALERTS.createAlertIntake({
    db,
    createTicket: (...args) => createTicket(...args),
    setStatus: (...args) => setStatus(...args),
    addEvent: (...args) => addEvent(...args),
    unassignedCustomerId,
    ticketLabel,
    ticketUrl,
    linkTickets: (a, b, now) => db.prepare("INSERT OR IGNORE INTO ticket_links (a_id, b_id, kind, created_by, created_at) VALUES (?, ?, 'bezug', NULL, ?)").run(a, b, now),
    // Paket P7: Kundenschalter „Automatisch schließen bei Entwarnung" (customers, Cache 60 s).
    automation: options.customerAutomation || createCustomerAutomation({ app: "tickets" }),
  });
  const alertLimiter = rateLimiter({ windowMs: 60 * 1000, max: 600 });
  app.post("/api/internal/alerts", alertsAuthFirst, alertLimiter, express.json({ limit: "64kb" }), async (req, res, next) => {
    const v = ALERTS.validateAlert(req.body, { sanitizeDevice: dokuDevices.sanitizeRef });
    if (v.error) return res.status(400).json({ error: v.error });
    // Quelle an den bestätigten Absender binden (Audit A6): status → status, doku → doku-rmm, lookup → lookup.
    if (!ALERTS.sourceMatchesCaller(req.serviceCaller, v.value.source)) return res.status(403).json({ error: "source passt nicht zum aufrufenden Dienst" });
    let out;
    try {
      out = await alertIntake.receive(v.value, Date.now());
    } catch (err) {
      if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
      return next(err);
    }
    // Wiederkehrende Störungen (Paket D2): derselbe Alarm 3× in 30 Tagen → Muster „Alarm wiederholt".
    if (out.ticketId && ["created", "refired", "grouped"].includes(out.action)) detectRecurrence((opts) => RECUR.checkAlarm(db, v.value.source, v.value.externalId, opts));
    res.json({ ok: true, action: out.action, ticket: out.ticket });
    // Anlage-Mail wie bei jedem neuen Ticket, NACH dem Commit (announceNewTicket fängt selbst ab).
    if (out.created && out.ticketId) announceNewTicket(out.ticketId, null);
  });

  // --- DSGVO: Kontakt anonymisieren (Re-Audit R2, Paket R-T3; lib/contact-scrub.js) --------------
  // Der Kundenstamm meldet einen anonymisierten Ansprechpartner. Nur ein
  // Dienst-Token von customers — ein schreibender Löschpfad gehört keiner anderen App. Wie die Endpunkte oben VOR der
  // allgemeinen Sperre und immer 404 statt 403. Rumpf: { emailHash } (SHA-256 der Adresse, optional).
  app.post("/api/internal/contacts/:contactId/anonymize", serviceAuth.serviceAuth({ app: "tickets", allow: ["customers"], rejectStatus: 404 }), express.json({ limit: "4kb" }), (req, res) => {
    const contactId = String(req.params.contactId || "").trim().slice(0, 64);
    const hash = (req.body || {}).emailHash;
    if (!contactId) return res.status(400).json({ error: "Kontakt fehlt" });
    if (hash != null && !/^[0-9a-f]{64}$/.test(String(hash))) return res.status(400).json({ error: "emailHash muss SHA-256 (hex) sein" });
    const result = CONTACT_SCRUB.scrubContact(db, { contactId, emailHash: hash || null, now: Date.now() });
    console.log(`tickets: Kontakt ${contactId} anonymisiert (${result.affectedTickets} Tickets, ${result.comments} Kommentare, ${result.ratings} Bewertungen, ${result.events} Ereignisse)`);
    res.json({ ok: true, ...result });
  });

  // --- Rückkanal runbooks → Ticket (Tiefe-Runde runbooks-tiefe, Audit A5/S3 R3) -----------------
  // Ein aus diesem Ticket gestarteter Durchlauf meldet Beginn, Abschluss, erneutes Öffnen und Abbruch
  // als INTERNEN Kommentar (runbooks/lib/ticket-feedback.js, geordnete Outbox dort). Beim Abschluss
  // setzt er auf Wunsch den Status (gelöst/geschlossen; Einstellung am Durchlauf, Vorgabe aus).
  // Nur Dienst-Token von runbooks, wie die Endpunkte
  // oben VOR der allgemeinen Sperre und sonst immer 404. Idempotent über `key` (Verlauf).
  // Antwort 410, wenn es das Ticket nicht (mehr) gibt — runbooks versucht es dann nicht erneut.
  const RUNBOOK_NOTE_KINDS = ["started", "completed", "reopened", "cancelled", "resumed"];
  app.post("/api/internal/tickets/:id/runbook-note", serviceAuth.serviceAuth({ app: "tickets", allow: ["runbooks"], rejectStatus: 404 }), express.json({ limit: "16kb" }), (req, res) => {
    const b = req.body || {};
    const key = typeof b.key === "string" ? b.key.trim().slice(0, 120) : "";
    const text = typeof b.text === "string" ? b.text.trim().slice(0, 4000) : "";
    if (!key || !text || !RUNBOOK_NOTE_KINDS.includes(b.kind)) return res.status(400).json({ error: "key, kind und text erforderlich" });
    const setStatusTo = b.kind === "completed" && ["geloest", "geschlossen"].includes(b.setStatus) ? b.setStatus : "";
    const runId = Number(b.runId);
    if (!Number.isInteger(runId) || runId <= 0) return res.status(400).json({ error: "runId erforderlich" });
    const row = q.ticket.get(Number(req.params.id));
    if (!row) return res.status(410).json({ error: "Ticket nicht gefunden" });
    // Nur Durchläufe, die aus DIESEM Ticket gestartet wurden (Verlaufseintrag „runbook“ mit runId
    // bzw. — ältere Einträge — der Durchlauf-URL), dürfen hierher melden (Review).
    const linked = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'runbook'").all(row.id).some((e) => {
      const p = parseJsonObject(e.payload) || {};
      if (Number(p.runId) === runId) return true;
      const m = /\/runs\/(\d+)(?:[?#/]|$)/.exec(String(p.url || ""));
      return !!m && Number(m[1]) === runId;
    });
    if (!linked) return res.status(404).json({ error: "Durchlauf ist nicht mit diesem Ticket verknüpft" });
    const seen =db.prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'runbook_update' AND json_extract(payload, '$.key') = ?").get(row.id, key);
    if (seen) return res.json({ ok: true, duplicate: true });
    const now = Date.now();
    const actor = "runbooks";
    let result = { changed: false, resolvedNow: false };
    db.transaction(() => {
      db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)").run(row.id, actor, text, now);
      addEvent(row.id, actor, "runbook_update", {
        key, kind: b.kind, name: typeof b.title === "string" ? b.title.slice(0, 200) : null,
        url: typeof b.url === "string" && /^https?:\/\//.test(b.url) ? b.url.slice(0, 500) : null,
        progress: typeof b.progressLabel === "string" ? b.progressLabel.slice(0, 40) : null,
      }, now);
      // Nur vorwärts: ein schon gelöstes/geschlossenes Ticket bleibt, wie es ist.
      if (setStatusTo && !["geloest", "geschlossen"].includes(row.status)) result = setStatus(row, setStatusTo, actor, now, { via: "runbook" });
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
    })();
    if (result.changed) afterTicketChangeInBackground(q.ticket.get(row.id), { resolvedNow: result.resolvedNow, notices: [statusNotice(setStatusTo)], actor, now });
    res.json({ ok: true, statusChanged: result.changed });
  });

  // --- Rückkanal doku → Ticket (Paket rmm-im-ticket, D4) ------------------------------------------
  // Wer in doku aus einer Ticket-Übergabe heraus handelt (Neustart anfragen, Skript starten,
  // Fernzugriff öffnen), lässt doku hier eine interne Notiz anlegen. Absender nur doku (Dienst-Token,
  // nichts anderes), VOR der App-Sperre, ohne Ausweis immer 404. Den Wortlaut baut
  // tickets selbst aus Art, Ausgang und Nutzer (doku liefert keinen Freitext), die Notiz gilt nur für das
  // Gerät und den Kunden dieses Tickets, zählt nicht als Reaktion, ändert nichts am Status und löst keine
  // Benachrichtigung aus. Höchstens 40 Notizen je Ticket und Stunde.
  const RMM_NOTE_KINDS = ["reboot", "script", "remote"];
  const RMM_NOTE_LIMIT_PER_HOUR = 40;
  app.post("/api/internal/tickets/:id/rmm-note", serviceAuth.serviceAuth({ app: "tickets", allow: ["doku"], rejectStatus: 404 }), express.json({ limit: "4kb" }), (req, res) => {
    const id = /^[1-9]\d{0,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
    if (!id) return res.status(404).end();
    // Prüfung: eigener, ablehnender Schritt vor dem Schreiben.
    const b = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const oneLine = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);
    const kind = typeof b.kind === "string" && RMM_NOTE_KINDS.includes(b.kind) ? b.kind : "";
    const outcome = b.outcome === undefined ? "done" : b.outcome;
    const detail = b.detail === undefined ? "" : b.detail;
    if (!kind || !["done", "held"].includes(outcome) || !deviceBrief.KEY_RE.test(String(b.deviceKey || "")) || !deviceBrief.CENTRAL_RE.test(String(b.customer || ""))
      || !oneLine(b.actor, 150) || (detail !== "" && !oneLine(detail, 120))) {
      return res.status(400).json({ error: "kind, deviceKey, customer und actor erforderlich (outcome done|held, detail höchstens 120 Zeichen)" });
    }
    const row = q.ticket.get(id);
    if (!row) return res.status(410).json({ error: "Ticket nicht gefunden" });
    const ref = parseJsonObject(row.device_ref_json);
    const centralId = (q.customer.get(row.customer_id) || {}).central_id || null;
    if (!ref || dokuDevices.normalizeKey(ref.key, ref.deviceId) !== b.deviceKey || !centralId || centralId !== b.customer) {
      return res.status(409).json({ error: "Gerät und Kunde gehören nicht zu diesem Ticket" });
    }
    const now = Date.now();
    const recent = db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ? AND author = 'doku' AND internal = 1 AND created_at > ?").get(id, now - 3600 * 1000).n;
    if (recent >= RMM_NOTE_LIMIT_PER_HOUR) return res.status(429).json({ error: "Zu viele Notizen für dieses Ticket" });
    const who = userDisplayNames().get(b.actor) || b.actor;
    const where = `(Gerät ${ref.name || b.deviceKey})`;
    const text = {
      reboot: outcome === "held" ? `Neustart von ${who} vorgemerkt, die Bedenkzeit läuft ${where}` : `Neustart angefragt von ${who} ${where}`,
      script: `Skript ${detail ? `„${detail}“ ` : ""}gestartet von ${who} ${where}`,
      remote: `Fernzugriff${detail ? ` (${detail})` : ""} gestartet von ${who} ${where}`,
    }[kind];
    db.transaction(() => {
      db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, 'doku', ?, 1, ?)").run(id, text, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, id);
    })();
    res.json({ ok: true });
  });

  // Kunden-Starter (doku): legt einen Vertrag für einen Kunden an, den doku gerade zentral angelegt
  // hat. Gleiche Prüfung und gleicher Insert wie POST /api/contracts (kein Audit/Ereignis dort).
  // Der Kunde kommt als zentrale uuid; kennt tickets ihn noch nicht (Sync-Verzug), wird genau einmal
  // gezogen, danach 409 kunde_unbekannt. SLA: Zahl = Reaktionsstunden für „normal", Tabelle je
  // Priorität, fehlend = Standard aus den Einstellungen (slaHoursFor greift ohnehin darauf zurück);
  // slaResolveHours entsprechend, ohne Angabe null.
  app.post("/api/internal/contracts", serviceAuth.serviceAuth({ app: "tickets", allow: ["doku"], rejectStatus: 404 }), express.json({ limit: "8kb" }), async (req, res) => {
    const b = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const centralId = typeof b.customerCentralId === "string" ? b.customerCentralId.trim() : "";
    if (!centralId) return res.status(400).json({ error: "customerCentralId erforderlich" });
    const slaOf = (v) => (typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) ? { normal: Number(v) } : v);
    const input = {
      name: b.name,
      kind: b.kind,
      period: b.period == null || b.period === "" ? "monat" : b.period,
      periodStart: b.periodStart == null || b.periodStart === "" ? `${todayIso().slice(0, 8)}01` : b.periodStart,
      hoursIncluded: b.hoursIncluded,
      slaResponseHours: slaOf(b.slaResponseHours),
      slaResolveHours: slaOf(b.slaResolveHours),
      notes: b.notes,
      customerId: 1, // Platzhalter für die Prüfung, die echte Kunden-ID folgt nach dem Nachschlagen
    };
    const v = V.validateContract(input);
    if (v.error) return res.status(400).json({ error: v.error });
    const customerFor = () => db.prepare("SELECT id, active FROM customers WHERE central_id = ?").get(centralId);
    let customer = customerFor();
    if (!customer) {
      try { await sync.pull(); } catch (err) { console.warn("tickets: Pull für interne Vertragsanlage fehlgeschlagen:", err.message); }
      customer = customerFor();
    }
    if (!customer) return res.status(409).json({ error: "kunde_unbekannt" });
    if (customer.active != null && !customer.active) return res.status(409).json({ error: "Kunde im Papierkorb" });
    const info = insertContract({ ...v.value, customerId: customer.id }, null);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  // --- Ereignis-Rückgrat (2026-10-01) -----------------------------------------------------------
  // Abonnent: customers liefert Ereignisse aller Apps (Katalog in lib/stack-events.js), tickets
  // reicht sie an die externen Webhooks weiter, die den Typ abonniert haben (lib/webhooks.js).
  // Dieselbe Prüfung wie die Console-Endpunkte (consoleAuthOk, nur von customers, immer 404), VOR
  // der App-Sperre.
  app.post("/api/internal/events/ingest", (req, res, next) => {
    if (!consoleAuthOk(req, ["customers"])) return res.status(404).end();
    next();
  }, express.json({ limit: "512kb" }), async (req, res) => {
    if (!app.webhooks) return res.status(503).json({ error: "Webhooks noch nicht bereit" });
    try {
      const r = await app.webhooks.ingestStackEvents(req.body && req.body.events);
      res.status(r.status).json(r.body);
    } catch (err) {
      console.error("tickets: Ereignisse aus dem Rückgrat nicht verarbeitet:", err.message);
      res.status(500).json({ error: "Verarbeitung fehlgeschlagen" });
    }
  });
  // Zustand der eigenen Outbox und „Erneut zustellen" (Karte „Ereignisse" in settings über customers).
  const outboxRoutes = stackEvents ? stackEvents.outboxHandlers({ app: "tickets", getEmitter: () => app.stackEvents }) : null;
  app.get("/api/internal/events/outbox-status", (req, res) => {
    if (!consoleAuthOk(req, ["customers"]) || !outboxRoutes) return res.status(404).end();
    outboxRoutes.status(req, res);
  });
  app.post("/api/internal/events/outbox-retry", (req, res) => {
    if (!consoleAuthOk(req, ["customers"]) || !outboxRoutes) return res.status(404).end();
    outboxRoutes.retry(req, res);
  });

  // App-Sperre (Caddy → tickets; auch der Selbstaufruf der öffentlichen API): dauerhaft das
  // Geheimnis INTERNAL_SECRET, kein Dienst-Token (Nutzer-Auth, nicht Übergang).
  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use(appLock(INTERNAL_SECRET));
  app.set("trust proxy", true);
  // CSRF-Schutz (Muster settings/server.js): eine ändernde Anfrage aus dem Browser muss von dieser
  // Origin kommen. Ohne diese Sperre könnte eine Seite derselben Site (z. B. eine Kundenwebsite
  // unter *.sites.<domain>, SameSite=Lax lässt die Sitzung dort mitgehen) per Formular mit
  // text/plain Routen ohne Rumpf auslösen (Timer, Beobachten, Wartungsplan ausführen …).
  // Sec-Fetch-Site kann keine Webseite fälschen; fehlt er, entscheidet Origin gegen den Host.
  // Anfragen ohne beide Header kommen nicht aus einem Browser-Formular (Server, Tests) und bleiben.
  app.use((req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
    if (crossSite(req)) return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt." });
    next();
  });
  // Einsatzprotokoll: die Unterschrift (PNG bis 200 KB) kommt base64 im JSON — nur diese eine Route
  // bekommt einen größeren Rumpf; der allgemeine Parser danach lässt den gelesenen Rumpf stehen.
  app.post("/api/tickets/:id/protocols", express.json({ limit: PROT.BODY_LIMIT }));
  app.use(express.json({ limit: "256kb" }));
  app.use(express.static(path.join(__dirname, "public"), {
    maxAge: "5m",
    // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
    setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); },
  }));

  function requireAdmin(req, res, next) {
    if (!authUser(req).isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
    next();
  }

  // Rechte aus den Rollen der Einstellungen (lib/permissions.js): setzt req.perms und prüft die
  // Tabelle Methode + Pfad → Recht, Exporte und Preise — vor allen Routen, auch denen aus lib/.
  app.use(PERMISSIONS.permissionMiddleware(authUser));
  // Ohne „Alle Tickets sehen" ist ein fremdes Ticket auch per ID nicht erreichbar (404 wie ein
  // unbekanntes, damit die Antwort nicht verrät, dass es die Nummer gibt).
  app.use((req, res, next) => {
    if (!req.perms || req.perms.has("tickets.alle-sehen")) return next();
    const ticketId = PERMISSIONS.ticketIdForPath(db, req.path);
    if (ticketId == null) return next();
    // Auch ein gelöschtes fremdes Ticket bleibt „Nicht gefunden“: Wiederherstellen und endgültig Löschen
    // gehen nur mit Sicht darauf, und „im Papierkorb“ verrät nichts über fremde Tickets.
    const row = db.prepare("SELECT assignee, created_by FROM tickets /* mit Papierkorb: Sichtprüfung auch für Papierkorb-Schritte */ WHERE id = ?").get(ticketId);
    if (row && !PERMISSIONS.ticketVisible(req, row, authUser(req).username)) return res.status(404).json({ error: "Nicht gefunden" });
    next();
  });

  // Kundenkreis („Rechte je Kunde", Spec 2026-12-07): zentraler Riegel über lib/scope-map.js für ALLE
  // Routen. Beschränkte Konten: fremder oder unbekannter Kunde 404 (byte-gleich), nicht eingeordnete
  // /api/-Route 404; Listen filtern im Handler mit req.scope. Unbeschränkte, Superuser und
  // SCOPE_ENFORCE=off: keine Änderung. Der Sammelkunde „Unzugeordnet" (Mails ohne passenden Absender
  // = Tickets ohne Kunde) liegt NIE im Kreis eines beschränkten Kontos (Entscheidung 6).
  const scopes = createScope({
    app: "tickets",
    isAdmin: (req) => authUser(req).isAdmin,
    username: (req) => authUser(req).username,
    localCustomers: async (centrals) => {
      if (!centrals.length) return [];
      return db.prepare(`SELECT id, central_id FROM customers WHERE name <> ? AND central_id IN (${centrals.map(() => "?").join(",")})`).all(UNASSIGNED_CUSTOMER, ...centrals);
    },
    notFound: (req, res) => res.status(404).json({ error: "Nicht gefunden" }),
  });
  app.scopes = scopes;
  // Besitzer-/Kontoprüfung über settings (aktiv? heutige Uid?) für API-Schlüssel, Webhooks und den
  // Kundenkreis von Empfängern und Kalender-Feed (lib/notify-scope.js, Welle 2 P7).
  const API_KEYS = require("./lib/api-keys");
  const apiOwnerActive = options.apiOwnerActive || API_KEYS.createOwnerCheck();
  const recipientScope = require("./lib/notify-scope").createRecipientScope({ db, scopes, ownerCheck: apiOwnerActive });
  N.setRecipientScope(recipientScope);
  app.recipientScope = recipientScope;
  app.scopeGuard = scopes.guard(require("./lib/scope-map")(db));
  app.use(app.scopeGuard);

  // Papierkorb (Design-Welle 5): ein gelöschtes Ticket und alles, was über eigene Kennungen daran hängt
  // (Anhang, Protokoll, Termin, Aufgabe, Zeit, Material), ist für jeden Pfad weg — 404 mit klarer
  // Meldung, auch für Admins und auch beim Schreiben. Durch dürfen nur die Papierkorb-Schritte selbst
  // (Löschen liefert dann 409 „liegt schon im Papierkorb", Wiederherstellen, endgültig löschen). Hinter
  // dem Kundenkreis-Riegel, damit ein fremdes Ticket nie „im Papierkorb" meldet.
  app.use((req, res, next) => {
    const p = PERMISSIONS.normPath(req.path);
    if (!p.startsWith("/api/") || p.startsWith("/api/internal/") || p.startsWith("/api/public/")) return next();
    const trashStep = (req.method === "DELETE" && /^\/api\/tickets\/\d+$/.test(p)) || (req.method === "POST" && /^\/api\/tickets\/\d+\/(restore|purge)$/.test(p));
    if (trashStep) return next();
    const ticketId = PERMISSIONS.ticketIdForPath(db, p);
    if (ticketId == null) return next();
    const row = db.prepare("SELECT deleted_at FROM tickets /* mit Papierkorb: Prüfung selbst */ WHERE id = ?").get(ticketId);
    if (row && row.deleted_at) return res.status(404).json({ error: TRASH.TRASH_MESSAGE });
    return next();
  });

  // --- Statements ---------------------------------------------------------------------------------
  const q = {
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    contract: db.prepare("SELECT * FROM contracts WHERE id = ?"),
    // Papierkorb (Design-Welle 5): Handler sehen ein gelöschtes Ticket nicht; nur die Papierkorb-Routen
    // (Wiederherstellen, endgültig löschen) lesen es über ticketAny.
    ticket: db.prepare("SELECT * FROM tickets WHERE id = ? AND deleted_at IS NULL"),
    ticketAny: db.prepare("SELECT * FROM tickets /* mit Papierkorb: nur Papierkorb-Routen */ WHERE id = ?"),
    team: db.prepare("SELECT * FROM teams WHERE id = ?"),
    recurring: db.prepare("SELECT * FROM recurring_tickets WHERE id = ?"),
    automation: db.prepare("SELECT * FROM automations WHERE id = ?"),
    touchUser: db.prepare(
      `INSERT INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET name = excluded.name, email = excluded.email, last_seen_at = excluded.last_seen_at`
    ),
    insertEvent: db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)"),
  };

  // Die Anhänge liegen als Dateien neben der Datenbank; ein DELETE auf `attachments` räumt sie
  // nicht mit weg. Deshalb bekommt der Adapter hier eine Hülle: sie merkt sich vor dem endgültigen
  // Löschen die Pfade des Kunden und entfernt die Dateien danach. lib/customers-sync.js bleibt
  // unangetastet (byteidentische Kopie im ganzen Stack).
  function purgeWithAttachments(adapter) {
    return {
      ...adapter,
      // Zusammenführung (Re-Audit R2, Bug 11): Abrechnungsläufe ziehen zum Zielkunden mit — nicht
      // über CUSTOMER_REFS (der Purge würde sie sonst löschen), sondern hier (lib/billing.js).
      remapRefs(fromLocalId, toLocalId) {
        db.transaction(() => {
          adapter.remapRefs(fromLocalId, toLocalId);
          BILLING.remapCustomer(db, fromLocalId, toLocalId);
          QUOTES.remapCustomer(db, fromLocalId, toLocalId);
          // Offene Gerätezählungen ziehen mit (die Verträge tun es über CUSTOMER_REFS); festgeschriebene
          // bleiben unverändert beim Lauf (Trigger).
          db.prepare("UPDATE device_counts SET customer_ref = ? WHERE customer_ref = ? AND billing_run_id IS NULL").run(toLocalId, fromLocalId);
        })();
      },
      purge(localId) {
        // Abrechnungsläufe: nur Entwürfe gehen mit, festgeschriebene bleiben als Snapshot (GoBD).
        BILLING.purgeDraftsOf(db, localId);
        // Angebote: nur nie versendete Entwürfe gehen mit, versendete bleiben als Geschäftsvorfall.
        QUOTES.purgeDraftsOf(db, localId);
        db.prepare("DELETE FROM device_counts WHERE customer_ref = ? AND billing_run_id IS NULL").run(localId);
        const paths = db
          .prepare("SELECT a.path FROM attachments a JOIN tickets t /* mit Papierkorb: Kunden-Purge räumt alles */ ON t.id = a.ticket_id WHERE t.customer_id = ?")
          .all(localId)
          .map((r) => r.path);
        // Mail-Protokoll: ticket_id wird beim Löschen der Tickets NULL (ON DELETE SET NULL) — Absender
        // und Betreff gehen vorher mit, nur die Message-ID bleibt zur Dublettenerkennung (Audit E3).
        db.prepare("UPDATE mail_messages SET from_email = NULL, subject = NULL WHERE ticket_id IN (SELECT id FROM tickets /* mit Papierkorb: Kunden-Purge räumt alles */ WHERE customer_id = ?)").run(localId);
        const result = adapter.purge(localId);
        for (const p of paths) {
          try {
            A.removeFile(ATTACHMENTS_DIR, p);
          } catch (err) {
            console.error("tickets: Anhangdatei konnte nach dem endgültigen Löschen nicht entfernt werden:", err.message);
          }
        }
        return result;
      },
    };
  }

  // --- Kundenstamm-Abgleich (customers-sync.js) ----------------------------------------------------
  // tickets' customers.created_at ist NOT NULL ohne Vorgabewert (Alt-Schema von vor dem
  // Kundenstamm) — `defaults` sagt dem Adapter, diese Spalte bei insert() zusätzlich zu den fünf
  // Sync-Spalten zu setzen (Bibliothek seit 2026-09-21 dafür erweitert).
  const customerAdapter = purgeWithAttachments(
    sqliteAdapter(db, {
      table: "customers",
      // Vollständig: JEDE Tabelle mit einer customer_id steht hier (siehe lib/visibility.js).
      // Fehlte eine, blieben nach dem endgültigen Löschen Waisen zurück.
      refs: VIS.CUSTOMER_REFS,
      defaults: () => ({ created_at: Date.now() }),
    })
  );
  const sync = createCustomerSync({
    app: "tickets",
    baseUrl: CUSTOMERS_URL,
    adapter: customerAdapter,
    log: console,
  });
  app.customerSync = sync;
  // Der Adapter ist der Weg, auf dem der Pull endgültig löscht — für Tests (und eine spätere
  // Aufräumroutine) direkt erreichbar, ohne customers-sync.js dafür anzufassen.
  app.customerAdapter = customerAdapter;
  if (CENTRAL_READY) {
    // Fire-and-forget: createApp() ist synchron (server.js ruft .listen() direkt im Anschluss
    // auf). start() wirft nie (Fehler werden intern geloggt), das .catch() ist nur zur Sicherheit.
    // Tests, die eine abgeschlossene Übernahme brauchen, rufen sync.start()/sync.adopt() erneut
    // selbst und awaiten es (idempotent).
    sync
      .start()
      .then(() => deactivateUnassignedCentrally(db, { baseUrl: CUSTOMERS_URL, log: console }))
      .catch((err) => console.warn("tickets: customers-sync konnte nicht starten:", err.message));
  } else {
    console.warn("tickets: Dienst-Schlüssel SERVICE_KEY_TICKETS fehlt — Kundenstamm-Abgleich ist aus, Kunden bleiben lokal.");
  }

  // --- Ereignisse (stack.event/1, Vertrag 2.3) -----------------------------------------------------
  // Die Outbox liegt in derselben SQLite-Datei; `emit` schreibt synchron hinein, der Versand läuft
  // im Hintergrund mit Backoff. Fehlt die Bibliothek (der Customers-Agent legt sie an), bleibt
  // `events` null und jeder Emit ist ein no-op — tickets läuft dann unverändert weiter.
  let events = null;
  if (stackEvents && CENTRAL_READY) {
    try {
      events = stackEvents.createEventEmitter({
        app: "tickets",
        baseUrl: CUSTOMERS_URL,
        adapter: stackEvents.sqliteOutbox(db),
        log: console,
      });
      // start() legt die Outbox-Tabelle an und startet den Versandtimer (unref'd). Fire-and-forget
      // wie beim Kundenstamm-Abgleich: createApp() ist synchron, und ein nicht erreichbarer
      // Kundenstamm darf den Start des Dienstes nicht aufhalten — die Ereignisse warten dann in
      // der Outbox auf den nächsten Durchlauf.
      events.start().catch((err) => console.warn("tickets: Ereignis-Outbox konnte nicht starten:", err.message));
    } catch (err) {
      console.warn("tickets: Ereignis-Outbox konnte nicht starten:", err.message);
      events = null;
    }
  }
  app.stackEvents = events;
  // Zuweisungen und Kommentare aus den eigenen Tabellen als Ereignisse (lib/stack-relay.js); der
  // Takt läuft in start() alle 15 s.
  app.stackRelay = require("./lib/stack-relay").createStackRelay({ db, getEmitter: () => app.stackEvents, ticketUrl, ticketLabel });

  // Ein Ereignis zu einem Ticket. `data` trägt bewusst KEINE Beschreibung und keine Melderdaten:
  // nur Nummer, gekürzter Titel, Priorität, Status (Vertrag 2.3).
  function emitTicketEvent(type, ticket, { actor, now = Date.now(), data: extraData = null } = {}) {
    if (!events || !ticket) return;
    try {
      const customer = q.customer.get(ticket.customer_id) || {};
      events.emit({
        schema: "stack.event/1",
        event_id: crypto.randomUUID(),
        type,
        ts: new Date(now).toISOString(),
        customer_id: customer.central_id || null,
        actor: { kind: actor ? "user" : "system", name: actor || "tickets" },
        subject: { type: "ticket", id: String(ticket.id), label: ticketLabel(ticket.number), url: ticketUrl(ticket), ref: `emha:tickets:ticket:${ticket.id}` },
        data: { number: ticket.number, title: String(ticket.title || "").slice(0, 120), priority: ticket.priority, status: ticket.status, ...(extraData || {}) },
      });
    } catch (err) {
      console.error("tickets: Ereignis konnte nicht abgelegt werden:", err.message);
    }
  }
  app.emitTicketEvent = emitTicketEvent;

  // Wiederkehrende Störung erkannt (Paket D2): einmal je NEUEM Muster, in der Transaktion, die die
  // Zeile anlegt (lib/recurrence.js apply → onCreated). data ohne Freitext außer dem gekürzten Titel.
  function emitRecurrenceEvent(row) {
    if (!events || !row) return;
    try {
      const customer = q.customer.get(row.customer_id) || {};
      events.emit({
        schema: "stack.event/1",
        event_id: crypto.randomUUID(),
        type: "ticket.recurrence_detected",
        ts: new Date(row.created_at || Date.now()).toISOString(),
        customer_id: customer.central_id || null,
        actor: { kind: "system", name: "tickets" },
        subject: { type: "recurrence", id: String(row.id), label: String(row.title || "").slice(0, 120), url: `${PUBLIC_BASE_URL}/#/wiederkehrend?id=${row.id}`, ref: `emha:tickets:recurrence:${row.id}` },
        data: { kind: row.kind, count: row.count, windowDays: row.window_days, title: String(row.title || "").slice(0, 120) },
      });
    } catch (err) {
      console.error("tickets: Ereignis „Wiederkehrende Störung“ konnte nicht abgelegt werden:", err.message);
    }
  }
  // Routen, Akte-Zusätze (Eltern, Kinder, Muster) und „Einzelfälle mitlösen“ (lib/recurrence-routes.js).
  const recurrenceApi = createRecurrenceApi({
    db, authUser, ticketLabel, statusWord: (s) => STATUS_WORDS[s] || s, PERMISSIONS, VIS, LIMITS: V.LIMITS,
    createTicket: (...args) => createTicket(...args),
    setStatus: (...args) => setStatus(...args),
    addEvent: (...args) => addEvent(...args),
    announceNewTicket: (...args) => announceNewTicket(...args),
    knowSearch: (query, req) => knowSearch.search(query, { baseUrl: process.env.KNOW_URL || "http://know:3000", actor: req ? authUser(req) : null }),
  });
  // Tageslauf: höchstens einmal am Tag alle Muster neu bewerten (Zeitfenster rücken weiter).
  const recurrenceJob = { day: null, running: false };
  app.runRecurrenceJob = async (now = Date.now()) => {
    const today = todayIso(now);
    if (recurrenceJob.running || recurrenceJob.day === today) return { skipped: true };
    recurrenceJob.running = true;
    try {
      const out = RECUR.runAll(db, { now, onCreated: emitRecurrenceEvent });
      recurrenceJob.day = today;
      return out;
    } finally {
      recurrenceJob.running = false;
    }
  };
  // Erkennung beim Anlegen und beim Alarm-Eingang: darf das Anlegen nie scheitern lassen.
  function detectRecurrence(fn) {
    try {
      return fn({ onCreated: emitRecurrenceEvent });
    } catch (err) {
      console.error("tickets: Erkennung wiederkehrender Störungen fehlgeschlagen:", err.message);
      return null;
    }
  }

  function customerName(id) {
    const c = id ? q.customer.get(id) : null;
    return c ? c.name : null;
  }
  function teamName(id) {
    const t = id ? q.team.get(id) : null;
    return t ? t.name : null;
  }
  // Nur aktive Gruppen lassen sich neu zuweisen; eine schon gesetzte inaktive bleibt stehen.
  function teamError(teamId, currentTeamId = null) {
    if (teamId == null || teamId === currentTeamId) return null;
    const t = q.team.get(teamId);
    return t && t.active ? null : "Gruppe nicht gefunden";
  }
  // Kommentar des Kunden (TK-01): Portal, unverifizierte Mail, der Melder selbst oder eine Mailadresse, die kein
  // Mitarbeiter ist — dieselbe Unterscheidung wie senderLabel der Statusseite und des Portals.
  function isCustomerComment(c, names) {
    if (c.origin === "portal" || c.origin === "mail_unverified") return true;
    const a = String(c.author || "").trim().toLowerCase();
    if (a === "melder") return true;
    return a.includes("@") && !names.has(c.author);
  }

  function userDisplayNames() {
    const map = new Map();
    for (const u of db.prepare("SELECT username, name FROM users_seen").all()) map.set(u.username, u.name || u.username);
    return map;
  }

  // „Mein Konto" (Re-Audit S4): Signatur mit Platzhaltern {{techniker.name|email|telefon|mobil}}.
  // Name/E-Mail aus users_seen, Telefon/Mobil aus profile (nur mit Freigabe des Technikers).
  // Ohne Platzhalter im Text wird profile gar nicht gefragt.
  const profileClient = options.profileClient || createProfileClient();
  // Firmenangaben aus settings › Unternehmen (Geschäftszeiten, Feiertage, Signatur, Anschrift):
  // zuletzt bekannter Stand liegt in der eigenen Tabelle `settings` (lib/settings.js), start()
  // lädt ihn alle 5 Minuten nach.
  const companySource = options.companySource || createCompanySource({
    app: "tickets",
    store: { load: () => settings.companySnapshot(db), save: (snap) => settings.setCompanySnapshot(db, snap) },
  });
  app.companySource = companySource;
  // `mailbox` (mailboxCtx): trägt das Postfach eine eigene Signatur, ersetzt sie die allgemeine
  // aus settings › Unternehmen.
  async function signatureFor(username, mailbox = null) {
    const template = (mailbox && mailbox.signature) || settings.signature(db);
    if (!hasPlaceholders(template)) return template;
    const seen = username ? db.prepare("SELECT name, email FROM users_seen WHERE username = ?").get(username) : null;
    const phones = await profileClient.phones(username);
    return renderSignature(template, { name: (seen && seen.name) || "", email: (seen && seen.email) || "", ...phones });
  }

  // Postfach, über das ein Ticket einging (Antworten gehen von dort raus, mit dessen Signatur), oder
  // null: dann gilt der allgemeine Versandweg. Ein deaktiviertes Postfach zählt nicht.
  function mailboxCtx(ticket) {
    if (!ticket || !ticket.mailbox_id) return null;
    return MB.outboundFor(MB.get(db, ticket.mailbox_id));
  }

  function customerRow(row) {
    return {
      id: row.id,
      name: row.name,
      contactName: row.contact_name,
      contactEmail: row.contact_email,
      notes: row.notes,
      formEnabled: !!row.form_enabled,
      // P16 csat: Zufriedenheitsabfrage per Mail nach Abschluss (Vorgabe aus).
      csatEnabled: !!row.csat_enabled,
      // Token nur, wenn aktiv — ein deaktiviertes Formular hat keinen nutzbaren Link.
      formToken: row.form_enabled ? row.form_token : null,
      formUrl: row.form_enabled && row.form_token ? `${PUBLIC_BASE_URL}/f/${row.form_token}` : null,
      // Kundenstamm: centralId ist gesetzt, sobald die Zeile übernommen wurde; ohne Kundenstamm
      // (kein Secret) bleiben alle Zeilen lokal und centralId null.
      centralId: row.central_id || null,
      number: row.number || null,
      active: row.active == null ? true : !!row.active,
      // Papierkorb: ein im Kundenstamm gelöschter Kunde bleibt hier sichtbar (unter „Inaktive
      // einblenden"), aber alle seine Datensätze sind ausgeblendet. Wiederhergestellt wird
      // ausschließlich im Kundenstamm — deshalb der Link dorthin statt eines Knopfes hier.
      inTrash: row.active != null && !row.active,
      trashUrl: row.active != null && !row.active && row.central_id ? `${CUSTOMERS_PUBLIC_URL}/#/kunden/${row.central_id}` : null,
      createdAt: row.created_at,
    };
  }

  function contractRow(row, today) {
    const usage = contractUsage(db, row, today);
    return {
      id: row.id,
      customerId: row.customer_id,
      customerName: customerName(row.customer_id),
      name: row.name,
      kind: row.kind,
      hoursIncluded: row.hours_included,
      period: row.period,
      periodStart: row.period_start,
      renewsAt: row.renews_at,
      renewalState: renewalState(row, today),
      // Stufe des Vertragsablaufs als Wort (lib/contract-reminders.js): null, solange mehr als 60 Tage bleiben.
      renewalStage: CONTRACT_REMINDERS.renewalInfo(row, CONTRACT_REMINDERS.berlinToday()),
      hourlyRate: row.hourly_rate_cents != null ? row.hourly_rate_cents / 100 : row.hourly_rate,
      hourlyRateCents: PRICING.money(row).hourlyRateCents,
      periodFeeCents: row.period_fee_cents,
      overageRateCents: row.overage_rate_cents,
      taxRateBp: row.tax_rate_bp,
      billingArticle: row.billing_article || null,
      quotaCarryover: !!row.quota_carryover,
      slaPauseWaiting: !!row.sla_pause_waiting,
      slaCalendar: row.sla_calendar === "business" ? "business" : "24x7",
      sla24x7Priorities: Array.isArray(parseHours(row.sla_24x7_priorities)) ? parseHours(row.sla_24x7_priorities) : [],
      slaResponseHours: parseHours(row.sla_response_hours),
      slaResolveHours: parseHours(row.sla_resolve_hours),
      active: !!row.active,
      notes: row.notes,
      defaultActivityType: row.default_activity_type || null,
      usage,
      // Pauschalen je Gerät/Benutzer (lib/unit-pricing.js): Konfiguration (ohne „Preise sehen"
      // ausgeblendet, PRICE_KEYS) und die aktuelle Zählung mit voraussichtlichem Monatsbetrag.
      unitPricing: UP.configOf(row),
      unitOverview: UP.currentOverview(db, row, today),
      createdAt: row.created_at,
    };
  }

  // --- Tätigkeiten (Zeiteinträge mit Zeitart) ------------------------------------------------------
  // Eine Tätigkeit in API-Schreibweise. `billedMinutes` ist die abgerechnete Dauer nach Takt und
  // Faktor der Zeitart (nur zur Anzeige — gespeichert ist die echte Dauer).
  function activityRow(e, names, types) {
    const type = types.get(e.activity_type) || null;
    const subject = parseJsonObject(e.subject_ref_json);
    return {
      id: e.id,
      ticketId: e.ticket_id,
      author: e.author,
      authorName: names.get(e.author) || e.author,
      createdBy: e.created_by || e.author,
      minutes: e.minutes,
      billable: !!e.billable,
      activityType: e.activity_type || (e.billable ? AT.FALLBACK_CODE : AT.NON_BILLABLE_CODE),
      activityLabel: type ? type.label : e.activity_type,
      billedMinutes: AT.billedMinutes(e.minutes, type || { billable: !!e.billable, roundMinutes: 0, factor: 1 }),
      description: e.description,
      workedOn: e.worked_on,
      startedAt: e.started_at || null,
      endedAt: e.ended_at || null,
      location: e.location || "remote",
      internalNote: e.internal_note || null,
      km: e.km != null ? e.km : null,
      travelMode: e.travel_mode || null,
      subject: subject && subject.name ? { kind: e.subject_kind || null, id: subject.id || null, name: subject.name } : null,
      contractId: e.contract_id,
      // Abgerechnet (festgeschriebener Lauf): gesperrt für Ändern, Löschen, Verschieben.
      billingRunId: e.billing_run_id || null,
      createdAt: e.created_at,
    };
  }

  // Die gespeicherte Zeile in der Form, die V.validateTimeEntry als `existing` erwartet.
  function activityInput(e) {
    const subject = parseJsonObject(e.subject_ref_json);
    return {
      minutes: e.minutes,
      activityType: e.activity_type,
      description: e.description,
      workedOn: e.worked_on,
      startedAt: e.started_at,
      endedAt: e.ended_at,
      author: e.author,
      location: e.location,
      internalNote: e.internal_note,
      subject: subject && subject.name ? { kind: e.subject_kind || null, id: subject.id || null, name: subject.name } : null,
      km: e.km != null ? e.km : null,
      travelMode: e.travel_mode || null,
    };
  }

  // Zweiter Prüfschritt gegen die Datenbank, ebenfalls VOR dem Schreiben: Zeitart bekannt und aktiv
  // (eine unveränderte, inzwischen deaktivierte Zeitart eines bestehenden Eintrags bleibt erlaubt),
  // Mitarbeiter bekannt. Liefert { error } oder { value } mit aufgelöster Zeitart und Autor.
  function resolveActivity(value, { ticket, actor, existing = null }) {
    let code = value.activityType;
    if (!code) {
      const contract = ticket.contract_id ? q.contract.get(ticket.contract_id) : null;
      code = AT.defaultFor(db, { contract, username: actor }).code;
    }
    const type = AT.get(db, code);
    if (!type) return { error: `Unbekannte Zeitart „${code}“` };
    const unchanged = existing && existing.activity_type === code;
    if (!type.active && !unchanged) return { error: `Zeitart „${code}“ ist deaktiviert` };
    // Mitarbeiter: Vorgabe ist der Angemeldete; ein Kollege muss der App bekannt sein (users_seen),
    // damit im Nachweis kein Tippfehler als Name steht.
    const author = value.author || (existing ? existing.author : actor) || "unbekannt";
    if (value.author && value.author !== actor && (!existing || value.author !== existing.author)) {
      const known = db.prepare("SELECT 1 FROM users_seen WHERE username = ?").get(value.author);
      if (!known) return { error: `Unbekannter Mitarbeiter „${value.author}“` };
    }
    // „Betrifft" bekommt die zentrale Kundenkennung des Tickets dazu (Schnappschuss mit Herkunft).
    let subjectJson = null;
    if (value.subject) {
      const centralId = (q.customer.get(ticket.customer_id) || {}).central_id || null;
      subjectJson = JSON.stringify({ app: value.subject.kind ? "doku" : null, customerCentralId: value.subject.kind ? centralId : null, id: value.subject.id, name: value.subject.name });
    }
    return { value: { ...value, activityType: type.code, billable: type.billable ? 1 : 0, author, subjectJson } };
  }

  // Schreibt eine neue Tätigkeit. Läuft im Aufrufer innerhalb einer Transaktion.
  function insertActivity(ticket, v, { actor, now, viaAssistantFlag = false }) {
    const info = db
      .prepare(
        `INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, description, worked_on, created_at,
           activity_type, started_at, ended_at, location, internal_note, subject_kind, subject_ref_json, created_by, km, travel_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ticket.id, ticket.customer_id, ticket.contract_id, v.author, v.minutes, v.billable, v.description, v.workedOn || todayIso(now), now,
        v.activityType, v.startedAt, v.endedAt, v.location, v.internalNote, v.subject ? v.subject.kind : null, v.subjectJson, actor || v.author,
        v.km, v.travelMode
      );
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticket.id);
    // Zeitbuchungen sind abrechnungsrelevant: jede steht im Verlauf des Tickets, mit Vermerk, wenn
    // sie über den Assistenten kam (Sicherheitsbericht Abschnitt 4).
    addEvent(ticket.id, actor, "time_added", {
      minutes: v.minutes, billable: !!v.billable, zeitart: v.activityType,
      fuer: v.author !== actor ? v.author : undefined, viaAssistant: viaAssistantFlag || undefined,
    }, now);
    return info.lastInsertRowid;
  }

  // --- Materialien (Vorbild Altsystem Docbee, Block „Materialien") --------------------------------
  // Kein Artikelstamm: `name`/`article_no`/`unit`/`unit_price_cents` sind reiner Freitext je Zeile,
  // Vorschläge kommen aus den zuletzt benutzten Kombinationen (GET /api/materials/suggest).
  function materialRow(m, names) {
    return {
      id: m.id,
      ticketId: m.ticket_id,
      customerId: m.customer_id,
      name: m.name,
      articleNo: m.article_no,
      quantity: m.quantity,
      unit: m.unit,
      unitPriceCents: m.unit_price_cents,
      // Netto-Summe der Zeile; bleibt null (statt 0), solange der Preis offen ist — eine 0 läse
      // sich wie ein Nulltarif.
      totalCents: m.unit_price_cents != null ? materialCents(m.quantity, m.unit_price_cents) : null,
      serialNo: m.serial_no,
      note: m.note,
      usedOn: m.used_on,
      billingRunId: m.billing_run_id || null,
      createdBy: m.created_by,
      createdByName: m.created_by ? names.get(m.created_by) || m.created_by : null,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    };
  }

  // Die gespeicherte Zeile in der Form, die V.validateMaterial als `existing` erwartet.
  function materialInput(m) {
    return {
      name: m.name, articleNo: m.article_no, quantity: m.quantity, unit: m.unit,
      unitPriceCents: m.unit_price_cents, serialNo: m.serial_no, note: m.note, usedOn: m.used_on,
    };
  }

  // Ändern/Löschen darf, wer das Material erfasst hat, oder ein Admin — dieselbe Regel wie bei
  // Tätigkeiten (mayEditActivity), nur ohne die Zuschreibung „für einen Kollegen erfasst".
  function mayEditMaterial(row, u) {
    return u.can("zeiten.fremde-bearbeiten") || row.created_by === u.username;
  }

  // Materialliste eines Tickets samt Netto-Summe — geteilt von Ticketakte und GET …/materials.
  // Offene Preise (totalCents null) zählen nicht mit.
  function ticketMaterials(ticketId, names) {
    const materials = db.prepare("SELECT * FROM ticket_materials WHERE ticket_id = ? ORDER BY used_on ASC, id ASC").all(ticketId)
      .map((m) => materialRow(m, names));
    return { materials, materialsTotalCents: materials.reduce((s, m) => s + (m.totalCents || 0), 0) };
  }

  function insertMaterial(ticket, v, { actor, now }) {
    const info = db
      .prepare(
        `INSERT INTO ticket_materials (ticket_id, customer_id, name, article_no, quantity, unit, unit_price_cents, serial_no, note, used_on, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ticket.id, ticket.customer_id, v.name, v.articleNo, v.quantity, v.unit, v.unitPriceCents, v.serialNo, v.note,
        v.usedOn || todayIso(now), actor || null, now, now
      );
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticket.id);
    addEvent(ticket.id, actor, "material_added", { name: v.name, quantity: v.quantity, unit: v.unit }, now);
    return info.lastInsertRowid;
  }

  function ticketRow(row, now, names) {
    return {
      id: row.id,
      number: row.number,
      label: ticketLabel(row.number),
      customerId: row.customer_id,
      customerName: row.customer_name !== undefined ? row.customer_name : customerName(row.customer_id),
      contractId: row.contract_id,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      category: row.category,
      assignee: row.assignee,
      assigneeName: row.assignee ? (names ? names.get(row.assignee) || row.assignee : row.assignee) : null,
      teamId: row.team_id || null,
      teamName: row.team_name !== undefined ? row.team_name : teamName(row.team_id),
      ...(row.total_minutes !== undefined ? { totalMinutes: row.total_minutes } : {}),
      reporterName: row.reporter_name,
      reporterEmail: row.reporter_email,
      source: row.source,
      dueAt: row.due_at,
      firstResponseAt: row.first_response_at,
      resolvedAt: row.resolved_at,
      closedAt: row.closed_at,
      slaResponseDueAt: row.sla_response_due_at,
      slaResolveDueAt: row.sla_resolve_due_at,
      sla: ticketSla(row, now, settings.slaCalendar(db)),
      slaPausedAt: row.sla_paused_at || null,
      slaPausedMs: row.sla_paused_ms || 0,
      deviceRef: parseJsonObject(row.device_ref_json),
      projectId: row.project_id || null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function addEvent(ticketId, actor, kind, payload, now) {
    q.insertEvent.run(ticketId, actor || null, kind, JSON.stringify(payload || {}), now);
  }

  // Automatisch speichern (public/autosave.js) schickt beim Tippen etwa jede Sekunde eine Änderung.
  // Damit der Verlauf nicht vollläuft, fasst dieser Weg aufeinanderfolgende Einträge derselben Art
  // vom selben Nutzer innerhalb von 5 Minuten zusammen: merge(prev, next) liefert den gemeinsamen
  // Payload oder null (dann ein neuer Eintrag).
  const EVENT_MERGE_MS = 5 * 60 * 1000;
  // isEmpty(payload) (optional): ergibt das Zusammenführen einen Payload ohne Änderung (Feld
  // zurück auf den Ausgangswert), verschwindet der Eintrag, statt leer im Verlauf zu stehen.
  function addMergedEvent(ticketId, actor, kind, payload, now, merge, isEmpty = null) {
    // Kandidaten: die jüngsten Einträge derselben Art vom selben Nutzer im Zeitfenster — nicht nur der
    // allerletzte des Tickets. Wer Material, Termin und Ticket nacheinander ändert und dann in anderer
    // Reihenfolge zurückstellt, trifft sonst nie „seinen" Eintrag (Review 2026-09-30, M1).
    const recent = db.prepare("SELECT id, payload FROM ticket_events WHERE ticket_id = ? AND kind = ? AND actor IS ? AND created_at > ? ORDER BY id DESC LIMIT 20")
      .all(ticketId, kind, actor || null, now - EVENT_MERGE_MS);
    for (const last of recent) {
      let prev = null;
      try { prev = JSON.parse(last.payload); } catch { prev = null; }
      const merged = prev && merge(prev, payload);
      if (merged) {
        if (isEmpty && isEmpty(merged)) db.prepare("DELETE FROM ticket_events WHERE id = ?").run(last.id);
        else db.prepare("UPDATE ticket_events SET payload = ?, created_at = ? WHERE id = ?").run(JSON.stringify(merged), now, last.id);
        return true;
      }
    }
    // Ein Eintrag ohne echte Feldänderung (nicht verfolgtes Feld, z. B. nur die Beschreibung) entsteht gar nicht erst.
    if (isEmpty && isEmpty(payload)) return false;
    addEvent(ticketId, actor, kind, payload, now);
    return false;
  }
  // Feldänderungen {key: {from, to}} zusammenführen: der erste Vorher-Wert bleibt, der letzte
  // Nachher-Wert gewinnt. Nicht-Objekte (z. B. beschreibung: true) bleiben gesetzt.
  function mergeFieldChanges(prev = {}, next = {}) {
    const out = { ...prev };
    for (const [k, v] of Object.entries(next)) {
      if (v === undefined) continue;
      if (v && typeof v === "object" && out[k] && typeof out[k] === "object") {
        if ((out[k].from ?? null) === (v.to ?? null)) delete out[k]; // zurück auf den Ausgangswert
        else out[k] = { from: out[k].from, to: v.to };
      } else out[k] = v;
    }
    return out;
  }

  // Das Assistenten-Widget setzt diesen Kopf, wenn der Nutzer einen Vorschlag bestätigt hat
  // (shared/assistant-widget.js). Er landet im Verlauf, damit später erkennbar ist, welche
  // Änderung über den Assistenten kam — und welche von Hand (Vertrag 2.4, Audit).
  function viaAssistant(req) {
    return req.header("X-Via-Assistant") ? true : false;
  }

  // Statuswechsel an einer Stelle: „gelöst" hält resolved_at fest, „geschlossen" zusätzlich
  // closed_at, jeder andere Wechsel räumt beide wieder ab (Wiedereröffnung). Einzeländerung und
  // Massenaktion gehen denselben Weg — sonst driften die beiden Pfade auseinander.
  // --- SLA-Pause bei „wartet auf Kunde" (Tiefe-Audit A3, Paket 5) ------------------------------------
  // Nur bei Verträgen mit Schalter sla_pause_waiting (Vorgabe aus). Der Schalter wird beim
  // PAUSENBEGINN aus dem aktuellen Vertrag gelesen; Umschalten am Vertrag wirkt auf künftige Pausen.
  // Beim Ende werden die Fristen, die bei Pausenbeginn weder erfüllt noch schon überschritten waren,
  // um die Pausendauer verschoben und gespeichert; eine schon verletzte Frist bleibt, wie sie war.
  function startSlaPause(row, actor, now) {
    if (row.sla_paused_at) return false;
    const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
    if (!contract || !contract.sla_pause_waiting) return false;
    db.prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(now, row.id);
    addEvent(row.id, actor, "sla_pause", { vertrag: contract.name }, now);
    return true;
  }
  function endSlaPause(row, actor, now, grund = null) {
    const pausedAt = row.sla_paused_at;
    if (!pausedAt) return 0;
    // Geschäftszeit-Ticket: nur die Geschäftszeit der Pause zählt (Pause über ein Wochenende
    // kostet nichts, was nicht in Geschäftszeit lag); die offenen Fristen wandern um genau diese
    // Geschäftszeit weiter. sla_paused_ms trägt dann die pausierte GESCHÄFTSZEIT (lib/sla.js).
    const wall = Math.max(0, now - pausedAt);
    const business = row.sla_calendar === "business";
    const cal = business ? settings.slaCalendar(db) : null;
    const delta = business ? BC.businessMsBetween(pausedAt, now, cal) : wall;
    const shift = (due, done) => (due && !done && due > pausedAt ? (business ? BC.addBusinessMs(due, delta, cal) : due + delta) : due);
    const response = shift(row.sla_response_due_at, row.first_response_at || row.resolved_at);
    const resolve = shift(row.sla_resolve_due_at, row.resolved_at || row.closed_at);
    db.prepare("UPDATE tickets SET sla_paused_at = NULL, sla_paused_ms = COALESCE(sla_paused_ms, 0) + ?, sla_response_due_at = ?, sla_resolve_due_at = ? WHERE id = ?")
      .run(delta, response, resolve, row.id);
    addEvent(row.id, actor, "sla_resume", {
      dauerMinuten: Math.round(wall / 60000),
      geschaeftszeitMinuten: business ? Math.round(delta / 60000) : undefined,
      reaktionBis: response !== row.sla_response_due_at ? response : undefined,
      loesungBis: resolve !== row.sla_resolve_due_at ? resolve : undefined,
      grund: grund || undefined,
    }, now);
    return delta;
  }

  // Aufgaben vor dem Schließen (D3): hat die Vorlage „Aufgaben vor dem Schließen erledigen“ gesetzt,
  // fragt das Lösen/Schließen von Hand nach, solange etwas offen ist. Gilt für den Weg über die
  // Oberfläche und die API (PATCH), die Massenaktion und „sofort erledigt“ beim Anlegen — nicht für
  // Automatik, Mail-Eingang, Zusammenführen oder den Kunden im Portal (dort entscheidet kein Techniker).
  const CLOSING_STATUSES = new Set(["geloest", "geschlossen"]);
  function openRequiredTasks(row) {
    if (!row || !row.require_checklist_before_close) return 0;
    return db.prepare("SELECT COUNT(*) AS n FROM ticket_checklist WHERE ticket_id = ? AND done = 0").get(row.id).n;
  }
  function tasksOpenMessage(n) {
    return `Es ${n === 1 ? "ist noch 1 Aufgabe" : `sind noch ${n} Aufgaben`} offen. Das Ticket lässt sich nur mit ausdrücklicher Bestätigung lösen oder schließen.`;
  }

  // Von APPT.registerAppointmentRoutes gesetzt (weiter unten); wird nur zur Laufzeit einer Anfrage gelesen.
  let apptApi = null;
  function setStatus(row, status, actor, now, extra = null) {
    if (status === row.status) return { changed: false, resolvedNow: false };
    // Pause endet VOR dem Statuswechsel (verschiebt die Fristen), beginnt danach.
    if (row.status === "wartet_kunde" && row.sla_paused_at) endSlaPause(row, actor, now);
    const sets = ["status = ?"];
    const params = [status];
    let resolvedNow = false;
    if (status === "geloest") {
      if (!row.resolved_at) { sets.push("resolved_at = ?"); params.push(now); }
      sets.push("closed_at = NULL");
      resolvedNow = true;
    } else if (status === "geschlossen") {
      if (!row.resolved_at) { sets.push("resolved_at = ?"); params.push(now); }
      sets.push("closed_at = ?"); params.push(now);
    } else {
      sets.push("resolved_at = NULL", "closed_at = NULL");
    }
    sets.push("updated_at = ?"); params.push(now, row.id);
    db.prepare(`UPDATE tickets SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    addEvent(row.id, actor, "status", { from: row.status, to: status, ...(extra || {}) }, now);
    // Vergangene geplante Termine sind mit dem Abschluss erledigt (lib/appointments.js, W0-4).
    if (status === "geloest" || status === "geschlossen") APPT.completePastOnClose(db, row.id, { now, actor, addEvent, names: userDisplayNames() });
    if (status === "wartet_kunde") startSlaPause({ ...row, sla_paused_at: null }, actor, now);
    // `ticket.closed` gilt für den endgültigen Abschluss — „gelöst" ist im Service Desk noch ein
    // offener Zustand (der Melder kann widersprechen, siehe lib/mail-inbound.js).
    if (status === "geschlossen") emitTicketEvent("ticket.closed", { ...row, status }, { actor, now });
    // P16 csat: Zufriedenheitsabfrage per Mail -- nicht, wenn der Kunde selbst im Portal geschlossen hat
    // (dort steht die Bewertung schon bereit; portal-internal.js übergibt extra.portal).
    if (status === "geschlossen" && !(extra && extra.portal)) requestCsatInBackground({ ...row, status }, now);
    // Alarm-Rückkanal (Re-Audit R1, N9): von Hand gelöst/geschlossen → noch offene doku-Alarme
    // auflösen, wenn die Einstellung an ist (lib/alerts.js closeSourceAlerts). Erst nach dem
    // Commit der laufenden Transaktion, nie blockierend.
    if ((status === "geloest" || status === "geschlossen") && actor && row.source === ALERTS.TICKET_SOURCE) {
      setImmediate(() => {
        // Lief setStatus in einer Transaktion, die zurückgerollt wurde, steht der alte Status noch
        // in der Datenbank: dann nichts melden.
        const now = db.prepare("SELECT status FROM tickets WHERE id = ? AND deleted_at IS NULL").get(row.id);
        if (!now || now.status !== status) return;
        alertIntake.closeSourceAlerts(row, status, actor, {
          baseUrl: process.env.DOKU_URL || "http://doku:3000",
        }).catch(() => {});
      });
    }
    return { changed: true, resolvedNow };
  }

  // Vertrag für ein neues Ticket: explizit gewählt (muss zum Kunden gehören) oder automatisch der
  // erste GÜLTIGE aktive Vertrag des Kunden, sonst keiner (dann gilt der Standard-SLA). Gültig heißt:
  // kein Ablaufdatum oder eines ab heute (Tiefe-Audit A3: vorher bekamen neue Tickets SLA und
  // Kontingent eines abgelaufenen Vertrags). Bei mehreren gewinnt wie bisher der älteste.
  // Ausdrücklich gewählt bleibt auch ein abgelaufener Vertrag möglich.
  function resolveContract(customerId, contractId, now = Date.now()) {
    if (contractId) {
      const c = q.contract.get(contractId);
      if (!c || c.customer_id !== customerId) return { error: "Vertrag gehört nicht zu diesem Kunden" };
      return { contract: c };
    }
    const c = db.prepare(
      "SELECT * FROM contracts WHERE customer_id = ? AND active = 1 AND (renews_at IS NULL OR renews_at = '' OR renews_at >= ?) ORDER BY id ASC LIMIT 1"
    ).get(customerId, todayIso(now));
    return { contract: c || null };
  }

  // --- Kundenantwort an EINER Stelle (Tiefe-Audit A3, Paket 4) ------------------------------------
  // Mail-Eingang, Statuslink und Kundenportal riefen vorher je eine eigene Kopie auf, am zentralen
  // setStatus() vorbei, mit unterschiedlichen Regeln (Mail/Statuslink öffneten auch Monate alte
  // geschlossene Tickets, das Portal gar keine; "wartet auf Kunde" blieb überall stehen). Jetzt für
  // alle drei Kanäle gleich:
  //   wartet_kunde → offen, geloest → offen,
  //   geschlossen  → wieder offen, wenn es höchstens N Tage geschlossen ist (Einstellung
  //                  settings.reopenWindowDays, Vorgabe 14), sonst ein NEUES Ticket "Folgevorgang
  //                  zu T-…" mit Verknüpfung „Bezug"; die Antwort hängt dann dort.
  // Bei einer Wiedereröffnung eines erledigten Tickets läuft die Lösungsfrist ab jetzt neu (die
  // alte Verletzung bleibt als Ereignis im Verlauf). War die Lösung zugleich die erste Reaktion,
  // gilt sie weiter als Reaktion -- sonst wäre die Reaktionsfrist rückwirkend verletzt.
  // Eine Kundenantwort ist KEINE Reaktion im SLA-Sinn: first_response_at bleibt sonst unberührt.
  const REPLY_REASONS = { mail: "Antwort per E-Mail", statuslink: "Antwort über den Statuslink", portal: "Antwort über das Kundenportal" };
  const REPLY_SOURCES = { mail: "email", statuslink: "formular", portal: "portal" };
  const DAY_MS = 24 * 60 * 60 * 1000;

  function reopenWindowExceeded(ticket, now) {
    if (ticket.status !== "geschlossen") return false;
    const closedAt = Number(ticket.closed_at || ticket.updated_at || 0);
    return now - closedAt > settings.reopenWindowDays(db) * DAY_MS;
  }

  function reopenForCustomer(ticket, grund, now) {
    const wasDone = ticket.status === "geloest" || ticket.status === "geschlossen";
    setStatus(ticket, "offen", null, now, { auto: true, grund });
    if (!wasDone) return;
    const contract = ticket.contract_id ? q.contract.get(ticket.contract_id) : null;
    const defaults = slaDefaults();
    const { resolveHours } = slaHoursFor(contract, ticket.priority, defaults);
    const mode = calendarModeFor(contract, ticket.priority, defaults);
    // Bewusst KEIN keepBreaches (Paket 4, festgelegt): nach einer Wiedereröffnung läuft die
    // Lösungsfrist neu. Eine verfehlte alte Frist geht dabei nicht verloren: der Verlauf hält sie
    // fest (sla_breached der Wache bzw. sla_reset mit alter Frist).
    const due = mode === "business" ? BC.addBusinessMs(now, resolveHours * 60 * 60 * 1000, defaults.calendar) : now + resolveHours * 60 * 60 * 1000;
    const firstResponse = ticket.first_response_at || ticket.resolved_at || ticket.closed_at || null;
    // Re-Audit R2, Paket R-T1: die Wiedereröffnung ist ab jetzt die Basis jeder späteren
    // Neuberechnung (Priorität, Vertrag, Kunde, Regeln, Massenaktion — lib/sla.js slaBaseOf).
    // Die bis hierher angesammelte Pausenzeit gehört zur alten Frist.
    const pausedSoFar = (q.ticket.get(ticket.id) || ticket).sla_paused_ms || 0;
    db.prepare("UPDATE tickets SET sla_resolve_due_at = ?, first_response_at = ?, sla_base_at = ?, sla_base_paused_ms = ?, sla_calendar = ? WHERE id = ?")
      .run(due, firstResponse, now, pausedSoFar, mode, ticket.id);
    addEvent(ticket.id, null, "sla_reset", { frist: "loesung", alt: ticket.sla_resolve_due_at || null, neu: due, grund: "Wiedereröffnung" }, now);
  }

  function createFollowUp(ticket, { channel, now, contactCentralId }) {
    const grund = REPLY_REASONS[channel] || "Antwort des Kunden";
    const label = ticketLabel(ticket.number);
    const contract = ticket.contract_id ? q.contract.get(ticket.contract_id) : null;
    const result = createTicket({
      value: {
        customerId: ticket.customer_id,
        contractId: contract && contract.active ? contract.id : null,
        title: `Folgevorgang zu ${label}: ${ticket.title}`.slice(0, V.LIMITS.title),
        description: `Neue Kundenantwort zum abgeschlossenen Vorgang ${label} (${grund}). Die Nachricht steht im Verlauf.`,
        priority: ticket.priority, category: ticket.category, assignee: ticket.assignee || null, teamId: ticket.team_id || null,
        reporterName: ticket.reporter_name, reporterEmail: ticket.reporter_email, dueAt: null, tagIds: [], templateId: null,
        contactCentralId: contactCentralId || ticket.contact_central_id || null, skipAi: true,
      },
      source: REPLY_SOURCES[channel] || "email",
      actor: null,
      now,
    });
    if (result.error) return null;
    const followUp = result.ticket;
    // Ein verborgenes Ticket bleibt auch als Folgevorgang verborgen (Tiefe-Audit A4, portal).
    if (ticket.portal_hidden) db.prepare("UPDATE tickets SET portal_hidden = 1 WHERE id = ?").run(followUp.id);
    db.prepare("INSERT OR IGNORE INTO ticket_links (a_id, b_id, kind, created_by, created_at) VALUES (?, ?, 'bezug', NULL, ?)").run(followUp.id, ticket.id, now);
    addEvent(followUp.id, null, "folgevorgang", { von: ticket.number, grund }, now);
    addEvent(ticket.id, null, "folgevorgang", { neu: followUp.number, grund }, now);
    return q.ticket.get(followUp.id);
  }

  // insertComment(ticketId) -> commentId legt die eigentliche Nachricht an (jeder Kanal hat seine
  // eigenen Spalten). Liefert { ticketId, commentId, followUp } -- ticketId ist das Ticket, an dem
  // die Nachricht jetzt hängt (bei einem Folgevorgang das neue). Alles in EINER Transaktion.
  function onCustomerReply(ticket, { channel, now, insertComment, contactCentralId = null, eventPayload = null }) {
    const grund = REPLY_REASONS[channel] || "Antwort des Kunden";
    const result = db.transaction(() => {
      const fresh = q.ticket.get(ticket.id) || ticket;
      const followUp = reopenWindowExceeded(fresh, now) ? createFollowUp(fresh, { channel, now, contactCentralId }) : null;
      const target = followUp || fresh;
      const commentId = insertComment(target.id);
      if (!followUp) {
        if (fresh.status === "wartet_kunde" || fresh.status === "geloest" || fresh.status === "geschlossen") reopenForCustomer(fresh, grund, now);
        else db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, fresh.id);
      }
      if (eventPayload) addEvent(target.id, null, "public_reply", eventPayload, now);
      return { ticketId: target.id, commentId, followUp };
    })();
    // Regeln mit Auslöser „Kunde antwortet" (wirft nie; eine kaputte Regel darf die Antwort nicht verlieren).
    try {
      runCustomerCommentAutomations(result.ticketId, result.commentId, now);
    } catch (err) {
      console.error("tickets: Regeln zur Kundenantwort fehlgeschlagen:", err.message);
    }
    return result;
  }

  // Standard-SLA aus der Verwaltung. Bewusst bei jedem Aufruf gelesen: eine Änderung im Reiter
  // „Verwaltung" gilt sofort für das nächste Ticket, ohne Neustart und ohne Cache-Falle.
  function slaDefaults() {
    return settings.slaDefaults(db);
  }

  // Kundenportal Schritt 3: genau EIN Kontakt des Kunden mit dieser E-Mail-Adresse -- mehrere
  // Treffer (sollte praktisch nie vorkommen) oder keiner ergeben ausdrücklich `null`, nie einen
  // geratenen Treffer ("sonst leer", Spec Schritt 3).
  function matchingContactCentralId(localCustomerId, email) {
    const addr = String(email || "").trim().toLowerCase();
    if (!addr) return null;
    const customer = q.customer.get(localCustomerId);
    if (!customer || !customer.central_id) return null;
    const matches = sync.listContacts(customer.central_id).filter(
      (c) => c && !c.deletedAt && c.email && String(c.email).trim().toLowerCase() === addr
    );
    return matches.length === 1 ? String(matches[0].id) : null;
  }

  function createTicket({ value, source, actor, now }) {
    const customer = q.customer.get(value.customerId);
    if (!customer) return { error: "Kunde nicht gefunden", status: 404 };
    // Für einen Kunden im Papierkorb entsteht kein neues Ticket mehr — auch nicht über Formular,
    // E-Mail oder Wartungsplan.
    if (customer.active != null && !customer.active) return { error: VIS.TRASH_MESSAGE, status: 404 };
    const resolved = resolveContract(customer.id, value.contractId);
    if (resolved.error) return { error: resolved.error, status: 400 };
    const contract = resolved.contract;
    const due = computeDueDates({ createdAt: now, priority: value.priority, contract, defaults: slaDefaults() });
    const template = value.templateId ? db.prepare("SELECT * FROM ticket_templates WHERE id = ?").get(value.templateId) : null;
    if (value.templateId && !template) return { error: "Vorlage nicht gefunden", status: 404 };
    if (template && template.active != null && !template.active) return { error: "Die Vorlage ist nicht aktiv", status: 400 };
    // D3: ohne ausdrücklich gewählte Gruppe gilt die der Vorlage (eine inzwischen stillgelegte Gruppe der Vorlage wird übergangen).
    const templateTeam = template && template.team_id && !teamError(template.team_id) ? template.team_id : null;
    const teamId = value.teamId || templateTeam || null;
    const badTeam = teamError(teamId);
    if (badTeam) return { error: badTeam, status: 400 };
    const insert = db.prepare(
      `INSERT INTO tickets (number, customer_id, contract_id, title, description, status, priority, category, assignee, team_id,
         reporter_name, reporter_email, source, due_at, sla_response_due_at, sla_resolve_due_at, created_by, public_token, portal_ref,
         contact_central_id, created_at, updated_at, sla_calendar)
       VALUES (?, ?, ?, ?, ?, 'neu', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const id = db.transaction(() => {
      const number = nextTicketNumber(db);
      // contact_central_id: aus dem Portal (der anmeldende Kontakt) oder aus dem Mail-Eingang
      // (genau ein Kontaktabgleich, siehe lib/mail-inbound.js-Anbindung unten) -- NIE automatisch
      // aus dem offenen Formular /f/ (Spec §3: eine unbestätigte Adresse darf niemandem Tickets
      // "unterschieben").
      const info = insert.run(
        number, customer.id, contract ? contract.id : null, value.title, value.description, value.priority, value.category, value.assignee, teamId,
        value.reporterName, value.reporterEmail, source, value.dueAt, due.slaResponseDueAt, due.slaResolveDueAt, actor, newPublicToken(),
        crypto.randomUUID(), value.contactCentralId || null, now, now, due.slaCalendar
      );
      const ticketId = info.lastInsertRowid;
      addEvent(ticketId, actor, "created", { source, priority: value.priority }, now);
      if (value.assignee) addEvent(ticketId, actor, "assignee", { from: null, to: value.assignee }, now);
      if (teamId) addEvent(ticketId, actor, "team", { from: null, to: teamName(teamId) }, now);
      // Tags des Tickets = ausdrücklich gewählte plus die der Vorlage.
      const tagIds = new Set(value.tagIds || []);
      if (template) {
        for (const tid of parseJsonArray(template.tags_json)) tagIds.add(Number(tid));
        insertChecklistItems(ticketId, parseJsonArray(template.checklist_json), now);
        // D3: „Aufgaben vor dem Schließen erledigen“ gehört ab jetzt dem Ticket (auch wenn die Vorlage später geändert wird).
        if (template.require_checklist_before_close) db.prepare("UPDATE tickets SET require_checklist_before_close = 1 WHERE id = ?").run(ticketId);
        addEvent(ticketId, actor, "template", { name: template.name }, now);
      }
      if (value.checklist && value.checklist.length) insertChecklistItems(ticketId, value.checklist, now);
      attachTags(ticketId, [...tagIds], now);
      if (actor) N.addWatcher(db, ticketId, actor, now);
      if (value.assignee) N.addWatcher(db, ticketId, value.assignee, now);
      // Automatisierungsregeln mit Auslöser „anlage" laufen synchron und noch VOR der Antwort: das
      // fertige Ticket soll seinen Zuständigen schon tragen, wenn der Anleger es öffnet. Sie
      // laufen INNERHALB der Transaktion, weil das Ereignis darunter ihren Stand tragen muss
      // (Review 2, D7) — vorher meldete die Timeline für automatisierte Tickets Priorität und
      // Status von vor der Regel. Der Aufruf schreibt nur in dieselbe Datenbank, ist in sich
      // gekapselt und wirft nie; eine kaputte Regel darf keine Anlage verhindern.
      runAnlageAutomations(ticketId, now);
      // Das Ereignis gehört in DIESELBE Transaktion wie die Anlage (Vertrag 2.3, Kopf von
      // lib/stack-events.js). Außerhalb konnte ein Absturz zwischen Commit und Emit ein Ticket
      // ohne Ereignis zurücklassen (Review 1, Befund 7). Es steht ganz am Ende, damit `data` den
      // endgültigen Zustand trägt. `emit` schreibt nur in die Outbox-Tabelle derselben Datei — es
      // fängt seine Fehler selbst ab und kann die Anlage nicht sprengen.
      emitTicketEvent("ticket.created", q.ticket.get(ticketId), { actor, now });
      return ticketId;
    })();
    // KI-Einordnung (lib/ai-triage.js): im Hintergrund NACH dem Anlegen, wirft nie und blockiert nie.
    if (!value.skipAi) triage.schedule(id);
    // Wiederkehrende Störungen (Paket D2): Kunde + Kategorie dieses Tickets neu bewerten (Alarm-Tickets
    // laufen über den Alarm-Eingang, Problem-Tickets zählen nicht).
    detectRecurrence((opts) => RECUR.checkTicket(db, id, opts));
    return { ticket: q.ticket.get(id), template };
  }

  // Mail-Ereignis zu einem frisch angelegten Ticket (Vertrag Einstellungen 4), NACH dem Commit
  // aufzurufen: trägt das Ticket schon einen Zuständigen (Formularwahl, Wartungsplan oder
  // Anlage-Regel), bekommt er `tickets.assigned` — außer er hat es selbst angelegt. Sonst geht
  // `tickets.new_unassigned` an "das Team" (siehe unten). Nur über den zentralen Weg (settings);
  // der Posteingang der Glocke haengt am Ereigniskatalog dort (settings/lib/events.js: inapp).
  // Mail an "das Team": Mitglieder der Ticket-Gruppe, sonst alle mit dem Recht, Pool-Tickets zu sehen,
  // dazu immer admins und tool-tickets (lib/staff-recipients.js). Liefert das Versprechen (für Tests).
  const POOL_PERMS = ["tickets.offene-pool-sehen", "tickets.alle-sehen"];
  function notifyStaff(base, opts) {
    const p = staffRecipients(db, { ...opts, permsFor: PERMISSIONS.PERMS.permissionsFor, isLocked: PERMISSIONS.PERMS.isLocked })
      .then((recipients) => N.sendEvent({ ...base, recipients }))
      .catch((err) => console.error("tickets: Team-Benachrichtigung fehlgeschlagen:", err.message))
      .finally(() => staffPending.delete(p));
    staffPending.add(p);
    return p;
  }
  const staffPending = new Set(); // app.settleFollowUps() wartet darauf (Tests, geordnetes Beenden)
  function announceNewTicket(ticketId, actor) {
    try {
      const ticket = q.ticket.get(ticketId);
      if (!ticket) return;
      const url = ticketUrl(ticket);
      if (ticket.assignee) {
        if (ticket.assignee === actor) return;
        N.sendEvent({
          event: N.EVENTS.assigned, ticket, url, actor,
          text: "Neues Ticket wurde dir zugewiesen",
          recipients: { users: [ticket.assignee] },
          dedupeKey: `${N.EVENTS.assigned}:${ticket.id}:${ticket.assignee}:anlage`,
        });
      } else {
        // Gruppen haben keine eigene Empfängerliste — die Mail geht wie bisher an tool-tickets,
        // sagt aber, in welcher Warteschlange das Ticket liegt.
        const team = ticket.team_id ? teamName(ticket.team_id) : null;
        notifyStaff({
          event: N.EVENTS.newUnassigned, ticket, url, actor,
          text: team ? `Neues Ticket für die Gruppe „${team}“ (noch ohne Bearbeiter)` : "Neues Ticket ohne Zuständigen",
          dedupeKey: `${N.EVENTS.newUnassigned}:${ticket.id}`,
        }, { teamId: ticket.team_id, anyPerms: POOL_PERMS });
      }
    } catch (err) {
      console.error("tickets: Mail-Ereignis zur Anlage fehlgeschlagen:", err.message);
    }
  }

  // --- KI-Einordnung neuer Tickets (lib/ai-triage.js) -------------------------------------------------
  // Das Modell macht nur einen Vorschlag (Karte „KI-Vorschlag“ in der Ticketakte); übernommen wird
  // erst auf Klick — außer der Admin schaltet „automatisch übernehmen“ für Kategorie/Gruppe ein.
  // Die Priorität wird nie automatisch gesetzt. Ohne Schalter „an“ (Vorgabe AUS, DSGVO) und ohne
  // ANTHROPIC_API_KEY passiert nichts, und ein Fehler hier lässt die Ticketanlage nie scheitern.
  let kiClient = null;
  let kiInjected = false;
  let callKiModel = async (request, { signal } = {}) => {
    if (!kiClient) {
      const Anthropic = require("@anthropic-ai/sdk");
      kiClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    }
    const msg = await kiClient.messages.create(request, { signal, maxRetries: 0 });
    return { text: (msg.content && msg.content[0] && msg.content[0].text) || "", usage: msg.usage || {} };
  };
  // Tests ersetzen den Modellaufruf (kein Netz): app.setKiModel(async (request) => "{...}").
  app.setKiModel = (fn) => { callKiModel = fn; kiInjected = true; };

  const triage = AI.createTriage({
    db,
    addEvent: (...args) => addEvent(...args),
    callModel: (...args) => callKiModel(...args),
    isConfigured: () => kiInjected || anthropicGuard.isConfigured(),
    unassignedId: () => unassignedCustomerId(db),
    fetchDevices: async (customerId) => {
      const customer = q.customer.get(customerId);
      if (!customer || !customer.central_id) return { available: false, devices: [] };
      return dokuDevices.fetchDevices(customer.central_id, { baseUrl: process.env.DOKU_URL || "http://doku:3000", timeoutMs: 3000 });
    },
    applyAuto: (ticketId, suggestion, cfg) => {
      const row = q.ticket.get(ticketId);
      if (!row) return [];
      const fields = [];
      // Kategorie nur bei Tickets, deren Kategorie niemand gewählt hat (Mail, Meldeformular) — Portal und
      // interne Anlage tragen eine bewusste Wahl. Gruppe nur, wenn noch keine gesetzt ist. Nie die Priorität.
      if (cfg.autoCategory && suggestion.category && (row.source === "email" || row.source === "formular")) fields.push("category");
      if (cfg.autoTeam && suggestion.teamId && !row.team_id) fields.push("team");
      return fields.length ? applyKiFields(ticketId, fields, { actor: null, now: Date.now(), auto: true, scope: SYSTEM }).applied : [];
    },
  });
  app.settleKiTriage = () => triage.settle();

  function aiSettingsPayload() {
    return {
      ...AI.readSettings(db),
      configured: kiInjected || anthropicGuard.isConfigured(),
      model: AI.modelName(),
      usage: AI.usageSummary(db),
      note: "Es werden nur Titel und Beschreibung (gekürzt auf etwa 4000 Zeichen) an Anthropic gesendet, keine Anhänge; E-Mail-Adressen, Telefonnummern und IBAN werden vorher maskiert.",
    };
  }

  // Übernimmt Felder des gespeicherten Vorschlags. Jedes Feld wird gegen den aktuellen Stand geprüft
  // (Kategorie/Gruppe noch aktiv, Kunde nicht im Papierkorb, Gerät gültig) und schreibt seinen eigenen
  // Verlaufseintrag; dazu EIN Eintrag „KI-Vorschlag übernommen“. Gibt die übernommenen und die
  // übersprungenen Felder zurück.
  function applyKiFields(ticketId, keys, { actor, now, auto = false, scope }) {
    VIS.requireScope(scope, "applyKiFields");
    const applied = [];
    const skipped = [];
    db.transaction(() => {
      let row = q.ticket.get(ticketId);
      const stored = AI.parseStored(AI.getRow(db, ticketId));
      if (!row || !stored) return;
      const s = stored.suggestion;
      const changes = [];
      for (const key of keys) {
        row = q.ticket.get(ticketId);
        if (key === "category") {
          if (!s.category || !db.prepare("SELECT 1 FROM categories WHERE name = ? AND active = 1").get(s.category)) { skipped.push({ key, reason: "Kategorie gibt es nicht mehr" }); continue; }
          const before = row.category || null;
          db.prepare("UPDATE tickets SET category = ?, updated_at = ? WHERE id = ?").run(s.category, now, ticketId);
          addTicketChangedEvent(row, { customerId: row.customer_id, contractId: row.contract_id, title: row.title, description: row.description, category: s.category, reporterName: row.reporter_name, reporterEmail: row.reporter_email, dueAt: row.due_at }, { actor, now });
          changes.push({ feld: "Kategorie", von: before, nach: s.category });
        } else if (key === "priority") {
          if (!s.priority) { skipped.push({ key, reason: "kein Vorschlag" }); continue; }
          const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
          const due = keepBreaches(row, computeDueDates({ ...slaBaseOf(row), priority: s.priority, contract, defaults: slaDefaults() }), now);
          db.prepare("UPDATE tickets SET priority = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ?, updated_at = ? WHERE id = ?").run(s.priority, due.slaResponseDueAt, due.slaResolveDueAt, due.slaCalendar, now, ticketId);
          addEvent(ticketId, actor, "priority", { from: row.priority, to: s.priority }, now);
          changes.push({ feld: "Priorität", von: AI.PRIORITY_WORDS[row.priority] || row.priority, nach: AI.PRIORITY_WORDS[s.priority] || s.priority });
        } else if (key === "team") {
          if (!s.teamId || teamError(s.teamId, row.team_id)) { skipped.push({ key, reason: "Gruppe gibt es nicht mehr" }); continue; }
          db.prepare("UPDATE tickets SET team_id = ?, updated_at = ? WHERE id = ?").run(s.teamId, now, ticketId);
          addEvent(ticketId, actor, "team", { from: teamName(row.team_id), to: teamName(s.teamId) }, now);
          changes.push({ feld: "Gruppe", von: teamName(row.team_id), nach: teamName(s.teamId) });
        } else if (key === "customer") {
          const target = s.customer ? q.customer.get(s.customer.id) : null;
          if (!target || (target.active != null && !target.active) || !VIS.isActiveCustomerId(db, target.id) || !scope.has(target.id)) { skipped.push({ key, reason: "Kunde nicht verfügbar" }); continue; }
          const resolved = resolveContract(target.id, null);
          if (resolved.error) { skipped.push({ key, reason: resolved.error }); continue; }
          const contract = resolved.contract;
          const contractId = contract ? contract.id : null;
          const contractChanged = target.id !== row.customer_id || contractId !== row.contract_id;
          const before = customerName(row.customer_id);
          saveTicketFields(row, { customerId: target.id, contractId, title: row.title, description: row.description, category: row.category, reporterName: row.reporter_name, reporterEmail: row.reporter_email, dueAt: row.due_at }, { contract, contractId, contractChanged, actor, now, moveEntries: false });
          changes.push({ feld: "Kunde", von: before, nach: target.name });
        } else if (key === "device") {
          const ref = s.device ? dokuDevices.sanitizeRef(s.device) : null;
          if (!ref || ref.error) { skipped.push({ key, reason: "Gerät nicht verfügbar" }); continue; }
          db.prepare("UPDATE tickets SET device_ref_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(ref.value), now, ticketId);
          addEvent(ticketId, actor, "device", { name: ref.value.name }, now);
          changes.push({ feld: "Gerät", von: null, nach: ref.value.name });
        } else {
          continue;
        }
        applied.push(key);
      }
      if (!applied.length) return;
      addEvent(ticketId, actor, "ai_applied", { felder: changes, auto }, now);
      const done = [...new Set([...stored.applied, ...applied])];
      const fresh = q.ticket.get(ticketId);
      const left = AI.pendingFields({ ...stored, applied: done }, fresh, parseJsonObject(fresh.device_ref_json));
      db.prepare("UPDATE ticket_ai_suggestions SET applied_json = ?, state = ?, decided_at = ?, decided_by = ? WHERE ticket_id = ?")
        .run(JSON.stringify(done), left.length ? "offen" : "uebernommen", left.length ? null : now, left.length ? null : actor, ticketId);
    })();
    return { applied, skipped };
  }

  // Sicht der Ticketakte: nur ein noch offener Vorschlag; ähnliche Tickets mit aktuellem Titel/Status.
  function aiSuggestionView(row, req) {
    const stored = AI.parseStored(AI.getRow(db, row.id));
    if (!stored || stored.state !== "offen") return null;
    const s = stored.suggestion;
    // Ist-Werte live aus dem Ticket (nicht aus dem gespeicherten Vorschlag): Gruppe und Kunde per Name.
    // Kundenkreis: ein vorgeschlagener Kunde außerhalb des Kreises wird weder genannt noch angeboten.
    const fields = AI.pendingFields(stored, row, parseJsonObject(row.device_ref_json), { team: teamName, customer: customerName })
      .filter((f) => f.key !== "customer" || !s.customer || req.scope.has(s.customer.id));
    const similar = (Array.isArray(s.similar) ? s.similar : [])
      .map((x) => db.prepare("SELECT id, number, title, status, customer_id, assignee, created_by FROM tickets WHERE id = ? AND deleted_at IS NULL AND status NOT IN ('geloest','geschlossen')").get(Number(x && x.id)))
      // Nur Tickets, die der Nutzer auch sonst sehen dürfte (ohne „Alle Tickets sehen“ kein Fremdtitel).
      .filter((r) => r && VIS.isActiveCustomerId(db, r.customer_id) && req.scope.has(r.customer_id) && PERMISSIONS.ticketVisible(req, r, authUser(req).username))
      .map((r) => ({ id: r.id, number: r.number, label: ticketLabel(r.number), title: r.title, status: r.status }));
    return { summary: s.summary || "", fields, applied: Array.isArray(stored.applied) ? stored.applied : [], similar, createdAt: stored.created_at, model: stored.model, demo: !!stored.demo };
  }

  app.post("/api/tickets/:id/ai-suggestion/apply", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const stored = AI.parseStored(AI.getRow(db, row.id));
    if (!stored || stored.state !== "offen") return res.status(404).json({ error: "Zu diesem Ticket gibt es keinen offenen KI-Vorschlag" });
    const pending = AI.pendingFields(stored, row, parseJsonObject(row.device_ref_json)).map((f) => f.key);
    const wanted = (req.body || {}).fields;
    let keys;
    if (wanted === "all") keys = pending;
    else if (Array.isArray(wanted) && wanted.length && wanted.every((k) => typeof k === "string")) keys = [...new Set(wanted)];
    else return res.status(400).json({ error: "fields muss \"all\" oder eine Liste von Feldern sein" });
    const unknown = keys.filter((k) => !pending.includes(k));
    if (unknown.length) return res.status(400).json({ error: `Nicht (mehr) vorgeschlagen: ${unknown.join(", ")}` });
    if (!keys.length) return res.status(400).json({ error: "Es gibt nichts zu übernehmen" });
    const actor = authUser(req).username;
    const now = Date.now();
    const result = applyKiFields(row.id, keys, { actor, now, scope: req.scope });
    // Wie PATCH: die Prioritätsänderung geht nach dem Commit an die Beobachter.
    if (result.applied.includes("priority")) {
      const updated = q.ticket.get(row.id);
      afterTicketChangeInBackground(updated, { notices: [{ kind: "priority", text: `Priorität geändert auf „${updated.priority}“` }], actor, now });
    }
    res.json({ ok: true, ...result });
  });

  app.post("/api/tickets/:id/ai-suggestion/discard", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const stored = AI.parseStored(AI.getRow(db, row.id));
    if (!stored || stored.state !== "offen") return res.status(404).json({ error: "Zu diesem Ticket gibt es keinen offenen KI-Vorschlag" });
    const now = Date.now();
    const actor = authUser(req).username;
    db.transaction(() => {
      db.prepare("UPDATE ticket_ai_suggestions SET state = 'verworfen', decided_at = ?, decided_by = ? WHERE ticket_id = ?").run(now, actor, row.id);
      addEvent(row.id, actor, "ai_discarded", {}, now);
    })();
    res.json({ ok: true });
  });

  // --- Tags, Kategorien, Checkliste, Anhänge ------------------------------------------------------
  function parseJsonArray(raw) {
    // Ein von Hand verbogener oder halb geschriebener Wert darf keine Ticketanlage sprengen.
    try {
      const parsed = JSON.parse(raw || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  // Wie parseJsonArray, nur für ein einzelnes Objekt (Gerätereferenz am Ticket).
  function parseJsonObject(raw) {
    try {
      const parsed = JSON.parse(raw || "null");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function attachTags(ticketId, tagIds, now) {
    if (!tagIds || tagIds.length === 0) return;
    const exists = db.prepare("SELECT id, name FROM tags WHERE id = ?");
    const link = db.prepare("INSERT OR IGNORE INTO ticket_tags (ticket_id, tag_id, created_at) VALUES (?, ?, ?)");
    for (const tagId of tagIds.slice(0, V.LIMITS.tagsPerTicket)) {
      const tag = exists.get(tagId);
      // Vorlagen/Wartungspläne von früher können noch einen Gruppen-Tag tragen — still überspringen.
      if (tag && !groupTagName(tag.name)) link.run(ticketId, tagId, now);
    }
  }

  function insertChecklistItems(ticketId, items, now) {
    if (!items || items.length === 0) return;
    const start = db.prepare("SELECT COALESCE(MAX(position), 0) AS p FROM ticket_checklist WHERE ticket_id = ?").get(ticketId).p;
    const insert = db.prepare("INSERT INTO ticket_checklist (ticket_id, position, text, done, created_at) VALUES (?, ?, ?, 0, ?)");
    items.slice(0, V.LIMITS.checklistItems).forEach((text, i) => {
      const clean = String(text || "").trim().slice(0, V.LIMITS.checklistItem);
      if (clean) insert.run(ticketId, start + (i + 1) * 10, clean, now);
    });
  }

  function tagsForTickets(ticketIds) {
    const map = new Map();
    if (ticketIds.length === 0) return map;
    const rows = db
      .prepare(
        `SELECT tt.ticket_id AS ticketId, t.id, t.name, t.color FROM ticket_tags tt JOIN tags t ON t.id = tt.tag_id
          WHERE tt.ticket_id IN (${ticketIds.map(() => "?").join(",")}) ORDER BY t.name COLLATE NOCASE ASC`
      )
      .all(...ticketIds);
    for (const r of rows) {
      if (!map.has(r.ticketId)) map.set(r.ticketId, []);
      map.get(r.ticketId).push({ id: r.id, name: r.name, color: r.color });
    }
    return map;
  }

  function checklistFor(ticketId, names) {
    return db
      .prepare("SELECT id, position, text, done, done_by AS doneBy, done_at AS doneAt FROM ticket_checklist WHERE ticket_id = ? ORDER BY position ASC, id ASC")
      .all(ticketId)
      .map((r) => ({ ...r, done: !!r.done, doneByName: r.doneBy ? (names && names.get(r.doneBy)) || r.doneBy : null }));
  }

  function attachmentRow(row, names) {
    // Review 2026-09-24, Befund 10: ein Anhang ohne uploaded_by kam nicht von einem Mitarbeiter --
    // Portal-Upload oder Mail-Eingang (beide setzen storeBuffer() mit uploadedBy: null). Bei
    // riskanten Formaten bekommt die Ticketakte einen Warnhinweis (Wort, nicht nur Farbe).
    const customerUploaded = !row.uploaded_by;
    return {
      id: row.id,
      ticketId: row.ticket_id,
      commentId: row.comment_id,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      uploadedBy: row.uploaded_by,
      uploadedByName: row.uploaded_by ? (names && names.get(row.uploaded_by)) || row.uploaded_by : null,
      createdAt: row.created_at,
      url: `/api/attachments/${row.id}/download`,
      // Kundenportal Schritt 3: ob dieser Anhang für den Kunden im Portal sichtbar ist. Uploads des
      // Kunden selbst (Portal/Mail-Eingang, Anhänge an öffentlichen Kommentaren) tragen das schon
      // bei der Anlage; ein Anhang eines Mitarbeiters bleibt intern, bis dieser Schalter es ändert.
      public: !!row.public,
      customerUploaded,
      warnBeforeOpen: customerUploaded && A.CUSTOMER_UPLOAD_WARN_EXTENSIONS.includes(A.extensionOf(row.filename)),
    };
  }

  function attachmentsFor(ticketId, names) {
    return db.prepare("SELECT * FROM attachments WHERE ticket_id = ? ORDER BY created_at ASC, id ASC").all(ticketId).map((r) => attachmentRow(r, names));
  }

  // Speichert einen Puffer (Mail-Anhang) als Anhang des Tickets. Der Aufrufer hat die Datei
  // bereits gegen die Whitelist geprüft.
  function storeBuffer({ ticketId, commentId, filename, mime, size, content, uploadedBy, now = Date.now() }) {
    const relative = A.writeBuffer(ATTACHMENTS_DIR, ticketId, content);
    if (!relative) return null;
    const info = db
      .prepare("INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, uploaded_by, portal_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(ticketId, commentId || null, filename, mime, size, relative, uploadedBy || null, crypto.randomUUID(), now);
    return { id: info.lastInsertRowid };
  }

  // Gruppen sind Zuständige (Warteschlangen/Gruppenpostfächer), keine Tags (Nutzerwunsch
  // 2026-09-29). Ein Tag, der so heißt wie eine Gruppe (Altbestand aus dem Import), steht nicht
  // mehr zur Auswahl, lässt sich nicht neu vergeben und wird in Migration 33 zur Gruppe des Tickets.
  function groupTagName(name) {
    return !!db.prepare("SELECT 1 FROM teams WHERE name = ? COLLATE NOCASE").get(String(name || ""));
  }
  const GROUP_TAG_ERROR = (name) => `„${name}“ ist eine Gruppe — Gruppen werden als Zuständig gewählt, nicht als Tag.`;
  function tagRow(row) {
    return { id: row.id, name: row.name, color: row.color, group: groupTagName(row.name), ticketCount: row.ticket_count != null ? row.ticket_count : undefined };
  }

  function templateRow(row) {
    const tagIds = parseJsonArray(row.tags_json).map(Number).filter((n) => Number.isInteger(n));
    const known = tagIds.length
      ? db.prepare(`SELECT id, name, color FROM tags WHERE id IN (${tagIds.map(() => "?").join(",")})`).all(...tagIds)
      : [];
    return {
      id: row.id, name: row.name, title: row.title, description: row.description, priority: row.priority,
      category: row.category, tagIds, tags: known, checklist: parseJsonArray(row.checklist_json), createdAt: row.created_at,
      // D3: Gruppe, Pflicht vor dem Schließen, aktiv, Änderungszeit.
      teamId: row.team_id || null, teamName: row.team_id ? teamName(row.team_id) : null,
      requireChecklistBeforeClose: !!row.require_checklist_before_close, active: row.active == null ? true : !!row.active,
      updatedAt: row.updated_at || row.created_at,
    };
  }

  // --- Automatisierungsregeln (lib/automations.js) ------------------------------------------------
  // Eine Regel = Auslöser + Bedingungsgruppen (UND innerhalb, ODER zwischen den Gruppen) + Schrittliste.
  //
  // Schleifenschutz (drei Sperren, alle hier):
  //  1. Tiefe 0: solange eine Regel läuft (automationBusy), löst nichts, was sie tut, eine weitere
  //     Regel aus. Die Schritte schreiben direkt in die Datenbank und gehen nie über die Routen.
  //  2. Rate-Bremse je Regel (höchstens RATE_RULE_MAX Ausführungen in 10 Minuten) und je Regel und
  //     Ticket (höchstens RATE_TICKET_MAX in einer Stunde) — fängt auch das Hin und Her mit einem
  //     Kunden-Autoresponder ab, der auf eine Antwort-Vorlage zurückschreibt. Die Bremse steht im
  //     Protokoll der Regel und im Verlauf des Tickets.
  //  3. „Höchstens einmal je Ticket" (automation_runs) — für zeitgesteuerte Regeln immer an.
  // Jede Ausführung landet im Protokoll (automation_log) und als Eintrag „automation" im Verlauf.
  const RATE_RULE_MAX = 30;
  const RATE_RULE_WINDOW_MS = 10 * 60 * 1000;
  const RATE_TICKET_MAX = 3;
  const RATE_TICKET_WINDOW_MS = 60 * 60 * 1000;
  const LOG_KEEP_PER_RULE = 500;
  let automationBusy = false;
  const autoPending = new Set();

  function ticketTagIds(ticketId) {
    return db.prepare("SELECT tag_id AS tagId FROM ticket_tags WHERE ticket_id = ?").all(ticketId).map((r) => r.tagId);
  }

  function activeRules(trigger) {
    return db
      .prepare('SELECT * FROM automations WHERE active = 1 AND "trigger" = ? ORDER BY id ASC')
      .all(trigger)
      .map(AU.fromRow);
  }

  // Namen für die deutschen Beschreibungen (Liste, Protokoll, Probelauf).
  function automationNames() {
    const users = userDisplayNames();
    return {
      customer: (id) => customerName(id),
      team: (id) => teamName(id),
      tag: (id) => (db.prepare("SELECT name FROM tags WHERE id = ?").get(id) || {}).name,
      template: (id) => (db.prepare("SELECT title FROM text_templates WHERE id = ?").get(id) || {}).title,
      user: (u) => users.get(u) || u,
    };
  }

  // Seit wann hat das Ticket seinen jetzigen Status? Letzter Statuswechsel im Verlauf, sonst Anlage.
  function statusSinceOf(ticket) {
    const rows = db.prepare("SELECT payload, created_at FROM ticket_events WHERE ticket_id = ? AND kind = 'status' ORDER BY id DESC LIMIT 20").all(ticket.id);
    for (const r of rows) {
      let p = {};
      try { p = JSON.parse(r.payload); } catch { p = {}; }
      if (p.to === ticket.status) return r.created_at;
    }
    return ticket.created_at;
  }

  // Auswertungs-Kontext: alles Datenbank-Abhängige erst bei Bedarf (lazy).
  function automationCtx(ticket, now, extra = {}) {
    let cal = null;
    const calendar = () => cal || (cal = settings.slaCalendar(db));
    return {
      now,
      contract: () => (ticket.contract_id ? q.contract.get(ticket.contract_id) : null),
      calendar,
      sla: () => ticketSla(ticket, now, calendar()),
      statusSince: () => statusSinceOf(ticket),
      commentBody: () => extra.commentBody || "",
      ignoreDays: !!extra.ignoreDays,
    };
  }

  function replyBlocker(ticket) {
    if (!ticket.reporter_email) return "Das Ticket hat keine Melder-E-Mail";
    if (!emailAvailable()) return "Kein E-Mail-Versand eingerichtet";
    return null;
  }

  function alreadyRan(ruleId, ticketId) {
    return !!db.prepare("SELECT 1 FROM automation_runs WHERE automation_id = ? AND ticket_id = ?").get(ruleId, ticketId);
  }

  function logRun(rule, ticketId, trigger, outcome, details, now) {
    db.prepare('INSERT INTO automation_log (automation_id, ticket_id, "trigger", outcome, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(rule.id, ticketId, trigger, outcome, JSON.stringify(details || []), now);
    db.prepare("DELETE FROM automation_log WHERE automation_id = ? AND id NOT IN (SELECT id FROM automation_log WHERE automation_id = ? ORDER BY id DESC LIMIT ?)")
      .run(rule.id, rule.id, LOG_KEEP_PER_RULE);
  }

  // Ergebnis in den Verlauf des Tickets und ins Protokoll der Regel.
  function recordRun(rule, ticketId, trigger, outcome, details, now) {
    addEvent(ticketId, null, "automation", { name: rule.name, trigger, ergebnis: outcome, schritte: details }, now);
    logRun(rule, ticketId, trigger, outcome, details, now);
  }

  function rateBrake(rule, ticketId, now) {
    const count = (sql, ...args) => db.prepare(sql).get(...args).n;
    const runs = "outcome IN ('ausgefuehrt', 'wartet', 'fortgesetzt', 'fehler')";
    if (count(`SELECT COUNT(*) AS n FROM automation_log WHERE automation_id = ? AND ${runs} AND created_at > ?`, rule.id, now - RATE_RULE_WINDOW_MS) >= RATE_RULE_MAX) {
      return `Rate-Bremse: mehr als ${RATE_RULE_MAX} Ausführungen in 10 Minuten`;
    }
    if (count(`SELECT COUNT(*) AS n FROM automation_log WHERE automation_id = ? AND ticket_id = ? AND ${runs} AND created_at > ?`, rule.id, ticketId, now - RATE_TICKET_WINDOW_MS) >= RATE_TICKET_MAX) {
      return `Rate-Bremse: mehr als ${RATE_TICKET_MAX} Ausführungen an diesem Ticket in einer Stunde`;
    }
    return null;
  }

  function queueAutomationJob(job) {
    const p = Promise.resolve().then(job).catch((err) => console.error("tickets: Folge einer Automatisierungsregel fehlgeschlagen:", (err && err.message) || err)).finally(() => autoPending.delete(p));
    autoPending.add(p);
  }

  // Antwortvorlage einsetzen (Automatik): dieselben Variablen wie in der Oberfläche (lib/reply-templates.js);
  // der „Techniker“ ist hier das Team. Was sich nicht auflösen lässt, verschwindet — in einer Mail an den
  // Kunden soll nie ein [?name] stehen, und vorher schaut kein Mensch drauf.
  function fillReplyTemplate(body, ticket) {
    const customer = q.customer.get(ticket.customer_id);
    const ctx = REPLY.contextFrom({
      ticket, customerName: customer ? customer.name : "", contactName: contactNameOf(ticket, customer), reporterName: ticket.reporter_name,
      actorName: "Ihr Support-Team", brandName: BRAND_NAME,
    });
    ctx["techniker.vorname"] = ""; // das Team hat keinen Vornamen
    return REPLY.resolve(body, ctx, { markMissing: false }).text;
  }

  // Name des Ansprechpartners (Kontakt des Kunden) eines Tickets; leer, wenn keiner gesetzt ist oder der
  // Kundenstamm ihn nicht kennt. Der Melder des Tickets ist der Rückfall (contextFrom).
  function contactNameOf(ticket, customer) {
    if (!ticket || !ticket.contact_central_id || !customer || !customer.central_id) return "";
    try {
      const c = sync.listContacts(customer.central_id).find((x) => x && !x.deletedAt && String(x.id) === String(ticket.contact_central_id));
      return c ? String(c.name || "") : "";
    } catch {
      return "";
    }
  }

  // Werte für die Variablen eines Textbausteins (Vorschau): nur Tickets, die der Nutzer sehen darf.
  async function replyTemplateContext(req, ticketId, fallback = null) {
    const u = authUser(req);
    let ticket = null;
    let customer = null;
    if (ticketId != null) {
      ticket = q.ticket.get(ticketId);
      if (!ticket || !VIS.isActiveCustomerId(db, ticket.customer_id) || !req.scope.has(ticket.customer_id) || !PERMISSIONS.ticketVisible(req, ticket, u.username)) return { status: 404, error: "Ticket nicht gefunden" };
      customer = q.customer.get(ticket.customer_id);
    }
    // Kein Ticket (z. B. im Angebot): die Oberfläche nennt Kunde, Ansprechpartner und Nummer selbst.
    const own = ticket ? null : fallback;
    let companyName = "";
    try { companyName = ((await stackMail.companyInfo()) || {}).name || ""; } catch { /* dann der Markenname */ }
    return {
      ctx: REPLY.contextFrom({
        ticket, customerName: customer ? customer.name : own ? own.customerName : "",
        contactName: ticket ? contactNameOf(ticket, customer) : own ? own.contactName : "", reporterName: ticket ? ticket.reporter_name : "",
        ticketLabel: own ? own.ticketLabel : "",
        actorName: userDisplayNames().get(u.username) || u.name || u.username, companyName, brandName: BRAND_NAME,
      }),
    };
  }

  // Ein Schritt. Liefert { done, note }: done = das Ticket hat sich wirklich geändert (oder es ging
  // etwas hinaus); sonst steht in note, warum nichts geschah. Schreibt synchron; Mail und
  // Benachrichtigung laufen als Job NACH der Transaktion (`later`).
  function applyStep(rule, step, ticketId, now, ctx) {
    const ticket = q.ticket.get(ticketId);
    if (!ticket) return { done: false, note: "Ticket nicht mehr vorhanden" };
    const same = { done: false, note: "war schon so" };
    switch (step.type) {
      case "assignee": {
        if (step.username === ticket.assignee) return same;
        db.prepare("UPDATE tickets SET assignee = ?, updated_at = ? WHERE id = ?").run(step.username, now, ticketId);
        addEvent(ticketId, null, "assignee", { from: ticket.assignee, to: step.username, auto: true, regel: rule.name }, now);
        N.addWatcher(db, ticketId, step.username, now);
        ctx.notices.push({ kind: "assignee", text: `Regel „${rule.name}“: Ticket wurde zugewiesen` });
        return { done: true };
      }
      case "team": {
        if (Number(ticket.team_id) === step.teamId) return same;
        if (teamError(step.teamId, ticket.team_id)) return { done: false, note: "Gruppe nicht (mehr) vorhanden" };
        db.prepare("UPDATE tickets SET team_id = ?, updated_at = ? WHERE id = ?").run(step.teamId, now, ticketId);
        addEvent(ticketId, null, "team", { from: teamName(ticket.team_id), to: teamName(step.teamId) }, now);
        return { done: true };
      }
      case "priority": {
        if (step.value === ticket.priority) return same;
        const contract = ticket.contract_id ? q.contract.get(ticket.contract_id) : null;
        const due = keepBreaches(ticket, computeDueDates({ ...slaBaseOf(ticket), priority: step.value, contract, defaults: slaDefaults() }), now);
        db.prepare("UPDATE tickets SET priority = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ?, updated_at = ? WHERE id = ?")
          .run(step.value, due.slaResponseDueAt, due.slaResolveDueAt, due.slaCalendar, now, ticketId);
        addEvent(ticketId, null, "priority", { from: ticket.priority, to: step.value, auto: true, regel: rule.name }, now);
        ctx.notices.push({ kind: "priority", text: `Regel „${rule.name}“: Priorität geändert auf „${step.value}“` });
        return { done: true };
      }
      case "category": {
        if (AU.sameText(step.value, ticket.category)) return same;
        db.prepare("UPDATE tickets SET category = ?, updated_at = ? WHERE id = ?").run(step.value, now, ticketId);
        return { done: true };
      }
      case "tag": {
        if (ticketTagIds(ticketId).includes(step.tagId)) return same;
        attachTags(ticketId, [step.tagId], now);
        if (!ticketTagIds(ticketId).includes(step.tagId)) return { done: false, note: "Tag nicht (mehr) vorhanden" };
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticketId);
        return { done: true };
      }
      case "note": {
        db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)").run(ticketId, "automatik", step.text, now);
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticketId);
        ctx.notices.push({ kind: "comment", text: `Regel „${rule.name}“: interne Notiz hinzugefügt` });
        return { done: true };
      }
      case "watcher": {
        if (N.isWatching(db, ticketId, step.username)) return same;
        N.addWatcher(db, ticketId, step.username, now);
        return { done: true };
      }
      case "status": {
        if (step.value === ticket.status) return same;
        const r = setStatus(ticket, step.value, null, now, { auto: true, regel: rule.name });
        return r.changed ? { done: true } : same;
      }
      case "notify": {
        const users = step.teamId
          ? db.prepare("SELECT username FROM team_members WHERE team_id = ? ORDER BY username").all(step.teamId).map((r) => r.username)
          : [step.username];
        if (!users.length) return { done: false, note: "Die Gruppe hat keine Mitglieder" };
        const text = `Regel „${rule.name}“ hat angeschlagen`;
        const insert = db.prepare("INSERT INTO notifications (username, ticket_id, kind, text, read, created_at) VALUES (?, ?, 'automation', ?, 0, ?)");
        for (const u of users) insert.run(u, ticketId, text, now);
        ctx.later.push(() => {
          N.sendEvent({ event: N.EVENTS.automationMatched, ticket: q.ticket.get(ticketId), text, url: ticketUrl(ticket), actor: null, recipients: { users }, dedupeKey: `${N.EVENTS.automationMatched}:${ticketId}:${rule.id}:${now}` });
        });
        return { done: true };
      }
      case "reply": {
        const blocker = replyBlocker(ticket);
        if (blocker) return { done: false, note: `übersprungen: ${blocker}` };
        const tpl = db.prepare("SELECT * FROM text_templates WHERE id = ? AND kind = 'reply' AND scope = 'team'").get(step.templateId);
        if (!tpl) return { done: false, note: "Antwortvorlage nicht (mehr) vorhanden" };
        const body = fillReplyTemplate(tpl.body, ticket);
        const commentId = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 0, ?)").run(ticketId, "automatik", body, now).lastInsertRowid;
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticketId);
        // Die Mail geht erst nach dem Commit hinaus (und nur, wenn der Kommentar dann noch existiert —
        // eine zurückgerollte Anlage schickt nichts).
        ctx.later.push(async () => {
          if (!db.prepare("SELECT 1 FROM ticket_comments WHERE id = ?").get(commentId)) return;
          await sendCommentMail({ ticket: q.ticket.get(ticketId), commentId, body, attachments: [], now, actor: null });
        });
        return { done: true };
      }
      default:
        return { done: false, note: "Unbekannter Schritt" };
    }
  }

  // Führt die Schritte ab `from` der Reihe nach aus. Ein „wait" legt den Rest in automation_delayed
  // und hört auf. Liefert { effect, notices, outcome }.
  function runFlow(rule, ticketId, { trigger, now, from = 0, resumed = false, commentBody = "" }) {
    const flow = AU.flowOf(rule);
    const names = automationNames();
    const ctx = { notices: [], later: [] };
    const details = [];
    let effect = false;
    let waiting = false;
    let failed = false;
    db.transaction(() => {
      for (let i = from; i < flow.steps.length; i++) {
        const step = flow.steps[i];
        const text = AU.describeStep(step, names);
        if (step.type === "wait") {
          db.prepare('INSERT INTO automation_delayed (automation_id, ticket_id, "trigger", next_step, due_at, created_at, comment_body) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(rule.id, ticketId, trigger, i + 1, now + step.minutes * 60000, now, commentBody ? commentBody.slice(0, 2000) : null);
          details.push(`${text} — die weiteren Schritte laufen später`);
          waiting = true;
          break;
        }
        let r;
        try {
          r = applyStep(rule, step, ticketId, now, ctx);
        } catch (err) {
          details.push(`${text} — Fehler: ${err.message}`);
          failed = true;
          console.error(`tickets: Schritt der Regel „${rule.name}“ fehlgeschlagen:`, err.message);
          break;
        }
        if (r.done) { effect = true; details.push(text); } else details.push(`${text} — ${r.note}`);
      }
    })();
    const outcome = failed ? "fehler" : waiting ? "wartet" : resumed ? "fortgesetzt" : "ausgefuehrt";
    const worth = effect || waiting || failed;
    if (worth) {
      db.transaction(() => recordRun(rule, ticketId, trigger, outcome, details, now))();
      for (const job of ctx.later) queueAutomationJob(job);
    }
    return { effect: worth, notices: ctx.notices, outcome, details };
  }

  // Eine Regel an einem Ticket: Sperren prüfen, Bedingungen auswerten, Schritte ausführen.
  // Liefert { automationId, name, ticketId, notices } oder null. Wirft nie.
  function tryRule(rule, ticketId, trigger, now, extra = {}) {
    if (automationBusy) return null;
    automationBusy = true;
    try {
      const ticket = q.ticket.get(ticketId);
      if (!ticket) return null;
      const flow = AU.flowOf(rule);
      if (flow.once && !extra.skipOnce && alreadyRan(rule.id, ticketId)) return null;
      if (!AU.matches(rule, ticket, automationCtx(ticket, now, extra))) return null;
      const brake = rateBrake(rule, ticketId, now);
      if (brake) {
        // Je Regel und Ticket nur ein Eintrag je Bremsfenster — sonst füllt die Bremse selbst das Protokoll.
        const seen = db.prepare("SELECT 1 FROM automation_log WHERE automation_id = ? AND ticket_id = ? AND outcome = 'gebremst' AND created_at > ?").get(rule.id, ticketId, now - RATE_RULE_WINDOW_MS);
        if (!seen) db.transaction(() => recordRun(rule, ticketId, trigger, "gebremst", [brake], now))();
        return null;
      }
      const r = runFlow(rule, ticketId, { trigger, now, commentBody: extra.commentBody || "" });
      if (!r.effect) return null;
      db.prepare("INSERT OR REPLACE INTO automation_runs (automation_id, ticket_id, run_at) VALUES (?, ?, ?)").run(rule.id, ticketId, now);
      return { automationId: rule.id, name: rule.name, ticketId, notices: r.notices };
    } catch (err) {
      console.error("tickets: Automatisierungsregel fehlgeschlagen:", err.message);
      return null;
    } finally {
      automationBusy = false;
    }
  }

  // Alle aktiven Regeln eines Auslösers an EINEM Ticket, der Reihe nach (Reihenfolge = Kennung; bei
  // zwei Regeln auf dasselbe Feld gewinnt die zuletzt angelegte).
  function runRules(trigger, ticket, now, extra = {}) {
    const applied = [];
    if (automationBusy) return applied;
    try {
      for (const rule of activeRules(trigger)) {
        const r = tryRule(rule, ticket.id, trigger, now, extra);
        if (r) applied.push(r);
      }
    } catch (err) {
      console.error("tickets: Automatisierungsregel fehlgeschlagen:", err.message);
    }
    return applied;
  }

  // Zuständige und Beobachter erfahren, was eine Regel getan hat (bei „Beim Anlegen" wie bisher nicht:
  // dort ist das Ticket ohnehin gerade neu).
  function announceAutomation(applied, now) {
    for (const a of applied) {
      queueAutomationJob(async () => {
        const updated = q.ticket.get(a.ticketId);
        if (!updated) return;
        if (a.notices.length === 0) {
          await N.notifyTicket(db, { ticket: updated, kind: "automation", event: N.EVENTS.automationMatched, text: `Regel „${a.name}“ hat angeschlagen`, actor: null, url: ticketUrl(updated), now });
          return;
        }
        for (const n of a.notices) await N.notifyTicket(db, { ticket: updated, kind: n.kind, text: n.text, actor: null, url: ticketUrl(updated), now });
      });
    }
  }

  function runAnlageAutomations(ticketId, now) {
    const ticket = q.ticket.get(ticketId);
    if (!ticket) return [];
    return runRules("anlage", ticket, now);
  }

  // Nach einer Änderung durch einen Nutzer (PATCH/PUT am Ticket).
  // „Bei Änderung“ nur bei echter Änderung der Ticketfelder. Autosave-Zwischenstände (X-Autosave) lösen
  // nicht sofort aus, sondern erst, wenn 5 Minuten nichts mehr kam, oder beim „Fertig“ (Anfrage ohne
  // X-Autosave) — robuster als nur „Fertig“, weil Autosave-Dialoge dort oft nichts Neues mehr senden;
  // ein Neustart des Dienstes verwirft nur die noch wartende Auslösung.
  const CHANGE_FIELDS = ["status", "assignee", "team_id", "priority", "title", "description", "category", "customer_id", "contract_id", "reporter_name", "reporter_email", "due_at"];
  const changeFingerprint = (t) => JSON.stringify(CHANGE_FIELDS.map((f) => (t ? t[f] : null) ?? null));
  const CHANGE_STABLE_MS = 5 * 60 * 1000;
  const pendingChange = new Map();
  function afterUserChange(before, req, now) {
    const id = before.id;
    const changed = changeFingerprint(before) !== changeFingerprint(q.ticket.get(id));
    const autosave = req.header("X-Autosave") === "1";
    const waiting = pendingChange.get(id);
    if (autosave) {
      if (!changed && !waiting) return;
      if (waiting) clearTimeout(waiting);
      const timer = setTimeout(() => { pendingChange.delete(id); try { runChangeAutomations(id, Date.now()); } catch (err) { console.error("tickets: Regeln bei Änderung fehlgeschlagen:", err.message); } }, app.changeStableMs || CHANGE_STABLE_MS);
      if (timer.unref) timer.unref();
      pendingChange.set(id, timer);
      return;
    }
    if (waiting) { clearTimeout(waiting); pendingChange.delete(id); }
    if (changed || waiting) runChangeAutomations(id, now);
  }
  function runChangeAutomations(ticketId, now) {
    const ticket = q.ticket.get(ticketId);
    if (!ticket) return [];
    const applied = runRules("geaendert", ticket, now);
    announceAutomation(applied, now);
    return applied;
  }

  // Der Kunde hat geantwortet (Mail, Statuslink, Portal).
  function runCustomerCommentAutomations(ticketId, commentId, now) {
    const ticket = q.ticket.get(ticketId);
    if (!ticket) return [];
    const comment = commentId ? db.prepare("SELECT body FROM ticket_comments WHERE id = ?").get(commentId) : null;
    const applied = runRules("kunden_kommentar", ticket, now, { commentBody: comment ? comment.body : "" });
    announceAutomation(applied, now);
    return applied;
  }

  // Zeitgesteuert: „inaktiv" (seit n Tagen nichts passiert) und „zeit" (alle offenen Tickets, Bedingungen
  // mit Zeitbezug). Je Regel und Ticket greift sie genau einmal (automation_runs). Tickets eines Kunden
  // im Papierkorb bleiben außen vor: an einem gelöschten Kunden soll keine Regel mehr etwas ändern und
  // kein Techniker eine Benachrichtigung bekommen.
  async function runTimedAutomations(now = Date.now()) {
    const rules = [...activeRules("inaktiv"), ...activeRules("zeit")];
    if (rules.length === 0) return [];
    const open = db.prepare(`SELECT t.id FROM tickets t WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND ${VIS.activeCustomerSql("t.customer_id", SYSTEM)}`).all();
    const ranRows = db.prepare("SELECT ticket_id FROM automation_runs WHERE automation_id = ?");
    const done = [];
    const applied = [];
    for (const rule of rules) {
      const ran = new Set(ranRows.all(rule.id).map((r) => r.ticket_id));
      for (const t of open) {
        if (ran.has(t.id)) continue;
        const r = tryRule(rule, t.id, rule.trigger, now);
        if (!r) continue;
        applied.push(r);
        done.push({ automationId: rule.id, ticketId: t.id });
      }
    }
    for (const a of applied) {
      const updated = q.ticket.get(a.ticketId);
      if (!updated) continue;
      for (const n of a.notices) await N.notifyTicket(db, { ticket: updated, kind: n.kind, text: n.text, actor: null, url: ticketUrl(updated), now });
      // Auch ohne sichtbare Änderung soll der Zuständige wissen, dass die Regel gegriffen hat.
      if (a.notices.length === 0) await N.notifyTicket(db, { ticket: updated, kind: "automation", event: N.EVENTS.automationMatched, text: `Regel „${a.name}“ hat angeschlagen`, actor: null, url: ticketUrl(updated), now });
    }
    return done;
  }

  // Verzögerte Schritte: fällig → Bedingung erneut prüfen; gilt sie noch, geht es mit dem nächsten
  // Schritt weiter, sonst wird abgebrochen (mit Protokoll- und Verlaufseintrag). Ist die Regel
  // inzwischen ausgeschaltet oder das Ticket geschlossen, läuft nichts mehr.
  function runDelayedAutomations(now = Date.now()) {
    const due = db.prepare("SELECT * FROM automation_delayed WHERE due_at <= ? ORDER BY due_at ASC, id ASC LIMIT 200").all(now);
    const out = [];
    for (const d of due) {
      db.prepare("DELETE FROM automation_delayed WHERE id = ?").run(d.id);
      if (automationBusy) continue;
      const row = q.automation.get(d.automation_id);
      const ticket = q.ticket.get(d.ticket_id);
      if (!row || !ticket) continue;
      const rule = AU.fromRow(row);
      automationBusy = true;
      try {
        let why = null;
        if (!rule.active) why = "die Regel ist ausgeschaltet";
        else if (ticket.status === "geschlossen" || ticket.status === "geloest") why = ticket.status === "geloest" ? "Ticket gelöst" : "Ticket geschlossen";
        else if (!db.prepare(`SELECT 1 FROM tickets t WHERE t.id = ? AND t.deleted_at IS NULL AND ${VIS.activeCustomerSql("t.customer_id", SYSTEM)}`).get(ticket.id)) why = "der Kunde liegt im Papierkorb";
        else if (!AU.matches(rule, ticket, automationCtx(ticket, now, { commentBody: d.comment_body || "", ignoreDays: true }))) why = "die Bedingung gilt nicht mehr";
        if (why) {
          db.transaction(() => recordRun(rule, ticket.id, d.trigger, "abgebrochen", [`Wartezeit vorbei, aber ${why} — weitere Schritte nicht ausgeführt`], now))();
          out.push({ automationId: rule.id, ticketId: ticket.id, outcome: "abgebrochen" });
          continue;
        }
        const r = runFlow(rule, ticket.id, { trigger: d.trigger, now, from: d.next_step, resumed: true, commentBody: d.comment_body || "" });
        out.push({ automationId: rule.id, ticketId: ticket.id, outcome: r.outcome });
        if (r.effect) announceAutomation([{ automationId: rule.id, name: rule.name, ticketId: ticket.id, notices: r.notices }], now);
      } catch (err) {
        console.error("tickets: verzögerter Schritt fehlgeschlagen:", err.message);
      } finally {
        automationBusy = false;
      }
    }
    return out;
  }

  // --- RMM-Automationen (Auftrag 2026-09-29; lib/rmm-rules.js, lib/doku-rmm.js) ------------------
  // Einmal je Minute: Gerätezustand aus doku holen, jede aktive RMM-Regel gegen jedes Gerät prüfen.
  //   Bedingung erfüllt, noch kein Gedächtnis  → Ticket anlegen, Gedächtnis schreiben
  //   Bedingung erfüllt, Gedächtnis da         → nichts (keine Doppelten, auch wenn ein Mensch das
  //                                              Ticket inzwischen erledigt hat)
  //   Bedingung vorbei, Gedächtnis da          → ggf. Ticket automatisch lösen, Gedächtnis löschen
  //   Wartung/heruntergefahren, Gerät fehlt    → nichts anlegen, nichts lösen
  // Ist doku nicht erreichbar, passiert gar nichts — ein Ausfall der Abfrage darf nie aussehen wie
  // „alles wieder in Ordnung".
  let lastRmmRun = null;
  // Sturmbremse: höchstens so viele neue Tickets je Lauf; der Rest folgt in den nächsten Minuten.
  const MAX_RMM_TICKETS_PER_RUN = 20;

  function createRmmTicket(rule, d, detail, localCustomerId, now) {
    const a = rule.actions || {};
    const customerId = localCustomerId || a.customerId || unassignedCustomerId(db);
    db.prepare("INSERT OR IGNORE INTO categories (name, sort_order, active, created_at) VALUES ('Alarm', 50, 1, ?)").run(now);
    const lines = [
      `Automatisch angelegt von der Regel „${rule.name}“.`,
      `Gerät: ${d.name}${d.kind ? ` (${d.kind})` : ""}${d.customerName ? ` · Kunde laut RMM: ${d.customerName}` : ""}`,
      `Befund: ${detail}`,
      localCustomerId ? "" : "\nKunde des Geräts im Service Desk nicht gefunden — bitte prüfen und ggf. umhängen.",
    ].filter(Boolean);
    const result = createTicket({
      value: {
        customerId, contractId: null, title: RMM_RULES.ticketTitle(rule, d), description: lines.join("\n"),
        priority: a.priority || "normal", category: "Alarm", assignee: a.assignee || null, teamId: a.teamId || null,
        reporterName: "RMM-Regel", reporterEmail: null, dueAt: null, tagIds: [], templateId: null, contactCentralId: null,
      },
      source: ALERTS.TICKET_SOURCE,
      actor: null,
      now,
    });
    if (result.error) {
      console.error(`tickets: RMM-Regel „${rule.name}“ konnte kein Ticket anlegen: ${result.error}`);
      return null;
    }
    const ticketId = result.ticket.id;
    // Wie Alarm-Tickets: im Kundenportal verborgen, mit Gerätebezug für die Akte.
    db.prepare("UPDATE tickets SET portal_hidden = 1 WHERE id = ?").run(ticketId);
    if (d.customerCentralId && localCustomerId) {
      const ref = dokuDevices.sanitizeRef({ deviceId: d.deviceId, customerCentralId: d.customerCentralId, name: d.name, key: d.key, source: "general" });
      if (ref && ref.value) db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify(ref.value), ticketId);
    }
    addEvent(ticketId, null, "automation", { name: rule.name, trigger: rule.trigger, geraet: d.name }, now);
    return ticketId;
  }

  function clearRmmState(rule, state, d, now) {
    const row = state.ticket_id ? q.ticket.get(state.ticket_id) : null;
    // „Neues Gerät" ist ein einmaliges Ereignis: nach Ablauf des Fensters endet nur die Beobachtung,
    // „Wieder in Ordnung" wäre im noch offenen Ticket sachlich falsch.
    if (row && rule.trigger !== "rmm_new_device" && row.status !== "geloest" && row.status !== "geschlossen") {
      const auto = !!(rule.actions && rule.actions.autoClose);
      db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, 'automatik', ?, 1, ?)")
        .run(row.id, `Wieder in Ordnung: ${d.name} (Regel „${rule.name}“).${auto ? " Ticket automatisch gelöst." : ""}`, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
      if (auto) setStatus(q.ticket.get(row.id), "geloest", null, now, { grund: "RMM wieder in Ordnung", regel: rule.name });
    }
    db.prepare("DELETE FROM automation_rmm_state WHERE automation_id = ? AND device_key = ?").run(rule.id, state.device_key);
    return { automationId: rule.id, deviceKey: state.device_key, ticketId: state.ticket_id, action: row && rule.actions && rule.actions.autoClose ? "resolved" : "cleared" };
  }

  async function runRmmAutomations(now = Date.now()) {
    const rules = db
      .prepare(`SELECT * FROM automations WHERE active = 1 AND "trigger" IN (${RMM_RULES.TRIGGERS.map(() => "?").join(", ")}) ORDER BY id ASC`)
      .all(...RMM_RULES.TRIGGERS)
      .map(AU.fromRow);
    if (rules.length === 0) return [];
    const fetched = await DOKU_RMM.fetchRmmDevices({
      baseUrl: process.env.DOKU_URL || "http://doku:3000", fetchImpl: options.dokuRmmFetch,
    });
    lastRmmRun = { at: now, available: fetched.available, reason: fetched.reason || null, devices: fetched.devices.length, opened: 0, closed: 0 };
    if (!fetched.available) return [];
    const byCentral = new Map(db.prepare("SELECT id, central_id FROM customers WHERE central_id IS NOT NULL").all().map((r) => [r.central_id, r.id]));
    const stateGet = db.prepare("SELECT * FROM automation_rmm_state WHERE automation_id = ? AND device_key = ?");
    const stateIns = db.prepare("INSERT OR IGNORE INTO automation_rmm_state (automation_id, device_key, ticket_id, device_name, detail, opened_at) VALUES (?, ?, ?, ?, ?, ?)");
    const out = [];
    const announce = [];
    let created = 0;
    for (const rule of rules) {
      for (const d of fetched.devices) {
        const localCustomerId = d.customerCentralId ? byCentral.get(d.customerCentralId) || null : null;
        const customerOk = !rule.conditions.customerId || Number(rule.conditions.customerId) === Number(localCustomerId);
        const verdict = RMM_RULES.evaluate(rule, d, { now, customerOk });
        const state = stateGet.get(rule.id, d.key);
        if (verdict.state === "hit" && !state) {
          if (created >= MAX_RMM_TICKETS_PER_RUN) continue;
          const ticketId = db.transaction(() => {
            const id = createRmmTicket(rule, d, verdict.detail, localCustomerId, now);
            if (id) stateIns.run(rule.id, d.key, id, d.name, verdict.detail, now);
            return id;
          })();
          if (ticketId) {
            created += 1;
            announce.push(ticketId);
            out.push({ automationId: rule.id, deviceKey: d.key, ticketId, action: "opened" });
          }
        } else if (verdict.state === "clear" && state) {
          out.push(db.transaction(() => clearRmmState(rule, state, d, now))());
        }
      }
    }
    lastRmmRun.opened = out.filter((o) => o.action === "opened").length;
    lastRmmRun.closed = out.filter((o) => o.action !== "opened").length;
    // Anlage-Mail/Benachrichtigung wie bei jedem neuen Ticket, NACH dem Commit.
    for (const id of announce) announceNewTicket(id, null);
    return out;
  }

  // --- Wartungspläne (lib/recurring.js) -----------------------------------------------------------
  function recurringRow(row) {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      customerId: row.customer_id,
      customerName: customerName(row.customer_id),
      contractId: row.contract_id,
      priority: row.priority,
      category: row.category,
      assignee: row.assignee,
      assigneeName: row.assignee || null,
      tagIds: parseJsonArray(row.tags_json).map(Number).filter(Number.isInteger),
      checklist: parseJsonArray(row.checklist_json),
      interval: row.interval,
      weekday: row.weekday,
      dayOfMonth: row.day_of_month,
      nextRunAt: row.next_run_at,
      active: !!row.active,
      lastTicketId: row.last_ticket_id,
      rhythm: recurring.describe({ interval: row.interval, weekday: row.weekday, dayOfMonth: row.day_of_month }),
      createdAt: row.created_at,
    };
  }

  // Erzeugt für jeden fälligen Plan GENAU EIN Ticket und schiebt den nächsten Termin nach vorn,
  // bis er wieder in der Zukunft liegt. Ein Dienst, der eine Woche aus war, holt also nicht sieben
  // Tickets nach — das wäre nur Aufräumarbeit, kein Nutzen.
  async function runDueRecurring(now = Date.now(), plans = null) {
    const created = [];
    for (const plan of plans || recurring.due(db, now)) {
      const value = {
        customerId: plan.customer_id, contractId: plan.contract_id, title: plan.title, description: plan.description,
        priority: plan.priority, category: plan.category, assignee: plan.assignee, reporterName: null, reporterEmail: null,
        dueAt: null, tagIds: parseJsonArray(plan.tags_json).map(Number).filter(Number.isInteger),
        templateId: null, checklist: parseJsonArray(plan.checklist_json),
      };
      const result = createTicket({ value, source: "wartungsplan", actor: null, now });
      // Lässt sich kein Termin errechnen (verkorkster Takt), wird morgen erneut nachgesehen.
      const next = recurring.catchUp(plan.next_run_at, { interval: plan.interval, dayOfMonth: plan.day_of_month }, now) || now + recurring.DAY_MS;
      if (result.error) {
        console.error(`tickets: Wartungsplan ${plan.id} konnte kein Ticket anlegen:`, result.error);
        // Trotzdem weiterschalten: sonst versucht es der Minutenjob im Sekundentakt erneut.
        db.prepare("UPDATE recurring_tickets SET next_run_at = ? WHERE id = ?").run(next, plan.id);
        continue;
      }
      const takt = recurring.describe({ interval: plan.interval, weekday: plan.weekday, dayOfMonth: plan.day_of_month });
      addEvent(result.ticket.id, null, "wartungsplan", { name: plan.title, takt }, now);
      db.prepare("UPDATE recurring_tickets SET next_run_at = ?, last_ticket_id = ? WHERE id = ?").run(next, result.ticket.id, plan.id);
      announceNewTicket(result.ticket.id, null);
      created.push({ recurringId: plan.id, ticketId: result.ticket.id, number: result.ticket.number });
    }
    return created;
  }

  // SLA-Wachen (Tiefe-Audit A3, Paket 4): eine Meldung je FRIST und Fälligkeit, nicht mehr einmal
  // je Ticket für immer. Vorher kam für die Lösungsfrist nie eine Warnung, wenn zuerst die
  // Reaktionsfrist knapp wurde -- und nach einer Prioritätserhöhung oder Wiedereröffnung ebenfalls
  // nicht. Als Sperre dient weiter der Verlauf: ein `sla_at_risk`/`sla_breached`-Eintrag mit
  // {frist, dueAt}. Ändert sich die Fälligkeit (Priorität, Vertrag, Wiedereröffnung), ist das ein
  // neuer Schlüssel und es darf erneut gemeldet werden. Alteinträge ohne `frist` (vor dieser
  // Änderung) sperren die Frist, die damals lief -- sonst käme beim ersten Lauf eine Mailwelle.
  const SLA_WARN_MS = 2 * 60 * 60 * 1000;
  const slaEventsOf = () => db.prepare("SELECT payload, created_at FROM ticket_events WHERE ticket_id = ? AND kind = ?");
  function slaAlreadyReported(stmt, row, kind, frist, dueAt) {
    for (const e of stmt.all(row.id, kind)) {
      let p = {};
      try { p = JSON.parse(e.payload || "{}") || {}; } catch { p = {}; }
      if (!p.frist) {
        // Alteintrag (nur sla_at_risk kannte keine Frist): galt der damals laufenden Frist.
        const legacy = !row.first_response_at || e.created_at < row.first_response_at ? "reaktion" : "loesung";
        if (legacy === frist) return true;
        continue;
      }
      if (p.frist !== frist) continue;
      const seen = p.dueAt != null ? p.dueAt : p.seit;
      if (seen == null || Number(seen) === Number(dueAt)) return true;
    }
    return false;
  }
  // Offene Fristen eines Tickets: die Reaktionsfrist nur bis zur ersten Reaktion, die Lösungsfrist
  // immer (das Ticket ist ja noch offen).
  function openDeadlines(row) {
    const out = [];
    if (!row.first_response_at && row.sla_response_due_at) out.push({ frist: "reaktion", dueAt: row.sla_response_due_at });
    if (row.sla_resolve_due_at) out.push({ frist: "loesung", dueAt: row.sla_resolve_due_at });
    return out;
  }
  function fmtRest(minutes) {
    return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
  }

  function runSlaWatch(now) {
    const rows = db
      .prepare(
        `SELECT t.* FROM tickets t
          WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND t.sla_paused_at IS NULL
            AND ${VIS.activeCustomerSql("t.customer_id", SYSTEM)}`
      )
      .all();
    const events = slaEventsOf();
    const flagged = [];
    const calendar = settings.slaCalendar(db);
    for (const row of rows) {
      const sla = ticketSla(row, now, calendar);
      for (const { frist, dueAt } of openDeadlines(row)) {
        // Geschäftszeit-Ticket: „wird knapp" heißt noch wenig GESCHÄFTSZEIT übrig (Freitag Abend vor
        // einer Frist am Montag früh ist noch nicht knapp, Montag 07:45 vor 08:15 schon).
        const remaining = remainingOf(row, dueAt, now, calendar);
        if (remaining >= SLA_WARN_MS) continue;
        if (slaAlreadyReported(events, row, "sla_at_risk", frist, dueAt)) continue;
        addEvent(row.id, null, "sla_at_risk", { frist, dueAt, restMinuten: Math.max(0, Math.round(remaining / 60000)), zustand: remaining <= 0 ? "verletzt" : sla.worst }, now);
        // Das Stack-Ereignis (Console, Timeline) höchstens einmal je Ticket und Lauf, auch wenn
        // beide Fristen gleichzeitig knapp werden -- es sagt "dieses Ticket", nicht "diese Frist".
        if (!flagged.includes(row.id)) {
          flagged.push(row.id);
          emitTicketEvent("ticket.sla_at_risk", row, { now });
        }
        // Mail nur für „wird knapp"; ist die Frist schon gerissen, meldet das die Verletzungswache
        // unten mit ihrem eigenen Ereignis — sonst gingen zwei Mails zum selben Befund raus.
        if (remaining > 0) {
          const minutes = Math.max(1, Math.round(remaining / 60000));
          const atRisk = {
            event: N.EVENTS.slaAtRisk, ticket: row, url: ticketUrl(row),
            text: `${frist === "reaktion" ? "SLA-Reaktionsfrist" : "SLA-Lösungsfrist"} wird knapp (noch ${fmtRest(minutes)})`,
            dedupeKey: `${N.EVENTS.slaAtRisk}:${row.id}:${frist}:${dueAt}`,
          };
          if (row.assignee) N.sendEvent({ ...atRisk, recipients: { users: [row.assignee] } });
          else notifyStaff(atRisk, { teamId: row.team_id, anyPerms: POOL_PERMS });
        }
      }
    }
    return flagged;
  }

  // Verletzungswache: je gerissener Frist GENAU EINE Meldung (Sperre wie oben, {frist, dueAt}).
  // Mail an den Zuständigen und die Gruppe admins. Liegt der Riss länger als einen Tag zurück
  // (Altbestand, Dienst war lange aus), wird nur der Verlaufseintrag geschrieben — eine Mailflut
  // über alte Kamellen hilft niemandem.
  const SLA_BREACH_MAIL_WINDOW_MS = 24 * 60 * 60 * 1000;
  // Pausierte Tickets bleiben drin: ticketSla() bewertet sie zum Pausenbeginn, gemeldet wird also
  // nur eine Frist, die schon VOR der Pause gerissen war (sonst bliebe sie bis zum Ende unerwähnt).
  function runSlaBreachWatch(now) {
    const rows = db
      .prepare(
        `SELECT t.* FROM tickets t
          WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen')
            AND ${VIS.activeCustomerSql("t.customer_id", SYSTEM)}`
      )
      .all();
    const events = slaEventsOf();
    const flagged = [];
    const calendar = settings.slaCalendar(db);
    for (const row of rows) {
      const sla = ticketSla(row, now, calendar);
      const breached = [];
      if (sla.response.state === "verletzt" && sla.response.dueAt) breached.push({ frist: "reaktion", dueAt: sla.response.dueAt });
      if (sla.resolve.state === "verletzt" && sla.resolve.dueAt) breached.push({ frist: "loesung", dueAt: sla.resolve.dueAt });
      for (const { frist, dueAt } of breached) {
        if (slaAlreadyReported(events, row, "sla_breached", frist, dueAt)) continue;
        addEvent(row.id, null, "sla_breached", { frist, seit: dueAt, dueAt }, now);
        if (!flagged.includes(row.id)) flagged.push(row.id);
        if (now - dueAt > SLA_BREACH_MAIL_WINDOW_MS) continue;
        const breached = {
          event: N.EVENTS.slaBreached, ticket: row, url: ticketUrl(row),
          text: frist === "reaktion" ? "SLA-Reaktionsfrist überschritten" : "SLA-Lösungsfrist überschritten",
          dedupeKey: `${N.EVENTS.slaBreached}:${row.id}:${frist}:${dueAt}`,
        };
        // Ohne Zuständigen ans Ticket-Team bzw. alle mit Pool-Recht (in „admins" steht nur das interne
        // Notfallkonto, das settings beim Auflösen weglässt).
        if (row.assignee) N.sendEvent({ ...breached, recipients: { users: [row.assignee], groups: ["admins"] } });
        else notifyStaff(breached, { teamId: row.team_id, anyPerms: POOL_PERMS });
      }
    }
    return flagged;
  }

  // Automatischer Monatsbericht-Versand (Paket Q, Ausbau-Runde 2026-09-24): am 1. jedes Monats an
  // tool-tickets, nur wenn in der Verwaltung eingeschaltet (Vorgabe: aus,
  // settings.reportMonthlyAuto). Den schon verschickten Monat merkt sich die Tabelle report_runs
  // (P10 monatsbericht, Migration 50, lib/report-runs.js) — nicht mehr der Speicher: ein Neustart im
  // Sendefenster, später als settings' Entdoppelung von 1 h, schickte sonst alles noch einmal. Vermerkt
  // wird erst nach vollständigem Erfolg; scheitert ein Kunde, versucht es der nächste Takt im Fenster
  // erneut, und settings' dedupeKey schützt dabei die schon zugestellten. Ein Lauf zur Zeit
  // (monthlyReportSendRunning). Gleiches Muster wie der RMM-Monatsbericht in doku
  // (rmm-monthly-report-routes.js createMonthlyReportJob). Kunden ohne Aktivität im Monat bleiben
  // ohne Mail — ein leeres PDF hilft niemandem. Kein Versand an Kunden, nur intern.
  // Aktive Kunden (nicht im Papierkorb) für ZIP, Versand und Management-CSV. Bewusst ohne
  // VIS.activeCustomerSql("id"): in `SELECT … FROM customers WHERE EXISTS (… vc_.id = id …)` bindet das
  // unqualifizierte `id` an die innere Tabelle — die Bedingung wäre immer wahr und Kunden im Papierkorb
  // bekämen weiter einen Bericht.
  function activeCustomerRows(scope) {
    VIS.requireScope(scope, "activeCustomerRows");
    return db.prepare(`SELECT id, name FROM customers WHERE COALESCE(active, 1) = 1 AND ${scope.sql("id")} ORDER BY name COLLATE NOCASE`).all();
  }
  let monthlyReportSendRunning = false;
  async function runMonthlyReportSend(now = Date.now()) {
    if (!settings.reportMonthlyAuto(db)) return { skipped: "aus" };
    if (!serviceAuth.canCall("settings")) return { skipped: "kein-secret" };
    if (!MR.inSendWindow(now)) return { skipped: "ausserhalb-fenster" };
    const month = MR.previousMonthKey(now);
    if (REPORT_RUNS.hasRun(db, month, REPORT_RUNS.KIND_MONTHLY_SEND)) return { skipped: "schon-gesendet" };
    if (monthlyReportSendRunning) return { skipped: "laeuft" };
    monthlyReportSendRunning = true;
    try {
      const customers = activeCustomerRows(SYSTEM);
      let sentCustomers = 0;
      let allOk = true;
      for (const c of customers) {
        const report = await activeCustomerReport(c.id, month, { now, scope: SYSTEM });
        if (!report) continue;
        const buffer = await monthlyReportPdfBuffer(report);
        const reportRecipients = await staffRecipients(db, { anyPerms: ["abrechnung.sehen"], permsFor: PERMISSIONS.PERMS.permissionsFor, isLocked: PERMISSIONS.PERMS.isLocked });
        // Kundenkreis (P7): nur Empfänger, die den Kunden sehen; Gruppen filtert settings (customerId).
        const reportPayload = await recipientScope.scopePayload({
          app: "tickets",
          event: "tickets.report_monthly",
          recipients: reportRecipients,
          subject: `Monatsbericht ${report.customer.name} — ${report.monthLabel}`,
          text: `Monatsbericht für ${report.customer.name} (${report.monthLabel}): ${report.tickets.new} neue, ${report.tickets.closed} gelöste Tickets. Anhang: PDF.`,
          dedupeKey: `tickets.report_monthly:${month}:${c.id}`,
          attachments: [{ filename: MR.reportFileName(report.customer.name, month), contentType: "application/pdf", contentBase64: buffer.toString("base64") }],
        }, c.id);
        const r = reportPayload ? await stackMail.notify(reportPayload) : { ok: true, sent: 0 };
        if (r && r.ok) sentCustomers += 1;
        else {
          allOk = false;
          console.error(`tickets: Monatsbericht (${report.customer.name}) nicht zugestellt:`, (r && r.reason) || "unbekannt");
        }
      }
      if (allOk) REPORT_RUNS.recordRun(db, { month, kind: REPORT_RUNS.KIND_MONTHLY_SEND, by: "tageslauf", now, detail: { customers: sentCustomers } });
      return { sent: allOk, month, customers: sentCustomers };
    } finally {
      monthlyReportSendRunning = false;
    }
  }
  app.runMonthlyReportSend = runMonthlyReportSend;

  // Ein Durchlauf des Minutenjobs. Exportiert (app.runMinuteJob), damit die Tests ihn mit
  // gestellter Zeit aufrufen können, ohne auf einen Timer zu warten.
  // Tageslauf der Gerätezählungen (Welle 3): einmal je Tag für jeden aktiven, echten Kunden mit
  // Pauschalen je Gerät/Benutzer — vorläufige Zählung des laufenden Monats auffrischen, am/nach dem
  // Stichtag die feste Zählung nehmen (auch für den Vormonat, falls sie dort noch fehlt).
  // Demo-Kunden nie (deren Zählung entsteht nur auf Zuruf in der Vorschau).
  // Review Welle 3: der Tag gilt erst als erledigt, wenn kein Kunde mehr fehlgeschlagen ist. Kunden,
  // bei denen doku nicht erreichbar war, kommen bei jedem (stündlichen) Aufruf desselben Tages erneut
  // dran, bis es klappt — sonst würde eine am Stichtag verpasste Zählung erst Tage später mit anderem
  // Gerätestand genommen (die dann als „nachträglich“ gekennzeichnet ist, lib/unit-pricing.js).
  const unitJob = { day: null, pending: null, running: false };
  app.runUnitCountJob = async (now = Date.now()) => {
    const today = todayIso(now);
    if (unitJob.running) return { skipped: true, running: true };
    if (unitJob.day === today && unitJob.pending && !unitJob.pending.size) return { skipped: true };
    unitJob.running = true;
    try {
      const from = UP.previousMonthStart(today);
      let ids = db.prepare(`SELECT DISTINCT c.customer_id AS id FROM contracts c WHERE c.active = 1 AND c.unit_pricing IS NOT NULL AND ${VIS.activeCustomerSql("c.customer_id", SYSTEM)}`).all().map((r) => r.id);
      if (unitJob.day === today && unitJob.pending) ids = ids.filter((id) => unitJob.pending.has(id));
      const failed = new Set();
      let taken = 0;
      for (const id of ids) {
        if (BILLING.isDemoCustomer(db, id)) continue;
        const r = await UP.ensureCounts(db, { customerId: id, from, to: today, fetchCounts: fetchUnitCounts, now, actor: "tageslauf" });
        taken += r.taken;
        if (r.failed) failed.add(id);
      }
      unitJob.day = today;
      unitJob.pending = failed;
      return { customers: ids.length, taken, failed: failed.size };
    } finally {
      unitJob.running = false;
    }
  };

  // Vertragsablauf-Erinnerungen (Paket P17 fristen): einmal je Tag Mail + Glocke an alle mit
  // „Abrechnung ansehen" (und Admins), je Vertrag und Stufe 60/30/7 genau einmal (Protokoll
  // contract_reminder_log). Stündlich angestoßen wie die Gerätezählung; ohne settings-Geheimnis passiert nichts.
  const contractReminderJob = CONTRACT_REMINDERS.createContractReminderJob({
    db,
    notify: (payload) => stackMail.notify(payload),
    recipients: () => staffRecipients(db, { anyPerms: ["abrechnung.sehen"], permsFor: PERMISSIONS.PERMS.permissionsFor, isLocked: PERMISSIONS.PERMS.isLocked }),
    baseUrl: PUBLIC_BASE_URL,
    isDemoCustomer: (database, customerId) => BILLING.isDemoCustomer(database, customerId),
    recipientScope,
  });
  app.runContractReminderJob = async (now = Date.now(), opts = {}) => {
    if (!serviceAuth.canCall("settings")) return { skipped: "kein-secret" };
    return contractReminderJob.runOnce({ now, ...opts });
  };

  app.runMinuteJob = async (now = Date.now()) => {
    const out = { recurring: [], automations: [], slaAtRisk: [], slaBreached: [], monthlyReportSend: null };
    try {
      out.recurring = await runDueRecurring(now);
    } catch (err) {
      console.error("tickets: Wartungspläne konnten nicht laufen:", err.message);
    }
    try {
      out.automations = await runTimedAutomations(now);
    } catch (err) {
      console.error("tickets: Automatisierungsregeln konnten nicht laufen:", err.message);
    }
    try {
      out.delayedAutomations = runDelayedAutomations(now);
    } catch (err) {
      console.error("tickets: verzögerte Automatisierungsschritte konnten nicht laufen:", err.message);
    }
    try {
      out.rmmAutomations = await runRmmAutomations(now);
    } catch (err) {
      console.error("tickets: RMM-Automationen konnten nicht laufen:", err.message);
    }
    try {
      out.slaAtRisk = runSlaWatch(now);
    } catch (err) {
      console.error("tickets: SLA-Wache konnte nicht laufen:", err.message);
    }
    try {
      out.slaBreached = runSlaBreachWatch(now);
    } catch (err) {
      console.error("tickets: SLA-Verletzungswache konnte nicht laufen:", err.message);
    }
    try {
      out.monthlyReportSend = await runMonthlyReportSend(now);
    } catch (err) {
      console.error("tickets: Monatsbericht-Versand konnte nicht laufen:", err.message);
    }
    return out;
  };

  // --- Verknüpfungen ------------------------------------------------------------------------------
  const LINK_WORDS = { bezug: "Bezug zu", duplikat: "Duplikat von", blockiert: "blockiert", reklamation: "Reklamation zu" };
  const LINK_WORDS_REVERSE = { bezug: "Bezug zu", duplikat: "hat als Duplikat", blockiert: "wird blockiert von", reklamation: "reklamiert in" };

  // Kundenkreis: verknüpfte Tickets fremder Kunden erscheinen nicht (Titel wären sonst lesbar).
  function linksFor(ticketId, scope) {
    VIS.requireScope(scope, "linksFor");
    const rows = db
      .prepare(
        `SELECT l.id, l.kind, l.a_id AS aId, l.b_id AS bId, l.created_at AS createdAt,
                t.id AS otherId, t.number, t.title, t.status
           FROM ticket_links l
           JOIN tickets t ON t.id = CASE WHEN l.a_id = ? THEN l.b_id ELSE l.a_id END
          WHERE (l.a_id = ? OR l.b_id = ?) AND t.deleted_at IS NULL AND ${scope.sql("t.customer_id")}
          ORDER BY l.created_at ASC, l.id ASC`
      )
      .all(ticketId, ticketId, ticketId);
    return rows.map((r) => {
      const outgoing = r.aId === Number(ticketId);
      return {
        id: r.id, kind: r.kind, direction: outgoing ? "aus" : "ein",
        word: outgoing ? LINK_WORDS[r.kind] : LINK_WORDS_REVERSE[r.kind],
        otherId: r.otherId, number: r.number, label: ticketLabel(r.number), title: r.title, status: r.status,
        createdAt: r.createdAt,
      };
    });
  }

  // --- Me / Users -----------------------------------------------------------------------------------
  branding.mountRoutes(app);
  // „Meine Gruppen“ (Navigation Welle 3): nur aktive Teams zählen, eine deaktivierte Gruppe
  // verschwindet so ohne eigenen Aufräumschritt aus dem Umschalter und der Kennzahl. Geteilt
  // zwischen /api/me und /api/dashboard (Kennzahl „Meine Gruppen“), damit beide dieselbe Regel haben.
  function teamIdsFor(username) {
    if (!username) return [];
    return db.prepare(`SELECT tm.team_id AS id FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.username = ? AND t.active = 1 ORDER BY t.sort_order ASC, t.id ASC`).all(username).map((r) => r.id);
  }
  app.get("/api/me", (req, res) => {
    const u = authUser(req);
    if (u.username) q.touchUser.run(u.username, u.name || null, u.email || null, Date.now());
    res.json({ username: u.username, name: u.name, email: u.email, isAdmin: u.isAdmin, permissions: [...(req.perms || [])], emailAvailable: emailAvailable(), brandName: BRAND_NAME, teamIds: teamIdsFor(u.username) });
  });

  app.get("/api/users", async (req, res) => {
    // workCount = Tickets, Tätigkeiten und Kommentare dieser Person. Die Personenleiste der Liste
    // zeigt nur, wer im Service Desk tatsächlich arbeitet — Test- und Zweitkonten, die die App nur
    // einmal geöffnet haben, fallen so heraus.
    const work = new Map();
    const add = (rows) => { for (const r of rows) if (r.k) work.set(r.k, (work.get(r.k) || 0) + r.n); };
    // Kundenkreis: gezählt wird nur Arbeit an Kunden im Kreis (Zähler verraten sonst fremde Bestände).
    add(db.prepare(`SELECT assignee AS k, COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND ${req.scope.sql("customer_id")} GROUP BY assignee`).all());
    add(db.prepare(`SELECT author AS k, COUNT(*) AS n FROM time_entries WHERE ${req.scope.sql("customer_id")} GROUP BY author`).all());
    add(db.prepare(`SELECT c.author AS k, COUNT(*) AS n FROM ticket_comments c JOIN tickets t ON t.id = c.ticket_id WHERE t.deleted_at IS NULL AND ${req.scope.sql("t.customer_id")} GROUP BY c.author`).all());
    const rows = db.prepare("SELECT username, name, email, last_seen_at AS lastSeenAt FROM users_seen ORDER BY name COLLATE NOCASE ASC, username ASC").all();
    // Abwesenheit aus „Mein Konto" (profile): die Auswahl „Zuständig" zeigt sie als Hinweis. Ist
    // profile nicht erreichbar, fehlt der Hinweis — die Liste selbst kommt immer.
    const absent = await profileClient.absences();
    res.json({ users: rows.map((u) => ({ ...u, workCount: work.get(u.username) || 0, absence: absent.get(u.username) || null })) });
  });

  // Gruppen (Warteschlangen) für die Zuständigkeit — gepflegt per Migration, Verwaltung folgt.
  app.get("/api/teams", (req, res) => {
    const rows = db.prepare(
      `SELECT tm.id, tm.name, tm.active, tm.sort_order AS sortOrder,
         (SELECT COUNT(*) FROM tickets t WHERE t.team_id = tm.id AND t.deleted_at IS NULL AND ${req.scope.sql("t.customer_id")}) AS ticketCount
       FROM teams tm ORDER BY tm.sort_order ASC, tm.name COLLATE NOCASE ASC`
    ).all();
    // Mitglieder je Team dazuholen (eigene Abfrage statt GROUP_CONCAT: bleibt eine saubere Liste
    // auch bei Namen mit Komma, und leere Teams brauchen kein Sonderfall-Parsing).
    const members = db.prepare("SELECT team_id AS teamId, username FROM team_members ORDER BY username COLLATE NOCASE ASC").all();
    const byTeam = new Map();
    for (const m of members) { if (!byTeam.has(m.teamId)) byTeam.set(m.teamId, []); byTeam.get(m.teamId).push(m.username); }
    res.json({ teams: rows.map((r) => ({ ...r, active: !!r.active, members: byTeam.get(r.id) || [] })) });
  });
  // Mitgliederliste einer Gruppe ersetzen (Navigation Welle 3, Voraussetzung „Meine Gruppen").
  // Recht wie jede Stammdaten-Route über lib/permissions.js (Muster /api/teams/...).
  app.put("/api/teams/:id/members", (req, res) => {
    const row = q.team.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTeamMembers(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    db.transaction(() => {
      db.prepare("DELETE FROM team_members WHERE team_id = ?").run(row.id);
      const insert = db.prepare("INSERT INTO team_members (team_id, username) VALUES (?, ?)");
      for (const username of v.value) insert.run(row.id, username);
    })();
    res.json({ ok: true, members: v.value });
  });
  // Dieselbe Form wie Kategorien (Name, Reihenfolge, aktiv) — also dieselbe Prüfung.
  app.post("/api/teams", (req, res) => {
    const v = V.validateCategory(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      const info = db.prepare("INSERT INTO teams (name, sort_order, active, created_at) VALUES (?, ?, ?, ?)").run(v.value.name, v.value.sortOrder, v.value.active, Date.now());
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diese Gruppe gibt es bereits" });
      throw err;
    }
  });
  app.put("/api/teams/:id", (req, res) => {
    const row = q.team.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateCategory(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      db.prepare("UPDATE teams SET name = ?, sort_order = ?, active = ? WHERE id = ?").run(v.value.name, v.value.sortOrder, v.value.active, row.id);
      res.json({ ok: true });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diese Gruppe gibt es bereits" });
      throw err;
    }
  });
  // Löschen nur, solange kein Ticket die Gruppe trägt — sonst verlören diese Tickets still ihre
  // Warteschlange. Für benutzte Gruppen gibt es „inaktiv".
  app.delete("/api/teams/:id", (req, res) => {
    const row = q.team.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const used = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE team_id = ? AND deleted_at IS NULL").get(row.id).n;
    if (used) return res.status(409).json({ error: `Die Gruppe hängt an ${used} Ticket(s) — statt zu löschen bitte deaktivieren.` });
    db.prepare("DELETE FROM teams WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  app.get("/api/meta", (req, res) => {
    // Kategorien kommen aus der Verwaltung; ist dort nichts gepflegt, bleiben die Vorschläge aus
    // dem Code übrig, damit das Kategoriefeld nie leer dasteht.
    const seenCategory = new Set();
    const categories = db.prepare("SELECT name FROM categories WHERE active = 1 ORDER BY sort_order ASC, name COLLATE NOCASE ASC").all().map((r) => r.name)
      .filter((n) => { const k = String(n).trim().toLowerCase(); if (!k || seenCategory.has(k)) return false; seenCategory.add(k); return true; });
    res.json({
      statuses: V.STATUSES,
      priorities: V.PRIORITIES,
      categories: categories.length ? categories : V.CATEGORY_SUGGESTIONS,
      defaultSla: slaDefaultsPublic(),
      builtinSla: DEFAULT_SLA,
      tagColors: V.TAG_COLORS,
      pageSize: PAGE_SIZE,
      linkKinds: V.LINK_KINDS,
      sources: V.SOURCES,
      intervals: recurring.INTERVALS,
      weekdays: recurring.WEEKDAY_NAMES,
      triggers: AU.TRIGGERS,
      csvTables: R.CSV_TABLES,
      locations: V.LOCATIONS,
      // Unterkategorien einer Tätigkeit mit Wort (Fernwartung, Vor-Ort-Service …) für die Auswahl.
      subcategories: AT.SUBCATEGORIES,
      limits: {
        attachmentBytes: A.MAX_FILE_BYTES,
        attachmentsPerRequest: A.MAX_FILES_PER_REQUEST,
        attachmentExtensions: A.ALLOWED_EXTENSIONS,
        checklistItems: V.LIMITS.checklistItems,
        bulkTickets: V.LIMITS.bulkTickets,
      },
      mail: { outbound: emailAvailable(), inbound: inbound.imapConfigured() },
      // Die Oberfläche blendet Geräte- und Wissensbaustein aus, wenn der jeweilige Dienst gar
      // nicht verdrahtet ist — ein Kasten, der immer „nicht verfügbar" sagt, hilft niemandem.
      integrations: { devices: CENTRAL_READY, knowledge: CENTRAL_READY, assistant: anthropicGuard.isConfigured() },
    });
  });

  // --- Verwaltung: Kategorien ---------------------------------------------------------------------
  app.get("/api/categories", (req, res) => {
    const rows = db.prepare("SELECT id, name, sort_order AS sortOrder, active, portal_visible AS portalVisible FROM categories ORDER BY sort_order ASC, name COLLATE NOCASE ASC").all();
    const used = db.prepare(`SELECT category, COUNT(*) AS n FROM tickets WHERE category IS NOT NULL AND deleted_at IS NULL AND ${req.scope.sql("customer_id")} GROUP BY category`).all();
    const counts = new Map(used.map((r) => [r.category, r.n]));
    res.json({ categories: rows.map((r) => ({ ...r, active: !!r.active, portalVisible: !!r.portalVisible, ticketCount: counts.get(r.name) || 0 })) });
  });

  app.post("/api/categories", (req, res) => {
    const v = V.validateCategory(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      const info = db.prepare("INSERT INTO categories (name, sort_order, active, portal_visible, created_at) VALUES (?, ?, ?, ?, ?)").run(v.value.name, v.value.sortOrder, v.value.active, v.value.portalVisible, Date.now());
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diese Kategorie gibt es bereits" });
      throw err;
    }
  });

  app.put("/api/categories/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM categories WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateCategory(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      db.transaction(() => {
        db.prepare("UPDATE categories SET name = ?, sort_order = ?, active = ?, portal_visible = ? WHERE id = ?").run(v.value.name, v.value.sortOrder, v.value.active, v.value.portalVisible, row.id);
        // Die Kategorie steht in den Tickets als Text — beim Umbenennen wandern sie mit, sonst
        // zeigten sie auf einen Namen, den es nicht mehr gibt.
        if (v.value.name !== row.name) db.prepare("UPDATE tickets SET category = ? WHERE category = ?").run(v.value.name, row.name);
      })();
      res.json({ ok: true });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diese Kategorie gibt es bereits" });
      throw err;
    }
  });

  app.delete("/api/categories/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM categories WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const used = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE category = ? AND deleted_at IS NULL").get(row.name).n;
    // Tickets behalten ihren Kategorietext; gelöscht wird nur der Eintrag in der Auswahlliste.
    // Bei benutzten Kategorien ist „deaktivieren" der ehrlichere Weg, deshalb der Hinweis.
    if (used > 0 && req.query.force !== "1") {
      return res.status(409).json({ error: `${used} Ticket(s) tragen diese Kategorie. Besser deaktivieren; Löschen mit force=1.`, ticketCount: used });
    }
    db.prepare("DELETE FROM categories WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // --- Verwaltung: Tags ---------------------------------------------------------------------------
  app.get("/api/tags", (req, res) => {
    const rows = db
      .prepare(`SELECT t.*, (SELECT COUNT(*) FROM ticket_tags tt JOIN tickets tk ON tk.id = tt.ticket_id WHERE tt.tag_id = t.id AND tk.deleted_at IS NULL AND ${req.scope.sql("tk.customer_id")}) AS ticket_count FROM tags t ORDER BY t.name COLLATE NOCASE ASC`)
      .all();
    res.json({ tags: rows.map(tagRow), colors: V.TAG_COLORS });
  });

  app.post("/api/tags", (req, res) => {
    const v = V.validateTag(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (groupTagName(v.value.name)) return res.status(400).json({ error: GROUP_TAG_ERROR(v.value.name) });
    try {
      const info = db.prepare("INSERT INTO tags (name, color, created_at) VALUES (?, ?, ?)").run(v.value.name, v.value.color, Date.now());
      res.status(201).json({ id: info.lastInsertRowid, ...v.value });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diesen Tag gibt es bereits" });
      throw err;
    }
  });

  app.put("/api/tags/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM tags WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTag(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (v.value.name.toLowerCase() !== String(row.name).toLowerCase() && groupTagName(v.value.name)) return res.status(400).json({ error: GROUP_TAG_ERROR(v.value.name) });
    try {
      db.prepare("UPDATE tags SET name = ?, color = ? WHERE id = ?").run(v.value.name, v.value.color, row.id);
      res.json({ ok: true });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diesen Tag gibt es bereits" });
      throw err;
    }
  });

  app.delete("/api/tags/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM tags WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM tags WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // --- Verwaltung: Vorlagen -----------------------------------------------------------------------
  app.get("/api/templates", (req, res) => {
    const rows = db.prepare("SELECT * FROM ticket_templates ORDER BY name COLLATE NOCASE ASC").all();
    res.json({ templates: rows.map(templateRow) });
  });

  app.get("/api/templates/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM ticket_templates WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    res.json(templateRow(row));
  });

  app.post("/api/templates", (req, res) => {
    const v = V.validateTemplate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.value;
    if (t.teamId != null && !q.team.get(t.teamId)) return res.status(400).json({ error: "Gruppe der Vorlage nicht gefunden" });
    try {
      const now = Date.now();
      const info = db
        .prepare("INSERT INTO ticket_templates (name, title, description, priority, category, tags_json, checklist_json, team_id, require_checklist_before_close, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(t.name, t.title, t.description, t.priority, t.category, JSON.stringify(t.tagIds), JSON.stringify(t.checklist), t.teamId, t.requireChecklistBeforeClose ? 1 : 0, t.active ? 1 : 0, now, now);
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Eine Vorlage mit diesem Namen existiert bereits" });
      throw err;
    }
  });

  app.put("/api/templates/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM ticket_templates WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTemplate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.value;
    // Eine schon gesetzte, inzwischen stillgelegte Gruppe darf stehen bleiben (wie am Ticket).
    if (t.teamId != null && t.teamId !== row.team_id && !q.team.get(t.teamId)) return res.status(400).json({ error: "Gruppe der Vorlage nicht gefunden" });
    try {
      db.prepare("UPDATE ticket_templates SET name = ?, title = ?, description = ?, priority = ?, category = ?, tags_json = ?, checklist_json = ?, team_id = ?, require_checklist_before_close = ?, active = ?, updated_at = ? WHERE id = ?")
        .run(t.name, t.title, t.description, t.priority, t.category, JSON.stringify(t.tagIds), JSON.stringify(t.checklist), t.teamId, t.requireChecklistBeforeClose ? 1 : 0, t.active ? 1 : 0, Date.now(), row.id);
      res.json({ ok: true });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Eine Vorlage mit diesem Namen existiert bereits" });
      throw err;
    }
  });

  app.delete("/api/templates/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM ticket_templates WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM ticket_templates WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // --- Stammdaten: Zeitarten (Spec 2.2) ----------------------------------------------------------
  // Lesen dürfen alle (das Tätigkeitsformular braucht die Liste), schreiben nur Admins — wie die
  // übrigen Stammdaten. Eine Zeitart mit Tätigkeiten lässt sich nicht löschen, nur deaktivieren:
  // sonst stünde im alten Leistungsnachweis ein Kürzel ohne Bedeutung.
  function activityTypeUsage(scope) {
    VIS.requireScope(scope, "activityTypeUsage");
    return new Map(db.prepare(`SELECT activity_type AS code, COUNT(*) AS n FROM time_entries WHERE ${scope.sql("customer_id")} GROUP BY activity_type`).all().map((r) => [r.code, r.n]));
  }

  app.get("/api/activity-types", (req, res) => {
    const usage = activityTypeUsage(req.scope);
    // Kundenkreis: ein fremder Vertrag zählt wie kein Vertrag (Vorgabe ohne Vertrag).
    const contractRowRaw = req.query.contractId ? q.contract.get(req.query.contractId) : null;
    const contract = contractRowRaw && req.scope.has(contractRowRaw.customer_id) ? contractRowRaw : null;
    res.json({
      activityTypes: AT.list(db).map((t) => ({ ...t, entryCount: usage.get(t.code) || 0 })),
      default: AT.defaultFor(db, { contract, username: authUser(req).username }),
      colors: AT.COLORS,
    });
  });

  app.post("/api/activity-types", (req, res) => {
    const v = AT.validate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.value;
    if (AT.get(db, t.code)) return res.status(409).json({ error: `Die Zeitart „${t.code}“ gibt es bereits` });
    db.prepare("INSERT INTO activity_types (code, label, billable, counts_quota, factor, round_minutes, color, sort, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(t.code, t.label, t.billable, t.countsQuota, t.factor, t.roundMinutes, t.color, t.sort, t.active);
    res.status(201).json(AT.get(db, t.code));
  });

  function patchActivityType(req, res) {
    const existing = AT.get(db, String(req.params.code || "").toUpperCase());
    if (!existing) return res.status(404).json({ error: "Nicht gefunden" });
    const v = AT.validate(req.body, { existing });
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.value;
    db.transaction(() => {
      db.prepare("UPDATE activity_types SET label = ?, billable = ?, counts_quota = ?, factor = ?, round_minutes = ?, color = ?, sort = ?, active = ? WHERE code = ?")
        .run(t.label, t.billable, t.countsQuota, t.factor, t.roundMinutes, t.color, t.sort, t.active, existing.code);
      // `billable` an der Tätigkeit ist nur ein Abbild der Zeitart — es zieht mit, damit Abfragen,
      // die noch auf die Spalte schauen (Berichte, „gelöst, nicht abgerechnet"), stimmen.
      // Festgeschriebene Zeiten behalten ihr Abbild (Review 2026-09-26): nur offene folgen der Zeitart.
      if (!!t.billable !== existing.billable) db.prepare("UPDATE time_entries SET billable = ? WHERE activity_type = ? AND billing_run_id IS NULL").run(t.billable, existing.code);
    })();
    res.json(AT.get(db, existing.code));
  }
  app.patch("/api/activity-types/:code", patchActivityType);
  app.put("/api/activity-types/:code", patchActivityType);

  app.delete("/api/activity-types/:code", (req, res) => {
    const existing = AT.get(db, String(req.params.code || "").toUpperCase());
    if (!existing) return res.status(404).json({ error: "Nicht gefunden" });
    // AZ0 und AZOB sind die Ziele, auf die Altaufrufer mit `billable` abgebildet werden
    // (validate.js, Assistent, Migration) — ohne sie liefe jede solche Buchung ins Leere.
    if (existing.code === AT.FALLBACK_CODE || existing.code === AT.NON_BILLABLE_CODE) {
      return res.status(409).json({ error: `Die Zeitart „${existing.code}“ ist fest eingebaut (Vorgabe für abrechenbare bzw. nicht abrechenbare Zeit) und lässt sich nicht löschen — Bezeichnung, Takt und Faktor sind änderbar.` });
    }
    const used = activityTypeUsage(SYSTEM).get(existing.code) || 0;
    if (used > 0) return res.status(409).json({ error: `${used} Tätigkeit(en) tragen diese Zeitart — bitte deaktivieren statt löschen`, entryCount: used });
    const contracts = db.prepare("SELECT COUNT(*) AS n FROM contracts WHERE default_activity_type = ?").get(existing.code).n;
    if (contracts > 0) return res.status(409).json({ error: `${contracts} Vertrag/Verträge nutzen diese Zeitart als Vorgabe — bitte deaktivieren statt löschen` });
    db.prepare("DELETE FROM activity_types WHERE code = ?").run(existing.code);
    res.json({ ok: true });
  });

  // --- Verwaltung: Einstellungen ------------------------------------------------------------------
  // Das E-Mail-Konto wird NICHT hier gepflegt, sondern in der Umgebung. Die Antwort sagt nur, ob
  // es eingerichtet ist — Zugangsdaten verlassen den Server nie.
  app.get("/api/settings", (req, res) => {
    const imap = inbound.imapStatus();
    companySource.touch(); // wer hier nachsieht, bekommt beim nächsten Laden den frischen Stand
    res.json({
      slaDefaults: slaDefaultsPublic(),
      builtinSla: DEFAULT_SLA,
      slaCalendar: calendarSettingsPayload(),
      // Signatur kommt aus settings › Unternehmen; `source` "tickets-alt" = früherer eigener Text
      // als Rückfall, solange dort keine steht.
      signature: settings.signatureInfo(db),
      reportMonthlyAuto: settings.reportMonthlyAuto(db),
      reopenWindowDays: settings.reopenWindowDays(db),
      aiTriage: aiSettingsPayload(),
      // Alarm → Ticket: Zuordnung Schwere → Priorität, Auto-Lösen, Sturmschutz; `intake` sagt, ob
      // der Eingang überhaupt offen ist (Dienst-Schlüssel eingerichtet).
      alerts: { ...ALERTS.readSettings(db), intake: ALERTS_READY },
      mail: {
        // via: "umgebung" (TICKETS_SMTP_*), "zentral" (Konnektor in Einstellungen) oder null.
        outbound: { configured: emailAvailable(), via: mailRoute(), from: fromAddress() || null },
        // Zentraler Eingang (settings → POST /api/internal/mail/inbound) nur, wenn KEIN eigener
        // IMAP-Abruf läuft — sonst ist er „durch Umgebung belegt".
        centralInbound: { accepting: !inbound.imapConfigured() && serviceAuth.isReady(), blockedByEnv: inbound.imapConfigured() },
        inbound: imap.configured
          ? { configured: true, host: imap.host, port: imap.port, secure: imap.secure, user: imap.user, folder: imap.folder }
          : { configured: false, host: imap.host || null, folder: imap.folder || null },
      },
    });
  });

  app.put("/api/settings/sla", (req, res) => {
    const v = V.validateSlaDefaults(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    settings.setSlaDefaults(db, v.value, authUser(req).username);
    res.json({ ok: true, slaDefaults: slaDefaultsPublic() });
  });

  // Geschäftszeiten und Feiertage der SLA-Uhr (aus settings › Unternehmen, nur Anzeige), dazu
  // Länderliste und die Feiertage des laufenden und des nächsten Jahres zur Kontrolle.
  function calendarSettingsPayload() {
    const input = settings.slaCalendarInput(db);
    const year = new Date().getFullYear();
    return {
      ...input,
      states: BC.STATES,
      holidays: { [year]: BC.holidayList(year, input.state), [year + 1]: BC.holidayList(year + 1, input.state) },
    };
  }
  // Der Standard ohne den kompilierten Kalender (der gehört nicht in die Antwort).
  function slaDefaultsPublic() {
    const { response, resolve } = slaDefaults();
    return { response, resolve };
  }

  // Hier bleibt nur der Kalender für Tickets OHNE Vertrag. Zeiten, Bundesland und freie Tage pflegt
  // settings › Unternehmen; ein Versuch, sie hier zu ändern, wird abgelehnt statt still verworfen.
  app.put("/api/settings/sla-calendar", (req, res) => {
    const v = V.validateSlaCalendar(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    settings.setSlaDefaultMode(db, v.value.defaultMode, authUser(req).username);
    res.json({ ok: true, slaCalendar: calendarSettingsPayload() });
  });

  // Signatur: nur noch in settings › Unternehmen (Welle 2 Vereinfachung).
  app.put("/api/settings/signature", (req, res) => {
    res.status(410).json({ error: "Die Signatur pflegt jetzt Einstellungen › Unternehmen." });
  });

  // Monatlicher Versand des Monatsberichts an tool-tickets — Vorgabe: aus (Paket Q).
  app.put("/api/settings/report-monthly-auto", (req, res) => {
    if (typeof req.body.enabled !== "boolean") return res.status(400).json({ error: "enabled muss ein Wahrheitswert sein" });
    settings.setReportMonthlyAuto(db, req.body.enabled, authUser(req).username);
    res.json({ ok: true, reportMonthlyAuto: settings.reportMonthlyAuto(db) });
  });

  app.put("/api/settings/alerts", (req, res) => {
    const v = ALERTS.validateSettings(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    ALERTS.writeSettings(db, v.value, authUser(req).username);
    res.json({ ok: true, alerts: { ...ALERTS.readSettings(db), intake: ALERTS_READY } });
  });

  // Kundenantwort auf ein geschlossenes Ticket (Tiefe-Audit A3, Paket 4): bis zu N Tage nach dem
  // Schließen öffnet sie es wieder, danach entsteht ein Folgevorgang. 0 = immer Folgevorgang.
  app.put("/api/settings/reopen-window", (req, res) => {
    const days = req.body && req.body.days;
    if (!Number.isInteger(days) || days < 0 || days > settings.REOPEN_WINDOW_MAX) return res.status(400).json({ error: `Tage müssen eine ganze Zahl von 0 bis ${settings.REOPEN_WINDOW_MAX} sein` });
    settings.setReopenWindowDays(db, days, authUser(req).username);
    res.json({ ok: true, reopenWindowDays: settings.reopenWindowDays(db) });
  });

  app.put("/api/settings/ai-triage", (req, res) => {
    const v = AI.validateSettings(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    AI.writeSettings(db, v.value, authUser(req).username);
    res.json({ ok: true, aiTriage: aiSettingsPayload() });
  });

  // --- Postfächer und Routing (lib/mailboxes.js) -----------------------------------------------------
  // Unter /api/settings: dieselbe Berechtigung wie der übrige E-Mail-Eingang (einstellungen.verwalten,
  // lib/permissions.js). Zugangsdaten gehen nie zurück an den Browser, nur „Passwort gesetzt".
  // `app.mailboxDeps` lassen Tests den IMAP-/SMTP-Client austauschen (kein echtes Postfach).
  const mailboxDeps = {};
  app.mailboxDeps = mailboxDeps;

  // Regelwirkung gegen den Bestand prüfen: eine Regel, die auf einen inzwischen gelöschten Kunden,
  // eine deaktivierte Gruppe oder Kategorie zeigt, darf ein Ticket nie zum Scheitern bringen — die
  // betroffene Vorgabe entfällt dann still, das Ticket entsteht mit den übrigen.
  function sanitizeRoute(route) {
    const out = { ...route };
    if (out.customerId && !VIS.isActiveCustomerId(db, out.customerId)) out.customerId = null;
    if (out.teamId && !db.prepare("SELECT 1 FROM teams WHERE id = ? AND active = 1").get(out.teamId)) out.teamId = null;
    if (out.category && !db.prepare("SELECT 1 FROM categories WHERE name = ? AND active = 1").get(out.category)) out.category = null;
    if (out.priority && !MB.PRIORITIES.includes(out.priority)) out.priority = null;
    return out;
  }

  function mailboxesPayload() {
    const central = centralStatus();
    return {
      mailboxes: MB.list(db).map((r) => MB.rowToPublic(db, r)),
      rules: MB.listRules(db).map((r) => MB.ruleToPublic(db, r)),
      central: { configured: !!central.configured, from: central.from || null, inbound: !!central.inbound, envBlocked: inbound.imapConfigured() },
      secretsReady: mailboxSecrets.ready(),
      priorities: MB.PRIORITIES,
      ruleKinds: MB.RULE_KINDS,
      pollSeconds: mailboxPoll.POLL_INTERVAL_MS / 1000,
      limits: MB.LIMITS,
    };
  }

  app.get("/api/settings/mailboxes", (req, res) => res.json(mailboxesPayload()));

  app.post("/api/settings/mailboxes", (req, res) => {
    const v = MB.validateMailbox(db, req.body, null);
    if (v.error) return res.status(400).json({ error: v.error });
    const made = MB.create(db, v.value);
    if (made.error) return res.status(400).json({ error: made.error });
    res.status(201).json({ id: made.id, ...mailboxesPayload() });
  });

  // „Verbindung prüfen": prüft die Angaben aus dem Formular (auch ungespeichert; ein leeres Passwort
  // heißt „das gespeicherte") und antwortet immer mit einem Ergebnis in Worten — nie still, nie ein
  // Fehlerstatus für ein Verbindungsproblem.
  app.post("/api/settings/mailboxes/test", async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const id = body.id != null ? Number(body.id) : null;
    const existing = id ? MB.get(db, id) : null;
    if (id && !existing) return res.status(404).json({ error: "Postfach nicht gefunden" });
    const v = MB.validateMailbox(db, body, existing);
    if (v.error) return res.json({ ok: false, summary: "Verbindung nicht geprüft", parts: [{ part: "Eingabe", ok: false, text: v.error }] });
    const result = await MB.checkConnection({ ...v.value, id }, { transportFactory: mailModule.createTransport, ...mailboxDeps, centralStatus: async () => { await refreshCentralStatus(); return centralStatus(); } });
    if (existing) MB.recordCheck(db, existing.id, result);
    res.json({ ...result, checkedAt: Date.now() });
  });

  app.put("/api/settings/mailboxes/:id", (req, res) => {
    const existing = MB.get(db, Number(req.params.id));
    if (!existing) return res.status(404).json({ error: "Postfach nicht gefunden" });
    const v = MB.validateMailbox(db, req.body, existing);
    if (v.error) return res.status(400).json({ error: v.error });
    MB.update(db, existing.id, v.value);
    res.json({ ok: true, ...mailboxesPayload() });
  });

  app.delete("/api/settings/mailboxes/:id", (req, res) => {
    const existing = MB.get(db, Number(req.params.id));
    if (!existing) return res.status(404).json({ error: "Postfach nicht gefunden" });
    const r = MB.remove(db, existing.id);
    if (r.error) return res.status(409).json({ error: r.error, ticketCount: r.used });
    res.json({ ok: true, ...mailboxesPayload() });
  });

  app.post("/api/settings/mail-rules", (req, res) => {
    const v = MB.validateRule(db, req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const made = MB.createRule(db, v.value);
    if (made.error) return res.status(400).json({ error: made.error });
    res.status(201).json({ id: made.id, ...mailboxesPayload() });
  });

  // Neue Reihenfolge: { ids: [Regel-IDs in der gewünschten Reihenfolge] }
  app.post("/api/settings/mail-rules/order", (req, res) => {
    const r = MB.reorderRules(db, (req.body || {}).ids);
    if (r.error) return res.status(409).json({ error: r.error });
    res.json({ ok: true, ...mailboxesPayload() });
  });

  // „Regel probieren": was würde mit einer Mail von … mit Betreff … passieren? Ohne etwas anzulegen.
  app.post("/api/settings/mail-rules/try", (req, res) => {
    const b = req.body || {};
    const from = String(b.from || "").trim().toLowerCase();
    if (!MB.isEmail(from)) return res.status(400).json({ error: "Absender: eine gültige E-Mail-Adresse erwartet." });
    const box = b.mailboxId ? MB.get(db, Number(b.mailboxId)) : null;
    if (b.mailboxId && !box) return res.status(404).json({ error: "Postfach nicht gefunden" });
    const route = sanitizeRoute(MB.decideRoute(MB.listRules(db), box, { from, subject: String(b.subject || "").slice(0, 200) }));
    const customer = route.customerId ? db.prepare("SELECT name FROM customers WHERE id = ?").get(route.customerId) : null;
    const team = route.teamId ? db.prepare("SELECT name FROM teams WHERE id = ?").get(route.teamId) : null;
    res.json({
      ruleName: route.ruleName, mailboxName: box ? box.name : null, customerName: customer ? customer.name : null,
      teamName: team ? team.name : null, category: route.category || "Störung", priority: route.priority || "normal",
    });
  });

  app.post("/api/settings/mail-rules/:id/move", (req, res) => {
    const dir = (req.body || {}).direction;
    if (dir !== "up" && dir !== "down") return res.status(400).json({ error: "Richtung: up oder down erwartet." });
    const r = MB.moveRule(db, Number(req.params.id), dir);
    if (r.error) return res.status(404).json({ error: r.error });
    res.json({ ok: true, ...mailboxesPayload() });
  });

  app.put("/api/settings/mail-rules/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT 1 FROM mail_rules WHERE id = ?").get(id)) return res.status(404).json({ error: "Regel nicht gefunden" });
    const v = MB.validateRule(db, req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    MB.updateRule(db, id, v.value);
    res.json({ ok: true, ...mailboxesPayload() });
  });

  app.delete("/api/settings/mail-rules/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT 1 FROM mail_rules WHERE id = ?").get(id)) return res.status(404).json({ error: "Regel nicht gefunden" });
    db.prepare("DELETE FROM mail_rules WHERE id = ?").run(id);
    res.json({ ok: true, ...mailboxesPayload() });
  });

  // --- Customers ------------------------------------------------------------------------------------
  // Schreiben (anlegen/umbenennen/deaktivieren) läuft über sync.* NUR, wenn der Dienst-Schlüssel
  // eingerichtet ist — sonst ist der Abgleich komplett aus ("App läuft wie bisher", siehe Auftrag
  // Kundenstamm-Integration Variante A Punkt 3) und diese Routen bleiben rein lokal wie vor der
  // Anbindung. So bleibt tickets ohne den Kundenstamm-Dienst voll benutzbar (auch alle Tests).
  app.get("/api/customers", async (req, res) => {
    if (CENTRAL_READY) await sync.ensureFresh();
    // Kundenkreis: nur Kunden im Kreis (der Sammelkunde „Unzugeordnet" liegt nie darin).
    const rows = db.prepare(`SELECT * FROM customers WHERE ${req.scope.sql("id")} ORDER BY name COLLATE NOCASE ASC`).all();
    // Die Zähler zählen nur Datensätze sichtbarer Kunden — ein Kunde im Papierkorb steht damit
    // überall auf 0, auch wenn seine Zeilen bis zum endgültigen Löschen noch in der Datei liegen.
    const openCount = db.prepare(`SELECT t.customer_id, COUNT(*) AS n FROM tickets t WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND ${VIS.activeCustomerSql("t.customer_id", req.scope)} GROUP BY t.customer_id`).all();
    const contractCount = db.prepare(`SELECT customer_id, COUNT(*) AS n FROM contracts WHERE active = 1 AND ${VIS.activeCustomerSql("customer_id", req.scope)} GROUP BY customer_id`).all();
    const open = new Map(openCount.map((r) => [r.customer_id, r.n]));
    const contracts = new Map(contractCount.map((r) => [r.customer_id, r.n]));
    res.json({ customers: rows.map((r) => ({ ...customerRow(r), openTickets: open.get(r.id) || 0, activeContracts: contracts.get(r.id) || 0 })) });
  });

  app.get("/api/customers/:id", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Der Kunde selbst bleibt lesbar (der Kunden-Reiter zeigt ihn als „im Papierkorb"), seine
    // Verträge nicht — die gehören zu den ausgeblendeten Datensätzen.
    const today = todayIso();
    const contracts = row.active != null && !row.active
      ? []
      : db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY active DESC, id ASC").all(row.id).map((c) => contractRow(c, today));
    res.json({ ...customerRow(row), contracts });
  });

  app.post("/api/customers", async (req, res) => {
    const v = V.validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (!CENTRAL_READY) {
      try {
        const info = db
          .prepare("INSERT INTO customers (name, contact_name, contact_email, notes, form_enabled, created_at) VALUES (?, ?, ?, ?, 0, ?)")
          .run(v.value.name, v.value.contactName, v.value.contactEmail, v.value.notes, Date.now());
        return res.status(201).json({ id: info.lastInsertRowid });
      } catch (err) {
        if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Kunde mit diesem Namen existiert bereits" });
        throw err;
      }
    }
    try {
      // Der Name geht zuerst zentral an; Ansprechpartner-E-Mail und Notizen sind App-eigene
      // Felder und bleiben lokal (siehe Auftrag, Variante A Punkt 4).
      const row = await sync.create({ name: v.value.name, actor: authUser(req).username });
      if (v.value.contactName || v.value.contactEmail || v.value.notes) {
        db.prepare("UPDATE customers SET contact_name = ?, contact_email = ?, notes = ? WHERE id = ?")
          .run(v.value.contactName, v.value.contactEmail, v.value.notes, row.id);
      }
      res.status(201).json({ id: row.id, centralId: row.central_id, number: row.number });
    } catch (err) {
      if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
      if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
      throw err;
    }
  });

  app.put("/api/customers/:id", async (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (!CENTRAL_READY) {
      try {
        db.prepare("UPDATE customers SET name = ?, contact_name = ?, contact_email = ?, notes = ? WHERE id = ?").run(v.value.name, v.value.contactName, v.value.contactEmail, v.value.notes, row.id);
        if (v.value.csatEnabled !== undefined) db.prepare("UPDATE customers SET csat_enabled = ? WHERE id = ?").run(v.value.csatEnabled ? 1 : 0, row.id);
        return res.json({ ok: true });
      } catch (err) {
        if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Kunde mit diesem Namen existiert bereits" });
        throw err;
      }
    }
    try {
      // Namensänderung geht über sync.rename() (zuerst zentral); die App-eigenen Felder direkt
      // danach lokal — nie den central-gelieferten Namen mit einer zweiten Anweisung überschreiben.
      if (v.value.name !== row.name) await sync.rename(row.id, v.value.name, authUser(req).username);
      db.prepare("UPDATE customers SET contact_name = ?, contact_email = ?, notes = ? WHERE id = ?").run(v.value.contactName, v.value.contactEmail, v.value.notes, row.id);
      if (v.value.csatEnabled !== undefined) db.prepare("UPDATE customers SET csat_enabled = ? WHERE id = ?").run(v.value.csatEnabled ? 1 : 0, row.id);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
      // Beschränkte erfahren nicht, welcher (womöglich fremde) Kunde den Namen schon trägt (Review Welle 1).
      if (err.status === 409) return res.status(409).json(req.scope && !req.scope.all ? { error: "Name ist bereits vergeben" } : { error: err.message, existing: err.existing });
      throw err;
    }
  });

  app.delete("/api/customers/:id", async (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const tickets = db.prepare("SELECT COUNT(*) AS n FROM tickets /* mit Papierkorb: auch gelöschte Tickets hängen am Kunden (RESTRICT) */ WHERE customer_id = ?").get(row.id).n;
    if (tickets > 0) return res.status(409).json({ error: `Kunde hat ${tickets} Ticket(s) (auch im Papierkorb) und kann nicht gelöscht werden` });
    if (!CENTRAL_READY) {
      db.prepare("DELETE FROM customers WHERE id = ?").run(row.id);
      return res.json({ ok: true });
    }
    try {
      // Deaktivieren statt Löschen (Soft-Delete im Kundenstamm): die Zeile bleibt mit ihren
      // Verträgen erhalten, nur active = 0 — Auswahlfelder blenden sie aus.
      await sync.remove(row.id, authUser(req).username);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
  });

  // Formular-Token: enable (erzeugt, falls keins da), disable, rotate (neues Token, alter Link tot).
  app.post("/api/customers/:id/form-token", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const action = String((req.body || {}).action || "");
    if (!["enable", "disable", "rotate"].includes(action)) return res.status(400).json({ error: "action muss enable, disable oder rotate sein" });
    if (action === "disable") {
      db.prepare("UPDATE customers SET form_enabled = 0 WHERE id = ?").run(row.id);
    } else {
      const token = action === "rotate" || !row.form_token ? crypto.randomBytes(24).toString("base64url") : row.form_token;
      db.prepare("UPDATE customers SET form_token = ?, form_enabled = 1 WHERE id = ?").run(token, row.id);
    }
    res.json(customerRow(q.customer.get(row.id)));
  });

  // --- Contracts ------------------------------------------------------------------------------------
  app.get("/api/contracts", (req, res) => {
    const today = todayIso();
    let rows = db.prepare(`SELECT * FROM contracts WHERE ${VIS.activeCustomerSql("customer_id", req.scope)} ORDER BY customer_id ASC, active DESC, id ASC`).all();
    if (req.query.customerId) {
      req.scope.require(Number(req.query.customerId) || null); // Kundenfilter gegen den Kundenkreis
      rows = rows.filter((r) => String(r.customer_id) === String(req.query.customerId));
    }
    res.json({ contracts: rows.map((c) => contractRow(c, today)) });
  });

  app.get("/api/contracts/:id", (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    res.json(contractRow(row, todayIso()));
  });

  // Vorgabe-Zeitart eines Vertrags: muss es geben. Eine deaktivierte darf stehen bleiben, wenn sie
  // schon vorher dort stand (sonst ließe sich der Vertrag nach dem Deaktivieren nicht mehr ändern).
  function checkContractActivityType(code, previous) {
    if (!code) return null;
    const type = AT.get(db, code);
    if (!type) return `Unbekannte Zeitart „${code}“`;
    if (!type.active && code !== previous) return `Zeitart „${code}“ ist deaktiviert`;
    return null;
  }

  // Gemeinsamer Insert für POST /api/contracts und die interne Anlage (Kunden-Starter).
  function insertContract(c, unitValue) {
    return db
      .prepare(
        `INSERT INTO contracts (customer_id, name, kind, hours_included, period, period_start, renews_at, hourly_rate, sla_response_hours, sla_resolve_hours, active, notes, default_activity_type, created_at,
           hourly_rate_cents, period_fee_cents, overage_rate_cents, tax_rate_bp, billing_article, quota_carryover, sla_pause_waiting, sla_calendar, sla_24x7_priorities, unit_pricing)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(c.customerId, c.name, c.kind, c.hoursIncluded, c.period, c.periodStart, c.renewsAt, c.hourlyRate, c.slaResponseHours ? JSON.stringify(c.slaResponseHours) : null, c.slaResolveHours ? JSON.stringify(c.slaResolveHours) : null, c.active, c.notes, c.defaultActivityType, Date.now(),
        c.hourlyRateCents, c.periodFeeCents, c.overageRateCents, c.taxRateBp, c.billingArticle, c.quotaCarryover, c.slaPauseWaiting,
        c.slaCalendar, c.sla24x7Priorities ? JSON.stringify(c.sla24x7Priorities) : null, unitValue ? JSON.stringify(unitValue) : null);
  }

  app.post("/api/contracts", (req, res) => {
    if (!authUser(req).can("preise.sehen") && req.body) req.body = { ...req.body, ...NO_PRICES };
    const v = V.validateContract(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    // Durchklick 2026-12-08: ein neuer Vertrag, der vor seinem Beginn abläuft, stand zugleich als aktiv und abgelaufen in der Liste.
    if (v.value.renewsAt && v.value.periodStart && v.value.renewsAt < v.value.periodStart) return res.status(400).json({ error: "Das Ablaufdatum liegt vor dem Periodenbeginn." });
    req.scope.require(v.value.customerId); // Kunde im Rumpf: fremd = unbekannt
    if (!q.customer.get(v.value.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, v.value.customerId, res, req.scope)) return undefined;
    const c = v.value;
    const typeErr = checkContractActivityType(c.defaultActivityType, null);
    if (typeErr) return res.status(400).json({ error: typeErr });
    const unit = UP.validate(req.body.unitPricing);
    if (unit.error) return res.status(400).json({ error: unit.error });
    const info = insertContract(c, unit.value);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put("/api/contracts/:id", (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Ein Client, der das Feld noch nicht kennt, soll die Vorgabe nicht versehentlich löschen.
    const body = { ...req.body, customerId: row.customer_id };
    if (body.defaultActivityType === undefined) body.defaultActivityType = row.default_activity_type;
    // Ohne „Preise sehen" bleiben alle Beträge, wie sie sind (die Oberfläche kennt sie nicht).
    if (!authUser(req).can("preise.sehen")) {
      const m = PRICING.money(row);
      Object.assign(body, { hourlyRate: undefined, hourlyRateCents: m.hourlyRateCents, periodFeeCents: m.periodFeeCents, overageRateCents: m.overageRateCents, unitPricing: undefined });
    }
    // Pauschalen je Gerät/Benutzer: ohne Angabe (ältere Oberfläche, ohne „Preise sehen") bleibt die gespeicherte.
    if (body.unitPricing === undefined) body.unitPricing = UP.configOf(row);
    // Ein Client, der die neuen Felder noch nicht kennt, soll sie nicht versehentlich leeren.
    if (body.periodFeeCents === undefined) body.periodFeeCents = row.period_fee_cents;
    if (body.overageRateCents === undefined) body.overageRateCents = row.overage_rate_cents;
    if (body.taxRateBp === undefined) body.taxRateBp = row.tax_rate_bp;
    if (body.billingArticle === undefined) body.billingArticle = row.billing_article;
    if (body.quotaCarryover === undefined) body.quotaCarryover = !!row.quota_carryover;
    if (body.slaPauseWaiting === undefined) body.slaPauseWaiting = !!row.sla_pause_waiting;
    // Ein Client, der den Kalender nicht kennt (Assistent, ältere Oberfläche), stellt ihn nicht um.
    if (body.slaCalendar === undefined) body.slaCalendar = row.sla_calendar;
    if (body.sla24x7Priorities === undefined) body.sla24x7Priorities = parseHours(row.sla_24x7_priorities);
    const v = V.validateContract(body);
    if (v.error) return res.status(400).json({ error: v.error });
    const c = v.value;
    const typeErr = checkContractActivityType(c.defaultActivityType, row.default_activity_type);
    if (typeErr) return res.status(400).json({ error: typeErr });
    const unit = UP.validate(body.unitPricing);
    if (unit.error) return res.status(400).json({ error: unit.error });
    // Periode und Periodenbeginn bestimmen, welche Pauschale/Mehrstunden zu welcher Periode gehören.
    // Sind dafür schon Positionen festgeschrieben, würde eine Änderung die Fenster verschieben und
    // eine zweite Pauschale erzeugen (Review 2026-09-26) — dann gesperrt.
    if ((c.period !== row.period || c.periodStart !== row.period_start) && BILLING.contractHasBilledPeriods(db, row.id)) {
      return res.status(409).json({ error: "Periode und Periodenbeginn sind gesperrt: für diesen Vertrag sind schon Pauschalen oder Mehrstunden abgerechnet. Für ein neues Modell einen neuen Vertrag anlegen." });
    }
    db.prepare(
      `UPDATE contracts SET name = ?, kind = ?, hours_included = ?, period = ?, period_start = ?, renews_at = ?, hourly_rate = ?, sla_response_hours = ?, sla_resolve_hours = ?, active = ?, notes = ?, default_activity_type = ?,
         hourly_rate_cents = ?, period_fee_cents = ?, overage_rate_cents = ?, tax_rate_bp = ?, billing_article = ?, quota_carryover = ?, sla_pause_waiting = ?, sla_calendar = ?, sla_24x7_priorities = ?, unit_pricing = ? WHERE id = ?`
    ).run(c.name, c.kind, c.hoursIncluded, c.period, c.periodStart, c.renewsAt, c.hourlyRate, c.slaResponseHours ? JSON.stringify(c.slaResponseHours) : null, c.slaResolveHours ? JSON.stringify(c.slaResolveHours) : null, c.active, c.notes, c.defaultActivityType,
      c.hourlyRateCents, c.periodFeeCents, c.overageRateCents, c.taxRateBp, c.billingArticle, c.quotaCarryover, c.slaPauseWaiting,
      c.slaCalendar, c.sla24x7Priorities ? JSON.stringify(c.sla24x7Priorities) : null, unit.value ? JSON.stringify(unit.value) : null, row.id);
    res.json({ ok: true });
  });

  app.delete("/api/contracts/:id", (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Abgerechnete Positionen hängen am Vertrag (Kontingent, Nachweis, Lauf): Löschen würde ihre
    // Vertragszuordnung leeren. Stattdessen archivieren (auf „inaktiv" setzen).
    if (BILLING.contractHasBilledItems(db, row.id)) {
      return res.status(409).json({ error: "Dieser Vertrag hat abgerechnete Positionen und lässt sich nicht löschen — bitte stattdessen auf „inaktiv“ setzen (archivieren)." });
    }
    db.prepare("DELETE FROM contracts WHERE id = ?").run(row.id);
    // Offene (noch nicht festgeschriebene) Zählungen gehen mit; festgeschriebene gibt es ohne
    // abgerechnete Positionen nicht, und sie wären per Trigger ohnehin gesperrt.
    db.prepare("DELETE FROM device_counts WHERE contract_id = ? AND billing_run_id IS NULL").run(row.id);
    res.json({ ok: true });
  });

  // Pauschalen je Gerät/Benutzer: aktuelle Zählung des Vertrags mit Zählliste und voraussichtlichem
  // Monatsbetrag (Beträge ohne „Preise sehen" ausgeblendet). POST zählt den laufenden Monat neu —
  // nur solange die Zählung nicht festgeschrieben ist (lib/unit-pricing.js).
  app.get("/api/contracts/:id/unit-count", (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const overview = UP.currentOverview(db, row, todayIso());
    if (!overview) return res.status(404).json({ error: "Dieser Vertrag hat keine Pauschalen je Gerät/Benutzer" });
    const list = overview.count ? UP.countRow(db.prepare("SELECT * FROM device_counts WHERE id = ?").get(overview.count.id), { withList: true }).list : [];
    res.json({ contractId: row.id, contractName: row.name, ...overview, list });
  });

  app.post("/api/contracts/:id/unit-count", async (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    if (!UP.configOf(row)) return res.status(404).json({ error: "Dieser Vertrag hat keine Pauschalen je Gerät/Benutzer" });
    const today = todayIso();
    const r = await UP.ensureCounts(db, {
      customerId: row.customer_id, from: UP.monthStartOf(today), to: today, fetchCounts: fetchUnitCounts,
      isDemo: BILLING.isDemoCustomer(db, row.customer_id), actor: authUser(req).username, force: true, onlyContractId: row.id,
    });
    if (!r.taken && r.failed) return res.status(503).json({ error: `Zählung aus ${appName("doku")} nicht möglich (${r.failed}). Ist der Kunde in ${appName("doku")} angelegt und ${appName("doku")} erreichbar?` });
    const overview = UP.currentOverview(db, q.contract.get(row.id), today);
    const list = overview.count ? UP.countRow(db.prepare("SELECT * FROM device_counts WHERE id = ?").get(overview.count.id), { withList: true }).list : [];
    res.json({ contractId: row.id, contractName: row.name, ...overview, list });
  });

  // --- Tickets --------------------------------------------------------------------------------------
  // Status nach Arbeitsablauf statt alphabetisch; Titel, Kunde, Bearbeiter und Gruppe ohne
  // Groß-/Kleinschreibung. Leere Bearbeiter/Gruppen stehen bei aufsteigender Sortierung vorn.
  const SORTABLE = {
    updated: "t.updated_at", created: "t.created_at", number: "t.number", priority: "prio_rank",
    status: "CASE t.status WHEN 'neu' THEN 1 WHEN 'offen' THEN 2 WHEN 'wartet_kunde' THEN 3 WHEN 'geloest' THEN 4 ELSE 5 END",
    customer: "c.name COLLATE NOCASE", due: "t.sla_resolve_due_at", title: "t.title COLLATE NOCASE",
    assignee: "COALESCE(t.assignee, '') COLLATE NOCASE", team: "COALESCE(tm.name, '') COLLATE NOCASE",
  };

  app.get("/api/tickets", (req, res) => {
    // Jede Bedingung trägt ihre Dimension: die Zähler der Status- und der Zuständigkeitsleiste
    // (facets=1) rechnen mit allen Filtern AUSSER der eigenen Dimension — sonst zeigte jede
    // nicht gewählte Schaltfläche 0.
    const conds = [];
    const cond = (dim, sql, ...values) => conds.push({ dim, sql, values });
    // Ohne „Alle Tickets sehen" nur die eigenen (lib/permissions.js) — gilt auch für die Zähler.
    const vis = PERMISSIONS.visibilityCondition(req, authUser(req).username);
    if (vis) cond("sichtbarkeit", vis.sql, ...vis.values);
    const f = req.query;
    if (f.status) {
      const list = String(f.status).split(",").filter((s) => V.STATUSES.includes(s));
      if (list.length) cond("status", `t.status IN (${list.map(() => "?").join(",")})`, ...list);
    } else if (f.open === "1") {
      cond("status", "t.status NOT IN ('geloest','geschlossen')");
    }
    if (f.customerId) { req.scope.require(Number(f.customerId) || null); cond("customer", "t.customer_id = ?", Number(f.customerId) || 0); }
    // Zuständigkeit als Mehrfachauswahl (wie die Token im Altsystem): Personen, Gruppen und
    // „nicht zugewiesen" verbinden sich per ODER zu EINER Bedingung.
    const listOf = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 50);
    const respParts = [];
    const respValues = [];
    const users = listOf(f.assignee);
    if (users.length) { respParts.push(`t.assignee IN (${users.map(() => "?").join(",")})`); respValues.push(...users); }
    const teamIds = listOf(f.teamId).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (teamIds.length) { respParts.push(`t.team_id IN (${teamIds.map(() => "?").join(",")})`); respValues.push(...teamIds); }
    if (f.unassigned === "1") respParts.push("((t.assignee IS NULL OR t.assignee = '') AND t.team_id IS NULL)");
    if (respParts.length) cond("resp", `(${respParts.join(" OR ")})`, ...respValues);
    if (f.priority && V.PRIORITIES.includes(f.priority)) cond("other", "t.priority = ?", f.priority);
    if (f.category) cond("other", "t.category = ?", String(f.category).slice(0, V.LIMITS.category));
    if (f.tagId) cond("other", "EXISTS (SELECT 1 FROM ticket_tags tt WHERE tt.ticket_id = t.id AND tt.tag_id = ?)", Number(f.tagId) || 0);
    if (f.contractId) cond("other", "t.contract_id = ?", Number(f.contractId) || 0);
    if (f.source && V.SOURCES.includes(f.source)) cond("other", "t.source = ?", f.source);
    // Zeitraum der Anlage, als Tag (YYYY-MM-DD) — „von" ab 00:00, „bis" einschließlich 23:59:59.
    const dayStart = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? new Date(`${iso}T00:00:00`).getTime() : null);
    if (dayStart(f.from) != null) cond("other", "t.created_at >= ?", dayStart(f.from));
    if (dayStart(f.to) != null) cond("other", "t.created_at < ?", dayStart(f.to) + 24 * 3600 * 1000);
    // --- Gespeicherte Ansichten -------------------------------------------------------------------
    // Diese vier Filter gibt es, weil die Oberfläche sie als Chip-Reihe anbietet und jede Ansicht
    // seitenweise blättern muss — nachträglich im Browser zu filtern würde die Seitenzahlen brechen.
    const nowMs = Date.now();
    // „Nicht zugewiesen" (oben in der Zuständigkeit) = weder Bearbeiter noch Gruppe. Ein Ticket in
    // der Werkstatt-Gruppe liegt in deren Warteschlange und ist damit nicht herrenlos.
    // SLA-Filter: dieselbe Klassifizierung wie die Zahl „SLA gerissen“ an der Seitenleiste und im Dashboard
    // (lib/sla.js ticketSla, `worst`) — nicht eine zweite Rechnung in SQL. Das ist mit Absicht so: eine SQL-Nachbildung
    // kannte weder die SLA-Pause (Zustand „pausiert“, Bewertung zum Pausenbeginn) noch die Geschäftszeit noch eine
    // verspätete erste Antwort, und Zahl und Liste wichen dann voneinander ab. „verletzt“ = worst verletzt,
    // „bald_faellig“ = worst bald fällig, „gefahr“ = eins von beiden (eingebaute Ansicht „SLA in Gefahr“); nur OFFENE
    // Tickets, nur was die Person sehen darf und ohne Kunden im Papierkorb. Die Treffer gehen als Kennungen (Zahlen aus
    // der eigenen Datenbank) in die Bedingung, damit Seiten, Status- und Zuständigkeitszähler wie bei jedem Filter stimmen.
    if (["verletzt", "bald_faellig", "gefahr"].includes(f.sla)) {
      const wanted = f.sla === "gefahr" ? ["verletzt", "bald_faellig"] : [f.sla];
      const where = ["t.status NOT IN ('geloest','geschlossen')", VIS.activeCustomerSql("t.customer_id", req.scope)];
      const slaValues = [];
      if (vis) { where.push(vis.sql); slaValues.push(...vis.values); }
      const calendar = settings.slaCalendar(db);
      const hits = db.prepare(
        `SELECT t.id, t.created_at, t.resolved_at, t.closed_at, t.first_response_at, t.sla_response_due_at, t.sla_resolve_due_at,
                t.sla_paused_at, t.sla_paused_ms, t.sla_base_at, t.sla_base_paused_ms, t.sla_calendar
           FROM tickets t WHERE t.deleted_at IS NULL AND ${where.join(" AND ")}`
      ).all(...slaValues).filter((r) => wanted.includes(ticketSla(r, nowMs, calendar).worst)).map((r) => Number(r.id));
      cond("other", hits.length ? `t.id IN (${hits.join(",")})` : "0 = 1");
    }
    // „Seit N Tagen unverändert" im aktuellen Status: gemessen am letzten Statuswechsel im Verlauf
    // (ticket_events kind 'status'), ersatzweise an der Anlage. updated_at taugt dafür nicht — jede
    // interne Notiz und jede Zeitbuchung schiebt es nach vorn, obwohl der Kunde weiter schweigt.
    const staleDays = Number(f.staleDays);
    if (Number.isInteger(staleDays) && staleDays >= 1 && staleDays <= 365) {
      cond("other", "COALESCE((SELECT MAX(e.created_at) FROM ticket_events e WHERE e.ticket_id = t.id AND e.kind = 'status'), t.created_at) <= ?",
        nowMs - staleDays * 24 * 3600 * 1000);
    }
    if (f.dueToday === "1") {
      const bounds = CONSOLE.dayBounds(nowMs);
      cond("other", "t.due_at IS NOT NULL AND t.due_at BETWEEN ? AND ?", bounds.start, bounds.end);
    }
    // „Gelöst, aber nicht abgerechnet": gelöst und mit abrechenbarer Zeit, die noch in keinem
    // festgeschriebenen Abrechnungslauf steht (time_entries.billing_run_id, Tiefe-Audit A3 Paket 1).
    // Nach dem Monatsabschluss wird die Liste damit wirklich leer.
    if (f.unbilled === "1") {
      cond("other", "t.status = 'geloest' AND EXISTS (SELECT 1 FROM time_entries te WHERE te.ticket_id = t.id AND te.billable = 1 AND te.billing_run_id IS NULL)");
    }
    // Tickets mit einer Tätigkeit an einem Tag, optional von einem Mitarbeiter — Ziel der Kachel
    // „Heute erfasst" in der Übersicht. `timeAuthor=me` steht für den Angemeldeten.
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(f.timeDay || ""))) {
      const author = f.timeAuthor === "me" ? authUser(req).username : f.timeAuthor ? String(f.timeAuthor).slice(0, V.LIMITS.username) : null;
      cond("other", `EXISTS (SELECT 1 FROM time_entries te WHERE te.ticket_id = t.id AND te.worked_on = ?${author ? " AND te.author = ?" : ""})`,
        ...(author ? [String(f.timeDay), author] : [String(f.timeDay)]));
    }
    if (f.q) {
      const like = `%${String(f.q).slice(0, 100)}%`;
      const numeric = String(f.q).replace(/^t-?/i, "");
      cond("other", "(t.title LIKE ? OR t.description LIKE ? OR t.reporter_name LIKE ? OR CAST(t.number AS TEXT) = ?)", like, like, like, numeric);
    }
    // Papierkorb: Tickets eines gelöschten Kunden sind aus jeder Liste raus (lib/visibility.js).
    // Papierkorb-Bedingung steht immer drin — damit hat jede Abfrage unten ein WHERE.
    cond("trash", VIS.activeCustomerSql("t.customer_id", req.scope));
    const sortCol = Object.hasOwn(SORTABLE, f.sort) ? SORTABLE[f.sort] : SORTABLE.updated;
    const dir = f.dir === "asc" ? "ASC" : "DESC";
    const page = Math.max(1, Number(f.page) || 1);
    const fromSql = (skipDim) => {
      const used = conds.filter((c) => c.dim !== skipDim);
      return {
        sql: `FROM tickets t JOIN customers c ON c.id = t.customer_id LEFT JOIN teams tm ON tm.id = t.team_id
         WHERE ${["t.deleted_at IS NULL", ...used.map((c) => c.sql)].join(" AND ")}`,
        params: used.flatMap((c) => c.values),
      };
    };
    const base = fromSql(null);
    const total = db.prepare(`SELECT COUNT(*) AS n ${base.sql}`).get(...base.params).n;
    const rows = db
      .prepare(
        `SELECT t.*, c.name AS customer_name, tm.name AS team_name,
           CASE t.priority WHEN 'kritisch' THEN 4 WHEN 'hoch' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END AS prio_rank
         ${base.sql} ORDER BY ${sortCol} ${dir}, t.id DESC LIMIT ? OFFSET ?`
      )
      .all(...base.params, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const now = Date.now();
    const names = userDisplayNames();
    // Tags in EINER Abfrage für alle Zeilen der Seite statt einer je Ticket.
    const tagMap = tagsForTickets(rows.map((r) => r.id));
    // Erfasste Minuten nur für die Zeilen dieser Seite, in EINER Abfrage (nicht je Treffer vor LIMIT).
    const minutes = new Map();
    if (rows.length) {
      for (const m of db.prepare(`SELECT ticket_id AS id, SUM(minutes) AS n FROM time_entries WHERE ticket_id IN (${rows.map(() => "?").join(",")}) GROUP BY ticket_id`).all(...rows.map((r) => r.id))) minutes.set(m.id, m.n);
    }
    for (const r of rows) r.total_minutes = minutes.get(r.id) || 0;
    // Planung: nächster geplanter Termin je Zeile (nur hier in der Liste, nicht in ticketRow).
    const nextAppt = APPT.nextForTickets(db, rows.map((r) => r.id), now, names);
    const out = {
      tickets: rows.map((r) => {
        const next = nextAppt.get(r.id);
        return { ...ticketRow(r, now, names), tags: tagMap.get(r.id) || [], ...(next ? { nextAppointmentAt: next.at, nextAppointmentWho: next.who } : {}) };
      }),
      total, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    };
    // Zähler für die Leisten der Ticketliste: je Status (ohne Statusfilter) und je Zuständigkeit
    // (ohne Zuständigkeitsfilter). Nur auf Anfrage — die übrigen Aufrufer brauchen sie nicht.
    if (f.facets === "1") {
      const st = fromSql("status");
      const status = Object.fromEntries(V.STATUSES.map((k) => [k, 0]));
      for (const r of db.prepare(`SELECT t.status AS k, COUNT(*) AS n ${st.sql} GROUP BY t.status`).all(...st.params)) status[r.k] = r.n;
      const rp = fromSql("resp");
      const assignees = {};
      for (const r of db.prepare(`SELECT t.assignee AS k, COUNT(*) AS n ${rp.sql} AND t.assignee IS NOT NULL AND t.assignee <> '' GROUP BY t.assignee`).all(...rp.params)) assignees[r.k] = r.n;
      const teams = {};
      for (const r of db.prepare(`SELECT t.team_id AS k, COUNT(*) AS n ${rp.sql} AND t.team_id IS NOT NULL GROUP BY t.team_id`).all(...rp.params)) teams[r.k] = r.n;
      const all = db.prepare(`SELECT COUNT(*) AS n ${rp.sql}`).get(...rp.params).n;
      const unassigned = db.prepare(`SELECT COUNT(*) AS n ${rp.sql} AND (t.assignee IS NULL OR t.assignee = '') AND t.team_id IS NULL`).get(...rp.params).n;
      out.facets = { status, statusAll: Object.values(status).reduce((a, b) => a + b, 0), assignees, teams, all, unassigned };
    }
    res.json(out);
  });

  // Anlegen. Zwei Zusätze der Übersicht-Runde (Spec 2.5):
  //   deviceRef — Gerät aus doku gleich beim Anlegen (sonst wie bisher per PUT …/device);
  //   activity  — „Schon erledigt — Tätigkeit gleich erfassen": Ticket, Tätigkeit und Status
  //               „Gelöst" in EINER Transaktion. Beides wird vorher vollständig geprüft; scheitert
  //               eine Prüfung, entsteht gar nichts (kein halbes Ticket ohne Tätigkeit).
  app.post("/api/tickets", async (req, res) => {
    const body = req.body || {};
    const v = V.validateTicket(body);
    if (v.error) return res.status(400).json({ error: v.error });
    // Kundenkreis: Kunde im Rumpf muss im Kreis liegen (ohne Kunde = außerhalb), sonst 404.
    req.scope.require(v.value.customerId ?? null);
    const u = authUser(req);
    let deviceRef = null;
    if (body.deviceRef != null && body.deviceRef !== "") {
      const d = dokuDevices.sanitizeRef(body.deviceRef);
      if (d.error) return res.status(400).json({ error: d.error });
      deviceRef = d.value;
      // Wie PUT …/device: ein Gerät eines anderen Kunden hängt nicht an diesem Ticket (Review Welle 1).
      const ticketCentralId = v.value.customerId ? (q.customer.get(v.value.customerId) || {}).central_id || null : null;
      if (deviceRef.customerCentralId && ticketCentralId && deviceRef.customerCentralId !== ticketCentralId) {
        return res.status(400).json({ error: "Das Gerät gehört zu einem anderen Kunden als das Ticket." });
      }
    }
    let activity = null;
    if (body.activity != null && body.activity !== false) {
      const a = V.validateTimeEntry(body.activity);
      if (a.error) return res.status(400).json({ error: `Tätigkeit: ${a.error}` });
      activity = a.value;
      // Die Zeitart braucht den Vertrag des künftigen Tickets; der steht erst nach resolveContract
      // fest. Deshalb hier nur prüfen, ob eine ausdrücklich gewählte Zeitart taugt — die Vorgabe
      // (Vertrag → zuletzt → AZ0) bestimmt resolveActivity() gleich in der Transaktion.
      if (activity.activityType) {
        const type = AT.get(db, activity.activityType);
        if (!type) return res.status(400).json({ error: `Tätigkeit: Unbekannte Zeitart „${activity.activityType}“` });
        if (!type.active) return res.status(400).json({ error: `Tätigkeit: Zeitart „${activity.activityType}“ ist deaktiviert` });
      }
      if (activity.author && activity.author !== u.username && !db.prepare("SELECT 1 FROM users_seen WHERE username = ?").get(activity.author)) {
        return res.status(400).json({ error: `Tätigkeit: Unbekannter Mitarbeiter „${activity.author}“` });
      }
    }
    const now = Date.now();
    let result;
    let resolvedNow = false;
    try {
      db.transaction(() => {
        result = createTicket({ value: v.value, source: "intern", actor: u.username, now });
        if (result.error) return;
        const id = result.ticket.id;
        if (deviceRef) {
          db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify(deviceRef), id);
          addEvent(id, u.username, "device", { name: deviceRef.name }, now);
        }
        if (activity) {
          const ticket = q.ticket.get(id);
          const r = resolveActivity(activity, { ticket, actor: u.username });
          // Wirft, damit die Transaktion samt Ticket zurückrollt (siehe Kommentar oben).
          if (r.error) throw Object.assign(new Error(r.error), { activityError: true });
          // D3: bringt die Vorlage Pflicht-Aufgaben mit, ist das Ticket nicht „sofort erledigt“.
          const openTasks = openRequiredTasks(ticket);
          if (openTasks > 0) throw Object.assign(new Error(tasksOpenMessage(openTasks)), { tasksOpen: openTasks });
          insertActivity(ticket, r.value, { actor: u.username, now });
          // Derselbe Weg wie ein Statuswechsel per PATCH: setStatus schreibt Verlauf und Ereignis,
          // afterTicketChange (nach dem Commit) Gelöst-Mail und Beobachter-Benachrichtigung.
          resolvedNow = setStatus(q.ticket.get(id), "geloest", u.username, now).resolvedNow;
        }
        result.ticket = q.ticket.get(id);
      })();
    } catch (err) {
      if (err.activityError) return res.status(400).json({ error: `Tätigkeit: ${err.message}` });
      if (err.tasksOpen) return res.status(409).json({ error: err.message, code: "tasks_open", openTasks: err.tasksOpen });
      throw err;
    }
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ id: result.ticket.id, number: result.ticket.number, label: ticketLabel(result.ticket.number), status: result.ticket.status });
    announceNewTicket(result.ticket.id, u.username);
    if (resolvedNow) afterTicketChangeInBackground(result.ticket, { resolvedNow, notices: [statusNotice("geloest")], actor: u.username, now });
  });

  app.get("/api/tickets/:id", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const now = Date.now();
    const names = userDisplayNames();
    const t = ticketRow(row, now, names);
    // Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich"): der Schalter "Im Kundenportal
    // sichtbar" in der Akte zeigt sich nur, wenn der Kunde das Portal überhaupt hat -- reine
    // Anzeigeentscheidung (Live-Abfrage, kein Zwischenspeicher, siehe lib/customer-portal-status.js).
    t.portalVisible = !!row.portal_visible;
    t.portalHidden = !!row.portal_hidden;
    t.portalMode = row.portal_hidden ? "verborgen" : row.portal_visible ? "freigegeben" : "automatisch";
    const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
    const u = authUser(req);
    t.contract = contract ? contractRow(contract, todayIso()) : null;
    t.slaHours = slaHoursFor(contract, row.priority, slaDefaults());
    const attachments = attachmentsFor(row.id, names);
    const byComment = new Map();
    for (const a of attachments) {
      if (!a.commentId) continue;
      if (!byComment.has(a.commentId)) byComment.set(a.commentId, []);
      byComment.get(a.commentId).push(a);
    }
    // origin (Migration 17): die Mitarbeiter-Oberfläche kennzeichnet einen Portal-Kommentar damit
    // mit dem WORT „über Kundenportal" (Befund 8) -- nicht nur über eine Farbe.
    t.comments = db.prepare("SELECT id, author, origin, body, body_folded AS bodyFolded, body_full IS NOT NULL AS hasFull, internal, created_at AS createdAt FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC, id ASC").all(row.id)
      .map((c) => ({ ...c, hasFull: !!c.hasFull, internal: !!c.internal, fromCustomer: !c.internal && isCustomerComment(c, names), authorName: names.get(c.author) || c.author, attachments: byComment.get(c.id) || [] }));
    // TK-01 (Design-Welle 5): steht als letzte öffentliche Nachricht eine des Kunden da, zeigt der Kopf der Akte
    // „! Neue Antwort vom Kunden“, bis das Team öffentlich antwortet.
    const lastPublic = [...t.comments].reverse().find((c) => !c.internal);
    t.customerReplyAt = lastPublic && lastPublic.fromCustomer ? lastPublic.createdAt : null;
    t.tags = tagsForTickets([row.id]).get(row.id) || [];
    t.checklist = checklistFor(row.id, names);
    t.checklistDone = t.checklist.filter((i) => i.done).length;
    t.requireChecklistBeforeClose = !!row.require_checklist_before_close;
    t.attachments = attachments.filter((a) => !a.commentId);
    t.watching = N.isWatching(db, row.id, u.username);
    t.watcherCount = N.watchers(db, row.id).length;
    t.mailThread = db.prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE ticket_id = ?").get(row.id).n;
    // Beim Eingang abgetrennter Zitat-/Signaturteil (einklappbar); das Original liegt in description_full.
    t.descriptionFolded = row.description_folded || null;
    const inbox = row.mailbox_id ? MB.get(db, row.mailbox_id) : null;
    t.mailboxId = inbox ? inbox.id : null;
    t.mailboxName = inbox ? inbox.name : null;
    t.links = linksFor(row.id, req.scope);
    t.statusUrl = statusUrl(row);
    // Der Geräte-Baustein braucht die zentrale Kundenkennung; ohne Kundenstamm gibt es keine.
    t.customerCentralId = (q.customer.get(row.customer_id) || {}).central_id || null;
    // Bugfix 2026-09-24, Befund 5: EINE Live-Abfrage liefert sowohl "hat der Kunde das Portal"
    // als auch den Stichtag -- daraus berechnet portalVisibilityState() (lib/portal-link.js) den
    // vollstaendigen Anzeigezustand des Schalters, nicht nur den rohen Merker portal_visible.
    const portalInfo = t.customerCentralId
      ? await PORTAL_STATUS.customerPortalInfo(t.customerCentralId, { baseUrl: CUSTOMERS_URL })
      : { enabled: false, enabledAt: null };
    t.customerPortalEnabled = portalInfo.enabled;
    t.portalVisibility = PORTAL_LINK.portalVisibilityState(row, { portalEnabled: portalInfo.enabled, portalEnabledAt: portalInfo.enabledAt });
    // Ob das Ticket ohne eigene Einstellung schon über den Stichtag sichtbar wäre -- braucht die
    // Oberfläche, um nach einem Wechsel der Einstellung den Zustand ohne Neuladen zu zeigen.
    t.portalAutoVisible = PORTAL_LINK.portalVisibilityState({ ...row, portal_hidden: 0, portal_visible: 0 }, { portalEnabled: portalInfo.enabled, portalEnabledAt: portalInfo.enabledAt }) === "stichtag";
    // Kundenportal Schritt 3: "Ansprechpartner" -- welcher Kontakt dieses Ticket im Portal als
    // "eigenes" sieht (Spec §3), plus die Auswahlliste (aktive Kontakte desselben Kunden) für die
    // Ticketakte. Aus dem Sync-Cache, kein zusätzlicher Netzaufruf je Ticketaufruf.
    t.contactCentralId = row.contact_central_id || null;
    const customerContacts = t.customerCentralId ? sync.listContacts(t.customerCentralId).filter((c) => c && !c.deletedAt) : [];
    // Ein entfernter/anonymisierter Kontakt fehlt im Sync-Cache — die Akte sagt dann „Ehemaliger
    // Kontakt" statt nichts (customers löscht Kontakte nicht mehr hart, Tiefe-Runde 2026-09-26).
    t.contactName = t.contactCentralId ? (customerContacts.find((c) => String(c.id) === String(t.contactCentralId)) || {}).name || "Ehemaliger Kontakt" : null;
    t.contacts = customerContacts.map((c) => ({ id: String(c.id), name: c.name }));
    // 3CX: Rufnummern des Ansprechpartners (für tel:-Links, Click-to-Call im 3CX-Client) und die
    // protokollierten Anrufe samt Tätigkeitsvorschlag.
    const phoneContact = t.contactCentralId ? customerContacts.find((c) => String(c.id) === String(t.contactCentralId)) : null;
    t.contactPhones = phoneContact && (phoneContact.phone || phoneContact.mobile)
      ? { phone: phoneContact.phone || null, mobile: phoneContact.mobile || null, phoneHref: PHONE.telHref(phoneContact.phone), mobileHref: PHONE.telHref(phoneContact.mobile) }
      : null;
    t.calls = app.threecx ? app.threecx.callsForTicket(row.id) : [];
    // "Als Wissensartikel übernehmen" (Mehr-Menü): welcher know-Eintrag schon aus diesem Ticket
    // entstanden ist, falls einer -- steuert, ob das Menü die Aktion oder den fertigen Link zeigt.
    t.knowEntryId = row.know_entry_id || null;
    t.knowEntryUrl = row.know_entry_url || null;
    // Karte „Wissen sichern?" (P8): nach dem Lösen/Schließen mit ausführlicher Lösung, solange kein Eintrag
    // verknüpft ist und niemand „Nicht für dieses Ticket" gewählt hat (lib/know-prompt.js).
    t.knowDismissedAt = row.know_dismissed_at || null;
    t.knowPrompt = knowPrompt.shouldPromptKnow(row, t.comments);
    // Alarm → Ticket: woher das Ticket kam (Quelle, Zustand, Zähler, Link zum Alarm).
    t.alerts = alertIntake.alertsForTicket(row.id);
    // Wiederkehrende Störungen (Paket D2): Problem-Ticket (parent), Einzelfälle (children), Muster (recurrence).
    Object.assign(t, recurrenceApi.ticketExtras(req, row));
    const timer = u.username ? db.prepare("SELECT ticket_id AS ticketId, started_at AS startedAt FROM time_timers WHERE username = ?").get(u.username) : null;
    t.timer = timer ? { ticketId: timer.ticketId, startedAt: timer.startedAt, running: timer.ticketId === row.id } : null;
    // Tätigkeiten (Zeiteinträge) mit Zeitart, dazu die Summen je Zeitart für die Summenzeile und
    // die Vorbelegung des Schnellformulars (Vertragsvorgabe → zuletzt benutzte → AZ0).
    const types = AT.typeMap(db);
    t.timeEntries = db.prepare("SELECT * FROM time_entries WHERE ticket_id = ? ORDER BY worked_on ASC, id ASC").all(row.id)
      .map((e) => activityRow(e, names, types));
    t.totalMinutes = t.timeEntries.reduce((s, e) => s + e.minutes, 0);
    t.billableMinutes = t.timeEntries.filter((e) => e.billable).reduce((s, e) => s + e.minutes, 0);
    t.billedMinutes = t.timeEntries.reduce((s, e) => s + e.billedMinutes, 0);
    // Reisezeit-Kilometer der Summenzeile — nur ausgeben, wenn wirklich welche erfasst sind.
    t.totalKm = Math.round(t.timeEntries.reduce((s, e) => s + (e.km || 0), 0) * 10) / 10;
    t.activitySummary = AT.summarize(t.timeEntries, types);
    t.activityDefault = AT.defaultFor(db, { contract, username: u.username });
    t.appointments = APPT.forTicket(db, row.id, names);
    // Materialien (Karte „Materialien" direkt unter „Tätigkeiten").
    Object.assign(t, ticketMaterials(row.id, names));
    // Einsatzprotokolle (Karte „Protokolle" unter „Materialien"), ohne Unterschriftsbild.
    t.protocols = PROT.forTicket(db, row.id, names);
    t.aiSuggestion = aiSuggestionView(row, req);
    // Projekt (Migration 43): Name und Auswahl nur mit „Projekte sehen“; die Auswahl zeigt die
    // nicht abgeschlossenen Projekte desselben Kunden (plus das aktuelle, auch wenn abgeschlossen).
    if (!req.perms || req.perms.has("projekte.sehen")) {
      const cur = row.project_id ? db.prepare("SELECT id, name, status FROM projects WHERE id = ?").get(row.project_id) : null;
      t.project = cur ? { id: cur.id, name: cur.name, status: cur.status } : null;
      t.projectChoices = db.prepare("SELECT id, name, status FROM projects WHERE customer_id = ? AND (status <> 'abgeschlossen' OR id = ?) ORDER BY name COLLATE NOCASE").all(row.customer_id, row.project_id || 0);
    }
    t.events = db.prepare("SELECT id, actor, kind, payload, created_at AS createdAt FROM ticket_events WHERE ticket_id = ? ORDER BY created_at ASC, id ASC").all(row.id)
      .map((e) => {
        let payload = {};
        try { payload = JSON.parse(e.payload || "{}"); } catch { payload = {}; }
        return { ...e, payload, actorName: e.actor ? names.get(e.actor) || e.actor : null };
      });
    res.json(t);
  });

  app.put("/api/tickets/:id", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTicket({ ...req.body, priority: row.priority });
    if (v.error) return res.status(400).json({ error: v.error });
    const val = v.value;
    req.scope.require(val.customerId); // Kundenwechsel nur in den eigenen Kreis (fremd = unbekannt)
    if (!q.customer.get(val.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, val.customerId, res, req.scope)) return undefined;
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    // Bleibt der Kunde und kommt kein Vertrag mit, bleibt der bisherige Vertrag stehen. Früher lief
    // hier die Automatik („erster aktiver Vertrag") — eine reine Titelkorrektur hängte so ein
    // vertragsloses Ticket samt Zeiten an ein später gebuchtes Stundenpaket.
    const keepContract = val.customerId === row.customer_id && val.contractId == null;
    let contract = null;
    if (keepContract) {
      contract = row.contract_id ? q.contract.get(row.contract_id) || null : null;
    } else {
      const resolved = resolveContract(val.customerId, val.contractId);
      if (resolved.error) return res.status(400).json({ error: resolved.error });
      contract = resolved.contract;
    }
    const now = Date.now();
    const contractId = contract ? contract.id : null;
    // Kunde/Vertrag geändert → SLA neu aus dem (neuen) Vertrag, Anlagezeit bleibt der Bezug. Sonst
    // bleiben die Fristen, wie sie sind.
    const contractChanged = val.customerId !== row.customer_id || contractId !== row.contract_id;
    const u = authUser(req);
    const moved = saveTicketFields(row, val, { contract, contractId, contractChanged, actor: u.username, now, moveEntries: !!(req.body && req.body.moveEntries === true) });
    afterUserChange(row, req, now);
    res.json({ ok: true, moved });
  });

  // Kern von PUT /api/tickets/:id (auch für „KI-Vorschlag übernehmen“): schreibt Kunde, Vertrag, Titel,
  // Beschreibung, Kategorie, Melder und Fälligkeit samt SLA-Folgen und Verlauf.
  function saveTicketFields(row, val, { contract, contractId, contractChanged, actor, now, moveEntries }) {
    return db.transaction(() => {
      // Eine laufende SLA-Pause endet mit dem Vertrags-/Kundenwechsel (Paket 5); gilt die Pause
      // auch am neuen Vertrag und wartet das Ticket weiter, beginnt sie unten neu.
      const pausedMs = contractChanged && row.sla_paused_at ? (row.sla_paused_ms || 0) + endSlaPause(row, actor, now, "Vertragswechsel") : row.sla_paused_ms || 0;
      const due = contractChanged
        ? keepBreaches(row, computeDueDates({ ...slaBaseOf(row, pausedMs), priority: row.priority, contract, defaults: slaDefaults() }), now)
        : { slaResponseDueAt: row.sla_response_due_at, slaResolveDueAt: row.sla_resolve_due_at, slaCalendar: row.sla_calendar || null };
      db.prepare(
        `UPDATE tickets SET customer_id = ?, contract_id = ?, title = ?, description = ?, category = ?, reporter_name = ?, reporter_email = ?, due_at = ?,
           sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ?, updated_at = ? WHERE id = ?`
      ).run(val.customerId, contractId, val.title, val.description, val.category, val.reporterName, val.reporterEmail, val.dueAt, due.slaResponseDueAt, due.slaResolveDueAt, due.slaCalendar, now, row.id);
      if (contractChanged && row.status === "wartet_kunde") startSlaPause({ ...row, contract_id: contractId, sla_paused_at: null }, actor, now);
      // Zeiteinträge und Material tragen Kunde (Zeiten auch den Vertrag) denormalisiert. Sie wurden
      // früher bei jedem Wechsel ALLE umgeschrieben — auch vergangene Perioden, Kontingent und
      // Nachweise änderten sich rückwirkend (Tiefe-Audit A3). Jetzt gilt der neue Kunde/Vertrag nur
      // für NEUE Einträge; bestehende ziehen nur mit, wenn ausdrücklich gewählt (moveEntries), und
      // auch dann nur die noch nicht abgerechneten.
      const out = entryMoveOutcome(row.id, { customerId: val.customerId, contractId, customerChanged: val.customerId !== row.customer_id, contractChanged, move: moveEntries });
      addTicketChangedEvent(row, { ...val, contractId }, { actor: actor, now, moved: out });
      // Ein Projekt gehört einem Kunden: wechselt das Ticket den Kunden, fällt die Zuordnung weg.
      if (row.project_id && val.customerId !== row.customer_id) {
        db.prepare("UPDATE tickets SET project_id = NULL WHERE id = ?").run(row.id);
        addEvent(row.id, actor, "project", { from: (db.prepare("SELECT name FROM projects WHERE id = ?").get(row.project_id) || {}).name || null, to: null, customerChanged: true }, now);
      }
      return out;
    })();
  }

  // Bestehende Zeiten und Material bei einem Kunden-/Vertragswechsel: nur mit ausdrücklicher Wahl,
  // nur offene (nicht abgerechnete). Liefert die Zahlen für Verlauf und Antwort. In der Transaktion
  // des Aufrufers.
  function entryMoveOutcome(ticketId, { customerId, contractId, customerChanged, contractChanged, move }) {
    const open = entryOpenSql();
    const count = (sql) => db.prepare(sql).get(ticketId).n;
    const pending = {
      times: customerChanged || contractChanged ? count(`SELECT COUNT(*) AS n FROM time_entries WHERE ticket_id = ?${open}`) : 0,
      materials: customerChanged ? count(`SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?${open}`) : 0,
    };
    if (!move) return { times: 0, materials: 0, left: pending };
    const times = customerChanged || contractChanged
      ? db.prepare(`UPDATE time_entries SET customer_id = ?, contract_id = ? WHERE ticket_id = ?${open}`).run(customerId, contractId, ticketId).changes
      : 0;
    const materials = customerChanged
      ? db.prepare(`UPDATE ticket_materials SET customer_id = ? WHERE ticket_id = ?${open}`).run(customerId, ticketId).changes
      : 0;
    return { times, materials, left: { times: 0, materials: 0 } };
  }
  // „Offen" = noch keinem festgeschriebenen Abrechnungslauf zugeordnet (ein Storno gibt frei).
  function entryOpenSql() {
    return " AND billing_run_id IS NULL";
  }

  // Verlaufseintrag für PUT /api/tickets/:id (Tiefe-Audit A3: Änderungen an Kunde, Vertrag, Titel,
  // Beschreibung, Melder und Fälligkeit waren nicht nachvollziehbar). Die Beschreibung steht nur als
  // „geändert" drin — ihr Text kann lang sein und steht ohnehin in der Akte.
  function addTicketChangedEvent(before, after, { actor, now, moved }) {
    const changes = {};
    const diff = (key, from, to) => {
      if ((from ?? null) !== (to ?? null)) changes[key] = { from: from ?? null, to: to ?? null };
    };
    if (before.customer_id !== after.customerId) changes.kunde = { from: customerName(before.customer_id), to: customerName(after.customerId) };
    if ((before.contract_id || null) !== (after.contractId || null)) {
      const name = (id) => (id ? (q.contract.get(id) || {}).name || `#${id}` : null);
      changes.vertrag = { from: name(before.contract_id), to: name(after.contractId) };
    }
    diff("titel", before.title, after.title);
    if ((before.description || "") !== (after.description || "")) changes.beschreibung = true;
    diff("kategorie", before.category || null, after.category || null);
    diff("melder", before.reporter_name || null, after.reporterName || null);
    diff("melderMail", before.reporter_email || null, after.reporterEmail || null);
    diff("faellig", before.due_at || null, after.dueAt || null);
    if (!Object.keys(changes).length) return;
    const payload = { felder: changes };
    if (changes.kunde || changes.vertrag) {
      payload.zeitenMitgenommen = moved.times;
      payload.materialMitgenommen = moved.materials;
      payload.zeitenGeblieben = moved.left.times;
      payload.materialGeblieben = moved.left.materials;
    }
    // Kunden-/Vertragswechsel bleiben eigene Einträge (sie tragen die Mitnahme-Zahlen).
    addMergedEvent(before.id, actor, "ticket_changed", payload, now, (prev, next) =>
      next.zeitenMitgenommen !== undefined || prev.zeitenMitgenommen !== undefined || !prev.felder
        ? null
        : { felder: mergeFieldChanges(prev.felder, next.felder) },
    (m) => m.zeitenMitgenommen === undefined && !Object.keys(m.felder || {}).length);
  }

  // Folgen einer Änderung NACH dem Commit, für PATCH und „Schon erledigt" beim Anlegen gleich:
  // Gelöst-Mail an den Melder (nur wenn Versand eingerichtet und Melder-Adresse da — das prüft
  // notify selbst), danach je Änderung eine Benachrichtigung an die Beobachter.
  function statusNotice(status) {
    return { kind: "status", text: `Status geändert auf „${STATUS_WORDS[status] || status}“` };
  }
  // Kundenportal Schritt 3 ("Verzahnung"): eine Vorlagenmail (angelegt/gelöst) verlinkt für einen
  // Ticket-Ansprechpartner mit Portalzugang aufs Portal statt auf den öffentlichen Statuslink /t/
  // -- der Kontakt hat ohnehin schon Zugang, der Statuslink bräuchte er dann nicht mehr. Ohne
  // Ansprechpartner oder ohne Portal beim Kunden bleibt der Statuslink wie bisher unverändert.
  //
  // Review 2026-09-24, Befund 7: die eigentliche Entscheidung (Zugang? richtiger Kontakt? Ticket im
  // Portal überhaupt sichtbar?) liegt in lib/portal-link.js (separat testbar) -- hier wird nur die
  // Live-Auskunft von customers geholt und der Kontaktcache befragt.
  async function resolvePortalContact(ticket) {
    if (!ticket.contact_central_id) return null;
    const customer = q.customer.get(ticket.customer_id);
    const centralId = customer && customer.central_id;
    if (!centralId) return null;
    const info = await PORTAL_STATUS.customerPortalInfo(centralId, { baseUrl: CUSTOMERS_URL });
    const contacts = sync.listContacts(centralId);
    return PORTAL_LINK.portalContactForTicket(ticket, { contacts, portalEnabled: info.enabled, portalEnabledAt: info.enabledAt });
  }
  async function contactLinkFor(ticket) {
    const contact = await resolvePortalContact(ticket);
    if (contact) return `${PORTAL_PUBLIC_URL}/ticket.html?ref=${ticket.portal_ref}`;
    return statusUrl(ticket);
  }
  // Kundenportal Schritt 3: "Mail-Benachrichtigungen an den Kontakt bei Techniker-Antwort ohne
  // Inhalt" -- fester Text, kein Zitat der Antwort (Spec). Läuft im Hintergrund, wirft nie: ein
  // langsamer/erreichbar-loser Mailversand darf die Antwort des Technikers nicht verzögern oder
  // scheitern lassen. Review 2026-09-24, Befund 7: nur bei sichtbarem Ticket UND Zugang (siehe
  // resolvePortalContact()/lib/portal-link.js) -- vorher genügte "Kunde hat Portal", unabhängig
  // davon, ob der Kontakt selbst berechtigt war oder das Ticket im Portal sichtbar ist.
  function notifyPortalContactOfReply(ticket) {
    if (!ticket.contact_central_id) return;
    (async () => {
      const contact = await resolvePortalContact(ticket);
      if (!contact || !contact.email) return;
      // Tiefe-Runde portal-inhalte: „Mein Profil“ im Portal -- Benachrichtigungen per Mail aus.
      if (contact.portalNotify === false) return;
      const link = `${PORTAL_PUBLIC_URL}/ticket.html?ref=${ticket.portal_ref}`;
      const sent = await portalNotifyMail.sendReplyNotify({ to: contact.email, link });
      if (!sent.ok && sent.reason !== "kein-secret") console.warn("tickets: Portal-Benachrichtigung nicht versendet:", sent.reason);
    })().catch((err) => console.error("tickets: Portal-Benachrichtigung fehlgeschlagen:", err && err.message));
  }
  // „Gelöst“-Mail an den Melder. Tiefe-Runde portal-inhalte: hat der Melder als Portal-Kontakt die
  // Benachrichtigungen per Mail abgeschaltet („Mein Profil“), geht sie nicht raus -- er sieht den
  // Stand im Portal. Ohne Portal-Kontakt unverändert.
  async function notifyResolved(ticket) {
    const contact = await resolvePortalContact(ticket).catch(() => null);
    if (contact && contact.portalNotify === false) return;
    const mailbox = mailboxCtx(ticket);
    await notify("resolved", ticket, { mailbox, signature: await signatureFor(ticket.assignee, mailbox), statusUrl: contact ? `${PORTAL_PUBLIC_URL}/ticket.html?ref=${ticket.portal_ref}` : statusUrl(ticket) });
  }
  async function afterTicketChange(ticket, { resolvedNow = false, notices = [], actor, now }) {
    if (resolvedNow) await notifyResolved(ticket);
    for (const n of notices) {
      await N.notifyTicket(db, { ticket, kind: n.kind, text: n.text, actor, url: ticketUrl(ticket), now });
    }
  }
  // Die Folgen laufen NACH der Antwort im Hintergrund: ein langsamer oder hängender Mailserver darf
  // den Dialog nicht blockieren — sonst klickt der Nutzer erneut und legt Ticket und Tätigkeit
  // doppelt an. Fehler landen im Log, die Änderung selbst ist da längst gespeichert.
  // `app.settleFollowUps()` wartet auf alle laufenden Folgen (für Tests und geordnetes Beenden).
  const followUps = new Set();
  function afterTicketChangeInBackground(ticket, opts) {
    const p = afterTicketChange(ticket, opts)
      .catch((err) => console.error(`tickets: Folgen der Änderung an ${ticketLabel(ticket.number)} fehlgeschlagen:`, (err && err.message) || err))
      .finally(() => followUps.delete(p));
    followUps.add(p);
  }
  // P16 csat: Zufriedenheitsabfrage nach dem Schließen. Die billigen Vorbedingungen (Schalter am Kunden,
  // Ansprechpartner am Ticket) werden sofort geprüft, damit nicht jedes Schließen einen Netzaufruf
  // kostet; danach läuft alles im Hintergrund wie die übrigen Folgen und wirft nie. Reihenfolge:
  // Portal-Kontakt auflösen (Zugang, Ticket im Portal sichtbar, Melder = Kontakt), Status nach dem Commit
  // neu lesen, atomar reservieren (lib/csat.js: je Ticket eine, je Kontakt eine in 7 Tagen), senden,
  // bei Fehler oder abgeschalteter Mail die Reservierung zurücknehmen.
  async function maybeRequestCsat(ticket, now) {
    const customer = q.customer.get(ticket.customer_id);
    const contact = await resolvePortalContact(ticket);
    const fresh = q.ticket.get(ticket.id);
    if (!fresh || fresh.status !== "geschlossen") return { sent: false, reason: "nicht-geschlossen" };
    const verdict = CSAT.tryReserveRequest(db, { ticket: fresh, customer, contact, now });
    if (!verdict.ok) return { sent: false, reason: verdict.reason };
    const link = `${PORTAL_PUBLIC_URL}/ticket.html?ref=${fresh.portal_ref}`;
    const result = await portalNotifyMail.sendCsatRequest({ to: contact.email, link, number: ticketLabel(fresh.number), subject: fresh.title });
    if (!result.ok || result.skipped) {
      CSAT.releaseRequest(db, fresh.id);
      if (!result.ok && result.reason !== "kein-secret") console.warn("tickets: Zufriedenheitsabfrage nicht versendet:", result.reason);
      return { sent: false, reason: result.skipped ? "abgeschaltet" : result.reason };
    }
    addEvent(fresh.id, null, "csat_requested", { contactName: contact.name || null }, Date.now());
    return { sent: true };
  }
  function requestCsatInBackground(ticket, now) {
    const customer = q.customer.get(ticket.customer_id);
    if (!customer || !customer.csat_enabled || !ticket.contact_central_id) return;
    const p = maybeRequestCsat(ticket, now)
      .catch((err) => console.error(`tickets: Zufriedenheitsabfrage zu ${ticketLabel(ticket.number)} fehlgeschlagen:`, (err && err.message) || err))
      .finally(() => followUps.delete(p));
    followUps.add(p);
  }
  app.settleFollowUps = () => Promise.all([...followUps, ...staffPending, ...autoPending]).then(() => N.settle());

  app.patch("/api/tickets/:id", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTicketPatch(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    const badTeam = p.teamId !== undefined ? teamError(p.teamId, row.team_id) : null;
    if (badTeam) return res.status(400).json({ error: badTeam });
    // "Ansprechpartner" muss, wenn gesetzt, ein Kontakt DIESES Kunden sein -- sonst könnte ein
    // Ticket versehentlich als "eigenes" bei einem fremden Portal-Kontakt landen.
    // Bugfix 2026-09-24: der Name reist im Verlauf-Ereignis mit (sonst zeigt die Akte nur eine
    // Kennung) -- dieselbe Kontaktliste wie die Pruefung selbst, kein zweiter Netzaufruf.
    let contactEventName;
    if (p.contactCentralId !== undefined && p.contactCentralId !== null) {
      const customer = q.customer.get(row.customer_id);
      const match = customer && customer.central_id
        && sync.listContacts(customer.central_id).find((c) => c && !c.deletedAt && String(c.id) === String(p.contactCentralId));
      if (!match) return res.status(400).json({ error: "Dieser Ansprechpartner gehört nicht zu diesem Kunden" });
      contactEventName = match.name;
    }
    // Projekt-Zuordnung: eigener, ablehnender Schritt vor dem Schreiben (Migration 43). Das Recht
    // „Projekte bearbeiten“ kommt zu „Tickets bearbeiten“ dazu.
    let projectChange = null;
    if (p.projectId !== undefined && p.projectId !== (row.project_id || null)) {
      if (req.perms && !req.perms.has("projekte.bearbeiten")) return PERMISSIONS.deny(res, "projekte.bearbeiten");
      const check = PROJECTS.checkAssignment(db, row, p.projectId);
      if (check.error) return res.status(400).json({ error: check.error });
      const fromName = row.project_id ? (db.prepare("SELECT name FROM projects WHERE id = ?").get(row.project_id) || {}).name || null : null;
      projectChange = { id: p.projectId, from: fromName, to: check.project ? check.project.name : null };
    }
    const u = authUser(req);
    const now = Date.now();
    // D3: offene Pflicht-Aufgaben der Vorlage — ohne ausdrückliche Bestätigung kein Lösen/Schließen.
    // (Das Recht „Tickets bearbeiten“ verlangt die Rechte-Tabelle für jeden PATCH; wer nur lesen oder
    // kommentieren darf, kommt gar nicht bis hierher.)
    let openTasks = 0;
    if (p.status !== undefined && p.status !== row.status && CLOSING_STATUSES.has(p.status)) {
      openTasks = openRequiredTasks(row);
      if (openTasks > 0 && p.confirmOpenTasks !== true) return res.status(409).json({ error: tasksOpenMessage(openTasks), code: "tasks_open", openTasks });
    }
    let resolvedNow = false;
    const notices = [];
    let sendAppointmentNotices = null;
    let resolvedChildren = [];
    db.transaction(() => {
      if (p.status !== undefined && p.status !== row.status) {
        resolvedNow = setStatus(row, p.status, u.username, now, openTasks > 0 ? { offeneAufgaben: openTasks } : null).resolvedNow;
        // Zukünftige Termine nur mit ausdrücklicher Zustimmung absagen (Rückfrage in der Akte).
        if (p.appointmentsOnClose === "absagen" && (p.status === "geloest" || p.status === "geschlossen")) sendAppointmentNotices = apptApi.cancelFutureOnClose(row, u, now);
        // Problem-Ticket (Paket D2): offene Einzelfälle nur auf ausdrückliche Rückfrage mitlösen.
        // Unsichtbare Einzelfälle und solche mit offenen Pflicht-Aufgaben bleiben offen (Review Welle D).
        if (p.resolveChildren === true) {
          resolvedChildren = recurrenceApi.resolveChildrenInTx(row, p.status, u.username, now, {
            skip: (child) => !PERMISSIONS.ticketVisible(req, child, u.username) || openRequiredTasks(child) > 0,
          });
        }
        if (viaAssistant(req)) addEvent(row.id, u.username, "assistant", { was: "status", to: p.status }, now);
        notices.push(statusNotice(p.status));
      }
      if (p.assignee !== undefined && p.assignee !== row.assignee) {
        db.prepare("UPDATE tickets SET assignee = ?, updated_at = ? WHERE id = ?").run(p.assignee, now, row.id);
        addEvent(row.id, u.username, "assignee", { from: row.assignee, to: p.assignee }, now);
        // Wer zuständig ist, beobachtet automatisch mit — sonst muss man an das Beobachten denken,
        // genau dann, wenn man mit dem Ticket beschäftigt ist.
        if (p.assignee) N.addWatcher(db, row.id, p.assignee, now);
        notices.push({ kind: "assignee", text: p.assignee ? "Ticket wurde zugewiesen" : "Zuständigkeit wurde entfernt" });
        if (row.status === "neu" && p.status === undefined) {
          db.prepare("UPDATE tickets SET status = 'offen' WHERE id = ?").run(row.id);
          addEvent(row.id, u.username, "status", { from: "neu", to: "offen", auto: true }, now);
        }
      }
      if (p.teamId !== undefined && p.teamId !== (row.team_id || null)) {
        db.prepare("UPDATE tickets SET team_id = ?, updated_at = ? WHERE id = ?").run(p.teamId, now, row.id);
        addEvent(row.id, u.username, "team", { from: teamName(row.team_id), to: teamName(p.teamId) }, now);
      }
      if (p.priority !== undefined && p.priority !== row.priority) {
        const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
        // Frisch lesen (Re-Audit R2, Bug 2): ein Statuswechsel in DERSELBEN Anfrage hat eine
        // SLA-Pause beendet und die Fristen verschoben — mit dem alten `row` gingen beide verloren.
        const cur = q.ticket.get(row.id) || row;
        const due = keepBreaches(cur, computeDueDates({ ...slaBaseOf(cur), priority: p.priority, contract, defaults: slaDefaults() }), now);
        db.prepare("UPDATE tickets SET priority = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ?, updated_at = ? WHERE id = ?").run(p.priority, due.slaResponseDueAt, due.slaResolveDueAt, due.slaCalendar, now, row.id);
        addEvent(row.id, u.username, "priority", { from: row.priority, to: p.priority }, now);
        notices.push({ kind: "priority", text: `Priorität geändert auf „${p.priority}“` });
      }
      // Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich"): einzelne Freigabe eines Tickets vor
      // dem Stichtag des Kunden (lib/portal-internal.js, VISIBLE_SQL) — kein eigenes SLA-Ereignis,
      // das ist keine fachliche Änderung am Ticket selbst.
      if (p.portalVisible !== undefined && p.portalVisible !== (row.portal_visible ? 1 : 0)) {
        db.prepare("UPDATE tickets SET portal_visible = ?, updated_at = ? WHERE id = ?").run(p.portalVisible, now, row.id);
        addEvent(row.id, u.username, "portal_visible", { to: !!p.portalVisible }, now);
      }
      // Tiefe-Audit A4 (portal, Befund 1): drei Zustände. "verborgen" setzt portal_hidden und
      // schlägt Stichtag und Freigabe; "freigegeben" gibt auch ein Ticket vor dem Stichtag frei.
      if (p.portalMode !== undefined) {
        const hidden = p.portalMode === "verborgen" ? 1 : 0;
        const visible = p.portalMode === "freigegeben" ? 1 : 0;
        const before = row.portal_hidden ? "verborgen" : row.portal_visible ? "freigegeben" : "automatisch";
        if (before !== p.portalMode) {
          db.prepare("UPDATE tickets SET portal_hidden = ?, portal_visible = ?, updated_at = ? WHERE id = ?").run(hidden, visible, now, row.id);
          addEvent(row.id, u.username, "portal_mode", { from: before, to: p.portalMode }, now);
        }
      }
      if (p.contactCentralId !== undefined && p.contactCentralId !== row.contact_central_id) {
        db.prepare("UPDATE tickets SET contact_central_id = ?, updated_at = ? WHERE id = ?").run(p.contactCentralId, now, row.id);
        addEvent(row.id, u.username, "contact", { to: p.contactCentralId, name: contactEventName || null }, now);
      }
      if (projectChange) {
        db.prepare("UPDATE tickets SET project_id = ?, updated_at = ? WHERE id = ?").run(projectChange.id, now, row.id);
        addEvent(row.id, u.username, "project", { from: projectChange.from, to: projectChange.to }, now);
      }
    })();
    if (sendAppointmentNotices) sendAppointmentNotices(); // erst nach dem Commit
    // Regeln mit Auslöser „Bei Änderung": nach der Änderung des Nutzers, nie durch eine Regel selbst.
    afterUserChange(row, req, now);
    const updated = q.ticket.get(row.id);
    res.json(ticketRow(updated, now, userDisplayNames()));
    afterTicketChangeInBackground(updated, { resolvedNow, notices, actor: u.username, now });
    // Mitgelöste Einzelfälle: Melder-Mail und Glocke wie bei jedem Lösen.
    for (const c of resolvedChildren) {
      const child = q.ticket.get(c.id);
      if (child) afterTicketChangeInBackground(child, { resolvedNow: c.resolvedNow, notices: [statusNotice(p.status)], actor: u.username, now });
    }
  });

  // --- Papierkorb (Design-Welle 5) -------------------------------------------------------------------
  // Recht „tickets.loeschen“ prüft lib/permissions.js (nicht im Standard; Admins haben jedes Recht), den
  // Kundenkreis der Riegel (/api/tickets/:id, /api/ticket-trash als Liste mit req.scope). Ablehnende
  // Prüfung in lib/ticket-trash.js validateDelete, bevor etwas geändert wird.
  app.delete("/api/tickets/:id", (req, res) => {
    const row = q.ticketAny.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const bad = TRASH.validateDelete(db, row);
    if (bad) return res.status(bad.status).json({ error: bad.error, blockers: bad.blockers });
    TRASH.moveToTrash(db, row, { actor: authUser(req).username, addEvent });
    return res.json({ ok: true, label: ticketLabel(row.number) });
  });
  app.post("/api/tickets/:id/restore", (req, res) => {
    const row = q.ticketAny.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const bad = TRASH.restore(db, row, { actor: authUser(req).username, addEvent });
    if (bad) return res.status(bad.status).json({ error: bad.error });
    return res.json({ ok: true, id: row.id, label: ticketLabel(row.number) });
  });
  app.post("/api/tickets/:id/purge", (req, res) => {
    const row = q.ticketAny.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const bad = TRASH.purge(db, row, {
      actor: authUser(req).username,
      removeFile: (p) => {
        try {
          A.removeFile(ATTACHMENTS_DIR, p);
        } catch (err) {
          console.error("tickets: Anhangdatei konnte nach dem endgültigen Löschen nicht entfernt werden:", err.message);
        }
      },
    });
    if (bad) return res.status(bad.status).json({ error: bad.error });
    return res.json({ ok: true, label: ticketLabel(row.number) });
  });
  app.get("/api/ticket-trash", (req, res) => {
    const names = userDisplayNames();
    const me = authUser(req).username;
    const items = TRASH.listTrash(db, req.scope, { visible: (r) => PERMISSIONS.ticketVisible(req, r, me) }).map((r) => ({
      id: r.id, number: r.number, label: ticketLabel(r.number), title: r.title, status: r.status,
      customerId: r.customer_id, customerName: r.customer_name,
      deletedAt: r.deleted_at, deletedBy: r.deleted_by ? names.get(r.deleted_by) || r.deleted_by : "",
      attachmentCount: r.attachment_count,
    }));
    res.json({ items });
  });

  app.post("/api/tickets/:id/comments", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateComment(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const u = authUser(req);
    const now = Date.now();
    // Der Versand wird VOR dem Speichern geprüft und abgelehnt, nicht hinterher stillschweigend
    // übergangen: „an Melder senden" ohne Melder-Adresse ist ein Eingabefehler.
    if (v.value.sendMail && !row.reporter_email) return res.status(400).json({ error: "Dieses Ticket hat keine Melder-E-Mail — Antwort kann nicht gesendet werden" });
    if (v.value.sendMail && !emailAvailable()) return res.status(400).json({ error: "Kein E-Mail-Versand eingerichtet" });

    // Anhänge, die zu diesem Ticket gehören und noch an keinem Kommentar hängen.
    let pending = [];
    if (v.value.attachmentIds.length) {
      pending = db
        .prepare(`SELECT * FROM attachments WHERE id IN (${v.value.attachmentIds.map(() => "?").join(",")}) AND ticket_id = ?`)
        .all(...v.value.attachmentIds, row.id);
      if (pending.length !== v.value.attachmentIds.length) return res.status(400).json({ error: "Mindestens ein Anhang gehört nicht zu diesem Ticket" });
    }

    const id = db.transaction(() => {
      const info = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, ?, ?)").run(row.id, u.username || "unbekannt", v.value.body, v.value.internal, now);
      const commentId = info.lastInsertRowid;
      if (pending.length) {
        // Kundenportal Schritt 3 (Spec §3): ein Anhang an einem ÖFFENTLICHEN Kommentar ("An Melder
        // senden") ist für den Kunden im Portal sichtbar -- am Ticket selbst hochgeladene Anhänge
        // eines Mitarbeiters bleiben dagegen intern, bis der eigene Schalter es ändert.
        const link = db.prepare("UPDATE attachments SET comment_id = ?, public = public OR ? WHERE id = ? AND ticket_id = ?");
        for (const a of pending) link.run(commentId, v.value.internal ? 0 : 1, a.id, row.id);
      }
      // Erste öffentliche Antwort eines Mitarbeiters = Reaktion im SLA-Sinn. Interne Notizen zählen
      // nicht, der Melder sieht sie nie.
      if (!v.value.internal && !row.first_response_at) {
        db.prepare("UPDATE tickets SET first_response_at = ?, updated_at = ? WHERE id = ?").run(now, now, row.id);
      } else {
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
      }
      if (u.username) N.addWatcher(db, row.id, u.username, now);
      return commentId;
    })();

    let mail = null;
    if (v.value.sendMail) mail = await sendCommentMail({ ticket: row, commentId: id, body: v.value.body, attachments: pending, now, actor: u.username });
    // Ein Kunde mit eigenem Portalzugang bekommt einen kurzen Hinweis "es gibt eine neue Antwort"
    // -- ausgelöst von tickets, nicht vom Portal (Spec Schritt 3). Nutzerentscheidung 2026-09-24
    // ("keine doppelte Mail"): schickt der Techniker gerade die klassische Antwortmail ("An Melder
    // senden"), trägt DIE bereits den Portal-Link statt des öffentlichen Statuslinks (siehe
    // sendCommentMail() -> contactLinkFor()) -- der separate Hinweis entfällt dann, sonst bekäme
    // ein Portal-Kontakt zwei Mails zu derselben Antwort. Antwortet der Techniker dagegen NUR im
    // Portal/als Kommentar (kein sendMail), bleibt der Hinweis wie bisher der einzige Weg.
    if (!v.value.internal && !v.value.sendMail) notifyPortalContactOfReply(row);

    const label = v.value.internal ? "Neue interne Notiz" : v.value.sendMail ? "Antwort an den Melder gesendet" : "Neuer öffentlicher Kommentar";
    await N.notifyTicket(db, { ticket: row, kind: "comment", text: `${label} von ${u.name || u.username || "unbekannt"}`, actor: u.username, url: ticketUrl(row), now });

    res.status(201).json({ id, firstResponseAt: q.ticket.get(row.id).first_response_at, mail });
  });

  // Antwortmail zu einem Kommentar. Threading: In-Reply-To/References kommen aus der letzten Mail
  // dieses Tickets, damit die Antwort im Postfach des Kunden im selben Strang landet. Anhänge
  // gehen mit, solange die Summe 10 MB nicht überschreitet — der Rest bleibt am Ticket und wird
  // im Ergebnis benannt, statt die Mail unzustellbar groß zu machen.
  //
  // Nutzerentscheidung 2026-09-24 ("keine doppelte Mail"): der Link in dieser Mail kommt aus
  // contactLinkFor() -- bei einem Melder mit Portalzugang der Kundenportal-Link statt des
  // öffentlichen Statuslinks, genau wie bei den Vorlagenmails (angelegt/gelöst). Damit erübrigt
  // sich der separate Portal-Hinweis für diesen Fall (siehe Aufrufer oben).
  async function sendCommentMail({ ticket, commentId, body, attachments, now, actor = null }) {
    const thread = db
      .prepare("SELECT message_id FROM mail_messages WHERE ticket_id = ? AND direction = 'in' ORDER BY created_at DESC, id DESC LIMIT 1")
      .get(ticket.id);
    const references = db
      .prepare("SELECT message_id FROM mail_messages WHERE ticket_id = ? ORDER BY created_at ASC, id ASC LIMIT 20")
      .all(ticket.id)
      .map((r) => r.message_id);
    const files = [];
    const skipped = [];
    let budget = A.MAX_MAIL_ATTACHMENT_BYTES;
    for (const a of attachments) {
      const full = A.absolutePath(ATTACHMENTS_DIR, a.path);
      if (!full || a.size > budget) { skipped.push(a.filename); continue; }
      budget -= a.size;
      files.push({ filename: a.filename, path: full, contentType: a.mime || undefined });
    }
    const mailbox = mailboxCtx(ticket);
    const result = await sendReply({
      ticket, body, mailbox, signature: await signatureFor(actor, mailbox), attachments: files,
      inReplyTo: thread ? thread.message_id : null, references,
      statusUrl: await contactLinkFor(ticket),
    });
    if (!result) return { sent: false, skipped };
    // Die gesendete Mail kommt in dieselbe Tabelle: der nächste Durchlauf des Eingangs erkennt
    // eine zurückgeworfene Kopie als Dublette und die References-Kette bleibt vollständig.
    if (result.messageId) {
      try {
        db.prepare("INSERT OR IGNORE INTO mail_messages (message_id, ticket_id, comment_id, direction, from_email, subject, outcome, created_at) VALUES (?, ?, ?, 'out', ?, ?, 'gesendet', ?)")
          .run(result.messageId, ticket.id, commentId, (mailbox && mailbox.smtp ? mailbox.address : fromAddress()) || null, replySubject(ticket), now);
      } catch (err) {
        console.error("tickets: gesendete Mail konnte nicht protokolliert werden:", err.message);
      }
    }
    return { sent: true, to: ticket.reporter_email, attachments: files.length, skipped };
  }

  // --- Tags am Ticket -----------------------------------------------------------------------------
  app.post("/api/tickets/:id/tags", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const tagId = Number((req.body || {}).tagId);
    if (!Number.isInteger(tagId) || tagId <= 0) return res.status(400).json({ error: "tagId erforderlich" });
    const tag = db.prepare("SELECT * FROM tags WHERE id = ?").get(tagId);
    if (!tag) return res.status(404).json({ error: "Tag nicht gefunden" });
    if (groupTagName(tag.name)) return res.status(400).json({ error: GROUP_TAG_ERROR(tag.name) });
    const count = db.prepare("SELECT COUNT(*) AS n FROM ticket_tags WHERE ticket_id = ?").get(row.id).n;
    if (count >= V.LIMITS.tagsPerTicket) return res.status(400).json({ error: `Höchstens ${V.LIMITS.tagsPerTicket} Tags je Ticket` });
    db.prepare("INSERT OR IGNORE INTO ticket_tags (ticket_id, tag_id, created_at) VALUES (?, ?, ?)").run(row.id, tag.id, Date.now());
    res.status(201).json({ tags: tagsForTickets([row.id]).get(row.id) || [] });
  });

  app.delete("/api/tickets/:id/tags/:tagId", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM ticket_tags WHERE ticket_id = ? AND tag_id = ?").run(row.id, Number(req.params.tagId) || 0);
    res.json({ tags: tagsForTickets([row.id]).get(row.id) || [] });
  });

  // --- Massenaktionen -----------------------------------------------------------------------------
  // EIN Aufruf für die ganze Auswahl, EINE Transaktion: entweder alle Tickets sind geändert oder
  // keines. Je Ticket entsteht derselbe Verlaufseintrag wie bei der Einzeländerung — wer später
  // in ein Ticket schaut, soll nicht raten müssen, ob das von Hand oder in einem Schwung kam.
  // Die Obergrenze (200) steht in der Validierung und nicht hier, damit sie auch die Oberfläche
  // über /api/meta kennt.
  app.post("/api/tickets/bulk", async (req, res) => {
    const v = V.validateBulk(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const { ticketIds, changes } = v.value;
    // Kundenkreis: ein einziges Ticket (oder ein Zielkunde) außerhalb → die ganze Anfrage 404,
    // vor jeder weiteren Prüfung (unbekannte Ticket-ID zählt wie eine fremde).
    if (req.scope.restricted) {
      req.scope.require(ticketIds.map((id) => PERMISSIONS.customerFor(db, "ticket", id)));
      if (changes.customerId != null) req.scope.require(changes.customerId);
    }
    const u = authUser(req);
    const now = Date.now();
    // Ohne „Alle Tickets sehen" nur sichtbare Tickets (lib/permissions.js) — sonst ließen sich fremde
    // Tickets über ihre Nummer blind ändern.
    const invisible = ticketIds.filter((id) => !PERMISSIONS.ticketVisible(req, db.prepare("SELECT assignee, created_by FROM tickets WHERE id = ? AND deleted_at IS NULL").get(id), u.username));
    if (invisible.length) return res.status(404).json({ error: "Ticket nicht gefunden", ids: invisible });

    if (changes.customerId != null && !q.customer.get(changes.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, changes.customerId, res, req.scope)) return undefined;
    if (changes.teamId != null && teamError(changes.teamId)) return res.status(404).json({ error: "Gruppe nicht gefunden" });
    for (const key of ["addTagId", "removeTagId"]) {
      if (changes[key] && !db.prepare("SELECT 1 FROM tags WHERE id = ?").get(changes[key])) return res.status(404).json({ error: "Tag nicht gefunden" });
    }
    if (changes.addTagId) {
      const addTag = db.prepare("SELECT name FROM tags WHERE id = ?").get(changes.addTagId);
      if (addTag && groupTagName(addTag.name)) return res.status(400).json({ error: GROUP_TAG_ERROR(addTag.name) });
    }

    // Tickets eines Kunden im Papierkorb sind für die Massenaktion nicht vorhanden — sie fehlen
    // dann in `rows` und die Aktion scheitert insgesamt, statt die Hälfte zu ändern.
    const rows = db
      .prepare(`SELECT t.* FROM tickets t WHERE t.id IN (${ticketIds.map(() => "?").join(",")}) AND t.deleted_at IS NULL AND ${VIS.activeCustomerSql("t.customer_id", req.scope)}`)
      .all(...ticketIds);
    if (rows.length !== ticketIds.length) {
      const found = new Set(rows.map((r) => r.id));
      return res.status(404).json({ error: `Nicht gefunden: ${ticketIds.filter((i) => !found.has(i)).join(", ")}` });
    }

    // D3: Tickets mit offenen Pflicht-Aufgaben lassen sich nicht per Massenaktion lösen/schließen
    // (die Bestätigung gibt es nur in der Ticketakte). Nichts wird halb geändert.
    if (changes.status !== undefined && CLOSING_STATUSES.has(changes.status)) {
      const blocked = rows.filter((r) => r.status !== changes.status && openRequiredTasks(r) > 0);
      if (blocked.length) {
        return res.status(409).json({
          error: `Offene Pflicht-Aufgaben bei ${blocked.map((r) => ticketLabel(r.number)).join(", ")}. Diese Tickets lassen sich nur einzeln in der Ticketakte mit Bestätigung lösen oder schließen.`,
          code: "tasks_open", ticketIds: blocked.map((r) => r.id),
        });
      }
    }
    const notices = [];
    const resolvedTickets = [];
    const result = db.transaction(() => {
      let changed = 0;
      for (const row of rows) {
        let touched = false;
        if (changes.status !== undefined) {
          const outcome = setStatus(row, changes.status, u.username, now);
          if (outcome.changed) {
            touched = true;
            notices.push({ ticketId: row.id, kind: "status", text: `Status geändert auf „${STATUS_WORDS[changes.status] || changes.status}“ (Massenaktion)` });
            if (outcome.resolvedNow) resolvedTickets.push(row.id);
          }
        }
        if (changes.assignee !== undefined && changes.assignee !== row.assignee) {
          db.prepare("UPDATE tickets SET assignee = ?, updated_at = ? WHERE id = ?").run(changes.assignee, now, row.id);
          addEvent(row.id, u.username, "assignee", { from: row.assignee, to: changes.assignee, bulk: true }, now);
          if (changes.assignee) N.addWatcher(db, row.id, changes.assignee, now);
          notices.push({ ticketId: row.id, kind: "assignee", text: changes.assignee ? "Ticket wurde zugewiesen (Massenaktion)" : "Zuständigkeit wurde entfernt (Massenaktion)" });
          touched = true;
        }
        if (changes.teamId !== undefined && changes.teamId !== (row.team_id || null)) {
          db.prepare("UPDATE tickets SET team_id = ?, updated_at = ? WHERE id = ?").run(changes.teamId, now, row.id);
          addEvent(row.id, u.username, "team", { from: teamName(row.team_id), to: teamName(changes.teamId), bulk: true }, now);
          touched = true;
        }
        if (changes.priority !== undefined && changes.priority !== row.priority) {
          const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
          // Frisch lesen (Re-Audit R2, Bug 2): der Statuswechsel oben kann eine SLA-Pause beendet haben.
          const cur = q.ticket.get(row.id) || row;
          const due = keepBreaches(cur, computeDueDates({ ...slaBaseOf(cur), priority: changes.priority, contract, defaults: slaDefaults() }), now);
          db.prepare("UPDATE tickets SET priority = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ?, updated_at = ? WHERE id = ?")
            .run(changes.priority, due.slaResponseDueAt, due.slaResolveDueAt, due.slaCalendar, now, row.id);
          addEvent(row.id, u.username, "priority", { from: row.priority, to: changes.priority, bulk: true }, now);
          notices.push({ ticketId: row.id, kind: "priority", text: `Priorität geändert auf „${changes.priority}“ (Massenaktion)` });
          touched = true;
        }
        if (changes.customerId != null && changes.customerId !== row.customer_id) {
          // Kundenwechsel: der Vertrag fällt weg (er gehört dem alten Kunden), die SLA-Fristen
          // werden aus dem Standard neu gerechnet. Bestehende Zeiten und Material bleiben beim
          // bisherigen Kunden, außer moveEntries ist gewählt — dann nur die offenen (wie PUT).
          // Eine laufende SLA-Pause endet mit dem Vertrag (Paket 5); die Pausendauer bleibt erhalten.
          // Frisch lesen: Status (Pause) und Priorität können in derselben Massenaktion schon geändert sein.
          const cur = q.ticket.get(row.id) || row;
          const pausedMs = (cur.sla_paused_ms || 0) + (cur.sla_paused_at ? endSlaPause(cur, u.username, now, "Kundenwechsel") : 0);
          const due = keepBreaches(cur, computeDueDates({ ...slaBaseOf(cur, pausedMs), priority: cur.priority, contract: null, defaults: slaDefaults() }), now);
          // project_id fällt mit: ein Projekt gehört dem alten Kunden (Projekte light, Migration 43).
          db.prepare("UPDATE tickets SET customer_id = ?, contract_id = NULL, project_id = NULL, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ?, updated_at = ? WHERE id = ?")
            .run(changes.customerId, due.slaResponseDueAt, due.slaResolveDueAt, due.slaCalendar, now, row.id);
          const out = entryMoveOutcome(row.id, { customerId: changes.customerId, contractId: null, customerChanged: true, contractChanged: true, move: !!changes.moveEntries });
          addEvent(row.id, u.username, "customer", {
            from: row.customer_id, to: changes.customerId, bulk: true,
            von: customerName(row.customer_id), nach: customerName(changes.customerId),
            zeitenMitgenommen: out.times, materialMitgenommen: out.materials, zeitenGeblieben: out.left.times, materialGeblieben: out.left.materials,
          }, now);
          touched = true;
        }
        if (changes.addTagId) {
          const info = db.prepare("INSERT OR IGNORE INTO ticket_tags (ticket_id, tag_id, created_at) VALUES (?, ?, ?)").run(row.id, changes.addTagId, now);
          if (info.changes) { addEvent(row.id, u.username, "tag", { added: changes.addTagId, bulk: true }, now); touched = true; }
        }
        if (changes.removeTagId) {
          const info = db.prepare("DELETE FROM ticket_tags WHERE ticket_id = ? AND tag_id = ?").run(row.id, changes.removeTagId);
          if (info.changes) { addEvent(row.id, u.username, "tag", { removed: changes.removeTagId, bulk: true }, now); touched = true; }
        }
        if (touched) {
          db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
          changed += 1;
        }
      }
      return { changed };
    })();

    // Mails und Benachrichtigungen erst NACH der Transaktion: ein hängender SMTP-Server darf die
    // Datenbank nicht für alle anderen sperren.
    for (const n of notices) {
      const ticket = q.ticket.get(n.ticketId);
      if (ticket) await N.notifyTicket(db, { ticket, kind: n.kind, text: n.text, actor: u.username, url: ticketUrl(ticket), now });
    }
    for (const id of resolvedTickets) {
      const ticket = q.ticket.get(id);
      if (ticket) await notifyResolved(ticket);
    }
    res.json({ ok: true, requested: ticketIds.length, changed: result.changed });
  });

  // --- Verknüpfen und Zusammenführen --------------------------------------------------------------
  app.get("/api/tickets/:id/links", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ links: linksFor(row.id, req.scope) });
  });

  // Reklamation: neues Ticket beim selben Kunden (Vertrag, Melder, Gerät, Zuständigkeit übernommen),
  // Priorität hoch, Kategorie „Reklamation", mit Verknüpfung „Reklamation zu" auf das Original.
  app.post("/api/tickets/:id/complaint", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const reason = typeof (req.body || {}).description === "string" ? req.body.description.trim().slice(0, V.LIMITS.description) : "";
    if (!reason) return res.status(400).json({ error: "Bitte kurz beschreiben, was reklamiert wird" });
    const u = authUser(req);
    const now = Date.now();
    const label = ticketLabel(row.number);
    const value = {
      customerId: row.customer_id, contractId: row.contract_id, title: `Reklamation zu ${label}: ${row.title}`.slice(0, V.LIMITS.title),
      description: reason, priority: "hoch", category: "Reklamation", assignee: row.assignee || null,
      // Eine inzwischen deaktivierte Gruppe wird nicht übernommen — sonst scheiterte die Anlage.
      teamId: row.team_id && !teamError(row.team_id) ? row.team_id : null,
      reporterName: row.reporter_name, reporterEmail: row.reporter_email, dueAt: null, tagIds: [], templateId: null,
    };
    const result = createTicket({ value, source: "intern", actor: u.username || null, now });
    if (result.error) return res.status(result.status).json({ error: result.error });
    const created = result.ticket;
    db.transaction(() => {
      if (row.device_ref_json) db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(row.device_ref_json, created.id);
      db.prepare("INSERT INTO ticket_links (a_id, b_id, kind, created_by, created_at) VALUES (?, ?, 'reklamation', ?, ?)").run(created.id, row.id, u.username || null, now);
      addEvent(created.id, u.username, "link", { kind: "reklamation", other: row.number }, now);
      addEvent(row.id, u.username, "link", { kind: "reklamation", other: created.number, reverse: true }, now);
    })();
    announceNewTicket(created.id, u.username);
    res.status(201).json({ id: created.id, number: created.number, label: ticketLabel(created.number) });
  });

  app.post("/api/tickets/:id/links", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateLink(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (v.value.otherId === row.id) return res.status(400).json({ error: "Ein Ticket kann nicht mit sich selbst verknüpft werden" });
    const other = q.ticket.get(v.value.otherId);
    if (!other || !req.scope.has(other.customer_id) || !PERMISSIONS.ticketVisible(req, other, authUser(req).username)) return res.status(404).json({ error: "Ziel-Ticket nicht gefunden" });
    const now = Date.now();
    const u = authUser(req);
    try {
      db.transaction(() => {
        db.prepare("INSERT INTO ticket_links (a_id, b_id, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(row.id, other.id, v.value.kind, u.username || null, now);
        addEvent(row.id, u.username, "link", { kind: v.value.kind, other: other.number }, now);
        addEvent(other.id, u.username, "link", { kind: v.value.kind, other: row.number, reverse: true }, now);
      })();
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Diese Verknüpfung gibt es bereits" });
      throw err;
    }
    res.status(201).json({ links: linksFor(row.id, req.scope) });
  });

  app.delete("/api/tickets/:id/links/:linkId", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const link = db.prepare("SELECT * FROM ticket_links WHERE id = ?").get(req.params.linkId);
    if (!link || (link.a_id !== row.id && link.b_id !== row.id)) return res.status(404).json({ error: "Verknüpfung nicht gefunden" });
    const otherEnd = q.ticket.get(link.a_id === row.id ? link.b_id : link.a_id);
    if (otherEnd && !req.scope.has(otherEnd.customer_id)) return res.status(404).json({ error: "Verknüpfung nicht gefunden" });
    db.prepare("DELETE FROM ticket_links WHERE id = ?").run(link.id);
    res.json({ links: linksFor(row.id, req.scope) });
  });

  // Zusammenführen: die QUELLE (:id) geht im ZIEL (targetId) auf. Kommentare, Zeiten und Anhänge
  // wandern mit, die Quelle wird geschlossen und bleibt als „duplikat"-Verknüpfung sichtbar —
  // gelöscht wird nichts, damit eine Zusammenführung rückblickend nachvollziehbar bleibt.
  // Vorschau vor dem Zusammenführen (Sicherheitsbericht Abschnitt 4: „Merge mit Vorschau").
  // Zählt, was wandern würde, ohne irgendetwas zu ändern — der Bestätigungsdialog zeigt es an.
  app.get("/api/tickets/:id/merge-preview", (req, res) => {
    const source = q.ticket.get(req.params.id);
    if (!source) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, source.customer_id, res, req.scope)) return undefined;
    const targetId = Number(req.query.targetId);
    if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: "targetId erforderlich" });
    if (targetId === source.id) return res.status(400).json({ error: "Quelle und Ziel sind dasselbe Ticket" });
    const target = q.ticket.get(targetId);
    if (!target || !req.scope.has(target.customer_id) || !PERMISSIONS.ticketVisible(req, target, authUser(req).username)) return res.status(404).json({ error: "Ziel-Ticket nicht gefunden" });
    if (!VIS.guardCustomer(db, target.customer_id, res, req.scope)) return undefined;
    const count = (sql) => db.prepare(sql).get(source.id).n;
    res.json({
      source: { id: source.id, label: ticketLabel(source.number), title: source.title, customerName: customerName(source.customer_id) },
      target: { id: target.id, label: ticketLabel(target.number), title: target.title, customerName: customerName(target.customer_id) },
      moves: {
        comments: count("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?"),
        times: count("SELECT COUNT(*) AS n FROM time_entries WHERE ticket_id = ?"),
        minutes: db.prepare("SELECT COALESCE(SUM(minutes), 0) AS n FROM time_entries WHERE ticket_id = ?").get(source.id).n,
        materials: count("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?"),
        appointments: count("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ticket_id = ?"),
        protocolsStay: count("SELECT COUNT(*) AS n FROM ticket_protocols WHERE ticket_id = ?"),
        attachments: count("SELECT COUNT(*) AS n FROM attachments WHERE ticket_id = ?"),
        tags: count("SELECT COUNT(*) AS n FROM ticket_tags WHERE ticket_id = ?"),
        watchers: N.watchers(db, source.id).length,
      },
      // Ein Kundenwechsel beim Zusammenführen zieht die Zeiten in einen anderen Leistungsnachweis.
      customerChanges: source.customer_id !== target.customer_id,
    });
  });

  app.post("/api/tickets/:id/merge", async (req, res) => {
    const source = q.ticket.get(req.params.id);
    if (!source) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateMerge(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (v.value.targetId === source.id) return res.status(400).json({ error: "Quelle und Ziel sind dasselbe Ticket" });
    const target = q.ticket.get(v.value.targetId);
    if (!target || !req.scope.has(target.customer_id) || !PERMISSIONS.ticketVisible(req, target, authUser(req).username)) return res.status(404).json({ error: "Ziel-Ticket nicht gefunden" });
    // Wie in der Vorschau: Tickets eines Kunden im Papierkorb werden nicht zusammengeführt.
    if (!VIS.guardCustomer(db, source.customer_id, res, req.scope)) return undefined;
    if (!VIS.guardCustomer(db, target.customer_id, res, req.scope)) return undefined;
    if (source.status === "geschlossen" && db.prepare("SELECT 1 FROM ticket_links WHERE a_id = ? AND kind = 'duplikat'").get(source.id)) {
      return res.status(409).json({ error: "Dieses Ticket wurde bereits zusammengeführt" });
    }
    const u = authUser(req);
    const now = Date.now();

    // Zwei Kunden (Audit 2026-09-23, offene Nutzerentscheidung, entschieden 2026-09-25): was beim
    // Quell-Kunden öffentlich war (Statuslink, Portal), darf beim Ziel-Kunden nicht öffentlich
    // werden — sonst liest dessen Melder die Nachrichten eines fremden Kunden. Kommentare wandern
    // deshalb als interne Notiz, Anhänge ohne Freigabe.
    const otherCustomer = source.customer_id !== target.customer_id;
    const moved = db.transaction(() => {
      const comments = db.prepare(`UPDATE ticket_comments SET ticket_id = ?${otherCustomer ? ", internal = 1" : ""} WHERE ticket_id = ?`).run(target.id, source.id).changes;
      const attachments = db.prepare(`UPDATE attachments SET ticket_id = ?${otherCustomer ? ", public = 0" : ""} WHERE ticket_id = ?`).run(target.id, source.id).changes;
      // Zeiteinträge tragen Kunde und Vertrag denormalisiert; im Ziel gelten dessen Werte.
      // Abgerechnete (festgeschriebener Lauf) wandern mit, behalten aber Kunde und Vertrag — ihr
      // Lauf und ihr Kontingent bleiben unverändert (Tiefe-Audit A3, Paket 1).
      const times = db.prepare(
        `UPDATE time_entries SET ticket_id = ?,
           customer_id = CASE WHEN billing_run_id IS NULL THEN ? ELSE customer_id END,
           contract_id = CASE WHEN billing_run_id IS NULL THEN ? ELSE contract_id END
         WHERE ticket_id = ?`
      ).run(target.id, target.customer_id, target.contract_id, source.id).changes;
      // Geplante Termine gehören zur Arbeit, nicht zur Nummer — sie ziehen ins Ziel mit.
      const appointments = db.prepare("UPDATE ticket_appointments SET ticket_id = ? WHERE ticket_id = ?").run(target.id, source.id).changes;
      // Materialien ebenso (nur Kunde, keinen Vertrag).
      const materials = db.prepare("UPDATE ticket_materials SET ticket_id = ?, customer_id = CASE WHEN billing_run_id IS NULL THEN ? ELSE customer_id END WHERE ticket_id = ?")
        .run(target.id, target.customer_id, source.id).changes;
      // Beobachter der Quelle beobachten künftig das Ziel. Der Melder der Quelle kommt dazu,
      // sofern es zu seiner Adresse einen bekannten Benutzer gibt — Beobachter sind Benutzernamen,
      // eine reine E-Mail-Adresse lässt sich nicht eintragen.
      for (const w of N.watchers(db, source.id)) N.addWatcher(db, target.id, w, now);
      if (source.reporter_email) {
        const reporter = db.prepare("SELECT username FROM users_seen WHERE email = ?").get(source.reporter_email);
        if (reporter) N.addWatcher(db, target.id, reporter.username, now);
      }
      // Tags der Quelle ergänzen das Ziel (doppelte werden ignoriert).
      const tagIds = db.prepare("SELECT tag_id AS tagId FROM ticket_tags WHERE ticket_id = ?").all(source.id).map((r) => r.tagId);
      attachTags(target.id, tagIds, now);

      db.prepare("INSERT OR IGNORE INTO ticket_links (a_id, b_id, kind, created_by, created_at) VALUES (?, ?, 'duplikat', ?, ?)").run(source.id, target.id, u.username || null, now);
      // Problem-Ticket (Paket D2): Einzelfälle der Quelle hängen künftig am Ziel — sofern das Ziel
      // selbst kein Einzelfall eines anderen Problem-Tickets ist (eine Ebene). War das Ziel Einzelfall
      // der Quelle, wird es dabei selbst zum Problem-Ticket.
      if (!target.parent_id || target.parent_id === source.id) {
        if (target.parent_id === source.id) db.prepare("UPDATE tickets SET parent_id = NULL WHERE id = ?").run(target.id);
        db.prepare("UPDATE tickets SET parent_id = ? WHERE parent_id = ? AND id <> ?").run(target.id, source.id, target.id);
        db.prepare("UPDATE ticket_recurrences SET problem_ticket_id = ?, updated_at = ? WHERE problem_ticket_id = ?").run(target.id, now, source.id);
      }
      setStatus(source, "geschlossen", u.username, now);
      addEvent(source.id, u.username, "merge", { richtung: "quelle", other: target.number, comments, times, materials, appointments, attachments }, now);
      addEvent(target.id, u.username, "merge", { richtung: "ziel", other: source.number, comments, times, materials, appointments, attachments }, now);
      if (v.value.comment) {
        db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)").run(target.id, u.username || "unbekannt", v.value.comment, now);
      }
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id IN (?, ?)").run(now, source.id, target.id);
      return { comments, times, materials, attachments };
    })();

    const updated = q.ticket.get(target.id);
    await N.notifyTicket(db, {
      ticket: updated, kind: "merge",
      text: `${ticketLabel(source.number)} wurde in dieses Ticket zusammengeführt`,
      actor: u.username, url: ticketUrl(updated), now,
    });
    res.json({ ok: true, targetId: target.id, moved });
  });

  // --- Wiederkehrende Störungen und Problem-Tickets (Paket D2, lib/recurrence-routes.js) ----------
  recurrenceApi.mount(app);

  // --- Ticket ↔ Gerät (doku) ----------------------------------------------------------------------
  // tickets kennt selbst keine Geräte. Die Auswahlliste kommt aus doku und braucht die ZENTRALE
  // Kundenkennung; hat der Kunde keine (kein Kundenstamm angebunden), ist der Baustein aus.
  app.get("/api/customers/:id/devices", async (req, res) => {
    const customer = q.customer.get(req.params.id);
    if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
    const result = await dokuDevices.fetchDevices(customer.central_id || null, {
      baseUrl: process.env.DOKU_URL || "http://doku:3000",
    });
    res.json(result);
  });

  // Gerät zuordnen, wechseln, entfernen. Das Gerät muss zum Kunden des Tickets gehören (zentrale
  // Kundenkennung), jede Änderung steht im Verlauf — beim Wechseln mit dem vorherigen Namen
  // (Paket rmm-im-ticket). Dasselbe Gerät noch einmal ändert nichts und schreibt nichts.
  app.put("/api/tickets/:id/device", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const actor = authUser(req).username;
    const before = parseJsonObject(row.device_ref_json);
    const raw = (req.body || {}).deviceRef;
    const now = Date.now();
    if (raw == null || raw === "") {
      if (!before) return res.json({ deviceRef: null });
      db.prepare("UPDATE tickets SET device_ref_json = NULL, updated_at = ? WHERE id = ?").run(now, row.id);
      addEvent(row.id, actor, "device", { name: null, from: before.name || null, removed: true }, now);
      return res.json({ deviceRef: null });
    }
    const v = dokuDevices.sanitizeRef(raw);
    if (v.error) return res.status(400).json({ error: v.error });
    const centralId = (q.customer.get(row.customer_id) || {}).central_id || null;
    if (!centralId || v.value.customerCentralId !== centralId) return res.status(400).json({ error: "Das Gerät gehört zu einem anderen Kunden als das Ticket." });
    if (before && dokuDevices.normalizeKey(before.key, before.deviceId) === v.value.key && before.customerCentralId === v.value.customerCentralId) return res.json({ deviceRef: v.value });
    db.prepare("UPDATE tickets SET device_ref_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(v.value), now, row.id);
    addEvent(row.id, actor, "device", { name: v.value.name, key: v.value.key, from: before ? before.name || null : null }, now);
    res.json({ deviceRef: v.value });
  });

  // Gerätekarte der Ticketakte (Paket rmm-im-ticket, D4): Zustand des Geräts aus doku (Agent, Alarme,
  // letzte Aktivitäten, ausstehender Neustart) und welche Knöpfe der Nutzer dort hätte. doku prüft die
  // Rechte des Nutzers selbst (er reist als ?user= mit); die Antwort wird 30 s je Gerät und Nutzer
  // gemerkt (lib/device-brief.js) und bei Ausfall zum Wort „nicht verfügbar“ — nie zu einem Fehler.
  app.get("/api/tickets/:id/device-brief", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const ref = parseJsonObject(row.device_ref_json);
    if (!ref) return res.json({ available: false, reason: "kein-geraet" });
    const centralId = (q.customer.get(row.customer_id) || {}).central_id || null;
    if (!centralId) return res.json({ available: false, reason: "keine-central-id" });
    const u = authUser(req);
    res.set("Cache-Control", "no-store");
    return res.json(await deviceBrief.fetchBrief(
      { key: dokuDevices.normalizeKey(ref.key, ref.deviceId), customerCentralId: centralId, user: u.username, groups: u.groups, uid: headerUtf8(req, "X-Authentik-Uid") },
      { baseUrl: process.env.DOKU_URL || "http://doku:3000" }
    ));
  });

  // „Betrifft" einer Tätigkeit: Geräte und Benutzer des Kunden aus doku (Spec 2.5/2.6). Ohne
  // zentrale Kundenkennung oder ohne doku: { available: false } — die Oberfläche zeigt dann ein
  // Freitextfeld.
  app.get("/api/tickets/:id/subjects", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const customer = q.customer.get(row.customer_id) || {};
    res.json(await subjectsFor(customer));
  });
  // Dasselbe für den Anlegen-Dialog („Schon erledigt"), wo es noch kein Ticket gibt.
  app.get("/api/customers/:id/subjects", async (req, res) => {
    const customer = q.customer.get(req.params.id);
    if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, customer.id, res, req.scope)) return undefined;
    res.json(await subjectsFor(customer));
  });
  function subjectsFor(customer) {
    return dokuSubjects.fetchSubjects(customer.central_id || null, {
      baseUrl: process.env.DOKU_URL || "http://doku:3000",
    });
  }

  // --- Passende Wissenseinträge (know) ------------------------------------------------------------
  app.get("/api/tickets/:id/knowledge", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const result = await knowSearch.search(row.title, {
      baseUrl: process.env.KNOW_URL || "http://know:3000",
      actor: authUser(req),
    });
    res.json(result);
  });

  // --- Runbook (Paket J, Ausbau-Runde 2026-09-24): "Runbook R starten" bei passender Kategorie ----
  // tickets kennt selbst keine Runbook-Vorlagen; runbooks entscheidet über die Regel
  // Kategorie -> Vorlage (Auth Dienst-Token, wie doku/know oben). Ohne zentrale
  // Kundenkennung gibt es keinen Vorschlag -- runbooks könnte den Durchlauf sonst keinem Kunden
  // zuordnen (die Route dort verlangt central_id zwingend).
  app.get("/api/tickets/:id/runbook-suggestion", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const customer = q.customer.get(row.customer_id);
    if (!row.category || !customer || !customer.central_id) return res.json({ available: true, templates: [] });
    res.json(await runbooksClient.fetchSuggestion(row.category));
  });

  // Legt den Durchlauf an -- ausschließlich auf diesen Klick, nie von selbst (Auftrag: "Kein
  // automatisches Starten ohne Klick"). Verknüpft ihn mit dem Ticket (runbooks speichert die
  // Verknüpfung; siehe /api/tickets/:id/runbook-runs unten -- keine eigene Spalte in tickets nötig).
  app.post("/api/tickets/:id/runbook-start", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const customer = q.customer.get(row.customer_id);
    if (!customer || !customer.central_id) return res.status(400).json({ error: "Kunde ist nicht mit dem Kundenstamm verbunden" });
    const templateId = Number((req.body || {}).templateId);
    if (!Number.isInteger(templateId) || templateId <= 0) return res.status(400).json({ error: "Vorlage erforderlich" });
    // Rückkanal (Tiefe-Runde runbooks-tiefe, R3): Zuständigen, Frist (Fälligkeit, sonst SLA-
    // Lösungsfrist) und Gerät des Tickets mitgeben; optional „bei Abschluss Ticket auf gelöst/
    // geschlossen setzen“ (Vorgabe: nicht ändern).
    const closeStatus = ["geloest", "geschlossen"].includes((req.body || {}).closeStatus) ? req.body.closeStatus : "";
    const deviceRef = parseJsonObject(row.device_ref_json);
    const deviceKey = deviceRef ? deviceRef.key || (deviceRef.deviceId ? `g${deviceRef.deviceId}` : "") : "";
    const u = authUser(req);
    const result = await runbooksClient.startRun({
      templateId,
      customerCentralId: customer.central_id,
      ticket: {
        id: row.id, number: row.number, title: row.title, url: ticketUrl(row),
        assignee: row.assignee || "", dueAt: row.due_at || row.sla_resolve_due_at || null,
        device: deviceKey ? { key: deviceKey, name: deviceRef.name || "" } : null,
      },
      requestedBy: u.username || u.name || "tickets",
      ticketStatusOnComplete: closeStatus,
    });
    if (!result.available) return res.status(503).json({ error: "runbooks ist nicht erreichbar" });
    addEvent(row.id, u.username, "runbook", { name: result.title || null, url: result.url, runId: Number(result.runId) || null }, Date.now());
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(Date.now(), row.id);
    res.status(201).json({ runId: result.runId, url: result.url });
  });

  // Verknüpfte Durchläufe mit Fortschritt (Ticketakte, Karte "Hilfen"): runbooks liefert sie über
  // seinen eigenen Index (runs.ticket_id), tickets fragt nur ab.
  app.get("/api/tickets/:id/runbook-runs", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    res.json(await runbooksClient.fetchLinkedRuns(row.id));
  });

  // Mit diesem Ticket verknüpfte Freigaben (Ticketakte, Karte "Hilfen", Ausbau-Runde 2026-09-24
  // "Rückverweise"): share liefert sie über seinen eigenen Index (ticketNumber), tickets fragt
  // nur mit der eigenen Ticketnummer ab.
  app.get("/api/tickets/:id/shares", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    res.json(await sharesClient.sharesForTicket(row.number));
  });

  // "Als Wissensartikel übernehmen" (Mehr-Menü, nur bei gelöst/geschlossen -- Ausbau-Playbook Paket
  // B "know-aus-ticket") und die Karte "Wissen sichern?" (P8 "wissen-aus-ticket"): schickt Titel/
  // Beschreibung/Kommentare an know (NIE Zeitbuchungen/Anhänge, die fragt diese Route gar nicht erst
  // ab), know strukturiert per KI (oder degradiert ohne Key) und legt den Eintrag an -- intern
  // sichtbar und zur Prüfung vorgemerkt. VORHER entfernt lib/secret-scrub.js Passwörter, Zugangsdaten,
  // Schlüssel und Lizenzschlüssel aus allen Texten; know sieht nie einen Rohwert. Idempotent über
  // know_entry_id: ein zweiter Klick (Doppelklick, zwei Browser-Tabs) fragt know kein zweites Mal,
  // sondern gibt denselben Eintrag zurück -- sonst entstünde bei jedem erneuten Versuch ein weiterer
  // Wissenseintrag zum selben Ticket.
  // Gemeinsame Vorprüfung + Nutzlast für Vorschau und Übernahme; liefert { row, payload } oder
  // beantwortet die Anfrage selbst (404, Kundensichtbarkeit, falscher Status).
  function knowEntryPayloadFor(req, res) {
    const row = q.ticket.get(req.params.id);
    if (!row) { res.status(404).json({ error: "Nicht gefunden" }); return null; }
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return null;
    if (row.status !== "geloest" && row.status !== "geschlossen") {
      res.status(400).json({ error: "Nur gelöste oder geschlossene Tickets lassen sich als Wissensartikel übernehmen." });
      return null;
    }
    const customer = q.customer.get(row.customer_id);
    const names = userDisplayNames();
    const comments = db
      .prepare("SELECT author, body, internal FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC, id ASC")
      .all(row.id)
      .map((c) => ({ author: names.get(c.author) || c.author || "", body: c.body, internal: !!c.internal }));
    const scrubbed = secretScrub.scrubTicketPayload({
      title: row.title,
      description: row.description || "",
      comments,
      customer: customer && customer.central_id ? { centralId: customer.central_id, name: customer.name } : null,
      ticket: { number: row.number, url: `${PUBLIC_BASE_URL}/#/tickets/${row.id}` },
      // Schon verknüpft: know gibt den vorhandenen Eintrag zurück oder legt neu an, falls er dort
      // gelöscht wurde (siehe know/server.js). So entsteht nie ein zweiter Artikel zum Ticket.
      existingEntryId: row.know_entry_id || null,
    });
    return { row, payload: scrubbed.payload, redactions: scrubbed.redactions };
  }

  // Vorschau für die Bestätigung im Browser: was würde entfernt, ohne Werte, ohne know zu fragen.
  app.post("/api/tickets/:id/know-entry/preview", (req, res) => {
    const prepared = knowEntryPayloadFor(req, res);
    if (!prepared) return undefined;
    res.json({ redactionCount: prepared.redactions.length, redactions: prepared.redactions });
  });

  // „Nicht für dieses Ticket" an der Karte „Wissen sichern?": die Karte erscheint nicht wieder. Der
  // Menüweg "Als Wissensartikel übernehmen" bleibt davon unberührt.
  app.post("/api/tickets/:id/know-entry/dismiss", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    db.prepare("UPDATE tickets SET know_dismissed_at = COALESCE(know_dismissed_at, ?) WHERE id = ?").run(Date.now(), row.id);
    res.json({ ok: true });
  });

  app.post("/api/tickets/:id/know-entry", async (req, res) => {
    const prepared = knowEntryPayloadFor(req, res);
    if (!prepared) return undefined;
    const { row, payload, redactions } = prepared;
    const u = authUser(req);
    const result = await knowEntry.createFromTicket(payload, {
      baseUrl: process.env.KNOW_URL || "http://know:3000",
      askedBy: u.name || u.username || "",
      actor: u,
    });
    if (!result.ok) {
      const message =
        result.reason === "kein-secret" || result.reason === "nicht-gefunden"
          ? "Diese Funktion ist auf diesem Stand nicht eingerichtet."
          : result.reason === "zeitueberschreitung"
          ? "know hat nicht rechtzeitig geantwortet — bitte gleich noch einmal versuchen."
          : result.error || "Wissensartikel anlegen fehlgeschlagen — bitte gleich noch einmal versuchen.";
      return res.status(502).json({ error: message });
    }
    if (result.entry.id === row.know_entry_id) {
      return res.json({ entry: { id: result.entry.id, url: result.entry.url || row.know_entry_url || "" }, redactionCount: redactions.length });
    }
    const now = Date.now();
    db.prepare("UPDATE tickets SET know_entry_id = ?, know_entry_url = ? WHERE id = ?").run(result.entry.id, result.entry.url, row.id);
    // Die Zahl der entfernten Stellen steht nur im Verlauf, wenn es welche gab (nie die Werte).
    addEvent(row.id, u.username, "know_entry", { entryId: result.entry.id, title: result.entry.title, ...(redactions.length ? { entfernt: redactions.length } : {}) }, now);
    res.json({ entry: { id: result.entry.id, url: result.entry.url }, redactionCount: redactions.length });
  });

  // --- Checkliste ---------------------------------------------------------------------------------
  app.post("/api/tickets/:id/checklist", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateChecklistText((req.body || {}).text);
    if (v.error) return res.status(400).json({ error: v.error });
    const count = db.prepare("SELECT COUNT(*) AS n FROM ticket_checklist WHERE ticket_id = ?").get(row.id).n;
    if (count >= V.LIMITS.checklistItems) return res.status(400).json({ error: `Höchstens ${V.LIMITS.checklistItems} Punkte je Ticket` });
    const now = Date.now();
    insertChecklistItems(row.id, [v.value], now);
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
    res.status(201).json({ checklist: checklistFor(row.id, userDisplayNames()) });
  });

  // Aufgaben aus einer Ticket-Vorlage nachträglich anhängen (D3). Die Pflicht „vor dem Schließen
  // erledigen“ der Vorlage gilt danach auch für dieses Ticket.
  app.post("/api/tickets/:id/checklist/from-template", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const templateId = Number((req.body || {}).templateId);
    if (!Number.isInteger(templateId) || templateId < 1) return res.status(400).json({ error: "Bitte eine Vorlage wählen" });
    const tpl = db.prepare("SELECT * FROM ticket_templates WHERE id = ?").get(templateId);
    if (!tpl) return res.status(404).json({ error: "Vorlage nicht gefunden" });
    if (!tpl.active) return res.status(400).json({ error: "Die Vorlage ist nicht aktiv" });
    const items = parseJsonArray(tpl.checklist_json).map((x) => String(x || "").trim()).filter(Boolean);
    if (items.length === 0) return res.status(400).json({ error: "Die Vorlage hat keine Aufgaben" });
    const count = db.prepare("SELECT COUNT(*) AS n FROM ticket_checklist WHERE ticket_id = ?").get(row.id).n;
    if (count + items.length > V.LIMITS.checklistItems) {
      return res.status(400).json({ error: `Höchstens ${V.LIMITS.checklistItems} Punkte je Ticket — es sind schon ${count}, die Vorlage bringt ${items.length} mit` });
    }
    const u = authUser(req);
    const now = Date.now();
    db.transaction(() => {
      insertChecklistItems(row.id, items, now);
      if (tpl.require_checklist_before_close) db.prepare("UPDATE tickets SET require_checklist_before_close = 1 WHERE id = ?").run(row.id);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
      addEvent(row.id, u.username, "tasks_template", { name: tpl.name, count: items.length }, now);
    })();
    res.json({ checklist: checklistFor(row.id, userDisplayNames()), requireChecklistBeforeClose: !!q.ticket.get(row.id).require_checklist_before_close });
  });

  // Ändern einer Aufgabe: Text, erledigt/offen (schreibt den Verlauf, nur bei echter Änderung — wer
  // zuerst abgehakt hat, bleibt stehen) und Reihenfolge (move: up|down, eine Stelle).
  app.patch("/api/checklist/:id", (req, res) => {
    const item = db.prepare("SELECT * FROM ticket_checklist WHERE id = ?").get(req.params.id);
    if (!item) return res.status(404).json({ error: "Nicht gefunden" });
    const b = req.body || {};
    const u = authUser(req);
    const now = Date.now();
    if (b.text === undefined && b.done === undefined && b.move === undefined) return res.status(400).json({ error: "Nichts zu ändern (text, done oder move angeben)" });
    let text;
    if (b.text !== undefined) {
      const v = V.validateChecklistText(b.text);
      if (v.error) return res.status(400).json({ error: v.error });
      text = v.value;
    }
    if (b.move !== undefined && !["up", "down"].includes(b.move)) return res.status(400).json({ error: "Verschieben: up oder down" });
    db.transaction(() => {
      if (text !== undefined) db.prepare("UPDATE ticket_checklist SET text = ? WHERE id = ?").run(text, item.id);
      if (b.done !== undefined) {
        const done = b.done === true || b.done === 1 || b.done === "1" ? 1 : 0;
        if (done !== (item.done ? 1 : 0)) {
          db.prepare("UPDATE ticket_checklist SET done = ?, done_by = ?, done_at = ? WHERE id = ?").run(done, done ? u.username || null : null, done ? now : null, item.id);
          addEvent(item.ticket_id, u.username, "task", { text: text !== undefined ? text : item.text, done: !!done }, now);
        }
      }
      if (b.move !== undefined) {
        const order = db.prepare("SELECT id FROM ticket_checklist WHERE ticket_id = ? ORDER BY position ASC, id ASC").all(item.ticket_id).map((r) => r.id);
        const from = order.indexOf(item.id);
        const to = b.move === "up" ? from - 1 : from + 1;
        if (to >= 0 && to < order.length) {
          [order[from], order[to]] = [order[to], order[from]];
          const setPosition = db.prepare("UPDATE ticket_checklist SET position = ? WHERE id = ?");
          order.forEach((id, i) => setPosition.run((i + 1) * 10, id)); // durchnummeriert: gleiche Positionen im Altbestand verschwinden
        }
      }
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, item.ticket_id);
    })();
    res.json({ checklist: checklistFor(item.ticket_id, userDisplayNames()) });
  });

  app.delete("/api/checklist/:id", (req, res) => {
    const item = db.prepare("SELECT * FROM ticket_checklist WHERE id = ?").get(req.params.id);
    if (!item) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM ticket_checklist WHERE id = ?").run(item.id);
    res.json({ checklist: checklistFor(item.ticket_id, userDisplayNames()) });
  });

  // --- Anhänge ------------------------------------------------------------------------------------
  // Der Dateiname auf der Platte ist eine UUID; der gelieferte Name landet nur in der Datenbank.
  // Damit kann kein Name aus dem Verzeichnis ausbrechen, auch nicht "../../etc/passwd".
  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        const ticketId = Number(req.params.id);
        if (!Number.isInteger(ticketId) || ticketId <= 0) return cb(new Error("Ungültiges Ticket"));
        const dir = A.absolutePath(ATTACHMENTS_DIR, String(ticketId));
        if (!dir) return cb(new Error("Ungültiger Ablagepfad"));
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (req, file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: A.MAX_FILE_BYTES, files: A.MAX_FILES_PER_REQUEST },
    fileFilter: (req, file, cb) => {
      const verdict = A.checkFile({ filename: decodeFilename(file.originalname), mime: file.mimetype });
      if (verdict.error) return cb(Object.assign(new Error(verdict.error), { status: 400 }));
      cb(null, true);
    },
  });

  function uploadFiles(req, res, next) {
    upload.array("files", A.MAX_FILES_PER_REQUEST)(req, res, (err) => {
      if (!err) return next();
      // Multer meldet Grenzüberschreitungen als eigene Fehlerklasse — daraus wird hier ein 400 mit
      // deutschem Text statt eines 500 aus der zentralen Fehlerbehandlung.
      if (err instanceof multer.MulterError) {
        const text =
          err.code === "LIMIT_FILE_SIZE" ? "Jede Datei darf höchstens 10 MB groß sein"
          : err.code === "LIMIT_FILE_COUNT" ? `Höchstens ${A.MAX_FILES_PER_REQUEST} Dateien je Vorgang`
          : err.code === "LIMIT_UNEXPECTED_FILE" ? "Unerwartetes Feld im Upload"
          : "Upload fehlgeschlagen";
        return res.status(400).json({ error: text });
      }
      return res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 ? err.message : "Upload fehlgeschlagen" });
    });
  }

  app.post("/api/tickets/:id/attachments", uploadFiles, (req, res) => {
    const row = q.ticket.get(req.params.id);
    const files = req.files || [];
    if (!row) {
      for (const f of files) A.removeFile(ATTACHMENTS_DIR, path.relative(ATTACHMENTS_DIR, f.path));
      return res.status(404).json({ error: "Nicht gefunden" });
    }
    if (files.length === 0) return res.status(400).json({ error: "Keine Datei ausgewählt" });
    const u = authUser(req);
    const now = Date.now();
    const insert = db.prepare("INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, uploaded_by, portal_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const created = [];
    // Deutscher Fehlertext, wenn am Ende keine einzige Datei durchkam -- der erste (spezifischste)
    // Ablehnungsgrund, nicht die pauschale Sammelmeldung.
    let firstRejectReason = null;
    for (const f of files) {
      const verdict = A.checkFile({ filename: decodeFilename(f.originalname), mime: f.mimetype, size: f.size });
      if (verdict.error) {
        A.removeFile(ATTACHMENTS_DIR, path.relative(ATTACHMENTS_DIR, f.path));
        if (!firstRejectReason) firstRejectReason = verdict.error;
        continue;
      }
      // Review 2026-09-24, Befund 10 galt bisher nur für Portal-Uploads (lib/portal-internal.js) --
      // Nutzerentscheidung 2026-09-24: Inhaltsprüfung (Magic Bytes) auch für Mitarbeiter-Uploads.
      // Anders als beim Portal (das die GANZE Anfrage ablehnt) fällt hier nur die einzelne Datei
      // weg, wie beim Endungs-/MIME-Fehlschlag oben -- dieselbe Ablage benutzt schon `diskStorage`,
      // die Datei liegt also bereits auf der Platte und muss NACH der Prüfung wieder verschwinden.
      let buffer = null;
      try { buffer = fs.readFileSync(f.path); } catch { buffer = null; }
      if (!A.checkMagicBytes(buffer, verdict.extension)) {
        A.removeFile(ATTACHMENTS_DIR, path.relative(ATTACHMENTS_DIR, f.path));
        const reason = `Inhalt von „${verdict.filename}“ passt nicht zur Endung .${verdict.extension}`;
        if (!firstRejectReason) firstRejectReason = reason;
        continue;
      }
      const relative = path.relative(ATTACHMENTS_DIR, f.path).split(path.sep).join("/");
      const info = insert.run(row.id, null, verdict.filename, verdict.mime, f.size, relative, u.username || null, crypto.randomUUID(), now);
      created.push(db.prepare("SELECT * FROM attachments WHERE id = ?").get(info.lastInsertRowid));
    }
    if (created.length === 0) return res.status(400).json({ error: firstRejectReason || "Keine der Dateien ist erlaubt" });
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
    const names = userDisplayNames();
    res.status(201).json({ attachments: created.map((r) => attachmentRow(r, names)) });
  });

  app.get("/api/attachments/:id/download", (req, res) => {
    const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const full = A.absolutePath(ATTACHMENTS_DIR, row.path);
    if (!full || !fs.existsSync(full)) return res.status(404).json({ error: "Datei nicht mehr vorhanden" });
    // Immer als Download, nie im Browser rendern; nosniff verhindert, dass ein Browser den Typ
    // selbst „errät" und z. B. HTML in einer .log ausführt.
    sendAsAttachment(res, row.filename, row.mime || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Length", String(row.size));
    // Ohne Fehler-Listener würde ein Lesefehler (Datei zwischen Prüfung und Lesen entfernt) als
    // 'error'-Ereignis ohne Empfänger den ganzen Prozess beenden.
    fs.createReadStream(full)
      .on("error", (err) => {
        console.error("tickets: Anhang konnte nicht gelesen werden:", err.message);
        if (!res.headersSent) res.status(404).json({ error: "Datei nicht mehr vorhanden" });
        else res.destroy();
      })
      .pipe(res);
  });

  // Kundenportal Schritt 3: Schalter "für Kunden sichtbar" an einem Anhang eines internen
  // Mitarbeiters (Vorgabe aus). Anhänge, die der Kunde selbst hochgeladen hat oder die an einem
  // öffentlichen Kommentar hängen, sind schon bei der Anlage öffentlich -- dieser Schalter dient
  // dem umgekehrten Fall: ein Mitarbeiter gibt einen Anhang nachträglich frei.
  app.patch("/api/attachments/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Review 2026-09-24, Befund 12: dieser Schalter macht einen Anhang für den Kunden sichtbar
    // (Kundenportal/Statuslink) -- dieselbe Rechteprüfung wie beim Löschen (nur der Ersteller oder
    // ein Administrator), vorher konnte JEDER angemeldete Mitarbeiter jeden internen Anhang jedes
    // Tickets freigeben.
    const u = authUser(req);
    if (row.uploaded_by !== u.username && !u.can("tickets.anhaenge-fremde")) return res.status(403).json({ error: "Nur der Ersteller oder wer das Recht „Anhänge anderer freigeben oder löschen“ hat, darf die Sichtbarkeit ändern" });
    const b = req.body || {};
    if (b.public === undefined) return res.status(400).json({ error: "Nichts zu ändern (public angeben)" });
    const isPublic = b.public === true || b.public === 1 || b.public === "1" ? 1 : 0;
    if (isPublic !== row.public) {
      db.prepare("UPDATE attachments SET public = ? WHERE id = ?").run(isPublic, row.id);
      // Befund 12: Verlaufseintrag wie bei jeder anderen sichtbaren Änderung -- ob ein Anhang für
      // den Kunden sichtbar ist, ist eine nachvollziehbare Entscheidung, kein stiller Nebeneffekt.
      addEvent(row.ticket_id, u.username || null, "attachment_visibility", { filename: row.filename, public: !!isPublic }, Date.now());
    }
    res.json(attachmentRow(db.prepare("SELECT * FROM attachments WHERE id = ?").get(row.id), userDisplayNames()));
  });

  app.delete("/api/attachments/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (row.uploaded_by !== u.username && !u.can("tickets.anhaenge-fremde")) return res.status(403).json({ error: "Nur der Ersteller oder wer das Recht „Anhänge anderer freigeben oder löschen“ hat, darf den Anhang löschen" });
    db.prepare("DELETE FROM attachments WHERE id = ?").run(row.id);
    A.removeFile(ATTACHMENTS_DIR, row.path);
    res.json({ ok: true });
  });

  // --- Beobachter und Benachrichtigungen ----------------------------------------------------------
  app.post("/api/tickets/:id/watch", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (!u.username) return res.status(400).json({ error: "Kein angemeldeter Nutzer" });
    const watch = (req.body || {}).watch !== false;
    if (watch) N.addWatcher(db, row.id, u.username);
    else N.removeWatcher(db, row.id, u.username);
    res.json({ watching: watch, watcherCount: N.watchers(db, row.id).length });
  });

  // Kundenkreis: Beschränkte sehen nur Meldungen zu Tickets im Kreis (auch im Zähler); Meldungen
  // ohne Ticket (gelöscht) fallen für sie weg, weil der Text den Titel eines fremden Tickets tragen
  // kann. lib/notify.js bleibt unverändert (Welle 2) — die Filterung steht deshalb hier.
  function scopedNotifications(req, username) {
    if (req.scope.all) return { notifications: N.list(db, username), unread: N.unreadCount(db, username) };
    if (!username) return { notifications: [], unread: 0 };
    const inScope = `EXISTS (SELECT 1 FROM tickets st WHERE st.id = n.ticket_id AND st.deleted_at IS NULL AND ${VIS.activeCustomerSql("st.customer_id", req.scope)})`;
    const notifications = N.list(db, username, { limit: 200 })
      .filter((r) => r.ticketId != null && req.scope.has((q.ticket.get(r.ticketId) || {}).customer_id))
      .slice(0, 50); // wie LIST_LIMIT in lib/notify.js
    const unread = db.prepare(`SELECT COUNT(*) AS n FROM notifications n WHERE n.username = ? AND n.read = 0 AND ${inScope}`).get(username).n;
    return { notifications, unread };
  }

  app.get("/api/notifications", (req, res) => {
    const u = authUser(req);
    res.json(scopedNotifications(req, u.username));
  });

  app.post("/api/notifications/read", (req, res) => {
    const u = authUser(req);
    const changed = N.markRead(db, u.username, (req.body || {}).ids);
    res.json({ ok: true, changed, unread: scopedNotifications(req, u.username).unread });
  });

  // --- Time entries ---------------------------------------------------------------------------------
  app.get("/api/time-entries", (req, res) => {
    const where = [];
    const params = [];
    if (req.query.ticketId) { where.push("e.ticket_id = ?"); params.push(Number(req.query.ticketId) || 0); }
    if (req.query.customerId) { req.scope.require(Number(req.query.customerId) || null); where.push("e.customer_id = ?"); params.push(Number(req.query.customerId) || 0); }
    if (req.query.from) { where.push("e.worked_on >= ?"); params.push(String(req.query.from)); }
    if (req.query.to) { where.push("e.worked_on <= ?"); params.push(String(req.query.to)); }
    where.push(VIS.activeCustomerSql("e.customer_id", req.scope));
    // Einträge, deren Ticket inzwischen bei einem Kunden außerhalb des Kreises liegt (verschoben ohne
    // Mitnahme), würden Nummer und Titel des fremden Tickets zeigen (Review Welle 1).
    if (!req.scope.all) where.push(VIS.activeCustomerSql("t.customer_id", req.scope));
    const vis = PERMISSIONS.visibilityCondition(req, authUser(req).username);
    if (vis) { where.push(vis.sql); params.push(...vis.values); }
    const rows = db
      .prepare(`SELECT e.*, t.number, t.title FROM time_entries e JOIN tickets t ON t.id = e.ticket_id AND t.deleted_at IS NULL ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY e.worked_on DESC, e.id DESC LIMIT 500`)
      .all(...params);
    const names = userDisplayNames();
    const types = AT.typeMap(db);
    res.json({ entries: rows.map((e) => ({ ...activityRow(e, names, types), number: e.number, title: e.title, customerId: e.customer_id })) });
  });

  // --- Timer (Stoppuhr) ---------------------------------------------------------------------------
  // Ein Nutzer hat höchstens EINE laufende Uhr (Primärschlüssel username). Ein Start auf einem
  // anderen Ticket löst die vorige ab und meldet das zurück, statt sie stillschweigend zu
  // verwerfen — sonst wäre die Zeit weg und niemand wüsste, warum.
  // Kundenkreis: eine Uhr auf einem Ticket außerhalb des Kreises (z. B. nach einem Entzug) gilt als
  // nicht vorhanden — weder Nummer noch Titel gehen hinaus, Stoppen antwortet 404.
  function timerRow(username, scope) {
    VIS.requireScope(scope, "timerRow");
    if (!username) return null;
    const row = db.prepare(
      `SELECT tt.username, tt.ticket_id AS ticketId, tt.started_at AS startedAt, t.number, t.title, t.customer_id
         FROM time_timers tt JOIN tickets t ON t.id = tt.ticket_id AND t.deleted_at IS NULL WHERE tt.username = ?`
    ).get(username);
    if (!row || !scope.has(row.customer_id)) return null;
    return { ticketId: row.ticketId, startedAt: row.startedAt, number: row.number, label: ticketLabel(row.number), title: row.title, elapsedMs: Date.now() - row.startedAt };
  }

  app.get("/api/timer", (req, res) => {
    res.json({ timer: timerRow(authUser(req).username, req.scope) });
  });

  app.post("/api/tickets/:id/timer/start", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (!u.username) return res.status(400).json({ error: "Kein angemeldeter Nutzer" });
    const previous = timerRow(u.username, req.scope);
    if (previous && previous.ticketId === row.id) return res.status(409).json({ error: "Für dieses Ticket läuft bereits eine Zeitmessung", timer: previous });
    db.prepare(
      `INSERT INTO time_timers (username, ticket_id, started_at) VALUES (?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET ticket_id = excluded.ticket_id, started_at = excluded.started_at`
    ).run(u.username, row.id, Date.now());
    res.status(201).json({ timer: timerRow(u.username, req.scope), replaced: previous });
  });

  // Stoppen erzeugt KEINEN Zeiteintrag: es liefert nur die gelaufenen Minuten zurück, damit die
  // Oberfläche den Zeiteintrag-Dialog vorbefüllen kann. Erfasst wird erst mit dem Absenden dort —
  // niemand soll aus Versehen eine Nachtpause abrechnen, weil die Uhr weiterlief.
  app.post("/api/timer/stop", (req, res) => {
    const u = authUser(req);
    const current = timerRow(u.username, req.scope);
    if (!current) return res.status(404).json({ error: "Es läuft keine Zeitmessung" });
    // Auf ganze Minuten aufgerundet, mindestens 1 — eine Messung mit „0 Minuten" wäre kein
    // erfassbarer Eintrag und die Validierung lehnte sie ab.
    const minutes = Math.max(1, Math.min(1440, Math.round(current.elapsedMs / 60000)));
    // Zeitart-Vorbelegung für den Dialog gleich mitliefern (Vertragsvorgabe → zuletzt benutzte →
    // AZ0, dieselbe Regel wie im Ticketdetail) — die Oberfläche muss dafür nicht extra das Ticket
    // laden, auch nicht, wenn der Timer auf einer anderen Seite als der Akte gestoppt wurde.
    const stoppedTicket = q.ticket.get(current.ticketId);
    const stoppedContract = stoppedTicket && stoppedTicket.contract_id ? q.contract.get(stoppedTicket.contract_id) : null;
    let activityDefault = null;
    try {
      activityDefault = AT.defaultFor(db, { contract: stoppedContract, username: u.username });
    } catch (err) {
      console.error(JSON.stringify({ at: "timer.stop.activityDefault", error: err.message }));
    }
    // Erst jetzt löschen: scheitert oben etwas, bleibt der Timer stehen statt samt Minuten zu verschwinden.
    db.prepare("DELETE FROM time_timers WHERE username = ?").run(u.username);
    res.json({ stopped: { ...current, minutes, activityDefault } });
  });

  // Tätigkeit erfassen. Zwei Prüfschritte vor dem Schreiben: die Form (V.validateTimeEntry) und
  // der Abgleich mit der Datenbank (resolveActivity: Zeitart, Mitarbeiter).
  app.post("/api/tickets/:id/time", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const v = V.validateTimeEntry(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const u = authUser(req);
    const r = resolveActivity(v.value, { ticket: row, actor: u.username });
    if (r.error) return res.status(400).json({ error: r.error });
    const now = Date.now();
    const id = db.transaction(() => insertActivity(row, r.value, { actor: u.username, now, viaAssistantFlag: viaAssistant(req) }))();
    res.status(201).json({ id, activityType: r.value.activityType });
  });

  // Sperre abgerechneter Zeilen (Zeit oder Material in einem festgeschriebenen Lauf): 409 mit
  // Laufnummer. Freigeben nur über ein Storno des Laufs.
  function billedLock(res, row) {
    if (!row.billing_run_id) return false;
    const run = db.prepare("SELECT run_no FROM billing_runs WHERE id = ?").get(row.billing_run_id);
    res.status(409).json({ error: `Bereits abgerechnet (Lauf ${run ? run.run_no : row.billing_run_id}) — ändern nur nach einem Storno des Laufs`, runNo: run ? run.run_no : null });
    return true;
  }

  // Ändern darf, wer die Tätigkeit erfasst hat, wem sie zugeschrieben ist, oder ein Admin.
  function mayEditActivity(row, u) {
    return u.can("zeiten.fremde-bearbeiten") || row.author === u.username || (row.created_by && row.created_by === u.username);
  }

  // PUT (bisherige Adresse) und PATCH ändern gleich: nicht gesendete Felder bleiben, wie sie sind.
  function updateActivity(req, res, row) {
    const u = authUser(req);
    if (!mayEditActivity(row, u)) return res.status(403).json({ error: "Nur wer die Tätigkeit erfasst hat oder ein Administrator darf sie ändern" });
    if (billedLock(res, row)) return undefined;
    const ticket = q.ticket.get(row.ticket_id);
    if (!ticket) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return undefined;
    const v = V.validateTimeEntry(req.body, { existing: activityInput(row) });
    if (v.error) return res.status(400).json({ error: v.error });
    const r = resolveActivity(v.value, { ticket, actor: u.username, existing: row });
    if (r.error) return res.status(400).json({ error: r.error });
    const x = r.value;
    const now = Date.now();
    db.transaction(() => {
      db.prepare(
        `UPDATE time_entries SET minutes = ?, billable = ?, description = ?, worked_on = ?, activity_type = ?, started_at = ?, ended_at = ?,
           location = ?, internal_note = ?, subject_kind = ?, subject_ref_json = ?, author = ?, km = ?, travel_mode = ? WHERE id = ?`
      ).run(x.minutes, x.billable, x.description, x.workedOn || row.worked_on, x.activityType, x.startedAt, x.endedAt,
        x.location, x.internalNote, x.subject ? x.subject.kind : null, x.subjectJson, x.author, x.km, x.travelMode, row.id);
      // Auch eine Änderung ist abrechnungsrelevant: vorher/nachher im Verlauf.
      // Mehrere Speichervorgänge derselben Tätigkeit kurz hintereinander (Autosave) = ein Eintrag.
      addMergedEvent(row.ticket_id, u.username, "time_changed", {
        eintrag: row.id,
        minutes: row.minutes !== x.minutes ? { from: row.minutes, to: x.minutes } : undefined,
        zeitart: row.activity_type !== x.activityType ? { from: row.activity_type, to: x.activityType } : undefined,
      }, now, (prev, next) => (prev.eintrag === next.eintrag ? mergeFieldChanges(prev, next) : null),
      (m) => !m.minutes && !m.zeitart);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.ticket_id);
    })();
    res.json({ ok: true });
  }

  app.put("/api/time-entries/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM time_entries WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    return updateActivity(req, res, row);
  });
  app.patch("/api/time-entries/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM time_entries WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    return updateActivity(req, res, row);
  });
  app.patch("/api/tickets/:id/time/:entryId", (req, res) => {
    const row = db.prepare("SELECT * FROM time_entries WHERE id = ? AND ticket_id = ?").get(req.params.entryId, req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    return updateActivity(req, res, row);
  });

  app.delete("/api/time-entries/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM time_entries WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (!mayEditActivity(row, u)) return res.status(403).json({ error: "Nur wer die Tätigkeit erfasst hat oder ein Administrator darf sie löschen" });
    if (billedLock(res, row)) return undefined;
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const entryTicket = q.ticket.get(row.ticket_id);
    if (entryTicket && !req.scope.has(entryTicket.customer_id)) return res.status(404).json({ error: "Nicht gefunden" });
    const now = Date.now();
    db.transaction(() => {
      db.prepare("DELETE FROM time_entries WHERE id = ?").run(row.id);
      // Ein gelöschter Zeiteintrag verschwindet aus dem Leistungsnachweis — der Verlauf hält fest,
      // wer wie viele Minuten entfernt hat (Sicherheitsbericht Abschnitt 4, „kein Papierkorb").
      addEvent(row.ticket_id, u.username, "time_deleted", { minutes: row.minutes, billable: !!row.billable, workedOn: row.worked_on, author: row.author }, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.ticket_id);
    })();
    res.json({ ok: true });
  });

  // --- Planung: Termine am Ticket und Wochenansicht (lib/appointments.js) --------------------------
  apptApi = APPT.registerAppointmentRoutes(app, { db, authUser, addEvent, addMergedEvent, userDisplayNames, ticketLabel, ticketUrl });
  // Projekte light (lib/projects.js, Migration 43): Liste, Projektseite, Aufgaben, Zuordnungshilfe.
  PROJECTS.registerProjectRoutes(app, { db, authUser, addEvent, userDisplayNames, ticketLabel, visibilityCondition: PERMISSIONS.visibilityCondition });
  // Dispositionstafel, „zu planende Tickets", Konfliktprüfung und der private ICS-Abo-Link (lib/dispatch.js).
  DISPATCH.registerDispatchRoutes(app, {
    db, authUser, userDisplayNames, ticketLabel, ticketUrl,
    slaCalendar: () => settings.slaCalendar(db),
    absences: () => profileClient.absences(),
    permsFor: PERMISSIONS.PERMS.permissionsFor, isLocked: PERMISSIONS.PERMS.isLocked,
    baseUrl: PUBLIC_BASE_URL, brandName: BRAND_NAME,
    feedScope: (username) => recipientScope.scopeOf(username),
    feedOwner: async (username, expectedUid) => {
      if (typeof apiOwnerActive.check === "function") return apiOwnerActive.check(username, expectedUid);
      const active = await apiOwnerActive(username);
      return { state: active === null ? "unknown" : active ? "active" : "inactive" };
    },
    scopeMode: () => scopes.mode(),
  });
  // --- Einsatzprotokoll (lib/protocols.js, PDF in lib/protocol-pdf.js) ------------------------------
  PROT.registerProtocolRoutes(app, { db, authUser, addEvent, userDisplayNames, activityRow, checklistFor, sendAsAttachment, requireAdmin: (req, res, next) => next() /* Recht „Einsatzprotokolle löschen" prüft lib/permissions.js */, brandName: BRAND_NAME, todayIso, branding, drawLogos });
  // --- Gespeicherte Ansichten (je Benutzer) und Textvorlagen (für alle) ----------------------------
  VIEWS.registerSavedViewRoutes(app, { db, authUser });
  // --- Favoriten (Tickets mit Stern), „Zuletzt besucht“ und Einstellungen der Seitenleiste (je Benutzer) ---
  USER_NAV.register(app, { db, authUser, PERMISSIONS, VIS, ticketLabel });
  ARTICLES.registerArticleRoutes(app, { db, authUser });
  TXT.registerTextTemplateRoutes(app, { db, authUser, userDisplayNames, renderContext: (req, ticketId, fallback) => replyTemplateContext(req, ticketId, fallback) });
  // --- Materialien -----------------------------------------------------------------------------
  // Vorschläge vor den ":id"-Routen registriert: bei gleichem Verb entschiede sonst die
  // Reihenfolge, ob "suggest" als Kennung gelesen wird (heute gibt es kein GET /api/materials/:id).
  app.get("/api/materials/suggest", (req, res) => {
    const term = String(req.query.q || "").trim();
    // Ergänzung zum Artikelstamm (GET /api/articles): die letzten 500 passenden Zeilen scannen und je Kombination (Name,
    // Artikelnummer, Einheit) die JÜNGSTE behalten — deren Preis ist „der letzte Preis".
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = db
      .prepare(
        `SELECT name, article_no, unit, unit_price_cents FROM ticket_materials
         WHERE name LIKE ? ESCAPE '\\' AND ${VIS.activeCustomerSql("customer_id", req.scope)} ORDER BY created_at DESC, id DESC LIMIT 500`
      )
      .all(like);
    const seen = new Map();
    for (const r of rows) {
      const key = `${r.name}\u0000${r.article_no || ""}\u0000${r.unit}`;
      if (!seen.has(key)) seen.set(key, { name: r.name, articleNo: r.article_no, unit: r.unit, unitPriceCents: r.unit_price_cents });
      if (seen.size >= 20) break;
    }
    res.json({ suggestions: [...seen.values()] });
  });

  app.get("/api/tickets/:id/materials", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    res.json(ticketMaterials(row.id, userDisplayNames()));
  });

  app.post("/api/tickets/:id/materials", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return undefined;
    const u = authUser(req);
    if (!u.can("preise.sehen") && req.body) req.body = Object.fromEntries(Object.entries(req.body).filter(([k]) => k !== "unitPriceCents"));
    const v = V.validateMaterial(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const now = Date.now();
    const id = db.transaction(() => insertMaterial(row, v.value, { actor: u.username, now }))();
    res.status(201).json({ id });
  });

  // PATCH ändert: nicht gesendete Felder bleiben, wie sie sind (wie bei updateActivity).
  function updateMaterial(req, res, row) {
    const u = authUser(req);
    // Ohne „Preise sehen" kennt die Oberfläche den Preis nicht und schickte ihn leer zurück — der
    // gespeicherte Preis bleibt dann stehen (Review 2026-09-25).
    if (!u.can("preise.sehen") && req.body) req.body = Object.fromEntries(Object.entries(req.body).filter(([k]) => k !== "unitPriceCents"));
    if (!mayEditMaterial(row, u)) return res.status(403).json({ error: "Nur wer das Material erfasst hat oder ein Administrator darf es ändern" });
    if (billedLock(res, row)) return undefined;
    const ticket = q.ticket.get(row.ticket_id);
    if (!ticket) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return undefined;
    const v = V.validateMaterial(req.body, { existing: materialInput(row) });
    if (v.error) return res.status(400).json({ error: v.error });
    const x = v.value;
    const now = Date.now();
    db.transaction(() => {
      db.prepare(
        `UPDATE ticket_materials SET name = ?, article_no = ?, quantity = ?, unit = ?, unit_price_cents = ?, serial_no = ?, note = ?, used_on = ?, updated_at = ? WHERE id = ?`
      ).run(x.name, x.articleNo, x.quantity, x.unit, x.unitPriceCents, x.serialNo, x.note, x.usedOn || row.used_on, now, row.id);
      // Automatisch speichern (Kopf X-Autosave) schickt jede Änderung einzeln: mehrere
      // Speichervorgänge derselben Zeile kurz hintereinander = ein Verlaufseintrag (der erste
      // Vorher-Wert bleibt).
      const materialEvent = {
        material: row.id,
        name: row.name !== x.name ? { from: row.name, to: x.name } : undefined,
        quantity: row.quantity !== x.quantity ? { from: row.quantity, to: x.quantity } : undefined,
      };
      if (req.header("X-Autosave") === "1") {
        addMergedEvent(row.ticket_id, u.username, "material_changed", materialEvent, now,
          (prev, next) => (prev.material === next.material ? { ...mergeFieldChanges(prev, next), material: next.material } : null),
          (m) => !m.name && !m.quantity);
      } else addEvent(row.ticket_id, u.username, "material_changed", materialEvent, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.ticket_id);
    })();
    res.json({ ok: true });
  }
  app.patch("/api/materials/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM ticket_materials WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    return updateMaterial(req, res, row);
  });

  app.delete("/api/materials/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM ticket_materials WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (!mayEditMaterial(row, u)) return res.status(403).json({ error: "Nur wer das Material erfasst hat oder ein Administrator darf es löschen" });
    if (billedLock(res, row)) return undefined;
    const ticket = q.ticket.get(row.ticket_id);
    if (!ticket) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return undefined;
    const now = Date.now();
    db.transaction(() => {
      db.prepare("DELETE FROM ticket_materials WHERE id = ?").run(row.id);
      // Wie beim Löschen einer Tätigkeit: kein Papierkorb, der Verlauf hält fest, was verschwand.
      addEvent(row.ticket_id, u.username, "material_deleted", { name: row.name, quantity: row.quantity, unit: row.unit }, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.ticket_id);
    })();
    res.json({ ok: true });
  });

  // --- Angebote (lib/quotes-routes.js, Welle 4) -----------------------------------------------------
  quoteApi.register(app, { authUser, userDisplayNames, sendAsAttachment });

  // --- Abrechnungsläufe (lib/billing-routes.js, Tiefe-Audit A3 Paket 1) ------------------------------
  const billingTemplates = createTemplateClient({ db });
  app.billingTemplates = billingTemplates;
  registerBillingRoutes(app, {
    db, authUser, sendAsAttachment, brandName: BRAND_NAME, branding, drawLogos, templates: billingTemplates,
    // Pauschalen je Gerät/Benutzer: Zählungen vor Vorschau/Entwurf sicherstellen (lib/unit-pricing.js).
    ensureUnitCounts: (customerId, from, to, actor) => UP.ensureCounts(db, { customerId, from, to, fetchCounts: fetchUnitCounts, isDemo: BILLING.isDemoCustomer(db, customerId), actor }),
    // Abrechnungsstamm aus customers (GET /api/internal/customers/:id/billing). Ohne Anbindung
    // (kein Secret) null; bei Ausfall oder unerwarteter Antwort wirft es — die Route antwortet
    // dann 503 statt ohne Stamm festzuschreiben. 410 (endgültig gelöscht) trägt die Debitorennummer.
    centralBilling: CENTRAL_READY ? async (centralId) => {
      const r = await serviceAuth.serviceFetch("customers", `${CUSTOMERS_URL}/api/internal/customers/${encodeURIComponent(centralId)}/billing`, {
        iss: "tickets", signal: AbortSignal.timeout(5000),
      });
      if (!r.ok && r.status !== 410) throw new Error(`customers antwortet ${r.status}`);
      const data = await r.json();
      return data.billing || null;
    } : null,
    pdfBuffer: async (draw) => {
      const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: "Abrechnung", Author: BRAND_NAME } });
      const done = pdfToBuffer(doc);
      draw(doc);
      doc.end();
      return done;
    },
  });

  // --- Verwaltung: Wartungspläne ------------------------------------------------------------------
  app.get("/api/recurring", (req, res) => {
    const names = userDisplayNames();
    const rows = db.prepare(`SELECT * FROM recurring_tickets WHERE ${VIS.activeCustomerSql("customer_id", req.scope)} ORDER BY active DESC, next_run_at ASC, id ASC`).all();
    res.json({ recurring: rows.map((r) => ({ ...recurringRow(r), assigneeName: r.assignee ? names.get(r.assignee) || r.assignee : null })) });
  });

  app.post("/api/recurring", (req, res) => {
    const v = V.validateRecurring(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    req.scope.require(p.customerId); // Kunde im Rumpf: fremd = unbekannt
    if (!q.customer.get(p.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, p.customerId, res, req.scope)) return undefined;
    if (p.contractId) {
      const contract = q.contract.get(p.contractId);
      if (!contract || contract.customer_id !== p.customerId) return res.status(400).json({ error: "Vertrag gehört nicht zu diesem Kunden" });
    }
    const now = Date.now();
    const next = recurring.firstRunAt(p, now);
    if (next == null) return res.status(400).json({ error: "Aus Takt und Tag lässt sich kein Termin bestimmen" });
    const info = db
      .prepare(
        `INSERT INTO recurring_tickets (title, description, customer_id, contract_id, priority, category, assignee,
           tags_json, checklist_json, "interval", weekday, day_of_month, next_run_at, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(p.title, p.description, p.customerId, p.contractId, p.priority, p.category, p.assignee,
        JSON.stringify(p.tagIds), JSON.stringify(p.checklist), p.interval, p.weekday, p.dayOfMonth, next, p.active, now);
    res.status(201).json({ id: info.lastInsertRowid, nextRunAt: next });
  });

  app.put("/api/recurring/:id", (req, res) => {
    const row = q.recurring.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateRecurring(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    req.scope.require(p.customerId); // Kunde im Rumpf: fremd = unbekannt
    if (!q.customer.get(p.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, p.customerId, res, req.scope)) return undefined;
    if (p.contractId) {
      const contract = q.contract.get(p.contractId);
      if (!contract || contract.customer_id !== p.customerId) return res.status(400).json({ error: "Vertrag gehört nicht zu diesem Kunden" });
    }
    // Der nächste Termin wird nur neu gerechnet, wenn sich der Takt geändert hat — sonst würde
    // jede Korrektur am Titel den Plan um einen Zyklus verschieben.
    const rhythmChanged = row.interval !== p.interval || row.weekday !== p.weekday || row.day_of_month !== p.dayOfMonth;
    const next = rhythmChanged ? recurring.firstRunAt(p, Date.now()) : row.next_run_at;
    if (next == null) return res.status(400).json({ error: "Aus Takt und Tag lässt sich kein Termin bestimmen" });
    db.prepare(
      `UPDATE recurring_tickets SET title = ?, description = ?, customer_id = ?, contract_id = ?, priority = ?, category = ?,
         assignee = ?, tags_json = ?, checklist_json = ?, "interval" = ?, weekday = ?, day_of_month = ?, next_run_at = ?, active = ? WHERE id = ?`
    ).run(p.title, p.description, p.customerId, p.contractId, p.priority, p.category, p.assignee,
      JSON.stringify(p.tagIds), JSON.stringify(p.checklist), p.interval, p.weekday, p.dayOfMonth, next, p.active, row.id);
    res.json({ ok: true, nextRunAt: next });
  });

  app.delete("/api/recurring/:id", (req, res) => {
    const row = q.recurring.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM recurring_tickets WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // „Jetzt ausführen": erzeugt das Ticket sofort und verschiebt den Termin regulär weiter. Für den
  // Probelauf nach dem Anlegen — sonst müsste man bis zum nächsten Stichtag warten. Der Plan wird
  // hier ausdrücklich übergeben, damit auch ein noch nicht aktivierter Plan probeweise laufen kann.
  app.post("/api/recurring/:id/run", async (req, res) => {
    const row = q.recurring.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const created = await runDueRecurring(Date.now(), [row]);
    const mine = created.find((c) => c.recurringId === row.id);
    if (!mine) return res.status(500).json({ error: "Das Ticket konnte nicht angelegt werden" });
    res.status(201).json(mine);
  });

  // --- Wartungskalender (Paket Q, Ausbau-Runde 2026-09-24) --------------------------------------------
  // Vorberechnete Termine je Wartungsplan im gewählten Zeitraum — dieselbe Terminlogik wie der
  // Minutenjob (lib/recurring.js), hier ohne Datenbankspur: der Kalender liest next_run_at nicht,
  // sondern rechnet jeden Termin im Fenster frisch aus firstRunAt()/advance() zusammen (auch
  // vergangene und weiter entfernte Monate, nicht nur den je Plan nächsten Termin).
  app.get("/api/recurring/calendar", (req, res) => {
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const rangeErr = R.validateRange(from, to);
    if (rangeErr) return res.status(400).json({ error: rangeErr });
    const window = R.rangeMs(from, to);
    const customerId = Number.isInteger(Number(req.query.customer)) && Number(req.query.customer) > 0 ? Number(req.query.customer) : null;
    const assignee = req.query.assignee ? String(req.query.assignee) : null;
    const params = [];
    let sql = `SELECT r.* FROM recurring_tickets r WHERE r.active = 1 AND ${VIS.activeCustomerSql("r.customer_id", req.scope)}`;
    if (customerId) { req.scope.require(customerId); sql += " AND r.customer_id = ?"; params.push(customerId); }
    if (assignee) { sql += " AND r.assignee = ?"; params.push(assignee); }
    const plans = db.prepare(sql).all(...params);
    const events = [];
    for (const plan of plans) {
      const occ = recurring.occurrencesInRange({ interval: plan.interval, weekday: plan.weekday, dayOfMonth: plan.day_of_month }, window.start, window.end);
      for (const at of occ) {
        events.push({
          at, recurringId: plan.id, title: plan.title, customerId: plan.customer_id, customerName: customerName(plan.customer_id),
          assignee: plan.assignee, priority: plan.priority, category: plan.category,
          rhythm: recurring.describe({ interval: plan.interval, weekday: plan.weekday, dayOfMonth: plan.day_of_month }),
        });
      }
    }
    events.sort((a, b) => a.at - b.at || a.recurringId - b.recurringId);
    res.json({ from, to, events });
  });

  // --- Verwaltung: Automatisierungsregeln ---------------------------------------------------------
  function automationRow(row, extra = {}) {
    const rule = AU.fromRow(row);
    const names = extra.names || automationNames();
    if (RMM_RULES.isRmmTrigger(rule.trigger)) {
      return { ...rule, customerName: rule.conditions.customerId ? customerName(rule.conditions.customerId) : null, summary: AU.describe(rule), createdAt: row.created_at, lastRunAt: null, lastOutcome: null };
    }
    const flow = AU.flowOf(rule);
    const customerIds = [...new Set(flow.groups.flat().filter((c) => c.type === "customer").map((c) => c.customerId))];
    const last = db.prepare("SELECT created_at, outcome FROM automation_log WHERE automation_id = ? ORDER BY id DESC LIMIT 1").get(row.id);
    return {
      ...rule, flow, summary: AU.describe(rule, names), createdAt: row.created_at,
      // Nur wenn genau EIN Kunde und sonst nichts einschränkt, zeigt die Liste „nur <Kunde>“.
      customerName: customerIds.length === 1 && flow.groups.length === 1 ? customerName(customerIds[0]) : null,
      lastRunAt: last ? last.created_at : null, lastOutcome: last ? last.outcome : null,
    };
  }

  // RMM-Regeln: Gruppe und Kunde der Aktion müssen es geben (validate.js prüft nur die Form).
  function rmmActionError(a) {
    if (!RMM_RULES.isRmmTrigger(a.trigger)) return null;
    if (a.actions.teamId && teamError(a.actions.teamId)) return "Gruppe der Aktion nicht gefunden";
    if (a.actions.customerId && !q.customer.get(a.actions.customerId)) return "Kunde der Aktion nicht gefunden";
    return null;
  }

  // Ticket-Regeln: Kunde, Gruppe, Tag und Antwortvorlage müssen es geben (validate.js prüft nur die
  // Form). { status, error } oder null.
  function flowReferenceError(a) {
    if (RMM_RULES.isRmmTrigger(a.trigger)) {
      if (a.conditions.customerId && !q.customer.get(a.conditions.customerId)) return { status: 404, error: "Kunde nicht gefunden" };
      return null;
    }
    const flow = a.flow;
    for (const c of flow.groups.flat()) {
      if (c.type === "customer" && !q.customer.get(c.customerId)) return { status: 404, error: "Kunde nicht gefunden" };
      if (c.type === "team" && c.teamId && !q.team.get(c.teamId)) return { status: 400, error: "Gruppe der Bedingung nicht gefunden" };
    }
    for (const s of flow.steps) {
      if ((s.type === "team" || s.type === "notify") && s.teamId && teamError(s.teamId)) return { status: 400, error: "Gruppe der Aktion nicht gefunden" };
      if (s.type === "tag" && !db.prepare("SELECT 1 FROM tags WHERE id = ?").get(s.tagId)) return { status: 400, error: "Tag der Aktion nicht gefunden" };
      if (s.type === "reply" && !db.prepare("SELECT 1 FROM text_templates WHERE id = ? AND kind = 'reply' AND scope = 'team'").get(s.templateId)) return { status: 400, error: "Antwortvorlage der Aktion nicht gefunden" };
    }
    return null;
  }

  // Letzter Lauf der RMM-Regeln — für den Hinweis in der Verwaltung (erreichbar? wie viele Geräte?).
  // Regelinhalte (Notiztexte, Empfänger, Vorlagen) nur für Verwalter der Regeln — wie das Protokoll (Welle 3b, B7).
  const mayReadRules = (req, res) => {
    if (authUser(req).can("automatisierungen.verwalten")) return true;
    res.status(403).json({ error: "Keine Berechtigung" });
    return false;
  };
  app.get("/api/automations/rmm-status", (req, res) => {
    if (!mayReadRules(req, res)) return undefined;
    res.json({ configured: ALERTS_READY, lastRun: lastRmmRun });
  });

  app.get("/api/automations", (req, res) => {
    if (!mayReadRules(req, res)) return undefined;
    const rows = db.prepare('SELECT * FROM automations ORDER BY "trigger" ASC, id ASC').all();
    const names = automationNames();
    res.json({ automations: rows.map((r) => automationRow(r, { names })) });
  });

  // Protokoll einer Regel: welche Ausführung, welches Ticket, Ergebnis — neueste zuerst.
  app.get("/api/automations/:id/log", (req, res) => {
    // Das Protokoll nennt Tickettitel: nur für Verwalter der Regeln (kein Umweg an der Sichtbarkeit vorbei).
    if (!authUser(req).can("automatisierungen.verwalten")) return res.status(403).json({ error: "Keine Berechtigung" });
    const row = q.automation.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const rows = db.prepare(
      `SELECT l.id, l."trigger", l.outcome, l.detail_json, l.created_at, l.ticket_id, t.number AS ticket_number, t.title AS ticket_title
         FROM automation_log l LEFT JOIN tickets t ON t.id = l.ticket_id AND t.deleted_at IS NULL WHERE l.automation_id = ? ORDER BY l.id DESC LIMIT ?`
    ).all(row.id, limit);
    const pending = db.prepare("SELECT COUNT(*) AS n FROM automation_delayed WHERE automation_id = ?").get(row.id).n;
    res.json({
      pending,
      log: rows.map((r) => ({
        id: r.id, trigger: r.trigger, outcome: r.outcome, at: r.created_at, ticketId: r.ticket_id,
        ticketLabel: r.ticket_number ? ticketLabel(r.ticket_number) : null, ticketTitle: r.ticket_title || null,
        details: AU.parseJson(r.detail_json, []) || [],
      })),
    });
  });

  // Regel probieren: zeigt gegen EIN Ticket, welche Bedingungen zutreffen und was passieren würde.
  // Schreibt nichts (kein Verlauf, kein Protokoll, keine Wartezeit, keine Mail). Der Entwurf aus dem
  // Dialog geht direkt mit (`rule`), sonst wird die gespeicherte Regel `id` benutzt.
  app.post("/api/automations/probe", (req, res) => {
    const b = req.body || {};
    let rule;
    if (b.rule && typeof b.rule === "object") {
      const v = V.validateAutomation(b.rule);
      if (v.error) return res.status(400).json({ error: v.error });
      if (RMM_RULES.isRmmTrigger(v.value.trigger)) return res.status(400).json({ error: "Den Probelauf gibt es nur für Ticket-Regeln" });
      rule = { id: Number(b.id) || null, name: v.value.name, trigger: v.value.trigger, conditions: v.value.conditions, actions: v.value.actions, active: true };
    } else {
      const row = q.automation.get(b.id);
      if (!row) return res.status(404).json({ error: "Regel nicht gefunden" });
      rule = AU.fromRow(row);
      if (RMM_RULES.isRmmTrigger(rule.trigger)) return res.status(400).json({ error: "Den Probelauf gibt es nur für Ticket-Regeln" });
    }
    const number = Number(String(b.ticket == null ? "" : b.ticket).replace(/\D+/g, ""));
    const ticket = number ? db.prepare("SELECT * FROM tickets WHERE number = ? AND deleted_at IS NULL").get(number) : null;
    if (!ticket) return res.status(404).json({ error: "Ticket nicht gefunden (Nummer wie T-1001 oder 1001 angeben)" });
    const now = Date.now();
    const lastCustomerComment = db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ? AND internal = 0 ORDER BY id DESC LIMIT 1").get(ticket.id);
    const result = AU.dryRun(rule, ticket, automationCtx(ticket, now, { commentBody: lastCustomerComment ? lastCustomerComment.body : "" }), {
      tagIds: ticketTagIds(ticket.id), watchers: N.watchers(db, ticket.id), replyBlocker, names: automationNames(),
    });
    const flow = AU.flowOf(rule);
    res.json({
      ticket: { id: ticket.id, label: ticketLabel(ticket.number), title: ticket.title },
      trigger: rule.trigger, triggerLabel: AU.TRIGGER_LABELS[rule.trigger] || rule.trigger,
      ...result,
      alreadyRan: !!(rule.id && flow.once && alreadyRan(rule.id, ticket.id)),
      note: "Probelauf: es wurde nichts geändert.",
    });
  });

  app.post("/api/automations", (req, res) => {
    const v = V.validateAutomation(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const a = v.value;
    const refErr = flowReferenceError(a);
    if (refErr) return res.status(refErr.status).json({ error: refErr.error });
    const rmmErr = rmmActionError(a);
    if (rmmErr) return res.status(400).json({ error: rmmErr });
    const info = db
      .prepare('INSERT INTO automations (name, "trigger", conditions_json, actions_json, active, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(a.name, a.trigger, JSON.stringify(a.conditions), JSON.stringify(a.actions), a.active, Date.now());
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put("/api/automations/:id", (req, res) => {
    const row = q.automation.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateAutomation(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const a = v.value;
    const refErr = flowReferenceError(a);
    if (refErr) return res.status(refErr.status).json({ error: refErr.error });
    const rmmErr = rmmActionError(a);
    if (rmmErr) return res.status(400).json({ error: rmmErr });
    db.transaction(() => {
      db.prepare('UPDATE automations SET name = ?, "trigger" = ?, conditions_json = ?, actions_json = ?, active = ? WHERE id = ?')
        .run(a.name, a.trigger, JSON.stringify(a.conditions), JSON.stringify(a.actions), a.active, row.id);
      // Eine geänderte Regel ist eine andere Regel: das Gedächtnis „schon angewandt" wird geleert,
      // sonst griffe die neue Fassung auf keinem der alten Tickets. Nur bei geändertem Auslöser,
      // Bedingungen oder Aktionen: Umbenennen und Ein-/Ausschalten (und jeder Autosave-Zwischenstand
      // ohne Inhaltsänderung) setzen das Gedächtnis nicht zurück — sonst liefe eine aktive Regel
      // bei jedem Speichern erneut über alle alten Tickets.
      // Zweite Sicherung zum Client: ein Autosave-Zwischenstand (X-Autosave) einer AKTIVEN Regel leert nie
      // ein Gedächtnis — das täte der Minutenjob sonst als Neustart der Regel auf allen Tickets/Geräten.
      // Eine ausgeschaltete Regel läuft nicht, dort ist das Zurücksetzen harmlos und nötig.
      const keepState = req.header("X-Autosave") === "1" && row.active;
      // Ticket-Regeln vergleichen den INHALT (Gruppen, Schritte, Tage, „einmal je Ticket“), nicht den
      // JSON-Text: eine alte, flach gespeicherte Regel gilt nach dem Umwandeln als unverändert.
      const isTicketRule = AU.isTicketTrigger(a.trigger) && AU.isTicketTrigger(row.trigger);
      const contentChanged = isTicketRule
        ? JSON.stringify(AU.flowOf(AU.fromRow(row))) !== JSON.stringify(a.flow)
        : row.conditions_json !== JSON.stringify(a.conditions) || row.actions_json !== JSON.stringify(a.actions);
      if (!keepState && (row.trigger !== a.trigger || contentChanged)) {
        db.prepare("DELETE FROM automation_runs WHERE automation_id = ?").run(row.id);
        // Wartende Schritte der alten Fassung gelten nicht mehr.
        db.prepare("DELETE FROM automation_delayed WHERE automation_id = ?").run(row.id);
      }
      // RMM-Regeln: mit geändertem Auslöser oder geänderten Bedingungen gilt der alte Gerätezustand
      // nicht mehr — sonst meldete der nächste Lauf „Wieder in Ordnung" und löste das alte Ticket.
      if (!keepState && (row.trigger !== a.trigger || row.conditions_json !== JSON.stringify(a.conditions))) {
        db.prepare("DELETE FROM automation_rmm_state WHERE automation_id = ?").run(row.id);
      }
    })();
    res.json({ ok: true });
  });

  app.delete("/api/automations/:id", (req, res) => {
    const row = q.automation.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM automations WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // --- Reports --------------------------------------------------------------------------------------
  // Auswertungen des Reiters „Berichte" (lib/reports.js). `format=csv&table=<name>` liefert eine
  // einzelne Tabelle als CSV; ohne format kommt alles als JSON.
  app.get("/api/reports/overview", (req, res) => {
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const rangeErr = R.validateRange(from, to);
    if (rangeErr) return res.status(400).json({ error: rangeErr });
    const report = R.overview(db, { from, to, scope: req.scope });
    if (req.query.format === "csv") {
      const table = String(req.query.table || "");
      if (!R.CSV_TABLES.includes(table)) return res.status(400).json({ error: `table muss eine aus ${R.CSV_TABLES.join(", ")} sein` });
      sendAsAttachment(res, `bericht_${table}_${from}_${to}.csv`, "text/csv; charset=utf-8");
      return res.send(R.toCsv(report, table));
    }
    res.json(report);
  });

  // Zufriedenheit (P16 csat): Durchschnitt, Verteilung, Antwortquote und Zeile je Techniker. Recht wie die
  // Berichte (lib/permissions.js: abrechnung.sehen). `customer` optional (lokale Id oder zentrale
  // Kennung; Papierkorb -> 404), `from`/`to` als ISO-Tage (UTC wie /api/reports/overview), beide oder
  // keins -- ohne Angabe die letzten 90 Tage. Dieselbe Funktion (lib/csat.js summary) bedient die Kachel der
  // Kundenakte und den Monatsbericht.
  app.get("/api/csat/summary", (req, res) => {
    let customerId = null;
    const rawCustomer = String(req.query.customer || "").trim();
    if (rawCustomer) {
      const customer = /^\d{1,12}$/.test(rawCustomer) ? q.customer.get(Number(rawCustomer)) : db.prepare("SELECT * FROM customers WHERE central_id = ?").get(rawCustomer.slice(0, 64));
      // Kundenkreis: fremder Kunde = unbekannter Kunde (byte-gleiche 404)
      if (!customer || !req.scope.has(customer.id)) return res.status(404).json({ error: "Kunde nicht gefunden" });
      if (!VIS.guardCustomer(db, customer.id, res, req.scope)) return undefined;
      customerId = customer.id;
    }
    let from = String(req.query.from || "");
    let to = String(req.query.to || "");
    if (!from && !to) {
      const today = new Date();
      to = today.toISOString().slice(0, 10);
      from = new Date(today.getTime() - 89 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    }
    const out = CSAT.summaryForDays(db, { customerId, from, to, names: userDisplayNames(), scope: req.scope });
    if (out.error) return res.status(400).json({ error: out.error });
    res.json(out.summary);
  });

  app.get("/api/reports/leistungsnachweis", async (req, res) => {
    const customerId = Number(req.query.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) return res.status(400).json({ error: "customerId erforderlich" });
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const rangeErr = validateRange(from, to);
    if (rangeErr) return res.status(400).json({ error: rangeErr });
    if (!VIS.guardCustomer(db, customerId, res, req.scope)) return undefined;
    // Optional: nur ein Ticket („Leistungsnachweis dieses Tickets" im Mehr-Menü der Ticketakte).
    let ticketId = null;
    if (req.query.ticketId != null && req.query.ticketId !== "") {
      ticketId = Number(req.query.ticketId);
      const ticket = Number.isInteger(ticketId) && ticketId > 0 ? q.ticket.get(ticketId) : null;
      if (!ticket || ticket.customer_id !== customerId) return res.status(400).json({ error: "Ticket gehört nicht zu diesem Kunden" });
    }
    const report = leistungsnachweis(db, { customerId, from, to, ticketId, scope: req.scope });
    if (!report) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const ticketPart = ticketId ? `_T-${report.tickets[0] ? report.tickets[0].number : ticketId}` : "";
    const stem = `leistungsnachweis_${report.customer.name.slice(0, 60)}${ticketPart}_${from}_${to}`;
    if (req.query.format === "csv") {
      sendAsAttachment(res, `${stem}.csv`, "text/csv; charset=utf-8");
      return res.send(toCsv(report));
    }
    if (req.query.format === "invoice-csv") {
      sendAsAttachment(res, `rechnung_${report.customer.name.slice(0, 60)}_${from}_${to}.csv`, "text/csv; charset=utf-8");
      return res.send(nachweisPdf.invoiceCsv(report));
    }
    if (req.query.format === "pdf") {
      const centralRow = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(customerId);
      const logos = await branding.load(centralRow ? centralRow.central_id : null).catch(() => null);
      sendAsAttachment(res, `${stem}.pdf`, "application/pdf");
      // bufferPages: true, weil die Seitenzahl „Seite x von y" erst feststeht, wenn alle Seiten
      // geschrieben sind (siehe lib/nachweis-pdf.js).
      const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: `Leistungsnachweis ${report.customer.name}`, Author: BRAND_NAME } });
      doc.pipe(res);
      nachweisPdf.render(doc, report, { brandName: BRAND_NAME, branding: logos, drawLogos });
      doc.end();
      return undefined;
    }
    res.json(report);
  });

  // --- Monatsbericht (Paket Q, Ausbau-Runde 2026-09-24) ----------------------------------------------
  // Dieselben Rechte wie der Leistungsnachweis oben: kein requireAdmin, jeder angemeldete Nutzer von
  // tickets darf ihn sehen (Muster docs/module/tickets.md „Leistungsnachweis"); ein Kunde im
  // Papierkorb ist 404 (VIS.guardCustomer), ein ungültiger oder zukünftiger Monat 400.
  function resolveMonth(req, res) {
    const raw = req.query.month;
    const key = raw ? String(raw) : MR.previousMonthKey();
    if (!MR.parseMonthKey(key)) {
      res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein." });
      return null;
    }
    if (MR.isFutureMonth(key)) {
      res.status(400).json({ error: "Monat liegt in der Zukunft." });
      return null;
    }
    return key;
  }

  // Datenquellen des Kundenberichts (P10 monatsbericht): Verfügbarkeit aus status, RMM-Kennzahlen und
  // Fristen aus doku (Dienst-Token, im Übergang mit dem Geheimnis der Fan-out-Aufrufe), Zufriedenheit
  // direkt aus lib/csat.js (P16) für den Berliner Kalendermonat des Berichts — ohne Umweg über die
  // Route im Namen eines Nutzers, damit auch der automatische Versand sie enthält. Im Test durch
  // options.reportSources ersetzt.
  function reportSourcesFor(scope) {
    VIS.requireScope(scope, "reportSourcesFor");
    if (options.reportSources) return options.reportSources;
    const dokuUrl = process.env.DOKU_URL || "http://doku:3000";
    return {
      availability: (central, month) => REPORT_SOURCES.fetchAvailability(central, month, { baseUrl: process.env.STATUS_URL || "http://status:3000" }),
      security: (central, month) => REPORT_SOURCES.fetchSecurity(central, month, { baseUrl: dokuUrl }),
      deadlines: (central, days) => REPORT_SOURCES.fetchDeadlines(central, days, { baseUrl: dokuUrl, today: CUSTOMER_REPORT.berlinToday(Date.now()) }),
      csat: ({ customerId, from }) => {
        const bounds = MR.monthBounds(String(from || "").slice(0, 7));
        if (!bounds) return { available: false, reason: "antwort-ungueltig" };
        return REPORT_SOURCES.csatFromSummary(CSAT.summary(db, { customerId, startMs: bounds.start, endMs: bounds.end, scope }));
      },
    };
  }
  // Der eine Kundenbericht: Ticket-/SLA-/Zeitenteil plus die Fan-out-Abschnitte. null = Kunde unbekannt.
  async function fullMonthlyReport(customerId, month, { now = Date.now(), scope } = {}) {
    const report = MR.buildMonthlyReport(db, customerId, month, { now, scope });
    if (!report) return null;
    await CUSTOMER_REPORT.enrich(report, reportSourcesFor(scope), { now });
    return report;
  }
  // Wie fullMonthlyReport, aber nur für Kunden mit Aktivität im Monat (ZIP, Versand) — für die anderen
  // wird nicht einmal im Fan-out nachgefragt.
  async function activeCustomerReport(customerId, month, { now = Date.now(), scope } = {}) {
    const report = MR.buildMonthlyReport(db, customerId, month, { now, scope });
    if (!report || !CUSTOMER_REPORT.hasActivity(report)) return null;
    await CUSTOMER_REPORT.enrich(report, reportSourcesFor(scope), { now });
    return report;
  }

  async function monthlyReportPdfBuffer(report) {
    const centralRow = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(report.customer.id);
    const logos = await branding.load(centralRow ? centralRow.central_id : null).catch(() => null);
    // Firmenname aus Einstellungen → Unternehmen (lib/stack-mail.js#companyName), fällt selbst auf
    // BRAND_NAME zurück, wenn nichts eingetragen ist oder settings nicht erreichbar — nie leer.
    const brandName = (await stackMail.companyName()) || BRAND_NAME;
    const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: `Monatsbericht ${report.customer.name}`, Author: brandName } });
    const bufferPromise = pdfToBuffer(doc);
    monthlyReportPdf.render(doc, report, { brandName, branding: logos, drawLogos });
    doc.end();
    return bufferPromise;
  }

  app.get("/api/reports/monatsbericht", async (req, res) => {
    const customerId = Number(req.query.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) return res.status(400).json({ error: "customerId erforderlich" });
    if (!VIS.guardCustomer(db, customerId, res, req.scope)) return undefined;
    const month = resolveMonth(req, res);
    if (!month) return undefined;
    const report = await fullMonthlyReport(customerId, month, { scope: req.scope });
    if (!report) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (req.query.format === "pdf") {
      const buffer = await monthlyReportPdfBuffer(report);
      sendAsAttachment(res, MR.reportFileName(report.customer.name, month), "application/pdf");
      return res.send(buffer);
    }
    res.json(report);
  });

  // --- Monatsbericht im Kundenportal (Tiefe-Runde portal-inhalte) ---------------------------------
  // Schalter „Im Kundenportal zeigen“ je Kunde und Monat, Vorgabe aus. Beim Einschalten wird das PDF
  // festgeschrieben (Tabelle portal_reports) -- der Kunde sieht genau diese Fassung, spätere
  // Nachbuchungen ändern sie nicht; Ausschalten nimmt sie zurück. Rechte: Lesen wie der Bericht
  // selbst (abrechnung.sehen), Freigeben wie ein PDF-Export mit Beträgen (lib/permissions.js).
  function portalReportState(customerId, month) {
    const row = db.prepare("SELECT released_by, released_at FROM portal_reports WHERE customer_id = ? AND month = ? ORDER BY released_at DESC LIMIT 1").get(customerId, month);
    return row ? { released: true, releasedBy: row.released_by, releasedAt: row.released_at } : { released: false };
  }
  // Tickets des Berichts, die im Portal NICHT sichtbar sind: verborgen, oder vor dem Stichtag und
  // nicht einzeln freigegeben (dieselbe Regel wie VISIBLE_SQL in lib/portal-internal.js). Ohne
  // bekannten Stichtag (Kundenstamm nicht erreichbar) gilt jedes nicht einzeln freigegebene Ticket
  // als nicht sichtbar -- fail closed.
  async function withheldTicketIds(report) {
    const ids = report.tickets.list.map((t) => t.ticketId);
    if (!ids.length) return new Set();
    const centralId = report.customer.centralId;
    const info = centralId && CENTRAL_READY
      ? await PORTAL_STATUS.customerPortalInfo(centralId, { baseUrl: CUSTOMERS_URL }).catch(() => null)
      : null;
    const enabledAt = info && Number.isFinite(Number(info.enabledAt)) && info.enabledAt != null ? Number(info.enabledAt) : null;
    const rows = db.prepare(
      `SELECT id FROM tickets WHERE id IN (${ids.map(() => "?").join(",")})
         AND (deleted_at IS NOT NULL OR COALESCE(portal_hidden, 0) = 1 OR (COALESCE(portal_visible, 0) = 0 AND (? IS NULL OR created_at < ?)))`
    ).all(...ids, enabledAt, enabledAt);
    return new Set(rows.map((r) => r.id));
  }
  function portalReportTarget(req, res) {
    const src = req.method === "GET" ? req.query : req.body || {};
    const customerId = Number(src.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      res.status(400).json({ error: "customerId erforderlich" });
      return null;
    }
    if (!VIS.guardCustomer(db, customerId, res, req.scope)) return null;
    const month = resolveMonth({ query: { month: src.month } }, res);
    if (!month) return null;
    return { customerId, month };
  }
  app.get("/api/reports/monatsbericht/portal", async (req, res) => {
    const t = portalReportTarget(req, res);
    if (!t) return undefined;
    const report = MR.buildMonthlyReport(db, t.customerId, t.month, { scope: req.scope });
    if (!report) return res.status(404).json({ error: "Kunde nicht gefunden" });
    res.json({ ...portalReportState(t.customerId, t.month), withheldTickets: (await withheldTicketIds(report)).size });
  });
  app.put("/api/reports/monatsbericht/portal", async (req, res) => {
    const t = portalReportTarget(req, res);
    if (!t) return undefined;
    const report = MR.buildMonthlyReport(db, t.customerId, t.month, { scope: req.scope });
    if (!report) return res.status(404).json({ error: "Kunde nicht gefunden" });
    // Portal-Fassung: nicht sichtbare Vorgänge nur als Sammelzeile, Technikernamen nur auf Wunsch
    // („Techniker anzeigen“, Vorgabe aus). Die interne Fassung (/api/reports/monatsbericht) bleibt vollständig.
    // Die Abschnitte aus status/doku/CSAT stehen auch in der Kundenfassung (der eine Kundenbericht).
    await CUSTOMER_REPORT.enrich(report, reportSourcesFor(req.scope));
    const showTechnicians = (req.body || {}).showTechnicians === true;
    const portalReport = MR.portalVersion(report, { withheldIds: await withheldTicketIds(report), showTechnicians });
    const buffer = await monthlyReportPdfBuffer(portalReport);
    const now = Date.now();
    const ref = crypto.randomBytes(18).toString("base64url");
    // Paket H1: das PDF liegt als Datei unter TICKETS_REPORTS_DIR (Name = portal_ref), die Zeile hat
    // nur file_path. Erst die Datei, dann die Zeile — scheitert das Schreiben, ändert sich nichts.
    const dir = REPORT_FILES.reportsDir();
    const fileName = REPORT_FILES.fileNameFor(ref);
    try {
      REPORT_FILES.writeReport(dir, fileName, buffer);
    } catch (err) {
      console.error(`tickets: Monatsbericht nicht abgelegt (${dir}): ${err.code || err.message}`);
      return res.status(503).json({ error: "Die Ablage für Monatsberichte ist nicht beschreibbar — der Bericht wurde nicht freigegeben." });
    }
    // Ein Bericht je Kunde und Monat: eine erneute Freigabe ersetzt die alte Fassung (neue Kennung).
    let replaced = [];
    try {
      db.transaction(() => {
        replaced = db.prepare("SELECT file_path FROM portal_reports WHERE customer_id = ? AND month = ? AND file_path IS NOT NULL").all(t.customerId, t.month).map((r) => r.file_path);
        db.prepare("DELETE FROM portal_reports WHERE customer_id = ? AND month = ?").run(t.customerId, t.month);
        db.prepare("INSERT INTO portal_reports (customer_id, month, portal_ref, file_name, pdf, file_path, released_by, released_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)")
          .run(t.customerId, t.month, ref, MR.reportFileName(report.customer.name, t.month), fileName, authUser(req).username, now);
      })();
    } catch (err) {
      REPORT_FILES.removeReport(dir, fileName);
      throw err;
    }
    for (const old of replaced) REPORT_FILES.removeReport(dir, old);
    res.json(portalReportState(t.customerId, t.month));
  });
  app.delete("/api/reports/monatsbericht/portal", (req, res) => {
    const t = portalReportTarget(req, res);
    if (!t) return undefined;
    const files = db.transaction(() => {
      const list = db.prepare("SELECT file_path FROM portal_reports WHERE customer_id = ? AND month = ? AND file_path IS NOT NULL").all(t.customerId, t.month).map((r) => r.file_path);
      db.prepare("DELETE FROM portal_reports WHERE customer_id = ? AND month = ?").run(t.customerId, t.month);
      return list;
    })();
    for (const name of files) REPORT_FILES.removeReport(REPORT_FILES.reportsDir(), name);
    res.json(portalReportState(t.customerId, t.month));
  });

  // Sammel-ZIP für alle Kunden mit Aktivität im Monat (Ticket neu/gelöst oder erfasste Tätigkeit) —
  // Kunden ganz ohne Berührung im Monat bekämen sonst ein leeres, nichtssagendes PDF.
  app.get("/api/reports/monatsberichte.zip", async (req, res) => {
    const month = resolveMonth(req, res);
    if (!month) return undefined;
    const customers = activeCustomerRows(req.scope);
    const built = await CUSTOMER_REPORT.mapLimit(customers, 4, async (c) => {
      const report = await activeCustomerReport(c.id, month, { scope: req.scope });
      return report ? { name: MR.reportFileName(report.customer.name, month), data: await monthlyReportPdfBuffer(report) } : null;
    });
    const files = built.filter(Boolean);
    sendAsAttachment(res, `Monatsberichte_${month}.zip`, "application/zip");
    if (files.length === 0) {
      return res.send(buildZip([{ name: "keine_Aktivitaet.txt", data: Buffer.from(`Kein Kunde hatte im Monat ${MR.monthLabel(month)} Ticket-Aktivität.`, "utf8") }]));
    }
    res.send(buildZip(files));
  });

  // Management-Übersicht (P10 monatsbericht): eine Zeile je Kunde mit allen Kennzahlen des Kundenberichts,
  // BOM/Semikolon/CRLF wie der Leistungsnachweis. Recht „Berichte sehen“ (GET /api/reports/…, ohne
  // Beträge, deshalb kein Export-/Preisrecht). Alle aktiven Kunden, auch ohne Aktivität im Monat (die
  // Übersicht soll Ruhe zeigen, nicht verschweigen); nur der Sammelkunde „Unzugeordnet“ erscheint nur
  // mit Aktivität. Fehlende Quellen sind leere Zellen und der Vermerk in „Datenstand“.
  app.get("/api/reports/monatsuebersicht.csv", async (req, res) => {
    const month = resolveMonth(req, res);
    if (!month) return undefined;
    const customers = activeCustomerRows(req.scope);
    const reports = (await CUSTOMER_REPORT.mapLimit(customers, 4, async (c) => {
      const report = await fullMonthlyReport(c.id, month, { scope: req.scope });
      if (!report) return null;
      if (c.name === UNASSIGNED_CUSTOMER && !CUSTOMER_REPORT.hasActivity(report)) return null;
      return report;
    })).filter(Boolean);
    sendAsAttachment(res, `Monatsuebersicht_${month}.csv`, "text/csv; charset=utf-8");
    return res.send(CUSTOMER_REPORT.monatsuebersichtCsv(reports));
  });

  // --- Dashboard ------------------------------------------------------------------------------------
  app.get("/api/dashboard", (req, res) => {
    const u = authUser(req);
    const now = Date.now();
    const names = userDisplayNames();
    const byStatus = {};
    for (const s of V.STATUSES) byStatus[s] = 0;
    // Auch die Kennzahlen der Übersicht sehen Kunden im Papierkorb nicht mehr. Ist oben in der
    // Shell ein Kunde gewählt, zählt die Übersicht nur dessen Tickets (ganze Zahl, also sicher
    // direkt in der Bedingung).
    const scopeCustomer = Number.isInteger(Number(req.query.customerId)) && Number(req.query.customerId) > 0 ? Number(req.query.customerId) : null;
    const visible = `${VIS.activeCustomerSql("t.customer_id", req.scope)}${scopeCustomer ? ` AND t.customer_id = ${scopeCustomer}` : ""}${PERMISSIONS.visibilitySqlInline(req, u.username)}`;
    for (const r of db.prepare(`SELECT status, COUNT(*) AS n FROM tickets t WHERE t.deleted_at IS NULL AND ${visible} GROUP BY status`).all()) byStatus[r.status] = r.n;
    const openRows = db.prepare(`SELECT t.*, c.name AS customer_name, tm.name AS team_name FROM tickets t JOIN customers c ON c.id = t.customer_id LEFT JOIN teams tm ON tm.id = t.team_id WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND ${visible} ORDER BY t.updated_at DESC`).all();
    const open = openRows.map((r) => ticketRow(r, now, names));
    const slaViolated = open.filter((t) => t.sla.worst === "verletzt");
    const slaSoon = open.filter((t) => t.sla.worst === "bald_faellig");
    const mine = open.filter((t) => t.assignee && t.assignee === u.username);
    const overdue = open.filter((t) => t.dueAt && t.dueAt < now);
    const unassigned = open.filter((t) => !t.assignee && !t.teamId);
    const resolvedLast7 = db.prepare(`SELECT COUNT(*) AS n FROM tickets t WHERE resolved_at >= ? AND t.deleted_at IS NULL AND ${visible}`).get(now - 7 * 24 * 3600 * 1000).n;
    // Neu UND niemandem zugewiesen (weder Person noch Gruppe) — die Eingangsliste der Übersicht.
    const newUnassigned = open.filter((t) => t.status === "neu" && !t.assignee && !t.teamId);
    // „Heute erfasst": Minuten des Angemeldeten am heutigen Tag. `today` ist der Tag des Servers;
    // der Browser schickt seinen eigenen Kalendertag mit, damit es abends nicht um einen Tag kippt.
    const today = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.today || "")) ? String(req.query.today) : todayIso(now);
    const todayMinutes = u.username
      ? db.prepare(`SELECT COALESCE(SUM(e.minutes), 0) AS m FROM time_entries e WHERE e.author = ? AND e.worked_on = ? AND ${VIS.activeCustomerSql("e.customer_id", req.scope)}${scopeCustomer ? ` AND e.customer_id = ${scopeCustomer}` : ""}`).get(u.username, today).m
      : 0;
    // Kennzahl „Meine Gruppen" (Navigation Welle 3): offene Tickets in einer Gruppe, in der der
    // Angemeldete Mitglied ist.
    const myTeamIds = teamIdsFor(u.username);
    const groupsCount = myTeamIds.length ? open.filter((t) => t.teamId && myTeamIds.includes(t.teamId)).length : 0;
    // Kennzahl „Heute geplant" (Navigation Welle 3): Termine (nicht abgesagt) des heutigen Tages,
    // Ortszeit des Betriebs — dieselbe Tagesgrenze wie die Terminprüfung in lib/appointments.js.
    const dayStart = APPT.zonedDayStart(today);
    const dayEnd = dayStart + 24 * 3600 * 1000;
    const todayPlannedCount = db.prepare(
      `SELECT COUNT(*) AS n FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id
        WHERE a.status = 'geplant' AND a.starts_at < ? AND a.ends_at > ? AND t.deleted_at IS NULL AND ${visible}`
    ).get(dayEnd, dayStart).n;
    // SLA verletzt zuerst, dann bald fällig — beide in einer Liste, die dringendsten oben.
    const slaAttention = [...slaViolated, ...slaSoon.sort((a, b) => (a.sla.remainingMs ?? 0) - (b.sla.remainingMs ?? 0))];
    // Die Listen sind auf 50 Zeilen gekappt, die Zähler nicht — die Kacheln lesen die Zähler. Mit ?counts=1 (die
    // Seitenleiste und die Statuszeile im Kopf) entfallen die Listen ganz: nur die Zahlen, eine kleine Antwort.
    const lists = req.query.counts === "1" ? {} : {
      slaViolated: slaViolated.slice(0, 50),
      slaAttention: slaAttention.slice(0, 50),
      mine: mine.slice(0, 50),
      newUnassigned: newUnassigned.slice(0, 50),
      overdue: overdue.slice(0, 50),
    };
    res.json({
      byStatus,
      openTotal: open.length,
      // „Alle Tickets“ in der Seitenleiste: Status neu/offen/wartet — dieselbe Menge wie die Liste mit Status „Aktiv“.
      allActiveCount: open.length,
      unassignedCount: unassigned.length,
      newUnassignedCount: newUnassigned.length,
      slaViolatedCount: slaViolated.length,
      slaSoonCount: slaSoon.length,
      mineCount: mine.length,
      groupsCount,
      todayPlannedCount,
      // Ortung: eigene Besuche, die noch bestätigt werden wollen (Eintrag „Besuche“ in der Leiste).
      visitsOpenCount: db.prepare(`SELECT COUNT(*) AS n FROM ortung_visits WHERE username = ? AND status IN ('open','onsite')${VIS.andActiveCustomer("ortung_visits.customer_id", req.scope)}`).get(u.username || "").n,
      overdueCount: overdue.length,
      resolvedLast7,
      today,
      todayMinutes,
      ...lists,
    });
  });

  // --- 3CX-Anbindung (lib/threecx-routes.js): /api/public/3cx/* mit API-Schlüssel, Verwaltung, Anrufer-Popup ---
  THREECX.install(app, {
    db, sync, authUser, requireAdmin, addEvent, ticketLabel, V, VIS, PERMISSIONS, resolveActivity, insertActivity, q,
    createTicket: (...args) => createTicket(...args),
    unassignedCustomerId: () => unassignedCustomerId(db),
    announceNewTicket: (...args) => announceNewTicket(...args),
    baseUrl: PUBLIC_BASE_URL,
    brand: BRAND_NAME,
    customersUrl: CUSTOMERS_PUBLIC_URL,
    customersBase: CUSTOMERS_URL,
    rateMax: Number(process.env.THREECX_RATE_MAX) || 240,
    failMax: Number(process.env.THREECX_FAIL_MAX) || 10,
  });
  // --- Ortung (lib/ortung-routes.js, Migration 56): OwnTracks meldet Ankunft/Abfahrt an Kundenorten unter
  // /api/public/ortung/owntracks (Gerätetoken), daraus werden Besuche, die der Techniker unter #/besuche bucht.
  ORTUNG.install(app, {
    db, authUser, V, VIS, PERMISSIONS, resolveActivity, insertActivity, q, ticketLabel,
    createTicket: (...args) => createTicket(...args),
    announceNewTicket: (...args) => announceNewTicket(...args),
    baseUrl: PUBLIC_BASE_URL,
    // Büroadresse: Vorgabe ist die Firmenanschrift aus settings › Unternehmen (Audit B Q8); die
    // Ortung darf davon abweichen (eigene Adresse oder Koordinaten).
    companyAddress: () => {
      const snap = settings.companySnapshot(db);
      return snap ? addressLine(snap.address) : "";
    },
    // Adressen kommen aus dem Kundenstamm (der lokale Kundenspiegel kennt sie nicht).
    customersFetch: CENTRAL_READY || options.ortungCustomersFetch
      ? options.ortungCustomersFetch || (async () => {
        const r = await serviceAuth.serviceFetch("customers", `${CUSTOMERS_URL.replace(/\/+$/, "")}/api/internal/customers?since=0`, { iss: "tickets", timeoutMs: 15000 });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = await r.json();
        return Array.isArray(data.customers) ? data.customers : [];
      })
      : null,
    // Geokodierung der Kundenadressen. Standard: OpenStreetMap Nominatim (Adressen von Firmenkunden, keine
    // Personendaten); ORTUNG_GEOCODER_URL=off schaltet ab, dann nur Koordinaten von Hand.
    geocoderUrl: process.env.ORTUNG_GEOCODER_URL === "off" ? null : process.env.ORTUNG_GEOCODER_URL || "https://nominatim.openstreetmap.org/search",
    fetchImpl: options.ortungFetch,
    timers: options.ortungTimers !== false && process.env.NODE_ENV !== "test",
  });
  // --- Öffentliche REST-API v1 + Webhooks (lib/public-api.js, lib/webhooks.js, lib/api-admin.js,
  // Migration 44). /api/public/v1/* liegt wie 3CX im offenen Caddy-Zweig; Schutz = API-Schlüssel.
  const publicApi = require("./lib/public-api").install(app, {
    db, VIS, PERMISSIONS, sync, baseUrl: PUBLIC_BASE_URL, internalSecret: INTERNAL_SECRET, dokuUrl: process.env.DOKU_URL || "http://doku:3000",
    rateMax: Number(process.env.API_RATE_MAX) || 120, failMax: Number(process.env.API_FAIL_MAX) || 20,
    actionRateMax: Number(process.env.API_ACTION_RATE_MAX) || 60,
    ownerActive: apiOwnerActive, fetchImpl: options.apiFetch, scopes,
  });
  app.publicApi = publicApi;
  app.webhooks = require("./lib/webhooks").createWebhooks({
    db, baseUrl: PUBLIC_BASE_URL, PERMISSIONS, VIS, ownerActive: apiOwnerActive, scopes,
    transport: options.webhookTransport, resolveTarget: options.webhookResolve,
    // Glocke + Mail an den Besitzer, wenn sich ein Webhook nach Dauerfehlern abschaltet
    // (settings-Ereignis tickets.webhook_disabled).
    // Auch, wenn ein anderer Verwalter den Webhook deaktiviert oder löscht (`detail` sagt dann, was tun).
    notifyOwner: ({ username, webhook, text, detail }) => {
      if (!N.inboxReachable() || !username) return;
      const url = `${PUBLIC_BASE_URL}/#/api`;
      stackMail.notify({
        app: "tickets", event: N.EVENTS.webhookDisabled, recipients: { users: [username] }, subject: text,
        text: `${text}\n\n${detail || "Nach der Reparatur unter Einstellungen → API & Webhooks wieder einschalten:"}\n${url}`, url,
        dedupeKey: `webhook-off:${webhook.id}:${Date.now()}`,
      }).catch((err) => console.error("tickets: Glockenmeldung zum Webhook fehlgeschlagen:", err.message));
    },
  });
  require("./lib/api-admin").install(app, { authUser, store: publicApi.store, webhooks: app.webhooks, baseUrl: PUBLIC_BASE_URL });

  app.get("/anrufer", (req, res) => {
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.sendFile(path.join(__dirname, "public", "anrufer.html"));
  });

  // --- Public form ----------------------------------------------------------------------------------
  const formPageLimiter = rateLimiter({ windowMs: 60000, max: 60 });
  const formPostLimiter = rateLimiter({ windowMs: 60000, max: 10 });
  // Audit F11: die Bremse oben gilt je IP. Dazu ein Topf je Formular (Token) und einer je
  // Empfängeradresse der Eingangsbestätigung — sonst verschickt ein durchgesickerter Link von vielen
  // IPs aus Mails im Namen des Betreibers an beliebige Dritte.
  const formTokenLimiter = rateLimiter({ windowMs: 3600000, max: 20, key: (req) => `t:${req.params.token}` });
  const formRecipientLimiter = rateLimiter({ windowMs: 3600000, max: 3, key: (req) => `m:${String((req.body || {}).email || "").trim().toLowerCase()}` });

  // Ein Kunde im Papierkorb hat kein Meldeformular mehr: der Link wird zu einer 404, ohne zu
  // verraten, dass es ihn einmal gab (COALESCE, weil Zeilen von vor dem Kundenstamm kein
  // `active` haben).
  function customerByToken(token) {
    if (!token || token.length > 128) return null;
    const row = db.prepare("SELECT * FROM customers WHERE form_token = ? AND form_enabled = 1 AND COALESCE(active, 1) = 1").get(token);
    return row || null;
  }

  app.get("/f/:token", formPageLimiter, (req, res) => {
    // Ohne gültiges Token verhält sich der Pfad wie jeder unbekannte: „gibt es nicht“ in Sie-Form, kein leeres Gerüst.
    if (!customerByToken(req.params.token)) return sendNotFoundPage(res, { customer: true });
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.sendFile(path.join(__dirname, "public", "form.html"));
  });

  app.get("/api/public/form/:token", formPageLimiter, (req, res) => {
    const customer = customerByToken(req.params.token);
    if (!customer) return res.status(404).json({ error: "Dieses Meldeformular gibt es nicht (mehr)." });
    res.json({ customerName: customer.name, brandName: BRAND_NAME });
  });

  app.post("/api/public/form/:token", formPostLimiter, async (req, res) => {
    const customer = customerByToken(req.params.token);
    if (!customer) return res.status(404).json({ error: "Dieses Meldeformular gibt es nicht (mehr)." });
    const b = req.body || {};
    // Honeypot: das Feld "website" ist für Menschen unsichtbar. Ist es gefüllt, antworten wir
    // freundlich mit 200 — aber ohne Ticket und ohne Nummer, damit der Bot nichts lernt.
    if (typeof b.website === "string" && b.website.trim() !== "") return res.json({ ok: true });
    const v = V.validatePublicForm(b);
    if (v.error) return res.status(400).json({ error: v.error });
    if (!formTokenLimiter.consume(req)) {
      res.set("Retry-After", "3600");
      return res.status(429).json({ error: "Über dieses Formular kamen in der letzten Stunde zu viele Meldungen. Bitte später erneut versuchen oder anrufen." });
    }
    const value = {
      customerId: customer.id, contractId: null, title: v.value.subject, description: v.value.description, priority: v.value.priority,
      category: "Störung", assignee: null, reporterName: v.value.name, reporterEmail: v.value.email, dueAt: null,
    };
    const result = createTicket({ value, source: "formular", actor: null, now: Date.now() });
    if (result.error) return res.status(result.status).json({ error: result.error });
    announceNewTicket(result.ticket.id, null);
    // Die Meldung zählt immer; die Bestätigung an dieselbe (unbestätigte) Adresse nur dreimal je Stunde.
    if (formRecipientLimiter.consume(req)) {
      await notify("created", result.ticket, { signature: await signatureFor(result.ticket.assignee), statusUrl: await contactLinkFor(result.ticket) });
    }
    res.status(201).json({ ok: true, number: result.ticket.number, label: ticketLabel(result.ticket.number) });
  });

  // --- Öffentlicher Statuslink für den Melder -----------------------------------------------------
  // Wer den Link hat, sieht GENAU EIN Ticket: Nummer, Titel, Status als Wort und die öffentlichen
  // Kommentare. Keine internen Notizen, keine Zeiteinträge, keine Anhänge, kein Zuständiger, kein
  // anderer Kunde. Das Token wird per Datenbank-Lookup geprüft (kein Durchprobieren möglich), und
  // beide Routen sind rate-limitiert.
  const statusPageLimiter = rateLimiter({ windowMs: 60000, max: 60 });
  const statusPostLimiter = rateLimiter({ windowMs: 60000, max: 10 });

  // Wie beim Meldeformular: gehört das Ticket zu einem Kunden im Papierkorb, gibt es die Seite
  // nicht mehr — dieselbe 404 wie bei einem unbekannten Token.
  function ticketByPublicToken(token) {
    if (!token || token.length > 128) return null;
    const row = db.prepare("SELECT * FROM tickets WHERE public_token = ? AND deleted_at IS NULL").get(token) || null;
    if (!row || !VIS.isActiveCustomerId(db, row.customer_id)) return null;
    return row;
  }

  app.get("/t/:token", statusPageLimiter, (req, res) => {
    // Unbekanntes Token oder Kunde im Papierkorb: dieselbe „gibt es nicht“-Seite wie bei jedem anderen Pfad.
    if (!ticketByPublicToken(req.params.token)) return sendNotFoundPage(res, { customer: true });
    // Der Statuslink ist ein Geheimnis: keine Suchmaschine soll ihn aufnehmen.
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.sendFile(path.join(__dirname, "public", "status.html"));
  });

  app.get("/api/public/ticket/:token", statusPageLimiter, async (req, res) => {
    const ticket = ticketByPublicToken(req.params.token);
    if (!ticket) return res.status(404).json({ error: "Diesen Vorgang gibt es nicht (mehr)." });
    // Opus-Review portal-rechte: ein im Portal VERBORGENES Ticket (tickets.portal_hidden) zeigt auch
    // der Statuslink nicht -- nur Nummer und ein neutraler Hinweis, keine Inhalte, kein Formular.
    if (ticket.portal_hidden) {
      res.set("Cache-Control", "no-store");
      res.set("X-Robots-Tag", "noindex, nofollow");
      return res.json({ label: ticketLabel(ticket.number), hidden: true, brandName: BRAND_NAME, message: "Zu diesem Vorgang gibt es hier keine Details. Bei Fragen antworten Sie einfach auf unsere E-Mail oder rufen Sie uns an." });
    }
    // Kundenportal Schritt 4 ("Verzahnung"): ein Hinweis aufs Portal, aber NUR "hat dieser KUNDE
    // ein Portal" -- ob dieser konkrete Kontakt selbst Zugang hat, verrät die Statusseite nie (wer
    // den Statuslink hat, muss noch lange kein Portal-Kontakt sein).
    const statusCustomer = q.customer.get(ticket.customer_id);
    const portalAvailable = statusCustomer && statusCustomer.central_id
      ? await PORTAL_STATUS.customerHasPortal(statusCustomer.central_id, { baseUrl: CUSTOMERS_URL })
      : false;
    const comments = db
      .prepare("SELECT author, origin, origin_contact_id, body, created_at AS createdAt FROM ticket_comments WHERE ticket_id = ? AND internal = 0 ORDER BY created_at ASC, id ASC")
      .all(ticket.id);
    const names = userDisplayNames();
    const reporter = String(ticket.reporter_email || "").trim().toLowerCase();
    // Absender einer öffentlichen Nachricht, aus Sicht des Melders:
    //   „Sie"      — der Melder selbst (Statuslink oder Mail von seiner Adresse),
    //   BRAND_NAME — ein Mitarbeiter („Wir" statt eines Namens: der Melder soll nicht sehen, welcher
    //                Techniker gerade dran ist; Anzeigename und Benutzername bleiben intern),
    //   „Weitere Person" — eine Mail von einer anderen Adresse mit [T-…] im Betreff ODER ein
    //                Portal-Kommentar eines ANDEREN Kontakts derselben Firma. Die darf auf keinen
    //                Fall unter dem Firmennamen erscheinen, sonst könnte jeder, der eine
    //                Ticketnummer kennt, dem Melder Nachrichten „von uns" unterschieben.
    // Review 2026-09-24, Befund 2: ein Portal-Kommentar (origin='portal') trägt einen lesbaren
    // Kontaktnamen als author ("Max Mustermann") -- die alte Heuristik unten ("kein @, nicht
    // 'melder' ⇒ Mitarbeiter") hätte ihn fälschlich als BRAND_NAME ausgegeben. origin='portal' wird
    // deshalb VOR der Heuristik behandelt und niemals als Mitarbeiter ausgegeben: „Sie", wenn der
    // Verfasser (origin_contact_id, Migration 18) derselbe Kontakt ist, der als Ansprechpartner am
    // Ticket hängt (contact_central_id) -- sonst „Weitere Person" (ein Kollege hat über das Portal
    // geantwortet, ist aber nicht der Melder dieses Vorgangs).
    const senderLabel = (author, origin, originContactId) => {
      if (origin === "mail_unverified") return "Absender nicht bestätigt";
      if (origin === "portal") {
        if (originContactId && ticket.contact_central_id && String(originContactId) === String(ticket.contact_central_id)) return "Sie";
        return "Weitere Person";
      }
      const a = String(author || "").trim().toLowerCase();
      if (a === "melder" || (reporter && a === reporter)) return "Sie";
      if (names.has(author) || !a.includes("@")) return BRAND_NAME;
      return "Weitere Person";
    };
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.json({
      label: ticketLabel(ticket.number),
      title: ticket.title,
      description: ticket.description,
      // Status immer als Wort — die Statusseite hat keine Legende und keine Farbdeutung.
      status: ticket.status,
      statusWord: STATUS_WORDS[ticket.status] || ticket.status,
      closed: ticket.status === "geloest" || ticket.status === "geschlossen",
      createdAt: ticket.created_at,
      updatedAt: ticket.updated_at,
      brandName: BRAND_NAME,
      portalAvailable,
      comments: comments.map((c) => ({
        von: senderLabel(c.author, c.origin, c.origin_contact_id),
        body: c.body,
        createdAt: c.createdAt,
      })),
    });
  });

  app.post("/api/public/ticket/:token", statusPostLimiter, async (req, res) => {
    const ticket = ticketByPublicToken(req.params.token);
    if (!ticket || ticket.portal_hidden) return res.status(404).json({ error: "Diesen Vorgang gibt es nicht (mehr)." });
    const b = req.body || {};
    // Honeypot wie im Meldeformular: gefüllt → freundliche 200, aber ohne Kommentar.
    if (typeof b.website === "string" && b.website.trim() !== "") return res.json({ ok: true });
    const v = V.validatePublicReply(b);
    if (v.error) return res.status(400).json({ error: v.error });
    const now = Date.now();
    // Tiefe-Audit A3 Paket 4: dieselbe Regel wie Mail und Portal (onCustomerReply oben).
    const reply = onCustomerReply(ticket, {
      channel: "statuslink",
      now,
      insertComment: (ticketId) => db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, 'melder', ?, 0, ?)").run(ticketId, v.value.body, now).lastInsertRowid,
      eventPayload: { quelle: "formular" },
    });
    const updated = q.ticket.get(reply.ticketId);
    if (reply.followUp) announceNewTicket(reply.ticketId, null);
    else await N.notifyTicket(db, { ticket: updated, kind: "comment", event: N.EVENTS.customerReply, text: "Antwort des Melders über den Statuslink", actor: null, url: ticketUrl(updated), now });
    res.status(201).json({ ok: true });
  });

  // --- Assistent ------------------------------------------------------------------------------------
  // Propose-then-confirm nach dem Muster aus doku/server.js: hier entsteht nur ein Vorschlag, die
  // Ausführung macht das Widget danach über die normale REST-Schnittstelle. Ohne
  // ANTHROPIC_API_KEY antwortet der Endpunkt mit 503 und einer Meldung statt mit einem 500.
  const assistantLimiter = rateLimiter({ windowMs: 60000, max: 15 });
  let anthropicClient = null;
  // Standardweg: das Anthropic-SDK. Die Tests ersetzen ihn über app.setAssistantModel().
  let callAssistantModel = async (request) => {
    if (!anthropicClient) {
      const Anthropic = require("@anthropic-ai/sdk");
      anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    }
    const msg = await anthropicClient.messages.create(request);
    return (msg.content && msg.content[0] && msg.content[0].text) || "";
  };
  app.setAssistantModel = (fn) => { callAssistantModel = fn; };

  // Lesende Suche für die Aktion „Ticket suchen" — läuft serverseitig, es gibt nichts zu bestätigen.
  // `visibleSql`: Ticket-Sichtbarkeit des Nutzers (PERMISSIONS.visibilitySqlInline, Audit G1);
  // `scope`: Kundenkreis des Nutzers (Pflicht, req.scope).
  function assistantSearch(query, visibleSql, scope) {
    const like = `%${query}%`;
    const numeric = query.replace(/^t-?/i, "");
    const rows = db
      .prepare(
        `SELECT t.id, t.number, t.title, t.status FROM tickets t
          WHERE (t.title LIKE ? OR t.description LIKE ? OR t.reporter_name LIKE ? OR CAST(t.number AS TEXT) = ?)
            AND t.deleted_at IS NULL AND ${VIS.activeCustomerSql("t.customer_id", scope)}${visibleSql || ""}
          ORDER BY t.updated_at DESC LIMIT 20`
      )
      .all(like, like, like, numeric);
    return {
      count: rows.length,
      items: rows.slice(0, 5).map((r) => ({ label: ticketLabel(r.number), title: r.title, statusWord: STATUS_WORDS[r.status] || r.status })),
    };
  }

  // Profil für shared/assistant-widget.js (Vertrag 2.4). Öffentlich im Sinne von „hinter SSO wie
  // jede andere Route": es steht nichts darin, was nicht ohnehin in der Oberfläche steht.
  app.get("/api/assistant/profile", (req, res) => res.json(assistant.PROFILE));

  // Zugang der lesenden Fähigkeiten zu GENAU EINEM Ticket plus die Adressen der Nachbarmodule.
  // Mehr sieht das Modell bei diesen Fähigkeiten nicht (kein Kundenverzeichnis, keine Fremdtickets).
  // Der Kundenkreis kommt je Anfrage dazu (unten, req.scope).
  const assistantRead = {
    links: { runbooks: `https://runbooks.${DOMAIN}`, know: `https://know.${DOMAIN}` },
  };

  // Sammel-Katalog des Assistenten (Paket P5, Welle A): serverseitig vom Kundenstamm für den
  // angemeldeten Nutzer (Dienst-Token, Allowlist tickets in customers/lib/caller-auth.js), kurz
  // gecacht. Ein Feld `assistantCatalog` im Browser-Request wird ignoriert. Tests ersetzen die
  // Quelle über app.setAssistantCatalog(fn), fn(user) → Katalog.
  const assistantCatalogClient = ASSISTANT_HANDOFF.createCatalogClient({ app: "tickets" });
  let loadAssistantCatalog = (user) => assistantCatalogClient.forUser(user.username, user.groups);
  app.setAssistantCatalog = (fn) => { loadAssistantCatalog = fn; };

  app.post("/api/assistant/interpret", assistantLimiter, async (req, res) => {
    if (!anthropicGuard.requireConfigured(req, res)) return;
    const body = req.body || {};
    let catalog = [];
    try {
      catalog = await loadAssistantCatalog(authUser(req));
    } catch {
      catalog = [];
    }
    // Der Assistent sieht nur, was der Nutzer auch über /api/tickets sieht (Audit G1): Liste, Suche
    // und das Laden einzelner Tickets laufen durch dieselbe Sichtbarkeitsregel.
    const username = authUser(req).username;
    const visibleSql = PERMISSIONS.visibilitySqlInline(req, username);
    const visibleRow = db.prepare("SELECT assignee, created_by FROM tickets WHERE id = ? AND deleted_at IS NULL");
    // Kundenkreis (Spec 4.5): Kundenliste, Tickets, Suche und das Laden einzelner Tickets nur aus dem
    // Kreis des Nutzers. Vorgeschlagene Handlungen laufen danach über die normalen Routen (Riegel).
    const scope = req.scope;
    const read = {
      ...assistantRead,
      loadTicket: (ticketId) => (PERMISSIONS.ticketVisible(req, visibleRow.get(Number(ticketId)), username) ? assistant.buildTicketContext(db, ticketId, { scope }) : null),
    };
    const result = await assistant.interpret({
      message: body.message,
      history: body.history,
      ctx: assistant.buildContext(db, { visibleSql, scope }),
      brandName: BRAND_NAME,
      callModel: callAssistantModel,
      runSearch: (query) => assistantSearch(query, visibleSql, scope),
      read,
      // Sammel-Katalog vom Kundenstamm (oben): wird hier noch einmal vollständig geprüft; der Host
      // entsteht aus Slug + DOMAIN, nie aus einer Antwort oder dem Request.
      handoff: { entries: ASSISTANT_HANDOFF.sanitizeCatalog(catalog), domain: DOMAIN },
      // Der zweite Modellaufruf nach einer nicht verwertbaren Antwort zählt im Mengenbegrenzer mit.
      retryAllowed: () => assistantLimiter.consume(req),
      // Geöffnetes Ticket (public/app.js, window.opsAssistantContext): nur eine Kennung, die
      // interpret() gegen die Liste im Prompt prüft — keine Berechtigung, nur Bezug.
      pageContext: body.pageContext,
    });
    res.status(result.status).json(result.body);
  });

  // --- E-Mail-Eingang ------------------------------------------------------------------------------
  // Alles, was lib/mail-inbound.js an Datenbank und Dateisystem braucht, steckt in diesen Haken.
  // Die Regeln (Dublette, Auto-Antwort, Betreff mit Ticketnummer) liegen dort und werden in den
  // Tests ohne Postfach geprüft — über `app.processInboundMail()` läuft dieselbe Verdrahtung.
  const mailHooks = {
    checkFile: (file) => A.checkFile(file),
    findMessage: (messageId) => db.prepare("SELECT * FROM mail_messages WHERE message_id = ?").get(messageId) || null,
    recordMessage: ({ messageId, ticketId, commentId, from, subject, outcome, mailboxId }) => {
      db.prepare("INSERT OR IGNORE INTO mail_messages (message_id, ticket_id, comment_id, direction, from_email, subject, outcome, created_at, mailbox_id) VALUES (?, ?, ?, 'in', ?, ?, ?, ?, ?)")
        .run(messageId, ticketId || null, commentId || null, from || null, subject || null, outcome, Date.now(), mailboxId || null);
    },
    // Postfächer (lib/mailboxes.js): Ziel der Mail über die Empfängeradresse, eigene Adressen für den
    // Schleifenschutz und das Routing (Regeln + Vorgaben des Postfachs, geprüft gegen den Bestand).
    findMailboxByRecipients: (addresses) => MB.findByRecipients(db, addresses),
    ownMailboxAddresses: () => [...MB.ownAddresses(db)],
    routeMail: ({ mailbox, from, subject }) => sanitizeRoute(MB.decideRoute(MB.listRules(db), mailbox, { from, subject })),
    // Papierkorb: eine Antwort auf ein Ticket eines gelöschten Kunden hängt sich NICHT wieder an
    // dieses Ticket — die Mail landet stattdessen als neuer Vorgang beim Sammelkunden und damit
    // vor Augen, statt einen gelöschten Kunden stillschweigend weiterzuführen.
    findTicketByNumber: (number) => {
      const row = db.prepare("SELECT * FROM tickets WHERE number = ? AND deleted_at IS NULL").get(number) || null;
      return row && VIS.isActiveCustomerId(db, row.customer_id) ? row : null;
    },
    // Review 2026-09-24, Befund 3: "gehört der Absender zu diesem Ticket/Kunden?" -- Melder selbst,
    // ein Kontakt des Kunden, oder dieselbe Domain wie ein Kontakt des Kunden. Ohne Treffer bleibt
    // die Mail bei Fall 1 (Ticketnummer im Betreff) unangehängt -- server.js legt dann ein neues,
    // nicht zugeordnetes Ticket an (mismatchedNumber).
    senderBelongsToTicket: (ticket, fromAddress) => {
      const email = String(fromAddress || "").trim().toLowerCase();
      if (!email) return false;
      if (ticket.reporter_email && String(ticket.reporter_email).trim().toLowerCase() === email) return true;
      const customer = q.customer.get(ticket.customer_id);
      if (!customer || !customer.central_id) return false;
      // Opus-Review portal-rechte: dieselbe Domain zählt nur bei einer Firmendomain -- bei
      // Freemail (gmail.com, web.de …, Liste aus lib/customer-lookup.js) wäre das jeder Fremde.
      const domain = email.split("@")[1] || "";
      const domainCounts = !!domain && !GENERIC_DOMAINS.has(domain);
      const contacts = sync.listContacts(customer.central_id).filter((c) => c && !c.deletedAt && c.email);
      for (const c of contacts) {
        const cEmail = String(c.email).trim().toLowerCase();
        if (cEmail === email) return true;
        if (domainCounts && cEmail.split("@")[1] === domain) return true;
      }
      return false;
    },
    lookupCustomer: async (email) => {
      const hit = await lookupCustomerByEmail(db, email, {
        baseUrl: CUSTOMERS_URL,
        pull: CENTRAL_READY ? () => sync.pull() : undefined,
      });
      // Ein Treffer auf einen Kunden im Papierkorb gilt als kein Treffer.
      if (hit && hit.customerId && !VIS.isActiveCustomerId(db, hit.customerId)) return null;
      return hit;
    },
    unassignedCustomerId: () => unassignedCustomerId(db),
    createTicketFromMail: ({ customerId, title, description, reporterName, reporterEmail, lookupSource, mxAuthenticated, mismatchedNumber, mailbox = null, route = null, folded = null, full = null }) => {
      const now = Date.now();
      // Kundenportal Schritt 3: "contact_central_id auch beim Mail-Eingang setzen, wenn die
      // Absenderadresse genau einem Kontakt des Ticket-Kunden entspricht (sonst leer)". Die
      // Kontaktliste kommt aus dem Sync-Cache (lib/customers-sync.js, byte-identisch das, was der
      // Kundenstamm zuletzt geliefert hat) — kein zusätzlicher Netzaufruf je Mail.
      //
      // Review 2026-09-24, Befund 3: NUR, wenn der eigene Mail-Eingang die Echtheit des Absenders
      // bestätigt hat (Authentication-Results dmarc=pass bzw. passendes dkim=pass, siehe
      // lib/mail-inbound.js mxAuthenticated()) -- sonst könnte jede gefälschte Absenderadresse sich
      // als Kontakt ausgeben (contact_central_id steuert die Portal-Sichtweite "own"). Ohne
      // verlässlichen Header bleibt die Zuordnung leer, ein Techniker ordnet manuell zu.
      const contactCentralId = mxAuthenticated ? matchingContactCentralId(customerId, reporterEmail) : null;
      const value = {
        customerId, contractId: null, title, description, priority: (route && route.priority) || "normal", category: (route && route.category) || "Störung",
        assignee: null, reporterName, reporterEmail, dueAt: null, tagIds: [], templateId: null, contactCentralId,
        teamId: (route && route.teamId) || null,
      };
      const result = createTicket({ value, source: "email", actor: null, now });
      if (result.error) {
        console.error("tickets: Ticket aus E-Mail konnte nicht angelegt werden:", result.error);
        return null;
      }
      // Postfach und gekürzter Text am Ticket festhalten: Antworten gehen von diesem Postfach raus; das
      // Original bleibt vollständig erhalten, der abgetrennte Teil ist einklappbar.
      if (mailbox || folded) {
        db.prepare("UPDATE tickets SET mailbox_id = ?, description_folded = ?, description_full = ? WHERE id = ?").run(mailbox ? mailbox.id : null, folded, full, result.ticket.id);
        result.ticket = q.ticket.get(result.ticket.id);
      }
      addEvent(result.ticket.id, null, "mail_in", { kunde: lookupSource, ...(mailbox ? { postfach: mailbox.name } : {}), ...(route && route.ruleName ? { regel: route.ruleName } : {}) }, now);
      // Befund 3, Fall 1: der Betreff nannte eine Ticketnummer, der Absender gehörte aber nicht zu
      // jenem Ticket -- sichtbarer Hinweis im Verlauf DIESES neuen Tickets, damit ein Techniker den
      // Zusammenhang nachvollziehen kann, statt die Nummer stillschweigend zu verwerfen.
      if (mismatchedNumber != null) addEvent(result.ticket.id, null, "mail_in_mismatch", { betreffNummer: mismatchedNumber }, now);
      announceNewTicket(result.ticket.id, null);
      return result.ticket;
    },
    // Tiefe-Audit A3 Paket 4: dieselbe Regel wie Statuslink und Portal (onCustomerReply). Die
    // Antwort kann an einem Folgevorgang landen -- lib/mail-inbound.js hängt die Anhänge deshalb an
    // das zurückgegebene ticketId, nicht an das aus dem Betreff.
    addComment: ({ ticketId, body, author, verified = true, folded = null, full = null }) => {
      const keepOriginal = (commentId) => {
        if (folded) db.prepare("UPDATE ticket_comments SET body_folded = ?, body_full = ? WHERE id = ?").run(folded, full, commentId);
        return commentId;
      };
      const now = Date.now();
      const ticket = q.ticket.get(ticketId);
      // Absender nicht authentifiziert (lib/mail-inbound.js mxAuthenticated): nur anhängen, als
      // "nicht verifiziert" markiert (origin 'mail_unverified', Ereignis im Verlauf) -- keine
      // Statusänderung, keine Wiedereröffnung, kein Folgevorgang, keine Friständerung.
      if (ticket && verified === false) {
        const id = db.transaction(() => {
          const info = db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, body, internal, created_at) VALUES (?, ?, 'mail_unverified', ?, 0, ?)").run(ticketId, author, body, now);
          db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticketId);
          addEvent(ticketId, null, "mail_unverified", {}, now);
          return info.lastInsertRowid;
        })();
        N.notifyTicket(db, { ticket: q.ticket.get(ticketId), kind: "mail", text: "Antwort per E-Mail eingegangen (Absender nicht verifiziert)", actor: null, url: ticketUrl(ticket), now })
          .catch((err) => console.error("tickets: Benachrichtigung zur E-Mail fehlgeschlagen:", err.message));
        keepOriginal(id);
        return { id, ticketId };
      }
      if (!ticket) {
        const info = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 0, ?)").run(ticketId, author, body, now);
        return { id: keepOriginal(info.lastInsertRowid), ticketId };
      }
      const reply = onCustomerReply(ticket, {
        channel: "mail",
        now,
        insertComment: (id) => db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 0, ?)").run(id, author, body, now).lastInsertRowid,
      });
      // Die Benachrichtigungszeilen schreibt notifyTicket noch synchron; nur der Mailversand
      // danach ist asynchron und darf den Abruf nicht aufhalten.
      if (reply.followUp) {
        announceNewTicket(reply.ticketId, null);
      } else {
        N.notifyTicket(db, { ticket: q.ticket.get(reply.ticketId), kind: "mail", text: "Antwort per E-Mail eingegangen", actor: null, url: ticketUrl(ticket), now })
          .catch((err) => console.error("tickets: Benachrichtigung zur E-Mail fehlgeschlagen:", err.message));
      }
      return { id: keepOriginal(reply.commentId), ticketId: reply.ticketId };
    },
    saveAttachment: ({ ticketId, commentId, filename, mime, size, content }) =>
      storeBuffer({ ticketId, commentId, filename, mime, size, content, uploadedBy: null }),
    // Nutzerentscheidung 2026-09-24 (Inhaltsprüfung Magic Bytes): ein Mail-Anhang, dessen Bytes
    // nicht zur behaupteten Endung passen, wird weggelassen statt die ganze Mail zu verwerfen --
    // hier landet stattdessen ein sichtbarer Hinweis im Ticketverlauf (lib/mail-inbound.js
    // ruft dies je abgelehntem Anhang auf, siehe usableAttachments()/handleMail() dort).
    noteAttachmentRejected: ({ ticketId, filename }) => addEvent(ticketId, null, "mail_attachment_rejected", { filename }, Date.now()),
    // Eingangsbestätigung nur, wenn SMTP eingerichtet ist — sonst passiert schlicht nichts.
    // Läuft im HINTERGRUND (followUps): handleMail wartet nicht auf den Mailserver. Sonst hinge
    // die Antwort an settings am Versand — bei einem langsamen Server liefe settings' 30-s-Grenze
    // ab, die Nachricht käme erneut (Sicherheitsreview 2026-09-23). Dasselbe gilt für den
    // eigenen IMAP-Abruf, der so nicht an einem hängenden SMTP-Server stehen bleibt.
    confirm: (ticket) => {
      const mailbox = mailboxCtx(ticket);
      if (!emailAvailable() && !(mailbox && mailbox.smtp)) return;
      const p = (async () => {
        const sent = await notify("created", ticket, { mailbox, signature: await signatureFor(ticket.assignee, mailbox), statusUrl: await contactLinkFor(ticket) });
        if (sent && sent.messageId) {
          try {
            db.prepare("INSERT OR IGNORE INTO mail_messages (message_id, ticket_id, direction, from_email, subject, outcome, created_at) VALUES (?, ?, 'out', ?, ?, 'bestaetigung', ?)")
              .run(sent.messageId, ticket.id, (mailbox && mailbox.smtp ? mailbox.address : fromAddress()) || null, `[${ticketLabel(ticket.number)}] ${ticket.title}`, Date.now());
          } catch (err) {
            console.error("tickets: Bestätigungsmail konnte nicht protokolliert werden:", err.message);
          }
        }
      })()
        .catch((err) => console.error(`tickets: Eingangsbestätigung zu ${ticketLabel(ticket.number)} fehlgeschlagen:`, (err && err.message) || err))
        .finally(() => followUps.delete(p));
      followUps.add(p);
    },
  };
  app.mailHooks = mailHooks;
  app.processInboundMail = (mail, opts) => inbound.handleMail(mail, mailHooks, opts);
  // Ein Durchlauf über alle Postfächer (Tests; im Betrieb ruft der Takt in start() dasselbe auf).
  app.pollMailboxes = () => mailboxPoll.pollAll(db, mailHooks, mailboxDeps);

  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Nicht gefunden" });
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here carries internal detail that must not reach a client.
  // Logged is only the stack, not the error object: body-parser hangs the raw request body
  // (Melder-Daten aus dem öffentlichen Formular) as `err.body` onto parse errors.
  // Kundenkreis: req.scope.require() wirft ScopeDeniedError → dieselbe 404 wie der Riegel.
  app.use(scopes.errorHandler());
  app.use((err, req, res, next) => {
    console.error("Unhandled route error:", (err && err.stack) || err);
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    const message = status === 500 ? "Interner Fehler" : "Ungültige Anfrage.";
    if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
      return res.status(status).json({ error: message });
    }
    res.status(status).type("text/plain").send(message);
  });

  return app;
}

function start() {
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });
  // Eine Ausnahme außerhalb jeder Anfrage (z. B. in einem Bibliotheks-Rückruf) hinterlässt einen
  // undefinierten Zustand: protokollieren und geordnet beenden — Docker startet den Dienst neu.
  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception — tickets beendet sich und wird neu gestartet:", err);
    process.exit(1);
  });
  // Im Stack immer 3000; PORT nur für die lokale Prüfung, wenn 3000 schon belegt ist.
  const PORT = Number(process.env.PORT) || 3000;
  const app = createApp();
  // Paket H1, Datenschritt zu Migration 55: Monatsberichte aus der Datenbank in Dateien verschieben
  // (mehrfach ausführbar; ein Fehler lässt den BLOB stehen) und danach täglich verwaiste Dateien
  // abräumen (z. B. nach dem endgültigen Löschen eines Kunden). Nie den Start verhindern.
  const reportFilesJob = () => {
    try {
      const m = REPORT_FILES.moveBlobs(getDb());
      if (m.moved) console.log(`tickets: ${m.moved} Monatsbericht(e) aus der Datenbank in ${REPORT_FILES.reportsDir()} verschoben`);
      const swept = REPORT_FILES.sweepOrphans(getDb());
      if (swept) console.log(`tickets: ${swept} verwaiste Monatsbericht-Datei(en) entfernt`);
    } catch (err) {
      console.error("tickets: Ablage der Monatsberichte:", err.message);
    }
  };
  reportFilesJob();
  setInterval(reportFilesJob, 24 * 3600 * 1000).unref();
  // Der Mail-Abruf ordnet Absender ueber den Ansprechpartner-Cache zu: erst abrufen, wenn er voll ist.
  const contactsReady = serviceAuth.canCall("customers") && app.customerSync ? () => app.customerSync.ensureContacts() : undefined;
  // E-Mail-Abruf nur, wenn ein IMAP-Host gesetzt ist. Der Timer ist unref'd: er hält den Prozess
  // nicht am Leben und verhindert kein sauberes Beenden.
  if (inbound.imapConfigured()) {
    inbound.startPolling(app.mailHooks, { ready: contactsReady });
    console.log("tickets: E-Mail-Eingang aktiv (Abruf alle 60 s)");
  }
  // Eingerichtete Postfächer (Verwaltung → E-Mail-Eingang): je aktivem IMAP-Postfach ein Abruf im
  // Minutentakt; ohne Postfach-Zeile passiert nichts.
  mailboxPoll.startMailboxPolling(getDb(), app.mailHooks, { ready: contactsReady });
  // Zentraler Konnektor (settings): Zustand im Minutentakt merken, damit emailAvailable() ohne
  // Netzaufruf antworten kann. Mit eigenem Umgebungs-SMTP unnötig, aber harmlos.
  if (!envSmtpAvailable()) startCentralStatusPolling();
  // Firmenangaben (Geschäftszeiten, Feiertage, Signatur, Anschrift) aus settings: sofort und alle
  // 5 Minuten; ohne Antwort gilt der zuletzt gespeicherte Stand.
  app.companySource.start();
  // Nahtstellen R3 (S2-Audit Bug 7): ohne dieses Geheimnis erreicht keine Meldung den zentralen
  // Posteingang — und eine zweite, lokale Glocke gibt es seit shell-ux nicht mehr.
  if (!N.inboxReachable()) console.warn("tickets: Dienst-Schlüssel SERVICE_KEY_TICKETS fehlt — Meldungen (Zuweisung, Kundenantwort, Termine, SLA) erreichen den zentralen Posteingang nicht.");
  // Minutenjob: fällige Wartungspläne und Regeln mit Auslöser „inaktiv". Ebenfalls unref'd — er
  // hält den Prozess nicht am Leben und blockiert kein sauberes Beenden. Ein Fehler wird geloggt
  // und der nächste Durchlauf versucht es erneut; der Dienst darf daran nie sterben.
  setInterval(() => {
    app.runMinuteJob().catch((err) => console.error("tickets: Minutenjob fehlgeschlagen:", err.message));
  }, 60000).unref();
  // Webhooks: alle 5 s neue Ereignisse einsammeln und fällige Zustellungen senden; stündlich aufräumen.
  setInterval(() => {
    app.webhooks.tick().catch((err) => console.error("tickets: Webhook-Takt fehlgeschlagen:", err.message));
  }, 5000).unref();
  // Ereignis-Relais: Zuweisungen und Kommentare → ticket.assigned/ticket.commented (lib/stack-relay.js).
  setInterval(() => { app.stackRelay.tick(); }, 15000).unref();
  setInterval(() => {
    try { app.webhooks.prune(); app.publicApi.store.prune(); } catch (err) { console.error("tickets: Aufräumen API/Webhooks fehlgeschlagen:", err.message); }
  }, 3600000).unref();
  // Gerätezählungen: stündlich prüfen, tatsächlich gezählt wird höchstens einmal am Tag.
  setInterval(() => {
    app.runUnitCountJob().catch((err) => console.error("tickets: Gerätezählung fehlgeschlagen:", err.message));
  }, 3600000).unref();
  // Vertragsablauf-Erinnerungen: stündlich prüfen, gesendet wird höchstens einmal am Tag (ab 06:00 Berlin).
  setInterval(() => {
    app.runContractReminderJob().catch((err) => console.error("tickets: Vertragsablauf-Erinnerung fehlgeschlagen:", err.message));
  }, 3600000).unref();
  // Wiederkehrende Störungen (Paket D2): stündlich prüfen, neu bewertet wird höchstens einmal am Tag.
  setInterval(() => {
    app.runRecurrenceJob().catch((err) => console.error("tickets: Tageslauf wiederkehrende Störungen fehlgeschlagen:", err.message));
  }, 3600000).unref();
  return app.listen(PORT, () => console.log(`tickets listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start, authUser, headerUtf8 };
