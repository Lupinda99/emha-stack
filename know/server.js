require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "know" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Pool } = require("pg");
const Anthropic = require("@anthropic-ai/sdk");
const PDFDocument = require("pdfkit");
const ExcelJS = require("exceljs");
const { pdfToText } = require("./lib/pdfText");
const { parseModelJson } = require("./lib/llmJson");
const {
  normalizeVisibility,
  visibilityFilterClause,
  normalizeCustomerCentralId,
  customerScopeClause,
  resolveCustomerScope,
} = require("./lib/visibility");
const { planCustomerLinks, centralIdForName } = require("./lib/customerLink");
const { parseSearchQuery } = require("./lib/search");
const { validateLinkTarget, dedupeAppend } = require("./lib/links");
const { TEMPLATES, TEMPLATE_KEYS, getTemplate } = require("./lib/templates");
// Export-Paket der Kundenakte (Paket P13): Vertrag in lib/customer-export-kit.js.
const EXPORT_KIT = require("@emha/stack-core/customer-export-kit");
const { migratePostgres } = require("@emha/stack-core/migrate");
const { appName } = require("@emha/stack-core/app-names");
const { buildKnowExport } = require("./lib/customerExport");
const { buildConfidencePhrase } = require("./lib/confidence");
const { generateToken, validateExpiresInDays, shareLinkStatus, shareScopeChanged, revokeOpenLinks, hasOpenLink, OPEN_LINK_LOCKED } = require("./lib/shareLinks");
const { createPortalStore, validateSection, validateItem, canModify, canReorder, canSee, LIMITS: PORTAL_LIMITS } = require("./lib/portal");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const { loadHandbook, tableOfContents, chapterPayload, searchHandbook } = require("./lib/handbook");
const { renderMarkdown, mdEscapeHtml } = require("./public/markdown.js");
const rateLimit = require("./lib/rateLimit");
const anthropicGuard = require("./lib/anthropicGuard");
const { createCustomersProxy, normalizeCustomerName } = require("./lib/customersProxy");
const { purgeCustomerEntries } = require("./lib/customerPurge");
const { TRASH_MESSAGE, trashFilterClause, isTrashedRow, withoutTrashed, hiddenIds, presentRow } = require("./lib/customerTrash");
const { createInternalAuthMiddleware, internalCallersFor, buildSummaryWhere, summaryUrl, searchEntryUrl } = require("./lib/customersInternal");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const { buildAttentionItems } = require("./lib/attention");
const knowEvents = require("./lib/know-events");
const { PERMS } = require("./lib/permissions");
const OBJECT_REF = require("@emha/stack-core/object-ref");
const RELATED = require("./lib/related");
const { isEntryOwner } = require("./lib/owner");
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
const { createCustomerPortalRouter, releaseSnapshotSql, portalChanged, keepPortalSql } = require("./lib/customer-portal");
const { normalizeHelpful } = require("./lib/feedback");
const { sameOriginGuard } = require("@emha/stack-core/sameOrigin");
const { decodeUploadName } = require("./lib/uploadName");
const { normalizeStructured, normalizeAssistantAnswer, validateEntryInput } = require("./lib/entryInput");
const { validateTicketPayload, buildRawInput, fallbackStructured, ticketEntryPlacement } = require("./lib/ticketEntry");
const { reviewDueSql } = require("./lib/review-due");
// "Verwendet in Tickets" (Ausbau-Runde 2026-09-24 "Rückverweise"): fragt tickets' internen
// Endpunkt live an, siehe lib/ticketsInternal.js.
const ticketsInternal = require("./lib/ticketsInternal");

// Whitelabel: eine Installation läuft unter ihrer eigenen Domain/ihrem eigenen Namen statt fest
// verdrahtetem "emha.app" (siehe docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md).
const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für PDFs/Druckansichten (lib/stack-branding.js, Kopie von settings/client/).
const { createBranding, drawLogos } = require("@emha/stack-core/stack-branding");
const { headerUtf8, appLock } = require("@emha/stack-core/http");
const branding = createBranding({ app: "know" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// Express 4 fängt eine abgelehnte Zusage aus einem async-Handler nicht: die Anfrage hängt dann
// stillschweigend, statt sauber mit 500 zu scheitern. Einmal hier, vor jeder Routenregistrierung,
// werden die Routenmethoden umhüllt, damit jede Ablehnung bei der Fehler-Middleware am Dateiende
// landet (gleiche Bauart wie in doku).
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

// Jeder dieser Pfadparameter ist eine SERIAL-Spalte (entries, attachments, entry_versions,
// share_links). Ohne Prüfung landet "abc" oder "1;DROP" als Bind-Parameter bei Postgres, das mit
// "invalid input syntax for type integer" antwortet — im Log ein 500 je Anfrage und für den Client
// ein unverständlicher Fehler. Hier einmal, statt in 20 Routen: 400 mit klarer Meldung. `token`
// (share_links) und `category` (review_intervals) sind Text und bleiben ungeprüft.
const INT_ID_MAX = 2147483647; // Postgres integer
const INT_ID_PARAMS = ["id", "linkedId", "versionId", "attachmentId", "linkId"];
for (const name of INT_ID_PARAMS) {
  app.param(name, (req, res, next, value) => {
    if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > INT_ID_MAX) {
      if (req.path.startsWith("/api/")) return res.status(400).json({ error: "Ungültige ID." });
      return res.status(400).type("text/plain").send("Ungültige ID.");
    }
    next();
  });
}

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));
// Bereitschaft getrennt von Lebendigkeit (Masterplan Kap. 158): ohne Datenbank kein Verkehr.
app.get("/readyz", async (req, res) => {
  try {
    await Promise.race([pool.query("SELECT 1"), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 2000))]);
    res.status(200).send("ready");
  } catch {
    res.status(503).send("db");
  }
});

// --- Zentraler Kundenstamm: Cockpit-Endpunkt + KB-Suche für andere Apps ---
// Diese beiden Pfade werden nicht von einem Menschen über die SPA aufgerufen, sondern vom
// Kundenstamm-Dienst (Cockpit-Kachel in dessen Kundenakte) bzw. von tickets (KB-Vorschläge beim
// Erfassen eines Tickets). Sie prüfen NUR Dienst-Tokens, nicht das INTERNAL_SECRET
// dieser App (siehe docs/superpowers/specs/2026-09-21-kundenstamm-design.md, "Kunden-Cockpit") --
// deshalb VOR der allgemeinen Internal-Auth-Sperre weiter unten registriert: alles, was hier
// fertig beantwortet wird (auch eine Absage), erreicht diese nie.
const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
// Für Deep-Links in Cockpit-Kacheln/KB-Vorschlägen zurück in diese App -- gleiche Vorgabe wie beim
// Kundenstamm selbst (siehe docs/module/customers.md), Fallback auf DOMAIN oben.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `https://know.${DOMAIN}`).replace(/\/+$/, "");
const customersProxy = createCustomersProxy({ baseUrl: CUSTOMERS_URL });
// Kennungen der Kunden im zentralen Papierkorb (60 s Cache; leer, wenn der Kundenstamm fehlt).
function trashedIds() {
  return customersProxy.trashedIds();
}
// Öffentliche Freigabelinks (Audit E6): Kunde im Papierkorb → gesperrt; Papierkorb-Stand seit dem
// Start noch nie geladen → kundenbezogene Einträge ebenfalls gesperrt (fail-closed). Listen und
// Oberfläche bleiben bei trashedIds() (nichts ausblenden, wenn unbekannt).
async function publicTrashBlocked(row) {
  const state = await customersProxy.trashState();
  if (row && row.customer_central_id && !state.loaded) return true;
  return isTrashedRow(row, state.ids);
}

// K1 (Tiefe-Runde 2026-09-26): Kundenbezug über die zentrale Kennung. Ein Kundenwunsch (Kennung aus
// dem Filter/Deep-Link/Console oder ein Name aus „kunde:“/Freitext) wird über das Kundenverzeichnis
// in Kennungen (inkl. zusammengeführter Quellen) und Namen (nur für Alteinträge ohne Kennung)
// aufgelöst — so bleiben Einträge nach Umbenennen/Zusammenführen im Filter und im Assistenten.
async function customerScopeFor({ centralId, name } = {}) {
  const dir = await customersProxy.directory();
  return resolveCustomerScope({ centralId, name }, dir, normalizeCustomerName);
}
// WHERE-Fragment für einen aufgelösten Kundenbezug; ohne Kundenwunsch der bisherige
// Sichtbarkeitsfilter (intern/alle) bzw. TRUE.
function scopeWhere(scope, visibility, paramOffset, prefix = "") {
  const clause = scope ? customerScopeClause(scope, paramOffset, prefix) : null;
  if (clause) return clause;
  const plain = visibilityFilterClause(null, visibility, paramOffset);
  return prefix && plain.sql !== "TRUE" ? { sql: plain.sql.replace(/\bvisibility\b/g, `${prefix}visibility`), params: plain.params } : plain;
}

// Kundenportal (Tiefe-Runde portal-inhalte, Audit A5 K2): Anleitungen und Handbuch-Kundenkapitel.
// Dienst-Token von portal + von customers signierter Kontext -- VOR der allgemeinen
// /api/internal-Sperre (Dienst-Token, Allowlist ohne portal), sonst käme das Portal nie durch. Einzelheiten
// und die Mandantengrenze: lib/customer-portal.js.
app.use(
  "/api/internal/portal",
  createCustomerPortalRouter({
    pool: { query: (...args) => pool.query(...args) },
    handbook: () => handbook,
    uploadDir: () => UPLOAD_DIR,
    streamEntryPdf: (res, entry, attachmentNames) => streamEntryPdf(res, entry, attachmentNames, { customerView: true }),
  })
);
app.use("/api/internal", createInternalAuthMiddleware(internalCallersFor));

// Ereignis-Rückgrat (2026-10-01): Zustand der Outbox und „Erneut zustellen" (Karte „Ereignisse" in
// settings über customers) — hinter derselben Sperre wie alle internen Routen.
{
  const outboxRoutes = knowEvents.outboxHandlers();
  app.get("/api/internal/events/outbox-status", (req, res) => (outboxRoutes ? outboxRoutes.status(req, res) : res.status(404).json({ error: "nicht gefunden" })));
  app.post("/api/internal/events/outbox-retry", (req, res) => (outboxRoutes ? outboxRoutes.retry(req, res) : res.status(404).json({ error: "nicht gefunden" })));
}

