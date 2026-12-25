// Interne Dienst-Endpunkte vor der App-Sperre (Kundenstamm, Console, Bericht, Rückkanäle)
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const express = require("express");
const ASSISTANT_CATALOG = require("../lib/assistant-catalog");
const rmmReconcile = require("../lib/rmm-reconcile");
const assetsRoutes = require("../assets-routes");
const centralCustomers = require("../central-customers");
const { auditSources } = require("../lib/audit-source");

module.exports = function register(app, deps) {
  const { SERVICE_READY, CUSTOMERS_URL, DOMAIN, createAuditExport, expiringCredentialRows,
    expiringLicenseRows, logAudit, serviceAuth } = deps;
  // Erst weiter unten in server.js angelegt: beim Aufruf über deps auflösen.
  const briefPermissionSet = (...args) => deps.briefPermissionSet(...args);
  const buildItDokuPdfBuffer = (...args) => deps.buildItDokuPdfBuffer(...args);
  const buildRackPdfBuffer = (...args) => deps.buildRackPdfBuffer(...args);
  const consoleMayViewAgents = (...args) => deps.consoleMayViewAgents(...args);
  const consolePermissionSet = (...args) => deps.consolePermissionSet(...args);
  const globalSearch = (...args) => deps.globalSearch(...args);
  // Kundenkreis des auf dem Dienstpfad genannten Benutzers (routes/search.js callerScope, P6); null =
  // kein Benutzer genannt → ungefiltert (Verantwortung bei der aufrufenden Route).
  const callerScope = (req, trusted) => deps.callerScope(req, { trusted });
  const briefScope = (req) => deps.callerScope(req, {
    trusted: ["tickets"], user: String((req.query && req.query.user) || ""), uid: String((req.query && req.query.uid) || ""),
  });

  // Ansprechpartner aus dem Kundenstamm für buildEmergencyFacts (Notfallplan-Übernahme, K2,
  // 2026-09-24 Live-Test-Befund): dieselbe interne Route, mit der auch der Kundenstamm-Abgleich und
  // die Kundenakte selbst ihre Kontakte holen (customers/server.js, GET /api/internal/customers/:id/
  // contacts). Reines Lesen, 3 s Zeitlimit — schlägt der Aufruf fehl (Kundenstamm down, Zeitlimit,
  // kein Secret), liefert diese Funktion eine leere Liste statt zu werfen: central-customers.js'
  // buildEmergencyFacts darf davon nie die übrigen Fakten (Geräte/Netz/Backup/M365) mit abbrechen.
  async function fetchCentralContacts(centralId) {
    if (!SERVICE_READY || !centralId) return [];
    try {
      const res = await serviceAuth.serviceFetch("customers", `${CUSTOMERS_URL.replace(/\/+$/, "")}/api/internal/customers/${encodeURIComponent(centralId)}/contacts`, {
        iss: "doku",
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
      getPool: () => deps.pool,
      domain: DOMAIN,
      expiringAssets: assetsRoutes.expiringAssets,
      expiringLicenses: expiringLicenseRows,
      expiringCredentials: expiringCredentialRows,
      // Kachel Doku-Reifegrad (Uebersicht-Runde 2026-09-22). toolsApi entsteht erst weiter unten
      // (toolsRoutes.register) - die Pfeilfunktion wird aber erst beim Request ausgewertet.
      completenessScore: (customerId) => deps.toolsApi.completenessScore(customerId),
      fetchCentralContacts,
      // Kachel „RMM-Abdeckung" (Inventar-Abgleich, Paket P6). Erst beim Request ausgewertet (pool, TDZ).
      rmmCoverage: (customerId) => rmmReconcile.coverageForCustomer(deps.pool, customerId),
      // Kachel „Gesundheitsscore" und Feld `health` (Paket D1). Erst beim Request ausgewertet (pool, TDZ).
      healthScore: (customerId, url) => require("../lib/health-score-store").summaryTile(deps.pool, customerId, { url }),
      // Kachel „Grundschutz" und Feld `grundschutz` (Paket G2). Erst beim Request ausgewertet (pool, TDZ).
      grundschutz: (customerId, url) => require("../lib/compliance-store").summaryTile(deps.pool, customerId, { url }),
      // Kabel, Dosen und Patchfelder für die App Etiketten. Erst beim Request ausgewertet (rack-routes.js wird später registriert, TDZ).
      patchData: (...args) => deps.rackPatchData(...args),
      // Kundenkreis (P6): mit X-Console-Actor ist ein fremder Kunde unbekannt (404).
      scopeFor: callerScope,
    })
  );

  // --- Export-Paket der Kundenakte (Paket P13 on-offboarding) ------------------------------------
  // Dieselben PDFs wie „Alles exportieren" (IT-Doku + Schränke), IMMER ohne Passwörter, nur für den
  // Kundenstamm (lib/customer-export-internal.js). VOR der App-Sperre, Geheimnis wie die Cockpit-
  // Routen. Die PDF-Helfer stehen weiter unten — die Pfeilfunktionen werden erst beim Request
  // ausgewertet (TDZ, wie getPool).
  app.get(
    "/api/internal/export",
    require("../lib/customer-export-internal").customerExportHandler({
      getPool: () => deps.pool,
      version: require("../package.json").version,
      buildItDokuPdf: (req, customerId, customerName) => buildItDokuPdfBuffer(req, customerId, customerName),
      getRackFullData: (rackId) => deps.getRackFullData(rackId),
      buildRackPdf: (data, customerName) => buildRackPdfBuffer(data, customerName),
      logAudit: (...args) => logAudit(...args),
    })
  );

  // --- Ops-Console: Fan-out-Endpunkte (Vertrag 2.2, 2026-09-22) -----------------------------------
  // Dasselbe Muster wie der Cockpit-Router darüber: der Kundenstamm ruft mit Dienst-Token an,
  // und alles, was nicht passt, bekommt 404. Muss ebenfalls
  // VOR der App-eigenen Internal-Auth-Sperre stehen. `search` reicht genau die Funktion herein, die
  // auch GET /api/search bedient (Sicherheitsbericht 3.3: keine zweite Suchimplementierung) —
  // die Redaktion (keine Zugangsdaten, keine Hardware-Kennungen) passiert in central-customers.js.
  app.use(
    "/api/internal",
    centralCustomers.internalConsoleRouter({
      getPool: () => deps.pool,
      domain: DOMAIN,
      // Dieselbe Suche wie GET /api/search, mit dem Kundenkreis des Aufrufers (scope vom Router, P6).
      search: async (q, req, scope) => globalSearch(q, { includeAgents: await consoleMayViewAgents(req), scope }),
      scopeFor: callerScope,
      expiringAssets: assetsRoutes.expiringAssets,
      expiringLicenses: expiringLicenseRows,
      expiringCredentials: expiringCredentialRows,
      // Garantieende der Geräte (Paket P17 fristen): Attention ab 30 Tagen vor Ablauf. Erst beim Request
      // ausgewertet (pool, TDZ).
      expiringWarranties: (days, customerId) => require("../lib/warranty").expiringWarranties(deps.pool, { days, customerId }),
      // Prüfung der Schränke vor Ort (Migration 202612251800): Attention ab 30 Tagen vor Fälligkeit, überfällig bleibt stehen.
      expiringRackChecks: (days, customerId) => require("../lib/rack-check-due").expiringRackChecks(deps.pool, { days, customerId }),
      // GET /api/internal/deadlines (Paket P17 fristen): dieselbe Zusammenstellung wie GET /api/ablauf,
      // nur aktive Kunden (Papierkorb und inaktive fallen weg, wie im Erinnerungstakt).
      collectAblauf: (opts) => assetsRoutes.collectAblaufItems(deps.pool, {
        ...opts,
        expiringLicenses: expiringLicenseRows,
        expiringCredentials: expiringCredentialRows,
        activeOnly: true,
      }),
      // „n Geräte ohne Agent" je Kunde (Inventar-Abgleich, Paket P6).
      rmmOrphanCounts: () => rmmReconcile.orphanCountsByCustomer(deps.pool),
      // Zentrales Protokoll (P12): settings holt audit_log ab (Feld-Allowlist lib/audit-source.js).
      auditExport: createAuditExport({ app: "doku", sources: auditSources(() => deps.pool) }),
      // „Kunde unter 60: n Geräte kritisch" (Gesundheitsscore, Paket D1).
      healthAttention: (opts) => require("../lib/health-score-store").attentionItems(deps.pool, opts),
      // „n Geräte mit verbotener Software" (Grundschutz, Paket G2).
      grundschutzAttention: (opts) => require("../lib/compliance-store").attentionItems(deps.pool, opts),
      // „Dauerwartung prüfen“: Einzelfenster über 7 Tage (Wartung-Delta, Paket G1).
      maintenanceAttention: (opts) => require("../lib/maintenance").attentionItems(deps.pool, opts),
      // „n Skripte unsigniert – Automatik ausgesetzt“ / „n unsignierte Befehle in 24 h“ (Paket H2).
      signatureAttention: (opts) => require("../lib/signing").attentionItems(deps.pool, opts),
    })
  );

  // „Verknüpft" (Paket objektref, 2026-10-01): Verknüpfungen einer Objektreferenz für den Chip
  // (lib/related.js). Dasselbe Geheimnis und dieselbe Stelle wie die Console-Endpunkte darüber (VOR
  // der Sperre, sonst 404). Rechte des Aufrufers: consolePermissionSet() — ohne tool-doku leer,
  // Alarme/Agent nur mit rmm.view, Zugangsdaten nur als Zahl und nur mit doku.secrets.
  app.use(
    "/api/internal/related",
    require("../lib/related").relatedRouter({ getPool: () => deps.pool, domain: DOMAIN, permissionsOf: (req) => consolePermissionSet(req), scopeOf: (req) => callerScope(req, ["customers"]) })
  );
  // Gerätekarte der Ticketakte (Paket rmm-im-ticket, D4): GET /api/internal/devices/:key/brief. Absender
  // nur tickets (Dienst-Token), VOR der Sperre wie die Endpunkte
  // darüber. Der Nutzer des Tickets kommt als ?user= und X-Console-Groups; die Rechtemenge rechnet
  // briefPermissionSet() — ohne Aufrufer oder tool-doku antwortet die Route `{}` (lib/device-brief.js).
  app.use(
    "/api/internal/devices",
    require("../lib/device-brief").briefRouter({ getPool: () => deps.pool, permissionsOf: (req) => briefPermissionSet(req), scopeOf: briefScope })
  );
  // Aktionskatalog für den Assistenten (Paket P5): Übergabe-Ziele dieser App. Gleiches Geheimnis und
  // gleiche Stelle wie die Fan-out-Endpunkte darüber (vor der App-Sperre), sonst 404.
  app.get("/api/internal/assistant-catalog", (req, res) => {
    if (!centralCustomers.secretMatches(req, ["customers"])) return res.status(404).end();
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
    require("../lib/customer-report").monthlyReportRouter({
      getPool: () => deps.pool,
      // Absender nur der Service Desk (Kanten-Tabelle, Paket service-auth).
      secretMatches: (req) => centralCustomers.secretMatches(req, ["tickets"]),
      findLocalId: centralCustomers.findLocalId,
      buildReport: (db, customerId, month, opts) => require("../rmm/rmm-monthly-report-routes").buildMonthlyReport(db, customerId, month, opts),
      coverageFor: (customerId) => rmmReconcile.coverageForCustomer(deps.pool, customerId),
    })
  );

  // Rückkanal tickets → doku (Re-Audit R1, N9): Alarm-Ticket gelöst/geschlossen → passende Alarme
  // auflösen. Nur Dienst-Token von tickets (lib/alert-tickets.js), daher VOR der
  // App-eigenen Sperre; ohne Token 404.
  app.use(
    "/api/internal/rmm/alert-ticket-closed",
    require("../lib/alert-tickets").ticketClosedRouter({ express, getPool: () => deps.pool, logAudit: (...args) => logAudit(...args) })
  );

  // Gerätezustand für die RMM-Automationsregeln in tickets (2026-09-29, lib/rmm-status-internal.js).
  // Dieselbe Prüfung wie der Rückkanal oben (Dienst-Token von tickets), daher ebenfalls VOR der Sperre.
  app.use(
    "/api/internal/rmm/devices",
    require("../lib/rmm-status-internal").rmmStatusRouter({ express, getPool: () => deps.pool })
  );

  // Gerätesicht im Kundenportal (lib/portal-devices.js): nur Dienst-Token von portal UND der von customers
  // signierte Kontext mit Abschnitt „devices“ (PORTAL_CONTEXT_SECRET) — daher VOR der Sperre; jede andere Form 404.
  app.use("/api/internal/portal", require("../lib/portal-devices").portalDevicesRouter({ express, getPool: () => deps.pool }));

  // Öffentliche API, RMM-Teil (Paket api-rmm, lib/rmm-api.js): tickets ruft hier im Namen des
  // Schlüssel-Besitzers. Nur Dienst-Token von tickets (kein Übergang über ein altes Geheimnis), daher
  // VOR der Sperre. Lesen über dieselben Bausteine wie die Oberfläche; jede Handlung geht über die Route
  // der Oberfläche (Aufruf der eigenen App über 127.0.0.1 mit dem Besitzer, Marke RMM_API_NONCE) —
  // alles erst beim Request aufgelöst (TDZ: INTERNAL_SECRET, jobEngine stehen weiter unten).
};
