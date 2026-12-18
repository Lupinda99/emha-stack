require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// status.emha.app — internal + external monitoring for the whole stack and its customers'
// endpoints. See lib/ for the actual logic; this file is routes + wiring only.
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "status" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb } = require("./lib/db");
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const { start: startScheduler, evaluateMonitor, acquire, release, inMaintenanceWithParents, monitorUrl: schedulerMonitorUrl } = require("./lib/scheduler");
const ticketAlerts = require("./lib/ticket-alerts");
const { normalizeTicketMode, ticketModeFromLegacy } = require("@emha/stack-core/customer-automation");
const { runCheck, snapshotDns, DRIFT_TYPES, DEFAULT_DRIFT_TYPES } = require("./lib/checkers");
const { MONITOR_KINDS, KIND_INTERVALS, intervalBoundsFor, intervalErrorFor, validateKindConfig, pickKnownConfigKeys, dropCredentialsOnNewOrigin } = require("./lib/kinds");
const { runInternalCheck, INTERNAL_NAMES } = require("./lib/internal-checks");
const { summarizeMonitor, summarizeMonitors, dailySeries, windowAvailability } = require("./lib/availability");
const { loadActiveWindows, windowIsActive, isValidTimeZone, DEFAULT_TZ } = require("./lib/maintenance");
const { fmtDateTime, fmtDate } = require("./lib/time");
const { isBlockedIp, isBlockedHostname, resolveGuardedTarget, BlockedTargetError } = require("./lib/ssrf");
const net = require("net");
const { recordBeat } = require("./lib/heartbeat");
const { sendToChannel, emailAvailable, startCentralStatusPolling, mailRoute } = require("./lib/alerts");
const centralChannels = require("./lib/central-channels");
const { exposedMessage } = require("./lib/errors");
const { renderSlaPdf } = require("./lib/sla");
const monthlyReport = require("./lib/monthly-report");
const { diskUsage } = require("./lib/disk");
const { rateLimiter } = require("./lib/ratelimit");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("@emha/stack-core/customers-sync");
const { visibleCustomerSql, isCustomerVisible, inactiveCustomerIds, filterVisibleRows } = require("./lib/customer-visibility");
const { collectAlerts, groupAlerts, toAttentionItems } = require("./lib/attention");
const { deadlineItems } = require("./lib/deadlines");
const { validateDependsOn } = require("./lib/dependencies");
const { search: searchStatus } = require("./lib/search");
const OBJECT_REF = require("@emha/stack-core/object-ref");
const RELATED = require("./lib/related");
const { sameOriginGuard } = require("@emha/stack-core/sameOrigin");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const { createPortalRouter } = require("./lib/portal-routes");
const { createScope, SYSTEM } = require("@emha/stack-core/stack-scope");
const { windowVisible } = require("./lib/scope-helpers");
const EXPORT_KIT = require("@emha/stack-core/customer-export-kit");
const { buildStatusExport } = require("./lib/customer-export");

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für PDFs/Druckansichten (lib/stack-branding.js, Kopie von settings/client/).
const { createBranding, drawLogos } = require("@emha/stack-core/stack-branding");
const { headerUtf8, appLock, sendNotFoundPage } = require("@emha/stack-core/http");
const { monitorDisplayName } = require("./lib/display-name");
const branding = createBranding({ app: "status" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://status.${DOMAIN}`;

// Nur ein nackter Hostname (Buchstaben, Ziffern, Punkt, Bindestrich) — die lookup-Watchlist
// speichert Hosts ohne Schema und Port. Ob das Ziel erlaubt ist, prüft der Checker beim Lauf.
function isPlainHost(host) {
  return host.length > 0 && host.length <= 253 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host);
}

// Ein Ping-Ziel aus der Geräteakte: private/LAN-Adressen und intern-only Namen lassen sich vom
// status-Server aus nicht anpingen (der Checker blockiert sie ohnehin, lib/checkers.js) — der
// Monitor stünde dauerhaft auf „gestört". Ablehnend VOR dem Anlegen, mit klarer Meldung.
// Liefert null (öffentlich erreichbar) oder die Meldung.
const PRIVATE_TARGET_MESSAGE =
  "Private oder nur intern erreichbare Adresse — status prüft aus dem Internet und kann dieses Gerät nicht anpingen. LAN-Geräte bitte über den RMM-Agenten überwachen.";
async function privateTargetError(host, resolve = resolveGuardedTarget) {
  const bare = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) return isBlockedIp(bare) ? PRIVATE_TARGET_MESSAGE : null;
  if (isBlockedHostname(bare.toLowerCase())) return PRIVATE_TARGET_MESSAGE;
  try {
    await resolve(bare);
    return null;
  } catch (err) {
    if (err instanceof BlockedTargetError) return PRIVATE_TARGET_MESSAGE;
    return `Ziel „${bare}“ ist öffentlich nicht auflösbar. LAN-Geräte bitte über den RMM-Agenten überwachen.`;
  }
}

