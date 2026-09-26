// emergency — IT-Notfallhandbuch und Notfallkarte je Kunde (angelehnt an das BSI-Muster
// „IT-Notfallkarte“). Routen + Verdrahtung; die Logik liegt in lib/.
//
// PUBLIC PATHS: keine. Jeder Pfad außer /healthz liegt hinter der Internal-Auth-Sperre.
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb } = require("./lib/db");
const { computeCompleteness } = require("./lib/completeness");
const { STANDARD_SCENARIOS, SCENARIO_KINDS, SCENARIO_KIND_LABELS } = require("./lib/templates");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("./lib/customers-sync");
const { DokuUnavailableError, fetchDokuFacts, checksumOf, buildPreview, openChanges, previewKeys } = require("./lib/doku-import");
const releases = require("./lib/releases");
const { validityState, reviewState, reminderLines, fmtDay } = require("./lib/reminders");
const stackMail = require("./lib/stack-mail");
const { buildHandbookPdf } = require("./lib/pdf");
const { sameOriginGuard } = require("./lib/sameOrigin");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const {
  validateCustomer,
  validateContact,
  validateSystem,
  validateScenario,
  validateMeta,
  validateOrder,
  SYSTEM_KINDS,
  CRITICALITIES,
} = require("./lib/validate");

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für Druckansichten (lib/stack-branding.js, Kopie von settings/client/; shared/print-brand.js).
const { createBranding } = require("./lib/stack-branding");
const branding = createBranding({ app: "emergency" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
// Deep-Links (Console, Cockpit, Mail) — wie know/runbooks über PUBLIC_BASE_URL statt fest
// „emergency.<DOMAIN>“, damit Staging/abweichende Hostnamen stimmen.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `https://emergency.${DOMAIN}`).replace(/\/+$/, "");
// Monatliche Sammelmail „Notfallhandbücher fällig“ (Ereignis in settings, Vorgabe aus).
const REMINDER_EVENT = "emergency.review_due";
const REMINDER_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
function authUser(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  return {
    username: headerUtf8(req, "X-Authentik-Username"),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    groups,
    isAdmin: groups.includes("admins"),
  };
}
function actorOf(req) {
  const u = authUser(req);
  return u.name || u.username || u.email || "unbekannt";
}

function createApp() {
  const app = express();

  // Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
  // request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
  // below only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
  // methods here, once and before any route is registered, forwards every async rejection to the
  // central error middleware at the bottom of this file instead (same pattern as doku).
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
  const db = getDb();

  // --- Zentraler Kundenstamm (customers-sync.js, siehe docs/module/customers.md) --------------
  // Ohne CUSTOMERS_INTERNAL_SECRET bleibt der Sync aus: die App läuft lokal weiter wie bisher,
  // Tests brauchen keinen Kundenstamm. refs sind alle Tabellen mit Fremdschlüssel auf customers.id.
  const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
  const CUSTOMERS_INTERNAL_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";
  // „Aus doku übernehmen" (Paket K): dasselbe Geheimnis wie beim Kundenstamm-Abgleich, kein neues
  // — doku prüft seine /api/internal/customers/*-Routen ebenfalls gegen CUSTOMERS_INTERNAL_SECRET
  // (siehe doku/central-customers.js). DOKU_URL folgt derselben Konvention wie CUSTOMERS_URL: fester
  // Vorgabewert auf den Docker-Dienstnamen, nur bei Bedarf überschrieben.
  const DOKU_URL = process.env.DOKU_URL || "http://doku:3000";
  // Verfügbar nur, wenn der Kundenstamm-Abgleich läuft (dasselbe Geheimnis) UND der Kunde dort
  // bekannt ist — ohne central_id gibt es nichts, worüber doku informiert sein könnte. Früh
  // definiert, weil sowohl customerRow() (Knopf ein-/ausblenden) als auch die doku-Import-Routen
  // weiter unten sie brauchen.
  function dokuAvailableFor(customer) {
    return !!(customerSync && CUSTOMERS_INTERNAL_SECRET && customer.central_id);
  }
  let customerSync = null;
  if (CUSTOMERS_INTERNAL_SECRET) {
    customerSync = createCustomerSync({
      app: "emergency",
      baseUrl: CUSTOMERS_URL,
      secret: CUSTOMERS_INTERNAL_SECRET,
      adapter: sqliteAdapter(db, {
        table: "customers",
        refs: [
          ["contacts", "customer_id"],
          ["systems", "customer_id"],
          ["scenarios", "customer_id"],
          ["handbook_meta", "customer_id"],
          ["revisions", "customer_id"],
          ["handbook_releases", "customer_id"],
        ],
      }),
      log: console,
    });
  } else {
    console.warn("customers-sync (emergency): CUSTOMERS_INTERNAL_SECRET nicht gesetzt — Kundenstamm-Abgleich aus, Kunden bleiben lokal.");
  }
  app.locals.customerSync = customerSync;
  // start() wirft laut Bibliothek nie (adopt()/pull() fangen ihre Fehler selbst ab) — trotzdem mit
  // .catch() abgesichert, damit ein unerwarteter Fehler nicht als unhandledRejection landet.
  app.locals.customerSyncReady = customerSync ? customerSync.start().catch((err) => { console.warn("customers-sync (emergency): start() fehlgeschlagen:", err.message); return null; }) : Promise.resolve(null);

  app.get("/healthz", (req, res) => res.status(200).send("ok"));

  // Kunden-Cockpit-Kachel für den Kundenstamm: eigene, davorliegende Middleware NUR für
  // /api/internal/*, die ausschließlich gegen CUSTOMERS_INTERNAL_SECRET prüft — nicht gegen das
  // app-eigene INTERNAL_SECRET weiter unten. Fehlersemantik einheitlich mit den anderen Apps
  // (Vertrag 2.2): ohne konfiguriertes Secret, bei falschem Secret UND bei unbekannter central_id
  // jeweils 404 — nie 403, das würde einem Angreifer verraten, dass es die Route überhaupt gibt.
  function customersAuthOk(req) {
    if (!CUSTOMERS_INTERNAL_SECRET) return false;
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(CUSTOMERS_INTERNAL_SECRET);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  app.get("/api/internal/customers/:centralId/summary", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const row = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!isActiveCustomer(row)) return res.status(404).json({ error: "Kunde im Papierkorb" });
    const data = loadAll(row.id);
    const comp = computeCompleteness(data);
    // Deep-Link-Konvention (Z5): ?customer=<centralId>, nicht mehr die lokale ID.
    const url = `${PUBLIC_BASE_URL}/#/kunden?customer=${req.params.centralId}`;
    res.json({
      items: [
        { kind: "count", label: "Notfallhandbuch", value: `${comp.percent} %`, url },
        { kind: "count", label: "Kontakte", value: data.contacts.length, url },
        { kind: "count", label: "Kritische Systeme", value: data.systems.filter((s) => s.criticality === "hoch").length, url },
      ],
    });
  });

  // --- Console-Fan-out: attention/search (Auth: CUSTOMERS_INTERNAL_SECRET, wie summary) -----------
  app.get("/api/internal/attention", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const now = Date.now();
    const items = [];
    const rows = db.prepare("SELECT * FROM customers WHERE active = 1 AND central_id IS NOT NULL").all();
    for (const c of rows) {
      const data = loadAll(c.id);
      const comp = computeCompleteness(data, now);
      const url = `${PUBLIC_BASE_URL}/#/kunden?customer=${c.central_id}`;
      const customer = { id: c.central_id, name: c.name };
      if (!comp.complete) {
        items.push({
          id: `emergency:incomplete-${c.id}`,
          severity: "info",
          module: "emergency",
          customer,
          object: { type: "handbook", label: `Notfallhandbuch ${c.name}`, url },
          problem: `Notfallhandbuch unvollständig (${comp.percent} %)`,
          since: null,
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Öffnen", url },
        });
      }
      // E2: „Gültig bis“ abgelaufen (critical) oder in ≤ 30 Tagen (warning) als eigener Punkt —
      // vorher fiel ein abgelaufener Plan nur indirekt als „unvollständig“ (info) auf.
      const validity = validityState(data.meta.valid_until, now);
      if (validity.state === "expired" || validity.state === "expiring") {
        const expired = validity.state === "expired";
        items.push({
          id: `emergency:${expired ? "expired" : "expiring"}-${c.id}`,
          severity: expired ? "critical" : "warning",
          module: "emergency",
          customer,
          object: { type: "handbook", label: `Notfallhandbuch ${c.name}`, url },
          problem: expired
            ? `Notfallhandbuch abgelaufen (gültig bis ${fmtDay(data.meta.valid_until)})`
            : `Notfallhandbuch läuft ab am ${fmtDay(data.meta.valid_until)} (${validity.daysLeft === 0 ? "heute" : `in ${validity.daysLeft} ${validity.daysLeft === 1 ? "Tag" : "Tagen"}`})`,
          since: null,
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Öffnen", url },
        });
      }
      // E1: Änderungen nach der letzten Freigabe — die Kundenfassung im Ordner ist nicht mehr aktuell.
      if (data.release.released && !data.release.current) {
        items.push({
          id: `emergency:changed-since-release-${c.id}`,
          severity: "info",
          module: "emergency",
          customer,
          object: { type: "handbook", label: `Notfallhandbuch ${c.name}`, url },
          problem: `Geändert seit Freigabe ${data.release.latest.versionLabel} — neue Freigabe nötig`,
          since: new Date(data.release.latest.releasedAt).toISOString(),
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Öffnen", url },
        });
      }
      const reviewedAt = data.meta.last_reviewed_at;
      if (reviewState(reviewedAt, now) !== "ok") {
        items.push({
          id: `emergency:stale-${c.id}`,
          severity: "info",
          module: "emergency",
          customer,
          object: { type: "handbook", label: `Notfallkarte ${c.name}`, url },
          problem: reviewedAt ? "Notfallkarte seit über 12 Monaten nicht geprüft" : "Notfallkarte noch nie geprüft",
          since: reviewedAt ? new Date(reviewedAt).toISOString() : null,
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Öffnen", url },
          // Vertrag 2.3 (Heute-Runde 2026-09-26): die jährliche Prüfung war ein Jahr nach der
          // letzten fällig. Nie geprüft hat keine Frist — der Eintrag bleibt in der Queue.
          kind: "pruefung",
          dueAt: reviewedAt ? new Date(reviewedAt + STALE_REVIEW_MS).toISOString() : null,
        });
      }
    }
    res.json({ items });
  });

  // doku-Geräteakte (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 4): "Im Notfallplan"
  // für ein Gerät, das hier als System geführt wird -- source_key trägt genau den Geräteakte-
  // Schlüssel (g<id>/r<id>), mit dem ein aus doku übernommenes System hier ankam ("Aus doku
  // übernehmen", Paket K, oben). Dieselbe Auth/Antwortregel wie /summary oben.
  app.get("/api/internal/customers/:centralId/systems/by-source", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const row = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row) return res.status(404).json({ error: "Kunde nicht gefunden" });
    // doku fragt mit dem Geräteakte-Schlüssel (g12 / r44), die Übernahme speichert aber den
    // Quellschlüssel der Fakten (gd:12 / rack:44). Beide Schreibweisen akzeptieren; mehrere
    // Schlüssel kommagetrennt (verknüpftes Paar Schrankgerät ↔ Gerät).
    const keys = [];
    for (const raw of String(req.query.key || "").split(",").map((k) => k.trim()).filter(Boolean).slice(0, 4)) {
      keys.push(raw);
      const m = /^([gr])(\d+)$/.exec(raw);
      if (m) keys.push(`${m[1] === "g" ? "gd" : "rack"}:${m[2]}`);
    }
    if (keys.length === 0) return res.json({ system: null });
    const sys = db
      .prepare(
        `SELECT id, name, criticality, restart_order FROM systems WHERE customer_id = ? AND source_key IN (${keys.map(() => "?").join(",")})
         ORDER BY restart_order LIMIT 1`
      )
      .get(row.id, ...keys);
    if (!sys) return res.json({ system: null });
    const url = `${PUBLIC_BASE_URL}/#/kunden?customer=${req.params.centralId}`;
    res.json({ system: { id: sys.id, name: sys.name, criticality: sys.criticality, restartOrder: sys.restart_order, url } });
  });

  app.get("/api/internal/search", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const qText = String(req.query.q || "").trim();
    const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 20));
    if (qText.length < 2) return res.json({ results: [] });
    const needle = qText.toLowerCase();
    const rows = db.prepare("SELECT * FROM customers WHERE active = 1").all();
    const results = [];
    for (const c of rows) {
      if (!c.name.toLowerCase().includes(needle)) continue;
      const url = c.central_id ? `${PUBLIC_BASE_URL}/#/kunden?customer=${c.central_id}` : `${PUBLIC_BASE_URL}/#/kunden/${c.id}`;
      results.push({
        type: "emergency-handbook",
        label: `Notfallhandbuch ${c.name}`,
        sub: c.address || null,
        url,
        customer: c.central_id ? { id: c.central_id, name: c.name } : null,
        score: c.name.toLowerCase().startsWith(needle) ? 2 : 1,
      });
    }
    results.sort((a, b) => b.score - a.score);
    res.json({ results: results.slice(0, limit) });
  });

  // --- Kundenportal: Notfallkarte und Handbuch (Tiefe-Runde portal-inhalte, Audit A5 E3) ----------
  // Eigenes Geheimnis PORTAL_API_SECRET (nicht CUSTOMERS_INTERNAL_SECRET) plus der von customers
  // signierte Kontext (X-Portal-Context, lib/portal-context.js, PORTAL_CONTEXT_SECRET). Sichtbar
  // NUR: Kontakte mit Zugang „alle Tickets“ (Geschäftsführung/IT-Verantwortliche), Kunde aktiv,
  // Schalter „Im Kundenportal zeigen“ am Handbuch an (handbook_meta.portal_visible, Vorgabe aus)
  // UND es gibt eine freigegebene Fassung -- geliefert wird ausschließlich deren festgeschriebener
  // Stand, nie der Entwurf, nie das Änderungsprotokoll mit Mitarbeiternamen. Jede Form von „nicht
  // berechtigt“ ist 404 bzw. {available:false}.
  const PORTAL_API_SECRET = process.env.PORTAL_API_SECRET || "";
  const PORTAL_CONTEXT_SECRET = process.env.PORTAL_CONTEXT_SECRET || "";
  const portalContext = require("./lib/portal-context");
  function portalAuthOk(req) {
    if (!PORTAL_API_SECRET) return false;
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(PORTAL_API_SECRET);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  // Liefert die freigegebene Fassung für den Kunden des Kontexts oder null. Filter in SQL: Kunde über
  // die signierte zentrale Kennung, aktiv, Schalter an, jüngste Freigabe. Re-Audit R3 E-R1: NIE eine
  // übernommene Alt-Freigabe (legacy, Migration 5) — die hat niemand geprüft.
  function portalRelease(req) {
    if (!portalAuthOk(req) || !PORTAL_CONTEXT_SECRET) return null;
    const ctx = portalContext.verify(req.header("X-Portal-Context"), PORTAL_CONTEXT_SECRET);
    if (!ctx || ctx.scope !== "all") return null;
    const row = db
      .prepare(
        `SELECT c.id AS customer_id, c.central_id, c.name, r.*
           FROM customers c
           JOIN handbook_meta m ON m.customer_id = c.id AND m.portal_visible = 1
           JOIN handbook_releases r ON r.customer_id = c.id AND r.legacy = 0
          WHERE c.central_id = ? AND c.active = 1
          ORDER BY r.version_no DESC, r.id DESC LIMIT 1`
      )
      .get(ctx.customerCentralId);
    if (!row) return null;
    let snap;
    try {
      snap = JSON.parse(row.snapshot_json);
    } catch {
      return null;
    }
    return { row, snap };
  }
  const portalRouter = express.Router();
  portalRouter.use((req, res, next) => {
    if (!portalAuthOk(req)) return res.status(404).end();
    res.set("Cache-Control", "no-store");
    next();
  });
  portalRouter.get("/notfall", (req, res) => {
    const found = portalRelease(req);
    if (!found) return res.json({ available: false });
    const { row, snap } = found;
    const meta = snap.meta || {};
    res.json({
      available: true,
      versionLabel: row.version_label,
      approvedOn: row.approved_on || null,
      approvedBy: row.approved_by,
      releasedAt: row.released_at,
      validUntil: meta.valid_until || null,
      // Die Anrufliste der Notfallkarte -- Felder ausdrücklich gewählt, nie die ganze Zeile.
      contacts: (snap.contacts || []).map((c) => ({
        role: c.role || "", name: c.name || "", phone: c.phone || "", phoneAlt: c.phone_alt || "", availability: c.availability || "", primary: !!c.is_primary,
      })),
      scenarios: (snap.scenarios || []).map((s) => ({ title: s.title || "", kind: SCENARIO_KIND_LABELS[s.kind] || s.kind || "" })),
    });
  });
  portalRouter.get("/notfall/handbuch.pdf", (req, res, next) => portalPdf(req, res).catch(next));
  async function portalPdf(req, res) {
    const found = portalRelease(req);
    if (!found) return res.status(404).end();
    const { row, snap } = found;
    const stackBranding = await branding.load(row.central_id).catch(() => null);
    const pdf = await buildHandbookPdf({
      customer: { name: snap.customer.name, address: snap.customer.address },
      contacts: snap.contacts || [],
      systems: snap.systems || [],
      scenarios: snap.scenarios || [],
      meta: snap.meta || {},
      revisions: [],
      withRevisions: false,
      scenarioKindLabel: (kind) => SCENARIO_KIND_LABELS[kind] || kind,
      branding: { ...(stackBranding || {}), companyName: (stackBranding && stackBranding.companyName) || BRAND_NAME },
      releaseNote: `Freigegebene Fassung ${row.version_label} (freigegeben am ${fmtDay(row.approved_on)} durch ${row.approved_by})`,
      standDate: new Date(row.released_at),
    });
    res.set("Content-Type", "application/pdf");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Disposition", `attachment; filename="Notfallhandbuch-v${String(row.version_label).replace(/[^\w.-]+/g, "_")}.pdf"`);
    res.send(pdf);
  }
  portalRouter.use((req, res) => res.status(404).end());
  app.use("/api/internal/portal", portalRouter);

  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use((req, res, next) => {
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(INTERNAL_SECRET);
    if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  });
  app.set("trust proxy", true);
  app.use(sameOriginGuard());
  app.use(express.json({ limit: "256kb" }));
  // Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
  // allen Routen; fail-closed: ohne Auskunft von settings (nach Cache) 503 statt Standardrechten.
  app.use(perms.middleware(PERM_RULES));
  // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
  app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

  function requireAdmin(req, res, next) {
    if (!authUser(req).isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
    next();
  }

  branding.mountRoutes(app);
  app.get("/api/me", async (req, res, next) => {
    const u = authUser(req);
    try {
      // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
      res.json({ name: u.name, email: u.email, isAdmin: u.isAdmin, ...(await perms.summary(req)) });
    } catch (err) {
      next(err);
    }
  });

  // Konstanten für die Oberfläche, damit Auswahlfelder und Validierung nie auseinanderlaufen.
  app.get("/api/kinds", (req, res) => {
    res.json({
      systemKinds: SYSTEM_KINDS,
      criticalities: CRITICALITIES,
      scenarioKinds: SCENARIO_KINDS,
      scenarioKindLabels: SCENARIO_KIND_LABELS,
      standardScenarioKinds: STANDARD_SCENARIOS.map((s) => s.kind),
      brandName: BRAND_NAME,
      customersSyncEnabled: !!customerSync,
    });
  });

  // --- Hilfsfunktionen ------------------------------------------------------------------------
  const q = {
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    contact: db.prepare("SELECT * FROM contacts WHERE id = ? AND customer_id = ?"),
    systems: db.prepare("SELECT * FROM systems WHERE customer_id = ? ORDER BY restart_order ASC, id ASC"),
    system: db.prepare("SELECT * FROM systems WHERE id = ? AND customer_id = ?"),
    scenarios: db.prepare("SELECT * FROM scenarios WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    scenario: db.prepare("SELECT * FROM scenarios WHERE id = ? AND customer_id = ?"),
    meta: db.prepare("SELECT * FROM handbook_meta WHERE customer_id = ?"),
    revisions: db.prepare(
      "SELECT id, actor, summary, created_at, entity, entity_id, before_json, after_json FROM revisions WHERE customer_id = ? ORDER BY created_at DESC, id DESC LIMIT 200"
    ),
    insertRevision: db.prepare(
      "INSERT INTO revisions (customer_id, actor, summary, created_at, entity, entity_id, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ),
    // Inhaltliche Änderungen (nicht: PDF-Export, Freigabe selbst) seit einem Zeitpunkt.
    contentRevisionsSince: db.prepare(
      "SELECT COUNT(*) AS n FROM revisions WHERE customer_id = ? AND created_at > ? AND entity IN ('customer','contact','system','scenario','meta','order','import')"
    ),
    latestRelease: db.prepare("SELECT * FROM handbook_releases WHERE customer_id = ? ORDER BY version_no DESC, id DESC LIMIT 1"),
    releases: db.prepare("SELECT * FROM handbook_releases WHERE customer_id = ? ORDER BY version_no DESC, id DESC"),
    release: db.prepare("SELECT * FROM handbook_releases WHERE id = ? AND customer_id = ?"),
    releaseNumbers: db.prepare("SELECT version_no, version_label FROM handbook_releases WHERE customer_id = ?"),
    hasRealRelease: db.prepare("SELECT 1 FROM handbook_releases WHERE customer_id = ? AND legacy = 0 LIMIT 1"),
    insertRelease: db.prepare(
      `INSERT INTO handbook_releases (customer_id, version_no, version_label, approved_by, approved_on, note, released_by, released_at, content_hash, snapshot_json, snapshot_sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
  };

  function contactRow(r) {
    return { ...r, is_primary: !!r.is_primary };
  }
  function metaRow(customerId) {
    const row = q.meta.get(customerId);
    return row || { customer_id: customerId, version: "1.0", valid_until: null, approved_by: "", last_reviewed_at: null, storage_note: "", custom_intro: "" };
  }
  function loadAll(customerId) {
    const data = {
      contacts: q.contacts.all(customerId).map(contactRow),
      systems: q.systems.all(customerId),
      scenarios: q.scenarios.all(customerId),
      meta: metaRow(customerId),
    };
    data.release = releaseInfo(customerId, data);
    return data;
  }
  // Freigabestatus (E1): stimmt der aktuelle Inhalt noch mit der zuletzt freigegebenen Fassung?
  function releaseInfo(customerId, data) {
    const latest = q.latestRelease.get(customerId);
    if (!latest) return releases.releaseStatus(null);
    const hash = releases.contentHash({ customer: q.customer.get(customerId), ...data });
    return releases.releaseStatus(latest, hash, q.contentRevisionsSince.get(customerId, latest.released_at).n);
  }
  // Protokollzeile mit altem und neuem Stand (E2): `entity` ordnet sie ein (contact/system/scenario/
  // meta/customer/order/import/release/export), before/after sind die geänderten Felder.
  function logRevision(customerId, req, summary, { entity = "", entityId = null, before = null, after = null } = {}) {
    const actor = req ? actorOf(req) : "System";
    q.insertRevision.run(
      customerId, actor, summary, Date.now(), entity, entityId,
      before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)
    );
  }
  // Nur die Felder, die sich wirklich geändert haben (bei Neuanlage/Löschung alles).
  function diffFields(before, after, fields) {
    const b = {};
    const a = {};
    for (const f of fields) {
      const ov = before ? (before[f] ?? null) : null;
      const nv = after ? (after[f] ?? null) : null;
      if (before && after && String(ov ?? "") === String(nv ?? "")) continue;
      if (before) b[f] = ov;
      if (after) a[f] = nv;
    }
    return { before: before ? b : null, after: after ? a : null };
  }
  function revisionRow(r) {
    const parse = (t) => {
      if (!t) return null;
      try {
        return JSON.parse(t);
      } catch {
        return null;
      }
    };
    return { id: r.id, actor: r.actor, summary: r.summary, created_at: r.created_at, entity: r.entity || "", before: parse(r.before_json), after: parse(r.after_json) };
  }
  const CUSTOMER_FIELDS = ["name", "address", "notes"];
  const META_LOG_FIELDS = ["version", "valid_until", "approved_by", "last_reviewed_at", "storage_note", "custom_intro"];
  // Jede Änderung besteht aus dem Schreibvorgang plus der Protokollzeile; beides in EINER Transaktion,
  // damit nie eine Änderung ohne Protokoll (oder ein Protokoll ohne Änderung) stehen bleibt.
  function write(fn) {
    return db.transaction(fn)();
  }
  // Zentraler Helfer statt verstreuter `active`-Bedingungen (Papierkorb-Auftrag 2026-09-21): ein
  // Kunde mit active = 0 (im Kundenstamm gelöscht) gilt für Direktzugriffe als nicht vorhanden —
  // seine Notfalldaten "verschwinden" aus Listen, Kennzahlen und Direktaufrufen. Wiederhergestellt
  // wird er ausschließlich im Kundenstamm; der nächste Pull setzt active hier automatisch zurück.
  function isActiveCustomer(row) {
    return !!(row && row.active);
  }
  // Jede Route mit :id läuft hierdurch — 404 bei unbekanntem Kunden, 404 "im Papierkorb" bei
  // deaktiviertem Kunden (unterschiedliche Meldung, damit die Oberfläche den Fall erkennen kann).
  function loadCustomer(req, res, next) {
    const id = Number(req.params.id);
    const row = Number.isInteger(id) ? q.customer.get(id) : null;
    if (!row) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!isActiveCustomer(row)) return res.status(404).json({ error: "Kunde im Papierkorb" });
    req.customer = row;
    next();
  }
  // Untereintrag (Kontakt/System/Szenario) immer zusammen mit dem Kunden aus der URL laden —
  // ein Eintrag von Kunde A ist über die URL von Kunde B nicht erreichbar (404, nicht 403, damit
  // die Antwort nicht verrät, ob die ID existiert).
  function childOf(stmt, param, label) {
    return (req, res, next) => {
      const id = Number(req.params[param]);
      const row = Number.isInteger(id) ? stmt.get(id, req.customer.id) : null;
      if (!row) return res.status(404).json({ error: `${label} nicht gefunden` });
      req.child = row;
      next();
    };
  }
  function quoted(name) {
    return `„${name}“`;
  }

  // --- Kunden ---------------------------------------------------------------------------------
  // Zusätzliche Felder centralId/number/active kommen aus der lokalen Cache-Tabelle (siehe
  // customers-sync.js); sie sind auch ohne aktiven Sync vorhanden (Vorgaben: number/central_id
  // NULL, active 1).
  function customerRow(c) {
    return { id: c.id, name: c.name, address: c.address, created_at: c.created_at, centralId: c.central_id, number: c.number, active: !!c.active, dokuAvailable: dokuAvailableFor(c) };
  }

  app.get("/api/customers", async (req, res) => {
    if (customerSync) await customerSync.ensureFresh();
    const rows = db.prepare("SELECT * FROM customers ORDER BY name ASC").all();
    const now = Date.now();
    res.json({
      customers: rows.map((c) => {
        // Papierkorb: nur das Nötigste zum Wiedererkennen + Link zum Kundenstamm. Keine
        // Kennzahlen/Notfalldaten aus einem Datensatz, der "verschwunden" sein soll.
        if (!isActiveCustomer(c)) return { id: c.id, name: c.name, centralId: c.central_id, number: c.number, active: false };
        const data = loadAll(c.id);
        const completeness = computeCompleteness(data, now);
        return {
          ...customerRow(c),
          completeness: { percent: completeness.percent, complete: completeness.complete },
          valid_until: data.meta.valid_until,
          last_reviewed_at: data.meta.last_reviewed_at,
          release: { released: data.release.released, current: data.release.current, versionLabel: data.release.latest ? data.release.latest.versionLabel : null },
          counts: { contacts: data.contacts.length, systems: data.systems.length, scenarios: data.scenarios.length },
        };
      }),
    });
  });

  // Anlegen geht, wenn der Kundenstamm angebunden ist, immer zuerst zentral (sync.create); Adresse
  // und Notizen sind App-eigene Felder und werden danach lokal ergänzt. Ohne Secret in der Umgebung
  // läuft die App wie vor der Anbindung: lokal, ohne Abhängigkeit vom Kundenstamm.
  app.post("/api/customers", async (req, res) => {
    const v = validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    if (customerSync) {
      let row;
      try {
        row = await customerSync.create({ name: v.value.name, actor: actorOf(req) });
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
        throw err;
      }
      write(() => {
        // COALESCE: eine über pull()/adopt() bereits bekannte Zeile behält ihr echtes created_at.
        db.prepare("UPDATE customers SET address = ?, notes = ?, created_at = COALESCE(created_at, ?) WHERE id = ?").run(v.value.address, v.value.notes, Date.now(), row.id);
        db.prepare("INSERT OR IGNORE INTO handbook_meta (customer_id) VALUES (?)").run(row.id);
        logRevision(row.id, req, `Kunde ${quoted(row.name)} angelegt`);
      });
      return res.status(201).json({ id: row.id, centralId: row.central_id, number: row.number });
    }

    let id;
    try {
      id = write(() => {
        const info = db.prepare("INSERT INTO customers (name, address, notes, created_at) VALUES (?, ?, ?, ?)").run(v.value.name, v.value.address, v.value.notes, Date.now());
        const newId = Number(info.lastInsertRowid);
        db.prepare("INSERT INTO handbook_meta (customer_id) VALUES (?)").run(newId);
        logRevision(newId, req, `Kunde ${quoted(v.value.name)} angelegt`);
        return newId;
      });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Ein Kunde mit diesem Namen existiert bereits" });
      throw err;
    }
    res.status(201).json({ id });
  });

  app.get("/api/customers/:id", loadCustomer, (req, res) => {
    const data = loadAll(req.customer.id);
    res.json({ ...customerRow(req.customer), ...data, completeness: computeCompleteness(data) });
  });

  app.put("/api/customers/:id", loadCustomer, async (req, res) => {
    const v = validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    if (customerSync) {
      try {
        await customerSync.rename(req.customer.id, v.value.name, actorOf(req));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
        throw err;
      }
      write(() => {
        db.prepare("UPDATE customers SET address = ?, notes = ? WHERE id = ?").run(v.value.address, v.value.notes, req.customer.id);
        logRevision(req.customer.id, req, `Kundendaten ${quoted(v.value.name)} geändert`, { entity: "customer", entityId: req.customer.id, ...diffFields(req.customer, v.value, CUSTOMER_FIELDS) });
      });
      return res.json({ ok: true });
    }

    try {
      write(() => {
        db.prepare("UPDATE customers SET name = ?, address = ?, notes = ? WHERE id = ?").run(v.value.name, v.value.address, v.value.notes, req.customer.id);
        logRevision(req.customer.id, req, `Kundendaten ${quoted(v.value.name)} geändert`, { entity: "customer", entityId: req.customer.id, ...diffFields(req.customer, v.value, CUSTOMER_FIELDS) });
      });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Ein Kunde mit diesem Namen existiert bereits" });
      throw err;
    }
    res.json({ ok: true });
  });

  // Mit angebundenem Kundenstamm ist Löschen ein Soft-Delete (sync.remove setzt nur active = 0):
  // Kontakte/Systeme/Szenarien/Freigaben/Protokoll bleiben erhalten, sind aber — wie überall im
  // Papierkorb — nicht mehr einsehbar (loadCustomer antwortet 404 „Kunde im Papierkorb“), bis der
  // Kunde im Kundenstamm wiederhergestellt wird. Ohne Kundenstamm bleibt es beim bisherigen harten
  // Löschen samt ON DELETE CASCADE. Nur für Administratoren.
  app.delete("/api/customers/:id", requireAdmin, loadCustomer, async (req, res) => {
    if (customerSync) {
      try {
        await customerSync.remove(req.customer.id, actorOf(req));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        throw err;
      }
      write(() => logRevision(req.customer.id, req, `Kunde ${quoted(req.customer.name)} deaktiviert`));
      return res.json({ ok: true });
    }
    db.prepare("DELETE FROM customers WHERE id = ?").run(req.customer.id);
    res.json({ ok: true });
  });

  // --- Kolleg:innen aus „Mein Konto" (profile, Re-Audit S4) --------------------------------------
  // Nur lesend und nur, wer in profile der Übernahme ins Notfallhandbuch zugestimmt hat
  // (notfall_freigabe). Die Oberfläche kopiert die Werte in einen normalen Kontakt — es entsteht
  // keine Verknüpfung, eine spätere Änderung im Profil wirkt hier nicht. Dasselbe Geheimnis wie
  // der Kundenstamm-Abgleich; ohne es oder ohne erreichbares profile: leere Liste.
  const PROFILE_URL = (process.env.PROFILE_URL || "http://profile:3000").replace(/\/+$/, "");
  app.get("/api/staff-contacts", async (req, res) => {
    if (!CUSTOMERS_INTERNAL_SECRET) return res.json({ available: false, contacts: [] });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const r = await fetch(`${PROFILE_URL}/api/internal/staff-contacts`, {
        headers: { "X-Internal-Auth": CUSTOMERS_INTERNAL_SECRET, "X-Origin-App": "emergency", accept: "application/json" },
        signal: controller.signal,
      });
      if (!r.ok) return res.json({ available: false, contacts: [] });
      const data = await r.json();
      const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
      const contacts = (Array.isArray(data && data.contacts) ? data.contacts : []).slice(0, 200).map((c) => ({
        username: str(c.username, 150),
        name: str(c.name, 120),
        email: str(c.email, 200),
        telefon: str(c.telefon, 40),
        mobil: str(c.mobil, 40),
      })).filter((c) => c.username && (c.telefon || c.mobil));
      res.json({ available: true, contacts });
    } catch {
      res.json({ available: false, contacts: [] });
    } finally {
      clearTimeout(timer);
    }
  });

  // --- Kontakte -------------------------------------------------------------------------------
  app.get("/api/customers/:id/contacts", loadCustomer, (req, res) => {
    res.json({ contacts: q.contacts.all(req.customer.id).map(contactRow) });
  });

  app.post("/api/customers/:id/contacts", loadCustomer, (req, res) => {
    const v = validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const c = v.value;
    const id = write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM contacts WHERE customer_id = ?").get(req.customer.id).n;
      const info = db
        .prepare("INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(req.customer.id, c.role, c.name, c.phone, c.phone_alt, c.email, c.availability, next, c.is_primary);
      logRevision(req.customer.id, req, `Kontakt ${quoted(c.name)} angelegt`, { entity: "contact", entityId: Number(info.lastInsertRowid), ...diffFields(null, c, releases.CONTACT_FIELDS) });
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  app.put("/api/customers/:id/contacts/:cid", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    const v = validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const c = v.value;
    write(() => {
      db.prepare("UPDATE contacts SET role = ?, name = ?, phone = ?, phone_alt = ?, email = ?, availability = ?, is_primary = ? WHERE id = ?")
        .run(c.role, c.name, c.phone, c.phone_alt, c.email, c.availability, c.is_primary, req.child.id);
      logRevision(req.customer.id, req, `Kontakt ${quoted(c.name)} geändert`, { entity: "contact", entityId: req.child.id, ...diffFields(req.child, c, releases.CONTACT_FIELDS) });
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/contacts/:cid", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM contacts WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Kontakt ${quoted(req.child.name)} gelöscht`, { entity: "contact", entityId: req.child.id, ...diffFields(req.child, null, releases.CONTACT_FIELDS) });
    });
    res.json({ ok: true });
  });

  // Reihenfolge: die Liste muss genau die vorhandenen Einträge des Kunden enthalten — sonst
  // könnte ein veralteter Client einen inzwischen gelöschten oder fremden Eintrag einsortieren.
  function reorder({ table, column, label }) {
    return (req, res) => {
      const v = validateOrder(req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      const existing = db.prepare(`SELECT id FROM ${table} WHERE customer_id = ?`).all(req.customer.id).map((r) => r.id);
      if (existing.length !== v.value.length || !v.value.every((id) => existing.includes(id))) {
        return res.status(400).json({ error: "ids: Liste passt nicht zu den vorhandenen Einträgen" });
      }
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ? AND customer_id = ?`);
      const nameCol = table === "scenarios" ? "title" : "name";
      const namesInOrder = (ids) => ids.map((id) => (db.prepare(`SELECT ${nameCol} AS n FROM ${table} WHERE id = ?`).get(id) || {}).n);
      const oldOrder = db.prepare(`SELECT id FROM ${table} WHERE customer_id = ? ORDER BY ${column} ASC, id ASC`).all(req.customer.id).map((r) => r.id);
      write(() => {
        v.value.forEach((id, i) => update.run(i, id, req.customer.id));
        logRevision(req.customer.id, req, `Reihenfolge der ${label} geändert`, {
          entity: "order", before: { reihenfolge: namesInOrder(oldOrder) }, after: { reihenfolge: namesInOrder(v.value) },
        });
      });
      res.json({ ok: true });
    };
  }
  app.patch("/api/customers/:id/contacts/order", loadCustomer, reorder({ table: "contacts", column: "order_index", label: "Kontakte" }));

  // --- Systeme --------------------------------------------------------------------------------
  app.get("/api/customers/:id/systems", loadCustomer, (req, res) => {
    res.json({ systems: q.systems.all(req.customer.id) });
  });

  app.post("/api/customers/:id/systems", loadCustomer, (req, res) => {
    const v = validateSystem(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    const id = write(() => {
      if (req.body == null || req.body.restart_order == null || req.body.restart_order === "") {
        s.restart_order = db.prepare("SELECT COALESCE(MAX(restart_order), -1) + 1 AS n FROM systems WHERE customer_id = ?").get(req.customer.id).n;
      }
      const info = db
        .prepare(
          `INSERT INTO systems (customer_id, name, kind, criticality, location, depends_on, restart_order, recovery_steps, rto_hours, rpo_hours, backup_location, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(req.customer.id, s.name, s.kind, s.criticality, s.location, s.depends_on, s.restart_order, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes);
      logRevision(req.customer.id, req, `System ${quoted(s.name)} angelegt`, { entity: "system", entityId: Number(info.lastInsertRowid), ...diffFields(null, s, releases.SYSTEM_FIELDS) });
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  app.put("/api/customers/:id/systems/:sid", loadCustomer, childOf(q.system, "sid", "System"), (req, res) => {
    const v = validateSystem(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    if (req.body == null || req.body.restart_order == null || req.body.restart_order === "") s.restart_order = req.child.restart_order;
    write(() => {
      db.prepare(
        `UPDATE systems SET name = ?, kind = ?, criticality = ?, location = ?, depends_on = ?, restart_order = ?, recovery_steps = ?, rto_hours = ?, rpo_hours = ?, backup_location = ?, notes = ? WHERE id = ?`
      ).run(s.name, s.kind, s.criticality, s.location, s.depends_on, s.restart_order, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes, req.child.id);
      logRevision(req.customer.id, req, `System ${quoted(s.name)} geändert`, { entity: "system", entityId: req.child.id, ...diffFields(req.child, s, [...releases.SYSTEM_FIELDS, "restart_order"]) });
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/systems/:sid", loadCustomer, childOf(q.system, "sid", "System"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM systems WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `System ${quoted(req.child.name)} gelöscht`, { entity: "system", entityId: req.child.id, ...diffFields(req.child, null, releases.SYSTEM_FIELDS) });
    });
    res.json({ ok: true });
  });

  app.patch("/api/customers/:id/systems/order", loadCustomer, reorder({ table: "systems", column: "restart_order", label: "Systeme (Wiederanlauf)" }));

  // --- Szenarien ------------------------------------------------------------------------------
  app.get("/api/customers/:id/scenarios", loadCustomer, (req, res) => {
    res.json({ scenarios: q.scenarios.all(req.customer.id) });
  });

  app.post("/api/customers/:id/scenarios", loadCustomer, (req, res) => {
    const v = validateScenario(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    const id = write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM scenarios WHERE customer_id = ?").get(req.customer.id).n;
      const info = db
        .prepare("INSERT INTO scenarios (customer_id, kind, title, immediate_steps, dont_do, escalation, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(req.customer.id, s.kind, s.title, s.immediate_steps, s.dont_do, s.escalation, next);
      logRevision(req.customer.id, req, `Szenario ${quoted(s.title)} angelegt`, { entity: "scenario", entityId: Number(info.lastInsertRowid), ...diffFields(null, s, releases.SCENARIO_FIELDS) });
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  // Idempotent: legt nur die Standard-Szenarien an, deren Art beim Kunden noch fehlt. Ein zweiter
  // Aufruf erzeugt keine Dubletten, sondern meldet created: 0.
  app.post("/api/customers/:id/scenarios/from-template", loadCustomer, (req, res) => {
    const insert = db.prepare("INSERT INTO scenarios (customer_id, kind, title, immediate_steps, dont_do, escalation, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const created = write(() => {
      const existingKinds = new Set(q.scenarios.all(req.customer.id).map((s) => s.kind));
      let next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM scenarios WHERE customer_id = ?").get(req.customer.id).n;
      const kinds = [];
      for (const t of STANDARD_SCENARIOS) {
        if (existingKinds.has(t.kind)) continue;
        insert.run(req.customer.id, t.kind, t.title, t.immediate_steps, t.dont_do, t.escalation, next++);
        kinds.push(t.kind);
      }
      if (kinds.length > 0) logRevision(req.customer.id, req, `Standard-Szenarien eingefügt (${kinds.length})`, { entity: "scenario", after: { szenarien: kinds } });
      return kinds;
    });
    res.status(created.length > 0 ? 201 : 200).json({ created: created.length, kinds: created });
  });

  app.put("/api/customers/:id/scenarios/:scid", loadCustomer, childOf(q.scenario, "scid", "Szenario"), (req, res) => {
    const v = validateScenario(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    write(() => {
      db.prepare("UPDATE scenarios SET kind = ?, title = ?, immediate_steps = ?, dont_do = ?, escalation = ? WHERE id = ?").run(s.kind, s.title, s.immediate_steps, s.dont_do, s.escalation, req.child.id);
      logRevision(req.customer.id, req, `Szenario ${quoted(s.title)} geändert`, { entity: "scenario", entityId: req.child.id, ...diffFields(req.child, s, releases.SCENARIO_FIELDS) });
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/scenarios/:scid", loadCustomer, childOf(q.scenario, "scid", "Szenario"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM scenarios WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Szenario ${quoted(req.child.title)} gelöscht`, { entity: "scenario", entityId: req.child.id, ...diffFields(req.child, null, releases.SCENARIO_FIELDS) });
    });
    res.json({ ok: true });
  });

  app.patch("/api/customers/:id/scenarios/order", loadCustomer, reorder({ table: "scenarios", column: "order_index", label: "Szenarien" }));

  // --- Handbuch-Metadaten -----------------------------------------------------------------------
  app.get("/api/customers/:id/handbook-meta", loadCustomer, (req, res) => {
    res.json(metaRow(req.customer.id));
  });

  app.put("/api/customers/:id/handbook-meta", loadCustomer, (req, res) => {
    const v = validateMeta(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const m = v.value;
    const before = metaRow(req.customer.id);
    // Version und „Freigegeben durch“ setzt seit E1 die Freigabe. Schickt die Oberfläche sie nicht
    // mit, bleibt der gespeicherte Wert — nie still auf „1.0“/leer zurückfallen.
    const body = req.body || {};
    if (!("version" in body)) m.version = before.version || "1.0";
    if (!("approved_by" in body)) m.approved_by = before.approved_by || "";
    write(() => {
      db.prepare(
        `INSERT INTO handbook_meta (customer_id, version, valid_until, approved_by, last_reviewed_at, storage_note, custom_intro)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(customer_id) DO UPDATE SET version = excluded.version, valid_until = excluded.valid_until, approved_by = excluded.approved_by,
           last_reviewed_at = excluded.last_reviewed_at, storage_note = excluded.storage_note, custom_intro = excluded.custom_intro`
      ).run(req.customer.id, m.version, m.valid_until, m.approved_by, m.last_reviewed_at, m.storage_note, m.custom_intro);
      logRevision(req.customer.id, req, `Handbuch-Angaben geändert (Version ${m.version})`, { entity: "meta", ...diffFields(before, m, META_LOG_FIELDS) });
    });
    res.json({ ok: true });
  });

  // --- „Aus doku übernehmen" (Paket K, docs/module/emergency.md „doku-Übernahme") --------------
  // Fakten kommen über denselben internen Kundenstamm-Abgleich (CUSTOMERS_INTERNAL_SECRET, kein
  // neues Geheimnis) direkt von doku. lib/doku-import.js entscheidet, was neu/geändert/unverändert
  // ist — hier steht nur Auth, Laden der lokalen Zeilen und das Schreiben nach Bestätigung. Nichts
  // wird ohne einen vom Nutzer ausgewählten Schlüssel geschrieben (Vorschau zuerst, Auftrag Punkt 1).
  const dokuImportQ = {
    // Telefon/Telefon (alt)/E-Mail/Hauptkontakt kommen seit K2 (2026-09-24) aus dem Kandidaten
    // (lib/doku-import.js' buildCandidates, Quelle: Kundenstamm-Kontakte via doku) statt fest '' /
    // 0 zu sein. `availability` bleibt lokal gepflegt (kein doku-Feld) und wird nie überschrieben.
    insertContact: db.prepare(
      "INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary, source_key, source_url) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)"
    ),
    // `is_primary` bleibt beim Aktualisieren unangetastet (siehe CONTACT_COMPARE_FIELDS in
    // lib/doku-import.js) — wer hier als Hauptkontakt markiert ist, entscheidet weiter der Nutzer.
    updateContact: db.prepare("UPDATE contacts SET role = ?, name = ?, phone = ?, phone_alt = ?, email = ?, source_url = ? WHERE id = ?"),
    insertSystem: db.prepare(
      `INSERT INTO systems (customer_id, name, kind, criticality, location, depends_on, restart_order, recovery_steps, rto_hours, rpo_hours, backup_location, notes, source_key, source_url)
       VALUES (?, ?, ?, 'mittel', ?, '', ?, '', NULL, NULL, ?, ?, ?, ?)`
    ),
    updateSystem: db.prepare("UPDATE systems SET name = ?, kind = ?, location = ?, notes = ?, backup_location = ?, source_url = ? WHERE id = ?"),
    importState: db.prepare("SELECT * FROM doku_import_state WHERE customer_id = ?"),
    importKeys: db.prepare("SELECT key, fingerprint FROM doku_import_keys WHERE customer_id = ?"),
    upsertImportKey: db.prepare(
      `INSERT INTO doku_import_keys (customer_id, key, fingerprint, imported_at, imported_by) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(customer_id, key) DO UPDATE SET fingerprint = excluded.fingerprint, imported_at = excluded.imported_at, imported_by = excluded.imported_by`
    ),
    upsertImportState: db.prepare(
      `INSERT INTO doku_import_state (customer_id, checksum, imported_at, imported_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(customer_id) DO UPDATE SET checksum = excluded.checksum, imported_at = excluded.imported_at, imported_by = excluded.imported_by`
    ),
  };

  // Vorschau: eine ausdrückliche Nutzerhandlung ("Aus doku übernehmen" geklickt) — Fehler dürfen
  // hier laut sein (503/409), die Oberfläche zeigt sie mit stackDialog.error.
  app.get("/api/customers/:id/doku-import/preview", loadCustomer, async (req, res) => {
    if (!dokuAvailableFor(req.customer)) return res.status(409).json({ error: "Kein doku mit diesem Kunden verknüpft" });
    let facts;
    try {
      facts = await fetchDokuFacts({ baseUrl: DOKU_URL, secret: CUSTOMERS_INTERNAL_SECRET, centralId: req.customer.central_id });
    } catch (err) {
      if (err instanceof DokuUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
    if (!facts) return res.status(404).json({ error: "Kunde in doku nicht gefunden" });
    const existingContacts = q.contacts.all(req.customer.id);
    const existingSystems = q.systems.all(req.customer.id);
    res.json(buildPreview(facts, existingContacts, existingSystems));
  });

  // Aktualitäts-Hinweis: beim Öffnen des Plans abgefragt, deshalb mit kurzem Zeitlimit und ohne
  // Fehler nach außen — ein nicht erreichbares doku darf den Plan nie blockieren (Auftrag Punkt 2).
  app.get("/api/customers/:id/doku-import/status", loadCustomer, async (req, res) => {
    if (!dokuAvailableFor(req.customer)) return res.json({ checked: false });
    try {
      const facts = await fetchDokuFacts({
        baseUrl: DOKU_URL,
        secret: CUSTOMERS_INTERNAL_SECRET,
        centralId: req.customer.central_id,
        timeoutMs: 3000,
      });
      if (!facts) return res.json({ checked: false });
      const checksum = checksumOf(facts);
      const state = dokuImportQ.importState.get(req.customer.id);
      // E2: offen ist, was sich vom lokalen Stand unterscheidet und so noch nicht übernommen wurde
      // (lib/doku-import.js openChanges) — abgewählte Einträge bleiben also offen.
      const preview = buildPreview(facts, q.contacts.all(req.customer.id), q.systems.all(req.customer.id));
      const keyStates = new Map(dokuImportQ.importKeys.all(req.customer.id).map((r) => [r.key, r.fingerprint]));
      const open = openChanges(preview, keyStates, { legacyAcknowledged: !!state && state.checksum === checksum });
      res.json({
        checked: true,
        everImported: !!state,
        changed: open.length > 0,
        openCount: open.length,
        importedAt: state ? state.imported_at : null,
      });
    } catch {
      res.json({ checked: false });
    }
  });

  // Übernahme: `keys` sind die vom Nutzer ausgewählten Einträge der Vorschau, als
  // "contacts:<source_key>" / "systems:<source_key>". Fakten werden HIER erneut geholt (nicht der
  // Client-Stand der Vorschau übernommen) — sonst könnte eine veraltete oder manipulierte Vorschau
  // etwas anderes schreiben, als gerade in doku steht.
  app.post("/api/customers/:id/doku-import/apply", loadCustomer, async (req, res) => {
    if (!dokuAvailableFor(req.customer)) return res.status(409).json({ error: "Kein doku mit diesem Kunden verknüpft" });
    const keys = req.body && Array.isArray(req.body.keys) ? req.body.keys.map(String).filter(Boolean) : null;
    if (!keys || keys.length === 0) return res.status(400).json({ error: "keys: mindestens ein Eintrag erforderlich" });

    let facts;
    try {
      facts = await fetchDokuFacts({ baseUrl: DOKU_URL, secret: CUSTOMERS_INTERNAL_SECRET, centralId: req.customer.central_id });
    } catch (err) {
      if (err instanceof DokuUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
    if (!facts) return res.status(404).json({ error: "Kunde in doku nicht gefunden" });

    const existingContacts = q.contacts.all(req.customer.id);
    const existingSystems = q.systems.all(req.customer.id);
    const preview = buildPreview(facts, existingContacts, existingSystems);
    const wanted = new Set(keys);
    const fingerprints = new Map(previewKeys(preview).map((k) => [k.key, k.fingerprint]));
    let added = 0;
    let updated = 0;
    const now = Date.now();
    const actor = actorOf(req);
    write(() => {
      for (const c of preview.contacts) {
        if (!wanted.has(`contacts:${c.source_key}`)) continue;
        // Auch „unverändert“ ausgewählte Einträge gelten als übernommen (Fingerabdruck merken).
        dokuImportQ.upsertImportKey.run(req.customer.id, `contacts:${c.source_key}`, fingerprints.get(`contacts:${c.source_key}`), now, actor);
        if (c.status === "unveraendert") continue;
        if (c.existing) {
          dokuImportQ.updateContact.run(c.fields.role, c.fields.name, c.fields.phone || "", c.fields.phone_alt || "", c.fields.email || "", c.source_url, c.existing.id);
          updated++;
        } else {
          const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM contacts WHERE customer_id = ?").get(req.customer.id).n;
          dokuImportQ.insertContact.run(req.customer.id, c.fields.role, c.fields.name, c.fields.phone || "", c.fields.phone_alt || "", c.fields.email || "", next, c.fields.is_primary ? 1 : 0, c.source_key, c.source_url);
          added++;
        }
      }
      for (const s of preview.systems) {
        if (!wanted.has(`systems:${s.source_key}`)) continue;
        dokuImportQ.upsertImportKey.run(req.customer.id, `systems:${s.source_key}`, fingerprints.get(`systems:${s.source_key}`), now, actor);
        if (s.status === "unveraendert") continue;
        if (s.existing) {
          dokuImportQ.updateSystem.run(s.fields.name, s.fields.kind, s.fields.location, s.fields.notes || "", s.fields.backup_location || "", s.source_url, s.existing.id);
          updated++;
        } else {
          const next = db.prepare("SELECT COALESCE(MAX(restart_order), -1) + 1 AS n FROM systems WHERE customer_id = ?").get(req.customer.id).n;
          dokuImportQ.insertSystem.run(req.customer.id, s.fields.name, s.fields.kind, s.fields.location, next, s.fields.backup_location || "", s.fields.notes || "", s.source_key, s.source_url);
          added++;
        }
      }
      if (added + updated > 0) {
        logRevision(req.customer.id, req, `Fakten aus doku übernommen (${added} neu, ${updated} aktualisiert)`, {
          entity: "import",
          after: { eintraege: keys.filter((k) => fingerprints.has(k)) },
        });
      }
      // Gesamtprüfsumme bleibt als „zuletzt übernommen am“, entscheidet aber nicht mehr über den Hinweis.
      dokuImportQ.upsertImportState.run(req.customer.id, preview.checksum, now, actor);
    });
    const keyStates = new Map(dokuImportQ.importKeys.all(req.customer.id).map((r) => [r.key, r.fingerprint]));
    const after = buildPreview(facts, q.contacts.all(req.customer.id), q.systems.all(req.customer.id));
    res.json({ added, updated, openCount: openChanges(after, keyStates).length });
  });

  // --- Gesamtansicht für den Druck ---------------------------------------------------------------
  app.get("/api/customers/:id/handbook", loadCustomer, (req, res) => {
    const data = loadAll(req.customer.id);
    res.json({
      customer: req.customer,
      ...data,
      revisions: q.revisions.all(req.customer.id).map(revisionRow),
      completeness: computeCompleteness(data),
      brandName: BRAND_NAME,
      generatedAt: Date.now(),
    });
  });

  // Offline-PDF (Paket K, docs/module/emergency.md „Offline-PDF"): druckfertig für den Ordner im
  // Serverraum, mit Logo IT-Betrieb + Kundenlogo (lib/stack-branding.js, wie in doku). Der
  // Firmenname kommt aus BRAND_NAME (emergency hat keine eigene Kopie von lib/stack-mail.js'
  // companyName()) statt aus dem Hostnamen.
  app.get("/api/customers/:id/handbook.pdf", loadCustomer, async (req, res) => {
    const data = loadAll(req.customer.id);
    const stackBranding = await branding.load(req.customer.central_id).catch(() => null);
    const pdf = await buildHandbookPdf({
      customer: req.customer,
      contacts: data.contacts,
      systems: q.systems.all(req.customer.id),
      scenarios: q.scenarios.all(req.customer.id),
      meta: data.meta,
      revisions: q.revisions.all(req.customer.id),
      scenarioKindLabel: (kind) => SCENARIO_KIND_LABELS[kind] || kind,
      branding: { ...(stackBranding || {}), companyName: (stackBranding && stackBranding.companyName) || BRAND_NAME },
      releaseNote: releaseNoteOf(data.release),
    });
    write(() => logRevision(req.customer.id, req, "Notfallhandbuch als PDF exportiert", { entity: "export" }));
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="Notfallhandbuch-${req.customer.name.replace(/[^\w.-]+/g, "_")}.pdf"`);
    res.send(pdf);
  });

  app.get("/api/customers/:id/revisions", loadCustomer, (req, res) => {
    res.json({ revisions: q.revisions.all(req.customer.id).map(revisionRow) });
  });

  // --- Freigabe mit festgeschriebenem Versionsstand (E1) ------------------------------------------
  // „Freigeben“ zählt die Version hoch, schreibt den ganzen Inhalt als JSON (+ SHA-256) fest und
  // setzt Version/Freigegeben durch im Handbuch. Jede spätere inhaltliche Änderung macht den Status
  // „geändert seit Freigabe“; die alte Fassung bleibt als Version abrufbar (JSON und PDF).
  function releaseNoteOf(release) {
    if (!release || !release.released) return "Entwurf — noch nicht freigegeben";
    const l = release.latest;
    const on = l.approvedOn ? fmtDay(l.approvedOn) : new Date(l.releasedAt).toLocaleDateString("de-DE");
    if (l.legacy) return `Entwurf — Version ${l.versionLabel} nur übernommen (vor Einführung der Freigabe eingetragen), nicht geprüft`;
    return release.current
      ? `Freigegebene Fassung ${l.versionLabel} (freigegeben am ${on} durch ${l.approvedBy})`
      : `Entwurf — geändert seit Freigabe ${l.versionLabel} vom ${on}`;
  }
  function validateRelease(body) {
    const b = body || {};
    const approvedBy = String(b.approvedBy == null ? "" : b.approvedBy).trim();
    if (!approvedBy) return { error: "Freigegeben durch (Name beim Kunden) erforderlich" };
    if (approvedBy.length > 120) return { error: "Freigegeben durch darf höchstens 120 Zeichen lang sein" };
    let approvedOn = String(b.approvedOn == null ? "" : b.approvedOn).trim();
    if (approvedOn) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(approvedOn) || Number.isNaN(Date.parse(approvedOn + "T00:00:00Z"))) return { error: "Freigabedatum: JJJJ-MM-TT erwartet" };
    } else {
      approvedOn = new Date().toISOString().slice(0, 10);
    }
    const note = String(b.note == null ? "" : b.note).trim();
    if (note.length > 1000) return { error: "Bemerkung darf höchstens 1000 Zeichen lang sein" };
    return { value: { approvedBy, approvedOn, note } };
  }

  app.get("/api/customers/:id/releases", loadCustomer, (req, res) => {
    const data = loadAll(req.customer.id);
    res.json({ status: data.release, releases: q.releases.all(req.customer.id).map(releases.releaseRow) });
  });

  app.post("/api/customers/:id/releases", loadCustomer, (req, res) => {
    const v = validateRelease(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const actor = actorOf(req);
    const now = Date.now();
    const row = write(() => {
      // Re-Audit R3 E-R1: nie rückwärts — auch nicht hinter die Hauptnummer einer Alt-Freigabe.
      const versionNo = releases.nextVersionNo(q.releaseNumbers.all(req.customer.id));
      const versionLabel = releases.nextVersionLabel(versionNo);
      const before = metaRow(req.customer.id);
      // Version/Freigegeben durch/letzte Prüfung gehören zur Freigabe, nicht zum Inhalt.
      db.prepare(
        `INSERT INTO handbook_meta (customer_id, version, approved_by, last_reviewed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(customer_id) DO UPDATE SET version = excluded.version, approved_by = excluded.approved_by, last_reviewed_at = excluded.last_reviewed_at`
      ).run(req.customer.id, versionLabel, v.value.approvedBy, now);
      const customer = q.customer.get(req.customer.id);
      const data = {
        contacts: q.contacts.all(req.customer.id).map(contactRow),
        systems: q.systems.all(req.customer.id),
        scenarios: q.scenarios.all(req.customer.id),
        meta: metaRow(req.customer.id),
      };
      const snapshot = {
        customer: { name: customer.name, address: customer.address },
        ...data,
        revisions: q.revisions.all(req.customer.id).slice(0, 50).map(revisionRow),
        release: { versionNo, versionLabel, approvedBy: v.value.approvedBy, approvedOn: v.value.approvedOn, note: v.value.note, releasedBy: actor, releasedAt: now },
      };
      const snapshotJson = JSON.stringify(snapshot);
      const info = q.insertRelease.run(
        req.customer.id, versionNo, versionLabel, v.value.approvedBy, v.value.approvedOn, v.value.note, actor, now,
        releases.contentHash({ customer, ...data }), snapshotJson, releases.sha256(snapshotJson)
      );
      logRevision(req.customer.id, req, `Notfallhandbuch freigegeben als Version ${versionLabel} (Freigabe beim Kunden: ${v.value.approvedBy})`, {
        entity: "release",
        entityId: Number(info.lastInsertRowid),
        ...diffFields(before, metaRow(req.customer.id), ["version", "approved_by", "last_reviewed_at"]),
      });
      return q.release.get(Number(info.lastInsertRowid), req.customer.id);
    });
    res.status(201).json(releases.releaseRow(row));
  });

  // Schalter „Im Kundenportal zeigen“ (Tiefe-Runde portal-inhalte, Audit A5 E3). Vorgabe aus; an
  // heißt: Kontakte mit Zugang „alle Tickets“ sehen im Portal die jüngste FREIGEGEBENE Fassung
  // (Anrufliste + Handbuch-PDF ohne Änderungsprotokoll). Steht im Änderungsprotokoll.
  app.put("/api/customers/:id/portal", loadCustomer, (req, res) => {
    const body = req.body || {};
    if (typeof body.visible !== "boolean") return res.status(400).json({ error: "visible (true/false) erforderlich" });
    const visible = body.visible ? 1 : 0;
    write(() => {
      db.prepare(
        `INSERT INTO handbook_meta (customer_id, portal_visible) VALUES (?, ?)
         ON CONFLICT(customer_id) DO UPDATE SET portal_visible = excluded.portal_visible`
      ).run(req.customer.id, visible);
      logRevision(req.customer.id, req, visible ? "Im Kundenportal sichtbar geschaltet (freigegebene Fassung)" : "Im Kundenportal ausgeblendet", { entity: "portal" });
    });
    // Re-Audit R3 E-R1: eine übernommene Alt-Freigabe zählt fürs Portal nicht.
    res.json({ portalVisible: !!visible, released: !!q.hasRealRelease.get(req.customer.id) });
  });

  function loadRelease(req, res) {
    const rid = Number(req.params.rid);
    const row = Number.isInteger(rid) ? q.release.get(rid, req.customer.id) : null;
    if (!row) {
      res.status(404).json({ error: "Freigabe nicht gefunden" });
      return null;
    }
    return row;
  }

  app.get("/api/customers/:id/releases/:rid", loadCustomer, (req, res) => {
    const row = loadRelease(req, res);
    if (!row) return;
    let snapshot = null;
    try {
      snapshot = JSON.parse(row.snapshot_json);
    } catch {
      snapshot = null;
    }
    res.json({ ...releases.releaseRow(row), snapshot, verified: releases.sha256(row.snapshot_json) === row.snapshot_sha256 });
  });

  // Die freigegebene Fassung als PDF — gebaut aus dem festgeschriebenen Stand, nicht aus dem aktuellen.
  app.get("/api/customers/:id/releases/:rid/handbook.pdf", loadCustomer, async (req, res) => {
    const row = loadRelease(req, res);
    if (!row) return;
    let snap;
    try {
      snap = JSON.parse(row.snapshot_json);
    } catch {
      return res.status(500).json({ error: "Festgeschriebene Fassung ist nicht lesbar" });
    }
    const stackBranding = await branding.load(req.customer.central_id).catch(() => null);
    const pdf = await buildHandbookPdf({
      customer: { ...req.customer, name: snap.customer.name, address: snap.customer.address },
      contacts: snap.contacts,
      systems: snap.systems,
      scenarios: snap.scenarios,
      meta: snap.meta,
      revisions: snap.revisions || [],
      scenarioKindLabel: (kind) => SCENARIO_KIND_LABELS[kind] || kind,
      branding: { ...(stackBranding || {}), companyName: (stackBranding && stackBranding.companyName) || BRAND_NAME },
      releaseNote: row.legacy
        ? `Übernommene Fassung ${row.version_label} (Stand bei der Umstellung auf Freigaben, nicht geprüft) · SHA-256 ${row.snapshot_sha256.slice(0, 16)}…`
        : `Freigegebene Fassung ${row.version_label} (freigegeben am ${fmtDay(row.approved_on)} durch ${row.approved_by}) · SHA-256 ${row.snapshot_sha256.slice(0, 16)}…`,
      standDate: new Date(row.released_at),
    });
    write(() => logRevision(req.customer.id, req, `Freigegebene Fassung ${row.version_label} als PDF exportiert`, { entity: "export", entityId: row.id }));
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="Notfallhandbuch-${req.customer.name.replace(/[^\w.-]+/g, "_")}-v${row.version_label}.pdf"`);
    res.send(pdf);
  });

  app.get("/api/customers/:id/completeness", loadCustomer, (req, res) => {
    res.json(computeCompleteness(loadAll(req.customer.id)));
  });

  // --- Monatliche Sammelmail (E2) --------------------------------------------------------------------
  // Einmal je Kalendermonat, sobald etwas fällig ist: abgelaufene/bald ablaufende Handbücher und
  // überfällige Prüfungen, an tool-emergency. Läuft nur mit SETTINGS_INTERNAL_SECRET; ob die Mail
  // wirklich rausgeht, entscheidet settings (Ereignis emergency.review_due, Vorgabe aus). Wirft nie.
  async function runReminders(now = Date.now()) {
    if (!process.env.SETTINGS_INTERNAL_SECRET) return { sent: false, reason: "kein-secret" };
    const month = new Date(now).toISOString().slice(0, 7);
    const key = `${REMINDER_EVENT}:${month}`;
    if (db.prepare("SELECT 1 FROM reminder_log WHERE key = ?").get(key)) return { sent: false, reason: "schon-verschickt" };
    const rows = db
      .prepare(
        `SELECT c.id, c.name, m.valid_until, m.last_reviewed_at FROM customers c
         LEFT JOIN handbook_meta m ON m.customer_id = c.id WHERE c.active = 1 ORDER BY c.name`
      )
      .all();
    const lines = reminderLines(rows, now);
    if (lines.length === 0) return { sent: false, reason: "nichts-faellig" };
    const text = `Diese Notfallhandbücher brauchen Aufmerksamkeit:\n\n${lines.map((l) => `- ${l.text}`).join("\n")}`;
    const result = await stackMail
      .notify({
        app: "emergency", event: REMINDER_EVENT, recipients: { groups: ["tool-emergency"] },
        subject: `Notfallhandbücher: ${lines.length} ${lines.length === 1 ? "Handbuch" : "Handbücher"} fällig`,
        text, url: `${PUBLIC_BASE_URL}/`, dedupeKey: key,
      })
      .catch((err) => ({ ok: false, reason: err.message }));
    if (!result.ok) return { sent: false, reason: result.reason };
    db.prepare("INSERT OR IGNORE INTO reminder_log (key, sent_at) VALUES (?, ?)").run(key, now);
    return { sent: true, count: lines.length };
  }
  app.runReminders = runReminders;

  // Unbekannte API-Pfade antworten als JSON-404 — sonst bekäme ein Client die index.html mit 200.
  app.all("/api/*", (req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here is by definition an error no route turned into its own clear
  // message, so it carries internal detail that must not reach a client.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    // Client-Fehler (kaputtes JSON, zu großer Body) sind kein Vorfall — eine Zeile reicht; nur echte
    // Serverfehler bekommen den Stacktrace.
    if (status === 500) console.error("Unhandled route error:", err);
    else console.warn(`Client error ${status} on ${req.method} ${req.path}: ${err.type || err.message}`);
    const message = status === 500 ? "Interner Fehler" : "Ungültige Anfrage";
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
  // 3000 im Stack; PORT nur für die lokale Prüfung, wenn 3000 bereits belegt ist.
  const PORT = Number(process.env.PORT) || 3000;
  const app = createApp();
  // Erinnerungs-Job: unref'd, hält den Prozess nicht am Leben; Fehler nur ins Log.
  setInterval(() => {
    app.runReminders().catch((err) => console.error("emergency: Erinnerungs-Job fehlgeschlagen:", err.message));
  }, REMINDER_CHECK_INTERVAL_MS).unref();
  app.listen(PORT, () => console.log(`emergency listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start };