// Cockpit-Kachel im Kundenstamm: Anzahl KB-Einträge dieses Kunden + Link zurück in die gefilterte
// Liste. know hat keine lokale Kundentabelle (Variante B des Integrations-Auftrags) -- gezählt
// wird über customer_central_id (bereits verknüpfte Einträge) und optional zusätzlich per
// Namensabgleich (?name=), falls der Aufrufer den aktuellen Kundennamen mitschickt, damit auch
// noch unverknüpfte Alteinträge mitzählen.
app.get("/api/internal/customers/:centralId/summary", async (req, res) => {
  const centralId = req.params.centralId;
  const name = req.query.name;
  try {
    // Auch Einträge, die noch die Kennung eines inzwischen zusammengeführten Quellkunden tragen.
    const scope = await customerScopeFor({ centralId });
    const where = buildSummaryWhere(scope && scope.ids.length ? scope.ids : centralId, name);
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS count FROM entries WHERE ${where.sql}`, where.params);
    const count = rows[0]?.count || 0;
    // kind:"count" seit 2026-09-22 (Ops-Console-Vertrag 2.2, `kind ∈ ticket|device|alarm|backup|
    // license|runbook|contract|change|count`) -- ein reiner Zähler ohne genaueren Typ.
    res.json({
      items: [{ kind: "count", label: "KB-Einträge", value: count, url: summaryUrl(PUBLIC_BASE_URL, centralId, name) }],
    });
  } catch (err) {
    console.error("customers summary error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// Export-Paket der Kundenakte (Paket P13 on-offboarding): Einträge des Kunden als Markdown + JSON
// mit Anhängen (lib/customerExport.js). Die Sperre davor prüft das Dienst-Token; danach
// nur der Kundenstamm als Aufrufer, 3 Exporte je Kunde und Stunde (lib/customer-export-kit.js).
const exportCustomer = EXPORT_KIT.exportHandler({
  app: "know",
  version: require("./package.json").version,
  build: async (centralId, envelope) => {
    const scope = await customerScopeFor({ centralId }).catch(() => null);
    const scopeIds = scope && scope.ids && scope.ids.length ? scope.ids : [centralId];
    await buildKnowExport({ pool, scopeIds, uploadDir: UPLOAD_DIR }, envelope);
  },
});
app.get("/api/internal/export", (req, res) => exportCustomer(req, res));

// KB-Vorschläge für tickets beim Erfassen: dieselbe Volltextsuche wie /api/entries (Titel/Tags/
// Kontext/Lösung), aber nur die fünf besten Treffer und ohne Sichtbarkeitsfilter -- die interne
// API ist ohnehin nur für vertrauenswürdige Backends erreichbar, nie für Endnutzer direkt.
//
// NICHT FÜR DIE CONSOLE: bleibt für tickets unverändert (Vertrag/Sicherheitsbericht 2026-09-22,
// Abschnitt 3.2). Sobald ein Endnutzer über die Console (Command Palette) der Auslöser ist, muss
// derselbe Sichtbarkeitsfilter wie die Oberfläche gelten -- dafür gibt es die eigene Route
// GET /api/internal/console-search weiter unten. customers ruft für den Console-Fan-out
// ausschließlich diese, nie die hier.
//
// Audit C13 (2026-12-02): das Dienst-Token allein reicht nicht mehr. Der Aufrufer reicht den
// Endnutzer durch (X-Console-Actor = Benutzername, X-Console-Groups = Gruppen mit „|“); ohne
// tool-know (bzw. admins) und „Einträge lesen“ bleibt die Antwort leer — sonst war die Suche ein
// Orakel über alle KB-Titel für jeden doku-/tickets-Nutzer.
async function internalEndUserMay(req, permission = "know.lesen") {
  const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
  return RELATED.mayRead(headerUtf8(req, "X-Console-Actor"), groups, PERMS, permission);
}

const INTERNAL_SEARCH_LIMIT = 5;
app.get("/api/internal/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) return res.json({ items: [] });
  if (!(await internalEndUserMay(req))) return res.json({ items: [] });
  try {
    const trash = trashFilterClause(await trashedIds(), 3);
    const { rows } = await pool.query(
      `SELECT id, title,
              GREATEST(ts_rank_cd(search_tsv, websearch_to_tsquery('german', $1)), similarity(search_text, $1)) AS score
       FROM entries
       WHERE (search_tsv @@ websearch_to_tsquery('german', $1) OR search_text % $1 OR search_text ILIKE '%' || $1 || '%')
         AND ${trash.sql}
       ORDER BY score DESC
       LIMIT $2`,
      [q, INTERNAL_SEARCH_LIMIT, ...trash.params]
    );
    res.json({ items: rows.map((r) => ({ id: r.id, title: r.title, url: searchEntryUrl(PUBLIC_BASE_URL, r.id) })) });
  } catch (err) {
    console.error("internal search error", err);
    res.status(500).json({ error: "Suche fehlgeschlagen" });
  }
});

// Rückfall des doku-Assistenten (2026-09-24): ist eine Frage keine doku-Aktion, fragt doku hier die
// Wissensdatenbank. Vorher rief doku /api/assistant hinter der allgemeinen Sperre unten auf — ohne
// deren Geheimnis kam immer 403, der Rückfall lief also nie. Dieselbe Antwortlogik, geprüft wird
// wie bei den anderen Pfaden hier nur das Dienst-Token. Die Grenze gilt je aufrufender App
// und Person (X-Origin-App/X-Asked-By), damit ein Nutzer das Modellbudget nicht über doku umgeht.
function internalAsker(req) {
  const app = String(serviceAuth.callerApp(req) || "intern").replace(/[^a-z0-9-]/gi, "").slice(0, 20) || "intern";
  const who = headerUtf8(req, "X-Asked-By").slice(0, 200) || "unbekannt";
  return `${app}:${who}`;
}
app.post("/api/internal/assistant", express.json({ limit: "64kb" }), rateLimit.perUser(15, "assistant", internalAsker), async (req, res) => {
  // Audit C13: Antworten aus KB-Inhalten nur für Nutzer mit Leserecht in know.
  if (!(await internalEndUserMay(req))) {
    return res.json({ answer: "Für Wissen fehlt dir die Berechtigung.", found: false, sources: [] });
  }
  return answerAssistant(req, res, internalAsker(req));
});

// Console-Fan-out (2026-09-22, Ops-Console-Vertrag 1.1 + Sicherheitsbericht 3.2): eigene Route
// statt eines scope=-Parameters auf /api/internal/search oben, damit ein vergessenes Query-Flag
// niemals versehentlich den ungefilterten Pfad für einen Endnutzer öffnet. customers ruft diese
// Route mit dem Kundenkontext der Console (?customer=<centralId>, der GERADE aktive Kunde, nicht
// der Aufrufer selbst) und liefert Aufrufer-Kontext (X-Console-Actor/-Groups) mit, den know aktuell
// nicht auswertet: know kennt keine feinere ACL als intern/kunde/alle (siehe lib/visibility.js) --
// ein normal angemeldeter Nutzer sieht ohne Kundenfilter ohnehin jeden Eintrag, also gibt es hier
// nichts zusätzlich nach Gruppe einzuschränken.
//
// centralIdFilterClause() spiegelt exakt, was ein Nutzer sähe, der in der Oberfläche denselben
// Kunden im Filter auswählt (siehe visibilityFilterClause/applyCustomerFilterParam): OHNE
// aktiven Kunden filtert die Klausel gar nicht (`TRUE`, Console zeigt dieselbe ungefilterte Menge
// wie ein Nutzer ohne Kundenwahl -- das ist der Normalfall, know hat wie gesagt keine ACL). MIT
// aktivem Kunden zeigt sie dessen "kunde"-Einträge + "alle", ausdrücklich OHNE "intern" -- das ist
// keine Lücke, sondern dieselbe absichtliche Trennung, die der Kommentar in lib/visibility.js seit
// 2026-09-16 für /api/entries beschreibt ("nie die 'kunde'-Einträge eines ANDEREN Kunden"): "intern"
// sind allgemeine, nicht kundenbezogene Notizen, sie gehören fachlich nicht in eine auf einen
// bestimmten Kunden eingeschränkte Ansicht. (2026-09-22, Review-Runde 1, Fachlogik Befund 24: der
// vorherige Kommentar hier beschrieb das Gegenteil -- korrigiert, Filterverhalten unverändert.)
const CONSOLE_SEARCH_LIMIT = 20;
app.get("/api/internal/console-search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const limit = Math.min(CONSOLE_SEARCH_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || CONSOLE_SEARCH_LIMIT));
  if (q.length < 2) return res.json({ results: [] });
  try {
    const params = [q];
    const consoleCustomer = typeof req.query.customer === "string" ? req.query.customer.trim() : "";
    const visClause = consoleCustomer ? scopeWhere(await customerScopeFor({ centralId: consoleCustomer }), null, 2) : { sql: "TRUE", params: [] };
    params.push(...visClause.params);
    const trash = trashFilterClause(await trashedIds(), params.length + 1);
    params.push(...trash.params);
    const limitParam = params.length + 1;
    params.push(limit);
    const { rows } = await pool.query(
      `SELECT id, title, category, customer, customer_central_id,
              GREATEST(ts_rank_cd(search_tsv, websearch_to_tsquery('german', $1)), similarity(search_text, $1)) AS score
       FROM entries
       WHERE (search_tsv @@ websearch_to_tsquery('german', $1) OR search_text % $1 OR search_text ILIKE '%' || $1 || '%')
         AND ${visClause.sql}
         AND ${trash.sql}
       ORDER BY score DESC
       LIMIT $${limitParam}`,
      params
    );
    res.json({
      results: rows.map((r) => ({
        type: "knowledge",
        label: r.title,
        sub: r.category,
        url: searchEntryUrl(PUBLIC_BASE_URL, r.id),
        customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer || "" } : null,
        score: Number(r.score) || 0,
      })),
    });
  } catch (err) {
    console.error("console-search error", err);
    res.status(500).json({ error: "Suche fehlgeschlagen" });
  }
});

// „Verknüpft" (Paket objektref, 2026-10-01): Einträge zu einer Objektreferenz (lib/related.js) —
// Kunde → seine Einträge, Gerät → Einträge desselben Kunden mit dem Gerätenamen als ganzem Wort,
// Eintrag → der Kunde des Eintrags (die Tickets dazu nennt tickets).
// Hinter der /api/internal-Sperre oben (Dienst-Token). Abfrage als eigener, ablehnender
// Schritt (400); ohne Aufrufer, ohne tool-know oder ohne „Einträge lesen" leer — nie 403 mit Details.
app.get("/api/internal/related", async (req, res) => {
  const query = OBJECT_REF.parseRelatedQuery(req.query);
  if (!query.ok) return res.status(400).json({ error: query.error });
  const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
  if (!(await RELATED.mayRead(headerUtf8(req, "X-Console-Actor"), groups, PERMS))) return res.json({ groups: [] });
  try {
    res.json({ groups: await RELATED.relatedGroups(pool, query, { baseUrl: PUBLIC_BASE_URL, domain: DOMAIN, trashed: await trashedIds() }) });
  } catch (err) {
    console.error("related error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// Aktionskatalog für den Assistenten (Paket P5): Übergabe-Ziele dieser App. Liegt hinter der
// Sperre für /api/internal oben (Dienst-Token), wie attention/search; customers
// sammelt die Kataloge ein und filtert sie nach den Rechten des Nutzers.
app.get("/api/internal/assistant-catalog", (req, res) => {
  res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS });
});

// Zentrales Protokoll (P12): settings holt entry_events ab — hinter derselben Sperre wie /attention,
// dazu die Aufrufer-Allowlist (nur settings) in lib/audit-export.js. `pool` entsteht weiter unten,
// deshalb als Getter.
app.get("/api/internal/audit-export", createAuditExport({ app: "know", sources: auditSources(() => pool) }));

// Attention Queue (Vertrag 2.1/2.2): Einträge mit überfälliger Prüfung, dieselbe Fälligkeitsregel
// wie /api/entries-review-due weiter unten, aber als AttentionItem (severity "info", max 10) für
// die Console-Übersicht -- eine überfällige Prüfung ist ein Hinweis, kein Ausfall/Fehler.
app.get("/api/internal/attention", async (req, res) => {
  try {
    const trash = trashFilterClause(await trashedIds(), 1, "e.customer_central_id");
    const due = reviewDueSql(DEFAULT_REVIEW_MONTHS);
    const { rows } = await pool.query(
      `SELECT e.id, e.title, e.customer, e.customer_central_id,
              ${due.dueSinceSql} AS due_since
       FROM entries e
       LEFT JOIN review_intervals ri ON ri.category = e.category
       WHERE ${due.whereSql}
         AND ${trash.sql}
       ORDER BY due_since ASC
       LIMIT 10`,
      trash.params
    );
    res.json({ items: buildAttentionItems(rows, PUBLIC_BASE_URL) });
  } catch (err) {
    console.error("attention error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// "Als Wissensartikel übernehmen" (tickets, Mehr-Menü eines gelösten/geschlossenen Tickets --
// Ausbau-Playbook Paket B "know-aus-ticket"): tickets schickt Titel/Beschreibung/Kommentare EINES
// EIGENEN Tickets -- nie Zeitbuchungen, nie Anhänge, die kennt dieser Pfad gar nicht --, know lässt
// daraus wie beim manuellen "Strukturieren lassen" im Composer (/api/structure oben) einen Entwurf
// bauen und legt ihn an. Sichtbarkeit "kunde" mit dem Kunden des Tickets, wenn tickets einen
// mitschickt (zentrale ID UND Name, siehe lib/ticketEntry.validateTicketPayload), sonst "intern"
// (lib/ticketEntry.ticketEntryPlacement); portal_visible bleibt ausdrücklich false, und der Entwurf
// steht seit P8 "wissen-aus-ticket" sofort in "Prüfung fällig" (lib/review-due.js). Der Rückverweis
// bleibt über ticket_number/ticket_url.
// tickets bereinigt Passwörter, Zugangsdaten und Schlüssel schon vor dem Senden (lib/secret-scrub.js).
//
// Ohne ANTHROPIC_API_KEY (frische Installation, Bauregel/CLAUDE.md "Ohne ANTHROPIC_API_KEY: Eintrag
// ohne KI aus Titel/Text anlegen") und wenn die KI-Antwort einmal nicht verwertbar ist, entsteht
// trotzdem ein Eintrag -- lib/ticketEntry.fallbackStructured() baut ihn direkt aus Titel/Text. Ein
// Fehlschlag hier bedeutet für den Nutzer in tickets sonst "Knopf gedrückt, nichts passiert".
const TICKET_ENTRY_LIMIT = 10;
app.post(
  "/api/internal/entries/from-ticket",
  express.json({ limit: "256kb" }),
  rateLimit.perUser(TICKET_ENTRY_LIMIT, "ticket-entry", internalAsker),
  async (req, res) => {
    // Audit C14 (2026-12-02): anlegen nur, wer in know schreiben darf (tool-know bzw. admins und
    // „know.schreiben“) — das tickets-Recht allein reichte bisher.
    if (!(await internalEndUserMay(req, "know.schreiben"))) {
      return res.status(403).json({ error: "Keine Berechtigung, in Wissen Einträge anzulegen." });
    }
    // Schon verknüpft? tickets schickt die gemerkte Eintragsnummer mit. Gibt es den Eintrag noch,
    // kommt er zurück (kein zweiter Artikel, kein KI-Aufruf); wurde er in know gelöscht, entsteht
    // ein neuer — sonst zeigte das Ticket für immer auf einen toten Link.
    const existingId = Number(req.body && req.body.existingEntryId);
    if (Number.isInteger(existingId) && existingId > 0) {
      try {
        const found = await pool.query(`SELECT id, title FROM entries WHERE id = $1`, [existingId]);
        if (found.rows.length) {
          const row = found.rows[0];
          return res.json({ entry: { id: row.id, title: row.title, url: searchEntryUrl(PUBLIC_BASE_URL, row.id) }, existing: true });
        }
      } catch (err) {
        console.error("entries/from-ticket lookup error", err);
        return res.status(500).json({ error: "Laden fehlgeschlagen" });
      }
    }
    const parsed = validateTicketPayload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { title, description, comments, customer, ticket } = parsed.value;
    const rawInput = buildRawInput({ title, description, comments });

    let structured = null;
    if (anthropicGuard.isConfigured()) {
      try {
        const recent = await pool.query(`SELECT title, tags FROM entries ORDER BY created_at DESC LIMIT 30`);
        const recentContext = recent.rows.map((r) => `- ${r.title} [${(r.tags || []).join(", ")}]`).join("\n");
        const msg = await anthropic.messages.create({
          model: "claude-haiku-4-5-20251001",
          max_tokens: 1500,
          system:
            "Du strukturierst ein gelöstes/geschlossenes IT-Support-Ticket eines IT-Dienstleisters/Systemhauses " +
            "(Telefonanlagen/VoIP, Windows-Systeme, Netzwerk, Hardware, Drucker, Microsoft 365, Sicherheit etc.) " +
            "in ein festes JSON-Format für die Wissensdatenbank. Der Text besteht aus Ticket-Titel, " +
            "Problembeschreibung und den Kommentaren/dem Lösungsverlauf. " +
            "Antworte AUSSCHLIESSLICH mit validem JSON, keine Erklärungen, kein Markdown-Codeblock drumherum.\n\n" +
            "Regeln:\n" +
            '- "title": max. 70 Zeichen, Format "System – Problem", z.B. "3CX – SIP-Trunk registriert sich nicht"\n' +
            `- "category": eine aus: ${CATEGORIES.join(", ")}\n` +
            '- "context": PFLICHTFELD, niemals leer. 1-2 Sätze, die das Problem/Symptom beschreiben -- WIE es sich zeigt bzw. WANN es auftritt.\n' +
            '- "solution_steps": die Lösung als nummerierte Einzelschritte, abgeleitet aus dem Lösungsverlauf/den Kommentaren. ' +
            "Menüpunkte/UI-Begriffe in Markdown fett hervorheben (**so**). Literale Befehle, Dateipfade, Konfigurationswerte, " +
            "IP-Adressen und Fehlercodes IMMER in Backticks setzen (`so`), niemals fett. Erfinde KEINE Schritte, die nicht im " +
            "Text stehen oder sich zwingend daraus ergeben. Enthält der Text keinen Lösungsverlauf (nur die Problembeschreibung), " +
            'gib genau einen Schritt zurück: "Lösungsweg aus dem Ticket ergänzen" — keine allgemeinen Ratschläge.\n' +
            '- "tags": maximal 5 Stichworte. Das ERSTE Tag ist immer die Marke/das Produkt, falls erkennbar, sonst das Hauptsystem.\n' +
            '- "possible_duplicate_of": falls einer der folgenden bestehenden Einträge inhaltlich (nicht nur wortgleich) das gleiche ' +
            "Problem behandelt, gib dessen exakten Titel als String zurück, sonst null.\n\n" +
            "Bestehende Einträge (nur Titel + Tags, zum Abgleich):\n" +
            (recentContext || "(noch keine vorhanden)") +
            '\n\nFormat: {"title": string, "category": string, "context": string, "solution_steps": string[], "tags": string[], "possible_duplicate_of": string|null}',
          messages: [{ role: "user", content: rawInput }],
        });
        const raw = msg.content[0].text.trim();
        structured = normalizeStructured(parseModelJson(raw));
        if (!structured) console.error("entries/from-ticket JSON parse failed, raw model output was:", raw);
      } catch (err) {
        console.error("entries/from-ticket AI error", err);
        structured = null;
      }
    }
    // Degradiert statt zu scheitern (kein Key ODER Modellantwort nicht verwertbar): ein einfacher
    // Entwurf direkt aus Titel/Text ist besser als ein Fehlschlag ohne jedes Ergebnis.
    if (!structured) structured = fallbackStructured({ title, description, comments }, rawInput);

    // Mit bekanntem Ticket-Kunden "kunde" (Kundenbezug bleibt), sonst "intern"; nie im Portal, nie
    // geprüft: der Entwurf steht sofort in "Prüfung fällig" (lib/ticketEntry.ticketEntryPlacement).
    const place = ticketEntryPlacement(customer);

    // Ablehnender Schritt VOR dem Persistieren (Bauregel 16) -- derselbe wie /api/entries oben,
    // damit eine KI-Antwort, die trotz normalizeStructured() irgendwie unbrauchbar durchrutscht,
    // nicht als kaputter Datensatz landet.
    const input = validateEntryInput({
      title: structured.title,
      category: structured.category,
      tags: structured.tags,
      context: structured.context,
      solution_steps: structured.solution_steps,
      raw_input: rawInput,
    });
    if (input.error) {
      console.error("entries/from-ticket validation failed after structuring:", input.error);
      return res.status(502).json({ error: "Die Strukturierung ergab keinen verwertbaren Entwurf, bitte erneut versuchen." });
    }
    const v = input.value;
    const askedBy = headerUtf8(req, "X-Asked-By").slice(0, 200);
    const createdBy = `${askedBy || "unbekannt"}${ticket.number ? ` (Ticket ${ticket.number})` : ""}`.slice(0, 200);
    try {
      const result = await pool.query(
        `INSERT INTO entries (title, category, tags, context, solution_steps, raw_input, created_by, visibility, customer, customer_central_id, template, ticket_number, ticket_url, portal_visible)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id, title`,
        [
          v.title,
          v.category || "Sonstiges",
          v.tags,
          v.context,
          JSON.stringify(v.solution_steps),
          v.raw_input,
          createdBy,
          place.visibility,
          place.customer,
          place.centralId,
          place.template,
          ticket.number || null,
          ticket.url || null,
          place.portalVisible,
        ]
      );
      const row = result.rows[0];
      knowEvents.entryChanged("knowledge.created", { id: row.id, title: row.title, category: v.category || "Sonstiges", visibility: place.visibility, customer_central_id: place.centralId }, askedBy || "tickets");
      res.json({ entry: { id: row.id, title: row.title, url: searchEntryUrl(PUBLIC_BASE_URL, row.id) } });
    } catch (err) {
      console.error("entries/from-ticket insert error", err);
      res.status(500).json({ error: "Anlegen fehlgeschlagen" });
    }
  }
);

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
// App-Sperre (Caddy → know): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use(appLock(INTERNAL_SECRET));
app.use(sameOriginGuard());
app.use(express.json({ limit: "2mb" }));
// Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
// allen Routen; fail-closed: ohne Auskunft von settings (nach Cache) 503 statt Standardrechten.
app.use(perms.middleware(PERM_RULES));
// Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "know", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username"),
  // Das Handbuch (Kapitel aus handbuch/*.md, kein Kundenbezug) bleibt für beschränkte Konten lesbar,
  // dazu /api/me (nur das eigene Konto, für das Kontomenü der Handbuchseite). Nur GET/HEAD.
  readable: /^\/api\/(me|handbuch(\/suche|\/kapitel\/[^/]+)?)$/i }));

const pool = new Pool({
  host: process.env.PGHOST || "postgresql",
  user: process.env.PGUSER || "know",
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE || "know",
});

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const UPLOAD_DIR = "/app/uploads";
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
      const safeExt = path.extname(file.originalname).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, "");
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});
// Handles every import format (csv/xlsx/xls/pdf/txt/md), not just CSV anymore — kept the same
// 10MB cap across all of them, which comfortably covers a vendor-supplied error list in any of
// these formats.
const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const MAX_ATTACHMENTS_TOTAL = 5 * 1024 * 1024 * 1024; // 5 GB across all attachments combined
const MIN_FREE_DISK = 2 * 1024 * 1024 * 1024; // refuse uploads if free disk would drop below this
function freeDiskBytes() {
  const stat = fs.statfsSync(UPLOAD_DIR);
  return stat.bavail * stat.bsize;
}

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);
}

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}
// Ersteller-Kennung für Besitzprüfungen (lib/owner.js): uid zuerst, E-Mail nur bei Altbestand.
function ownerKeyOf(req) {
  return { id: currentUser(req), uid: headerUtf8(req, "X-Authentik-Uid") };
}

// Name zur Kennung merken (siehe people in schema.sql). Nur wenn Authentik einen Namen schickt;
// Fehler hier dürfen /api/me nicht stören.
function rememberPerson(req) {
  const key = currentUser(req);
  const name = headerUtf8(req, "X-Authentik-Name").trim();
  if (!name || key === "unbekannt") return;
  pool.query(
    `INSERT INTO people (key, name, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, updated_at = now() WHERE people.name IS DISTINCT FROM EXCLUDED.name`,
    [key, name.slice(0, 200)]
  ).catch((err) => console.error("people upsert failed:", err.message));
}

async function personName(key) {
  if (!key) return "";
  try {
    const { rows } = await pool.query(`SELECT name FROM people WHERE key = $1`, [key]);
    return rows[0] ? rows[0].name : key;
  } catch {
    return key;
  }
}

function isAdminReq(req) {
  return headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins");
}