function createApp() {
  const app = express();
  // Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).
  app.use(require("@emha/stack-core/http").apiPathGuard());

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

  // Jede :id in dieser Datei ist ein INTEGER-Primaerschluessel (monitors, customers, maintenance,
  // manual_incidents, alert_channels, alert_rules, public_pages). Alles andere wird vor dem Handler
  // mit 400 abgewiesen, statt als Text in "WHERE id = ?" zu landen. Token-Routen (/h/:token,
  // /p/:token, /api/public/:token) heissen bewusst anders und sind nicht betroffen.
  app.param("id", (req, res, next, value) => {
    if (!/^[1-9][0-9]{0,15}$/.test(String(value))) return res.status(400).json({ error: "Ungültige ID" });
    next();
  });
  const db = getDb();

  // "ok", bei betroffenem Kundenkreis (settings lange weg, kein Dienstschlüssel) mit Zusatz — bleibt 200.
  app.get("/healthz", (req, res) => res.status(200).send(require("@emha/stack-core/stack-perms").healthLine()));
  app.get("/readyz", (req, res) => res.status(200).send("ok"));

  // --- Zentraler Kundenstamm (Cockpit-Endpunkt) ------------------------------------------------
  // Eigene Auth: NUR Dienst-Token (nicht das App-eigene INTERNAL_SECRET weiter unten)
  // — deshalb vor der allgemeinen Internal-Auth-Sperre registriert, sonst käme der Kundenstamm nie
  // durch, weil er dieses Geheimnis nicht kennt. Ohne Dienst-Schlüssel in der Umgebung
  // oder mit unbekannter central_id: 404, nie 403 — die Route soll nicht verraten, ob es sie gibt.
  const SERVICE_READY = serviceAuth.canCall("customers");
  // Seit Paket service-auth: Dienst-Token, dessen Absender in `allow` steht (ohne allow: jede App
  // aus SERVICE_PUBKEYS).
  function consoleSecretOk(req, allow) {
    return serviceAuth.authenticateService(req, { app: "status", allow }).ok;
  }
  // Fehlersemantik einheitlich (Vertrag 2.2): falsches/fehlendes Geheimnis und unbekannter Kunde
  // sind beide 404 — die Routen verraten weder ihre Existenz noch den Kundenbestand.
  function requireConsoleSecret(req, res, next) {
    if (!consoleSecretOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    next();
  }
  // Dasselbe mit erlaubten Absendern je Route (Kanten-Tabelle, Inventar 2026-10-01).
  const consoleFrom = (...allow) => (req, res, next) => (consoleSecretOk(req, allow) ? next() : res.status(404).json({ error: "Nicht gefunden" }));

  // Kundenkreis (Spec 2026-12-07 „Rechte je Kunde", 4.2/4.5). Der Riegel für die Oberfläche hängt
  // weiter unten nach der Rechte-Prüfung; hier angelegt, weil die Dienstpfade forUser() brauchen.
  const scopes = createScope({
    app: "status",
    isAdmin: (req) => authUser(req).isAdmin,
    username: (req) => authUser(req).username,
    localCustomers: async (centrals) =>
      db.prepare(`SELECT id, central_id FROM customers WHERE central_id IN (${centrals.map(() => "?").join(",")})`).all(...centrals),
    notFound: (req, res) => res.status(404).json({ error: "Nicht gefunden" }),
  });
  // Dienstpfade der Console (4.5): MIT genanntem Benutzer (X-Console-Actor, dazu -Groups und -Uid vom
  // Kundenstamm) gilt dessen Kundenkreis wie bei einer Browser-Anfrage. OHNE Benutzer: SYSTEM, also
  // ungefiltert — verantwortlich ist dann die aufrufende Route der anderen App (in ihrem Riegel).
  // Fehler beim Rechnen im Modus on: geworfen → 500, nie offen.
  function consoleScope(req) {
    const actor = headerUtf8(req, "X-Console-Actor");
    if (!actor) return Promise.resolve(SYSTEM);
    const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
    return scopes.forUser(actor, groups, headerUtf8(req, "X-Console-Uid") || undefined);
  }

  // Kunde aus einer zentralen uuid für die internen Übernahme-Routen. Ohne Angabe oder ohne lokalen
  // Treffer: null (Monitor ohne Kunde, wie bisher). Ein Kunde im Papierkorb wird abgelehnt statt
  // still angenommen. `undefined` heißt: Antwort ist schon geschrieben.
  function centralCustomer(raw, res) {
    const centralId = String(raw || "").trim();
    if (!centralId) return null;
    const row = db.prepare("SELECT id, active FROM customers WHERE central_id = ?").get(centralId);
    if (!row) return null;
    if (!row.active) {
      res.status(409).json({ error: "Kunde im Papierkorb" });
      return undefined;
    }
    return row;
  }
  function findSameTarget(kind, target, customer) {
    return db.prepare("SELECT id, name FROM monitors WHERE kind = ? AND lower(target) = ? AND customer_id IS ?").get(kind, target, customer ? customer.id : null) || null;
  }
  // Nur für Tests: ein Resolver ohne Netz (app.locals.resolveTarget = async () => "203.0.113.5").
  app.locals.resolveTarget = undefined;

  // Übernahme aus der lookup-Watchlist (Ausbau-Playbook 2026-09-24, Paket F): ein Watchlist-Eintrag
  // wird zum dauerhaften Monitor. lookup prüft vorher, dass der Nutzer Admin ist (wie POST
  // /api/monitors hier). Doppelt anlegen gibt es nicht: gleiche Art + gleiches Ziel liefert den
  // vorhandenen Monitor zurück. Der Kunde kommt als zentrale uuid; ohne lokalen Treffer bleibt der
  // Monitor ohne Kunde statt die Übernahme abzulehnen.
  // Tiefe-Paket lookup-go-tiefe (L-1): auch Blacklist, Mail-Konfiguration und DNS-Änderungen aus den
  // Ergebnisreitern von lookup; `createTicket` übernimmt „Ticket bei Befund“ des Watchlist-Eintrags.
  // Blacklist darf auch eine IPv4-Adresse sein (DNSBL fragt ohnehin nach der IP).
  const FROM_LOOKUP_KINDS = {
    ssl: { kind: "tls", label: "Zertifikat" },
    domain: { kind: "domain", label: "Domain-Ablauf" },
    blacklist: { kind: "blacklist", label: "Blacklist" },
    emailsec: { kind: "emailsec", label: "Mail-Konfiguration" },
    dns: { kind: "dnsdrift", label: "DNS-Änderungen" },
  };
  // Nur für Tests: DNS-Basis ohne Netz (app.locals.snapshotDns = async () => ({ A: ["203.0.113.5"] })).
  app.locals.snapshotDns = undefined;
  app.post("/api/internal/monitors/from-lookup", consoleFrom("lookup", "customers", "doku"), express.json({ limit: "8kb" }), async (req, res) => {
    const body = req.body || {};
    const spec = Object.prototype.hasOwnProperty.call(FROM_LOOKUP_KINDS, body.type) ? FROM_LOOKUP_KINDS[body.type] : null;
    if (!spec) return res.status(400).json({ error: "Unbekannter Typ" });
    const { kind } = spec;
    const host = String(body.host || "").trim().toLowerCase();
    const ipAllowed = kind === "blacklist" && net.isIPv4(host);
    if (!ipAllowed && !isPlainHost(host)) return res.status(400).json({ error: "Ungültiger Host" });
    // Domain-Ablauf, Mail-Konfiguration und DNS-Änderungen brauchen einen Namen, keine Adresse.
    if (net.isIP(host) && ["domain", "emailsec", "dnsdrift"].includes(kind)) return res.status(400).json({ error: "Hier ist ein Domainname nötig, keine IP-Adresse" });
    if (body.createTicket !== undefined && typeof body.createTicket !== "boolean") return res.status(400).json({ error: "createTicket muss ja oder nein sein" });
    let customer = centralCustomer(body.customerCentralId, res);
    if (customer === undefined) return;
    // Kunden-Starter (doku): ein gesetzter, aber noch unbekannter Kunde (Sync-Verzug) legt keinen
    // Monitor ohne Kunden an, sondern wird einmal nachgezogen, danach 409. Für lookup bleibt es beim
    // bisherigen Verhalten (Monitor ohne Kunde).
    if (customer === null && String(body.customerCentralId || "").trim() && serviceAuth.authenticateService(req, { app: "status", allow: ["doku"] }).ok) {
      if (sync) await sync.pull().catch((err) => console.warn("status: Pull für interne Monitoranlage fehlgeschlagen:", err.message));
      customer = centralCustomer(body.customerCentralId, res);
      if (customer === undefined) return;
      if (customer === null) return res.status(409).json({ error: "kunde_unbekannt" });
    }
    // Dubletten je Kunde, nicht kundenübergreifend: dieselbe Domain bei zwei Kunden sind zwei
    // Monitore, sonst zeigte die Verknüpfung auf den Monitor des falschen Kunden.
    // Vorhandener Monitor: „Ticket bei Befund“ aus lookup nicht still verlieren — ist es gesetzt und
    // steht der Monitor auf „Kundenvorgabe“, wird er auf „immer“ gestellt (nie zurück, und ein
    // ausdrückliches „nie“ in status bleibt), und eine schon offene Störung wird sofort gemeldet,
    // wie beim Umstellen in status selbst (P7: Dreistufe statt an/aus).
    const adoptExisting = async (found) => {
      let ticketEnabled = false;
      if (body.createTicket === true) {
        const upd = db.prepare("UPDATE monitors SET ticket_mode = 'always', updated_at = ? WHERE id = ? AND ticket_mode = 'inherit'").run(Date.now(), found.id);
        if (upd.changes) {
          ticketEnabled = true;
          await reportOpenOutage(found.id).catch((err) => console.error("ticket on enable failed", found.id, err));
        }
      }
      return res.json({ monitor: found, existing: true, ticketEnabled });
    };
    const existing = findSameTarget(kind, host, customer);
    if (existing) return adoptExisting(existing);
    const config = {};
    if (kind === "dnsdrift") {
      // Wie beim Anlegen in status selbst: die Basis erfasst der Server, nie der Aufrufer.
      config.types = sanitizeDriftTypes(undefined);
      try {
        config.baseline = await (app.locals.snapshotDns || snapshotDns)(host, config.types);
        config.baselineAt = Date.now();
      } catch (snapshotErr) {
        return res.status(400).json({ error: snapshotErr.message });
      }
      const emptyErr = emptySnapshotError(host, config.types, config.baseline);
      if (emptyErr) return res.status(400).json({ error: emptyErr });
      // Zwischen dem await und hier kann ein paralleler Aufruf denselben Monitor angelegt haben.
      const raced = findSameTarget(kind, host, customer);
      if (raced) return adoptExisting(raced);
    }
    const name = `${spec.label} ${host}`;
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, ticket_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 2, 1, 0, 0, ?, ?, ?)`
      )
      .run(kind, name, customer ? customer.id : null, host, JSON.stringify(config), intervalBoundsFor(kind).default, ticketModeFromLegacy(body.createTicket === true), now, now);
    db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
    res.status(201).json({ monitor: { id: info.lastInsertRowid, name }, existing: false });
  });

  // Geräteakte (doku, Paket T 2026-09-24): „In status überwachen" im Mehr-Menü eines Geräts legt
  // einen Ping-Monitor auf die IP an — analog zu …/from-lookup direkt darüber (gleiches Muster:
  // gleiche Art + gleiches Ziel liefert den vorhandenen Monitor zurück statt eines zweiten).
  // `host` ist hier bewusst eine IP ODER ein Hostname (Ping-Monitore prüfen beides), anders als
  // …/from-lookup, das nur Hostnamen für TLS/Domain-Prüfungen kennt — deshalb keine isPlainHost-
  // Prüfung hier, nur "nicht leer, nicht zu lang".
  app.post("/api/internal/monitors/from-device", consoleFrom("doku"), express.json({ limit: "8kb" }), async (req, res) => {
    const body = req.body || {};
    const host = String(body.host || "").trim();
    if (!host || host.length > 253 || /\s/.test(host)) return res.status(400).json({ error: "Ungültiges Ziel" });
    const deviceName = String(body.deviceName || "").trim().slice(0, 200);
    const customer = centralCustomer(body.customerCentralId, res);
    if (customer === undefined) return;
    // Dubletten je Kunde: 192.168.1.1 bei Kunde A und bei Kunde B sind zwei verschiedene Geräte.
    const existing = findSameTarget("ping", host.toLowerCase(), customer);
    if (existing) return res.json({ monitor: existing, existing: true });
    const privateErr = await privateTargetError(host, app.locals.resolveTarget);
    if (privateErr) return res.status(422).json({ error: privateErr, code: "private-target" });
    const name = `Ping ${deviceName || host}`;
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
         VALUES ('ping', ?, ?, ?, '{}', ?, 2, 1, 0, 0, ?, ?)`
      )
      .run(name, customer ? customer.id : null, host, intervalBoundsFor("ping").default, now, now);
    db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
    res.status(201).json({ monitor: { id: info.lastInsertRowid, name }, existing: false });
  });

  // Geräteakte (doku, Paket T 2026-09-24): Monitore, deren Ziel die IP oder der Hostname eines
  // Geräts ist — für die Karte "Überwachung" dort. EIN Sammelaufruf für alle Ziele eines Geräts
  // (IP und/oder Hostname), statt eines Aufrufs je Ziel: die Geräteliste eines Kunden braucht
  // dieselbe Abfrage je Zeile, und ein Aufruf je Zeile wäre bei 50 Geräten 50 Rundreisen für eine
  // einzige Tabelle. Höchstens 200 Ziele je Aufruf (Paket T2, 2026-09-24: die Geräteliste selbst —
  // auch kundenübergreifend — ruft hiermit alle Ziele einer Seite in EINEM Aufruf ab, nicht mehr
  // nur ein einzelnes Gerät; ein einzelnes Gerät braucht weiter nur IP/ein bis zwei Hostnamen).
  // `target` wird kleingeschrieben verglichen: die Watchlist speichert Hosts ohne Schema/Port
  // bereits klein (isPlainHost oben verlangt es), eine IP ist ohnehin case-unabhängig.
  // Kundenkreis (Review Welle 4): doku nennt den Aufrufer; dessen Kreis filtert die Treffer, sonst
  // verriete ein gängiges Ziel (private IP, geratene Domain) Namen und Zustand fremder Monitore.
  // Ohne Aufrufer (Hintergrund) und für Unbeschränkte unverändert.
  app.get("/api/internal/monitors/by-target", consoleFrom("doku"), async (req, res) => {
    const targets = String(req.query.targets || "")
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 200);
    if (targets.length === 0) return res.json({ items: [] });
    const placeholders = targets.map(() => "?").join(",");
    const inScope = (await consoleScope(req)).sql("m.customer_id");
    const rows = db
      .prepare(
        `SELECT m.id, m.name, m.kind, m.target, COALESCE(s.state, 'unknown') AS state
           FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id
          WHERE lower(m.target) IN (${placeholders})${inScope === "TRUE" ? "" : ` AND ${inScope}`}
          ORDER BY m.name`
      )
      .all(...targets);
    res.json({
      items: rows.map((r) => ({
        id: r.id, name: r.name, kind: r.kind, target: r.target, state: r.state,
        url: `${PUBLIC_BASE_URL}/#/monitors?monitor=${r.id}`,
      })),
    });
  });

  // Abgleich mit lookup (L-9, Tiefe-Audit T1): lookup fragt für seine nach status übernommenen
  // Watchlist-Einträge, ob die Monitore noch bestehen und aktiv sind. Fehlt eine Kennung in der
  // Antwort, ist der Monitor gelöscht — lookup prüft dann wieder selbst. Höchstens 200 Kennungen.
  app.get("/api/internal/monitors/states", consoleFrom("doku", "lookup"), (req, res) => {
    const ids = [...new Set(String(req.query.ids || "")
      .split(",")
      .map((t) => Number(t.trim()))
      .filter((n) => Number.isInteger(n) && n > 0))]
      .slice(0, 200);
    if (ids.length === 0) return res.json({ items: [] });
    const rows = db
      .prepare(`SELECT id, name, active FROM monitors WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`)
      .all(...ids);
    res.json({ items: rows.map((r) => ({ id: r.id, name: r.name, active: r.active === 1 })) });
  });

  // Der Fan-out der Operations Console. Ohne Kundenfilter — die Console filtert selbst (2.2).
  // `X-Console-Actor`/`X-Console-Groups` werden hier bewusst nicht ausgewertet: status zeigt
  // jedem angemeldeten Nutzer dieselbe Monitorlage, eine Sichtbarkeitsregel je Nutzer gibt es
  // in dieser App nicht (anders als in know). Kunden im Papierkorb bleiben überall ausgeblendet.
  // Ereignis-Rückgrat (2026-10-01): Zustand der eigenen Outbox und „Erneut zustellen" für die
  // Karte „Ereignisse" in settings (Aufruf über customers) — dieselbe Prüfung wie der Fan-out.
  const outboxRoutes = require("./lib/events").outboxHandlers(db);
  app.get("/api/internal/events/outbox-status", consoleFrom("customers"), (req, res) => {
    if (!outboxRoutes) return res.status(404).json({ error: "Nicht gefunden" });
    outboxRoutes.status(req, res);
  });
  app.post("/api/internal/events/outbox-retry", consoleFrom("customers"), (req, res) => {
    if (!outboxRoutes) return res.status(404).json({ error: "Nicht gefunden" });
    outboxRoutes.retry(req, res);
  });

  // Zentrales Protokoll (P12): settings holt die Handlungen aus alert_log ab — dieselbe Prüfung wie
  // /attention, dazu die Aufrufer-Allowlist (nur settings) in lib/audit-export.js.
  app.get("/api/internal/audit-export", createAuditExport({ app: "status", auth: consoleSecretOk, sources: auditSources(db) }));

  app.get("/api/internal/attention", consoleFrom("customers"), async (req, res) => {
    const alerts = collectAlerts(db, { now: Date.now(), baseUrl: PUBLIC_BASE_URL, scope: await consoleScope(req) });
    res.json({ items: toAttentionItems(alerts) });
  });

  // Aktionskatalog für den Assistenten (Paket P5): Übergabe-Ziele dieser App, gleicher Schutz.
  app.get("/api/internal/assistant-catalog", consoleFrom("customers"), (req, res) => {
    res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS });
  });

  // Fristen (Paket P17 fristen): Domain-Ablauf und Zertifikat-Resttage je Monitor mit Kunde in der
  // Normalform {kind, title, due, daysLeft, url, severity} — Quelle ist die letzte Messung, kein
  // Netzaufruf. Ohne `customer` über alle Kunden (Dashboard-Kachel), `days` 1–365 (Vorgabe 90).
  app.get("/api/internal/deadlines", consoleFrom("customers"), async (req, res) => {
    const rawCustomer = String(req.query.customer || "").trim();
    if (rawCustomer && !/^[0-9a-f-]{8,64}$/i.test(rawCustomer)) return res.status(400).json({ error: "Ungültiger Kunde" });
    const rawDays = req.query.days === undefined ? "90" : String(req.query.days);
    const days = /^\d{1,3}$/.test(rawDays) ? Number(rawDays) : NaN;
    if (!(days >= 1 && days <= 365)) return res.status(400).json({ error: "days muss zwischen 1 und 365 liegen" });
    const scope = await consoleScope(req);
    res.json({ items: deadlineItems(db, { customerCentralId: rawCustomer || null, days, baseUrl: PUBLIC_BASE_URL, scope }), days, customer: rawCustomer || null });
  });

  app.get("/api/internal/search", consoleFrom("customers"), async (req, res) => {
    res.json(searchStatus(db, req.query.q, req.query.limit, { baseUrl: PUBLIC_BASE_URL, scope: await consoleScope(req) }));
  });

  // „Verknüpft" (Paket objektref, 2026-10-01): Monitore eines Kunden mit Zustand als Wort
  // (lib/related.js). Abfrage als eigener, ablehnender Schritt (400); ohne Aufrufer leer — status
  // kennt keine feinere Sichtbarkeit, aber der Fan-out fragt immer mit X-Console-Actor.
  app.get("/api/internal/related", consoleFrom("customers"), async (req, res) => {
    const query = OBJECT_REF.parseRelatedQuery(req.query);
    if (!query.ok) return res.status(400).json({ error: query.error });
    if (!req.header("X-Console-Actor")) return res.json({ groups: [] });
    res.json({ groups: RELATED.relatedGroups(db, query, { baseUrl: PUBLIC_BASE_URL, scope: await consoleScope(req) }) });
  });

  // Kundenakte (Cockpit des Kundenstamms, mit X-Console-Actor): ein Kunde außerhalb des Kreises des
  // genannten Benutzers ist dieselbe 404 wie ein unbekannter; ohne Benutzer ungefiltert.
  app.get("/api/internal/customers/:centralId/summary", consoleFrom("customers"), async (req, res) => {
    const customer = db.prepare("SELECT id, central_id, name FROM customers WHERE central_id = ?").get(req.params.centralId);
    const scope = await consoleScope(req);
    if (!customer || !scope.has(customer.id)) return res.status(404).json({ error: "Nicht gefunden" });
    const monitorCount = db.prepare("SELECT COUNT(*) AS n FROM monitors WHERE customer_id = ? AND active = 1").get(customer.id).n;
    const openIncidents = db.prepare("SELECT COUNT(*) AS n FROM manual_incidents WHERE customer_id = ? AND status != 'resolved'").get(customer.id).n;
    // Deep-Links tragen ab jetzt die zentrale uuid, nicht die lokale Zahl (Vertrag 1, Punkt 4).
    const deepLink = `${PUBLIC_BASE_URL}/#/monitors?customer=${encodeURIComponent(customer.central_id)}`;
    const items = [{ kind: "count", label: "Überwachte Dienste", value: monitorCount, url: deepLink }];

    // Je aktivem Alarm eine eigene Kachel statt einer nackten Zahl „Gestört: 3" — das Cockpit
    // soll sagen, WAS gestört ist (Wunsch aus dem UX-Konzept, Abschnitt 7).
    // `customerId` engt schon die SQL-Abfragen ein. Vorher las diese Route bei jedem Aufruf der
    // Kundenakte den gesamten Monitorbestand des Stacks und filterte danach in JavaScript
    // (docs/plans/2026-09-22-review1-fachlogik.md, Befund 15).
    const alerts = collectAlerts(db, { now: Date.now(), baseUrl: PUBLIC_BASE_URL, customerId: customer.id, scope });
    for (const alert of alerts) {
      items.push({
        kind: alert.objectType === "backup" ? "backup" : "alarm",
        label: alert.label,
        value: alert.problem,
        url: alert.url,
        severity: alert.severity,
        meta: { since: alert.since ? new Date(alert.since).toISOString() : null },
      });
    }

    // Backup/Heartbeat immer als eigene Kachel, auch wenn er gerade läuft: „wann kam das letzte
    // Signal" ist die Frage, die man im Cockpit stellt, nicht „gibt es einen Alarm".
    const heartbeats = db
      .prepare(
        `SELECT m.id, m.name, s.state, s.last_detail, h.last_beat_at
           FROM monitors m
           LEFT JOIN monitor_state s ON s.monitor_id = m.id
           LEFT JOIN heartbeat_state h ON h.monitor_id = m.id
          WHERE m.customer_id = ? AND m.kind = 'heartbeat' AND m.active = 1`
      )
      .all(customer.id);
    for (const hb of heartbeats) {
      if (alerts.some((a) => a.monitorId === hb.id)) continue; // schon als Alarm oben drin
      items.push({
        kind: "backup",
        label: hb.name,
        value: hb.last_beat_at ? `letztes Signal ${fmtDateTime(hb.last_beat_at)}` : "noch kein Signal",
        url: `${PUBLIC_BASE_URL}/#/monitors?monitor=${hb.id}&customer=${encodeURIComponent(customer.central_id)}`,
        severity: hb.state === "down" ? "critical" : undefined,
      });
    }

    items.push({ kind: "count", label: "Offene Störungsmeldungen", value: openIncidents, url: deepLink });
    // Der Token der öffentlichen Statusseite ist bewusst teilbar (der Kunde bekommt genau diesen
    // Link) und status ist ein Modul, das jeder Angemeldete sehen darf — hier wird also nichts
    // umgangen. Trotzdem ist es ein bearer-artiger Wert in einer Fan-out-Antwort
    // (docs/plans/2026-09-22-review1-sicherheit.md, A14): wer diese Kachel einmal in einen
    // weniger geschützten Kontext kopiert, verteilt den Link mit. Nicht für harmlos halten.
    const publicPage = db.prepare("SELECT token FROM public_pages WHERE customer_id = ? AND revoked_at IS NULL LIMIT 1").get(customer.id);
    if (publicPage) items.push({ kind: "count", label: "Öffentliche Statusseite", value: "aktiv", url: `${PUBLIC_BASE_URL}/p/${publicPage.token}` });
    res.json({ items });
  });

  // Kundenbericht (P10 monatsbericht): Verfügbarkeit und Störungen eines Kunden für einen Kalendermonat
  // (Europe/Berlin). Aufrufer ist der Service Desk (tickets), Geheimnis wie die übrigen Fan-out-Routen;
  // unbekannter Kunde, Kunde im Papierkorb und fehlendes Geheimnis sind gleichermaßen 404 (Vertrag 2.2).
  // Ein ungültiger oder zukünftiger Monat ist 400 — das Geheimnis ist da schon geprüft.
  app.get("/api/internal/report/monthly", consoleFrom("tickets"), (req, res) => {
    const centralId = String(req.query.customer || "").trim();
    const customer = centralId ? db.prepare("SELECT id, central_id, name, active FROM customers WHERE central_id = ?").get(centralId) : null;
    if (!customer || !customer.active) return res.status(404).json({ error: "Nicht gefunden" });
    const month = String(req.query.month || "");
    if (!monthlyReport.parseMonthKey(month)) return res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein." });
    if (monthlyReport.isFutureMonth(month)) return res.status(400).json({ error: "Monat liegt in der Zukunft." });
    res.json(monthlyReport.buildMonthlyAvailability(db, customer, month));
  });

  // Export-Paket der Kundenakte (Paket P13 on-offboarding): Monitore + 90 Tage Verlauf eines
  // Kunden (lib/customer-export.js). Geheimnis wie oben (404), dann nur der Kundenstamm, 3/h je Kunde.
  const exportCustomer = EXPORT_KIT.exportHandler({
    app: "status",
    version: require("./package.json").version,
    build: async (centralId, envelope) => buildStatusExport(db, centralId, envelope),
  });
  app.get("/api/internal/export", consoleFrom("customers"), (req, res) => exportCustomer(req, res));

  // P9 portal-eins: Statusseite im Kundenportal -- eigene Sperre (Dienst-Token von portal + signierter
  // Kontext mit Abschnitt „status“), deshalb VOR der App-Sperre; immer 404 bei falschem Aufrufer.
  app.use("/api/internal/portal", createPortalRouter({ db }));

  // App-Sperre (Caddy → status): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use(appLock(INTERNAL_SECRET));
  app.set("trust proxy", true);
  // /h/<token> ist ein Heartbeat-Empfänger für fremde Systeme (cron, Uptime-Tools, auch ein
  // fetch() aus einer Kundenseite): dort gibt es keine Sitzung zu schützen, der Token ist das Recht.
  const originGuard = sameOriginGuard();
  app.use((req, res, next) => (req.path.startsWith("/h/") ? next() : originGuard(req, res, next)));
  app.use(express.json({ limit: "256kb" }));
  // Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
  // allen Routen; fail-closed: ohne Auskunft von settings (nach Cache) 503 statt Standardrechten.
  app.use(perms.middleware(PERM_RULES));
  // Kundenkreis (Spec 2026-12-07 „Rechte je Kunde", 4.2): Riegel nach der Rechte-Prüfung. Jede Route
  // ist in lib/scope-map.js eingeordnet, nicht eingeordnete /api/-Routen sind für beschränkte Konten
  // zu. Unbeschränkte, Superuser und SCOPE_ENFORCE=off (Vorgabe) berührt er nicht. Fremde ID: dieselbe
  // 404 wie bei einer unbekannten ID.
  // (scopes ist oben vor den internen Routen angelegt; die Dienstpfade brauchen forUser.)
  app.use(scopes.guard(require("./lib/scope-map")(db)));
  // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
  app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

  function authUser(req) {
    const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
    // `username` gehört mit in die Antwort von /api/me: die Oberfläche muss „gehört mir" gegen
    // denselben Schlüssel prüfen, den die Attention Queue benutzt — nicht gegen den Anzeigenamen.
    return {
      username: headerUtf8(req, "X-Authentik-Username"),
      name: headerUtf8(req, "X-Authentik-Name"),
      email: headerUtf8(req, "X-Authentik-Email"),
      isAdmin: groups.includes("admins"),
    };
  }
  // Admin ODER das passende Recht aus der Regeltabelle (lib/permissions.js hat es vor allen Routen
  // geprüft und in req.permGranted vermerkt). Routen ohne Tabellenregel bleiben Admins vorbehalten.
  function requireAdmin(req, res, next) {
    if (!authUser(req).isAdmin && !req.permGranted) return res.status(403).json({ error: "Nur für Administratoren" });
    next();
  }

  branding.mountRoutes(app);
  app.get("/api/me", async (req, res, next) => {
    try {
      // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
      res.json({ ...authUser(req), ...(await perms.summary(req)) });
    } catch (err) {
      next(err);
    }
  });

  // Profil für das Assistent-Widget (Vertrag 2.4). status hat KEIN Assistent-Backend: es gibt
  // kein `/api/assistant/interpret`, und `OPTIONS` darauf wird bewusst nicht beantwortet — das
  // Widget blendet seinen Knopf dann aus (shared/assistant-widget.js prüft `Allow: POST`).
  // Das Profil steht trotzdem hier, damit die Console die Beispiele kennt, sobald ein Backend
  // dazukommt.
  app.get("/api/assistant/profile", (req, res) => {
    res.json({
      title: "Monitoring-Assistent",
      intro: "Fragen zur aktuellen Lage: welche Alarme zusammengehören, wen sie betreffen und was als Nächstes zu tun ist.",
      placeholder: "Was ist gerade gestört?",
      examples: [
        "Gruppiere die aktuellen Alarme nach Ursache",
        "Was ist die wahrscheinliche Ursache für <Monitor>?",
        "Welche Kunden sind von <Host> betroffen?",
        "Erstelle einen Ticketentwurf für den Backup-Ausfall",
      ],
      capabilities: [
        { key: "alerts.list", label: "Aktuelle Alarme lesen", risk: "read" },
        { key: "alerts.group", label: "Alarme nach Ursache gruppieren", risk: "read" },
        { key: "customers.affected", label: "Betroffene Kunden ermitteln", risk: "read" },
        { key: "ticket.draft", label: "Ticketentwurf vorschlagen (nur Vorschlag, kein Anlegen)", risk: "read" },
      ],
    });
  });

  // Dieselben Alarme wie der Fan-out, nur reicher und für die eigene Oberfläche: die Übersicht
  // braucht Quittierung, Wartungsfenster, letzte erfolgreiche Prüfung und die Gruppierung.
  app.get("/api/attention", (req, res) => {
    const now = Date.now();
    const alerts = collectAlerts(db, { now, baseUrl: PUBLIC_BASE_URL, scope: req.scope });
    res.json({ groups: groupAlerts(alerts), generatedAt: now });
  });

  // --- Monitors ------------------------------------------------------------------------------
  function monitorRow(row) {
    return {
      id: row.id,
      kind: row.kind,
      name: monitorDisplayName(row.kind, row.name),
      customerId: row.customer_id,
      target: row.target,
      config: JSON.parse(row.config || "{}"),
      intervalSeconds: row.interval_seconds,
      retriesBeforeDown: row.retries_before_down,
      active: !!row.active,
      locked: !!row.locked,
      sortOrder: row.sort_order,
      owner: row.owner || null,
      ownerName: row.owner_name || row.owner || null,
      escalatedAt: row.escalated_at ?? null,
      escalatedTo: row.escalated_to || null,
      ticketRef: row.ticket_ref || null,
      ticketUrl: row.ticket_url || null,
      // Paket P7: Dreistufe „Ticket bei Störung" (inherit = Kundenvorgabe, always, never).
      ticketMode: normalizeTicketMode(row.ticket_mode) || "inherit",
      dependsOnId: row.depends_on_id ?? null,
      // P9 portal-eins: „Im Kundenportal zeigen“ und der Anzeigename dort.
      portalVisible: !!row.portal_visible,
      portalName: row.portal_name || null,
    };
  }
  // `dependsOnId` allein sagt der Oberfläche nicht, WIE der Eltern-Monitor heißt — für eine
  // einzelne Zeile lohnt keine JOIN-Abfrage, hier reicht ein kleiner Nachschlag je Aufruf.
  function monitorCustomerId(id) {
    const row = db.prepare("SELECT customer_id FROM monitors WHERE id = ?").get(id);
    return row ? row.customer_id : null;
  }
  // Monitor aus dem Rumpf (Eltern-Monitor, Wartungsfenster): muss im Kundenkreis liegen. Unbekannt und
  // fremd sind für beschränkte Konten dieselbe 404; leer heißt „keiner“ und braucht nichts.
  function requireMonitorRef(req, raw) {
    if (raw == null || raw === "") return;
    const id = Number(raw);
    req.scope.require(Number.isInteger(id) && id > 0 ? monitorCustomerId(id) : null);
  }
  function dependsOnName(id) {
    if (id == null) return null;
    const row = db.prepare("SELECT name FROM monitors WHERE id = ?").get(id);
    return row ? row.name : null;
  }
  function stateRow(row) {
    if (!row) return { state: "unknown", lastCheckAt: null, lastOkAt: null, lastUp: null, lastLatencyMs: null, lastDetail: null, lastMeta: null };
    return {
      state: row.state,
      lastCheckAt: row.last_check_at,
      lastOkAt: row.last_ok_at ?? null,
      lastUp: row.last_up == null ? null : !!row.last_up,
      lastLatencyMs: row.last_latency_ms,
      lastDetail: row.last_detail,
      lastMeta: row.last_meta ? JSON.parse(row.last_meta) : null,
    };
  }

  // Never expose a heartbeat token or webhook secret through the listing endpoint — only the
  // detail endpoint (still admin-gated) does, and only there for the masked+eye+copy UI to reveal.
  // `dropBaseline` ist keine Geheimhaltung, sondern Nutzlast: die DNS-Basis eines dnsdrift-Monitors
  // sind je Typ alle Records — in der Liste aller Monitore summiert sich das, in der Detailansicht
  // (genau ein Monitor) ist es gewollt.
  function redactConfig(kind, config, { dropBaseline = false } = {}) {
    const out = { ...config };
    if (kind === "heartbeat" && out.heartbeatToken) out.heartbeatToken = null;
    if (out.basicAuthPass) out.basicAuthPass = null;
    if (dropBaseline) delete out.baseline;
    return out;
  }

  // Nur bekannte Typen, ohne Dubletten, sonst die Standardauswahl. Der Client darf die Liste
  // bestimmen, aber nichts erfinden.
  function sanitizeDriftTypes(types) {
    const list = Array.isArray(types) ? types.map((t) => String(t).trim().toUpperCase()).filter((t) => DRIFT_TYPES.includes(t)) : [];
    const unique = [...new Set(list)];
    const chosen = unique.length ? unique : DEFAULT_DRIFT_TYPES;
    return DRIFT_TYPES.filter((t) => chosen.includes(t));
  }

  // `snapshotDns` wertet ENOTFOUND/ENODATA bewusst als leere Menge — ein gelöschter MX-Eintrag ist
  // eine Änderung, kein Fehler. Beim Erfassen einer Basis heißt „in allen Typen leer" aber, dass das
  // Ziel gar nicht existiert: ohne diese Prüfung ließ sich `does-not-exist.invalid` mit 201 und der
  // Basis {A:[],MX:[],…} anlegen, und der Monitor stand danach dauerhaft auf „unverändert".
  function emptySnapshotError(target, types, snapshot) {
    const hasAny = types.some((type) => Array.isArray(snapshot[type]) && snapshot[type].length > 0);
    return hasAny ? null : `Keine DNS-Einträge für ${target} gefunden — Ziel prüfen`;
  }

  // Zentraler Helfer statt verstreuter Bedingungen (siehe docs/superpowers/plans/
  // 2026-09-21-kundenstamm-papierkorb-app-auftrag.md): jede Route, die einen Monitor per :id lädt,
  // geht hier durch — 404 "Nicht gefunden" bei unbekannter ID, 404 "Kunde im Papierkorb" bei einem
  // Monitor, dessen Kunde inzwischen inaktiv ist (ununterscheidbar von "existiert nicht" nach
  // außen wäre zwar denkbar, aber die eigene Meldung hilft der Oberfläche, es richtig zu erklären).
  // Ablehnender Schritt für jede `customerId` aus einem Formular (Monitor, Wartungsfenster,
  // Störungsmeldung, Statusseite): leer heißt „ohne Kunde", eine unbekannte ID ist 400 statt eines
  // FK-Fehlers (500), ein Kunde im Papierkorb wird nicht angenommen. Rückgabe: Zahl, null oder
  // undefined (Antwort ist geschrieben).
  function checkedCustomerId(value, res) {
    if (value == null || value === "") return null;
    const id = Number(value);
    const row = Number.isInteger(id) && id > 0 ? db.prepare("SELECT id, active FROM customers WHERE id = ?").get(id) : null;
    if (!row) {
      res.status(400).json({ error: "Unbekannter Kunde" });
      return undefined;
    }
    if (!row.active) {
      res.status(400).json({ error: "Kunde im Papierkorb" });
      return undefined;
    }
    return row.id;
  }
  // Dasselbe für eine optionale Monitor-ID (Wartungsfenster, Alarmregeln).
  function checkedMonitorId(value, res) {
    if (value == null || value === "") return null;
    const id = Number(value);
    const row = Number.isInteger(id) && id > 0 ? db.prepare("SELECT id, customer_id FROM monitors WHERE id = ?").get(id) : null;
    if (!row || !isCustomerVisible(db, row.customer_id)) {
      res.status(400).json({ error: "Unbekannter Monitor" });
      return undefined;
    }
    return row.id;
  }

  function findVisibleMonitor(req, res) {
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(req.params.id);
    if (!row) {
      res.status(404).json({ error: "Nicht gefunden" });
      return null;
    }
    if (!isCustomerVisible(db, row.customer_id)) {
      res.status(404).json({ error: "Kunde im Papierkorb" });
      return null;
    }
    return row;
  }

  // Liste mit Filtern in SQL und optionaler Seitenbildung (`limit`/`offset`, dazu `q` für Name
  // oder Ziel). Ohne `limit` kommen wie bisher alle Monitore — Auswahlfelder brauchen die ganze
  // Liste; `summary=0` spart dort die Verfügbarkeit. Zustand und Verfügbarkeit werden gesammelt
  // mit je einer Abfrage geholt, nicht acht Abfragen je Monitor (Audit A6, N+1).
  app.get("/api/monitors", (req, res) => {
    const where = [visibleCustomerSql("m.customer_id", req.scope)];
    const args = [];
    if (req.query.kind) { where.push("m.kind = ?"); args.push(String(req.query.kind)); }
    if (req.query.locked != null) where.push(req.query.locked === "true" ? "m.locked = 1" : "m.locked = 0");
    if (req.query.customerId) { where.push("m.customer_id = ?"); args.push(Number(req.query.customerId)); }
    const q = String(req.query.q || "").trim().toLowerCase().slice(0, 200);
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(lower(m.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(m.target, '')) LIKE ? ESCAPE '\\')");
      args.push(like, like);
    }
    const whereSql = where.join(" AND ");
    const total = db.prepare(`SELECT COUNT(*) AS n FROM monitors m WHERE ${whereSql}`).get(...args).n;
    const limit = req.query.limit != null ? Math.min(Math.max(Number(req.query.limit) || 50, 1), 500) : null;
    const offset = limit != null ? Math.max(Number(req.query.offset) || 0, 0) : 0;
    const rows = db
      .prepare(`SELECT m.* FROM monitors m WHERE ${whereSql} ORDER BY m.locked DESC, m.sort_order ASC, m.id ASC${limit != null ? " LIMIT ? OFFSET ?" : ""}`)
      .all(...args, ...(limit != null ? [limit, offset] : []));
    const ids = rows.map((r) => r.id);
    const stateById = new Map();
    if (ids.length) {
      for (const st of db.prepare(`SELECT * FROM monitor_state WHERE monitor_id IN (${ids.map(() => "?").join(",")})`).all(...ids)) stateById.set(st.monitor_id, st);
    }
    const withSummary = req.query.summary !== "0";
    const availability = withSummary ? summarizeMonitors(db, ids) : new Map();
    // Einmal je Aufruf statt einmal je Zeile mit einer Abhängigkeit nachschlagen.
    // Nur Monitore im Kundenkreis: der Name eines Eltern-Monitors außerhalb verrät sonst einen fremden Monitor.
    const nameById = new Map(db.prepare(`SELECT id, name FROM monitors WHERE ${req.scope.sql("customer_id")}`).all().map((r) => [r.id, r.name]));
    const out = rows.map((r) => {
      const m = monitorRow(r);
      m.config = redactConfig(m.kind, m.config, { dropBaseline: true });
      m.dependsOnName = m.dependsOnId != null ? nameById.get(m.dependsOnId) || null : null;
      if (!req.scope.all && m.dependsOnId != null && !nameById.has(m.dependsOnId)) m.dependsOnId = null;
      m.state = stateRow(stateById.get(r.id));
      m.availability = withSummary ? availability.get(r.id) : null;
      return m;
    });
    res.json({ monitors: out, total, limit, offset });
  });

  app.get("/api/monitors/:id", (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    const m = monitorRow(row);
    if (!authUser(req).isAdmin) m.config = redactConfig(m.kind, m.config);
    m.dependsOnName = dependsOnName(m.dependsOnId);
    // Eltern-Monitor außerhalb des Kundenkreises: weder ID noch Name.
    if (!req.scope.all && m.dependsOnId != null && !req.scope.has(monitorCustomerId(m.dependsOnId))) {
      m.dependsOnId = null;
      m.dependsOnName = null;
    }
    m.state = stateRow(db.prepare("SELECT * FROM monitor_state WHERE monitor_id = ?").get(row.id));
    m.availability = summarizeMonitor(db, row.id);
    m.recentChecks = db.prepare("SELECT ts, up, latency_ms as latencyMs FROM checks_raw WHERE monitor_id = ? ORDER BY ts DESC LIMIT 100").all(row.id).reverse();
    m.incidents = db.prepare("SELECT id, started_at as startedAt, resolved_at as resolvedAt, cause FROM incidents WHERE monitor_id = ? ORDER BY started_at DESC LIMIT 20").all(row.id);
    res.json(m);
  });

  // Welche Arten es gibt und welches Intervall je Art erlaubt ist, steht in lib/kinds.js — die
  // Oberfläche holt dieselben Zahlen über /api/kinds, damit Formular und Validierung nie auseinander
  // laufen. Reine Konstanten, deshalb ohne Auth-Gate (die Internal-Auth-Middleware greift ohnehin).
  app.get("/api/kinds", (req, res) => {
    res.json({ kinds: MONITOR_KINDS, intervals: KIND_INTERVALS });
  });

  function validateMonitorInput(body, existingKind) {
    const kind = existingKind || body.kind;
    if (!MONITOR_KINDS.includes(kind)) return "Unbekannter Monitor-Typ";
    const name = String(body.name || "").trim();
    if (!name) return "Name erforderlich";
    if (kind !== "heartbeat") {
      const target = String(body.target || "").trim();
      if (!target) return "Ziel erforderlich";
    }
    const interval = Number(body.intervalSeconds);
    const bounds = intervalBoundsFor(kind);
    if (kind !== "heartbeat" && (!Number.isFinite(interval) || interval < bounds.min || interval > bounds.max)) {
      return intervalErrorFor(kind);
    }
    return null;
  }

  // „Ticket bei Störung" (Paket P7): ticketMode inherit|always|never. Der alte Wahrheitswert
  // createTicket (lookup, ältere Oberflächen) gilt weiter: an → always, aus → inherit. Fehlt beides,
  // gilt `fallback`. Ablehnender Schritt vor dem Speichern.
  function validateTicketMode(body, fallback) {
    if (body.ticketMode !== undefined) {
      const mode = normalizeTicketMode(body.ticketMode);
      if (!mode || typeof body.ticketMode !== "string") return { error: "ticketMode muss inherit, always oder never sein" };
      return { value: mode };
    }
    if (body.createTicket !== undefined) {
      if (typeof body.createTicket !== "boolean") return { error: "createTicket muss ein Wahrheitswert sein" };
      return { value: ticketModeFromLegacy(body.createTicket) };
    }
    return { value: fallback };
  }

  // Kundenschalter „Automatische Vorgänge" für die Auswahl im Monitor-Editor („Kundenvorgabe
  // (derzeit an/aus)"). customerId ist die lokale Kennung; ohne Kunden gibt es keine Vorgabe.
  app.get("/api/automation", async (req, res) => {
    const raw = req.query.customerId;
    if (raw == null || raw === "") return res.json({ customerId: null, autoTickets: null, source: "none" });
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Ungültiger Kunde" });
    const row = db.prepare("SELECT id, central_id FROM customers WHERE id = ?").get(id);
    if (!row) return res.status(404).json({ error: "Unbekannter Kunde" });
    if (!row.central_id) return res.json({ customerId: id, autoTickets: null, source: "none" });
    const sw = await ticketAlerts.getAutomation().get(row.central_id);
    res.json({ customerId: id, autoTickets: sw.autoTickets !== false, source: sw.source });
  });

  // P9 portal-eins: „Im Kundenportal zeigen“ + Anzeigename, ablehnend vor dem Persistieren. Fehlt
  // ein Feld (z. B. „Pausieren“), gilt der bisherige Wert. Sichtbar nur MIT Kunde (ohne Kunde
  // erschiene er ohnehin in keinem Portal). Ohne eigenen Namen wird beim Einschalten der Monitorname
  // übernommen -- so steht im Editor ausdrücklich, was der Kunde liest (nie das Ziel).
  const PORTAL_NAME_MAX = 120;
  function validatePortalFields(body, { visible: prevVisible = false, name: prevName = null } = {}, customerId) {
    let visible = prevVisible;
    if (body.portalVisible !== undefined) {
      if (typeof body.portalVisible !== "boolean") return { error: "portalVisible muss ein Wahrheitswert sein" };
      visible = body.portalVisible;
    }
    let name = prevName;
    if (body.portalName !== undefined) {
      if (body.portalName !== null && typeof body.portalName !== "string") return { error: "Ungültiger Name im Kundenportal" };
      const v = String(body.portalName || "").trim();
      if (v.length > PORTAL_NAME_MAX) return { error: `Der Name im Kundenportal darf höchstens ${PORTAL_NAME_MAX} Zeichen lang sein` };
      if (/[\u0000-\u001f\u007f]/.test(v)) return { error: "Der Name im Kundenportal enthält ungültige Zeichen" };
      name = v || null;
    }
    if (visible && customerId == null) return { error: "Im Kundenportal erscheint ein Monitor nur mit zugeordnetem Kunden" };
    if (visible && !name) name = String(body.name || "").trim().slice(0, PORTAL_NAME_MAX) || null;
    return { value: { visible, name } };
  }

  app.post("/api/monitors", requireAdmin, async (req, res) => {
    req.scope.require(req.body.customerId);
    requireMonitorRef(req, req.body.dependsOnId);
    const err = validateMonitorInput(req.body);
    if (err) return res.status(400).json({ error: err });
    // Ablehnender Schritt vor dem Persistieren: kein Selbstbezug, kein Ringschluss, Tiefe begrenzt
    // (lib/dependencies.js). Ein neuer Monitor hat noch keine ID — ein Ringschluss ist unmöglich,
    // die Prüfung bleibt trotzdem hier, damit POST und PUT genau denselben Weg nehmen.
    const dependsOnCheck = validateDependsOn(db, null, req.body.dependsOnId);
    if (dependsOnCheck.error) return res.status(400).json({ error: dependsOnCheck.error });
    const ticketModeCheck = validateTicketMode(req.body, "inherit");
    if (ticketModeCheck.error) return res.status(400).json({ error: ticketModeCheck.error });
    const customerId = checkedCustomerId(req.body.customerId, res);
    if (customerId === undefined) return;
    const portalCheck = validatePortalFields(req.body, {}, customerId);
    if (portalCheck.error) return res.status(400).json({ error: portalCheck.error });
    const now = Date.now();
    const kind = req.body.kind;
    // Ablehnender Schritt vor dem Persistieren: erst prüfen, dann auf die bekannten Schlüssel der
    // Art eindampfen. Erst danach ergänzt der Server sein eigenes Material (Basis, Heartbeat-Token).
    const configErr = validateKindConfig(kind, req.body.config);
    if (configErr) return res.status(400).json({ error: configErr });
    const config = pickKnownConfigKeys(kind, req.body.config || {});
    if (kind === "dnsdrift") {
      // Die Basis wird ausschließlich hier erfasst, nie vom Client übernommen — sonst könnte jemand
      // eine Basis setzen, die nie existiert hat, und der Monitor bestätigt sich selbst.
      delete config.baseline;
      delete config.baselineAt;
      config.types = sanitizeDriftTypes(config.types);
      const driftTarget = String(req.body.target).trim();
      try {
        config.baseline = await snapshotDns(driftTarget, config.types);
        config.baselineAt = now;
      } catch (snapshotErr) {
        return res.status(400).json({ error: snapshotErr.message });
      }
      const emptyErr = emptySnapshotError(driftTarget, config.types, config.baseline);
      if (emptyErr) return res.status(400).json({ error: emptyErr });
    }
    if (kind === "heartbeat") {
      config.heartbeatToken = crypto.randomBytes(24).toString("hex");
      config.heartbeatIntervalSec = Math.min(Math.max(Number(config.heartbeatIntervalSec) || 3600, 60), 7 * 24 * 60 * 60);
      config.heartbeatGraceSec = Math.min(Math.max(Number(config.heartbeatGraceSec) || 300, 30), 24 * 60 * 60);
    }
    const info = db
      .prepare(
        `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, ticket_mode, portal_visible, portal_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?, ?, ?, ?, ?)`
      )
      .run(kind, String(req.body.name).trim(), customerId, kind === "heartbeat" ? null : String(req.body.target).trim(), JSON.stringify(config), Math.round(Number(req.body.intervalSeconds) || intervalBoundsFor(kind).default), Math.min(Math.max(Number(req.body.retriesBeforeDown) || 2, 1), 10), dependsOnCheck.value, ticketModeCheck.value, portalCheck.value.visible ? 1 : 0, portalCheck.value.name, now, now);
    db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put("/api/monitors/:id", requireAdmin, async (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    // Zielkunde (auch „ohne Kunde“) und ein neuer Eltern-Monitor müssen im Kundenkreis liegen.
    req.scope.require(req.body.customerId);
    if (req.body.dependsOnId !== undefined && req.body.dependsOnId !== row.depends_on_id) requireMonitorRef(req, req.body.dependsOnId);
    if (row.locked) return res.status(403).json({ error: "Fest eingerichteter Monitor kann nicht bearbeitet werden" });
    const err = validateMonitorInput(req.body, row.kind);
    if (err) return res.status(400).json({ error: err });
    // Wie bei `config` unten: ein PUT, das das Feld gar nicht mitschickt (z. B. „Pausieren“, das
    // nur `active` ändert), lässt die bestehende Abhängigkeit unangetastet statt sie stillschweigend
    // zu löschen. Ausdrücklich `null` löscht sie, eine ID setzt/ändert sie.
    const dependsOnInput = req.body.dependsOnId !== undefined ? req.body.dependsOnId : row.depends_on_id;
    const dependsOnCheck = validateDependsOn(db, row.id, dependsOnInput);
    if (dependsOnCheck.error) return res.status(400).json({ error: dependsOnCheck.error });
    // Wie dependsOnId: fehlt das Feld (z. B. „Pausieren"), bleibt die Stufe, wie sie ist.
    const previousMode = normalizeTicketMode(row.ticket_mode) || "inherit";
    const ticketModeCheck = validateTicketMode(req.body, previousMode);
    if (ticketModeCheck.error) return res.status(400).json({ error: ticketModeCheck.error });
    const customerId = checkedCustomerId(req.body.customerId, res);
    if (customerId === undefined) return;
    // Ein Monitor, dessen Kunde entfernt wird, verschwindet zugleich aus dem Portal (sonst stünde
    // „sichtbar“ ohne Kunde in der Datenbank); alles andere prüft validatePortalFields.
    const portalPrev = { visible: !!row.portal_visible && !(customerId == null && req.body.portalVisible === undefined), name: row.portal_name || null };
    const portalCheck = validatePortalFields(req.body, portalPrev, customerId);
    if (portalCheck.error) return res.status(400).json({ error: portalCheck.error });
    const existingConfig = JSON.parse(row.config || "{}");
    const configErr = validateKindConfig(row.kind, req.body.config);
    if (configErr) return res.status(400).json({ error: configErr });
    const config = pickKnownConfigKeys(row.kind, { ...existingConfig, ...(req.body.config || {}) });
    // Never let a client overwrite the heartbeat token via a normal edit — regenerate.js/route below is the only way.
    if (row.kind === "heartbeat") config.heartbeatToken = existingConfig.heartbeatToken;
    // Audit C20: wer nur das Recht „Monitore“ hat (kein Admin) und das Ziel auf einen anderen
    // Ursprung legt, ohne das Passwort neu einzugeben, verliert das gespeicherte Basic-Auth-Passwort.
    if (row.kind !== "heartbeat" && !authUser(req).isAdmin) {
      const kept = dropCredentialsOnNewOrigin(config, { oldTarget: row.target, newTarget: req.body.target, bodyConfig: req.body.config });
      if (kept !== config) delete config.basicAuthPass;
    }
    if (row.kind === "dnsdrift") {
      const newTarget = String(req.body.target || "").trim();
      const types = sanitizeDriftTypes(config.types);
      const oldTypes = sanitizeDriftTypes(existingConfig.types);
      config.types = types;
      // Basis wieder nur vom Server. Anderes Ziel oder andere Typen heißt: die alte Basis beschreibt
      // etwas anderes und würde beim nächsten Lauf eine Änderung vortäuschen.
      const needsNewBaseline = newTarget !== row.target || types.join(",") !== oldTypes.join(",") || !existingConfig.baseline;
      if (needsNewBaseline) {
        try {
          config.baseline = await snapshotDns(newTarget, types);
          config.baselineAt = Date.now();
        } catch (snapshotErr) {
          return res.status(400).json({ error: snapshotErr.message });
        }
        const emptyErr = emptySnapshotError(newTarget, types, config.baseline);
        if (emptyErr) return res.status(400).json({ error: emptyErr });
      } else {
        config.baseline = existingConfig.baseline;
        config.baselineAt = existingConfig.baselineAt;
      }
    }
    db.prepare(
      `UPDATE monitors SET name = ?, customer_id = ?, target = ?, config = ?, interval_seconds = ?, retries_before_down = ?, active = ?, depends_on_id = ?, ticket_mode = ?, portal_visible = ?, portal_name = ?, updated_at = ? WHERE id = ?`
    ).run(
      String(req.body.name).trim(),
      customerId,
      row.kind === "heartbeat" ? null : String(req.body.target).trim(),
      JSON.stringify(config),
      Math.round(Number(req.body.intervalSeconds) || row.interval_seconds),
      Math.min(Math.max(Number(req.body.retriesBeforeDown) || row.retries_before_down, 1), 10),
      req.body.active === false ? 0 : 1,
      dependsOnCheck.value,
      ticketModeCheck.value,
      portalCheck.value.visible ? 1 : 0,
      portalCheck.value.name,
      Date.now(),
      row.id
    );
    // Re-Audit R3 S-R1: „Ticket bei Störung“ auf einem GERADE gestörten Monitor umstellen meldet
    // sofort — sonst entstünde das Ticket erst beim nächsten Zustandswechsel (also nie für diesen
    // Ausfall). Nicht für eine noch ungelöste Folgestörung und nicht in Wartung. Ob die neue Stufe
    // ein Ticket will, entscheidet reportMonitor (P7); tickets entdoppelt eine Wiederholung.
    if (ticketModeCheck.value !== previousMode && ticketModeCheck.value !== "never" && req.body.active !== false) {
      await reportOpenOutage(row.id).catch((err) => console.error("ticket on enable failed", row.id, err));
    }
    res.json({ ok: true });
  });

  async function reportOpenOutage(monitorId) {
    const now = Date.now();
    const monitor = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId);
    const state = db.prepare("SELECT state, last_detail FROM monitor_state WHERE monitor_id = ?").get(monitorId);
    if (!monitor || !state || !["down", "flapping"].includes(state.state)) return;
    const incident = db
      .prepare("SELECT consequence_of_id, consequence_released_at FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL ORDER BY started_at DESC LIMIT 1")
      .get(monitorId);
    if (!incident) return;
    if (incident.consequence_of_id != null && incident.consequence_released_at == null) return;
    if (inMaintenanceWithParents(db, loadActiveWindows(db), monitor, now)) return;
    await ticketAlerts.reportMonitor(db, monitor, "firing", { detail: state.last_detail, now, url: schedulerMonitorUrl(monitor.id) });
  }

  app.delete("/api/monitors/:id", requireAdmin, (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    if (row.locked) return res.status(403).json({ error: "Fest eingerichteter Monitor kann nicht gelöscht werden" });
    // Ins Änderungslog, bevor die Zeile verschwindet — ohne Monitor-Bezug (monitor_id NULL), denn
    // ON DELETE CASCADE nähme den Eintrag sonst gleich mit. Name, Art und Ziel stehen im Text.
    const who = actor(req);
    db.transaction(() => {
      db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (NULL, NULL, 'deleted', ?, 1, ?)").run(
        Date.now(), `Monitor „${row.name}“ (#${row.id}, ${row.kind}${row.target ? ` ${row.target}` : ""}) gelöscht von ${who.name} (${who.username})`
      );
      db.prepare("DELETE FROM monitors WHERE id = ?").run(row.id);
    })();
    res.json({ ok: true });
  });

  app.post("/api/monitors/:id/test", requireAdmin, async (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    if (row.kind === "internal") return res.json(await runInternalCheck(row.target));
    if (row.kind === "heartbeat") return res.status(400).json({ error: "Heartbeat-Monitore lassen sich nicht aktiv testen" });
    const config = JSON.parse(row.config || "{}");
    res.json(await runCheck(row.kind, row.target, config));
  });

  // Belegt den Auswertungs-Slot des Monitors, notfalls nach Warten. Ein laufender dnsdrift-Check
  // darf bis 5 s je Record-Typ dauern und trägt noch die alte Basis im Speicher — schriebe die Route
  // in dieser Zeit, käme der Tick danach mit einem „geändert"-Ergebnis an und löste Vorfall und
  // GESTÖRT-Alarm aus, obwohl die Änderung gerade abgenickt wurde.
  //
  // `acquire` prüft und belegt in einem synchronen Schritt; erst dadurch gibt es zwischen „ist frei"
  // und „gehört mir" keinen Yield-Punkt mehr, an dem ein Arbeiter des Ticks dazwischenkommt.
  async function acquireMonitorSlot(monitorId, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (!acquire(monitorId)) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return true;
  }

  // „Neue Basis übernehmen": erfasst den DNS-Zustand von jetzt als neue Basis und prüft sofort nach,
  // damit Tabelle und Zustand nicht bis zum nächsten Scheduler-Tick eine Änderung anzeigen, die
  // gerade eben abgenickt wurde.
  app.post("/api/monitors/:id/rebaseline", requireAdmin, async (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    if (row.kind !== "dnsdrift") return res.status(400).json({ error: "Nur für DNS-Änderungs-Monitore" });
    const config = JSON.parse(row.config || "{}");
    const types = sanitizeDriftTypes(config.types);
    let baseline;
    try {
      baseline = await snapshotDns(row.target, types);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const emptyErr = emptySnapshotError(row.target, types, baseline);
    if (emptyErr) return res.status(400).json({ error: emptyErr });
    // Erst nach der (langsamen) Abfrage den Slot belegen und ihn über Schreiben UND Nachprüfen
    // halten — evaluateMonitor läuft deshalb mit `locked: true` und reserviert nicht noch einmal.
    if (!(await acquireMonitorSlot(row.id))) {
      return res.status(409).json({ error: "Prüfung läuft gerade, bitte erneut versuchen" });
    }
    try {
      const baselineAt = Date.now();
      config.types = types;
      config.baseline = baseline;
      config.baselineAt = baselineAt;
      db.prepare("UPDATE monitors SET config = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(config), baselineAt, row.id);
      const updated = db.prepare("SELECT * FROM monitors WHERE id = ?").get(row.id);
      await evaluateMonitor(db, updated, Date.now(), loadActiveWindows(db), { locked: true });
      res.json({ ok: true, baselineAt });
    } finally {
      release(row.id);
    }
  });

  app.post("/api/monitors/preview-test", requireAdmin, async (req, res) => {
    const { kind, target, config } = req.body || {};
    if (!MONITOR_KINDS.includes(kind) || kind === "heartbeat") return res.status(400).json({ error: "Ungültiger Typ" });
    // Auch der einmalige Testlauf spricht mit der Außenwelt — dieselbe Prüfung wie beim Speichern.
    const configErr = validateKindConfig(kind, config);
    if (configErr) return res.status(400).json({ error: configErr });
    // dnsdrift hat vor dem Speichern noch keine Basis — der Checker würde hier immer „Keine DNS-Basis
    // erfasst" melden. Stattdessen einmal abfragen und zeigen, was die Basis enthalten wird.
    if (kind === "dnsdrift" && !(config && config.baseline)) {
      const types = sanitizeDriftTypes(config && config.types);
      const driftTarget = String(target || "").trim();
      try {
        const current = await snapshotDns(driftTarget, types);
        // Dieselbe Prüfung wie beim Speichern, damit der Testlauf nicht „Basis: A 0, MX 0" als
        // Erfolg zeigt und das Speichern danach mit 400 antwortet.
        const emptyErr = emptySnapshotError(driftTarget, types, current);
        if (emptyErr) return res.json({ up: false, latencyMs: null, detail: emptyErr, meta: null });
        const summary = types.map((t) => `${t} ${(current[t] || []).length}`).join(", ");
        return res.json({ up: true, latencyMs: null, detail: `Basis wird beim Speichern erfasst: ${summary}`, meta: { current } });
      } catch (err) {
        return res.json({ up: false, latencyMs: null, detail: err.message, meta: null });
      }
    }
    res.json(await runCheck(kind, target, config || {}));
  });

  app.get("/api/monitors/:id/heartbeat-url", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT * FROM monitors WHERE id = ? AND kind = 'heartbeat'").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!isCustomerVisible(db, row.customer_id)) return res.status(404).json({ error: "Kunde im Papierkorb" });
    const config = JSON.parse(row.config || "{}");
    const base = `${PUBLIC_BASE_URL}/h/${config.heartbeatToken}`;
    res.json({
      url: base,
      snippets: {
        bash: `curl -fsS -m 10 "${base}" >/dev/null`,
        powershell: `Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "${base}" | Out-Null`,
        curl: `curl "${base}"`,
      },
    });
  });

  // --- Alarmbearbeitung: quittieren, zuweisen, eskalieren, Ticket verknüpfen -------------------
  // Jede dieser Aktionen landet im vorhandenen Änderungslog (`alert_log`, Reiter „Alarme"), damit
  // nachvollziehbar bleibt, wer eine Störung leise gestellt oder übernommen hat. `channel_id`
  // bleibt NULL — es ging kein Kanal raus, es war eine Bedienhandlung.
  function logAlertAction(monitorId, kind, detail) {
    db.prepare("INSERT INTO alert_log (monitor_id, channel_id, kind, ts, success, detail) VALUES (?, NULL, ?, ?, 1, ?)").run(monitorId, kind, Date.now(), detail);
  }
  // Zwei Werte, nicht einer: der Username ist der Schlüssel, gegen den die Attention Queue
  // „Meine Arbeit" filtert, der Anzeigename ist das, was ein Mensch liest. Wer nur den
  // Anzeigenamen speichert, liefert eine Ansicht, die im Betrieb immer leer bleibt
  // (docs/plans/2026-09-22-review1-fachlogik.md, Befund 2).
  function actor(req) {
    const username = headerUtf8(req, "X-Authentik-Username") || "";
    const name = authUser(req).name || "";
    return { username: username || name || "unbekannt", name: name || username || "unbekannt" };
  }
  // Freitext aus dem Formular: Länge begrenzen, leer heißt null. Ablehnender Schritt vor dem
  // Schreiben, nicht „so gut es geht" beim Lesen (Bauregel 16).
  function optionalText(value, max, field, res) {
    if (value == null || value === "") return null;
    const text = String(value).trim();
    if (!text) return null;
    if (text.length > max) {
      res.status(400).json({ error: `${field} darf höchstens ${max} Zeichen lang sein` });
      return undefined;
    }
    return text;
  }

  app.post("/api/monitors/:id/ack", requireAdmin, (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    const note = optionalText(req.body?.note, 500, "Notiz", res);
    if (note === undefined) return;
    const minutes = req.body?.untilMinutes == null ? null : Number(req.body.untilMinutes);
    // Ohne Frist („bis der Monitor sich erholt“) nur Admins — mit dem Recht status.quittieren
    // höchstens 7 Tage, damit kein Alarm dauerhaft still bleibt (Review Rechte-Katalog, M2).
    if (minutes == null && !authUser(req).isAdmin) {
      return res.status(400).json({ error: "Ohne Frist quittieren dürfen nur Administratoren — bitte eine Dauer bis 7 Tage wählen." });
    }
    if (minutes != null && (!Number.isFinite(minutes) || minutes <= 0 || minutes > 7 * 24 * 60)) {
      return res.status(400).json({ error: "Dauer muss zwischen 1 Minute und 7 Tagen liegen" });
    }
    const now = Date.now();
    const until = minutes == null ? null : now + minutes * 60000;
    const who = actor(req);
    db.prepare(
      `INSERT INTO alert_acks (monitor_id, acked_by, acked_by_name, acked_at, note, until) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(monitor_id) DO UPDATE SET acked_by = excluded.acked_by, acked_by_name = excluded.acked_by_name,
         acked_at = excluded.acked_at, note = excluded.note, until = excluded.until`
    ).run(row.id, who.username, who.name, now, note, until);
    logAlertAction(row.id, "ack", `quittiert von ${who.name} (${who.username})${until ? ` bis ${fmtDateTime(until)}` : ""}${note ? ` — ${note}` : ""}`);
    res.json({ ok: true, ackedBy: who.username, ackedByName: who.name, ackedAt: now, until });
  });

  app.post("/api/monitors/:id/unack", requireAdmin, (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    const info = db.prepare("DELETE FROM alert_acks WHERE monitor_id = ?").run(row.id);
    if (info.changes > 0) logAlertAction(row.id, "unack", `Quittierung aufgehoben von ${actor(req).name}`);
    res.json({ ok: true });
  });

  // Zuständigkeit. Gespeichert werden Username UND Anzeigename. „Übernehmen" schickt gar nichts
  // mit und meint damit den angemeldeten Nutzer — so kann die Oberfläche keinen Namen schicken,
  // der zu keinem Konto gehört. Ein ausdrückliches `owner: ""` hebt die Zuständigkeit auf.
  app.post("/api/monitors/:id/assign", requireAdmin, (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    const who = actor(req);
    let username;
    let displayName;
    if (req.body?.owner === undefined) {
      username = who.username;
      displayName = who.name;
    } else {
      const given = optionalText(req.body.owner, 120, "Zuständiger", res);
      if (given === undefined) return;
      // Der eigene Anzeigename wird auf den eigenen Username abgebildet; ein fremder Name bleibt
      // Freitext und steht dann in beiden Spalten (mehr weiß status über ihn nicht).
      username = given == null ? null : given === who.name ? who.username : given;
      displayName = given;
    }
    db.prepare("UPDATE monitors SET owner = ?, owner_name = ?, updated_at = ? WHERE id = ?").run(username, displayName, Date.now(), row.id);
    logAlertAction(row.id, "assign", displayName ? `${displayName} (${username}) ist zuständig (gesetzt von ${who.name})` : `Zuständigkeit aufgehoben von ${who.name}`);
    res.json({ ok: true, owner: username, ownerName: displayName });
  });

  app.post("/api/monitors/:id/escalate", requireAdmin, (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    const to = optionalText(req.body?.to, 120, "Eskalationsziel", res);
    if (to === undefined) return;
    if (!to) return res.status(400).json({ error: "An wen eskaliert wird, muss angegeben werden" });
    const now = Date.now();
    db.prepare("UPDATE monitors SET escalated_at = ?, escalated_to = ?, updated_at = ? WHERE id = ?").run(now, to, now, row.id);
    logAlertAction(row.id, "escalate", `eskaliert an ${to} von ${actor(req).name}`);
    res.json({ ok: true, escalatedAt: now, escalatedTo: to });
  });

  // Ticketbezug ist bewusst manuell: status legt kein Ticket an, es merkt sich nur die Nummer
  // bzw. die URL, die beim Anlegen in `tickets` herauskam.
  app.post("/api/monitors/:id/link-ticket", requireAdmin, (req, res) => {
    const row = findVisibleMonitor(req, res);
    if (!row) return;
    const ref = optionalText(req.body?.ticketRef, 200, "Ticketbezug", res);
    if (ref === undefined) return;
    // Von Hand gesetzt: der Link eines automatisch gemeldeten Tickets passt dann nicht mehr.
    db.prepare("UPDATE monitors SET ticket_ref = ?, ticket_url = NULL, updated_at = ? WHERE id = ?").run(ref, Date.now(), row.id);
    logAlertAction(row.id, "ticket", ref ? `Ticket verknüpft: ${ref} (${actor(req).name})` : `Ticketbezug entfernt von ${actor(req).name}`);
    res.json({ ok: true, ticketRef: ref });
  });

  // --- Customers ------------------------------------------------------------------------------
  // Cache aus dem zentralen Kundenstamm (docs/superpowers/specs/2026-09-21-kundenstamm-design.md).
  // Ohne Dienst-Schlüssel in der Umgebung bleibt `sync` null — die Routen fallen dann auf
  // das alte, rein lokale Verhalten zurück (Warnung im Log, App läuft wie bisher, Tests brauchen
  // keinen Kundenstamm).
  const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
  let sync = null;
  if (SERVICE_READY) {
    sync = createCustomerSync({
      app: "status",
      baseUrl: CUSTOMERS_URL,
      adapter: sqliteAdapter(db, {
        table: "customers",
        refs: [
          ["monitors", "customer_id"],
          ["maintenance_windows", "customer_id"],
          ["manual_incidents", "customer_id"],
          ["public_pages", "customer_id"],
        ],
      }),
      log: console,
    });
    // Nicht awaiten: der Prozessstart darf nicht auf ein Netzwerkgespräch warten. Übernahme + erster
    // Pull laufen im Hintergrund; Fehler werden von der Bibliothek selbst geloggt und geschluckt.
    sync.start();
  } else {
    console.warn("customers-sync (status): Dienst-Schlüssel SERVICE_KEY_STATUS fehlt — Sync aus, lokaler Kundenbestand bleibt maßgeblich.");
  }
  // Tests brauchen einen deterministischen Zeitpunkt für Adoption/Pull statt des Hintergrundlaufs
  // oben — deshalb über app.locals erreichbar (createApp().locals.sync), niemals über eine Route.
  app.locals.sync = sync;

  function customerRow(row) {
    return { id: row.id, name: row.name, centralId: row.central_id, number: row.number, active: !!row.active };
  }

  app.get("/api/customers", async (req, res) => {
    if (sync) await sync.ensureFresh();
    res.json({ customers: db.prepare(`SELECT * FROM customers WHERE ${req.scope.sql("id")} ORDER BY name ASC`).all().map(customerRow) });
  });

  app.post("/api/customers", requireAdmin, async (req, res) => {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name erforderlich" });
    if (sync) {
      try {
        const row = await sync.create({ name, actor: authUser(req).name });
        return res.status(201).json(customerRow(row));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
        throw err;
      }
    }
    try {
      const info = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run(name, Date.now());
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Kunde existiert bereits" });
      throw err;
    }
  });

  app.put("/api/customers/:id", requireAdmin, async (req, res) => {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name erforderlich" });
    if (sync) {
      try {
        const row = await sync.rename(Number(req.params.id), name, authUser(req).name);
        return res.json(customerRow(row));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        // Beschränkte erfahren nicht, welcher (womöglich fremde) Kunde den Namen schon trägt.
        if (err.status === 409) return res.status(409).json(req.scope && !req.scope.all ? { error: "Name ist bereits vergeben" } : { error: err.message, existing: err.existing });
        throw err;
      }
    }
    try {
      db.prepare("UPDATE customers SET name = ? WHERE id = ?").run(name, req.params.id);
      res.json({ ok: true });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Kunde existiert bereits" });
      throw err;
    }
  });

  // Zentral ist Löschen ein Soft-Delete (Monitore/Wartungsfenster/Störungen/Statusseiten bleiben
  // erhalten, der Kunde verschwindet nur aus den Auswahlfeldern) — nur ohne Kundenstamm bleibt es
  // beim alten harten DELETE (ON DELETE SET NULL auf den Fremdschlüsseln).
  app.delete("/api/customers/:id", requireAdmin, async (req, res) => {
    if (sync) {
      try {
        const row = await sync.remove(Number(req.params.id), authUser(req).name);
        return res.json(customerRow(row));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        throw err;
      }
    }
    db.prepare("DELETE FROM customers WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  // --- Heartbeat public ping -------------------------------------------------------------------
  const heartbeatLimiter = rateLimiter({ windowMs: 60000, max: 120 });
  app.all("/h/:token", heartbeatLimiter, (req, res) => {
    // Gleicher Codepfad wie bin/heartbeat.js (lib/heartbeat.js recordBeat). `?fail=1` meldet einen
    // gescheiterten Lauf: der Monitor ist sofort gestört, das nächste normale Signal setzt ihn zurück.
    const fail = ["1", "true"].includes(String(req.query.fail || "").toLowerCase());
    const beat = recordBeat(db, { token: req.params.token, message: req.query.msg, fail });
    if (!beat.ok) return res.status(404).type("text/plain").send("Unbekanntes Token");
    res.status(200).type("text/plain").send("OK");
  });

  // --- Maintenance windows ----------------------------------------------------------------------
  app.get("/api/maintenance", (req, res) => {
    let rows = db.prepare("SELECT * FROM maintenance_windows ORDER BY created_at DESC").all();
    // Ein Fenster hängt entweder direkt an einem Kunden ODER an einem Monitor, der selbst zu einem
    // Kunden gehört — in beiden Fällen verschwindet es, sobald der Kunde im Papierkorb ist.
    const inactiveIds = inactiveCustomerIds(db);
    const getMonitorCustomer = db.prepare("SELECT customer_id FROM monitors WHERE id = ?");
    rows = rows.filter((w) => {
      if (!windowVisible(req.scope, monitorCustomerId, w)) return false;
      if (w.customer_id != null && inactiveIds.has(w.customer_id)) return false;
      if (w.monitor_id != null) {
        const m = getMonitorCustomer.get(w.monitor_id);
        if (m && m.customer_id != null && inactiveIds.has(m.customer_id)) return false;
      }
      return true;
    });
    res.json({
      windows: rows.map((w) => ({
        id: w.id, monitorId: w.monitor_id, customerId: w.customer_id, title: w.title, kind: w.kind,
        startTs: w.start_ts, endTs: w.end_ts, weekday: w.weekday, startMinute: w.start_minute, durationMinutes: w.duration_minutes, tz: w.tz || "UTC",
        active: windowIsActive({ kind: w.kind, startTs: w.start_ts, endTs: w.end_ts, weekday: w.weekday, startMinute: w.start_minute, durationMinutes: w.duration_minutes, tz: w.tz }, Date.now()),
      })),
    });
  });
  app.post("/api/maintenance", requireAdmin, (req, res) => {
    const b = req.body || {};
    // Kunde und Monitor des Fensters müssen im Kundenkreis liegen; ein Fenster ohne beides gilt für alle
    // und bleibt Unbeschränkten vorbehalten.
    const hasCustomer = b.customerId != null && b.customerId !== "";
    const hasMonitor = b.monitorId != null && b.monitorId !== "";
    if (hasCustomer) req.scope.require(b.customerId);
    if (hasMonitor) requireMonitorRef(req, b.monitorId);
    if (!hasCustomer && !hasMonitor) req.scope.require(null);
    if (!b.title || !b.kind) return res.status(400).json({ error: "Titel und Art erforderlich" });
    // Typen und Bereiche prüfen, bevor etwas gespeichert wird (Audit 2026-09-23): vorher ging jede
    // Art und jeder Text als Zeitstempel durch, das Fenster war dann still wirkungslos.
    if (b.kind !== "once" && b.kind !== "weekly") return res.status(400).json({ error: "Unbekannte Art" });
    if (String(b.title).trim().length > 200) return res.status(400).json({ error: "Titel darf höchstens 200 Zeichen lang sein" });
    const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
    if (b.kind === "once" && (!Number.isFinite(b.startTs) || !Number.isFinite(b.endTs) || b.endTs <= b.startTs)) return res.status(400).json({ error: "Ungültiger Zeitraum" });
    if (b.kind === "weekly" && (!isInt(b.weekday, 0, 6) || !isInt(b.startMinute, 0, 1439) || !isInt(b.durationMinutes, 1, 7 * 24 * 60))) return res.status(400).json({ error: "Ungültige wöchentliche Angaben" });
    // Wöchentliche Fenster in Ortszeit (Standard Europe/Berlin), per Intl gerechnet (lib/maintenance.js).
    const tz = b.tz == null || b.tz === "" ? DEFAULT_TZ : String(b.tz);
    if (!isValidTimeZone(tz)) return res.status(400).json({ error: "Unbekannte Zeitzone" });
    const customerId = checkedCustomerId(b.customerId, res);
    if (customerId === undefined) return;
    const monitorId = checkedMonitorId(b.monitorId, res);
    if (monitorId === undefined) return;
    const info = db
      .prepare(
        `INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, start_ts, end_ts, weekday, start_minute, duration_minutes, tz, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(monitorId, customerId, String(b.title).trim(), b.kind, b.startTs || null, b.endTs || null, b.weekday ?? null, b.startMinute ?? null, b.durationMinutes || null, tz, Date.now());
    res.status(201).json({ id: info.lastInsertRowid });
  });
  // Altbestand (Fenster von vor Migration 11, s. lib/db.js) trägt seither die Spalte tz = 'UTC'
  // (NOT NULL DEFAULT 'UTC' -- s. lib/maintenance.js) und lief bislang tatsächlich in UTC.
  // "Auf Ortszeit umstellen" ändert NUR die Interpretation auf Europe/Berlin -- Wochentag/Uhrzeit/
  // Dauer bleiben unverändert, so wie es im Formular schon stand (UX-Tiefe-Runde 2026-09-26). Nur
  // für wöchentliche Fenster mit tz = 'UTC'; ist schon eine andere Zeitzone gesetzt, gäbe es
  // nichts umzustellen (der Knopf erscheint im UI dafür auch nicht).
  app.post("/api/maintenance/:id/localize", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT id, kind, tz FROM maintenance_windows WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Wartungsfenster nicht gefunden" });
    if (row.kind !== "weekly") return res.status(400).json({ error: "Nur wöchentliche Fenster haben eine Zeitzone" });
    if (row.tz !== "UTC") return res.status(400).json({ error: "Zeitzone ist schon umgestellt" });
    db.prepare("UPDATE maintenance_windows SET tz = ? WHERE id = ?").run(DEFAULT_TZ, req.params.id);
    res.json({ ok: true, tz: DEFAULT_TZ });
  });
  app.delete("/api/maintenance/:id", requireAdmin, (req, res) => {
    db.prepare("DELETE FROM maintenance_windows WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  // --- Manual incidents -------------------------------------------------------------------------
  app.get("/api/incidents/manual", (req, res) => {
    let rows = db.prepare(`SELECT * FROM manual_incidents WHERE ${req.scope.sql("customer_id")} ORDER BY created_at DESC LIMIT 100`).all();
    rows = filterVisibleRows(rows, inactiveCustomerIds(db));
    if (req.query.customerId) rows = rows.filter((r) => String(r.customer_id) === req.query.customerId);
    const getUpdates = db.prepare("SELECT status, message, ts FROM manual_incident_updates WHERE incident_id = ? ORDER BY ts ASC");
    res.json({
      incidents: rows.map((r) => ({
        id: r.id, customerId: r.customer_id, title: r.title, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at,
        updates: getUpdates.all(r.id),
      })),
    });
  });
  // Nur die vier Zustände der Oberfläche. Vorher landete jeder Text als Status in der Datenbank und
  // von dort ungeprüft in der Liste und auf der öffentlichen Kundenseite (Audit 2026-09-23).
  const INCIDENT_STATUSES = ["investigating", "identified", "monitoring", "resolved"];
  function incidentInputError(b, { needsTitle }) {
    if (needsTitle && (!b.title || !String(b.title).trim())) return "Titel und Status erforderlich";
    if (!INCIDENT_STATUSES.includes(b.status)) return "Unbekannter Status";
    if (needsTitle && String(b.title).trim().length > 200) return "Titel darf höchstens 200 Zeichen lang sein";
    if (b.message != null && String(b.message).length > 5000) return "Nachricht darf höchstens 5000 Zeichen lang sein";
    return null;
  }
  app.post("/api/incidents/manual", requireAdmin, (req, res) => {
    const b = req.body || {};
    req.scope.require(b.customerId);
    const inputErr = incidentInputError(b, { needsTitle: true });
    if (inputErr) return res.status(400).json({ error: inputErr });
    const customerId = checkedCustomerId(b.customerId, res);
    if (customerId === undefined) return;
    const now = Date.now();
    const info = db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(customerId, String(b.title).trim(), b.status, now, now);
    db.prepare("INSERT INTO manual_incident_updates (incident_id, status, message, ts) VALUES (?, ?, ?, ?)").run(info.lastInsertRowid, b.status, b.message || null, now);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.post("/api/incidents/manual/:id/updates", requireAdmin, (req, res) => {
    const incident = db.prepare("SELECT * FROM manual_incidents WHERE id = ?").get(req.params.id);
    if (!incident) return res.status(404).json({ error: "Nicht gefunden" });
    if (!isCustomerVisible(db, incident.customer_id)) return res.status(404).json({ error: "Kunde im Papierkorb" });
    const b = req.body || {};
    const inputErr = incidentInputError(b, { needsTitle: false });
    if (inputErr) return res.status(400).json({ error: inputErr });
    const now = Date.now();
    db.prepare("INSERT INTO manual_incident_updates (incident_id, status, message, ts) VALUES (?, ?, ?, ?)").run(incident.id, b.status, b.message || null, now);
    db.prepare("UPDATE manual_incidents SET status = ?, updated_at = ? WHERE id = ?").run(b.status, now, incident.id);
    res.status(201).json({ ok: true });
  });

  // --- Alerts -------------------------------------------------------------------------------------
  app.get("/api/alerts/email-available", (req, res) => res.json({ available: emailAvailable(), via: mailRoute() }));

  function redactChannel(row, isAdmin) {
    const config = JSON.parse(row.config || "{}");
    return { id: row.id, name: row.name, type: row.type, active: !!row.active, config: isAdmin ? config : { ...config, url: config.url ? "***" : undefined } };
  }
  // Kanäle kommen aus Einstellungen › Kanäle (Welle 2 Vereinfachung 2026-11-18); hier nur Liste
  // und Test. `legacy`: alte hier angelegte Kanäle, die noch nicht übernommen sind (settings war
  // nicht erreichbar) — sie senden bis dahin selbst.
  app.get("/api/alert-channels", requireAdmin, async (req, res) => {
    const legacy = db.prepare("SELECT * FROM alert_channels WHERE settings_channel_id IS NULL AND type <> 'settings' ORDER BY id ASC").all().map((r) => redactChannel(r, true));
    try {
      const list = await centralChannels.listCentral({ fresh: true });
      for (const c of list) {
        const row = db.prepare("SELECT id FROM alert_channels WHERE settings_channel_id = ? LIMIT 1").get(c.id);
        if (row) db.prepare("UPDATE alert_channels SET name = ? WHERE settings_channel_id = ? AND name <> ?").run(c.name, c.id, c.name);
      }
      res.json({ central: true, channels: list.map((c) => ({ id: c.id, name: c.name, type: c.kind, typeLabel: c.kindLabel, hint: c.hint, active: c.active, state: c.state })), legacy });
    } catch (err) {
      const message = exposedMessage(err);
      res.json({ central: false, error: message || "Einstellungen nicht erreichbar", channels: [], legacy });
    }
  });
  // Anlegen, Ändern und Löschen gibt es nur noch in Einstellungen › Kanäle.
  const MOVED = { error: "Kanäle pflegt jetzt Einstellungen › Kanäle." };
  app.post("/api/alert-channels", requireAdmin, (req, res) => res.status(410).json(MOVED));
  app.put("/api/alert-channels/:id", requireAdmin, (req, res) => res.status(410).json(MOVED));
  app.delete("/api/alert-channels/:id", requireAdmin, (req, res) => res.status(410).json(MOVED));
  app.post("/api/alert-channels/:channelKey/test", requireAdmin, async (req, res) => {
    // Kennung eines settings-Kanals (Text) oder einer alten lokalen Zeile (Zahl).
    const id = String(req.params.channelKey);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return res.status(400).json({ error: "Ungültige Kanal-Kennung" });
    const row = /^\d+$/.test(id)
      ? db.prepare("SELECT * FROM alert_channels WHERE id = ?").get(Number(id))
      : { id, type: "settings", settings_channel_id: id };
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    try {
      await sendToChannel(row, { kind: "test", monitorName: "Testalarm", customerName: null, detail: `Dies ist ein Testalarm von ${BRAND_NAME}.`, ts: Date.now() });
      res.json({ ok: true });
    } catch (err) {
      // Only self-written messages (UserError / BlockedTargetError) reach the client; transport
      // errors such as `getaddrinfo ENOTFOUND doku` would reveal internal hostnames and go to the log.
      const message = exposedMessage(err);
      if (message) return res.status(502).json({ error: message });
      console.error(`Testalarm über Kanal ${row.id} (${row.type}) fehlgeschlagen:`, err);
      res.status(502).json({ error: "Interner Fehler beim Senden des Testalarms" });
    }
  });

  // channelId = Kennung des settings-Kanals, solange die Zeile verknüpft ist (sonst die alte lokale id).
  app.get("/api/alert-rules", requireAdmin, (req, res) => {
    res.json({ rules: db.prepare(
      `SELECT r.id, r.monitor_id AS monitorId, COALESCE(c.settings_channel_id, CAST(r.channel_id AS TEXT)) AS channelId, c.name AS channelName,
              r.escalate_after_minutes AS escalateAfterMinutes, r.repeat_minutes AS repeatMinutes
         FROM alert_rules r LEFT JOIN alert_channels c ON c.id = r.channel_id ORDER BY r.id ASC`
    ).all() });
  });
  // Ablehnender Schritt vor dem Speichern einer Regel (POST und PUT): Kanal muss existieren
  // (sonst FK-Fehler/500), Monitor optional aber bekannt, Minuten ganzzahlig zwischen 1 und 7 Tagen
  // (0 oder negativ hieße: Wiederholung in jedem Tick).
  // Kanal: Kennung eines Kanals aus Einstellungen › Kanäle (→ lokale Spiegelzeile) oder, für alte
  // Regeln, die lokale id einer noch nicht übernommenen Zeile.
  async function ruleChannel(raw) {
    const id = raw == null ? "" : String(raw).trim();
    if (!id) return { error: "Kanal erforderlich" };
    if (/^\d+$/.test(id)) {
      const row = db.prepare("SELECT id FROM alert_channels WHERE id = ?").get(Number(id));
      return row ? { channelId: row.id } : { error: "Unbekannter Kanal" };
    }
    const linked = db.prepare("SELECT id FROM alert_channels WHERE settings_channel_id = ? ORDER BY id LIMIT 1").get(id);
    if (linked) return { channelId: linked.id };
    let list;
    try {
      list = await centralChannels.listCentral({ fresh: true });
    } catch (err) {
      return { error: exposedMessage(err) || "Einstellungen nicht erreichbar", status: 502 };
    }
    const hit = list.find((c) => c.id === id);
    return hit ? { channelId: centralChannels.mirror(db, hit) } : { error: "Unbekannter Kanal" };
  }
  async function ruleInput(b, res) {
    const ch = await ruleChannel(b.channelId);
    if (ch.error) {
      res.status(ch.status || 400).json({ error: ch.error });
      return null;
    }
    const channelId = ch.channelId;
    const monitorId = checkedMonitorId(b.monitorId, res);
    if (monitorId === undefined) return null;
    const minutes = (value, label) => {
      if (value == null || value === "") return null;
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 7 * 24 * 60) {
        res.status(400).json({ error: `${label} muss eine ganze Zahl zwischen 1 und 10080 Minuten sein` });
        return undefined;
      }
      return n;
    };
    const escalate = minutes(b.escalateAfterMinutes, "Eskalation");
    if (escalate === undefined) return null;
    const repeat = minutes(b.repeatMinutes, "Wiederholung");
    if (repeat === undefined) return null;
    return { channelId, monitorId, escalate, repeat };
  }
  app.post("/api/alert-rules", requireAdmin, async (req, res) => {
    const input = await ruleInput(req.body || {}, res);
    if (!input) return;
    const info = db.prepare("INSERT INTO alert_rules (monitor_id, channel_id, escalate_after_minutes, repeat_minutes, created_at) VALUES (?, ?, ?, ?, ?)").run(input.monitorId, input.channelId, input.escalate, input.repeat, Date.now());
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.put("/api/alert-rules/:id", requireAdmin, async (req, res) => {
    const row = db.prepare("SELECT id FROM alert_rules WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const input = await ruleInput(req.body || {}, res);
    if (!input) return;
    db.prepare("UPDATE alert_rules SET monitor_id = ?, channel_id = ?, escalate_after_minutes = ?, repeat_minutes = ? WHERE id = ?").run(input.monitorId, input.channelId, input.escalate, input.repeat, row.id);
    res.json({ ok: true });
  });
  app.delete("/api/alert-rules/:id", requireAdmin, (req, res) => {
    db.prepare("DELETE FROM alert_rules WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });
  app.get("/api/alert-log", requireAdmin, (req, res) => {
    let rows = db.prepare("SELECT * FROM alert_log ORDER BY ts DESC LIMIT 200").all();
    if (req.query.monitorId) rows = rows.filter((r) => String(r.monitor_id) === req.query.monitorId);
    res.json({ log: rows.map((r) => ({ id: r.id, monitorId: r.monitor_id, channelId: r.channel_id, kind: r.kind, ts: r.ts, success: !!r.success, detail: r.detail })) });
  });

  // --- Public customer status pages ---------------------------------------------------------------
  app.get("/api/public-pages", requireAdmin, (req, res) => {
    let rows = db.prepare(`SELECT * FROM public_pages WHERE ${req.scope.sql("customer_id")} ORDER BY created_at DESC`).all();
    rows = filterVisibleRows(rows, inactiveCustomerIds(db));
    // Verknüpfte Monitore nur, soweit sie im Kundenkreis liegen (Altbestand mit fremdem Monitor bleibt verborgen).
    const getMonitors = db.prepare(
      `SELECT p.monitor_id as monitorId, p.display_name as displayName FROM public_page_monitors p JOIN monitors m ON m.id = p.monitor_id
        WHERE p.public_page_id = ? AND ${req.scope.sql("m.customer_id")}`
    );
    res.json({
      pages: rows.map((r) => ({
        id: r.id, customerId: r.customer_id, title: r.title, token: r.token, revoked: !!r.revoked_at, createdAt: r.created_at,
        url: `${PUBLIC_BASE_URL}/p/${r.token}`, monitors: getMonitors.all(r.id), showOperatorLogo: !!r.show_operator_logo,
      })),
    });
  });
  // Monitore einer Kunden-Statusseite: jeder muss existieren und darf keinem ANDEREN Kunden
  // gehören als die Seite (Monitore ohne Kunde — gemeinsame Infrastruktur — sind erlaubt).
  // Ablehnend vor dem Speichern; Rückgabe: bereinigte Liste oder null (Antwort ist geschrieben).
  function pageMonitorsInput(list, pageCustomerId, res, scope) {
    if (list == null) return [];
    if (!Array.isArray(list) || list.length > 200) {
      res.status(400).json({ error: "Ungültige Monitorliste" });
      return null;
    }
    const out = [];
    const seen = new Set();
    for (const entry of list) {
      const id = Number(entry && typeof entry === "object" ? entry.monitorId : entry);
      const m = Number.isInteger(id) && id > 0 ? db.prepare("SELECT id, customer_id FROM monitors WHERE id = ?").get(id) : null;
      // Beschränkte Konten: unbekannt, fremd und ohne Kunde sind dieselbe 404 (kein Abzählen fremder Monitore).
      scope.require(m ? m.customer_id : null);
      if (!m) {
        res.status(400).json({ error: "Unbekannter Monitor" });
        return null;
      }
      if (pageCustomerId != null && m.customer_id != null && m.customer_id !== pageCustomerId) {
        res.status(400).json({ error: "Monitor gehört zu einem anderen Kunden als die Statusseite" });
        return null;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const displayName = entry && typeof entry === "object" && entry.displayName ? String(entry.displayName).trim().slice(0, 200) : null;
      out.push({ id, displayName });
    }
    return out;
  }
  app.post("/api/public-pages", requireAdmin, (req, res) => {
    const b = req.body || {};
    if (!b.title) return res.status(400).json({ error: "Titel erforderlich" });
    req.scope.require(b.customerId);
    const customerId = checkedCustomerId(b.customerId, res);
    if (customerId === undefined) return;
    const monitors = pageMonitorsInput(b.monitorIds, customerId, res, req.scope);
    if (!monitors) return;
    const token = crypto.randomBytes(20).toString("hex");
    const pageId = db.transaction(() => {
      const info = db
        .prepare("INSERT INTO public_pages (customer_id, token, title, show_operator_logo, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(customerId, token, String(b.title).trim(), b.showOperatorLogo === false ? 0 : 1, Date.now());
      const insertM = db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, ?)");
      for (const m of monitors) insertM.run(info.lastInsertRowid, m.id, m.displayName);
      return info.lastInsertRowid;
    })();
    res.status(201).json({ id: pageId, token });
  });
  app.put("/api/public-pages/:id", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT * FROM public_pages WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const b = req.body || {};
    const monitors = b.monitorIds ? pageMonitorsInput(b.monitorIds, row.customer_id, res, req.scope) : null;
    if (b.monitorIds && !monitors) return;
    // `revoked` unangetastet lassen, wenn dieser PUT es gar nicht mitschickt (z. B. ein Aufruf, der
    // nur die Logo-Einstellung ändert) — sonst würde er eine widerrufene Seite nebenbei wieder
    // freigeben.
    db.prepare("UPDATE public_pages SET title = ?, revoked_at = ?, show_operator_logo = ? WHERE id = ?").run(
      String(b.title || row.title).trim(),
      b.revoked === undefined ? row.revoked_at : b.revoked ? Date.now() : null,
      b.showOperatorLogo === undefined ? row.show_operator_logo : b.showOperatorLogo ? 1 : 0,
      row.id
    );
    if (monitors) {
      db.transaction(() => {
        // Beschränkte Konten ersetzen nur die Verknüpfungen, die sie sehen; verborgene bleiben stehen.
        if (req.scope.all) db.prepare("DELETE FROM public_page_monitors WHERE public_page_id = ?").run(row.id);
        else db.prepare(`DELETE FROM public_page_monitors WHERE public_page_id = ? AND monitor_id IN (SELECT id FROM monitors WHERE ${req.scope.sql("customer_id")})`).run(row.id);
        const insertM = db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, ?)");
        for (const m of monitors) insertM.run(row.id, m.id, m.displayName);
      })();
    }
    res.json({ ok: true });
  });
  app.delete("/api/public-pages/:id", requireAdmin, (req, res) => {
    db.prepare("DELETE FROM public_pages WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  const publicPageLimiter = rateLimiter({ windowMs: 60000, max: 60 });
  app.get("/api/public/:token", publicPageLimiter, (req, res) => {
    const page = db.prepare("SELECT * FROM public_pages WHERE token = ?").get(req.params.token);
    if (!page || page.revoked_at) return res.status(404).json({ error: "Nicht gefunden" });
    // Kunde inzwischen im Papierkorb: die Seite existiert zwar noch als Zeile, ist von außen aber
    // nicht mehr erreichbar — dieselbe Meldung wie „gibt es nicht (mehr)", damit sie nichts verrät.
    if (!isCustomerVisible(db, page.customer_id)) return res.status(404).json({ error: "Nicht gefunden" });
    const monitorLinks = db.prepare("SELECT monitor_id as monitorId, display_name as displayName FROM public_page_monitors WHERE public_page_id = ?").all(page.id);
    const getMonitor = db.prepare("SELECT * FROM monitors WHERE id = ?");
    const getState = db.prepare("SELECT * FROM monitor_state WHERE monitor_id = ?");
    const monitors = monitorLinks
      .map((l) => {
        const m = getMonitor.get(l.monitorId);
        // Ein einzeln verlinkter Monitor kann an einem anderen (inzwischen inaktiven) Kunden hängen
        // als die Seite selbst — auch der verschwindet, statt Daten eines Papierkorb-Kunden zu zeigen.
        if (!m || !isCustomerVisible(db, m.customer_id)) return null;
        // Altbestand aus der Zeit vor der Prüfung beim Speichern: ein Monitor eines ANDEREN Kunden
        // erscheint nie auf einer Kundenseite.
        if (page.customer_id != null && m.customer_id != null && m.customer_id !== page.customer_id) return null;
        const s = getState.get(m.id);
        return { name: l.displayName || monitorDisplayName(m.kind, m.name), state: s ? s.state : "unknown", availability: summarizeMonitor(db, m.id), dailyBars: dailySeries(db, m.id, 90) };
      })
      .filter(Boolean);
    const customerIncidents = page.customer_id
      ? db.prepare("SELECT id, title, status, created_at as createdAt FROM manual_incidents WHERE customer_id = ? AND status != 'resolved' ORDER BY created_at DESC").all(page.customer_id)
      : [];
    // Kundenweite Fenster nur bei einer Seite MIT Kunde — `null === null` hätte einer Seite ohne
    // Kunde sonst alle monitorbezogenen Fenster aller Kunden gezeigt (Audit A6).
    const maintenance = loadActiveWindows(db)
      .filter((w) => (page.customer_id != null && w.monitorId == null && w.customerId === page.customer_id) || (w.monitorId != null && monitorLinks.some((l) => l.monitorId === w.monitorId)))
      .map((w) => ({ title: w.title, active: windowIsActive(w, Date.now()) }));
    const customerCentral = page.customer_id ? db.prepare("SELECT central_id FROM customers WHERE id = ?").get(page.customer_id) : null;
    // Eine Adresse nur, wenn es das Bild wirklich gibt: sonst fragte der Browser ein Logo an, das mit 404 antwortet (rote
    // Zeile in der Konsole, leeres Bildelement). Verraten wird damit nichts – das Logo steht, wenn es da ist, ohnehin
    // sichtbar auf der Seite. Beide Abfragen sind je 5 Minuten zwischengespeichert (@emha/stack-core/stack-branding) und fail-soft:
    // ohne Antwort von settings/customers bleibt die Seite ohne Logo, statt zu hängen.
    Promise.all([
      customerCentral && customerCentral.central_id ? branding.customerLogo(customerCentral.central_id).catch(() => null) : null,
      page.show_operator_logo ? branding.companyLogo().catch(() => null) : null,
    ]).then(([customerLogo, operatorLogo]) =>
      res.json({
        title: page.title,
        monitors,
        incidents: customerIncidents,
        maintenance,
        logoUrl: customerLogo ? `${PUBLIC_BASE_URL}/p/${page.token}/logo` : null,
        operatorLogoUrl: operatorLogo ? `${PUBLIC_BASE_URL}/p/${page.token}/operator-logo` : null,
      })
    );
  });
  // Die Seite gibt es nur mit gültiger Kennung: eine unbekannte, widerrufene oder zu einem Papierkorb-Kunden
  // gehörende Kennung verhält sich wie jeder unbekannte Pfad (404 mit der gemeinsamen „Seite nicht gefunden“-Seite,
  // Sie-Form) statt des leeren Gerüsts, das erst im Browser „gibt es nicht“ meldet. Ohne Unterschied zwischen
  // „nie vergeben“ und „widerrufen“ – die Antwort verrät nichts.
  app.get("/p/:token", publicPageLimiter, (req, res) => {
    const page = db.prepare("SELECT customer_id, revoked_at FROM public_pages WHERE token = ?").get(req.params.token);
    if (!page || page.revoked_at || !isCustomerVisible(db, page.customer_id)) return sendNotFoundPage(res, { customer: true });
    res.sendFile(path.join(__dirname, "public", "public.html"));
  });

  // Logos der öffentlichen Statusseite — NUR über den Token-Pfad, nie über eine Kunden-ID: eine
  // Route wie `/api/branding/customer-logo/:centralId` (lib/stack-branding.js, für angemeldete
  // Druckansichten gedacht) würde hier central_ids nach außen erraten lassen. Kurzer Cache (5 min,
  // wie branding.load() selbst) statt lang — ein neu hochgeladenes Logo soll nicht tagelang alt
  // aussehen, und die Bilddatei ist klein genug, dass häufiges Neuholen nicht ins Gewicht fällt.
  function sendPublicLogo(res, logo) {
    if (!logo) return res.status(404).end();
    res.set("Content-Type", logo.type);
    res.set("Cache-Control", "public, max-age=300");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(logo.data);
  }
  app.get("/p/:token/logo", publicPageLimiter, async (req, res) => {
    const page = db.prepare("SELECT customer_id FROM public_pages WHERE token = ? AND revoked_at IS NULL").get(req.params.token);
    if (!page || !isCustomerVisible(db, page.customer_id)) return res.status(404).end();
    const customer = page.customer_id ? db.prepare("SELECT central_id FROM customers WHERE id = ?").get(page.customer_id) : null;
    sendPublicLogo(res, customer && customer.central_id ? await branding.customerLogo(customer.central_id) : null);
  });
  app.get("/p/:token/operator-logo", publicPageLimiter, async (req, res) => {
    const page = db.prepare("SELECT customer_id, show_operator_logo FROM public_pages WHERE token = ? AND revoked_at IS NULL").get(req.params.token);
    if (!page || !isCustomerVisible(db, page.customer_id) || !page.show_operator_logo) return res.status(404).end();
    sendPublicLogo(res, await branding.companyLogo());
  });

  // --- SLA reports ----------------------------------------------------------------------------
  function slaReportData(monitorIds, fromTs, toTs) {
    const monitors = [];
    for (const id of monitorIds) {
      const m = db.prepare("SELECT * FROM monitors WHERE id = ?").get(id);
      if (!m) continue;
      const availabilityPercent = windowAvailability(db, id, fromTs, toTs);
      const incidents = db
        .prepare("SELECT started_at as startedAt, resolved_at as resolvedAt, cause, consequence_of_id as consequenceOfId FROM incidents WHERE monitor_id = ? AND started_at < ? AND (resolved_at IS NULL OR resolved_at > ?) ORDER BY started_at ASC")
        .all(id, toTs, fromTs)
        .map((inc) => ({ startedAt: inc.startedAt, resolvedAt: inc.resolvedAt, cause: inc.cause, isConsequence: inc.consequenceOfId != null }));
      monitors.push({ name: monitorDisplayName(m.kind, m.name), availabilityPercent, incidents });
    }
    return monitors;
  }
  app.get("/api/sla", async (req, res) => {
    const fromTs = Number(req.query.from);
    const toTs = Number(req.query.to);
    if (!Number.isFinite(fromTs) || !Number.isFinite(toTs) || toTs <= fromTs) return res.status(400).json({ error: "Ungültiger Zeitraum" });
    let monitorIds = [];
    let customerName = null;
    let customerCentralId = null;
    if (req.query.customerId) {
      const c = db.prepare("SELECT name, active, central_id FROM customers WHERE id = ?").get(req.query.customerId);
      if (c && !c.active) return res.status(404).json({ error: "Kunde im Papierkorb" });
      customerName = c ? c.name : null;
      customerCentralId = c ? c.central_id : null;
      monitorIds = db.prepare("SELECT id FROM monitors WHERE customer_id = ?").all(req.query.customerId).map((r) => r.id);
    } else if (req.query.monitorId) {
      const m = db.prepare("SELECT customer_id FROM monitors WHERE id = ?").get(req.query.monitorId);
      if (m && !isCustomerVisible(db, m.customer_id)) return res.status(404).json({ error: "Kunde im Papierkorb" });
      monitorIds = [Number(req.query.monitorId)];
    } else {
      return res.status(400).json({ error: "customerId oder monitorId erforderlich" });
    }
    const monitors = slaReportData(monitorIds, fromTs, toTs);
    // `to` ist exklusiv (Beginn des Folgetags bzw. Folgemonats) — angezeigt wird der letzte Tag.
    const periodLabel = `${fmtDate(fromTs)} – ${fmtDate(toTs - 1)}`;
    const report = { customerName, periodLabel, generatedAt: Date.now(), monitors };
    if (req.query.format === "pdf") return renderSlaPdf(res, report, { branding: await branding.load(customerCentralId).catch(() => null), drawLogos });
    res.json(report);
  });

  // --- Stack overview extras -------------------------------------------------------------------
  app.get("/api/stack-extra", (req, res) => {
    res.json({ disk: diskUsage() });
  });

  app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // ScopeDeniedError aus req.scope.require() → dieselbe 404 wie bei einer unbekannten ID.
  app.use(scopes.errorHandler());

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here is by definition an error no route turned into its own clear
  // message, so it carries internal detail (stack fragments, paths, library internals) that must not
  // reach a client.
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

  return app;
}

function start() {
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });
  const app = createApp();
  startScheduler(getDb());
  // Zentraler E-Mail-Konnektor (settings): Zustand im Minutentakt merken, nur ohne STATUS_SMTP_*.
  startCentralStatusPolling();
  // Alte Alarmkanäle einmalig nach Einstellungen › Kanäle übernehmen (lib/central-channels.js).
  centralChannels.startLegacyImport(getDb());
  // DMARC-Sammelberichte aus settings (lib/dmarc.js), alle 10 Minuten.
  require("./lib/dmarc").startPulling(getDb());
  // Im Container immer 3000; PORT nur für die lokale Prüfung neben anderen Apps.
  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, () => console.log(`status listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start };
