"use strict"; require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// customers — zentraler Kundenstamm des Werkzeug-Stacks: die eine Kundenakte, aus der sich alle
// anderen Apps bedienen. Routen und Verdrahtung; die Logik (Validierung, Nummernkreis, Cockpit,
// Zusammenführen, CSV) liegt in lib/.
//
// PUBLIC PATHS: keine. Jeder Pfad (außer /healthz) verlangt eine Prüfung:
//   /api/internal/*  für die App-Backends (Pull, match, Kontakte, lookup) — nur Dienst-Tokens
//                    (lib/caller-auth.js, Allowlist je Route; /portal/* nur iss portal).
//   /api/*, Oberfläche hinter Authentik — App-Sperre X-Internal-Auth = UI_SECRET (CUSTOMERS_UI_SECRET),
//                    das nur Caddy stempelt; /api/console/* zusätzlich CONSOLE_PROXY_SECRET.
"use strict";
// Dienst-Tokens (Paket service-auth 2026-10-01): eigene Identität für lib/service-auth.js.
const serviceAuth = require("@emha/stack-core/service-auth");
serviceAuth.configure({ app: "customers" });
const { plural } = require("@emha/stack-core/plural");
const express = require("express");
const PERMISSIONS = require("./lib/permissions");
const path = require("path");
const fs = require("fs");

const { getDb, currentVersion, nextVersion, newId, logChange, findByNormalizedName, getMeta } = require("./lib/db");
const { normalizeName, normalizeEmail } = require("./lib/normalize");
const { nextNumber, numberPrefix, setNumberPrefix, validatePrefix } = require("./lib/numbers");
const { COCKPIT_APPS } = require("./lib/apps");
const { cockpit, withoutGatedItems } = require("./lib/cockpit");
// Dieselbe Regel wie im Browser (public/kpi.js, UMD): RMM-Zeilen der Doku-Kachel nur mit rmm.view.
const { withoutRmmItems } = require("./public/kpi");
const { deadlines: fristenDeadlines, parseDays: parseFristenDays } = require("./lib/console/deadlines");
const { mergeCustomers, mergePreview, hideForeignSources, parseTags, parseCustomJson } = require("./lib/merge");
const { parseCustomerCsv, customersToCsv, csvTemplate, csvCell } = require("./lib/csv");
const { trashDays, setTrashDays, validateTrashDays, purgeCustomerRow, schedulePurge, TRASH_DAYS_MIN, TRASH_DAYS_MAX } = require("./lib/trash");
const purgeQueue = require("./lib/portal-purge-queue");
const auditRedactQueue = require("./lib/audit-redact-queue");
const ticketScrub = require("./lib/ticket-scrub-queue");
const V = require("./lib/validate");
const fields = require("./lib/fields");
const GROUPS = require("./lib/groups");
const { createConsoleRouter, createInternalConsoleRouter, createRateLimiter } = require("./console-api");
const { createPortalInternalRouter } = require("./lib/portal-internal");
const PORTAL_SECTIONS = require("./lib/portal-sections");
const portalAdmin = require("./lib/portal-admin-client");
const settingsMail = require("./lib/settings-mail-client");
const { createStaffDirectory, mergeStaff } = require("./lib/staff-directory");
const { createCache } = require("./lib/console/cache");
const { allowedWithCapability } = require("./lib/console/modules");
const CONTACTS = require("./lib/contacts");
const CHANGES = require("./lib/changes");
const { createExportHandler } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const CONTACTS_CSV = require("./lib/contacts-csv");
const PREFS = require("./lib/console/prefs");
const { ALL_KEYS: CATALOG_KEYS, uidOf } = require("@emha/stack-core/stack-perms");

// Die Kundenakte darf öfter geladen werden als die Attention Queue (man klickt sich durch
// mehrere Kunden), aber nicht in einer Schleife.
const COCKPIT_LIMIT_PER_MIN = 30;
const { recordEvent, purgeOldEvents, ingest } = require("./lib/console/events");
const { ensureSubscriptions, createDispatcher } = require("./lib/console/dispatch");
const { purgeInbox } = require("./lib/console/inbox");
const { purgeAttentionState } = require("./lib/console/attention-state");
const reconcile = require("./lib/reconcile");
const { createCallerAuth } = require("./lib/caller-auth");
// P13 on-offboarding: „Kunde einrichten" und Export-Paket der Kundenakte.
const ONBOARDING = require("./lib/onboarding");
const EXPORT_PKG = require("./lib/export-package");
const KIT = require("@emha/stack-core/customer-export-kit");
const { headerUtf8 } = require("@emha/stack-core/http");
// Rechte je Kunde (Kundenkreis): Riegel + Einordnung jeder Route, Cache-/Schutznetz-Bausteine der Console.
const { createScope, SYSTEM } = require("@emha/stack-core/stack-scope");
const scopeMap = require("./lib/scope-map");
const { circleKey } = require("./lib/console/scope-filter");

const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://customers.${DOMAIN}`;
const LIST_LIMIT = 500;
const PAGE_SIZES = [25, 50, 100, 200];
const BULK_MAX = 500;
const TICKETS_INTERNAL_URL = String(process.env.TICKETS_INTERNAL_URL || "http://tickets:3000").replace(/\/+$/, "");

// true, wenn der Browser die Anfrage erkennbar von einer fremden Origin schickt. Sec-Fetch-Site
// kann keine Webseite fälschen; fehlt er, entscheidet Origin gegen den Host. Ohne beide Header
// (Server-zu-Server, Tests) ist es kein Browser-Formular und bleibt erlaubt.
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

// Spaltenzuordnung für Teil-Updates: Feldname der API → Spalte der Tabelle.
const COLUMNS = {
  name: "name",
  shortName: "short_name",
  status: "status",
  industry: "industry",
  website: "website",
  email: "email",
  phone: "phone",
  street: "street",
  zip: "zip",
  city: "city",
  country: "country",
  vatId: "vat_id",
  notes: "notes",
  owner: "owner",
  portalEnabled: "portal_enabled",
};
const FIELD_LABELS = {
  name: "Name", shortName: "Kurzname", status: "Status", industry: "Branche", website: "Website",
  email: "E-Mail", phone: "Telefon", street: "Straße", zip: "PLZ", city: "Ort", country: "Land",
  vatId: "USt-ID", notes: "Notizen", tags: "Tags", owner: "Zuständig", portalEnabled: "Kundenportal",
};
// Feld-Diff der Stammdaten (lib/changes.js): Status und Portal als Wort, Tags als Liste.
const CUSTOMER_DIFF_SPEC = Object.entries(FIELD_LABELS).map(([key, label]) => {
  if (key === "status") return [key, label, (v) => (v ? V.STATUS_LABELS[v] || v : null)];
  if (key === "portalEnabled") return [key, label, (v) => (v == null ? null : v ? "eingeschaltet" : "ausgeschaltet")];
  return [key, label];
});
const BILLING_DIFF_SPEC = V.BILLING_FIELDS.map(([key, , label]) => [key, label]);
// Rechte der Tiefe-Runde (customers.abrechnung/export/auskunft) stehen im Rechte-Katalog
// (lib/stack-perms.js), Standard aus. Fehlt ein Schlüssel im Katalog (ältere Kopie), gilt das
// Ersatzrecht bzw. — ohne Ersatz — nur Administratoren.
const CATALOG = new Set(CATALOG_KEYS);