// Schreibt den JETZIGEN Stand als Versionszeile weg, bevor er von einer Bearbeitung/Wiederherstellung
// überschrieben wird -- changed_by/changed_at dokumentieren also "wer hat DAS HIER geändert und
// wann", nicht wer es ursprünglich verfasst hat. Gibt die (jetzt historische) Zeile zurück, oder
// null, wenn der Eintrag gar nicht existiert (Aufrufer soll dann selbst 404 antworten).
async function snapshotVersion(entryId, changedBy, db = pool, loaded = null) {
  const current = loaded ? { rows: [loaded] } : await db.query(`SELECT * FROM entries WHERE id = $1`, [entryId]);
  if (current.rows.length === 0) return null;
  const e = current.rows[0];
  await db.query(
    `INSERT INTO entry_versions (entry_id, title, category, tags, context, solution_steps, visibility, customer, template, changed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      entryId,
      e.title,
      e.category,
      e.tags,
      e.context,
      JSON.stringify(e.solution_steps),
      e.visibility,
      e.customer,
      e.template,
      changedBy,
    ]
  );
  return e;
}

// Ereignisprotokoll (entry_events): Löschen, Anhang entfernt, Freigabelink erstellt/widerrufen,
// Export, Sichtbarkeit geändert. entry_id ohne Fremdschlüssel — die Zeile überlebt das Löschen.
function logEntryEvent(db, entryId, title, action, detail, actor) {
  return db.query(`INSERT INTO entry_events (entry_id, entry_title, action, detail, actor) VALUES ($1, $2, $3, $4, $5)`, [
    entryId,
    String(title || "").slice(0, 300),
    action,
    JSON.stringify(detail || {}),
    String(actor || "").slice(0, 200),
  ]);
}

const CATEGORIES = [
  "Telefonanlagen & VoIP",
  "Windows & Systeme",
  "Netzwerk",
  "Hardware",
  "Drucker & MFP",
  "Microsoft 365 & Cloud",
  "Sicherheit",
  "Sonstiges",
];

const MIN_INPUT_LEN = 10;
const MAX_INPUT_LEN = 10000;

branding.mountRoutes(app);
app.get("/api/me", async (req, res, next) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  rememberPerson(req);
  try {
    res.json({
      user: currentUser(req),
      name: headerUtf8(req, "X-Authentik-Name"),
      email: headerUtf8(req, "X-Authentik-Email"),
      isAdmin: groups.includes("admins"),
      username: headerUtf8(req, "X-Authentik-Username"),
      // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
      ...(await perms.summary(req)),
    });
  } catch (err) {
    next(err);
  }
});

// Kennung → Anzeigename für "erstellt von" / Versionen (siehe rememberPerson).
app.get("/api/people", async (req, res) => {
  const { rows } = await pool.query(`SELECT key, name FROM people`);
  res.json({ people: Object.fromEntries(rows.map((r) => [r.key, r.name])) });
});

// Profil für das je-Modul-Assistenten-Widget (Ops-Console-Vertrag 2.4). know hat einen eigenen
// KI-Assistenten (Blitz-FAB unten rechts, siehe public/index.html) statt des geteilten
// Ops-Widgets -- dieser Endpunkt existiert trotzdem, für den Fall, dass die Console know selbst als
// Modul mit Assistenzfähigkeit auflistet. Rein lesend: keine "write"/"critical"-capabilities, der
// know-Assistent beantwortet ausschließlich Fragen aus den gespeicherten Einträgen und ändert nie
// etwas (kein propose-then-confirm nötig).
app.get("/api/assistant/profile", (req, res) => {
  res.json({
    title: "know-Assistent",
    intro: "Beantwortet Fragen ausschließlich aus euren gespeicherten Wissenseinträgen, nie aus allgemeinem Wissen.",
    placeholder: "z.B. 3CX SIP-Trunk registriert sich nicht, was tun?",
    examples: [
      "3CX SIP-Trunk registriert sich nicht, was tun?",
      "Wie richte ich Scan-to-Email an einem Konica-Minolta-MFP ein?",
      "Welche Schritte bei einer Microsoft-365-MFA-Sperre?",
    ],
    capabilities: [
      { key: "search", label: "Wissenseinträge durchsuchen und zusammenfassen", risk: "read" },
      { key: "gaps", label: "Fragen ohne passenden Eintrag erkennen (Wissenslücken)", risk: "read" },
    ],
  });
});

app.get("/api/categories", (req, res) => {
  res.json({ categories: CATEGORIES });
});

// Nur die Feldbeschriftungen/Darstellung fürs Frontend -- aiContext/aiSteps sind intern für den
// KI-Strukturierer und werden bewusst nicht mit ausgeliefert.
app.get("/api/templates", (req, res) => {
  res.json({
    templates: TEMPLATES.map(({ key, label, contextLabel, stepsLabel, stepsStyle }) => ({
      key,
      label,
      contextLabel,
      stepsLabel,
      stepsStyle,
    })),
  });
});

// Server-Proxy auf den zentralen Kundenstamm (2026-09-21, Integrations-Auftrag Variante B) fürs
// Auswahlfeld beim Erfassen/Bearbeiten + für den Kundenfilter in Liste/Assistent -- ersetzt die
// frühere Aggregation über lokal bereits vergebene `entries.customer`-Werte. `available:false`
// (ohne Dienst-Schlüssel oder wenn der Dienst nicht erreichbar ist) lässt das Frontend auf
// Freitext zurückfallen, die App bleibt ohne Kundenstamm voll benutzbar.
app.get("/api/customers", async (req, res) => {
  try {
    res.json(await customersProxy.list());
  } catch (err) {
    console.error("customers proxy error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// Für die Tag-Wolke/Filter in der Liste + Vorschläge beim Erfassen -- häufigste zuerst.
const TAGS_LIMIT = 40;
app.get("/api/tags", async (req, res) => {
  try {
    const trash = trashFilterClause(await trashedIds(), 2);
    const { rows } = await pool.query(
      `SELECT t AS tag, COUNT(*)::int AS count FROM entries, unnest(tags) t
       WHERE ${trash.sql}
       GROUP BY t ORDER BY count DESC, t LIMIT $1`,
      [TAGS_LIMIT, ...trash.params]
    );
    res.json({ tags: rows });
  } catch (err) {
    console.error("tags error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// AI-structure a freeform problem/solution description, plus duplicate check.
// Gleiche Begrenzung wie der Assistent: derselbe kostenpflichtige Modellaufruf, dieselbe Gefahr.
app.post("/api/structure", rateLimit.perUser(15, "structure", currentUser), async (req, res) => {
  if (!anthropicGuard.requireConfigured(req, res)) return;
  const { text, template } = req.body;
  const tpl = getTemplate(template);
  if (!text || typeof text !== "string") return res.status(400).json({ error: "text fehlt" });
  const trimmed = text.trim();
  if (trimmed.length < MIN_INPUT_LEN) {
    return res.status(400).json({ error: `Text ist zu kurz (mindestens ${MIN_INPUT_LEN} Zeichen).` });
  }
  if (trimmed.length > MAX_INPUT_LEN) {
    return res.status(400).json({ error: `Text ist zu lang (maximal ${MAX_INPUT_LEN} Zeichen).` });
  }

  try {
    // Context from the user's own recent entries, so the AI keeps titles/tags consistent
    // and can spot likely duplicates. Everything here is shared internally, so no per-user filtering needed.
    const recent = await pool.query(
      `SELECT title, tags FROM entries ORDER BY created_at DESC LIMIT 30`
    );
    const recentContext = recent.rows
      .map((r) => `- ${r.title} [${(r.tags || []).join(", ")}]`)
      .join("\n");

    const msg = await anthropic.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1500,
      system:
        "Du strukturierst technische Problem-/Lösungsbeschreibungen eines IT-Dienstleisters/Systemhauses " +
        "(Telefonanlagen/VoIP, Windows-Systeme, Netzwerk, Hardware, Drucker, Microsoft 365, Sicherheit etc.) in ein festes JSON-Format. " +
        "Antworte AUSSCHLIESSLICH mit validem JSON, keine Erklärungen, kein Markdown-Codeblock drumherum.\n\n" +
        "Regeln:\n" +
        '- "title": max. 70 Zeichen, Format "System – Problem", z.B. "3CX – SIP-Trunk registriert sich nicht"\n' +
        `- "category": eine aus: ${CATEGORIES.join(", ")}\n` +
        `- "context": PFLICHTFELD, niemals leer. ${tpl.aiContext} ` +
        "Jeder Eintrag muss dieselbe Struktur haben: erst dieses Feld, dann solution_steps — das ist wichtiger als Kürze, wiederhole notfalls sinngemäß, was im Titel schon steht.\n" +
        '- "solution_steps": ' +
        tpl.aiSteps +
        ' Array von Strings. Menüpunkte/UI-Begriffe in Markdown fett hervorheben (**so**). Literale Befehle, Dateipfade, Konfigurationswerte, IP-Adressen und Fehlercodes IMMER in Backticks setzen (`so`), niemals fett. Erfinde KEINE Schritte, die nicht im Text stehen oder sich zwingend daraus ergeben.\n' +
        '- "tags": maximal 5 Stichworte. Das ERSTE Tag ist immer die Marke/das Produkt (z.B. Snom, Mitel, 3CX, Microsoft, Lancom, HP, Konica Minolta, Fortinet). Falls keine Marke erkennbar ist, nimm das Hauptsystem als erstes Tag.\n' +
        '- "possible_duplicate_of": falls einer der folgenden bestehenden Einträge inhaltlich (nicht nur wortgleich) das gleiche Problem behandelt, gib dessen exakten Titel als String zurück, sonst null.\n\n' +
        "Bestehende Einträge (nur Titel + Tags, zum Abgleich):\n" +
        (recentContext || "(noch keine vorhanden)") +
        '\n\nFormat: {"title": string, "category": string, "context": string, "solution_steps": string[], "tags": string[], "possible_duplicate_of": string|null}',
      messages: [{ role: "user", content: trimmed }],
    });
    const raw = msg.content[0].text.trim();
    const structured = normalizeStructured(parseModelJson(raw));
    if (!structured) {
      // Kaputte/abgeschnittene Modellantwort: die Eingabe war in Ordnung, nur die Antwort nicht
      // verwertbar — 502 mit Aufforderung zum Wiederholen statt eines anonymen 500.
      console.error("structure JSON parse failed, raw model output was:", raw);
      return res.status(502).json({ error: "Die KI-Antwort war nicht verwertbar, bitte erneut versuchen." });
    }

    // DB-side trigram pre-filter as a second, independent signal alongside the AI's own judgement.
    const dup = await pool.query(
      `SELECT id, title, category, similarity(search_text, $1) AS score
       FROM entries
       WHERE search_text % $1
          OR tags && $2::text[]
       ORDER BY score DESC
       LIMIT 5`,
      [structured.title + " " + structured.context, structured.tags]
    );

    res.json({ structured, possible_duplicates: dup.rows });
  } catch (err) {
    console.error("structure error", err);
    res.status(500).json({ error: "KI-Strukturierung fehlgeschlagen" });
  }
});

// Chat assistant that answers ONLY from entries stored in this knowledge base — never from general model knowledge.
// The assistant forwards its input to a paid model API, so both the question and the replayed
// history need the same hard caps /api/structure already has — otherwise a single oversized
// request turns into an unbounded token bill.
const MAX_QUESTION_LEN = 2000;
const MAX_HISTORY_TURNS = 20;
const MAX_HISTORY_CHARS = 20000;
const LINKED_CONTEXT_LIMIT = 10;

// 15 Anfragen je Minute und Nutzer — dieselbe Grenze, die doku für seinen Assistenten fährt. Die
// Längengrenzen oben deckeln eine einzelne Anfrage, nicht ihre Zahl: ohne Zähler kann ein
// angemeldeter Nutzer (oder ein Skript in einer Schleife) das Modellbudget beliebig schnell
// verbrauchen. 15/min liegt weit über jedem echten Chatverlauf.
app.post("/api/assistant", rateLimit.perUser(15, "assistant", currentUser), (req, res) => answerAssistant(req, res, currentUser(req)));

// Gemeinsame Antwortlogik für die Oberfläche und den internen Pfad oben; `askedBy` landet im Protokoll.
async function answerAssistant(req, res, askedBy) {
  if (!anthropicGuard.requireConfigured(req, res)) return;
  const { question, customer, customerCentralId } = req.body;
  let { history } = req.body;
  if (typeof question !== "string" || !question.trim()) return res.status(400).json({ error: "Frage fehlt" });
  if (String(question).length > MAX_QUESTION_LEN) {
    return res.status(400).json({ error: `Frage ist zu lang (maximal ${MAX_QUESTION_LEN} Zeichen).` });
  }
  // Nur {role, content: Text}-Paare weiterreichen: alles andere lässt die Modell-API mit einem
  // Fehler antworten, der hier als 500 endete (Audit 2026-09-23).
  history = Array.isArray(history) ? history.filter((t) => t && typeof t === "object" && typeof t.content === "string" && t.content) : [];
  // Keep the most recent turns that fit the budget — walk backwards so trimming drops the oldest
  // context, not the turn the user just asked about.
  const trimmed = [];
  let historyChars = 0;
  for (const turn of history.slice(-MAX_HISTORY_TURNS).reverse()) {
    historyChars += JSON.stringify(turn || "").length;
    if (historyChars > MAX_HISTORY_CHARS) break;
    trimmed.unshift(turn);
  }
  history = trimmed;

  try {
    // Retrieval: narrow to relevant entries via trigram/ILIKE/tag match first; if too few hits, fall back to
    // the most recent entries so the model still has something to reason over (and can correctly say "nicht gefunden").
    // Kundenfilter (falls gesetzt) gilt für BEIDE Stufen: ein Kunde darf nie die "kunde"-Einträge
    // eines anderen Kunden zu sehen bekommen, auch nicht als Fallback.
    // K1: Kundenrahmen über die zentrale Kennung (customerCentralId), Name nur als Rückfall.
    const scope = await customerScopeFor({ centralId: customerCentralId, name: customer });
    const visClause = scopeWhere(scope, null, 2);
    let candidates = await pool.query(
      `SELECT id, title, category, tags, context, solution_steps, visibility, customer, customer_central_id, last_verified_at,
              similarity(search_text, $1) AS score
       FROM entries
       WHERE ${visClause.sql}
         AND (
           search_text % $1
           OR search_text ILIKE '%' || $1 || '%'
           OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE t ILIKE '%' || $1 || '%')
         )
       ORDER BY score DESC
       LIMIT 25`,
      [question, ...visClause.params]
    );
    // Einträge von Kunden im Papierkorb fließen nie in eine Antwort ein (lib/customerTrash.js).
    const trashed = await trashedIds();
    candidates = { rows: withoutTrashed(candidates.rows, trashed) };
    if (candidates.rows.length < 5) {
      const recentVisClause = scopeWhere(scope, null, 1);
      const recent = await pool.query(
        `SELECT id, title, category, tags, context, solution_steps, visibility, customer, customer_central_id, last_verified_at
         FROM entries WHERE ${recentVisClause.sql} ORDER BY created_at DESC LIMIT 40`,
        recentVisClause.params
      );
      const seen = new Set(candidates.rows.map((r) => r.id));
      candidates = { rows: [...candidates.rows, ...withoutTrashed(recent.rows, trashed).filter((r) => !seen.has(r.id))] };
    }

    // "Siehe auch"-Verknüpfungen der bisherigen Kandidaten als Zusatzkontext -- derselbe
    // Kundenfilter gilt auch hier, ein verlinkter Eintrag eines anderen Kunden darf nicht durchsickern.
    if (candidates.rows.length > 0) {
      const candidateIds = candidates.rows.map((r) => r.id);
      const linkedVisClause = scopeWhere(scope, null, 2, "e.");
      const linked = await pool.query(
        `SELECT DISTINCT e.id, e.title, e.category, e.tags, e.context, e.solution_steps, e.visibility, e.customer, e.customer_central_id, e.last_verified_at
         FROM entry_links l
         JOIN entries e ON e.id = CASE WHEN l.entry_id = ANY($1::int[]) THEN l.linked_entry_id ELSE l.entry_id END
         WHERE (l.entry_id = ANY($1::int[]) OR l.linked_entry_id = ANY($1::int[]))
           AND ${linkedVisClause.sql}`,
        [candidateIds, ...linkedVisClause.params]
      );
      candidates = { rows: dedupeAppend(candidates.rows, withoutTrashed(linked.rows, trashed), LINKED_CONTEXT_LIMIT) };
    }

    if (candidates.rows.length === 0) {
      return res.json({
        // "Wissen" statt Slug "know" — Anzeigename aus APP_NAMES (shared/links.js), server-seitig
        // ohne Zugriff auf shared/ (eigenes Image), deshalb hier wörtlich.
        answer: "In Wissen sind noch keine Einträge vorhanden, dazu kann ich also nichts finden.",
        found: false,
        sources: [],
      });
    }

    const context = candidates.rows
      .map(
        (e) =>
          `### Eintrag #${e.id}: ${e.title}\nKategorie: ${e.category}\nTags: ${(e.tags || []).join(", ")}\n` +
          `${e.context ? "Kontext: " + e.context + "\n" : ""}Lösung:\n${(e.solution_steps || [])
            .map((s, i) => `${i + 1}. ${s}`)
            .join("\n")}`
      )
      .join("\n\n");

    const conversationHistory = (history || [])
      .slice(-6)
      .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }));

    const msg = await anthropic.messages.create({
      model: "claude-haiku-4-5-20251001",
      // War 1024: bei ausführlichen Mehrschritt-Antworten reichte das gelegentlich nicht, das
      // Modell brach mitten im JSON ab -- live auf Produktion als kaputtes JSON gesehen
      // (JSON.parse-Fehler, 500 "Assistent fehlgeschlagen" bei einer legitimen Frage).
      max_tokens: 2048,
      system:
        "Du bist der Such-Assistent der internen Wissensdatenbank (Wissen) für einen IT-Dienstleister/Systemhaus. " +
        "Du darfst AUSSCHLIESSLICH die unten aufgeführten Einträge als Wissensquelle nutzen — kein allgemeines Wissen, keine Vermutungen, keine erfundenen Schritte. " +
        "Wenn keiner der Einträge zur Frage passt, sag das ehrlich und klar (z.B. 'Dazu habe ich keinen passenden Eintrag gefunden.') statt zu raten. " +
        "Antworte kurz und praktisch, auf Deutsch. Nenne am Ende, aus welchem/welchen Eintrag/Einträgen (Nummer) deine Antwort stammt.\n\n" +
        "Antworte AUSSCHLIESSLICH mit validem JSON, kein Markdown drumherum: " +
        '{"answer": string, "found": boolean, "source_entry_ids": number[]}\n\n' +
        "Verfügbare Einträge:\n\n" +
        context,
      messages: [...conversationHistory, { role: "user", content: question }],
    });

    const raw = msg.content[0].text.trim();
    const parsed = normalizeAssistantAnswer(parseModelJson(raw));
    if (!parsed) {
      // Fängt eine kaputte/abgeschnittene Modellantwort weich ab statt mit 500 zu enden --
      // die Frage selbst war legitim, nur die Antwort nicht verwertbar.
      console.error("assistant JSON parse failed, raw model output was:", raw);
      return res.json({
        answer: "Die Antwort konnte nicht verarbeitet werden, bitte die Frage anders formulieren oder erneut versuchen.",
        found: false,
        sources: [],
        confidence: null,
      });
    }

    const sourceIds = parsed.source_entry_ids;
    const sourceRows = sourceIds.length > 0 ? candidates.rows.filter((r) => sourceIds.includes(r.id)) : [];
    const sources = sourceRows.map((r) => ({ id: r.id, title: r.title, verified: !!r.last_verified_at }));
    const confidence = buildConfidencePhrase(sources);

    pool
      .query(`INSERT INTO assistant_log (question, found, source_count, asked_by) VALUES ($1, $2, $3, $4)`, [
        String(question).slice(0, 2000),
        !!parsed.found,
        sources.length,
        askedBy,
      ])
      .catch((err) => console.error("assistant_log insert failed (non-fatal)", err));

    res.json({ answer: parsed.answer, found: !!parsed.found, sources, confidence });
  } catch (err) {
    console.error("assistant error", err);
    res.status(500).json({ error: "Assistent fehlgeschlagen" });
  }
}

// Gap analysis: questions the assistant itself said it couldn't answer well, most recent first —
// a direct signal of what's missing from the KB, not a guess. Read-only, no PII beyond who asked.
app.get("/api/assistant-log/gaps", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT question, asked_by, asked_at, COUNT(*) OVER (PARTITION BY lower(question)) AS times_asked
       FROM assistant_log WHERE found = false ORDER BY asked_at DESC LIMIT 100`
    );
    res.json({ items: rows });
  } catch (err) {
    console.error("assistant-log gaps error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.post("/api/entries", async (req, res) => {
  const { visibility, customer, customer_central_id, template } = req.body;
  const input = validateEntryInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { title, category, tags, context, solution_steps, raw_input } = input.value;
  const vis = normalizeVisibility(visibility, customer);
  if (vis.error) return res.status(400).json({ error: vis.error });
  let centralId = normalizeCustomerCentralId(vis.visibility, customer_central_id);
  // K1: ohne gewählten Kundenstamm-Eintrag den Namen eindeutig auflösen (sonst Freitext wie bisher).
  if (!centralId && vis.visibility === "kunde") centralId = centralIdForName(vis.customer, await customersProxy.directory());
  try {
    const result = await pool.query(
      `INSERT INTO entries (title, category, tags, context, solution_steps, raw_input, created_by, visibility, customer, customer_central_id, template, created_by_uid)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [
        title,
        category || "Sonstiges",
        (tags || []).slice(0, 5),
        context || "",
        JSON.stringify(solution_steps || []),
        raw_input || "",
        currentUser(req),
        vis.visibility,
        vis.customer,
        centralId,
        getTemplate(template).key,
        headerUtf8(req, "X-Authentik-Uid") || null,
      ]
    );
    knowEvents.entryChanged("knowledge.created", result.rows[0], currentUser(req));
    res.json(result.rows[0]);
  } catch (err) {
    console.error("insert error", err);
    res.status(500).json({ error: "Speichern fehlgeschlagen" });
  }
});

const ENTRIES_PAGE_SIZE = 50;

// \x01/\x02 als Marker statt HTML-Tags: der Snippet-Text kommt aus Nutzereingaben (Problem/Lösung),
// direktes HTML von ts_headline roh einzusetzen wäre eine XSS-Lücke. app.js escaped den Snippet
// zuerst als Text und ersetzt die Marker danach durch echte <mark>-Tags.
const HEADLINE_OPTIONS = "StartSel=\x01,StopSel=\x02,MaxWords=40,MinWords=12,MaxFragments=2,FragmentDelimiter= … ";

app.get("/api/entries", async (req, res) => {
  const { q, category, customer, customerCentralId, visibility } = req.query;
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const parsed = parseSearchQuery(q || "");
  const effectiveCategory = parsed.category || category || null;
  try {
    const params = [];
    const push = (v) => {
      params.push(v);
      return `$${params.length}`;
    };
    const whereClauses = [];

    if (effectiveCategory) whereClauses.push(`category ILIKE ${push("%" + effectiveCategory + "%")}`);

    // K1: Kundenfilter über die zentrale Kennung (Filter-Auswahl, Cockpit-Deep-Link), Name aus
    // „kunde:“ oder Freitext nur als Rückfall — aufgelöst über das Kundenverzeichnis.
    const scope = await customerScopeFor({ centralId: customerCentralId, name: parsed.customer || customer });
    const visClause = scopeWhere(scope, visibility, params.length + 1);
    params.push(...visClause.params);
    whereClauses.push(visClause.sql);

    // Kunden im zentralen Papierkorb: ihre Einträge erscheinen in keiner Liste (lib/customerTrash.js).
    // Einträge inaktiver Kunden ebenfalls nicht, außer ?inactive=1 oder ein Kunde ist ausdrücklich
    // gewählt (dann will man genau dessen Einträge sehen).
    const dir = await customersProxy.directory();
    const includeInactive = req.query.inactive === "1" || Boolean(customerCentralId || parsed.customer || customer);
    const trash = trashFilterClause(hiddenIds(await trashedIds(), dir, includeInactive), params.length + 1);
    params.push(...trash.params);
    whereClauses.push(trash.sql);

    if (parsed.tag) {
      whereClauses.push(`EXISTS (SELECT 1 FROM unnest(tags) t WHERE t ILIKE ${push("%" + parsed.tag + "%")})`);
    }

    // Zähler für die Ergebniszeile (UX-Konzept Abschnitt 5: "👍 12 hilfreich", "2 Verknüpfungen"):
    // immer mitgeliefert, nicht nur bei Freitextsuche -- korrelierte Subqueries statt eines JOINs
    // mit GROUP BY, weil sonst jede der obigen WHERE-Klauseln (Kategorie/Sichtbarkeit/Tag/Freitext)
    // zusätzlich in die GROUP BY-Liste müsste. Bei KB-Größenordnung (nicht Millionen Zeilen, LIMIT
    // 50/Seite) ist das unproblematisch.
    const selectExtra = [
      `(SELECT COUNT(*) FILTER (WHERE helpful) FROM entry_feedback f WHERE f.entry_id = entries.id)::int AS helpful_count`,
      `(SELECT COUNT(*) FROM entry_links l WHERE l.entry_id = entries.id OR l.linked_entry_id = entries.id)::int AS link_count`,
    ];
    let orderSql = "pinned DESC, created_at DESC";
    // Freitext: tsvector-Volltextsuche (mit Rang) plus die bisherige Trigram/ILIKE-Suche als
    // tippfehlertolerante Ergänzung, dazu jetzt auch Anhang-Dateinamen. websearch_to_tsquery
    // versteht "exakte Phrasen" und -Ausschluss von Haus aus, kategorie:/tag:/kunde: sind vorher
    // schon von parseSearchQuery herausgefiltert.
    if (parsed.text) {
      const qParam = push(parsed.text);
      whereClauses.push(`(
        search_tsv @@ websearch_to_tsquery('german', ${qParam})
        OR search_text % ${qParam}
        OR search_text ILIKE '%' || ${qParam} || '%'
        OR EXISTS (SELECT 1 FROM unnest(tags) t2 WHERE t2 ILIKE '%' || ${qParam} || '%')
        OR EXISTS (SELECT 1 FROM attachments att WHERE att.entry_id = entries.id AND att.original_name ILIKE '%' || ${qParam} || '%')
      )`);
      selectExtra.push(
        `GREATEST(ts_rank_cd(search_tsv, websearch_to_tsquery('german', ${qParam})), similarity(search_text, ${qParam})) AS score`
      );
      const optionsParam = push(HEADLINE_OPTIONS);
      selectExtra.push(
        `ts_headline('german', coalesce(context, '') || '. ' || coalesce(jsonb_text_array_join(solution_steps), ''), websearch_to_tsquery('german', ${qParam}), ${optionsParam}) AS snippet`
      );
      orderSql = "pinned DESC, score DESC, created_at DESC";
    }

    const limitParam = push(ENTRIES_PAGE_SIZE);
    const offsetParam = push(offset);
    const selectList = ["*", ...selectExtra].join(", ");
    const result = await pool.query(
      `SELECT ${selectList} FROM entries WHERE ${whereClauses.join(" AND ")}
       ORDER BY ${orderSql} LIMIT ${limitParam} OFFSET ${offsetParam}`,
      params
    );
    // Aktueller Kundenname (nach Umbenennen/Zusammenführen) statt des Stands beim Anlegen.
    res.json({ entries: result.rows.map((r) => presentRow(r, dir)), hasMore: result.rows.length === ENTRIES_PAGE_SIZE });
  } catch (err) {
    console.error("list error", err);
    res.status(500).json({ error: "Suche fehlgeschlagen" });
  }
});

// Autocomplete beim Verknüpfen: leichte Titelsuche statt der vollen /api/entries-Maschinerie
// (Operatoren/Ranking/Snippets werden hier nicht gebraucht), schließt den aktuellen Eintrag aus.
// Muss VOR /api/entries/:id registriert sein, sonst faengt dessen :id-Platzhalter "lookup" ab.
app.get("/api/entries/lookup", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const exclude = parseInt(req.query.exclude, 10) || 0;
  if (!q) return res.json({ entries: [] });
  try {
    const trash = trashFilterClause(await trashedIds(), 3);
    const { rows } = await pool.query(
      `SELECT id, title FROM entries WHERE id <> $1 AND title ILIKE '%' || $2 || '%' AND ${trash.sql} ORDER BY title LIMIT 10`,
      [exclude, q, ...trash.params]
    );
    res.json({ entries: rows });
  } catch (err) {
    console.error("lookup error", err);
    res.status(500).json({ error: "Suche fehlgeschlagen" });
  }
});

app.get("/api/entries/:id", async (req, res) => {
  try {
    const entry = await pool.query(`SELECT * FROM entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    const trashed = await trashedIds();
    // Direktaufruf eines Eintrags, dessen Kunde im Papierkorb liegt: Hinweis statt Daten.
    if (isTrashedRow(entry.rows[0], trashed)) return res.status(404).json({ error: TRASH_MESSAGE, trashed: true });
    const attachments = await pool.query(
      `SELECT id, original_name, mime_type, size_bytes, created_at, portal_visible FROM attachments WHERE entry_id = $1 ORDER BY created_at`,
      [req.params.id]
    );
    const feedback = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE helpful) ::int AS helpful_count,
              COUNT(*) FILTER (WHERE NOT helpful)::int AS not_helpful_count
       FROM entry_feedback WHERE entry_id = $1`,
      [req.params.id]
    );
    const outgoingLinks = await pool.query(
      `SELECT e.id, e.title, e.customer_central_id FROM entry_links l JOIN entries e ON e.id = l.linked_entry_id
       WHERE l.entry_id = $1 ORDER BY e.title`,
      [req.params.id]
    );
    const incomingLinks = await pool.query(
      `SELECT e.id, e.title, e.customer_central_id FROM entry_links l JOIN entries e ON e.id = l.entry_id
       WHERE l.linked_entry_id = $1 ORDER BY e.title`,
      [req.params.id]
    );
    const interval = await pool.query(`SELECT months FROM review_intervals WHERE category = $1`, [
      entry.rows[0].category,
    ]);
    res.json({
      // Aktueller Kundenname/Endkunde; beim Speichern übernimmt der Eintrag damit eine Zusammenführung.
      ...presentRow(entry.rows[0], await customersProxy.directory()),
      // K-R1: Arbeitsstand weicht von der im Kundenportal freigegebenen Fassung ab.
      portal_changed: portalChanged(entry.rows[0]),
      attachments: attachments.rows,
      feedback: feedback.rows[0],
      links: { outgoing: withoutTrashed(outgoingLinks.rows, trashed), incoming: withoutTrashed(incomingLinks.rows, trashed) },
      review_interval_months: interval.rows[0]?.months ?? DEFAULT_REVIEW_MONTHS,
    });
  } catch (err) {
    console.error("get error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// "Ähnliche Lösungen" im Detail (UX-Konzept Abschnitt 5): dieselbe Trigram-Ähnlichkeitssuche, die
// /api/structure schon für die Duplikat-Erkennung beim Erfassen nutzt, hier auf einen bestehenden
// Eintrag angewendet statt auf einen Entwurfstext. Rein lesend, kein Sichtbarkeitsfilter -- wie die
// Detailansicht selbst (jeder angemeldete Nutzer darf jeden Eintrag öffnen, siehe lib/visibility.js).
app.get("/api/entries/:id/similar", async (req, res) => {
  try {
    const entry = await pool.query(`SELECT title, context, customer_central_id FROM entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    const trashed = await trashedIds();
    if (isTrashedRow(entry.rows[0], trashed)) return res.status(404).json({ error: TRASH_MESSAGE, trashed: true });
    const probe = `${entry.rows[0].title} ${entry.rows[0].context || ""}`.trim();
    const trash = trashFilterClause(trashed, 3);
    const { rows } = await pool.query(
      `SELECT id, title, category, similarity(search_text, $1) AS score
       FROM entries
       WHERE id <> $2 AND search_text % $1 AND ${trash.sql}
       ORDER BY score DESC
       LIMIT 5`,
      [probe, req.params.id, ...trash.params]
    );
    res.json({ items: rows });
  } catch (err) {
    console.error("similar error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// "Verwendet in Tickets" im Detail (Ausbau-Runde 2026-09-24 "Rückverweise"): tickets kennt selbst,
// welche(s) Ticket(s) diesen Artikel per know_entry_id referenzieren (siehe
// lib/ticketsInternal.js) -- eigene, nachgelagerte Route wie "Ähnliche Lösungen" oben, damit ein
// langsames/ausgefallenes tickets nicht die Detailansicht selbst verzögert. 3 s Zeitlimit, jeder
// Fehlschlag endet in { available: false, tickets: [] } -- der Abschnitt blendet sich dann aus,
// statt die Seite zu blockieren.
app.get("/api/entries/:id/tickets", async (req, res) => {
  const result = await ticketsInternal.ticketsForEntry(req.params.id, {
    baseUrl: process.env.TICKETS_URL || undefined,
  });
  res.json(result);
});

app.post("/api/entries/:id/links", async (req, res) => {
  const entryId = parseInt(req.params.id, 10);
  const linkedEntryId = parseInt(req.body.linked_entry_id, 10);
  const valid = validateLinkTarget(entryId, linkedEntryId);
  if (valid.error) return res.status(400).json({ error: valid.error });
  try {
    const both = await pool.query(`SELECT id FROM entries WHERE id IN ($1, $2)`, [entryId, linkedEntryId]);
    if (both.rows.length < 2) return res.status(404).json({ error: "Eintrag nicht gefunden" });
    await pool.query(
      `INSERT INTO entry_links (entry_id, linked_entry_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [entryId, linkedEntryId]
    );
    res.status(204).end();
  } catch (err) {
    console.error("link create error", err);
    res.status(500).json({ error: "Verknüpfen fehlgeschlagen" });
  }
});

app.delete("/api/entries/:id/links/:linkedId", async (req, res) => {
  try {
    await pool.query(`DELETE FROM entry_links WHERE entry_id = $1 AND linked_entry_id = $2`, [
      req.params.id,
      req.params.linkedId,
    ]);
    res.status(204).end();
  } catch (err) {
    console.error("link delete error", err);
    res.status(500).json({ error: "Entfernen fehlgeschlagen" });
  }
});

// Snapshot + UPDATE in EINER Transaktion (vorher zwei getrennte Anweisungen: ein Fehler dazwischen
// hinterließ eine Version ohne Änderung). Schickt der Client `expected_updated_at` (Stand beim
// Öffnen des Editors) und hat inzwischen jemand anderes gespeichert, antwortet 409 mit dem
// aktuellen Stand, statt still zu überschreiben.
app.patch("/api/entries/:id", async (req, res) => {
  const { visibility, customer, customer_central_id, template, expected_updated_at } = req.body;
  const input = validateEntryInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  const { title, category, tags, context, solution_steps } = input.value;
  const vis = normalizeVisibility(visibility, customer);
  if (vis.error) return res.status(400).json({ error: vis.error });
  let centralId = normalizeCustomerCentralId(vis.visibility, customer_central_id);
  const dir = vis.visibility === "kunde" && !centralId ? await customersProxy.directory() : null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(`SELECT * FROM entries WHERE id = $1 FOR UPDATE`, [req.params.id]);
    if (current.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "nicht gefunden" });
    }
    const existing = current.rows[0];
    if (!isAdminReq(req) && !isEntryOwner(existing, ownerKeyOf(req)) && (await hasOpenLink(client, existing.id))) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: OPEN_LINK_LOCKED });
    }
    if (expected_updated_at && existing.updated_at && new Date(expected_updated_at).getTime() !== new Date(existing.updated_at).getTime()) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: "Der Eintrag wurde inzwischen von jemand anderem geändert. Bitte die aktuelle Fassung prüfen und erneut bearbeiten.",
        current: presentRow(existing, await customersProxy.directory()),
      });
    }
    // K1: gleicher Kundenname wie bisher → vorhandene Verknüpfung behalten; sonst Name eindeutig auflösen.
    if (!centralId && vis.visibility === "kunde") {
      centralId = existing.customer === vis.customer && existing.customer_central_id ? existing.customer_central_id : centralIdForName(vis.customer, dir);
    }
    await snapshotVersion(req.params.id, currentUser(req), client, existing);
    const result = await client.query(
      // Kundenportal: „Im Kundenportal zeigen“ bleibt nur bei UNVERÄNDERTEM Sichtbarkeitsbereich
      // (lib/customer-portal.js keepPortalSql) -- auch kunde → alle nimmt die Freigabe zurück.
      `UPDATE entries SET title = $1, category = $2, tags = $3, context = $4, solution_steps = $5,
              visibility = $6, customer = $7, customer_central_id = $8, template = $9, updated_at = now(),
              portal_visible = ${keepPortalSql("$6", "$8")}
       WHERE id = $10 RETURNING *`,
      [
        title,
        category || "Sonstiges",
        (tags || []).slice(0, 5),
        context || "",
        JSON.stringify(solution_steps || []),
        vis.visibility,
        vis.customer,
        centralId,
        getTemplate(template).key,
        req.params.id,
      ]
    );
    if (existing.visibility !== vis.visibility) {
      await logEntryEvent(client, existing.id, title, "visibility_changed", { before: existing.visibility, after: vis.visibility }, currentUser(req));
    }
    if (existing.portal_visible && !result.rows[0].portal_visible) {
      await logEntryEvent(client, existing.id, title, "portal_hidden", { reason: "Sichtbarkeit oder Kunde geändert" }, currentUser(req));
    }
    // Audit E7: neuer Sichtbarkeitsbereich → bestehende öffentliche Links widerrufen.
    if (shareScopeChanged(existing, result.rows[0])) {
      for (const linkId of await revokeOpenLinks(client, existing.id)) {
        await logEntryEvent(client, existing.id, title, "share_revoked", { linkId, reason: "Sichtbarkeit oder Kunde geändert" }, currentUser(req));
      }
    }
    await client.query("COMMIT");
    knowEvents.entryChanged("knowledge.updated", result.rows[0], currentUser(req));
    // K-R1: Der Kunde sieht weiter die freigegebene Fassung; die Oberfläche weist auf die Abweichung hin.
    res.json({ ...result.rows[0], portal_changed: portalChanged(result.rows[0]) });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("update error", err);
    res.status(500).json({ error: "Speichern fehlgeschlagen" });
  } finally {
    client.release();
  }
});