function createApp(options = {}) {
  const app = express();
  // Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).
  app.use(require("@emha/stack-core/http").apiPathGuard());
  const db = getDb();
  // Für die Tests injizierbar; im Betrieb das fetch von Node 20.
  const fetchImpl = options.fetch || ((...args) => globalThis.fetch(...args));
  const cockpitApps = options.cockpitApps || COCKPIT_APPS;
  const cockpitTimeoutMs = options.cockpitTimeoutMs;

  // Express 4's router does not catch a promise rejected inside an async handler — left alone,
  // such a request just hangs forever with no response ever sent. Wrapping the route methods here,
  // once and before any route is registered, forwards every async rejection to the central error
  // middleware at the bottom of this file instead (same pattern as status/profile/tickets).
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

  // "ok", bei betroffenem Kundenkreis (settings lange weg, kein Dienstschlüssel) mit Zusatz — bleibt 200.
  app.get("/healthz", (req, res) => res.status(200).send(require("@emha/stack-core/stack-perms").healthLine()));

  // Kundenportal (Spec §1.2): /api/internal/portal/* hat eine eigene, engere Prüfung — VOR der
  // allgemeinen Aufrufer-Prüfung unten: nur ein Dienst-Token von portal. Ein kompromittiertes Portal
  // kommt so nie an den ganzen Kundenstamm, und kein anderer Dienst an diese Endpunkte. Immer 404,
  // nie 403 — eine Ablehnung soll sich wie ein unbekannter Pfad anfühlen.
  app.use("/api/internal/portal", serviceAuth.serviceAuth({ app: "customers", allow: ["portal"], rejectStatus: 404, log: options.log || console }));
  // Übrige interne API: Dienst-Token + Allowlist je Route (lib/caller-auth.js).
  const callerAuth = createCallerAuth({ log: options.log || console });
  app.use(callerAuth.middleware);
  // Oberfläche, /api/* und /api/console/*: Caddy stempelt UI_SECRET (= CUSTOMERS_UI_SECRET), das
  // NUR Caddy und customers kennen (Härtung 2026-09-26). Der frühere Rückfall auf das gemeinsame
  // CUSTOMERS_INTERNAL_SECRET ist seit Paket vf-w3b-auth weg: ohne UI_SECRET ist die Oberfläche zu.
  const UI_SECRET = options.uiSecret !== undefined ? options.uiSecret : (process.env.UI_SECRET || "");
  if (!UI_SECRET) (options.log || console).warn("customers: UI_SECRET (CUSTOMERS_UI_SECRET) fehlt — die Oberfläche lehnt jede Anfrage ab.");
  const uiWant = UI_SECRET;
  app.use((req, res, next) => {
    // Bereits oben geprüft (eigenes Geheimnis bzw. Aufrufer-Prüfung) — die allgemeine Sperre
    // unten gilt nur noch für Oberfläche und /api/* (Caddy stempelt UI_SECRET).
    const lower = req.path.toLowerCase();
    if (lower === "/api/internal" || lower.startsWith("/api/internal/")) return next();
    // App-Sperre (Caddy → customers): bleibt dauerhaft beim Geheimnis, kein Dienst-Token.
    if (!serviceAuth.hasLegacySecret(req, uiWant)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  });
  app.set("trust proxy", true);
  // CSRF-Schutz (Muster settings/server.js): eine ändernde Browser-Anfrage muss von dieser Origin
  // kommen. Sonst könnte eine Seite derselben Site (Kundenwebsite unter *.sites.<domain>,
  // SameSite=Lax lässt die Sitzung mitgehen) per Formular mit text/plain z. B. den CSV-Import
  // oder das endgültige Löschen eines Kunden im Papierkorb auslösen — beides braucht keinen
  // JSON-Rumpf. /api/internal/* sprechen nur Server (Caddy beantwortet es von außen mit 404).
  app.use((req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
    const p = req.path.toLowerCase();
    if (p === "/api/internal" || p.startsWith("/api/internal/")) return next();
    if (crossSite(req)) return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt." });
    next();
  });
  // Kundenportal: eigener, eng geschnittener Router (Felder-Whitelist), eigenes Geheimnis
  // (Middleware oben). Mountpunkt VOR dem allgemeinen express.json() unten — der Router bringt
  // sein eigenes body-parser-Limit mit, kleiner als das der übrigen internen API.
  // Ereignisse des Portals (portal.login, portal.request): eigener Pfad hinter derselben
  // Portal-Sperre (nur Token von portal) wie der Portal-Router — das Portal kennt das Kundenstamm-Geheimnis
  // bewusst nicht. Herkunft ist fest "portal"; der Katalog lässt nur portal.* zu. Eigener
  // Body-Parser VOR dem Router (dessen 8-KB-Grenze reicht für einen Batch nicht).
  app.post("/api/internal/portal/events", express.json({ limit: "64kb" }), (req, res) => {
    const result = ingest(db, req.body, { app: "portal" });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result.value);
  });
  app.use("/api/internal/portal", createPortalInternalRouter({ db }));
  app.use(express.json({ limit: "256kb" }));
  // Rechte aus den Rollen der Einstellungen (lib/permissions.js) — vor allen Routen.
  app.use(PERMISSIONS.permissionMiddleware(authUser));
  // Kundenkreis (SCOPE_ENFORCE=off|log|on, Vorgabe off): der Kundenstamm führt die zentrale Kundenkennung selbst,
  // lokale ID = zentrale ID (idType "text"). Der Riegel ordnet JEDE Route ein (lib/scope-map.js); beschränkte Konten
  // bekommen für fremde und unbekannte Kunden dieselbe 404 wie die Handler, nicht eingeordnete /api/-Routen sind
  // für sie zu. Unbeschränkte und Superuser: unverändert.
  const scopes = createScope({
    app: "customers",
    idType: "text",
    isAdmin: (req) => authUser(req).isAdmin,
    username: (req) => authUser(req).username,
    permissionsFor: options.permissionsFor || undefined,
    notFound: (req, res) => res.status(404).json({ error: "Nicht gefunden" }),
  });
  app.use(scopes.guard(scopeMap(db)));
  app.use(express.static(path.join(__dirname, "public"), {
    maxAge: "5m",
    // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
    setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); },
  }));

  // --- Operations Console -------------------------------------------------------------------------
  // `/api/internal/events` und `/api/internal/sync-status` hängen am Kundenstamm-Secret wie alle
  // internen Routen. `/api/console/*` verlangt ZUSÄTZLICH das Console-Geheimnis, das nur Caddy
  // kennt — die Router dürfen deshalb nicht vertauscht werden (siehe Kopf von console-api.js).
  const consoleCache = options.consoleCache || createCache();
  // Dieselbe Bremse wie auf /api/console/attention: die Kundenakte fächert genauso breit aus.
  const cockpitLimiter = createRateLimiter({ limit: COCKPIT_LIMIT_PER_MIN });
  const limitCockpit = (req, res, next) => {
    const r = cockpitLimiter(authUser(req).username || "(anonym)");
    if (r.ok) return next();
    res.setHeader("Retry-After", String(r.retryAfter));
    return res.status(429).json({ error: "Zu viele Anfragen. Bitte einen Moment warten." });
  };
  // Die Fristen-Karte der Kundenakte (Paket P17 fristen) lädt zusätzlich zum Cockpit: eigener Topf, damit
  // eine geöffnete Kundenakte das Kontingent des Cockpits nicht halbiert.
  const deadlinesLimiter = createRateLimiter({ limit: COCKPIT_LIMIT_PER_MIN });
  const limitDeadlines = (req, res, next) => {
    const r = deadlinesLimiter(authUser(req).username || "(anonym)");
    if (r.ok) return next();
    res.setHeader("Retry-After", String(r.retryAfter));
    return res.status(429).json({ error: "Zu viele Anfragen. Bitte einen Moment warten." });
  };
  // Abonnenten des Ereignis-Rückgrats säen (lib/console/dispatch.js, idempotent); der
  // Dispatcher selbst läuft nur im echten Dienst (start() unten), nicht in Tests.
  try {
    ensureSubscriptions(db);
  } catch (err) {
    console.warn("customers: Ereignis-Abonnenten nicht gesät:", err && err.message);
  }
  app.locals.eventDispatcher = createDispatcher({ db, fetchImpl });
  app.use("/api/internal", createInternalConsoleRouter({
    db, headerUtf8, fetchImpl,
    // Sammel-Katalog für doku/tickets: derselbe Zwischenspeicher wie die Console-Route.
    cache: consoleCache, timeoutMs: options.consoleTimeoutMs || cockpitTimeoutMs, permissionsFor: options.permissionsFor,
  }));
  app.use("/api/console", createConsoleRouter({
    db,
    consoleSecret: () => (options.consoleSecret !== undefined ? options.consoleSecret : (process.env.CONSOLE_PROXY_SECRET || "")),
    fetchImpl,
    timeoutMs: options.consoleTimeoutMs || cockpitTimeoutMs,
    cache: consoleCache,
    authUser,
    permissionsFor: options.permissionsFor,
  }));

  function requireAdmin(req, res, next) {
    if (!authUser(req).isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
    next();
  }

  // --- Statements und Umwandlung ------------------------------------------------------------------
  const q = {
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    contact: db.prepare("SELECT * FROM contacts WHERE id = ?"),
    contactsOf: db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, name COLLATE NOCASE ASC"),
    changesOf: db.prepare("SELECT id, ts, actor, app, summary FROM changes WHERE customer_id = ? ORDER BY id DESC LIMIT 200"),
  };

  function customerOut(row) {
    if (!row) return null;
    return {
      id: row.id,
      number: row.number,
      name: row.name,
      shortName: row.short_name,
      status: row.status,
      industry: row.industry,
      website: row.website,
      email: row.email,
      phone: row.phone,
      street: row.street,
      zip: row.zip,
      city: row.city,
      country: row.country,
      vatId: row.vat_id,
      notes: row.notes,
      tags: parseTags(row.tags_json),
      customFields: parseCustomJson(row.custom_json),
      originApp: row.origin_app,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      mergedInto: row.merged_into,
      purgedAt: row.purged_at,
      portalEnabled: !!row.portal_enabled,
      // Review 2026-09-24, Befund 1 ("Stichtag"): wann das Portal für diesen Kunden zum ersten Mal
      // eingeschaltet wurde -- die Kundenakte zeigt das als "freigeschaltet seit …" an.
      portalEnabledAt: row.portal_enabled_at || null,
      // P9 portal-eins: Abschnittsschalter (Vorgabe alles aus), siehe lib/portal-sections.js.
      portalSections: PORTAL_SECTIONS.parse(row.portal_sections_json),
      owner: row.owner || null,
      billing: billingOut(row),
      automation: automationOut(row),
      // P4 Kundengruppen: [{ id, name, color }] — doku spiegelt sie über den Sync.
      groups: GROUPS.groupsOf(db, row.id),
      version: row.version,
    };
  }
  // Kundenschalter „Automatische Vorgänge" (Paket P7, Migration 16). Fehlt die Spalte (Zeile aus
  // der Zeit davor), gilt die Vorgabe an.
  function automationOut(row) {
    return { autoTickets: row.auto_tickets !== 0, autoResolve: row.auto_tickets_resolve !== 0 };
  }
  // Abrechnungsstamm (Tiefe-Runde 2026-09-26, Paket 5). Geht mit in den Sync, damit Apps wie
  // tickets ihn ohne zusätzlichen Aufruf kennen; `addressDiffers` sagt, ob die Rechnung an eine
  // andere Anschrift als die Firmenanschrift geht.
  function billingOut(row) {
    const b = {};
    for (const [key, column] of V.BILLING_FIELDS) b[key] = row[column] ?? null;
    b.vatId = row.vat_id || null;
    b.addressDiffers = !!(row.billing_name || row.billing_street || row.billing_zip || row.billing_city);
    return b;
  }
  const contactOut = CONTACTS.contactOut;
  function canKey(req, key, fallback = null) {
    const u = authUser(req);
    if (u.isAdmin) return true;
    if (CATALOG.has(key)) return u.can(key);
    return fallback ? u.can(fallback) : false;
  }

  function ctxOf(req) {
    const user = authUser(req);
    return {
      actor: (headerUtf8(req, "X-Actor") || user.username || "").slice(0, V.LIMITS.actor) || null,
      app: serviceAuth.callerApp(req).slice(0, V.LIMITS.app) || null,
      user,
    };
  }

  // --- Ereignisse ---------------------------------------------------------------------------------
  // customers ist Erzeuger UND Speicher der Ereignisbasis und braucht deshalb keine Outbox: es
  // schreibt direkt in `events`, innerhalb der Transaktion des Aufrufers. Ein Ereignis darf eine
  // Fachänderung nie scheitern lassen — recordEvent() wirft nicht, es verwirft und protokolliert.
  // `events` ist die ANZEIGE-Ebene (Timeline, Attention Queue); das Protokoll bleibt `changes`.
  function emitCustomerEvent(type, row, { actor = null } = {}, data = {}) {
    if (!row) return;
    recordEvent(db, {
      type,
      customer_id: row.id,
      actor: { kind: actor ? "user" : "system", name: actor },
      subject: { type: "customer", id: row.id, label: row.name, url: `${PUBLIC_BASE_URL}/#/kunden/${encodeURIComponent(row.id)}` },
      data,
    });
  }

  // Tag-Vorschlagsliste ergänzen, damit ein per API oder Import vergebener Tag im Filter auftaucht.
  const upsertTag = db.prepare("INSERT INTO tags (name, color) VALUES (?, 'grau') ON CONFLICT(name) DO NOTHING");
  function rememberTags(tags) {
    for (const t of tags || []) upsertTag.run(t);
  }

  // Neue Katalog-Tags legen nur Administratoren an (Nutzerentscheidung 2026-09-23). Ein normaler
  // Nutzer darf am Kunden nur Tags aus dem Katalog vergeben — und Tags behalten, die der Kunde schon
  // trägt (Altbestand, per Import vergeben). Eigener, ablehnender Schritt VOR dem Speichern.
  const allTagNames = db.prepare("SELECT name FROM tags");
  function rejectUnknownTags(req, tags, row) {
    if (tags === undefined || authUser(req).can("customers.tags-neu")) return null;
    // Vergleich in JS: SQLite-NOCASE kennt nur ASCII („Büro" ≠ „BÜRO").
    const known = new Set(allTagNames.all().map((r) => r.name.toLowerCase()));
    for (const t of parseTags(row && row.tags_json)) known.add(t.toLowerCase());
    const unknown = (tags || []).filter((t) => !known.has(String(t).toLowerCase()));
    if (!unknown.length) return null;
    return `Tag „${unknown.join("“, „")}“ gibt es noch nicht. Neue Tags legt die Administration unter Einstellungen → Kundenstamm an.`;
  }

  // Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich"): Ein-/Ausschalten für den ganzen Kunden
  // und der Zugriffsumfang je Ansprechpartner sind Administratorensache -- ein kompromittierter oder
  // unbedachter normaler Nutzer soll externen Kontakten nicht heimlich Zugang zu Tickets geben
  // können. Derselbe Aufbau wie rejectUnknownTags(): eigener, ablehnender Schritt VOR dem
  // Speichern, nicht nur in der Oberfläche versteckt.
  function rejectPortalChange(req, value) {
    if (value.portalEnabled === undefined || authUser(req).can("customers.portal")) return null;
    return "Das Kundenportal ein-/auszuschalten braucht das Recht „Kundenportal freischalten“.";
  }
  function rejectPortalAccessChange(req, value) {
    if (value.portalAccess === undefined || authUser(req).can("customers.portal")) return null;
    return "Den Portalzugang eines Ansprechpartners zu ändern braucht das Recht „Kundenportal freischalten“.";
  }

  // Tiefe-Audit A4 (customers, Befund 2): Die E-Mail-Adresse IST der Portalzugang -- Anmeldelinks
  // gehen an sie. Wer sie an einem Kontakt mit Portalzugang ändert, leitet den Zugang an ein anderes
  // Postfach um; das braucht deshalb dasselbe Recht wie die Vergabe selbst.
  function emailChanges(row, value) {
    if (value.email === undefined) return false;
    return normalizeEmail(value.email || "") !== normalizeEmail(row.email || "");
  }
  function hasPortalAccess(row) {
    return !!row.portal_access && row.portal_access !== "none";
  }
  function rejectPortalEmailChange(req, row, value) {
    if (!hasPortalAccess(row) || !emailChanges(row, value) || authUser(req).can("customers.portal")) return null;
    return "Die E-Mail-Adresse eines Ansprechpartners mit Portalzugang ändert nur, wer das Recht „Kundenportal freischalten“ hat.";
  }

  // Tiefe-Audit A4 (customers, Befund 1): Die interne API (rund 15 Apps dürfen sie
  // per Dienst-Token aufrufen) vergibt NIE Portalzugänge. Sonst könnte jede kompromittierte App das Portal
  // eines Kunden einschalten, einem Kontakt "alle Tickets" geben, seine Adresse umbiegen und per
  // Anmeldelink alle Tickets lesen. Ein unveränderter Wert (Rundreise eines gelesenen Datensatzes)
  // bleibt erlaubt, nur eine ÄNDERUNG wird abgelehnt -- eigener, ablehnender Schritt vor dem Speichern.
  const INTERNAL_PORTAL_ERROR = "Kundenportal und Portalzugang lassen sich nur in der Kundenakte ändern (Recht „Kundenportal freischalten“), nicht über die interne Schnittstelle.";
  function rejectInternalPortalChange({ customerRow = null, value }) {
    if (value.portalEnabled !== undefined && value.portalEnabled !== (customerRow && customerRow.portal_enabled ? 1 : 0)) return INTERNAL_PORTAL_ERROR;
    if (value.portalAccess !== undefined && value.portalAccess !== "none") return INTERNAL_PORTAL_ERROR;
    return null;
  }

  // Nach einer Adressänderung an einem Kontakt mit Portalzugang: alle Portal-Sitzungen und offenen
  // Anmeldelinks sofort beenden und die BISHERIGE Adresse benachrichtigen (fester Text in settings,
  // lib/portal-address-mail.js). Die Sitzungen sind zusätzlich an den E-Mail-Hash gebunden
  // (portal/server.js requireSession, lib/redeem.js) und fallen beim nächsten Aufruf ohnehin weg --
  // das hier ist der sofortige Weg, nicht der einzige. Läuft im Hintergrund und wirft nie.
  function afterPortalEmailChange(row) {
    portalAdmin.revoke(row.id)
      .then((r) => { if (!r.ok && r.reason !== "kein-secret") console.warn("customers: Portal-Sitzungen nach Adressänderung nicht beendet:", r.reason); })
      .catch(() => {});
    if (row.email) {
      settingsMail.sendAddressChangedMail({ to: row.email })
        .then((r) => { if (!r.ok && r.reason !== "kein-secret") console.warn("customers: Hinweis an die bisherige Adresse nicht versendet:", r.reason); })
        .catch(() => {});
    }
  }

  // Die CSV kommt als Text (eine Datei kann deutlich größer als ein JSON-Formular sein), deshalb
  // ein eigener Parser mit 2 MB statt der 256 kB des JSON-Parsers (Kunden- und Kontakt-Import).
  const csvBody = express.text({ type: ["text/csv", "text/plain"], limit: "2mb" });

  // --- Schreibpfade -------------------------------------------------------------------------------
  const insertCustomerStmt = db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, short_name, status, industry, website, email, phone, street, zip, city,
       country, vat_id, notes, owner, tags_json, custom_json, origin_app, created_by, created_at, updated_at, version)
     VALUES (@id, @number, @name, @name_norm, @short_name, @status, @industry, @website, @email, @phone, @street, @zip, @city,
       @country, @vat_id, @notes, @owner, @tags_json, @custom_json, @origin_app, @created_by, @created_at, @updated_at, @version)`
  );

  // value kommt aus V.validateCustomer (vollständig). number: aus dem CSV-Import übernommen oder
  // null für die nächste freie Nummer.
  function insertCustomer(value, { originApp = null, actor = null, app = null, number = null } = {}) {
    const existing = findByNormalizedName(db, value.name);
    if (existing) {
      return { status: 409, error: "Kunde mit diesem Namen existiert bereits", existing: { id: existing.id, name: existing.name, number: existing.number } };
    }
    const now = Date.now();
    const id = newId();
    let row;
    try {
      row = db.transaction(() => {
      let num = number;
      if (num && db.prepare("SELECT 1 FROM customers WHERE number = ?").get(num)) num = null;
      // Nahtstellen R3 (S2-Audit Bug 3): eine mitgebrachte Kundennummer, die schon Debitor oder
      // DATEV-Konto eines anderen Kunden ist, landete in DATEV auf demselben Debitor — bisher fiel
      // das erst beim nächsten Start (debtorConflicts) auf. Jetzt ablehnend vor dem Schreiben.
      // Vergebene Nummern (nextNumber) überspringen solche Werte selbst.
      if (num) {
        const taken = debtorTaken(num, id, "Kundennummer");
        if (taken) throw Object.assign(new Error(taken.error), { debtorConflict: taken });
      }
      insertCustomerStmt.run({
        id,
        number: num || nextNumber(db),
        name: value.name,
        name_norm: normalizeName(value.name),
        short_name: value.shortName ?? null,
        status: value.status || "aktiv",
        industry: value.industry ?? null,
        website: value.website ?? null,
        email: value.email ?? null,
        phone: value.phone ?? null,
        street: value.street ?? null,
        zip: value.zip ?? null,
        city: value.city ?? null,
        country: value.country ?? "DE",
        vat_id: value.vatId ?? null,
        notes: value.notes ?? null,
        // Bis 2026-09-29 fehlte die Spalte hier: „Zuständig" aus „Kunde anlegen" ging verloren.
        owner: value.owner || null,
        tags_json: JSON.stringify(value.tags || []),
        custom_json: JSON.stringify(value.customFields || {}),
        origin_app: originApp,
        created_by: actor,
        created_at: now,
        updated_at: now,
        version: nextVersion(db),
      });
      logChange(db, id, { actor, app, ts: now, kind: "kunde", summary: `Kunde angelegt: ${value.name}` });
      const created = q.customer.get(id);
      emitCustomerEvent("customer.created", created, { actor }, { originApp, number: created.number });
      return created;
      })();
    } catch (err) {
      if (err && err.debtorConflict) return err.debtorConflict;
      // Seit dem partiellen UNIQUE-Index auf name_norm (lib/db.js) gewinnt die Datenbank das
      // Rennen zwischen Prüfung und Anlage — zwei Apps, die beim Start gleichzeitig adoptieren,
      // sind genau dieser Fall. Der Verlierer bekommt den Bestandskunden, keinen Fehler.
      if (err && String(err.code || "").startsWith("SQLITE_CONSTRAINT")) {
        const again = findByNormalizedName(db, value.name);
        if (again) return { status: 409, error: "Kunde mit diesem Namen existiert bereits", existing: { id: again.id, name: again.name, number: again.number } };
      }
      throw err;
    }
    rememberTags(value.tags);
    return { customer: row };
  }

  function updateCustomer(row, value, { actor = null, app = null } = {}) {
    // Review R2, M1: ein Kunde mit Steuerfall „EU-Ausland, Reverse Charge“ braucht die USt-ID eines
    // anderen EU-Staats — sie lässt sich nicht still löschen oder durch eine deutsche ersetzen.
    if (value.vatId !== undefined && row.vat_treatment === "eu_reverse_charge" && !V.isEuForeignVatId(value.vatId)) {
      return { status: 400, error: "Dieser Kunde ist als „EU-Ausland, Reverse Charge“ eingestuft und braucht die USt-ID eines anderen EU-Staats. Erst den Steuerfall in der Karte „Abrechnung“ ändern." };
    }
    if (value.name !== undefined && normalizeName(value.name) !== row.name_norm) {
      const other = findByNormalizedName(db, value.name);
      if (other && other.id !== row.id) {
        return { status: 409, error: "Kunde mit diesem Namen existiert bereits", existing: { id: other.id, name: other.name, number: other.number } };
      }
    }
    const sets = [];
    const params = [];
    const changed = [];
    for (const [key, column] of Object.entries(COLUMNS)) {
      if (value[key] === undefined) continue;
      const next = value[key] ?? null;
      if ((row[column] ?? null) === next) continue;
      sets.push(`${column} = ?`);
      params.push(next);
      changed.push(FIELD_LABELS[key] || key);
      if (key === "name") {
        sets.push("name_norm = ?");
        params.push(normalizeName(next));
      }
    }
    if (value.tags !== undefined) {
      const nextTags = JSON.stringify(value.tags || []);
      if (nextTags !== (row.tags_json || "[]")) {
        sets.push("tags_json = ?");
        params.push(nextTags);
        changed.push("Tags");
      }
    }
    if (!sets.length) return { customer: row, changed: [] };
    const diff = CHANGES.diffValues(customerOut(row), value, CUSTOMER_DIFF_SPEC);
    const now = Date.now();
    // Kundenportal (Spec §9, Entscheidung des Betreibers 2026-09-24): beim Einschalten (0 → 1)
    // bekommt der Hauptansprechpartner automatisch "alle Tickets" — sonst wäre das Portal für
    // diesen Kunden an, aber niemand käme hinein. Alle anderen Kontakte bleiben unangetastet
    // (Vorgabe "kein Zugang" gilt für sie ohnehin schon, ein Techniker kann gezielt weitere
    // freischalten). Nur beim tatsächlichen 0 → 1-Übergang, nicht bei jedem Speichern.
    const togglesPortalOn = value.portalEnabled !== undefined && value.portalEnabled === 1 && !row.portal_enabled;
    // Review 2026-09-24, Befund 1 ("Stichtag"): den ERSTEN Einschaltzeitpunkt festhalten, nie einen
    // späteren überschreiben -- ein Kunde, der das Portal aus- und wieder einschaltet, behält seinen
    // ursprünglichen Stichtag (sonst würden bei jedem erneuten Einschalten plötzlich wieder ältere
    // Tickets im Portal sichtbar, die vorher schon einmal "freigegeben" waren).
    if (togglesPortalOn && !row.portal_enabled_at) {
      sets.push("portal_enabled_at = ?");
      params.push(now);
    }
    const updated = db.transaction(() => {
      sets.push("updated_at = ?", "version = ?");
      params.push(now, nextVersion(db), row.id);
      db.prepare(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      const onlyPortal = changed.length === 1 && changed[0] === FIELD_LABELS.portalEnabled;
      logChange(db, row.id, { actor, app, ts: now, kind: onlyPortal ? "portal" : "kunde", diff, summary: `Geändert: ${changed.join(", ")}` });
      if (togglesPortalOn) {
        const primary = db.prepare("SELECT id, name FROM contacts WHERE customer_id = ? AND is_primary = 1 AND deleted_at IS NULL").get(row.id);
        if (primary) {
          db.prepare("UPDATE contacts SET portal_access = 'all', updated_at = ?, version = ? WHERE id = ?").run(now, nextVersion(db), primary.id);
          logChange(db, row.id, {
            actor, app, ts: now, kind: "portal", contactId: primary.id,
            diff: [{ field: "portalAccess", label: "Portalzugang", from: V.PORTAL_ACCESS_LABELS.none, to: V.PORTAL_ACCESS_LABELS.all }],
            summary: `Portalzugang „Alle Tickets" für Hauptansprechpartner ${primary.name} gesetzt (Kundenportal eingeschaltet)`,
          });
        }
      }
      const next = q.customer.get(row.id);
      emitCustomerEvent("customer.updated", next, { actor }, { fields: changed });
      return next;
    })();
    rememberTags(value.tags);
    return { customer: updated, changed };
  }

  // Weitere Angaben (Zusatzfelder, Karte in der Kundenakte): ersetzt custom_json vollständig, immer
  // gegen die AKTUELLEN Definitionen (fields.listFieldDefs) — ein gelöschtes Feld verschwindet damit
  // beim nächsten Speichern von selbst aus custom_json, ohne eigene Aufräumung. Pflichtfelder werden
  // hier erzwungen (enforceRequired: true): dieses Formular zeigt immer alle aktiven Felder, ein
  // fehlender Pflichtwert ist also wirklich eine Lücke, kein bloß unvollständig ausgefülltes CSV.
  function updateCustomFields(row, rawValues, { actor = null, app = null } = {}) {
    // fieldDefOut() ist unten definiert, aber als function-Deklaration schon jetzt gültig (hoisting)
    // — wichtig hier: listFieldDefs() liefert rohe Zeilen mit options_json (String), validateValue()
    // braucht aber das geparste options-Array (sonst schlägt jede Auswahl fehl, siehe fieldDefOut()).
    const defs = fields.listFieldDefs(db).map(fieldDefOut);
    const v = fields.validateCustomFieldValues(defs, rawValues, { enforceRequired: true });
    if (v.error) return { status: 400, error: v.error };
    const beforeValues = parseCustomJson(row.custom_json);
    const labelOf = new Map(defs.map((d) => [d.key, d.label]));
    const keys = [...new Set([...Object.keys(beforeValues), ...Object.keys(v.value)])];
    const diff = CHANGES.diffValues(beforeValues, Object.fromEntries(keys.map((k) => [k, v.value[k] ?? null])), keys.map((k) => [k, labelOf.get(k) || k]));
    if (!diff.length) return { customer: row };
    const now = Date.now();
    const updated = db.transaction(() => {
      db.prepare("UPDATE customers SET custom_json = ?, updated_at = ?, version = ? WHERE id = ?").run(JSON.stringify(v.value), now, nextVersion(db), row.id);
      logChange(db, row.id, { actor, app, ts: now, kind: "felder", diff, summary: "Weitere Angaben geändert" });
      const next = q.customer.get(row.id);
      emitCustomerEvent("customer.updated", next, { actor }, { fields: ["Weitere Angaben"] });
      return next;
    })();
    return { customer: updated };
  }

  function softDeleteCustomer(row, { actor = null, app = null } = {}) {
    const now = Date.now();
    return db.transaction(() => {
      db.prepare("UPDATE customers SET deleted_at = ?, updated_at = ?, version = ? WHERE id = ?").run(now, now, nextVersion(db), row.id);
      logChange(db, row.id, { actor, app, ts: now, summary: "In den Papierkorb gelegt" });
      const next = q.customer.get(row.id);
      emitCustomerEvent("customer.deleted", next, { actor });
      return next;
    })();
  }

  function restoreCustomer(row, { actor = null, app = null } = {}) {
    const now = Date.now();
    return db.transaction(() => {
      db.prepare("UPDATE customers SET deleted_at = NULL, updated_at = ?, version = ? WHERE id = ?").run(now, nextVersion(db), row.id);
      logChange(db, row.id, { actor, app, ts: now, summary: "Aus dem Papierkorb wiederhergestellt" });
      const next = q.customer.get(row.id);
      emitCustomerEvent("customer.restored", next, { actor });
      return next;
    })();
  }

  // Ansprechpartner: Schreibwege in lib/contacts.js (Diff-Protokoll, Rollen, Papierkorb).
  function insertContact(customerId, value, { actor = null, app = null } = {}) {
    return CONTACTS.insertContact(db, customerId, value, { actor, app });
  }
  function updateContact(row, value, { actor = null, app = null } = {}) {
    return CONTACTS.updateContact(db, row, value, { actor, app }).contact;
  }

  // Abrechnungsstamm ändern: nur echte Änderungen, Debitorennummer eindeutig (eigener, ablehnender
  // Schritt vor dem Schreiben — der partielle Index in lib/db.js ist die zweite Sicherung).
  // Re-Audit R2, Paket R-C1: Debitorennummer UND DATEV-Debitorenkonto sind über alle drei
  // Nummern eindeutig (Debitorenkonto, Debitorennummer, Kundennummer eines anderen Kunden) — sonst
  // landen zwei Kunden in DATEV auf demselben Debitor. Gesperrt sind auch die Nummern endgültig
  // gelöschter Kunden innerhalb der Aufbewahrungsfrist (10 Jahre, GoBD), sonst ginge eine Nummer
  // mit noch offenen Belegen an einen neuen Kunden.
  const RETIRED_MS = Math.round(10 * 365.25 * 24 * 60 * 60 * 1000);
  function debtorTaken(value, rowId, label) {
    const v = String(value || "").trim().toLowerCase();
    if (!v) return null;
    const other = db.prepare(
      `SELECT id, name, number, purged_at FROM customers
        WHERE id != ? AND merged_into IS NULL AND (purged_at IS NULL OR purged_at > ?)
          AND (lower_u(ext_datev_account) = ? OR lower_u(debtor_number) = ? OR lower_u(number) = ?)
        LIMIT 1`
    ).get(rowId, Date.now() - RETIRED_MS, v, v, v);
    if (!other) return null;
    const who = other.purged_at ? "einen endgültig gelöschten Kunden (Aufbewahrungsfrist)" : `„${other.name}“`;
    return { status: 409, error: `${label} ${value} ist schon an ${who} vergeben`, existing: other.purged_at ? null : { id: other.id, name: other.name, number: other.number } };
  }
  function updateBilling(row, value, { actor = null, app = null } = {}) {
    for (const [key, label] of [["debtorNumber", "Debitorennummer"], ["datevAccount", "DATEV-Debitorenkonto"]]) {
      if (!value[key]) continue;
      const taken = debtorTaken(value[key], row.id, label);
      if (taken) return taken;
    }
    // EU-Reverse-Charge nur mit der USt-ID eines anderen EU-Staats (Stammdaten des Kunden).
    if (value.vatTreatment === "eu_reverse_charge" && !V.isEuForeignVatId(row.vat_id)) {
      return { status: 400, error: "Für „EU-Ausland, Reverse Charge“ braucht der Kunde die USt-ID eines anderen EU-Staats (Stammdaten → USt-ID)." };
    }
    const diff = CHANGES.diffValues(billingOut(row), value, BILLING_DIFF_SPEC);
    if (!diff.length) return { customer: row };
    const now = Date.now();
    const sets = [];
    const params = [];
    for (const [key, column] of V.BILLING_FIELDS) {
      if (value[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(value[key]);
    }
    const updated = db.transaction(() => {
      sets.push("updated_at = ?", "version = ?");
      params.push(now, nextVersion(db), row.id);
      db.prepare(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      logChange(db, row.id, { actor, app, ts: now, kind: "abrechnung", diff, summary: `Abrechnung geändert: ${CHANGES.labelsOf(diff)}` });
      const next = q.customer.get(row.id);
      emitCustomerEvent("customer.updated", next, { actor }, { fields: diff.map((d) => d.label) });
      return next;
    })();
    return { customer: updated };
  }

  // Kundenschalter „Automatische Vorgänge" (Paket P7). Ablehnende Prüfung als eigener Schritt:
  // nur Wahrheitswerte, mindestens einer. Nur echte Änderungen werden geschrieben und protokolliert.
  const AUTOMATION_FIELDS = [
    ["autoTickets", "auto_tickets", "Automatische Vorgänge aus Störungen und Alarmen"],
    ["autoResolve", "auto_tickets_resolve", "Automatisch schließen bei Entwarnung"],
  ];
  function validateAutomation(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Rumpf muss ein Objekt sein" };
    const value = {};
    for (const [key, , label] of AUTOMATION_FIELDS) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== "boolean") return { error: `„${label}“ muss an oder aus sein (true/false)` };
      value[key] = body[key];
    }
    if (!Object.keys(value).length) return { error: "autoTickets oder autoResolve fehlt" };
    return { value };
  }
  function updateAutomation(row, value, { actor = null, app = null } = {}) {
    const onOff = (v) => (v ? "an" : "aus");
    const diff = CHANGES.diffValues(automationOut(row), value, AUTOMATION_FIELDS.map(([key, , label]) => [key, label, onOff]));
    if (!diff.length) return { customer: row };
    const now = Date.now();
    const sets = [];
    const params = [];
    for (const [key, column] of AUTOMATION_FIELDS) {
      if (value[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(value[key] ? 1 : 0);
    }
    const updated = db.transaction(() => {
      sets.push("updated_at = ?", "version = ?");
      params.push(now, nextVersion(db), row.id);
      db.prepare(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      logChange(db, row.id, { actor, app, ts: now, kind: "automatik", diff, summary: `Automatik geändert: ${CHANGES.labelsOf(diff)}` });
      const next = q.customer.get(row.id);
      emitCustomerEvent("customer.updated", next, { actor }, { fields: diff.map((d) => d.label) });
      return next;
    })();
    return { customer: updated };
  }

  function deleteContact(row, { actor = null, app = null } = {}) {
    const result = CONTACTS.softDeleteContact(db, row, { actor, app });
    // DSGVO (Kundenportal Schritt 4, Spec §6.4): "Löschen eines Kontakts pseudonymisiert
    // Portal-Audit und beendet Sitzungen" -- im Hintergrund, wirft nie. Ein gerade nicht
    // erreichbares Portal darf das Löschen des Kontakts hier nicht verhindern. Review 2026-09-24,
    // Befund 9: ein fehlgeschlagener Versuch geht nicht mehr verloren -- er landet in
    // `pending_portal_purges` und wird vom täglichen Aufräumlauf erneut versucht
    // (lib/portal-purge-queue.js, siehe schedulePurge unten).
    portalAdmin.purge(row.id)
      .then((r) => {
        if (!r.ok && r.reason !== "kein-secret") {
          console.warn("customers: Portal-Spuren des Kontakts konnten nicht entfernt werden:", r.reason);
          purgeQueue.queue(db, row.id);
        }
      })
      .catch(() => purgeQueue.queue(db, row.id));
    return result;
  }

  function liveCustomer(id) {
    const row = q.customer.get(id);
    if (!row || row.merged_into) return null;
    return row;
  }
  // Ein endgültig gelöschter Kunde ist nur noch ein anonymisierter Grabstein: Stammdaten ändern oder
  // Ansprechpartner anhängen hieße, personenbezogene Daten nach dem Löschen wieder einzutragen.
  // Für Schreibwege gilt er deshalb wie ein zusammengeführter Kunde als nicht vorhanden (404).
  function writableCustomer(id) {
    const row = liveCustomer(id);
    return row && !row.purged_at ? row : null;
  }

  // Kundenkreis: ein Namens-/Debitorenkonflikt mit einem Kunden AUSSERHALB des Kreises verrät sonst dessen Kennung,
  // Namen und Nummer („existing", Fehlertext mit „Name“). Beschränkte bekommen nur die Tatsache des Konflikts.
  function conflictOut(req, result) {
    const ex = result.existing;
    if (!ex || req.scope.has(ex.id)) return { error: result.error, existing: ex };
    return { error: String(result.error).replace(/„[^“]*“/g, "einen anderen Kunden"), existing: undefined };
  }

  // --- Interne API ---------------------------------------------------------------------------------
  // Pull: alles mit version > since, inklusive Tombstones (deletedAt/mergedInto). Ohne sie erführe
  // eine App nie, dass ein Kunde gelöscht oder zusammengeführt wurde.
  // Zentrales Protokoll (P12): Änderungsprotokoll für settings — Allowlist nur settings
  // (lib/caller-auth.js ROUTES), Feld-Allowlist in lib/audit-source.js.
  app.get("/api/internal/audit-export", createExportHandler({ app: "customers", sources: auditSources(db) }));

  app.get("/api/internal/customers", (req, res) => {
    const since = Math.max(0, Number(req.query.since) || 0);
    const customers = db.prepare("SELECT * FROM customers WHERE version > ? ORDER BY version ASC").all(since).map(customerOut);
    const contacts = db.prepare("SELECT * FROM contacts WHERE version > ? ORDER BY version ASC").all(since).map(contactOut);
    // groups: der ganze Katalog (klein), damit auch leere und gelöschte Gruppen bei den Apps ankommen.
    res.json({ version: currentVersion(db), customers, contacts, groups: GROUPS.catalog(db) });
  });

  app.post("/api/internal/customers/match", (req, res) => {
    const ctx = ctxOf(req);
    const b = req.body || {};
    const v = V.validateCustomer({ name: b.name }, { partial: true });
    if (v.error || !v.value.name) return res.status(400).json({ error: v.error || "Name erforderlich" });
    const existing = findByNormalizedName(db, v.value.name);
    if (existing) return res.json({ customer: customerOut(existing), created: false });
    const originApp = V.optLine(b.origin_app || b.originApp || ctx.app, V.LIMITS.app);
    // Nachreview (klein): 'seed-demo' ist die Marke, an der customers/seed-demo.js (und seit K2
    // auch die Portalfreischaltung) "unseren" Demo-Kunden erkennt -- geschrieben wird sie NUR
    // dort, direkt in der SQL-Anlage, nie über diese oder eine andere interne Route. Ohne diese
    // Sperre könnte jeder berechtigte Dienst-Aufrufer sie sich über den Anfragerumpf
    // erschleichen und einen Kunden faelschlich als Demo-Kunden markieren.
    if (String(originApp || "").toLowerCase() === "seed-demo") {
      return res.status(400).json({ error: "origin_app 'seed-demo' ist reserviert." });
    }
    const result = insertCustomer({ name: v.value.name, status: "aktiv", country: "DE", tags: [] }, { originApp, actor: ctx.actor, app: ctx.app });
    if (result.error) {
      // Zwischen Prüfung und Anlage hat jemand denselben Namen angelegt — dann ist das der Treffer.
      const again = findByNormalizedName(db, v.value.name);
      if (again) return res.json({ customer: customerOut(again), created: false });
      return res.status(result.status || 400).json({ error: result.error });
    }
    res.json({ customer: customerOut(result.customer), created: true });
  });

  app.get("/api/internal/lookup", (req, res) => {
    const email = normalizeEmail(req.query.email);
    if (!email || email.length > V.LIMITS.email) return res.status(400).json({ error: "Parameter email erforderlich" });
    const contacts = db.prepare("SELECT * FROM contacts WHERE email IS NOT NULL AND lower_u(email) = ? AND deleted_at IS NULL ORDER BY is_primary DESC, created_at ASC").all(email);
    for (const c of contacts) {
      const customer = liveCustomer(c.customer_id);
      if (customer && !customer.deleted_at) return res.json({ customer: customerOut(customer), contact: contactOut(c) });
    }
    const byCustomer = db.prepare("SELECT * FROM customers WHERE email IS NOT NULL AND lower_u(email) = ? AND deleted_at IS NULL AND merged_into IS NULL ORDER BY created_at ASC").get(email);
    if (byCustomer) return res.json({ customer: customerOut(byCustomer), contact: null });
    res.status(404).json({ error: "Keine Zuordnung zu dieser Adresse" });
  });

  // P13 on-offboarding: doku hakt den Abbau-Schritt „Export" ab, sobald es ein Paket gibt, das
  // jünger als 7 Tage ist (die Datei selbst läuft nach 24 h ab, die Zeile bleibt als Nachweis).
  // Allowlist: nur doku (lib/caller-auth.js). Keine Datei, kein Pfad — nur Zeitpunkte.
  app.get("/api/internal/customers/:id/export-package/latest", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const last = db.prepare("SELECT created_at, expires_at, deleted_at FROM export_packages WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1").get(row.id);
    res.json({
      latest: last ? { createdAt: last.created_at, expiresAt: last.expires_at, available: !last.deleted_at && last.expires_at > Date.now() } : null,
      freshDays: Math.round(EXPORT_PKG.FRESH_MS / 86400000),
    });
  });

  app.get("/api/internal/customers/:id", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Endgültig gelöscht: die Apps sollen ihre Zeile so behandeln, als gäbe es den Kunden nicht
    // mehr — 410 statt 200, damit ein Aufrufer, der nur auf 404 prüft, es nicht überliest.
    if (row.purged_at) return res.status(410).json({ error: "Endgültig gelöscht" });
    res.json({ customer: customerOut(row), contacts: q.contactsOf.all(row.id).map(contactOut) });
  });

  app.post("/api/internal/customers", (req, res) => {
    const ctx = ctxOf(req);
    const v = V.validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const portalError = rejectInternalPortalChange({ value: v.value });
    if (portalError) return res.status(400).json({ error: portalError });
    const result = insertCustomer(v.value, { originApp: ctx.app, actor: ctx.actor, app: ctx.app });
    if (result.error) return res.status(result.status).json({ error: result.error, existing: result.existing });
    res.status(201).json({ customer: customerOut(result.customer) });
  });

  app.put("/api/internal/customers/:id", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateCustomer(req.body, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    const portalError = rejectInternalPortalChange({ customerRow: row, value: v.value });
    if (portalError) return res.status(400).json({ error: portalError });
    const result = updateCustomer(row, v.value, { actor: ctx.actor, app: ctx.app });
    if (result.error) return res.status(result.status).json({ error: result.error, existing: result.existing });
    res.json({ customer: customerOut(result.customer) });
  });

  app.delete("/api/internal/customers/:id", (req, res) => {
    const ctx = ctxOf(req);
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!row.deleted_at) softDeleteCustomer(row, { actor: ctx.actor, app: ctx.app });
    res.status(204).end();
  });

  // Wiederherstellen aus einer App heraus (doku hat einen eigenen Papierkorb; sein Restore soll den
  // Kunden auch zentral zurückholen, sonst bleibt er in allen anderen Apps ausgeblendet).
  app.post("/api/internal/customers/:id/restore", (req, res) => {
    const ctx = ctxOf(req);
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.purged_at) return res.status(409).json({ error: "Kunde wurde bereits endgültig gelöscht und kann nicht wiederhergestellt werden" });
    if (!row.deleted_at) return res.json({ customer: customerOut(row) });
    res.json({ customer: customerOut(restoreCustomer(row, { actor: ctx.actor, app: ctx.app })) });
  });

  // Abrechnungsstamm für tickets (Abrechnungslauf festschreiben/exportieren). Zusammengeführt →
  // der Stamm des Ziels, endgültig gelöscht → 410 (die Debitorennummer bleibt als Grabstein).
  app.get("/api/internal/customers/:id/billing", (req, res) => {
    let row = q.customer.get(req.params.id);
    if (row && row.merged_into) row = q.customer.get(row.merged_into) || row;
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.purged_at) return res.status(410).json({ error: "Endgültig gelöscht", billing: { debtorNumber: row.debtor_number || null } });
    res.json({ customerId: row.id, number: row.number, name: row.name, billing: billingOut(row) });
  });

  // Kundenschalter „Automatische Vorgänge" (Paket P7) für doku, status und tickets (Allowlist in
  // lib/caller-auth.js). Die Apps halten das Ergebnis 60 s (client/customer-automation.js).
  // Zusammengeführt → die Schalter des Ziels; endgültig gelöscht → 410.
  app.get("/api/internal/customers/:id/automation", (req, res) => {
    let row = q.customer.get(req.params.id);
    if (row && row.merged_into) row = q.customer.get(row.merged_into) || row;
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.purged_at) return res.status(410).json({ error: "Endgültig gelöscht" });
    res.json({ customerId: row.id, ...automationOut(row) });
  });

  app.get("/api/internal/customers/:id/contacts", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ contacts: q.contactsOf.all(row.id).map(contactOut) });
  });

  // Kunden-Starter (doku): Ansprechpartner gesammelt anlegen. Alles-oder-nichts (erst prüfen, dann in
  // einer Transaktion schreiben); das Portal bleibt aus (portalAccess immer "none") — Zugang und
  // Einladung vergibt ein Mensch in der Kundenakte. Allowlist: nur doku (lib/caller-auth.js).
  const STARTER_MAX_CONTACTS = 50;
  app.post("/api/internal/customers/:id/contacts", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const list = req.body && req.body.contacts;
    if (!Array.isArray(list) || list.length === 0) return res.status(400).json({ error: "contacts muss eine nicht leere Liste sein" });
    if (list.length > STARTER_MAX_CONTACTS) return res.status(400).json({ error: `Höchstens ${STARTER_MAX_CONTACTS} Ansprechpartner auf einmal` });
    const values = [];
    for (let i = 0; i < list.length; i++) {
      const v = V.validateContact({ ...(list[i] && typeof list[i] === "object" ? list[i] : {}), portalAccess: "none" });
      if (v.error) return res.status(400).json({ error: `Ansprechpartner ${i + 1}: ${v.error}` });
      values.push(v.value);
    }
    const created = db.transaction(() => values.map((v) => insertContact(row.id, v, { actor: ctx.actor, app: ctx.app })))();
    res.status(201).json({ contacts: created.map((k) => { const o = contactOut(k); return { id: o.id, name: o.name, email: o.email }; }) });
  });

  // Kunden-Starter (doku): Kundengruppen eines Kunden komplett ersetzen — dieselbe Regel wie
  // PUT /api/customers/:id/groups. Allowlist: nur doku.
  app.put("/api/internal/customers/:id/groups", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const result = GROUPS.setCustomerGroups(db, row, req.body && req.body.groupIds, { actor: ctx.actor, app: ctx.app });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ groups: result.groups, changed: result.changed });
  });

  // --- Oberfläche: Stammdaten -----------------------------------------------------------------------
  app.get("/api/me", (req, res) => {
    const u = authUser(req);
    res.json({
      username: u.username, name: u.name, email: u.email, isAdmin: u.isAdmin, permissions: [...(req.perms || [])], brandName: BRAND_NAME,
      // Rechte, die (noch) nicht im Katalog stehen — die Oberfläche blendet danach aus.
      abilities: {
        abrechnung: canKey(req, "customers.abrechnung"), kontakteExport: canKey(req, "customers.export"), auskunft: canKey(req, "customers.auskunft"),
        // Der Abgleich zeigt Kundenpaare und Abgleichfehler aller Apps (Kundenkreis: nur-unbeschraenkt).
        // Die Oberfläche blendet Eintrag und Zähler für beschränkte Konten aus, statt eine 404 zu holen.
        abgleich: !req.scope || req.scope.all === true,
      },
    });
  });

  app.get("/api/meta", (req, res) => {
    res.json({
      statuses: V.STATUSES,
      statusLabels: V.STATUS_LABELS,
      tagColors: V.TAG_COLORS,
      industries: V.INDUSTRY_SUGGESTIONS,
      apps: cockpitApps.map((a) => ({ slug: a.slug, label: a.label })),
      numberPrefix: numberPrefix(db),
      trashDays: trashDays(db),
      limits: V.LIMITS,
      baseUrl: PUBLIC_BASE_URL,
      contactRoles: V.CONTACT_ROLE_LABELS,
      contactChannels: V.CONTACT_CHANNEL_LABELS,
      changeKinds: CHANGES.KIND_LABELS,
      pageSizes: PAGE_SIZES,
    });
  });

  // Kundenliste (Tiefe-Runde 2026-09-26, Paket 8): Filter, Sortierung und Seiten serverseitig in
  // SQL — vorher schnitt LIMIT 500 hart ab und der Tag-Filter lief erst danach in JS. Der Tag-
  // Vergleich nutzt lower_u() (lib/db.js), damit auch „Büro"/„BÜRO" zusammenpassen.
  const SORTS = {
    name: (dir) => `c.name COLLATE NOCASE ${dir}`,
    number: (dir) => `(c.number IS NULL) ASC, c.number COLLATE NOCASE ${dir}`,
    city: (dir) => `(c.city IS NULL OR c.city = '') ASC, c.city COLLATE NOCASE ${dir}`,
    updated: (dir) => `c.updated_at ${dir}`,
  };
  // `scope` (req.scope bzw. SYSTEM für Dienstaufrufer) ist Pflicht: ein Aufruf ohne Kundenkreis wirft.
  function listWhere({ q: search, status, tag, owner, group, trash, scope }) {
    if (!scope || typeof scope.sql !== "function") throw new TypeError("listWhere: scope (Kundenkreis) fehlt");
    const where = trash ? ["c.deleted_at IS NOT NULL"] : ["c.deleted_at IS NULL"];
    where.push("c.merged_into IS NULL", scope.sql("c.id"));
    const params = [];
    if (status && V.STATUSES.includes(status)) { where.push("c.status = ?"); params.push(status); }
    if (search) {
      const like = `%${String(search).slice(0, 100)}%`;
      where.push("(c.name LIKE ? OR c.short_name LIKE ? OR c.number LIKE ? OR c.city LIKE ? OR c.email LIKE ? OR c.debtor_number LIKE ? OR c.id IN (SELECT customer_id FROM contacts WHERE deleted_at IS NULL AND (name LIKE ? OR email LIKE ?)))");
      params.push(like, like, like, like, like, like, like, like);
    }
    if (tag) {
      where.push("EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE lower_u(json_each.value) = ?)");
      params.push(String(tag).toLowerCase());
    }
    const groupFilter = GROUPS.listFilter(group);
    if (groupFilter) { where.push(groupFilter.sql); params.push(...groupFilter.params); }
    if (owner === "-") where.push("c.owner IS NULL");
    else if (owner) { where.push("c.owner = ?"); params.push(String(owner).slice(0, V.LIMITS.owner)); }
    return { where: where.join(" AND "), params };
  }
  function listCustomers(opts = {}) {
    const { where, params } = listWhere(opts);
    const sort = SORTS[opts.sort] ? opts.sort : "name";
    const dir = opts.dir === "desc" ? "DESC" : "ASC";
    const limit = Math.min(Math.max(1, Number(opts.limit) || LIST_LIMIT), 10000);
    const offset = Math.max(0, Number(opts.offset) || 0);
    const rows = db.prepare(`SELECT c.* FROM customers c WHERE ${where} ORDER BY ${SORTS[sort](dir)}, c.name COLLATE NOCASE ASC, c.id ASC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return rows.map((row) => {
      const customer = customerOut(row);
      const contacts = q.contactsOf.all(row.id);
      const primary = contacts.find((c) => c.is_primary) || contacts[0] || null;
      return { ...customer, contactCount: contacts.length, primaryContact: primary ? { name: primary.name, email: primary.email, phone: primary.phone || primary.mobile, isPrimary: !!primary.is_primary } : null };
    });
  }
  function countCustomers(opts) {
    const { where, params } = listWhere(opts);
    return db.prepare(`SELECT COUNT(*) AS n FROM customers c WHERE ${where}`).get(...params).n;
  }
  function listQuery(query, scope) {
    return { q: query.q, status: query.status, tag: query.tag, owner: query.owner, group: query.group, sort: query.sort, dir: query.dir, scope };
  }

  // Ohne `page` wie bisher bis zu LIST_LIMIT Kunden am Stück (Zusammenführen-Dialog, ältere
  // Aufrufer); mit `page` seitenweise (Kundenliste).
  app.get("/api/customers", (req, res) => {
    const opts = listQuery(req.query, req.scope);
    const paged = req.query.page !== undefined;
    const pageSize = PAGE_SIZES.includes(Number(req.query.pageSize)) ? Number(req.query.pageSize) : 50;
    const matched = countCustomers(opts);
    const pages = Math.max(1, Math.ceil(matched / pageSize));
    const page = paged ? Math.min(pages, Math.max(1, Math.floor(Number(req.query.page)) || 1)) : 1;
    const customers = paged ? listCustomers({ ...opts, limit: pageSize, offset: (page - 1) * pageSize }) : listCustomers(opts);
    // Zähler nur über den Kundenkreis: sonst verriete total/trashCount die Zahl fremder Kunden.
    const total = db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE deleted_at IS NULL AND merged_into IS NULL AND ${req.scope.sql("id")}`).get().n;
    const trash = db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE deleted_at IS NOT NULL AND merged_into IS NULL AND ${req.scope.sql("id")}`).get().n;
    res.json({
      customers, total, matched, trashCount: trash, limit: LIST_LIMIT,
      page, pageSize: paged ? pageSize : customers.length, pages: paged ? pages : 1,
      sort: SORTS[opts.sort] ? opts.sort : "name", dir: opts.dir === "desc" ? "desc" : "asc",
    });
  });

  // Zuständige, die schon vergeben sind (Vorschläge für Filter und Massenaktion).
  app.get("/api/owners", (req, res) => {
    const rows = db.prepare(`SELECT owner, COUNT(*) AS n FROM customers WHERE owner IS NOT NULL AND deleted_at IS NULL AND merged_into IS NULL AND ${req.scope.sql("id")} GROUP BY owner ORDER BY owner COLLATE NOCASE`).all();
    res.json({ owners: rows.map((r) => ({ name: r.owner, count: r.n })) });
  });

  // Wer als Zuständiger wählbar ist (Kunde anlegen/bearbeiten, Massenaktion): aktive Benutzer aus
  // Authentik über settings, ergänzt um schon vergebene Zuständige und den Angemeldeten.
  // `directory: false` sagt der Oberfläche, dass settings gerade nicht antwortet.
  const staffDirectory = options.staffDirectory || createStaffDirectory();
  app.get("/api/staff", async (req, res) => {
    const owners = db.prepare(`SELECT DISTINCT owner FROM customers WHERE owner IS NOT NULL AND owner <> '' AND deleted_at IS NULL AND merged_into IS NULL AND ${req.scope.sql("id")}`).all().map((r) => r.owner);
    const users = await staffDirectory.list();
    res.json({ staff: mergeStaff(users, owners, authUser(req)), directory: users !== null });
  });

  // Gespeicherte Filter der Kundenliste je Nutzer — in den Console-Einstellungen
  // (console_prefs.savedFilters.customers, lib/console/prefs.js prüft Name und Abfrage).
  app.get("/api/saved-filters", (req, res) => {
    const u = authUser(req);
    res.json({ filters: (PREFS.readPrefs(db, u.username).savedFilters || {}).customers || [] });
  });
  app.put("/api/saved-filters", (req, res) => {
    const u = authUser(req);
    if (!u.username) return res.status(400).json({ error: "Ohne Anmeldung lassen sich keine Filter speichern" });
    const list = Array.isArray(req.body && req.body.filters) ? req.body.filters : null;
    if (!list) return res.status(400).json({ error: "filters (Liste) erforderlich" });
    if (list.length > 12) return res.status(400).json({ error: "Höchstens 12 gespeicherte Filter" });
    for (const f of list) {
      if (!f || typeof f.name !== "string" || !f.name.trim()) return res.status(400).json({ error: "Jeder Filter braucht einen Namen" });
      if (f.name.trim().length > 60) return res.status(400).json({ error: "Name eines Filters: höchstens 60 Zeichen" });
      if (typeof f.query !== "string" || f.query.length > 300) return res.status(400).json({ error: "Filter ungültig" });
    }
    const saved = PREFS.mergePrefs(db, u.username, { savedFilters: { customers: list.length ? list : null } });
    res.json({ filters: (saved.savedFilters || {}).customers || [] });
  });

  // Massenaktionen (Paket 8): Tags hinzufügen/entfernen, Status, Zuständigen setzen, in den
  // Papierkorb. Erst ALLES prüfen (Recht, Wert, jede Id), dann in EINER Transaktion schreiben — je
  // Kunde mit eigenem Protokolleintrag über dieselben Schreibwege wie die Kundenakte.
  const BULK_ACTIONS = { "tag-add": "customers.bearbeiten", "tag-remove": "customers.bearbeiten", status: "customers.bearbeiten", owner: "customers.bearbeiten", trash: "customers.deaktivieren" };
  app.post("/api/customers/bulk", (req, res) => {
    const ctx = ctxOf(req);
    const b = req.body || {};
    const action = String(b.action || "");
    if (!BULK_ACTIONS[action]) return res.status(400).json({ error: "Unbekannte Massenaktion" });
    if (!authUser(req).can(BULK_ACTIONS[action])) return res.status(403).json({ error: "Dafür fehlt das Recht.", permission: BULK_ACTIONS[action] });
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))] : [];
    if (!ids.length) return res.status(400).json({ error: "Keine Kunden ausgewählt" });
    if (ids.length > BULK_MAX) return res.status(400).json({ error: `Höchstens ${BULK_MAX} Kunden auf einmal` });
    // Kundenkreis: Löschen (Papierkorb) nur Unbeschränkte; jedes Ziel muss im Kreis liegen, sonst wird die GANZE
    // Anfrage mit der 404 der unbekannten ID abgelehnt (vor jeder weiteren Prüfung, die etwas über fremde Kunden
    // verraten könnte). ids ist hier nie leer (400 oben): eine leere Liste ginge sonst nicht durch require().
    if (action === "trash" && !req.scope.all) return res.status(403).json({ error: "Kunden in den Papierkorb legen dürfen nur Konten ohne Kundenkreis." });
    req.scope.require(ids);
    let value = null;
    if (action === "tag-add" || action === "tag-remove") {
      const t = V.checkTagName(b.value);
      if (t.error) return res.status(400).json({ error: t.error });
      value = t.value;
      if (action === "tag-add") {
        const tagError = rejectUnknownTags(req, [value], null);
        if (tagError) return res.status(400).json({ error: tagError });
      }
    } else if (action === "status") {
      if (!V.STATUSES.includes(String(b.value))) return res.status(400).json({ error: "Status muss aktiv, inaktiv oder interessent sein" });
      value = String(b.value);
    } else if (action === "owner") {
      const o = V.validateCustomer({ owner: b.value }, { partial: true });
      if (o.error) return res.status(400).json({ error: o.error });
      value = o.value.owner;
    }
    const rows = ids.map((id) => writableCustomer(id));
    const missing = ids.filter((id, i) => !rows[i] || (rows[i].deleted_at && action !== "trash"));
    if (missing.length) return res.status(404).json({ error: `${missing.length} der gewählten Kunden gibt es nicht (mehr) oder sie liegen im Papierkorb`, missing });
    // Änderung je Kunde vorab berechnen — ein Kunde, der die Tag-Grenze sprengen würde, lehnt die
    // ganze Aktion ab, bevor irgendetwas geschrieben ist.
    const patches = rows.map((row) => {
      if (action === "trash") return row.deleted_at ? null : "trash";
      const tags = parseTags(row.tags_json);
      const has = tags.some((t) => t.toLowerCase() === value.toLowerCase());
      if (action === "tag-add") return has ? null : { tags: tags.concat(value) };
      if (action === "tag-remove") return has ? { tags: tags.filter((t) => t.toLowerCase() !== value.toLowerCase()) } : null;
      if (action === "status") return { status: value };
      return { owner: value };
    });
    const tooMany = rows.find((row, i) => patches[i] && patches[i].tags && patches[i].tags.length > V.MAX_TAGS);
    if (tooMany) return res.status(400).json({ error: `„${tooMany.name}“ hätte danach mehr als ${V.MAX_TAGS} Tags` });
    const result = { changed: 0, unchanged: 0 };
    db.transaction(() => {
      rows.forEach((row, i) => {
        const patch = patches[i];
        if (!patch) { result.unchanged++; return; }
        if (patch === "trash") {
          softDeleteCustomer(row, { actor: ctx.actor, app: "customers" });
          result.changed++;
          return;
        }
        const r = updateCustomer(row, patch, { actor: ctx.actor, app: "customers" });
        if (r.changed && r.changed.length) result.changed++;
        else result.unchanged++;
      });
    })();
    res.json(result);
  });

  app.get("/api/trash", (req, res) => {
    res.json({ customers: listCustomers({ trash: true, scope: req.scope }) });
  });

  // Papierkorb der Ansprechpartner (Paket 3): einzeln entfernte Kontakte lebender Kunden, mit
  // Termin der Anonymisierung. Kontakte eines Kunden im Papierkorb stehen dort mit ihrem Kunden.
  app.get("/api/contacts/trash", (req, res) => {
    const rows = db.prepare(
      `SELECT k.*, c.name AS customer_name, c.number AS customer_number FROM contacts k JOIN customers c ON c.id = k.customer_id
        WHERE k.deleted_at IS NOT NULL AND k.purged_at IS NULL AND k.merged_into IS NULL AND c.merged_into IS NULL AND c.purged_at IS NULL AND ${req.scope.sql("k.customer_id")}
        ORDER BY k.deleted_at DESC LIMIT 500`
    ).all();
    res.json({ contacts: rows.map((r) => ({ ...contactOut(r), customerName: r.customer_name, customerNumber: r.customer_number })), trashDays: trashDays(db) });
  });

  // --- Kundenlogo (lib/customer-logos.js) ---------------------------------------------------------
  const logos = require("./lib/customer-logos");
  const sendLogo = (res, logo) => {
    if (!logo) return res.status(404).json({ error: "Kein Logo hinterlegt." });
    res.set("Content-Type", logo.type);
    res.set("Cache-Control", "private, no-cache");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(logo.data);
  };
  app.get("/api/internal/customers/:id/logo", (req, res) => sendLogo(res, logos.resolveForApps(db, req.params.id)));
  app.get("/api/customers/:id/logo", (req, res) => sendLogo(res, logos.get(db, req.params.id)));
  app.put("/api/customers/:id/logo", express.raw({ type: ["image/png", "image/jpeg"], limit: "1100kb" }), (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const r = logos.save(db, row.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), ctx.actor);
    if (r.error) return res.status(400).json({ error: r.error });
    logChange(db, row.id, { actor: ctx.actor, app: "customers", summary: "Logo hochgeladen" });
    res.json(r);
  });
  app.delete("/api/customers/:id/logo", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    logos.remove(db, row.id);
    logChange(db, row.id, { actor: ctx.actor, app: "customers", summary: "Logo entfernt" });
    res.json({ logo: logos.info(db, row.id) });
  });

  app.get("/api/customers/:id", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Kundenkreis (Review Welle 1 Nr. 7): ein zusammengeführter Kunde verweist auf sein Ziel, und die
    // Quellen eines Ziels stehen in mergedFrom. Liegt die Gegenseite außerhalb des Kreises, bekommt ein
    // beschränktes Konto weder ihre Kennung noch Name/Nummer (log: nur gemeldet, unverändert).
    const customer = customerOut(row);
    if (row.merged_into && !req.scope.has(row.merged_into)) customer.mergedInto = null;
    // Review rest L4: auch Protokoll und Notizkopf nennen eine fremde Quelle nicht (lib/merge.js).
    const shown = hideForeignSources(db, req.scope, row.id, { changes: CHANGES.listChanges(db, row.id), notes: customer.notes });
    customer.notes = shown.notes;
    res.json({
      logo: logos.info(db, row.id),
      customer,
      contacts: q.contactsOf.all(row.id).map(contactOut),
      changes: shown.changes,
      mergedFrom: req.scope.filterRows(db.prepare("SELECT id, name, number FROM customers WHERE merged_into = ?").all(row.id), "id"),
    });
  });

  app.post("/api/customers", (req, res) => {
    const ctx = ctxOf(req);
    const v = V.validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const tagError = rejectUnknownTags(req, v.value.tags, null);
    if (tagError) return res.status(400).json({ error: tagError });
    const result = insertCustomer(v.value, { originApp: "customers", actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json({ error: result.error, existing: result.existing });
    res.status(201).json({ customer: customerOut(result.customer) });
  });

  app.put("/api/customers/:id", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateCustomer(req.body, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    const tagError = rejectUnknownTags(req, v.value.tags, row);
    if (tagError) return res.status(400).json({ error: tagError });
    const portalError = rejectPortalChange(req, v.value);
    if (portalError) return res.status(403).json({ error: portalError });
    const result = updateCustomer(row, v.value, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json(conflictOut(req, result));
    res.json({ customer: customerOut(result.customer) });
  });

  // --- Kundengruppen (P4) -----------------------------------------------------------------------------
  // Lesen darf jeder mit App-Zugang (Filter, Chips); Katalog pflegen und zuordnen verlangt
  // „Stammdaten bearbeiten“ (lib/permissions.js, kein neues Recht).
  app.get("/api/groups", (req, res) => {
    res.json({ groups: GROUPS.listGroups(db, req.scope), colors: GROUPS.COLORS });
  });

  app.post("/api/groups", (req, res) => {
    const ctx = ctxOf(req);
    const v = GROUPS.validateGroup(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const result = GROUPS.createGroup(db, v.value, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ group: result.group });
  });

  app.patch("/api/groups/:id", (req, res) => {
    const ctx = ctxOf(req);
    const v = GROUPS.validateGroup(req.body, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    const result = GROUPS.updateGroup(db, req.params.id, v.value, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ group: result.group });
  });

  app.delete("/api/groups/:id", (req, res) => {
    const ctx = ctxOf(req);
    const result = GROUPS.deleteGroup(db, req.params.id, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true, members: result.members });
  });

  // Zuordnung eines Kunden komplett ersetzen: { groupIds: [...] }.
  app.put("/api/customers/:id/groups", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const result = GROUPS.setCustomerGroups(db, row, req.body && req.body.groupIds, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ customer: customerOut(q.customer.get(row.id)), changed: result.changed });
  });

  // Weitere Angaben (Zusatzfelder): wie Tags an einem Kunden vergeben jeder angemeldete Nutzer,
  // nur die Definitionen selbst (Katalog, /api/fields unten) sind Administratoren vorbehalten.
  app.put("/api/customers/:id/custom-fields", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const result = updateCustomFields(row, (req.body && req.body.values) || {}, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json({ customer: customerOut(result.customer) });
  });

  // Abrechnungsstamm (Paket 5). Recht „customers.abrechnung" — solange der Rechte-Katalog es
  // nicht kennt, nur Administratoren (Geld: lieber zu eng als zu weit).
  app.put("/api/customers/:id/billing", (req, res) => {
    const ctx = ctxOf(req);
    if (!canKey(req, "customers.abrechnung")) return res.status(403).json({ error: "Den Abrechnungsstamm ändert nur, wer das Recht „Abrechnungsstamm bearbeiten“ hat." });
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateBilling(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const result = updateBilling(row, v.value, { actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(result.status).json(conflictOut(req, result));
    res.json({ customer: customerOut(result.customer) });
  });

  // Kundenschalter „Automatische Vorgänge" (Paket P7). Recht „Kunden bearbeiten" (lib/permissions.js).
  app.put("/api/customers/:id/automation", (req, res) => {
    const ctx = ctxOf(req);
    const v = validateAutomation(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const result = updateAutomation(row, v.value, { actor: ctx.actor, app: "customers" });
    res.json({ customer: customerOut(result.customer) });
  });

  // P9 portal-eins: Abschnittsschalter des Kundenportals (Status, Dateien), Vorgabe aus. Dasselbe
  // Recht wie das Portal selbst („Kundenportal freischalten“) -- in der Regeltabelle
  // (lib/permissions.js) UND hier im Handler geprüft. Teilaktualisierung: nur die genannten
  // Schalter ändern sich. Kein Sync-Feld (andere Apps brauchen es nicht) -- die Ziel-Apps sehen den
  // Stand ausschließlich im signierten Kontext des nächsten Live-Checks.
  app.put("/api/customers/:id/portal-sections", (req, res) => {
    const ctx = ctxOf(req);
    if (!ctx.user.isAdmin && !ctx.user.can("customers.portal")) return res.status(403).json({ error: "Die Bereiche des Kundenportals schaltet nur, wer das Recht „Kundenportal freischalten“ hat." });
    const row = writableCustomer(req.params.id);
    if (!row || row.deleted_at) return res.status(404).json({ error: "Nicht gefunden" });
    const v = PORTAL_SECTIONS.validate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const before = PORTAL_SECTIONS.parse(row.portal_sections_json);
    const next = { ...before, ...v.value };
    const diff = PORTAL_SECTIONS.KEYS.filter((k) => before[k] !== next[k]).map((k) => ({
      field: `portalSections.${k}`, label: `Portal-Bereich ${PORTAL_SECTIONS.labelOf(k)}`, from: before[k] ? "an" : "aus", to: next[k] ? "an" : "aus",
    }));
    if (diff.length) {
      const now = Date.now();
      db.transaction(() => {
        db.prepare("UPDATE customers SET portal_sections_json = ?, updated_at = ? WHERE id = ?").run(PORTAL_SECTIONS.serialize(next), now, row.id);
        logChange(db, row.id, {
          actor: ctx.actor, app: "customers", ts: now, kind: "portal", diff,
          summary: `Kundenportal-Abschnitte geändert: ${diff.map((d) => `${PORTAL_SECTIONS.labelOf(d.field.split(".")[1])}: ${d.to}`).join(", ")}`,
        });
      })();
    }
    res.json({ customer: customerOut(q.customer.get(row.id)) });
  });

  // Änderungsprotokoll einer Akte mit Filtern (Bereich, Ansprechpartner, Suchtext).
  app.get("/api/customers/:id/changes", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const search = req.query.q || null;
    const changes = CHANGES.listChanges(db, row.id, { kind: req.query.kind || null, contactId: req.query.contactId || null, q: search, limit: req.query.limit });
    res.json({
      changes: hideForeignSources(db, req.scope, row.id, { q: search, changes }).changes,
      kinds: CHANGES.KIND_LABELS,
    });
  });

  app.delete("/api/customers/:id", (req, res) => {
    const ctx = ctxOf(req);
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.deleted_at) return res.status(409).json({ error: "Kunde liegt bereits im Papierkorb" });
    res.json({ customer: customerOut(softDeleteCustomer(row, { actor: ctx.actor, app: "customers" })) });
  });

  app.post("/api/customers/:id/restore", (req, res) => {
    const ctx = ctxOf(req);
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    // Ein endgültig gelöschter Kunde ist kein "nicht im Papierkorb" (404 wäre irreführend, der
    // Datensatz existiert ja) — er ist bereits weg, dauerhaft: 409 wie beim doppelten Löschen.
    if (row.purged_at) return res.status(409).json({ error: "Kunde wurde bereits endgültig gelöscht und kann nicht wiederhergestellt werden" });
    if (!row.deleted_at) return res.status(409).json({ error: "Kunde liegt nicht im Papierkorb" });
    res.json({ customer: customerOut(restoreCustomer(row, { actor: ctx.actor, app: "customers" })) });
  });

  // Manuelles Gegenstück zum täglichen Job (lib/trash.js purgeExpired): ein Admin will einen
  // einzelnen Kunden nicht erst die Frist absitzen lassen. Gleiche Wirkung, gleicher Kern
  // (purgeCustomerRow), nur für genau eine Zeile und sofort statt beim nächsten Lauf.
  app.post("/api/customers/:id/purge", requireAdmin, (req, res) => {
    const ctx = ctxOf(req);
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!row.deleted_at) return res.status(409).json({ error: "Kunde liegt nicht im Papierkorb" });
    if (row.purged_at) return res.status(409).json({ error: "Kunde wurde bereits endgültig gelöscht" });
    const updated = db.transaction(() => {
      const purged = purgeCustomerRow(db, row, { actor: ctx.actor, app: "customers" });
      emitCustomerEvent("customer.purged", purged, { actor: ctx.actor });
      return purged;
    })();
    // Befund 9: sofortiger Versuch für die gerade eingetragenen (und alle noch offenen) Portal-
    // Purges -- nicht erst beim nächsten täglichen Lauf warten, wenn das Portal gerade erreichbar ist.
    purgeQueue.retry(db, { portalAdmin });
    // Audit E3: Anonymisierung der Ansprechpartner im Service Desk gleich melden (wirft nie; sonst täglicher Lauf).
    ticketScrub.retry(db, { fetchImpl: options.fetch || null }).catch(() => {});
    // Paket H1: die Schwärzung im zentralen Protokoll gleich melden (wirft nie; sonst täglicher Lauf).
    auditRedactQueue.retry(db).catch(() => {});
    // P13: Export-Pakete des Kunden sofort mit löschen (Zeilen sind schon weg, Dateien verwaist).
    const exportDir = EXPORT_PKG.exportDirFrom(options.exportEnv || process.env);
    if (exportDir.dir) {
      try { EXPORT_PKG.cleanupExports(db, exportDir.dir); } catch (err) { console.error("customers: Export-Pakete nach dem Löschen nicht aufgeräumt:", err && err.message); }
    }
    res.json({ customer: customerOut(updated) });
  });

  // --- Oberfläche: Ansprechpartner ------------------------------------------------------------------
  app.get("/api/customers/:id/contacts", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ contacts: q.contactsOf.all(row.id).map(contactOut) });
  });

  app.post("/api/customers/:id/contacts", (req, res) => {
    const ctx = ctxOf(req);
    const row = writableCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    res.status(201).json({ contact: contactOut(insertContact(row.id, v.value, { actor: ctx.actor, app: "customers" })) });
  });

  app.put("/api/contacts/:id", (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row || row.deleted_at) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateContact(req.body, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    const portalError = rejectPortalAccessChange(req, v.value) || rejectPortalEmailChange(req, row, v.value);
    if (portalError) return res.status(403).json({ error: portalError });
    const portalEmailChanged = hasPortalAccess(row) && emailChanges(row, v.value);
    const updated = updateContact(row, v.value, { actor: ctx.actor, app: "customers" });
    if (portalEmailChanged) afterPortalEmailChange(row);
    res.json({ contact: contactOut(updated) });
  });

  app.delete("/api/contacts/:id", (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row || row.deleted_at) return res.status(404).json({ error: "Nicht gefunden" });
    deleteContact(row, { actor: ctx.actor, app: "customers" });
    res.json({ ok: true });
  });

  // --- Ansprechpartner: Papierkorb, Anonymisieren, Zusammenführen, Auskunft (Pakete 3, 9) -----------
  app.post("/api/contacts/:id/restore", (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.purged_at || row.merged_into) return res.status(409).json({ error: "Dieser Ansprechpartner wurde bereits anonymisiert und lässt sich nicht wiederherstellen" });
    if (!row.deleted_at) return res.status(409).json({ error: "Dieser Ansprechpartner liegt nicht im Papierkorb" });
    const customer = writableCustomer(row.customer_id);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden" });
    res.json({ contact: contactOut(CONTACTS.restoreContact(db, row, { actor: ctx.actor, app: "customers" })) });
  });

  // Sofort statt nach der Frist (Auskunfts-/Löschersuchen einer Person). Nur Administratoren, wie
  // das endgültige Löschen eines Kunden; der Kontakt muss vorher im Papierkorb liegen.
  app.post("/api/contacts/:id/anonymize", requireAdmin, (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.purged_at) return res.status(409).json({ error: "Bereits anonymisiert" });
    if (!row.deleted_at) return res.status(409).json({ error: "Zuerst entfernen (Papierkorb), dann anonymisieren" });
    const updated = db.transaction(() => CONTACTS.anonymizeContactRow(db, row, { actor: ctx.actor, app: "customers", reason: "sofort, von Hand" }))();
    purgeQueue.retry(db, { portalAdmin });
    // Service Desk sofort mitziehen (R-T3); schlägt es fehl, holt der tägliche Lauf es nach.
    ticketScrub.retry(db, { fetchImpl: options.fetch || null }).catch(() => {});
    res.json({ contact: contactOut(updated) });
  });

  // Kundenkreis: ein Ziel-Ansprechpartner außerhalb des Kreises verhält sich wie ein unbekannter (sonst verriete die
  // Meldung „Nur … desselben Kunden“ seine Existenz).
  const foreignContact = (req, id) => {
    const t = q.contact.get(id);
    return !!t && !req.scope.has(t.customer_id);
  };
  const UNKNOWN_CONTACT = "Ansprechpartner nicht gefunden";
  app.post("/api/contacts/:id/merge-preview", (req, res) => {
    if (foreignContact(req, String((req.body || {}).targetId || ""))) return res.status(400).json({ error: UNKNOWN_CONTACT });
    const r = CONTACTS.contactMergePreview(db, req.params.id, String((req.body || {}).targetId || ""));
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ preview: r.value });
  });
  app.post("/api/contacts/:id/merge", (req, res) => {
    const ctx = ctxOf(req);
    const targetId = String((req.body || {}).targetId || "");
    if (foreignContact(req, targetId)) return res.status(400).json({ error: UNKNOWN_CONTACT });
    const source = q.contact.get(req.params.id);
    if (source && !writableCustomer(source.customer_id)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const r = CONTACTS.mergeContacts(db, { sourceId: req.params.id, targetId, actor: ctx.actor, app: "customers" });
    if (r.error) return res.status(400).json({ error: r.error });
    // Hat die Quelle einen Portalzugang gehabt, sind ihre Sitzungen jetzt zu beenden
    // (anonymizeContactRow hat sie in die Warteschlange gelegt).
    purgeQueue.retry(db, { portalAdmin });
    reconcile.findContactDuplicates(db);
    res.json({ contact: contactOut(r.value.target), plan: r.value.plan });
  });

  // DSGVO-Auskunft (Art. 15): alles, was der Kundenstamm zu dieser Person weiß, plus — soweit die
  // internen Schnittstellen es hergeben — Portal-Aktivität und Tickets. JSON zum Herunterladen.
  // Die Auskunft selbst steht im Protokoll (wer hat wann Daten dieser Person exportiert).
  app.get("/api/contacts/:id/auskunft", async (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.purged_at) return res.status(410).json({ error: "Dieser Ansprechpartner ist anonymisiert — es sind keine personenbezogenen Daten mehr gespeichert" });
    const customer = q.customer.get(row.customer_id);
    // Nur Einträge dieses Kontakts (contact_id) — nie per Namenssuche, die träfe Namensvettern.
    const protokoll = db.prepare("SELECT id, customer_id, ts, actor, app, summary, kind, contact_id, detail_json FROM changes WHERE contact_id = ? ORDER BY id ASC LIMIT 2000")
      .all(row.id).map(CHANGES.changeOut)
      .map((c) => ({ zeitpunkt: new Date(c.ts).toISOString(), wer: c.actor, app: c.app, eintrag: c.summary, felder: c.diff }));
    let portal;
    if (authUser(req).can("customers.portal")) {
      const a = await portalAdmin.activity(row.id);
      portal = a.ok ? { zuletztAngemeldet: a.data.lastLoginAt ? new Date(a.data.lastLoginAt).toISOString() : null, ereignisse: (a.data.events || []).map((e) => ({ zeitpunkt: new Date(e.ts).toISOString(), ereignis: e.label || e.kind })) } : { fehler: "Kundenportal nicht erreichbar" };
    } else portal = { hinweis: "Nicht abgefragt — dafür fehlt das Recht „Kundenportal freischalten“." };
    let tickets;
    try {
      const url = `${TICKETS_INTERNAL_URL}/api/internal/contacts/${encodeURIComponent(row.id)}/auskunft${row.email ? `?email=${encodeURIComponent(row.email)}` : ""}`;
      // Aufrufer vollständig nennen (Review Welle 4): tickets filtert die Auskunft nach dessen Kundenkreis.
      // Ohne Gruppen gäbe es dort keinen Admin-Bypass, ohne Uid gälte ein Konto mit gespeicherter Uid als
      // „beschränkt, leer“ — die Auskunft enthielte dann still keine Tickets. UTF-8 als Latin-1 verpackt
      // (Gegenstück headerUtf8), wie im Fanout der Console.
      const u8 = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");
      const callerUid = headerUtf8(req, "X-Authentik-Uid");
      const callerHeaders = {
        "X-Console-Actor": u8(String(ctx.actor || "").slice(0, 150)),
        "X-Console-Groups": u8(authUser(req).groups.join("|")),
        ...(/^[A-Za-z0-9._:-]{1,128}$/.test(callerUid) ? { "X-Console-Uid": callerUid } : {}),
      };
      const r = await serviceAuth.serviceFetch("tickets", url, { fetch: fetchImpl, headers: callerHeaders, signal: AbortSignal.timeout(5000) });
      tickets = r.ok ? await r.json() : { fehler: `Service Desk antwortet mit ${r.status}` };
    } catch {
      tickets = { fehler: "Service Desk nicht erreichbar" };
    }
    const k = contactOut(row);
    const out = {
      art: "Auskunft nach Art. 15 DSGVO",
      erstellt: new Date().toISOString(),
      erstelltVon: ctx.actor,
      person: {
        name: k.name, funktion: k.role, email: k.email, telefon: k.phone, mobil: k.mobile, notiz: k.notes,
        rollen: k.roles.map((r) => V.CONTACT_ROLE_LABELS[r]), hauptkontaktFuer: k.mainRoles.map((r) => V.CONTACT_ROLE_LABELS[r]),
        bevorzugterKanal: k.preferredChannel ? V.CONTACT_CHANNEL_LABELS[k.preferredChannel] : null, erreichbarkeit: k.availability,
        hauptkontakt: k.isPrimary, portalzugang: V.PORTAL_ACCESS_LABELS[k.portalAccess], angelegt: new Date(k.createdAt).toISOString(),
        geaendert: new Date(k.updatedAt).toISOString(), entfernt: k.deletedAt ? new Date(k.deletedAt).toISOString() : null,
      },
      kunde: customer ? { name: customer.name, nummer: customer.number } : null,
      protokoll,
      kundenportal: portal,
      serviceDesk: tickets,
    };
    logChange(db, row.customer_id, { actor: ctx.actor, app: "customers", kind: "kontakt", contactId: row.id, summary: `Datenauskunft zu ${row.name} erstellt` });
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="auskunft-${row.id}.json"`);
    res.set("X-Content-Type-Options", "nosniff");
    res.send(JSON.stringify(out, null, 2));
  });

  // --- Ansprechpartner: CSV-Export und -Import (Paket 7) ----------------------------------------------
  // Personenbezogene Massendaten: Export mit eigenem Recht (bis der Rechte-Katalog es kennt:
  // „Kunden importieren") und Protokolleintrag.
  app.get("/api/contacts/export.csv", (req, res) => {
    const ctx = ctxOf(req);
    if (!canKey(req, "customers.export")) return res.status(403).json({ error: "Dafür fehlt das Recht „Ansprechpartner exportieren“." });
    const customerId = req.query.customerId ? String(req.query.customerId) : null;
    // Kundenkreis: ein ausdrücklich genannter Kunde muss im Kreis liegen (sonst 404 wie unbekannt), sonst nur sichtbare Kunden.
    if (customerId) req.scope.require(customerId);
    const rows = db.prepare(
      `SELECT k.*, c.name AS customer_name, c.number AS customer_number FROM contacts k JOIN customers c ON c.id = k.customer_id
        WHERE k.deleted_at IS NULL AND c.deleted_at IS NULL AND c.merged_into IS NULL AND c.purged_at IS NULL AND ${req.scope.sql("c.id")} ${customerId ? "AND c.id = ?" : ""}
        ORDER BY c.name COLLATE NOCASE, k.is_primary DESC, k.name COLLATE NOCASE`
    ).all(...(customerId ? [customerId] : []));
    const list = rows.map((r) => ({ ...contactOut(r), customerName: r.customer_name, customerNumber: r.customer_number }));
    logChange(db, customerId, { actor: ctx.actor, app: "customers", kind: "kontakt", summary: `Ansprechpartner exportiert (CSV, ${plural(list.length, "Eintrag", "Einträge")})` });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="ansprechpartner.csv"`);
    res.send(CONTACTS_CSV.contactsToCsv(list));
  });
  app.get("/api/contacts/import/template.csv", (req, res) => {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="ansprechpartner-vorlage.csv"');
    res.send(CONTACTS_CSV.contactsTemplate());
  });
  app.post("/api/contacts/import", csvBody, (req, res) => {
    const ctx = ctxOf(req);
    const dryRun = !(req.query.dryRun === "0" || req.query.dryRun === "false");
    const mode = String(req.query.mode || "neu");
    const text = typeof req.body === "string" ? req.body : "";
    if (!text.trim()) return res.status(400).json({ error: "Keine CSV-Daten empfangen" });
    const parsed = CONTACTS_CSV.parseContactCsv(text);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const plan = CONTACTS_CSV.planContactImport(db, parsed.value.rows, { mode });
    if (plan.error) return res.status(400).json({ error: plan.error });
    const report = { dryRun, delimiter: parsed.value.delimiter, ...plan.value };
    if (!dryRun && (report.created || report.updated)) {
      CONTACTS_CSV.applyContactImport(db, plan.value, { actor: ctx.actor });
      logChange(db, null, { actor: ctx.actor, app: "customers", kind: "kontakt", summary: `CSV-Import Ansprechpartner: ${report.created} angelegt, ${report.updated} ergänzt, ${report.skipped} übersprungen` });
      reconcile.findContactDuplicates(db);
    }
    report.rows = report.rows.map(({ value, ...rest }) => rest);
    res.json(report);
  });

  // --- Kundenportal Schritt 4: Verwaltung je Ansprechpartner ---------------------------------------
  // "Einladung senden": nur, wenn das Portal beim Kunden an ist UND der Kontakt Zugang hat -- die
  // Oberfläche blendet den Knopf sonst aus, hier steht dieselbe Regel serverseitig durchgesetzt
  // (Bauregel: nie nur in der Oberfläche geprüft).
  // Geteilt von der Route und dem Einrichtungs-Schritt „portal" (P13). Liefert { ok } oder
  // { status, error } — dieselben Regeln, dieselbe Protokollzeile.
  async function inviteContact(row, ctx) {
    const customer = q.customer.get(row.customer_id);
    if (!customer || !customer.portal_enabled) return { status: 400, error: "Das Kundenportal ist für diesen Kunden nicht eingeschaltet." };
    if (!row.portal_access || row.portal_access === "none") return { status: 400, error: "Dieser Ansprechpartner hat keinen Portalzugang." };
    if (!row.email) return { status: 400, error: "Dieser Ansprechpartner hat keine E-Mail-Adresse hinterlegt." };
    const link = await portalAdmin.inviteLink(row.id);
    if (!link.ok) return { status: 503, error: "Das Kundenportal ist gerade nicht erreichbar." };
    const sent = await settingsMail.sendInviteMail({ to: row.email, link: link.data.link });
    if (!sent.ok) return { status: 502, error: "Die Einladung konnte nicht verschickt werden." };
    logChange(db, row.customer_id, { actor: ctx.actor, app: ctx.app || "customers", ts: Date.now(), summary: `Einladung zum Kundenportal an ${row.name} gesendet` });
    return { ok: true };
  }
  const invite = options.inviteContact || inviteContact;

  app.post("/api/contacts/:id/invite", async (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row || row.deleted_at) return res.status(404).json({ error: "Nicht gefunden" });
    const r = await inviteContact(row, ctx);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true });
  });

  // "Sitzungen beenden": alle Portal-Sitzungen und offenen Anmelde-Token dieses Kontakts sofort
  // löschen -- wirkt beim nächsten Aufruf des Portals (Live-Check findet keine Sitzung mehr).
  app.post("/api/contacts/:id/revoke-sessions", async (req, res) => {
    const ctx = ctxOf(req);
    const row = q.contact.get(req.params.id);
    if (!row || row.deleted_at) return res.status(404).json({ error: "Nicht gefunden" });
    const r = await portalAdmin.revoke(row.id);
    if (!r.ok) return res.status(503).json({ error: "Das Kundenportal ist gerade nicht erreichbar." });
    logChange(db, row.customer_id, { actor: ctx.actor, app: ctx.app || "customers", ts: Date.now(), summary: `Portal-Sitzungen von ${row.name} beendet` });
    res.json({ ok: true });
  });

  // --- P13 on-offboarding: „Kunde einrichten" (lib/onboarding.js) ---------------------------------
  // Zustand je Schritt in onboarding_steps; Fremd-Apps nur über vorhandene interne Routen
  // (summary, status from-lookup) mit dem Fan-out-Geheimnis, sonst Deep-Link.
  const onboarding = ONBOARDING.createOnboarding({
    db,
    fetchImpl,
    logChange: (customerId, { actor, summary }) => logChange(db, customerId, { actor, app: "customers", kind: "system", ts: Date.now(), summary }),
    emit: options.emitEvent || ((type, row, ctx, data) => emitCustomerEvent(type, row, ctx, data)),
    enablePortal: (row, ctx) => {
      const r = updateCustomer(row, { portalEnabled: 1 }, { actor: ctx.by, app: "customers" });
      return r && r.customer ? r.customer : q.customer.get(row.id);
    },
    setPortalAccess: (contact, access, ctx) => updateContact(contact, { portalAccess: access }, { actor: ctx.by, app: "customers" }),
    invite: (contact, ctx) => invite(contact, { actor: ctx.by, app: "customers" }),
  });
  function onboardingCustomer(req, res) {
    const row = q.customer.get(req.params.id);
    if (!row || row.purged_at) {
      res.status(404).json({ error: "Nicht gefunden" });
      return null;
    }
    if (row.deleted_at || row.merged_into) {
      res.status(409).json({ error: "Der Kunde ist im Papierkorb oder zusammengeführt — keine Einrichtung." });
      return null;
    }
    return row;
  }
  function onboardingCtx(req, row) {
    const u = authUser(req);
    return { by: ctxOf(req).actor, isAdmin: u.isAdmin, canPortal: u.can("customers.portal"), reload: () => q.customer.get(row.id) };
  }
  app.get("/api/customers/:id/onboarding", (req, res) => {
    const row = onboardingCustomer(req, res);
    if (!row) return;
    res.json(onboarding.view(row));
  });
  // Alle Prüfungen (lokal + Fan-out an doku/tickets/status/know/emergency) auf einmal.
  app.post("/api/customers/:id/onboarding/check", limitCockpit, async (req, res) => {
    if (!authUser(req).can("customers.bearbeiten")) return res.status(403).json({ error: "Einrichten braucht das Recht „Kunden bearbeiten“." });
    const row = onboardingCustomer(req, res);
    if (!row) return;
    res.json(await onboarding.check(row, { by: ctxOf(req).actor }));
  });
  app.post("/api/customers/:id/onboarding/steps/:key/run", async (req, res) => {
    if (!authUser(req).can("customers.bearbeiten")) return res.status(403).json({ error: "Einrichten braucht das Recht „Kunden bearbeiten“." });
    const row = onboardingCustomer(req, res);
    if (!row) return;
    const r = await onboarding.run(row, req.params.key, onboardingCtx(req, row));
    if (!r.ok) return res.status(r.status || 400).json({ error: r.error, ...(r.view ? { onboarding: r.view } : {}) });
    res.json({ ok: true, already: !!r.already, onboarding: r.view });
  });
  app.post("/api/customers/:id/onboarding/steps/:key", (req, res) => {
    if (!authUser(req).can("customers.bearbeiten")) return res.status(403).json({ error: "Einrichten braucht das Recht „Kunden bearbeiten“." });
    const row = onboardingCustomer(req, res);
    if (!row) return;
    const body = req.body || {};
    const r = onboarding.mark(row, req.params.key, String(body.state || ""), { ...onboardingCtx(req, row), note: typeof body.note === "string" ? body.note : "" });
    if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true, onboarding: r.view });
  });

  // --- P13 on-offboarding: Export-Paket (lib/export-package.js) ------------------------------------
  // Nur Administratoren; 3 Pakete je Kunde und Stunde; eines gleichzeitig je Kunde; jede Erstellung
  // und jeder Download steht im Änderungsprotokoll (changes, Bereich „System").
  const exportLimiter = options.exportLimiter || KIT.createExportLimiter();
  const exportsRunning = new Set();
  const exportEnv = options.exportEnv || process.env;
  app.get("/api/customers/:id/export-packages", requireAdmin, (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const d = EXPORT_PKG.exportDirFrom(exportEnv);
    const rows = db.prepare("SELECT * FROM export_packages WHERE customer_id = ? ORDER BY created_at DESC LIMIT 20").all(row.id);
    res.json({ packages: rows.map(EXPORT_PKG.packageOut), configured: !d.error, configError: d.error || null, ttlHours: EXPORT_PKG.TTL_MS / 3600000, apps: EXPORT_PKG.EXPORT_APPS });
  });
  app.post("/api/customers/:id/export-package", requireAdmin, async (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row || row.purged_at) return res.status(404).json({ error: "Nicht gefunden" });
    const d = EXPORT_PKG.exportDirFrom(exportEnv);
    if (d.error) return res.status(503).json({ error: d.error });
    if (exportsRunning.has(row.id)) return res.status(409).json({ error: "Für diesen Kunden läuft gerade schon ein Export." });
    const limit = exportLimiter(row.id);
    if (!limit.ok) {
      res.setHeader("Retry-After", String(limit.retryAfter));
      return res.status(429).json({ error: "Höchstens drei Export-Pakete je Kunde und Stunde. Bitte später erneut versuchen." });
    }
    const ctx = ctxOf(req);
    exportsRunning.add(row.id);
    try {
      const changes = db.prepare("SELECT ts, actor, app, kind, summary FROM changes WHERE customer_id = ? ORDER BY id").all(row.id)
        .map((c) => ({ zeitpunkt: new Date(c.ts).toISOString(), wer: c.actor, app: c.app, bereich: c.kind, text: c.summary }));
      const result = await EXPORT_PKG.buildExportPackage({
        customer: row,
        customerData: customerOut(row),
        contacts: q.contactsOf.all(row.id).map(contactOut),
        changes,
        actor: ctx.actor,
        dir: d.dir,
        fetchImpl,
        version: require("./package.json").version,
        timeoutMs: options.exportTimeoutMs,
      });
      db.prepare(
        `INSERT INTO export_packages (customer_id, file, bytes, sha256, manifest_json, created_at, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(row.id, result.file, result.bytes, result.sha256, JSON.stringify(result.manifest), result.createdAt, ctx.actor, result.expiresAt);
      const missing = result.apps.filter((a) => a.status === "fehler").map((a) => a.app);
      logChange(db, row.id, {
        actor: ctx.actor, app: "customers", kind: "system", ts: Date.now(),
        summary: `Export-Paket erstellt (${plural(result.manifest.dateien.length, "Datei", "Dateien")}, ${Math.ceil(result.bytes / 1024)} KB${missing.length ? `; fehlt: ${missing.join(", ")}` : ""}), gültig 24 h`,
      });
      const out = db.prepare("SELECT * FROM export_packages WHERE file = ?").get(result.file);
      res.status(201).json({ package: EXPORT_PKG.packageOut(out) });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.status ? err.message : "Das Export-Paket konnte nicht erstellt werden." });
    } finally {
      exportsRunning.delete(row.id);
    }
  });
  app.get("/api/customers/:id/export-package/:file", requireAdmin, (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const file = String(req.params.file || "");
    if (!EXPORT_PKG.FILE_RE.test(file)) return res.status(400).json({ error: "Ungültiger Dateiname" });
    const pkg = db.prepare("SELECT * FROM export_packages WHERE customer_id = ? AND file = ?").get(row.id, file);
    if (!pkg) return res.status(404).json({ error: "Nicht gefunden" });
    if (pkg.deleted_at || pkg.expires_at <= Date.now()) return res.status(410).json({ error: "Das Paket ist abgelaufen und gelöscht. Bitte ein neues erstellen." });
    const d = EXPORT_PKG.exportDirFrom(exportEnv);
    if (d.error) return res.status(503).json({ error: d.error });
    const full = path.join(d.dir, file);
    if (!fs.existsSync(full)) return res.status(410).json({ error: "Die Datei ist nicht mehr vorhanden. Bitte ein neues Paket erstellen." });
    db.prepare("UPDATE export_packages SET downloads = downloads + 1 WHERE id = ?").run(pkg.id);
    logChange(db, row.id, { actor: ctxOf(req).actor, app: "customers", kind: "system", ts: Date.now(), summary: `Export-Paket vom ${new Date(pkg.created_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} heruntergeladen` });
    const day = new Date(pkg.created_at).toISOString().slice(0, 10);
    const safeName = `Export ${String(row.name).replace(/[^\p{L}\p{N} ._-]+/gu, "_").slice(0, 80)} ${day}.zip`;
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Length", String(fs.statSync(full).size));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
    const stream = fs.createReadStream(full);
    // Lesefehler mitten im Download: Verbindung abbrechen statt den Dienst mit einem unbehandelten
    // 'error' zu beenden.
    stream.on("error", (err) => {
      console.error("customers: Export-Paket nicht lesbar:", err && err.message);
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  });

  // Anzeige "zuletzt angemeldet" + Liste für die Kundenakte.
  app.get("/api/contacts/:id/activity", async (req, res) => {
    const row = q.contact.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const r = await portalAdmin.activity(row.id);
    if (!r.ok) return res.status(503).json({ error: "Das Kundenportal ist gerade nicht erreichbar." });
    res.json(r.data);
  });

  // DSGVO-Auskunft (Spec §6.4): CSV je Kontakt, "was hat der Kontakt im Portal getan".
  app.get("/api/contacts/:id/activity.csv", async (req, res) => {
    const row = q.contact.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const r = await portalAdmin.activity(row.id);
    if (!r.ok) return res.status(503).json({ error: "Das Kundenportal ist gerade nicht erreichbar." });
    const lines = [["Zeitpunkt", "Ereignis"].map(csvCell).join(";")];
    for (const e of r.data.events || []) lines.push([new Date(e.ts).toISOString(), e.label || e.kind].map(csvCell).join(";"));
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="portal-aktivitaet-${row.id}.csv"`);
    res.set("X-Content-Type-Options", "nosniff");
    res.send("﻿" + lines.join("\r\n") + "\r\n");
  });

  // --- Tags und Einstellungen ---------------------------------------------------------------------
  // Seit 2026-09-23 werden Nummernkreis, Papierkorb-Frist und Tags in den zentralen Einstellungen
  // gepflegt (settings, Reiter „Werkzeuge"). settings prüft dort selbst, ob der Nutzer Administrator
  // ist (frische Authentik-Auskunft), und ruft dann die Spiegelrouten unter /api/internal/* mit
  // X-Actor = echter Benutzername auf — so steht im Änderungsprotokoll der Mensch, nicht „settings".
  // Unter /api/* bleiben dieselben Handler für die eigene Oberfläche (lesen: alle, ändern: nur admins).
  // `scope`: nur Kunden im Kundenkreis zählen (Rechte je Kunde); Dienstaufrufer übergeben SYSTEM.
  function tagUsage(scope) {
    const counts = new Map();
    for (const row of db.prepare(`SELECT tags_json FROM customers WHERE deleted_at IS NULL AND merged_into IS NULL AND ${scope.sql("id")}`).all()) {
      for (const t of parseTags(row.tags_json)) {
        const key = t.toLowerCase();
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return counts;
  }
  const tagExists = (name) => db.prepare("SELECT 1 FROM tags WHERE name = ? COLLATE NOCASE").get(name);

  function listTags(req, res, scope) {
    const counts = tagUsage(scope);
    const rows = db.prepare("SELECT name, color FROM tags ORDER BY name COLLATE NOCASE ASC").all();
    res.json({ tags: rows.map((t) => ({ name: t.name, color: t.color || "grau", count: counts.get(t.name.toLowerCase()) || 0 })) });
  }

  function createTag(req, res) {
    const v = V.validateTag(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (tagExists(v.value.name)) return res.status(409).json({ error: "Diesen Tag gibt es bereits" });
    db.prepare("INSERT INTO tags (name, color) VALUES (?, ?)").run(v.value.name, v.value.color);
    res.status(201).json({ tag: { ...v.value, count: 0 } });
  }

  // Umbenennen schreibt den Tag in jedem Kunden mit, sonst zeigte die Akte einen Namen, den es in
  // der Vorschlagsliste nicht mehr gibt. Jeder betroffene Kunde bekommt dabei eine neue Version.
  function updateTag(req, res) {
    const old = db.prepare("SELECT * FROM tags WHERE name = ?").get(req.params.name);
    if (!old) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTag({ name: req.body?.name ?? old.name, color: req.body?.color ?? old.color });
    if (v.error) return res.status(400).json({ error: v.error });
    if (v.value.name !== old.name && tagExists(v.value.name)) return res.status(409).json({ error: "Diesen Tag gibt es bereits" });
    const ctx = ctxOf(req);
    db.transaction(() => {
      db.prepare("UPDATE tags SET name = ?, color = ? WHERE name = ?").run(v.value.name, v.value.color, old.name);
      if (v.value.name !== old.name) renameTagOnCustomers(old.name, v.value.name, ctx);
    })();
    res.json({ tag: v.value });
  }

  function deleteTag(req, res) {
    const old = db.prepare("SELECT * FROM tags WHERE name = ?").get(req.params.name);
    if (!old) return res.status(404).json({ error: "Nicht gefunden" });
    const ctx = ctxOf(req);
    db.transaction(() => {
      db.prepare("DELETE FROM tags WHERE name = ?").run(old.name);
      renameTagOnCustomers(old.name, null, ctx);
    })();
    res.json({ ok: true });
  }

  function renameTagOnCustomers(from, to, ctx) {
    const now = Date.now();
    const rows = db.prepare("SELECT id, tags_json FROM customers").all();
    const stmt = db.prepare("UPDATE customers SET tags_json = ?, updated_at = ?, version = ? WHERE id = ?");
    for (const row of rows) {
      const tags = parseTags(row.tags_json);
      if (!tags.some((t) => t.toLowerCase() === from.toLowerCase())) continue;
      const next = [];
      for (const t of tags) {
        const value = t.toLowerCase() === from.toLowerCase() ? to : t;
        if (value && !next.some((x) => x.toLowerCase() === value.toLowerCase())) next.push(value);
      }
      stmt.run(JSON.stringify(next), now, nextVersion(db), row.id);
      logChange(db, row.id, { actor: ctx.actor, app: ctx.app || "customers", ts: now, summary: to ? `Tag „${from}“ heißt jetzt „${to}“` : `Tag „${from}“ entfernt` });
    }
  }

  // --- Zusatzfelder: Definitionen (Katalog) ---------------------------------------------------------
  // Wie Tags: lesen darf jeder (Kundenakte zeigt die Karte „Weitere Angaben", der Katalog nennt
  // Bezeichnung/Typ/Pflicht für jedes Feld), ändern nur Administratoren. Gepflegt normalerweise aus
  // den zentralen Einstellungen (settings, Reiter „Werkzeuge") über /api/internal/fields — dieselbe
  // Aufteilung wie bei /api/tags oben.
  function fieldDefOut(row) {
    return {
      id: row.id,
      key: row.key,
      label: row.label,
      type: row.type,
      options: fields.parseOptions(row.options_json),
      required: !!row.required,
      order: row.sort_order,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function listFieldDefsRoute(req, res) {
    res.json({ fields: fields.listFieldDefs(db).map(fieldDefOut) });
  }

  function createFieldDefRoute(req, res) {
    const v = fields.validateFieldDef(req.body || {});
    if (v.error) return res.status(400).json({ error: v.error });
    const ctx = ctxOf(req);
    const row = fields.createFieldDef(db, v.value);
    logChange(db, null, { actor: ctx.actor, app: ctx.app || "customers", summary: `Zusatzfeld „${row.label}“ angelegt` });
    res.status(201).json({ field: fieldDefOut(row) });
  }

  // Merge mit der vorhandenen Zeile (dieselbe Vorgehensweise wie updateTag oben): fehlende Felder im
  // Rumpf bleiben unangetastet, der SCHLÜSSEL selbst wird nie neu vergeben (er steckt schon in
  // custom_json jedes Kunden, der dieses Feld beantwortet hat).
  function updateFieldDefRoute(req, res) {
    const old = fields.getFieldDef(db, req.params.id);
    if (!old) return res.status(404).json({ error: "Nicht gefunden" });
    const b = req.body || {};
    const merged = {
      label: b.label !== undefined ? b.label : old.label,
      type: b.type !== undefined ? b.type : old.type,
      required: b.required !== undefined ? b.required : !!old.required,
      options: b.options !== undefined ? b.options : fields.parseOptions(old.options_json),
      order: b.order !== undefined ? b.order : old.sort_order,
    };
    const v = fields.validateFieldDef(merged);
    if (v.error) return res.status(400).json({ error: v.error });
    const ctx = ctxOf(req);
    const row = fields.updateFieldDef(db, old.id, v.value);
    logChange(db, null, { actor: ctx.actor, app: ctx.app || "customers", summary: `Zusatzfeld „${row.label}“ geändert` });
    res.json({ field: fieldDefOut(row) });
  }

  function deleteFieldDefRoute(req, res) {
    const old = fields.getFieldDef(db, req.params.id);
    if (!old) return res.status(404).json({ error: "Nicht gefunden" });
    fields.deleteFieldDef(db, old.id);
    const ctx = ctxOf(req);
    logChange(db, null, { actor: ctx.actor, app: ctx.app || "customers", summary: `Zusatzfeld „${old.label}“ gelöscht` });
    res.json({ ok: true });
  }

  app.get("/api/fields", listFieldDefsRoute);
  app.post("/api/fields", requireAdmin, createFieldDefRoute);
  app.put("/api/fields/:id", requireAdmin, updateFieldDefRoute);
  app.delete("/api/fields/:id", requireAdmin, deleteFieldDefRoute);
  app.get("/api/internal/fields", listFieldDefsRoute);
  app.post("/api/internal/fields", createFieldDefRoute);
  app.put("/api/internal/fields/:id", updateFieldDefRoute);
  app.delete("/api/internal/fields/:id", deleteFieldDefRoute);

  function settingsOut() {
    return {
      numberPrefix: numberPrefix(db),
      nextNumberExample: `${numberPrefix(db)}${Number(getMeta(db, "number_seq") || 1000) + 1}`,
      trashDays: trashDays(db),
      trashDaysMin: TRASH_DAYS_MIN,
      trashDaysMax: TRASH_DAYS_MAX,
      tagColors: V.TAG_COLORS,
    };
  }

  function getSettings(req, res) {
    res.json(settingsOut());
  }

  // Beide Felder sind unabhängig optional (partial), damit ein Aufrufer, der nur das eine ändert,
  // das andere nicht versehentlich zurücksetzt. Erst beide prüfen, dann schreiben (Bauregel 16):
  // ein ungültiges zweites Feld darf das erste nicht halb gespeichert zurücklassen.
  function putSettings(req, res) {
    const b = req.body || {};
    const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
    const prefix = has("numberPrefix") ? validatePrefix(b.numberPrefix) : null;
    if (prefix && prefix.error) return res.status(400).json({ error: prefix.error });
    const days = has("trashDays") ? validateTrashDays(b.trashDays) : null;
    if (days && days.error) return res.status(400).json({ error: days.error });
    const ctx = ctxOf(req);
    const origin = ctx.app || "customers";
    if (prefix && prefix.value !== numberPrefix(db)) {
      setNumberPrefix(db, prefix.value);
      logChange(db, null, { actor: ctx.actor, app: origin, summary: `Nummernkreis-Präfix auf „${prefix.value}“ gesetzt` });
    }
    if (days && days.value !== trashDays(db)) {
      setTrashDays(db, days.value);
      logChange(db, null, { actor: ctx.actor, app: origin, summary: `Papierkorb-Frist auf ${plural(days.value, "Tag", "Tage")} gesetzt` });
    }
    res.json(settingsOut());
  }

  // Oberfläche: lesen darf jeder (Filter, Tag-Dialog), ändern nur admins.
  app.get("/api/tags", (req, res) => listTags(req, res, req.scope));
  app.post("/api/tags", createTag);
  app.put("/api/tags/:name", updateTag);
  app.delete("/api/tags/:name", deleteTag);
  app.get("/api/settings", getSettings);
  app.put("/api/settings", requireAdmin, putSettings);
  // Intern (settings, Reiter „Werkzeuge"): settings hat die Admin-Prüfung schon gemacht und
  // schickt den echten Nutzer als X-Actor. Caddy beantwortet /api/internal/* von außen mit 404.
  app.get("/api/internal/tags", (req, res) => listTags(req, res, SYSTEM)); // Dienstpfad ohne Benutzer: ungefiltert
  app.post("/api/internal/tags", createTag);
  app.put("/api/internal/tags/:name", updateTag);
  app.delete("/api/internal/tags/:name", deleteTag);
  app.get("/api/internal/settings", getSettings);
  app.put("/api/internal/settings", putSettings);

  app.get("/api/changes", (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    // Kundenkreis: Einträge ohne Kunde (Kataloge, Importe) und fremder Kunden sind für Beschränkte unsichtbar; ein
    // fremder customerId liefert leer, genau wie eine unbekannte.
    // Vorgeschichte einer zusammengeführten Quelle außerhalb des Kreises (origin_customer_id) ebenso; den Eintrag
    // „… hierher zusammengeführt“ macht hideForeignSources() je Kunde neutral (lib/merge.js, Durchklick 2026-12-08 F1).
    const visible = `${req.scope.sql("ch.customer_id")} AND ${req.scope.sqlOrGlobal("ch.origin_customer_id")}`;
    const rows = req.query.customerId
      ? db.prepare(`SELECT ch.*, c.name AS customer_name FROM changes ch LEFT JOIN customers c ON c.id = ch.customer_id WHERE ch.customer_id = ? AND ${visible} ORDER BY ch.id DESC LIMIT ?`).all(req.query.customerId, limit)
      : db.prepare(`SELECT ch.*, c.name AS customer_name FROM changes ch LEFT JOIN customers c ON c.id = ch.customer_id WHERE ${visible} ORDER BY ch.id DESC LIMIT ?`).all(limit);
    const out = rows.map((r) => ({ id: r.id, customerId: r.customer_id, customerName: r.customer_name, ts: r.ts, actor: r.actor, app: r.app, summary: r.summary }));
    const shownBy = new Map(); // je Kunde einmal: Kennung des Eintrags → Fassung für dieses Konto
    for (const c of out) {
      if (!c.customerId || shownBy.has(c.customerId)) continue;
      const mine = out.filter((x) => x.customerId === c.customerId);
      const shown = hideForeignSources(db, req.scope, c.customerId, { changes: mine }).changes;
      shownBy.set(c.customerId, new Map(shown.map((x) => [x.id, x])));
    }
    res.json({ changes: out.map((c) => (c.customerId ? shownBy.get(c.customerId).get(c.id) || c : c)) });
  });

  // --- Cockpit und Zusammenführen -------------------------------------------------------------------
  // Die Kundenakte fächert an dieselben Module aus wie die Console und gehorcht deshalb denselben
  // Regeln (Review 2, D1): nur Module, die dieser Nutzer sehen darf, werden gefragt — sonst wäre
  // die Akte die Umgehung der Rechtetabelle, die die Console gerade aufbaut (tickets liefert
  // Ticket-Titel, doku die Zahl der Zugangsdaten). Dazu 15 s Cache je Modul+Kunde und eine
  // Mengenbegrenzung, damit eine Schleife auf diese Route nicht zum Fan-out-Verstärker wird.
  app.get("/api/customers/:id/cockpit", limitCockpit, async (req, res) => {
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const allowed = new Set(allowedWithCapability("summary", authUser(req).groups).map((m) => m.slug));
    const apps = cockpitApps.filter((a) => allowed.has(a.slug));
    const caller = authUser(req);
    const result = await cockpit(row.id, { apps, fetchImpl, timeoutMs: cockpitTimeoutMs, name: row.name, cache: consoleCache, actor: caller.username, groups: caller.groups, uid: uidOf(req), circle: circleKey(req.scope) });
    // Kacheln mit eigenem Recht (doku kennzeichnet alles aus dem RMM mit `perm`: Offene Alarme, RMM-Abdeckung,
    // Gesundheitsscore, Grundschutz, die einzelnen stillen Rechner) bekommt nur, wer es hat — je Aufrufer beim
    // Ausliefern, der Zwischenspeicher bleibt unberührt (Nachbesserung Welle G; Live-Befund Welle B: vorher nur
    // im Browser gefiltert, die Zahlen standen trotzdem in der Antwort). Ohne Recht „RMM ansehen" zusätzlich die
    // Beschriftungsregel für ein doku ohne Kennzeichnung (Übergang beim Ausrollen, ältere Stände).
    const visible = withoutGatedItems(result.apps, caller.can);
    res.json({ ...result, apps: caller.can("rmm.view") ? visible : withoutRmmItems(visible) });
  });

  // Fristen-Zentrale (Paket P17 fristen): alle Fristen dieses Kunden aus doku, status, tickets und
  // emergency in einer Liste (lib/console/deadlines.js). Dieselben Regeln wie das Cockpit darüber:
  // nur Module, die der Nutzer sehen darf, Cache je Gruppenzuschnitt, Mengenbremse; ein Ausfall
  // degradiert nur dieses Modul. `days` 1–365 (Vorgabe 90).
  app.get("/api/customers/:id/deadlines", limitDeadlines, async (req, res) => {
    const row = liveCustomer(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const parsed = parseFristenDays(req.query.days);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const caller = authUser(req);
    const mods = allowedWithCapability("deadlines", caller.groups);
    res.json(await fristenDeadlines({ mods, customer: row.id, days: parsed.days, fetchImpl, timeoutMs: cockpitTimeoutMs, cache: consoleCache, actor: caller.username, groups: caller.groups, uid: uidOf(req), scope: req.scope }));
  });

  app.post("/api/customers/:id/merge-preview", (req, res) => {
    const preview = mergePreview(db, req.params.id, String(req.body?.targetId || ""));
    if (preview.error) return res.status(400).json({ error: preview.error });
    res.json({ preview: preview.value });
  });

  app.post("/api/customers/:id/merge", (req, res) => {
    const ctx = ctxOf(req);
    const source = q.customer.get(req.params.id);
    const result = mergeCustomers(db, { sourceId: req.params.id, targetId: String(req.body?.targetId || ""), actor: ctx.actor, app: "customers" });
    if (result.error) return res.status(400).json({ error: result.error });
    const target = result.value.target;
    emitCustomerEvent("customer.merged", target, { actor: ctx.actor }, { sourceId: req.params.id, sourceName: result.value.plan?.source?.name || null });
    // Beide Befund-Arten, die auf dieses Paar zeigen können, sind damit erledigt: der Paar-Befund
    // aus findSimilarNames und der Migrations-Befund aus ensureNameUniqueIndex (Schlüssel dort ist
    // der normalisierte Name). Ohne den zweiten bliebe der Hinweis nach dem Merge stehen.
    reconcile.closeFinding(db, { kind: "dubletten-verdacht", app: "customers", subjectId: [req.params.id, target.id].sort().join("|") });
    if (source) reconcile.closeFinding(db, { kind: "dubletten-verdacht", app: "customers", subjectId: source.name_norm });
    res.json({ customer: customerOut(target), plan: result.value.plan });
  });

  // --- Abgleich (Reconciliation) ----------------------------------------------------------------------
  // Befunde sind Hinweise, keine Aktionen: es gibt bewusst KEIN Auto-Merge. Der einzige Weg in
  // eine Zusammenführung bleibt die bestehende Merge-Vorschau.
  // Lesen darf jeder, der die App sehen darf — die Befunde nennen Kundennamen, die in dieser App
  // ohnehin sichtbar sind. `lastError` der Apps ist aber ein roher Fehlertext aus dem Inneren
  // (Verbindungs- und Datenbankmeldungen) und wird für Nicht-Administratoren gekürzt.
  app.get("/api/reconcile", (req, res) => {
    const isAdmin = authUser(req).isAdmin;
    const states = reconcile.syncStates(db).map((s) => (isAdmin || !s.lastError ? s : { ...s, lastError: "Details sehen nur Administratoren." }));
    res.json({
      findings: reconcile.listFindings(db, { includeResolved: req.query.all === "1" }),
      syncStates: states,
      open: reconcile.countOpen(db),
      kindLabels: reconcile.KIND_LABELS,
    });
  });

  app.post("/api/reconcile/:id/ignore", requireAdmin, (req, res) => {
    const ctx = ctxOf(req);
    const result = reconcile.resolveFinding(db, Number(req.params.id));
    if (result.error) return res.status(404).json({ error: result.error });
    // Befunde ohne Kundenbezug (sync-fehler, unadoptiert) bekommen keinen Protokolleintrag auf
    // customer_id = NULL — der wäre in der Kundenakte nirgends zu finden.
    if (result.value.customerId) {
      logChange(db, result.value.customerId, { actor: ctx.actor, app: "customers", summary: `Abgleich-Befund ignoriert: ${result.value.kindLabel}` });
    }
    res.json({ finding: result.value });
  });

  // Erneut prüfen, ohne auf den stündlichen Lauf zu warten.
  app.post("/api/reconcile/run", requireAdmin, (req, res) => {
    const r = reconcile.findSimilarNames(db);
    res.json({ ...r, open: reconcile.countOpen(db) });
  });

  // --- Import und Export ----------------------------------------------------------------------------
  app.get("/api/export.csv", (req, res) => {
    const customers = listCustomers({ ...listQuery(req.query, req.scope), limit: 10000 });
    const activeFields = fields.listFieldDefs(db).map(fieldDefOut);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="kunden.csv"');
    res.send(customersToCsv(customers, activeFields));
  });

  app.get("/api/import/template.csv", (req, res) => {
    const activeFields = fields.listFieldDefs(db).map(fieldDefOut);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="kunden-vorlage.csv"');
    res.send(csvTemplate(activeFields));
  });


  app.post("/api/import", csvBody, (req, res) => {
    const ctx = ctxOf(req);
    const dryRun = req.query.dryRun === "1" || req.query.dryRun === "true";
    const text = typeof req.body === "string" ? req.body : (req.body && typeof req.body.csv === "string" ? req.body.csv : "");
    if (!text.trim()) return res.status(400).json({ error: "Keine CSV-Daten empfangen" });
    const activeFields = fields.listFieldDefs(db).map(fieldDefOut);
    const parsed = parseCustomerCsv(text, activeFields);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const report = { dryRun, rows: parsed.value.rows.length, created: 0, skipped: 0, failed: 0, delimiter: parsed.value.delimiter, messages: [] };
    const seen = new Map();
    for (const row of parsed.value.rows) {
      const v = V.validateCustomer({ ...row, tags: row.tags });
      if (v.error) {
        report.failed++;
        report.messages.push({ line: row._line, level: "error", name: row.name || "", text: v.error });
        continue;
      }
      // Zusatzfelder aus der CSV: Pflicht wird beim Import NICHT erzwungen (enforceRequired: false)
      // — eine Massenliste, die ein neueres Pflichtfeld noch nicht kennt, soll trotzdem einlesbar
      // bleiben; die Lücke zeigt sich dann in der Kundenakte. Typfehler (z. B. Text in einem
      // Zahlenfeld) lassen die Zeile weiterhin scheitern.
      let customFields = {};
      if (row.customFields) {
        const cv = fields.validateCustomFieldValues(activeFields, row.customFields, { enforceRequired: false });
        if (cv.error) {
          report.failed++;
          report.messages.push({ line: row._line, level: "error", name: row.name || "", text: cv.error });
          continue;
        }
        customFields = cv.value;
      }
      const norm = normalizeName(v.value.name);
      if (seen.has(norm)) {
        report.skipped++;
        report.messages.push({ line: row._line, level: "skip", name: v.value.name, text: `Doppelt in der Datei (schon in Zeile ${seen.get(norm)}) — übersprungen` });
        continue;
      }
      seen.set(norm, row._line);
      const existing = findByNormalizedName(db, v.value.name);
      if (existing) {
        report.skipped++;
        report.messages.push({ line: row._line, level: "skip", name: v.value.name, text: `Gibt es schon als ${existing.number || "Kunde"} — übersprungen` });
        continue;
      }
      if (dryRun) {
        report.created++;
        report.messages.push({ line: row._line, level: "ok", name: v.value.name, text: "Würde angelegt" });
        continue;
      }
      const result = insertCustomer({ ...v.value, customFields }, { originApp: "import", actor: ctx.actor, app: "customers", number: row.number ? String(row.number).slice(0, 40) : null });
      if (result.error) {
        report.failed++;
        report.messages.push({ line: row._line, level: "error", name: v.value.name, text: result.error });
        continue;
      }
      report.created++;
      report.messages.push({ line: row._line, level: "ok", name: v.value.name, text: `Angelegt als ${result.customer.number}` });
    }
    if (!dryRun && report.created > 0) {
      logChange(db, null, { actor: ctx.actor, app: "customers", summary: `CSV-Import: ${plural(report.created, "Kunde", "Kunden")} angelegt, ${report.skipped} übersprungen` });
    }
    res.json(report);
  });

  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Nicht gefunden" });
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // req.scope.require() wirft ScopeDeniedError → die 404 der unbekannten ID (vor dem allgemeinen Fehler-Handler).
  app.use(scopes.errorHandler());

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here carries internal detail that must not reach a client.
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
  const app = createApp();
  // Papierkorb-Aufräumung: einmal sofort, danach alle 24 h (unref, siehe lib/trash.js). getDb()
  // liefert dieselbe Instanz, die createApp() gerade schon geöffnet hat (Singleton in lib/db.js).
  // Im selben Takt läuft die Aufbewahrungsfrist der Ereignisbasis (180 Tage), des Posteingangs der
  // Glocke (90 Tage) und des Nutzerzustands zu Attention-Einträgen (lib/console/attention-state.js).
  schedulePurge(getDb(), {
    extra: (db) => {
      purgeOldEvents(db);
      purgeInbox(db);
      purgeAttentionState(db);
    },
  });
  // Abgleich: stündlich nach fast gleichen Namen suchen (nur Vorschläge, nie eine Änderung).
  reconcile.scheduleReconcile(getDb());
  // Ereignis-Rückgrat: Zustellung an Abonnenten alle 5 s (lib/console/dispatch.js, unref'd).
  app.locals.eventDispatcher.start();
  // P13: abgelaufene (24 h) und verwaiste Export-Pakete stündlich löschen.
  EXPORT_PKG.scheduleExportCleanup(getDb());
  // Im Stack immer 3000; PORT nur für die lokale Prüfung, wenn 3000 schon belegt ist.
  const PORT = Number(process.env.PORT) || 3000;
  return app.listen(PORT, () => console.log(`customers listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start, authUser, headerUtf8 };