app.get("/api/entries/:id/versions", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, title, category, tags, context, solution_steps, visibility, customer, template, changed_by, changed_at
       FROM entry_versions WHERE entry_id = $1 ORDER BY changed_at DESC`,
      [req.params.id]
    );
    res.json({ versions: rows });
  } catch (err) {
    console.error("versions list error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// Stellt eine historische Version wieder her -- snapshotet den JETZIGEN (gleich überschriebenen)
// Stand zuerst mit weg, damit auch ein Wiederherstellen selbst nichts unwiderruflich verliert.
app.post("/api/entries/:id/versions/:versionId/restore", async (req, res) => {
  try {
    const version = await pool.query(`SELECT * FROM entry_versions WHERE id = $1 AND entry_id = $2`, [
      req.params.versionId,
      req.params.id,
    ]);
    if (version.rows.length === 0) return res.status(404).json({ error: "Version nicht gefunden" });
    const v = version.rows[0];
    const owner = await pool.query(`SELECT created_by, created_by_uid FROM entries WHERE id = $1`, [req.params.id]);
    if (owner.rows.length && !isAdminReq(req) && !isEntryOwner(owner.rows[0], ownerKeyOf(req)) && (await hasOpenLink(pool, req.params.id))) {
      return res.status(403).json({ error: OPEN_LINK_LOCKED });
    }
    const existing = await snapshotVersion(req.params.id, currentUser(req));
    if (!existing) return res.status(404).json({ error: "nicht gefunden" });
    // (Wiederherstellen legt selbst eine Version an; ein Konflikt ist hier gewollt überschreibend.)
    // Versionen speichern keine customer_central_id. Die aktuelle Verknüpfung bleibt nur, wenn die
    // wiederhergestellte Version zum selben Kunden gehört — sonst zeigte ein nach "intern" oder zu
    // einem anderen Kunden zurückgedrehter Eintrag weiter auf den alten Kunden (Audit 2026-09-23).
    const centralId = v.visibility === "kunde" && v.customer === existing.customer ? existing.customer_central_id : null;
    const result = await pool.query(
      `UPDATE entries SET title = $1, category = $2, tags = $3, context = $4, solution_steps = $5,
              visibility = $6, customer = $7, template = $8, customer_central_id = $10, updated_at = now(),
              portal_visible = ${keepPortalSql("$6", "$10")}
       WHERE id = $9 RETURNING *`,
      [v.title, v.category, v.tags, v.context, JSON.stringify(v.solution_steps), v.visibility, v.customer, v.template, req.params.id, centralId]
    );
    if (existing.portal_visible && !result.rows[0].portal_visible) {
      await logEntryEvent(pool, existing.id, v.title, "portal_hidden", { reason: "Version mit anderer Sichtbarkeit wiederhergestellt" }, currentUser(req));
    }
    if (shareScopeChanged(existing, result.rows[0])) {
      for (const linkId of await revokeOpenLinks(pool, existing.id)) {
        await logEntryEvent(pool, existing.id, v.title, "share_revoked", { linkId, reason: "Version mit anderer Sichtbarkeit wiederhergestellt" }, currentUser(req));
      }
    }
    knowEvents.entryChanged("knowledge.updated", result.rows[0], currentUser(req));
    // K-R1: Wiederherstellen ändert nur den Arbeitsstand — das Portal bleibt bei der freigegebenen Fassung.
    res.json({ ...result.rows[0], portal_changed: portalChanged(result.rows[0]) });
  } catch (err) {
    console.error("version restore error", err);
    res.status(500).json({ error: "Wiederherstellen fehlgeschlagen" });
  }
});

// Anonymous aggregate ("war das hilfreich?") -- no upsert/one-per-user tracking, matching the
// deliberately low-stakes nature of the signal (a rough quality indicator, not a poll requiring
// integrity guarantees).
// Mengenbremse: sonst ließe sich die „Kritisches Feedback“-Liste mit einer Schleife beliebig fluten.
app.post("/api/entries/:id/feedback", rateLimit.perUser(30, "feedback", currentUser), async (req, res) => {
  const helpful = normalizeHelpful(req.body.helpful);
  try {
    const entry = await pool.query(`SELECT id FROM entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    await pool.query(`INSERT INTO entry_feedback (entry_id, helpful) VALUES ($1, $2)`, [req.params.id, helpful]);
    res.status(204).end();
  } catch (err) {
    console.error("feedback error", err);
    res.status(500).json({ error: "Feedback fehlgeschlagen" });
  }
});

// Entries with at least one 👎, worst ratio first — a triage queue for the feedback collected
// since 2026-09-12, which otherwise just sat as an unseen counter on each entry.
app.get("/api/entries-low-feedback", async (req, res) => {
  try {
    const trash = trashFilterClause(await trashedIds(), 1, "e.customer_central_id");
    const { rows } = await pool.query(
      `SELECT e.id, e.title, e.category,
              COUNT(*) FILTER (WHERE f.helpful)     ::int AS helpful_count,
              COUNT(*) FILTER (WHERE NOT f.helpful) ::int AS not_helpful_count
       FROM entries e JOIN entry_feedback f ON f.entry_id = e.id
       WHERE ${trash.sql}
       GROUP BY e.id
       HAVING COUNT(*) FILTER (WHERE NOT f.helpful) > 0
       ORDER BY (COUNT(*) FILTER (WHERE NOT f.helpful))::float / COUNT(*) DESC, not_helpful_count DESC
       LIMIT 100`,
      trash.params
    );
    res.json({ items: rows });
  } catch (err) {
    console.error("low-feedback error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.patch("/api/entries/:id/verify", async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE entries SET last_verified_at = now(), last_verified_by = $2
       WHERE id = $1 RETURNING id, last_verified_at, last_verified_by`,
      [req.params.id, currentUser(req)]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("verify error", err);
    res.status(500).json({ error: "Markieren fehlgeschlagen" });
  }
});

// Prüfintervall je Kategorie: fehlende Zeilen fallen auf 12 Monate zurück (siehe schema.sql).
const DEFAULT_REVIEW_MONTHS = 12;
app.get("/api/review-intervals", async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT category, months FROM review_intervals`);
    const byCategory = new Map(rows.map((r) => [r.category, r.months]));
    res.json({ intervals: CATEGORIES.map((c) => ({ category: c, months: byCategory.get(c) ?? DEFAULT_REVIEW_MONTHS })) });
  } catch (err) {
    console.error("review-intervals list error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.patch("/api/review-intervals/:category", async (req, res) => {
  const category = req.params.category;
  const months = parseInt(req.body.months, 10);
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: "Unbekannte Kategorie" });
  if (!Number.isInteger(months) || months < 1 || months > 60) {
    return res.status(400).json({ error: "Monate müssen zwischen 1 und 60 liegen." });
  }
  try {
    await pool.query(
      `INSERT INTO review_intervals (category, months) VALUES ($1, $2)
       ON CONFLICT (category) DO UPDATE SET months = excluded.months`,
      [category, months]
    );
    res.json({ category, months });
  } catch (err) {
    console.error("review-intervals update error", err);
    res.status(500).json({ error: "Speichern fehlgeschlagen" });
  }
});

// Fällig, wenn (zuletzt geprüft, sonst erstellt) + Kategorie-Intervall in der Vergangenheit liegt --
// nie geprüfte Einträge zählen ab ihrem Erstelldatum, nicht als sofort "schon lange überfällig".
// Ausnahme: ein aus einem Ticket entstandener Entwurf ohne erste Prüfung ist sofort fällig
// (lib/review-due.js, geteilt mit der Attention Queue oben).
app.get("/api/entries-review-due", async (req, res) => {
  try {
    const trash = trashFilterClause(await trashedIds(), 1, "e.customer_central_id");
    const due = reviewDueSql(DEFAULT_REVIEW_MONTHS);
    const { rows } = await pool.query(
      `SELECT e.id, e.title, e.category, e.last_verified_at, e.last_verified_by, e.created_at, e.ticket_number,
              COALESCE(ri.months, ${DEFAULT_REVIEW_MONTHS}) AS interval_months,
              ${due.dueSinceSql} AS due_since
       FROM entries e
       LEFT JOIN review_intervals ri ON ri.category = e.category
       WHERE ${due.whereSql}
         AND ${trash.sql}
       ORDER BY due_since ASC
       LIMIT 100`,
      trash.params
    );
    res.json({ items: rows });
  } catch (err) {
    console.error("review-due error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.patch("/api/entries/:id/pin", async (req, res) => {
  const { pinned } = req.body;
  try {
    const result = await pool.query(
      `UPDATE entries SET pinned = $1, updated_at = now() WHERE id = $2 RETURNING *`,
      [!!pinned, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("pin error", err);
    res.status(500).json({ error: "Anpinnen fehlgeschlagen" });
  }
});

// --- Kundenportal (Tiefe-Runde portal-inhalte, Audit A5 K2) -------------------------------------
// Schalter „Im Kundenportal zeigen“ je Eintrag (Vorgabe aus). Nur für 'alle' oder 'kunde' mit einem
// aus dem Kundenstamm gewählten Kunden (zentrale Kennung) -- ein Freitext-Kundenname reicht nicht,
// sonst könnte ein gleichnamiger anderer Kunde ihn sehen. Steht im Ereignisprotokoll.
// Re-Audit R3 K-R1: visible=true FREIGEBEN — schreibt den Arbeitsstand als Portal-Fassung fest (auch
// „Neu freigeben“ eines schon sichtbaren Eintrags). Recht „know.portal“ (lib/permissions.js).
app.patch("/api/entries/:id/portal", async (req, res) => {
  const visible = req.body && req.body.visible;
  if (typeof visible !== "boolean") return res.status(400).json({ error: "visible (true/false) erforderlich" });
  const current = await pool.query(`SELECT * FROM entries WHERE id = $1`, [req.params.id]);
  if (current.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
  const e = current.rows[0];
  if (visible && !(e.visibility === "alle" || (e.visibility === "kunde" && e.customer_central_id))) {
    return res.status(409).json({ error: "Nur Einträge für alle Kunden oder für einen aus dem Kundenstamm gewählten Kunden können im Kundenportal erscheinen." });
  }
  const result = visible
    ? await pool.query(`UPDATE entries SET portal_visible = true, ${releaseSnapshotSql("$2")} WHERE id = $1 RETURNING *`, [e.id, currentUser(req)])
    : await pool.query(`UPDATE entries SET portal_visible = false WHERE id = $1 RETURNING *`, [e.id]);
  const detail = { visibility: e.visibility, customerCentralId: e.customer_central_id };
  if (e.portal_visible !== visible) {
    await logEntryEvent(pool, e.id, e.title, visible ? "portal_shown" : "portal_hidden", detail, currentUser(req));
  } else if (visible) {
    await logEntryEvent(pool, e.id, e.title, "portal_released", { ...detail, changed: portalChanged(e), previousRelease: e.portal_released_at }, currentUser(req));
  }
  res.json({ ...result.rows[0], portal_changed: portalChanged(result.rows[0]) });
});

// Anhang für Kunden freigeben (eigener Schalter, Vorgabe aus). Sichtbar wird er im Portal nur, wenn
// zusätzlich der Eintrag selbst im Kundenportal steht.
app.patch("/api/attachments/:id/portal", async (req, res) => {
  const visible = req.body && req.body.visible;
  if (typeof visible !== "boolean") return res.status(400).json({ error: "visible (true/false) erforderlich" });
  const result = await pool.query(
    `UPDATE attachments a SET portal_visible = $1 FROM entries e WHERE a.id = $2 AND e.id = a.entry_id
     RETURNING a.id, a.entry_id, a.original_name, a.portal_visible, e.title AS entry_title`,
    [visible, req.params.id]
  );
  if (result.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
  const a = result.rows[0];
  await logEntryEvent(pool, a.entry_id, a.entry_title, visible ? "attachment_portal_shown" : "attachment_portal_hidden", { name: a.original_name }, currentUser(req));
  res.json({ id: a.id, portal_visible: a.portal_visible });
});

// Löschen ist unwiderruflich (keine Papierkorb-Funktion), deshalb enger gefasst als jede andere
// Änderung hier: nur der ursprüngliche Ersteller oder ein Admin darf es auslösen. Pin/Verify/Edit
// bleiben bewusst für alle offen, da das gemeinsame Pflegen der KB (Tippfehler, Ergänzungen durch
// Kollegen) erwünscht ist -- nur das endgültige Entfernen eines fremden Eintrags nicht. Ausnahme
// seit 2026-12-03: solange ein Freigabelink offen ist, ändern nur Ersteller und Admins den Inhalt
// (hasOpenLink, lib/shareLinks.js).
app.delete("/api/entries/:id", async (req, res) => {
  try {
    const owner = await pool.query(`SELECT created_by, created_by_uid, portal_visible FROM entries WHERE id = $1`, [req.params.id]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    if (!isAdminReq(req) && !isEntryOwner(owner.rows[0], ownerKeyOf(req))) {
      return res.status(403).json({ error: "Nur der Ersteller oder Admins können diesen Eintrag löschen." });
    }
    // K-R1: Ein im Kundenportal sichtbarer Eintrag verschwindet beim Kunden — dafür braucht es das
    // Portal-Recht, nicht nur „know.loeschen“.
    if (owner.rows[0].portal_visible && !(await perms.check(req, res, ["know.portal"]))) return;
    // Erst die Datenbank (samt Protokollzeile, eine Transaktion), DANACH die Dateien: scheitert das
    // DELETE, bleibt der Eintrag vollständig — vorher fehlten dann seine Anhänge.
    const client = await pool.connect();
    let files = [];
    try {
      await client.query("BEGIN");
      const entry = await client.query(`SELECT id, title, visibility, customer, customer_central_id FROM entries WHERE id = $1 FOR UPDATE`, [req.params.id]);
      const atts = await client.query(`SELECT filename, original_name FROM attachments WHERE entry_id = $1`, [req.params.id]);
      files = atts.rows.map((a) => a.filename);
      const versions = await client.query(`SELECT COUNT(*)::int AS n FROM entry_versions WHERE entry_id = $1`, [req.params.id]);
      await client.query(`DELETE FROM entries WHERE id = $1`, [req.params.id]);
      const e = entry.rows[0] || {};
      await logEntryEvent(client, Number(req.params.id), e.title, "deleted", {
        visibility: e.visibility, customer: e.customer, customerCentralId: e.customer_central_id,
        attachments: atts.rows.map((a) => a.original_name), versions: versions.rows[0].n,
      }, currentUser(req));
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    for (const f of files) {
      const fp = path.join(UPLOAD_DIR, f);
      fs.unlink(fp, (err) => {
        if (err && err.code !== "ENOENT") console.error("attachment unlink failed", err.message);
      });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("delete error", err);
    res.status(500).json({ error: "Löschen fehlgeschlagen" });
  }
});

app.post("/api/entries/:id/attachments", async (req, res) => {
  // Cheap pre-check against the declared body size before spending any disk I/O — the real,
  // authoritative check runs again below on req.file.size once the upload has landed.
  const declaredSize = Number(req.header("content-length")) || 0;
  const { rows } = await pool.query(`SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total FROM attachments`);
  if (Number(rows[0].total) + declaredSize > MAX_ATTACHMENTS_TOTAL || declaredSize > freeDiskBytes() - MIN_FREE_DISK) {
    return res.status(507).json({ error: "Speicherplatz für Anhänge ist erschöpft." });
  }
  const entry = await pool.query(`SELECT 1 FROM entries WHERE id = $1`, [req.params.id]);
  if (entry.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
  upload.single("file")(req, res, async (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Datei ist größer als 25 MB." : "Upload fehlgeschlagen.";
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "keine Datei" });
    // Alles ab hier in EINEM try: dieser Rückruf läuft außerhalb der Routen-Umhüllung oben, eine
    // abgelehnte Abfrage ließ die Anfrage vorher ohne Antwort hängen, und bei einem Fehler im
    // INSERT blieb die Datei verwaist auf der Platte liegen (Audit 2026-09-23).
    try {
      // Re-check with the real file size now that it's fully written.
      const { rows: after } = await pool.query(`SELECT COALESCE(SUM(size_bytes), 0)::bigint AS total FROM attachments`);
      if (Number(after[0].total) + req.file.size > MAX_ATTACHMENTS_TOTAL || freeDiskBytes() < MIN_FREE_DISK) {
        fs.unlink(req.file.path, () => {});
        return res.status(507).json({ error: "Speicherplatz für Anhänge ist erschöpft." });
      }
      const result = await pool.query(
        `INSERT INTO attachments (entry_id, filename, original_name, mime_type, size_bytes)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, original_name, mime_type, size_bytes, created_at`,
        [req.params.id, req.file.filename, decodeUploadName(req.file.originalname).slice(0, 255), req.file.mimetype, req.file.size]
      );
      res.json(result.rows[0]);
    } catch (err2) {
      console.error("attachment error", err2);
      fs.unlink(req.file.path, () => {});
      res.status(500).json({ error: "Upload fehlgeschlagen" });
    }
  });
});

app.get("/api/attachments/:id/download", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, e.customer_central_id FROM attachments a LEFT JOIN entries e ON e.id = a.entry_id WHERE a.id = $1`,
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).send("nicht gefunden");
    if (isTrashedRow(result.rows[0], await trashedIds())) return res.status(404).send(TRASH_MESSAGE);
    const att = result.rows[0];
    res.download(path.join(UPLOAD_DIR, att.filename), att.original_name);
  } catch (err) {
    console.error("download error", err);
    res.status(500).send("Der Anhang konnte nicht geladen werden. Bitte noch einmal versuchen.");
  }
});

app.delete("/api/attachments/:id", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, e.title AS entry_title FROM attachments a LEFT JOIN entries e ON e.id = a.entry_id WHERE a.id = $1`,
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    const att = result.rows[0];
    // Zeile zuerst (mit Protokoll), Datei danach — nie eine Zeile, deren Datei schon fehlt.
    await pool.query(`DELETE FROM attachments WHERE id = $1`, [req.params.id]);
    await logEntryEvent(pool, att.entry_id, att.entry_title, "attachment_removed", { name: att.original_name, size: att.size_bytes }, currentUser(req));
    const fp = path.join(UPLOAD_DIR, att.filename);
    fs.unlink(fp, (err) => {
      if (err && err.code !== "ENOENT") console.error("attachment unlink failed", err.message);
    });
    res.json({ ok: true });
  } catch (err) {
    console.error("attachment delete error", err);
    res.status(500).json({ error: "Löschen fehlgeschlagen" });
  }
});

// --- Read-only-Freigabelinks ("an Kunden schicken, ohne SSO-Login") ---
// Erstellen ist auf Ersteller oder Admin beschränkt, aus demselben Grund wie das Löschen weiter
// oben: Pin/Verify/Bearbeiten sind absichtlich für alle offen (gemeinsames Pflegen der KB), aber
// ein Freigabelink macht einen Eintrag dauerhaft ohne Anmeldung lesbar — und Einträge mit
// visibility='kunde' gehören einem bestimmten Kunden. Das ist eine Veröffentlichung fremder
// Inhalte, keine Pflege. Widerrufen bleibt für alle offen: das nimmt nur Zugriff weg.
app.post("/api/entries/:id/share", async (req, res) => {
  const valid = validateExpiresInDays(req.body.expires_in_days);
  if (valid.error) return res.status(400).json({ error: valid.error });
  try {
    const entry = await pool.query(`SELECT id, title, created_by, created_by_uid, visibility, customer FROM entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    if (!isAdminReq(req) && !isEntryOwner(entry.rows[0], ownerKeyOf(req))) {
      return res.status(403).json({ error: "Nur der Ersteller oder Admins können einen Freigabelink erstellen." });
    }
    // Interne Notizen und Kundeneinträge nur nach ausdrücklicher Bestätigung öffentlich machen —
    // vorher genügte ein Klick, um eine interne Notiz ohne Anmeldung lesbar zu machen.
    const e = entry.rows[0];
    if ((e.visibility === "intern" || e.visibility === "kunde") && req.body.confirmed !== true) {
      return res.status(409).json({
        needsConfirm: true,
        error:
          e.visibility === "intern"
            ? "Dieser Eintrag ist als INTERN markiert. Ein Freigabelink macht ihn ohne Anmeldung für jeden mit dem Link lesbar."
            : `Dieser Eintrag gehört zum Kunden „${e.customer}“. Den Link nur an diesen Kunden weitergeben.`,
      });
    }
    const token = generateToken();
    const expiresAt = valid.days ? new Date(Date.now() + valid.days * 24 * 60 * 60 * 1000) : null;
    const result = await pool.query(
      `INSERT INTO share_links (entry_id, token, created_by, expires_at) VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.params.id, token, currentUser(req), expiresAt]
    );
    await logEntryEvent(pool, e.id, e.title, "share_created", { linkId: result.rows[0].id, visibility: e.visibility, expiresAt }, currentUser(req));
    res.json({ ...result.rows[0], status: shareLinkStatus(result.rows[0]) });
  } catch (err) {
    console.error("share create error", err);
    res.status(500).json({ error: "Freigabelink konnte nicht erstellt werden" });
  }
});

app.get("/api/entries/:id/share", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM share_links WHERE entry_id = $1 ORDER BY created_at DESC`,
      [req.params.id]
    );
    res.json({ links: rows.map((l) => ({ ...l, status: shareLinkStatus(l) })) });
  } catch (err) {
    console.error("share list error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.delete("/api/entries/:id/share/:linkId", async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE share_links SET revoked_at = now() WHERE id = $1 AND entry_id = $2 RETURNING id`,
      [req.params.linkId, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: "nicht gefunden" });
    await logEntryEvent(pool, Number(req.params.id), "", "share_revoked", { linkId: Number(req.params.linkId) }, currentUser(req));
    res.json({ ok: true });
  } catch (err) {
    console.error("share revoke error", err);
    res.status(500).json({ error: "Widerrufen fehlgeschlagen" });
  }
});

// Farben/Fonts an shared/tokens.css angelehnt (siehe PDF-Export weiter unten für dieselbe Palette),
// aber als eigenständige, minimale Seite -- kein Bezug zur SSO-geschützten SPA, keine Scripts (CSP
// braucht hier ohnehin nichts, die Seite ist rein lesend).
function renderSharePage({ title, bodyHtml, statusCode }) {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} – know.${DOMAIN}</title>
<link rel="stylesheet" href="/shared/tokens.css">
<style>
  body { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; background: var(--bg); color: var(--text); font-family: var(--font-sans, system-ui, sans-serif); line-height: var(--lh-base, 1.55); }
  header { border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 1.5rem; }
  header .brand { color: var(--muted); font-size: 0.85rem; }
  h1 { margin: 0.3rem 0 0; }
  .tag { display: inline-block; font-family: var(--font-mono); font-size: 0.72rem; color: var(--accent); border: 1px solid var(--accent); padding: 1px 6px; border-radius: 4px; margin: 0.2rem 0.3rem 0 0; }
  table { border-collapse: collapse; width: 100%; margin: 0.5rem 0; }
  th, td { border: 1px solid var(--border); padding: 0.4rem 0.6rem; text-align: left; }
  pre { background: color-mix(in srgb, var(--text) 5%, transparent); border: 1px solid var(--border); border-radius: 6px; padding: 0.8rem; overflow-x: auto; }
  img { max-width: 100%; border-radius: 6px; }
  .empty { color: var(--muted); }
</style>
</head>
<body>
  <header>
    <div class="brand">know.${DOMAIN} · freigegebene Anleitung</div>
    ${statusCode ? "" : `<h1>${title}</h1>`}
  </header>
  ${bodyHtml}
</body>
</html>`;
}

// Die beiden /share/*-Pfade sind die einzigen ohne Anmeldung (Caddy lässt sie an forward_auth
// vorbei). Das Token ist mit 192 Bit nicht zu raten, aber jede Anfrage kostet eine DB-Abfrage —
// deshalb ein Kontingent je IP wie bei share/pass/status/go. 60/min reicht für jeden Leser samt
// eingebetteten Anhängen.
const shareLimiter = rateLimit.perIp(60, "share");

app.get("/share/:token", shareLimiter, async (req, res) => {
  try {
    const linkRes = await pool.query(`SELECT * FROM share_links WHERE token = $1`, [req.params.token]);
    if (linkRes.rows.length === 0) {
      return res.status(404).send(renderSharePage({ title: "Nicht gefunden", statusCode: 404, bodyHtml: `<p class="empty">Dieser Link existiert nicht.</p>` }));
    }
    const link = linkRes.rows[0];
    const status = shareLinkStatus(link);
    if (status !== "aktiv") {
      const msg = status === "widerrufen" ? "Dieser Link wurde widerrufen." : "Dieser Link ist abgelaufen.";
      return res.status(410).send(renderSharePage({ title: "Nicht mehr verfügbar", statusCode: 410, bodyHtml: `<p class="empty">${msg}</p>` }));
    }
    const entryRes = await pool.query(`SELECT * FROM entries WHERE id = $1`, [link.entry_id]);
    if (entryRes.rows.length === 0) {
      return res.status(404).send(renderSharePage({ title: "Nicht gefunden", statusCode: 404, bodyHtml: `<p class="empty">Der zugehörige Eintrag existiert nicht mehr.</p>` }));
    }
    const e = entryRes.rows[0];
    // Öffentliche Seite eines Eintrags, dessen Kunde im Papierkorb liegt: 404 mit Hinweis, ohne Inhalt.
    if (await publicTrashBlocked(e)) {
      return res.status(404).send(renderSharePage({ title: TRASH_MESSAGE, statusCode: 404, bodyHtml: `<p class="empty">${TRASH_MESSAGE}. Diese Anleitung ist nicht mehr verfügbar.</p>` }));
    }
    pool
      .query(`UPDATE share_links SET view_count = view_count + 1, last_viewed_at = now() WHERE id = $1`, [link.id])
      .catch((err) => console.error("share view count update failed (non-fatal)", err));

    const tpl = getTemplate(e.template);
    const attachmentUrlBase = `/share/${req.params.token}/attachments`;
    const tags = (e.tags || []).map((t) => `<span class="tag">${mdEscapeHtml(t)}</span>`).join("");
    const contextHtml = e.context ? `<p><strong>${mdEscapeHtml(tpl.contextLabel)}:</strong></p>${renderMarkdown(e.context, { attachmentUrlBase })}` : "";
    const stepsHtml = (e.solution_steps || [])
      .map((s) => `<li>${renderMarkdown(s, { attachmentUrlBase })}</li>`)
      .join("");
    // Die Überschrift setzt renderSharePage selbst in den Kopf — hier nicht noch einmal (vorher
    // stand der Titel als zweite <h1> doppelt auf der Seite).
    const bodyHtml = `
      <div>${tags}</div>
      ${contextHtml}
      <p><strong>${mdEscapeHtml(tpl.stepsLabel.replace(/ \(.*\)$/, ""))}:</strong></p>
      <ol>${stepsHtml}</ol>
    `;
    res.send(renderSharePage({ title: mdEscapeHtml(e.title), bodyHtml }));
  } catch (err) {
    console.error("share view error", err);
    res.status(500).send(renderSharePage({ title: "Seite nicht verfügbar", statusCode: 500, bodyHtml: `<p class="empty">Etwas ist schiefgelaufen. Bitte die Seite später noch einmal aufrufen.</p>` }));
  }
});

app.get("/share/:token/attachments/:attachmentId/download", shareLimiter, async (req, res) => {
  try {
    const linkRes = await pool.query(`SELECT * FROM share_links WHERE token = $1`, [req.params.token]);
    if (linkRes.rows.length === 0 || shareLinkStatus(linkRes.rows[0]) !== "aktiv") {
      return res.status(404).send("nicht gefunden");
    }
    const attRes = await pool.query(
      `SELECT a.*, e.customer_central_id FROM attachments a JOIN entries e ON e.id = a.entry_id WHERE a.id = $1 AND a.entry_id = $2`,
      [req.params.attachmentId, linkRes.rows[0].entry_id]
    );
    if (attRes.rows.length === 0) return res.status(404).send("nicht gefunden");
    if (await publicTrashBlocked(attRes.rows[0])) return res.status(404).send(TRASH_MESSAGE);
    const att = attRes.rows[0];
    res.download(path.join(UPLOAD_DIR, att.filename), att.original_name);
  } catch (err) {
    console.error("share attachment error", err);
    res.status(500).send("Der Anhang konnte nicht geladen werden. Bitte noch einmal versuchen.");
  }
});

// --- Single-entry PDF export ("an Kunde/Kollegen schicken") ---
// Colors match shared/tokens.css's light-mode palette (auth.emha.app/shared/tokens.css) so the
// PDF reads as the same brand as the rest of the stack, even though pdfkit can't load that
// stylesheet directly. Built with pdfkit (pure JS, no headless-browser dependency) rather than
// puppeteer — a real downloadable file a human can attach to an email, not a print-dialog
// workaround (which also can't be automated/tested, see doku's window.print() gotcha).
const PDF_ACCENT = "#1f4e79";
const PDF_ACCENT_LIGHT = "#cfe0ee";
const PDF_TEXT = "#171b20";
const PDF_MUTED = "#586573";
const PDF_BORDER = "#dce2e8";

// Renders **bold**/`code` markdown as a properly word-wrapped paragraph with per-word font
// switching. Deliberately NOT using pdfkit's built-in `continued: true` text mode for this: mixing
// fonts across a continued chain that also needs to word-wrap is a well-known pdfkit limitation
// (later runs can overlap earlier ones once a wrap happens), so wrapping is done by hand here —
// measuring each word with the font it will render in and placing it explicitly.
function renderFormattedParagraph(doc, text, { x, width, size = 10.5, color = PDF_TEXT, gapAfter = 6 } = {}) {
  const lineHeight = size * 1.32;
  const raw = String(text || "");
  const spanRegex = /(\*\*.+?\*\*|`[^`]+?`)/g;
  const tokens = [];
  let lastIndex = 0;
  let m;
  while ((m = spanRegex.exec(raw))) {
    if (m.index > lastIndex) tokens.push(...raw.slice(lastIndex, m.index).split(/(\s+)/));
    tokens.push(m[0]);
    lastIndex = spanRegex.lastIndex;
  }
  if (lastIndex < raw.length) tokens.push(...raw.slice(lastIndex).split(/(\s+)/));

  let curX = x;
  let curY = doc.y;
  doc.fontSize(size);
  for (const tok of tokens) {
    if (tok === "") continue;
    if (/^\s+$/.test(tok)) {
      const newlines = (tok.match(/\n/g) || []).length;
      if (newlines > 0) {
        curX = x;
        curY += lineHeight * newlines;
        continue;
      }
      doc.font("Body");
      curX += doc.widthOfString(tok);
      continue;
    }
    let font = "Body";
    let fillColor = color;
    let display = tok;
    if (/^\*\*.+\*\*$/.test(tok)) {
      font = "Body-Bold";
      display = tok.slice(2, -2);
    } else if (/^`[^`]+`$/.test(tok)) {
      font = "Mono";
      fillColor = PDF_ACCENT;
      display = tok.slice(1, -1);
    }
    doc.font(font);
    const w = doc.widthOfString(display);
    if (curX > x && curX + w > x + width) {
      curX = x;
      curY += lineHeight;
    }
    if (curY > doc.page.height - doc.page.margins.bottom - lineHeight) {
      doc.addPage();
      curY = doc.page.margins.top;
    }
    doc.fillColor(fillColor).text(display, curX, curY, { lineBreak: false });
    curX += w;
  }
  doc.x = x;
  doc.y = curY + lineHeight + gapAfter;
}

function pdfSectionHeading(doc, label) {
  doc.moveDown(0.9);
  doc.font("Body-Bold").fontSize(9).fillColor(PDF_ACCENT).text(label.toUpperCase(), { characterSpacing: 0.6 });
  doc.moveDown(0.3);
}

app.get("/api/entries/:id/pdf", async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM entries WHERE id = $1`, [req.params.id]);
    if (result.rows.length === 0) return res.status(404).send("nicht gefunden");
    if (isTrashedRow(result.rows[0], await trashedIds())) return res.status(404).send(TRASH_MESSAGE);
    const attachments = await pool.query(
      `SELECT original_name FROM attachments WHERE entry_id = $1 ORDER BY created_at`,
      [req.params.id]
    );
    await streamEntryPdf(res, result.rows[0], attachments.rows.map((a) => a.original_name));
  } catch (err) {
    console.error("pdf export error", err);
    if (!res.headersSent) res.status(500).send("PDF-Export fehlgeschlagen");
  }
});

// PDF eines Eintrags. `customerView` (Kundenportal, Tiefe-Runde portal-inhalte): Kopf mit dem Namen
// des IT-Dienstleisters statt „Interne Wissensdatenbank“, ohne Ersteller, Tags und Prüfdatum;
// `attachmentNames` sind dann nur die für Kunden freigegebenen Anhänge.
async function streamEntryPdf(res, e, attachmentNames, { customerView = false } = {}) {
    const doc = new PDFDocument({ size: "A4", margin: 56, bufferPages: true });
    // Alpine's font-dejavu package (installed in the Dockerfile) — an actual embedded Unicode
    // TTF, used everywhere below instead of pdfkit's built-in "Helvetica"/"Courier". The standard
    // fonts only carry WinAnsiEncoding with no ToUnicode CMap, so a German umlaut renders as a
    // real glyph but extracts as "�" via pdftotext or copy-paste in some viewers; an embedded TTF
    // has neither problem.
    const PDF_FONT_DIR = "/usr/share/fonts/dejavu";
    doc.registerFont("Body", `${PDF_FONT_DIR}/DejaVuSans.ttf`);
    doc.registerFont("Body-Bold", `${PDF_FONT_DIR}/DejaVuSans-Bold.ttf`);
    doc.registerFont("Mono", `${PDF_FONT_DIR}/DejaVuSansMono.ttf`);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", customerView ? `attachment; filename="Anleitung-${e.id}.pdf"` : `inline; filename="know-${e.id}.pdf"`);
    doc.pipe(res);

    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - 112;

    // Header band — Logos: IT-Betrieb links, bei Kundeneinträgen der Kunde rechts.
    doc.rect(0, 0, pageWidth, 84).fill(PDF_ACCENT);
    const logos = drawLogos(doc, await branding.load(e.visibility === "kunde" ? e.customer_central_id : null), { x: 56, y: 16, width: pageWidth - 112, height: 52 });
    const bandX = 56 + logos.leftWidth;
    const bandW = pageWidth - 112 - logos.leftWidth - logos.rightWidth;
    doc.fillColor("white").font("Body-Bold").fontSize(11).text(customerView ? BRAND_NAME : `know.${DOMAIN}`, bandX, 28, { width: bandW, lineBreak: false, ellipsis: true });
    doc.font("Body").fontSize(9).fillColor(PDF_ACCENT_LIGHT).text(customerView ? "Anleitung" : "Interne Wissensdatenbank", bandX, 44, { width: bandW, lineBreak: false, ellipsis: true });

    doc.fillColor(PDF_TEXT).font("Body-Bold").fontSize(18).text(e.title, 56, 112, { width: contentWidth });

    doc.moveDown(0.4);
    const metaParts = customerView
      ? [e.category, `Stand ${new Date(e.updated_at || Date.now()).toLocaleDateString("de-DE")}`]
      : [e.category, `erstellt von ${(await personName(e.created_by)) || "unbekannt"} am ${new Date(e.created_at).toLocaleDateString("de-DE")}`];
    if (!customerView && e.last_verified_at) metaParts.push(`zuletzt geprüft am ${new Date(e.last_verified_at).toLocaleDateString("de-DE")}`);
    doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(metaParts.filter(Boolean).join("   ·   "));

    if (!customerView && (e.tags || []).length > 0) {
      doc.moveDown(0.6);
      let x = 56;
      let y = doc.y;
      doc.fontSize(8).font("Body");
      for (const t of e.tags) {
        const w = doc.widthOfString(t) + 14;
        if (x + w > 56 + contentWidth) {
          x = 56;
          y += 20;
        }
        doc.roundedRect(x, y, w, 16, 8).strokeColor(PDF_ACCENT).lineWidth(0.75).stroke();
        doc.fillColor(PDF_ACCENT).text(t, x + 7, y + 4, { lineBreak: false });
        x += w + 6;
      }
      doc.y = y + 24;
    } else {
      doc.moveDown(0.8);
    }

    doc.moveTo(56, doc.y).lineTo(56 + contentWidth, doc.y).strokeColor(PDF_BORDER).lineWidth(1).stroke();

    if (e.context) {
      pdfSectionHeading(doc, customerView ? "Worum es geht" : "Problem");
      renderFormattedParagraph(doc, e.context, { x: 56, width: contentWidth });
    }

    pdfSectionHeading(doc, customerView ? "Schritte" : "Lösung");
    const steps = Array.isArray(e.solution_steps) ? e.solution_steps : [];
    // One call for the whole list (not one per step) — see renderFormattedParagraph's own comment
    // for why: chaining separate calls via doc.y round-tripping between them proved unreliable,
    // so step breaks are instead forced with literal "\n\n" tokens inside a single paragraph.
    const stepsText = steps.map((step, i) => `**${i + 1}.**  ${step}`).join("\n\n");
    renderFormattedParagraph(doc, stepsText, { x: 56, width: contentWidth });

    if (attachmentNames.length > 0) {
      pdfSectionHeading(doc, customerView ? "Anhänge (im Kundenportal)" : `Anhänge (in ${appName("know")} unter know.${DOMAIN})`);
      doc.x = 56;
      doc.font("Body").fontSize(9.5).fillColor(PDF_MUTED).text(attachmentNames.join(", "));
    }

    // Footer on every page, added after content so the final page count is known. Every call here
    // uses an explicit x/y with lineBreak:false — without it, pdfkit's normal flowing-text mode
    // runs its own "does this fit above the bottom margin" check, and since a footer is
    // deliberately placed *inside* the margin, that check was silently inserting extra blank
    // pages (a real bug hit while building this: a short one-page entry came out as 3 pages).
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = doc.page.height - 44;
      doc.moveTo(56, footerY).lineTo(pageWidth - 56, footerY).strokeColor(PDF_BORDER).lineWidth(0.75).stroke();
      doc.font("Body").fontSize(8).fillColor(PDF_MUTED);
      doc.text(`Generiert am ${new Date().toLocaleDateString("de-DE")}`, 56, footerY + 8, { lineBreak: false });
      const pageLabel = `Seite ${i - range.start + 1} / ${range.count}`;
      doc.text(pageLabel, pageWidth - 56 - doc.widthOfString(pageLabel), footerY + 8, { lineBreak: false });
    }

    doc.end();
}

function csvEscape(val) {
  const s = val === null || val === undefined ? "" : String(val);
  // Formula injection: Excel/LibreOffice execute a cell starting with = + - @ (or a leading
  // tab/CR) as a formula when the export is opened. KB entries are free text and CSV import, so
  // that leading character is attacker-controllable — prefix a single quote to neutralise it.
  // The quote is a display-only hint to the spreadsheet, it is not part of the value.
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  if (/[";\n]/.test(safe)) return '"' + safe.replace(/"/g, '""') + '"';
  return safe;
}

function stepsToText(steps) {
  return (Array.isArray(steps) ? steps : []).map((s, i) => `${i + 1}. ${s}`).join(" | ");
}

app.get("/api/export.csv", async (req, res) => {
  try {
    const trash = trashFilterClause(await trashedIds(), 1);
    const result = await pool.query(`SELECT * FROM entries WHERE ${trash.sql} ORDER BY created_at ASC`, trash.params);
    const header = [
      "created_at",
      "title",
      "kategorie",
      "kontext",
      "loesung",
      "tags",
      "angepinnt",
      "originaleingabe",
      "sichtbarkeit",
      "kunde",
      "vorlage",
    ];
    const lines = [header.join(";")];
    for (const e of result.rows) {
      lines.push(
        [
          e.created_at.toISOString(),
          csvEscape(e.title),
          csvEscape(e.category),
          csvEscape(e.context),
          csvEscape(stepsToText(e.solution_steps)),
          csvEscape((e.tags || []).join(";")),
          e.pinned ? "1" : "0",
          csvEscape(e.raw_input),
          csvEscape(e.visibility),
          csvEscape(e.customer),
          csvEscape(e.template),
        ].join(";")
      );
    }
    await logEntryEvent(pool, null, "", "export_csv", { count: result.rows.length }, currentUser(req));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="know-export-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send("﻿" + lines.join("\n"));
  } catch (err) {
    console.error("export error", err);
    res.status(500).send("Export fehlgeschlagen");
  }
});

// Minimal CSV parser supporting ; or , delimiter, quoted fields with "" escaping.
function parseCsv(text) {
  const delimiter = text.split("\n")[0].includes(";") ? ";" : ",";
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// Shared by both the CSV fast-path and the AI-assisted bulk-import commit below, so there's one
// single place that decides "does this title already exist" and does the actual INSERT.
//
// Seit der Tiefe-Runde 2026-09-26 läuft jede Zeile zuerst durch dieselbe ablehnende Prüfung wie ein
// von Hand gespeicherter Eintrag (validateEntryInput, Bauregel 16) und Kundeneinträge bekommen per
// eindeutigem Namensabgleich ihre zentrale Kennung (K1). Rückgabe: { status: "inserted" |
// "duplicate" | "invalid", error? }.
async function insertEntryIfNew(
  { title, category, tags, context, solution_steps, raw_input, pinned, created_by, created_at, visibility, customer, template },
  dir = null
) {
  const input = validateEntryInput({ title, category, tags, context, solution_steps, raw_input });
  if (input.error) return { status: "invalid", error: input.error };
  const v = input.value;
  const dup = await pool.query(`SELECT 1 FROM entries WHERE lower(title) = lower($1) LIMIT 1`, [v.title]);
  if (dup.rows.length > 0) return { status: "duplicate" };
  const vis = normalizeVisibility(visibility, customer);
  const finalVisibility = vis.error ? "intern" : vis.visibility;
  const finalCustomer = vis.error ? "" : vis.customer;
  const centralId = finalVisibility === "kunde" ? centralIdForName(finalCustomer, dir) : null;
  await pool.query(
    `INSERT INTO entries (title, category, tags, context, solution_steps, raw_input, pinned, created_by, created_at, visibility, customer, customer_central_id, customer_link_source, template)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      v.title,
      v.category || "Sonstiges",
      (v.tags || []).slice(0, 5),
      v.context || "",
      JSON.stringify(v.solution_steps || []),
      v.raw_input || "",
      !!pinned,
      created_by,
      created_at || new Date(),
      finalVisibility,
      finalCustomer,
      centralId,
      centralId ? "import-name" : null,
      getTemplate(template).key,
    ]
  );
  return { status: "inserted" };
}

// Zählt die Ergebnisse von insertEntryIfNew für die Rückmeldung an die Oberfläche; fehlerhafte
// Zeilen mit Grund (höchstens 20), statt still verworfen zu werden.
function importTally() {
  const t = { imported: 0, skipped: 0, invalid: 0, errors: [] };
  t.add = (result, label) => {
    if (result.status === "inserted") t.imported++;
    else if (result.status === "duplicate") t.skipped++;
    else {
      t.invalid++;
      if (t.errors.length < 20) t.errors.push({ row: label, error: result.error });
    }
  };
  t.result = () => ({ imported: t.imported, skipped: t.skipped, invalid: t.invalid, errors: t.errors });
  return t;
}

async function importCsv(buffer) {
  const text = buffer.toString("utf8").replace(/^﻿/, "");
  const rows = parseCsv(text);
  if (rows.length < 2) throw Object.assign(new Error("CSV enthält keine Datenzeilen"), { status: 400 });

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name) => header.indexOf(name);
  const iCreated = idx("created_at");
  const iTitle = idx("title");
  const iCategory = idx("kategorie");
  const iContext = idx("kontext");
  const iSolution = idx("loesung");
  const iTags = idx("tags");
  const iPinned = idx("angepinnt");
  const iRaw = idx("originaleingabe");
  const iVisibility = idx("sichtbarkeit");
  const iCustomer = idx("kunde");
  const iTemplate = idx("vorlage");
  if (iTitle === -1) throw Object.assign(new Error("Spalte 'title' fehlt in der CSV"), { status: 400 });

  const tally = importTally();
  const dir = await customersProxy.directory();
  let rowNo = 1;
  for (const r of rows.slice(1)) {
    rowNo++;
    const title = r[iTitle]?.trim();
    if (!title) continue;
    const solutionRaw = iSolution >= 0 ? r[iSolution] || "" : "";
    const steps = solutionRaw
      .split("|")
      .map((s) => s.replace(/^\s*\d+\.\s*/, "").trim())
      .filter(Boolean);
    const tags = iTags >= 0 ? (r[iTags] || "").split(";").map((t) => t.trim()).filter(Boolean) : [];
    const createdAt = iCreated >= 0 && r[iCreated] ? new Date(r[iCreated]) : new Date();
    const pinned = iPinned >= 0 && ["1", "true", "wahr", "ja"].includes((r[iPinned] || "").trim().toLowerCase());
    const inserted = await insertEntryIfNew({
      title,
      category: iCategory >= 0 ? r[iCategory] || "Sonstiges" : "Sonstiges",
      tags,
      context: iContext >= 0 ? r[iContext] || "" : "",
      solution_steps: steps.length > 0 ? steps : [solutionRaw].filter(Boolean),
      raw_input: iRaw >= 0 ? r[iRaw] || "" : "",
      pinned,
      created_by: "import",
      created_at: isNaN(createdAt.getTime()) ? new Date() : createdAt,
      visibility: iVisibility >= 0 ? r[iVisibility] || "intern" : "intern",
      customer: iCustomer >= 0 ? r[iCustomer] || "" : "",
      template: iTemplate >= 0 ? r[iTemplate] || "" : "",
    }, dir);
    tally.add(inserted, `Zeile ${rowNo}: ${title.slice(0, 60)}`);
  }
  return tally.result();
}

// Everything that isn't our own CSV round-trip format (a vendor-supplied error list in Excel,
// a PDF troubleshooting guide, plain text) has no fixed columns to map, so it's turned into raw
// text and then handed to the AI to split into candidate entries — reviewed by a human before
// anything is written, same "admin approves every row before commit" shape as doku's own
// Excel/network-scan importers.
const BULK_IMPORT_MAX_CHARS = 60000;

// Strips the kind of noise that PDF/text extraction typically carries but that adds nothing for
// the AI to structure from — repeated page headers/footers/page numbers (any short line that
// recurs 3+ times verbatim across the document) and runs of extra whitespace. Pure token-cost
// reduction: same information, fewer characters sent to the model.
function cleanExtractedText(text) {
  let cleaned = String(text || "").replace(/[ \t]+/g, " ").replace(/\r/g, "");
  const lines = cleaned.split("\n");
  const counts = new Map();
  for (const line of lines) {
    const key = line.trim();
    if (key.length < 3 || key.length > 80) continue; // only short lines are plausible headers/footers/page numbers
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const noisy = new Set([...counts.entries()].filter(([, c]) => c >= 3).map(([k]) => k));
  const filtered = noisy.size > 0 ? lines.filter((l) => !noisy.has(l.trim())) : lines;
  return filtered.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function extractImportText(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ext === ".pdf") {
    // Eigener Prozess mit 30-s-Limit und Größendeckel (lib/pdfText.js); Fehler tragen einen
    // HTTP-Status und werden vom /api/import-Handler als klare Meldung durchgereicht.
    return pdfToText(file.buffer);
  }
  if (ext === ".xlsx" || ext === ".xls") {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer);
    const lines = [];
    for (const sheet of wb.worksheets) {
      sheet.eachRow((row) => {
        const cells = row.values
          .slice(1)
          .map((v) => (v == null ? "" : typeof v === "object" && v.text ? v.text : String(v)))
          .filter((v) => v.trim() !== "");
        if (cells.length > 0) lines.push(cells.join(" | "));
      });
    }
    return lines.join("\n");
  }
  // .txt/.md or anything else unrecognised: treat as plain text.
  return file.buffer.toString("utf8");
}

async function bulkStructureEntries(text) {
  const msg = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 8000,
    system:
      "Du strukturierst ein Dokument, das mehrere technische Problem-/Lösungsbeschreibungen eines Herstellers/Systemhauses " +
      "enthalten kann (z.B. eine Fehlerliste oder ein Troubleshooting-Guide), in eine Liste einzelner Einträge im festen JSON-Format. " +
      "Finde JEDEN eigenständigen Fehler/jedes Problem im Dokument und erstelle dafür einen eigenen Eintrag. " +
      "Ignoriere Inhaltsverzeichnisse, Deckblätter, Werbetexte und Passagen ohne konkretes Problem. " +
      "Antworte AUSSCHLIESSLICH mit validem JSON, keine Erklärungen, kein Markdown-Codeblock drumherum.\n\n" +
      "Regeln pro Eintrag (identisch zu einzeln erfassten Einträgen):\n" +
      '- "title": max. 70 Zeichen, Format "System – Problem".\n' +
      `- "category": eine aus: ${CATEGORIES.join(", ")}\n` +
      '- "context": PFLICHTFELD, niemals leer. 1-2 Sätze, die beschreiben WIE/WANN sich das Problem zeigt.\n' +
      '- "solution_steps": Lösung als nummerierte Einzelschritte (Array von Strings). Menüpunkte/UI-Begriffe **fett** hervorheben, literale Befehle/Dateipfade/Werte/Fehlercodes in `Backticks`. Erfinde KEINE Schritte, die nicht im Dokument stehen.\n' +
      '- "tags": maximal 5 Stichworte, erstes Tag = Marke/Produkt falls erkennbar.\n\n' +
      'Format: {"entries": [{"title": string, "category": string, "context": string, "solution_steps": string[], "tags": string[]}]}',
    messages: [{ role: "user", content: text.slice(0, BULK_IMPORT_MAX_CHARS) }],
  });
  const raw = msg.content[0].text.trim();
  const parsed = parseModelJson(raw);
  if (!parsed) {
    // Der Aufrufer (/api/import) reicht err.status + err.message durch: der Nutzer sieht
    // "nicht verwertbar, bitte erneut" statt eines pauschalen "Import fehlgeschlagen".
    console.error("import JSON parse failed, raw model output was:", raw);
    const err = new Error("Die KI-Antwort war nicht verwertbar, bitte den Import erneut starten.");
    err.status = 502;
    throw err;
  }
  // Jeder Kandidat einzeln auf die erwartete Form gebracht; unbrauchbare (ohne Titel/Schritte)
  // fallen weg, statt in der Vorschau als leere Zeile oder beim Übernehmen als Fehler aufzutauchen.
  return Array.isArray(parsed.entries)
    ? parsed.entries.map(normalizeStructured).filter(Boolean).map(({ possible_duplicate_of, ...rest }) => rest)
    : [];
}

// Enger gefasst (10/min): ein Import schickt ein ganzes Dokument an das Modell und lässt bis zu
// 8000 Token erzeugen — der mit Abstand teuerste Aufruf in dieser Anwendung. Von Hand importiert
// niemand zehn Dateien in einer Minute.
app.post("/api/import", rateLimit.perUser(10, "import", currentUser), importUpload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "keine Datei" });
  const ext = path.extname(req.file.originalname).toLowerCase();
  try {
    // Nur echte .csv-Dateien laufen durch den CSV-Pfad (eine Datei ohne Endung ist Text).
    if (ext === ".csv") {
      const result = await importCsv(req.file.buffer);
      return res.json(result);
    }

    // Re-uploading the exact same file (double-click, or trying again after not committing the
    // preview) reuses the cached AI result instead of spending tokens on an identical call.
    const fileHash = crypto.createHash("sha256").update(req.file.buffer).digest("hex");
    const cached = await pool.query(`SELECT candidates FROM import_cache WHERE file_hash = $1`, [fileHash]);
    if (cached.rows.length > 0) {
      return res.json({ candidates: cached.rows[0].candidates, cached: true });
    }

    const rawText = await extractImportText(req.file);
    if (!rawText || !rawText.trim()) {
      return res.status(400).json({ error: "Konnte keinen Text aus der Datei extrahieren." });
    }
    const text = cleanExtractedText(rawText);
    if (!anthropicGuard.requireConfigured(req, res)) return;
    const candidates = await bulkStructureEntries(text);
    if (candidates.length === 0) {
      return res.status(400).json({ error: "Die KI konnte keine einzelnen Einträge im Dokument erkennen." });
    }
    pool
      .query(`INSERT INTO import_cache (file_hash, candidates) VALUES ($1, $2) ON CONFLICT (file_hash) DO NOTHING`, [
        fileHash,
        JSON.stringify(candidates),
      ])
      .catch((err) => console.error("import_cache insert failed (non-fatal)", err));
    res.json({ candidates, truncated: text.length > BULK_IMPORT_MAX_CHARS });
  } catch (err) {
    console.error("import error", err);
    res.status(err.status || 500).json({ error: err.status ? err.message : "Import fehlgeschlagen" });
  }
});

// Commits the (human-reviewed) candidates from the AI-assisted bulk import above. Kept as its own
// endpoint rather than folded into /api/import so the preview step is unavoidable — nothing from
// an AI-parsed document lands in the KB without a person looking at the list first.
app.post("/api/import/commit", async (req, res) => {
  const { entries } = req.body;
  if (!Array.isArray(entries) || entries.length === 0) return res.status(400).json({ error: "keine Einträge" });
  try {
    const tally = importTally();
    for (const raw of entries.slice(0, 500)) {
      // Die Vorschau kommt vom Browser zurück — dieselbe Formprüfung wie für eine Modellantwort.
      const e = normalizeStructured(raw);
      if (!e) continue;
      const inserted = await insertEntryIfNew({
        title: e.title,
        category: CATEGORIES.includes(e.category) ? e.category : "Sonstiges",
        tags: e.tags,
        context: e.context,
        solution_steps: e.solution_steps,
        raw_input: "",
        created_by: currentUser(req),
      });
      tally.add(inserted, e.title.slice(0, 60));
    }
    res.json(tally.result());
  } catch (err) {
    console.error("import commit error", err);
    res.status(500).json({ error: "Import fehlgeschlagen" });
  }
});

// --- K1: Kundeneinträge nachträglich mit der zentralen Kennung verknüpfen --------------------------
// Beim Start und danach alle 6 Stunden (idempotent): Einträge "kunde" ohne Kennung per eindeutigem
// Namensabgleich (aktuelle UND frühere Namen, lib/customerLink.js) verknüpfen, markiert mit
// customer_link_source = 'auto-name' (rückverfolgbar/umkehrbar). Mehrdeutige oder unbekannte Namen
// werden NICHT geraten, sondern in customer_link_issues gemeldet (Mehr → „Kundenzuordnung prüfen“).
// Ohne erreichbaren Kundenstamm passiert nichts.
async function linkCustomerEntries() {
  const dir = await customersProxy.directory();
  const { rows } = await pool.query(
    `SELECT id, customer FROM entries WHERE visibility = 'kunde' AND customer_central_id IS NULL AND btrim(customer) <> ''`
  );
  const plan = planCustomerLinks(rows, dir);
  if (plan.skipped) return { skipped: true, linked: 0, issues: 0 };
  let linked = 0;
  for (const l of plan.links) {
    const r = await pool.query(
      `UPDATE entries SET customer_central_id = $1, customer_link_source = 'auto-name' WHERE id = $2 AND customer_central_id IS NULL`,
      [l.centralId, l.id]
    );
    linked += r.rowCount;
  }
  await pool.query(`DELETE FROM customer_link_issues WHERE NOT (entry_id = ANY($1::int[]))`, [plan.issues.map((i) => i.id)]);
  for (const i of plan.issues) {
    await pool.query(
      `INSERT INTO customer_link_issues (entry_id, customer, reason, candidates, checked_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (entry_id) DO UPDATE SET customer = excluded.customer, reason = excluded.reason, candidates = excluded.candidates, checked_at = now()`,
      [i.id, i.customer, i.reason, JSON.stringify(i.candidates)]
    );
  }
  if (linked || plan.issues.length) console.log(`know: Kundenzuordnung — ${linked} verknüpft, ${plan.issues.length} unklar`);
  return { skipped: false, linked, issues: plan.issues.length };
}

// Datenschutz: Fragen im Assistenten-Protokoll nach 180 Tagen ohne Personenbezug (Lückenanalyse
// braucht nur die Frage, nicht wer sie gestellt hat).
async function anonymizeAssistantLog() {
  const r = await pool.query(`UPDATE assistant_log SET asked_by = '' WHERE asked_at < now() - interval '180 days' AND asked_by <> ''`);
  return r.rowCount;
}

async function runMaintenance() {
  await linkCustomerEntries().catch((err) => console.error("know: Kundenzuordnung fehlgeschlagen:", err.message));
  // Ereignis-Rückgrat: neu fällige Prüfungen als knowledge.review_due (je Fälligkeit einmal).
  await knowEvents.runReviewDue(pool, { defaultMonths: DEFAULT_REVIEW_MONTHS });
  await anonymizeAssistantLog().catch((err) => console.error("know: Anonymisierung fehlgeschlagen:", err.message));
}
const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;

app.get("/api/customer-links", async (req, res) => {
  try {
    const issues = await pool.query(
      `SELECT i.entry_id, i.customer, i.reason, i.candidates, i.checked_at, e.title
         FROM customer_link_issues i JOIN entries e ON e.id = i.entry_id
        WHERE e.customer_central_id IS NULL
        ORDER BY i.reason, lower(i.customer), e.title`
    );
    const auto = await pool.query(`SELECT COUNT(*)::int AS n FROM entries WHERE customer_link_source = 'auto-name'`);
    res.json({ issues: issues.rows, autoLinked: auto.rows[0].n });
  } catch (err) {
    console.error("customer-links error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.post("/api/customer-links/run", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Nur für Administratoren" });
  try {
    res.json(await linkCustomerEntries());
  } catch (err) {
    console.error("customer-links run error", err);
    res.status(500).json({ error: "Zuordnung fehlgeschlagen" });
  }
});

// Protokoll (Löschen, Anhänge, Freigabelinks, Export) für Admins.
app.get("/api/entry-events", async (req, res) => {
  if (!isAdminReq(req)) return res.status(403).json({ error: "Nur für Administratoren" });
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
  try {
    const { rows } = await pool.query(`SELECT * FROM entry_events ORDER BY at DESC, id DESC LIMIT $1`, [limit]);
    res.json({ events: rows });
  } catch (err) {
    console.error("entry-events error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

// --- Wissensportal (lib/portal.js) -----------------------------------------------------------------
// Bereiche global = mit allen geteilt (alle sehen sie; ändern der Ersteller und wer das Recht
// „know.portal-global" aus den Rollen hat, Admins immer) oder persönlich (nur der Besitzer). Beides
// darf jeder anlegen. Besitzer/Ersteller ist der Authentik-Benutzername.
const portal = createPortalStore(pool);
function portalUser(req) {
  return headerUtf8(req, "X-Authentik-Username") || currentUser(req);
}
async function canEditGlobalPortal(req) {
  return perms.has(req, "know.portal-global");
}
const portalRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
// Lädt den Bereich und prüft, ob der Nutzer ihn sieht (sonst 404) bzw. ändern darf (sonst 403).
async function portalSection(req, res, { modify }) {
  const section = await portal.getSection(req.params.id);
  const user = portalUser(req);
  if (!section || !canSee(section, user)) {
    res.status(404).json({ error: "Bereich nicht gefunden." });
    return null;
  }
  if (modify && !canModify(section, user, await canEditGlobalPortal(req))) {
    res.status(403).json({ error: "Geteilte Bereiche anderer ändert nur, wer das Recht „Geteilte Portal-Bereiche verwalten“ hat (Einstellungen → Rollen)." });
    return null;
  }
  return section;
}

app.get("/api/portal", portalRoute(async (req, res) => {
  const user = portalUser(req);
  const canGlobal = await canEditGlobalPortal(req);
  // Einträge von Kunden im Papierkorb erscheinen auch im Wissensportal nicht (auch nicht als Titel).
  const sections = await portal.load(user, { trashed: await trashedIds() });
  res.json({
    canEditGlobal: canGlobal,
    user,
    sections: sections.map((s) => ({
      ...s,
      mine: s.scope === "personal" || s.createdBy === user,
      editable: canModify(s, user, canGlobal),
      reorderable: canReorder(s, user, canGlobal),
    })),
  });
}));

app.post("/api/portal/sections", portalRoute(async (req, res) => {
  const v = validateSection(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const user = portalUser(req);
  if ((await portal.countOwn(user)) >= PORTAL_LIMITS.sectionsPerUser) {
    return res.status(400).json({ error: `Höchstens ${PORTAL_LIMITS.sectionsPerUser} eigene Bereiche.` });
  }
  res.status(201).json({ section: await portal.createSection(v.value, user) });
}));

app.patch("/api/portal/sections/:id", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: true });
  if (!section) return;
  const b = req.body || {};
  const move = b.move === "up" || b.move === "down" ? b.move : null;
  // Erst alles prüfen, dann schreiben — sonst bliebe bei 403 eine halbe Änderung stehen.
  if (move && !canReorder(section, portalUser(req), await canEditGlobalPortal(req))) {
    return res.status(403).json({ error: "Die Reihenfolge der geteilten Bereiche ändert nur, wer das Recht „Geteilte Portal-Bereiche verwalten“ hat." });
  }
  let title = null;
  if (b.title !== undefined) {
    const v = validateSection({ title: b.title }, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    title = v.value.title;
  }
  if (title !== null) await portal.renameSection(section.id, title);
  if (move) await portal.moveSection(section, move, portalUser(req));
  res.json({ ok: true });
}));

app.delete("/api/portal/sections/:id", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: true });
  if (!section) return;
  await portal.deleteSection(section.id);
  res.status(204).end();
}));

// Eigenen persönlichen Bereich mit allen Kollegen teilen — darf jeder Besitzer.
app.post("/api/portal/sections/:id/share", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: true });
  if (!section) return;
  if (section.scope !== "personal") return res.status(400).json({ error: "Der Bereich ist schon geteilt." });
  await portal.makeGlobal(section, portalUser(req));
  res.json({ ok: true });
}));

// Geteilten Bereich wieder auf „nur ich“ zurücknehmen — nur, wer ihn angelegt hat.
app.post("/api/portal/sections/:id/unshare", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: true });
  if (!section) return;
  if (section.scope !== "global") return res.status(400).json({ error: "Der Bereich ist nicht geteilt." });
  if (section.createdBy !== portalUser(req)) return res.status(403).json({ error: "Nur wer den Bereich angelegt hat, kann das Teilen beenden." });
  await portal.makePersonal(section);
  res.json({ ok: true });
}));

// Kopie als persönlicher Bereich — auch von einem globalen, den man selbst anpassen möchte.
app.post("/api/portal/sections/:id/copy", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: false });
  if (!section) return;
  const user = portalUser(req);
  if ((await portal.countOwn(user)) >= PORTAL_LIMITS.sectionsPerUser) {
    return res.status(400).json({ error: `Höchstens ${PORTAL_LIMITS.sectionsPerUser} eigene Bereiche.` });
  }
  res.status(201).json({ section: await portal.copyToPersonal(section, user) });
}));

// Globalen Bereich nur für sich aus- bzw. wieder einblenden.
app.post("/api/portal/sections/:id/hide", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: false });
  if (!section) return;
  await portal.setHidden(section.id, portalUser(req), (req.body || {}).hidden !== false);
  res.json({ ok: true });
}));

app.post("/api/portal/sections/:id/items", portalRoute(async (req, res) => {
  const section = await portalSection(req, res, { modify: true });
  if (!section) return;
  const v = validateItem(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  if (v.value.kind === "entry" && !(await portal.entryExists(v.value.entryId))) return res.status(404).json({ error: "Eintrag nicht gefunden." });
  if ((await portal.countItems(section.id)) >= PORTAL_LIMITS.itemsPerSection) {
    return res.status(400).json({ error: `Höchstens ${PORTAL_LIMITS.itemsPerSection} Inhalte je Bereich.` });
  }
  res.status(201).json({ item: await portal.addItem(section.id, v.value, portalUser(req)) });
}));

// Inhalt über seinen Bereich prüfen (sehen/ändern wie beim Bereich).
async function portalItem(req, res) {
  const item = await portal.getItem(req.params.id);
  if (!item) {
    res.status(404).json({ error: "Nicht gefunden." });
    return null;
  }
  req.params.id = String(item.sectionId);
  const section = await portalSection(req, res, { modify: true });
  return section ? item : null;
}

app.patch("/api/portal/items/:id", portalRoute(async (req, res) => {
  const item = await portalItem(req, res);
  if (!item) return;
  const b = req.body || {};
  const v = validateItem(b, { partial: true, kind: item.kind });
  if (v.error) return res.status(400).json({ error: v.error });
  await portal.updateItem(item.id, v.value);
  if (b.move === "up" || b.move === "down") await portal.moveItem(item, b.move);
  res.json({ ok: true });
}));

app.delete("/api/portal/items/:id", portalRoute(async (req, res) => {
  const item = await portalItem(req, res);
  if (!item) return;
  await portal.deleteItem(item.id);
  res.status(204).end();
}));

// --- Handbuch (lib/handbook.js) ---
// Eigener Bereich neben den Wissenseinträgen: Kapitel aus know/handbuch/*.md, beim Start einmal
// gerendert. Lesen darf jeder mit Zugang zu know; bearbeitet wird im Repo, nicht in der Oberfläche.
const handbook = loadHandbook(path.join(__dirname, "handbuch"), { brandName: BRAND_NAME, domain: DOMAIN });
for (const p of handbook.problems) console.warn("Handbuch:", p);

app.get("/api/handbuch", async (req, res) => {
  // Kundenportal (Tiefe-Runde portal-inhalte): welche Kundenkapitel dort freigeschaltet sind.
  let portalSlugs = [];
  try {
    portalSlugs = (await pool.query("SELECT slug FROM handbook_portal ORDER BY slug")).rows.map((r) => r.slug);
  } catch (err) {
    console.error("handbook portal list error", err.message);
  }
  res.json({ parts: tableOfContents(handbook), portalSlugs });
});

// Kundenkapitel („Für Kunden“, zielgruppe kunde) im Kundenportal zeigen -- Vorgabe aus. Andere
// Kapitel lassen sich nicht freischalten.
app.put("/api/handbuch/kapitel/:slug/portal", async (req, res) => {
  const chapter = handbook.bySlug.get(String(req.params.slug));
  if (!chapter) return res.status(404).json({ error: "Dieses Kapitel gibt es nicht." });
  if (chapter.audience !== "kunde") return res.status(409).json({ error: "Nur Kapitel für Kunden können im Kundenportal erscheinen." });
  const visible = req.body && req.body.visible;
  if (typeof visible !== "boolean") return res.status(400).json({ error: "visible (true/false) erforderlich" });
  if (visible) {
    await pool.query(
      "INSERT INTO handbook_portal (slug, updated_by) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET updated_by = excluded.updated_by, updated_at = now()",
      [chapter.slug, currentUser(req)]
    );
  } else {
    await pool.query("DELETE FROM handbook_portal WHERE slug = $1", [chapter.slug]);
  }
  res.json({ slug: chapter.slug, portalVisible: visible });
});

app.get("/api/handbuch/suche", (req, res) => {
  const q = String(req.query.q || "").slice(0, 200);
  res.json({ query: q, hits: searchHandbook(handbook, q) });
});

app.get("/api/handbuch/kapitel/:slug", (req, res) => {
  const chapter = handbook.bySlug.get(String(req.params.slug));
  if (!chapter) return res.status(404).json({ error: "Dieses Kapitel gibt es nicht." });
  res.json(chapterPayload(chapter));
});

const HANDBOOK_PAGE = path.join(__dirname, "public", "handbuch.html");
app.get(["/handbuch", "/handbuch/:slug"], (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(HANDBOOK_PAGE);
});

app.use(express.static(path.join(__dirname, "public"), {
  maxAge: "5m",
  // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
  setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); },
}));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Zentrale Fehler-Middleware (vierstellige Signatur, zuletzt registriert, wie Express es verlangt).
// Fängt alles auf, was die Umhüllung oben weiterreicht, und antwortet sauber mit 500, statt die
// Anfrage hängen zu lassen. Gibt niemals err.message nach aussen: was hier ankommt, hat keine
// Route in eine eigene klare Meldung übersetzt, enthält also Interna (Stack, SQL-Fragmente).
app.use((err, req, res, next) => {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungültige Anfrage.";
  if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
    return res.status(status).json({ error: message });
  }
  res.status(status).type("text/plain").send(message);
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = process.env.PORT || 3000;
initDb()
  .then(() => portal.ensureSchema())
  // schema.sql und portal.ensureSchema sind eingefroren (Architektur-Review M3): neue
  // Schemaänderungen als Datei in know/migrations/ (YYYYMMDDHHMM_name.sql|js), docs/betrieb/migrationen.md.
  .then(() => migratePostgres(pool, { dir: path.join(__dirname, "migrations") }))
  .then(() => {
    knowEvents.start(pool, { publicBase: PUBLIC_BASE_URL });
    app.listen(PORT, () => console.log(`know listening on ${PORT}`));
    // Wartung (K1-Verknüpfung, Anonymisierung) im Hintergrund; hält den Prozess nicht am Leben.
    // Wartung wirft nie nach außen; ein unerwarteter Fehler landet trotzdem im Log statt als
    // unbehandelte Ablehnung (die process.on("unhandledRejection") oben nur noch protokolliert).
    const maintain = () => runMaintenance().catch((err) => console.error("know: Wartung fehlgeschlagen:", err && err.message));
    maintain();
    setInterval(maintain, MAINTENANCE_INTERVAL_MS).unref();
    // Endgültig gelöschte Kunden (Audit E6): stündlich deren Kundeneinträge samt Anhängen löschen
    // (lib/customerPurge.js). Ohne erfolgreichen Abruf des Kundenstamms wird nichts gelöscht.
    const purgeCustomers = () =>
      customersProxy
        .purgedIds()
        .then((purged) => purgeCustomerEntries({ pool, purged, uploadDir: UPLOAD_DIR }))
        .catch((err) => console.error("know: Kunden-Purge fehlgeschlagen:", err && err.message));
    purgeCustomers();
    setInterval(purgeCustomers, 60 * 60 * 1000).unref();
  })
  .catch((err) => {
    console.error("DB init failed", err);
    process.exit(1);
  });
