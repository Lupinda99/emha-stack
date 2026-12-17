require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// emergency — IT-Notfallhandbuch und Notfallkarte je Kunde (angelehnt an das BSI-Muster
// „IT-Notfallkarte“). Routen + Verdrahtung; die Logik liegt in lib/.
//
// PUBLIC PATHS: keine. Jeder Pfad außer /healthz liegt hinter der Internal-Auth-Sperre.
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "emergency" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const { appName } = require("@emha/stack-core/app-names");
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb } = require("./lib/db");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const { computeCompleteness } = require("./lib/completeness");
const { STANDARD_SCENARIOS, SCENARIO_KINDS, SCENARIO_KIND_LABELS } = require("./lib/templates");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("@emha/stack-core/customers-sync");
const { DokuUnavailableError, fetchDokuFacts, checksumOf, buildPreview, openChanges, previewKeys } = require("./lib/doku-import");
const releases = require("./lib/releases");
const OBJECT_REF = require("@emha/stack-core/object-ref");
const RELATED = require("./lib/related");
const staffConsent = require("./lib/staff-consent");
const { withMergeDedupe } = require("./lib/merge-dedupe");
// STALE_REVIEW_MS fehlte hier (Heute-Runde): der Attention-Punkt „seit über 12 Monaten nicht
// geprüft“ warf einen ReferenceError und die ganze Liste antwortete 500.
const { validityState, reviewState, reminderLines, fmtDay, STALE_REVIEW_MS } = require("./lib/reminders");
const deadlinesLib = require("./lib/deadlines");
const stackMail = require("@emha/stack-core/stack-mail");
const { buildHandbookPdf } = require("./lib/pdf");
// Export-Paket der Kundenakte (Paket P13): Vertrag in lib/customer-export-kit.js.
const EXPORT_KIT = require("@emha/stack-core/customer-export-kit");
const { sameOriginGuard } = require("@emha/stack-core/sameOrigin");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const {
  validateCustomer,
  validateContact,
  validateSystem,
  validateScenario,
  validateMeta,
  validateOrder,
  validateProfile,
  validateDuty,
  validateAlarmLevel,
  validateProcess,
  validateExercise,
  validateIncidentRegister,
  validateIncidentUpdate,
  validateNotification,
  SYSTEM_KINDS,
  CRITICALITIES,
} = require("./lib/validate");
// Tiefe-Runde emergency-tiefe (BSI 200-4/NIS2): Meldepflichten, Alarmierung, BIA, Übungen.
const duties = require("./lib/duties");
const { ALARM_LEVELS, ALARM_LEVEL_LABELS, DEFAULT_ALARM_LEVELS } = require("./lib/alarm");
const bia = require("./lib/bia");
const exercisesLib = require("./lib/exercises");
const { createContentLoader } = require("./lib/content");
const { createRunbooksClient, RunbooksUnavailableError } = require("./lib/runbooks-client");

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für Druckansichten (lib/stack-branding.js, Kopie von settings/client/; shared/print-brand.js).
const { createBranding } = require("@emha/stack-core/stack-branding");
const { headerUtf8, appLock } = require("@emha/stack-core/http");
const branding = createBranding({ app: "emergency" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
// Deep-Links (Console, Cockpit, Mail) — wie know/runbooks über PUBLIC_BASE_URL statt fest
// „emergency.<DOMAIN>“, damit Staging/abweichende Hostnamen stimmen.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `https://emergency.${DOMAIN}`).replace(/\/+$/, "");
// Monatliche Sammelmail „Notfallhandbücher fällig“ (Ereignis in settings, Vorgabe aus).
const REMINDER_EVENT = "emergency.review_due";
const REMINDER_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RUNBOOKS_URL = process.env.RUNBOOKS_URL || "http://runbooks:3000";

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

// Kapitel Meldepflichten, Alarmierung, Geschäftsprozesse und Übungen fürs PDF — aus dem aktuellen
// Stand (lib/content.js) oder aus einem Freigabe-Snapshot. Eine Fassung von vor emergency-tiefe hat
// diese Teile nicht (`alarm` fehlt): dann bleiben die Kapitel weg, statt „nicht erfasst“ in ein
// damals so freigegebenes Dokument zu schreiben.
function pdfPartsOf(d, now = Date.now()) {
  if (!d || !("alarm" in d)) return {};
  const systems = d.systems || [];
  const processes = d.processes || [];
  const links = d.processLinks || [];
  const contactsById = new Map((d.contacts || []).map((c) => [c.id, c]));
  const systemsById = new Map(systems.map((s) => [s.id, s]));
  return {
    profile: duties.profileSummary(d.profile),
    dutyMatrix: duties.dutyMatrix(d.profile, d.duties || []),
    disclaimer: duties.DISCLAIMER,
    alarm: d.alarm || [],
    processes: processes.map((p) => ({
      ...p,
      ownerName: p.owner_contact_id && contactsById.has(p.owner_contact_id) ? contactsById.get(p.owner_contact_id).name : "",
      systemNames: links.filter((l) => l.process_id === p.id).map((l) => (systemsById.get(l.system_id) || {}).name).filter(Boolean),
    })),
    biaFindings: bia.biaFindings({ processes, links, systems }),
    exercises: (d.exercises || []).map((e) => ({
      ...e,
      kindLabel: exercisesLib.EXERCISE_KIND_LABELS[e.kind] || e.kind,
      resultLabel: exercisesLib.EXERCISE_RESULT_LABELS[e.result || ""] || e.result,
      scenarioTitle: e.scenario_id ? ((d.scenarios || []).find((s) => s.id === e.scenario_id) || {}).title || "" : "",
    })),
    exerciseStatus: exercisesLib.exerciseStatus(d.exercises || [], d.scenarios || [], now),
  };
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
  const db = getDb();

  // --- Zentraler Kundenstamm (customers-sync.js, siehe docs/module/customers.md) --------------
  // Ohne Dienst-Schlüssel (SERVICE_KEY_EMERGENCY) bleibt der Sync aus: die App läuft lokal weiter wie bisher,
  // Tests brauchen keinen Kundenstamm. refs sind alle Tabellen mit Fremdschlüssel auf customers.id.
  const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
  const SERVICE_READY = serviceAuth.canCall("customers");
  // „Aus doku übernehmen" (Paket K): derselbe Weg wie beim Kundenstamm-Abgleich, Dienst-Token
  // (doku prüft seine /api/internal/customers/*-Routen gegen die Allowlist, siehe doku/central-customers.js). DOKU_URL folgt derselben Konvention wie CUSTOMERS_URL: fester
  // Vorgabewert auf den Docker-Dienstnamen, nur bei Bedarf überschrieben.
  const DOKU_URL = process.env.DOKU_URL || "http://doku:3000";
  // Verfügbar nur, wenn der Kundenstamm-Abgleich läuft (dasselbe Geheimnis) UND der Kunde dort
  // bekannt ist — ohne central_id gibt es nichts, worüber doku informiert sein könnte. Früh
  // definiert, weil sowohl customerRow() (Knopf ein-/ausblenden) als auch die doku-Import-Routen
  // weiter unten sie brauchen.
  function dokuAvailableFor(customer) {
    return !!(customerSync && SERVICE_READY && customer.central_id);
  }
  let customerSync = null;
  if (SERVICE_READY) {
    customerSync = createCustomerSync({
      app: "emergency",
      baseUrl: CUSTOMERS_URL,
      // Feinschliff A (E12): Zusammenführen ohne Dubletten (lib/merge-dedupe.js).
      adapter: withMergeDedupe(db, sqliteAdapter(db, {
        table: "customers",
        refs: [
          ["contacts", "customer_id"],
          ["systems", "customer_id"],
          ["scenarios", "customer_id"],
          ["handbook_meta", "customer_id"],
          ["revisions", "customer_id"],
          ["handbook_releases", "customer_id"],
          // emergency-tiefe (Migration 8). Kindtabellen ohne customer_id (process_systems,
          // incident_notifications) hängen per Fremdschlüssel an ihren Eltern und ziehen mit.
          ["notification_profile", "customer_id"],
          ["notification_duties", "customer_id"],
          ["alarm_chain", "customer_id"],
          ["alarm_levels", "customer_id"],
          ["processes", "customer_id"],
          ["exercises", "customer_id"],
          ["incidents", "customer_id"],
        ],
      }), { log: console, onMerged: (toId, summary, detail) => write(() => logRevision(toId, null, summary, { entity: "profile", ...detail }, "System (Kundenzusammenführung)")) }),
      log: console,
    });
  } else {
    console.warn("customers-sync (emergency): Dienst-Schlüssel SERVICE_KEY_EMERGENCY fehlt — Kundenstamm-Abgleich aus, Kunden bleiben lokal.");
  }
  app.locals.customerSync = customerSync;
  // start() wirft laut Bibliothek nie (adopt()/pull() fangen ihre Fehler selbst ab) — trotzdem mit
  // .catch() abgesichert, damit ein unerwarteter Fehler nicht als unhandledRejection landet.
  app.locals.customerSyncReady = customerSync ? customerSync.start().catch((err) => { console.warn("customers-sync (emergency): start() fehlgeschlagen:", err.message); return null; }) : Promise.resolve(null);

  app.get("/healthz", (req, res) => res.status(200).send("ok"));

  // Kunden-Cockpit-Kachel für den Kundenstamm: eigene, davorliegende Middleware NUR für
  // /api/internal/*, die ausschließlich Dienst-Tokens prüft — nicht das
  // app-eigene INTERNAL_SECRET weiter unten. Fehlersemantik einheitlich mit den anderen Apps
  // (Vertrag 2.2): ohne Schlüssel, bei falschem Token UND bei unbekannter central_id
  // jeweils 404 — nie 403, das würde einem Angreifer verraten, dass es die Route überhaupt gibt.
  // Seit Paket service-auth: Dienst-Token mit Absender je Route (`allow`; ohne: jede App aus
  // SERVICE_PUBKEYS).
  function customersAuthOk(req, allow) {
    return serviceAuth.authenticateService(req, { app: "emergency", allow }).ok;
  }
  app.get("/api/internal/customers/:centralId/summary", (req, res) => {
    if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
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

  // „Verknüpft" (Paket objektref, 2026-10-01): Notfallkarte vorhanden/Stand (lib/related.js). Auth
  // wie summary (404), Abfrage als eigener, ablehnender Schritt (400), ohne Aufrufer leer. Ein Kunde
  // im Papierkorb oder ohne Inhalt liefert nichts.
  app.get("/api/internal/related", (req, res) => {
    if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
    const query = OBJECT_REF.parseRelatedQuery(req.query);
    if (!query.ok) return res.status(400).json({ error: query.error });
    if (!req.header("X-Console-Actor") || query.ref.app !== "customers" || query.ref.type !== "customer") return res.json({ groups: [] });
    const row = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(query.ref.id);
    if (!row || !isActiveCustomer(row)) return res.json({ groups: [] });
    const data = loadAll(row.id);
    res.json({ groups: RELATED.relatedGroups({ customer: row, release: data.release, percent: computeCompleteness(data).percent, baseUrl: PUBLIC_BASE_URL }) });
  });

  // Zentrales Protokoll (P12): settings holt revisions ab — dieselbe Prüfung wie /attention, dazu die
  // Aufrufer-Allowlist (nur settings) in lib/audit-export.js; Feld-Allowlist in lib/audit-source.js.
  app.get("/api/internal/audit-export", createAuditExport({ app: "emergency", auth: customersAuthOk, sources: auditSources(db) }));

  // Export-Paket der Kundenakte (Paket P13 on-offboarding): das aktuelle Notfallhandbuch eines
  // Kunden als JSON + PDF (dieselbe Erzeugung wie „PDF herunterladen", Einwilligungs-Schwärzung
  // inklusive). Geheimnis wie oben (404), dann nur der Kundenstamm, 3 Exporte je Kunde und Stunde.
  const exportCustomer = EXPORT_KIT.exportHandler({
    app: "emergency",
    version: require("./package.json").version,
    build: async (centralId, envelope) => {
      const row = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(centralId);
      if (!row) return envelope.notFound();
      const data = staffConsent.redactContacts(loadAll(row.id), revokedContactIds(row.id));
      envelope.addJson("notfallhandbuch.json", {
        kunde: { name: row.name, anschrift: row.address || null, aktiv: isActiveCustomer(row) },
        stand: data.meta || null,
        vollstaendigkeit: computeCompleteness(data),
        freigabe: data.release || null,
        kontakte: data.contacts,
        systeme: data.systems,
        szenarien: data.scenarios,
        alarmierung: data.alarm || [],
        prozesse: data.processes || [],
        prozessSysteme: data.processLinks || [],
        uebungen: data.exercises || [],
        meldeprofil: data.profile || null,
        meldepflichten: data.duties || [],
      });
      try {
        const { pdf } = await currentHandbook(row);
        envelope.addBinary("Notfallhandbuch.pdf", pdf, "application/pdf");
      } catch (err) {
        envelope.skip("Notfallhandbuch.pdf", `PDF konnte nicht erzeugt werden (${String(err && err.message).slice(0, 80)})`);
      }
      write(() => logRevision(row.id, null, "Notfallhandbuch für das Export-Paket des Kundenstamms exportiert", { entity: "export" }, "Kundenstamm"));
    },
  });
  app.get("/api/internal/export", (req, res) => {
    if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
    return exportCustomer(req, res);
  });

  // --- Console-Fan-out: attention/search (Auth: Dienst-Token, wie summary) -----------
  app.get("/api/internal/attention", (req, res) => {
    if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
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
      // E13: Einwilligung einer Kollegin/eines Kollegen widerrufen — Nummern sind für Kunden
      // geschwärzt, jemand entscheidet: „Nummer entfernen“ oder „erledigt“ (Reiter Kontakte).
      for (const k of data.contacts) {
        if (!k.consent_revoked_at || k.consent_reviewed_at) continue;
        items.push({
          id: `emergency:consent-revoked-${k.id}`,
          severity: "warning",
          module: "emergency",
          customer,
          object: { type: "contact", label: `${k.name} (${c.name})`, url },
          problem: "Einwilligung widerrufen — Kontakt prüfen (Nummer für Kunden geschwärzt)",
          since: new Date(k.consent_revoked_at).toISOString(),
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Kontakt prüfen", url },
          actions: [{ label: "Kontakt prüfen", url }],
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
      // emergency-tiefe E4: Meldefristen offener Vorfälle — erscheinen in „Heute“ und der Glocke
      // (Vertrag 2.3: kind „frist“, dueAt = wann die Frist reißt bzw. seit wann sie fällig ist).
      items.push(...dutyAttentionItems(c, data, customer, url, now));
      // emergency-tiefe E6: jährliche Übung (kind „pruefung“ wie die Jahresprüfung).
      const ex = exerciseAttentionItem(c, data, customer, url, now);
      if (ex) items.push(ex);
    }
    res.json({ items });
  });

  // Fristen (Paket P17 fristen): jährliche Prüfung der Notfallkarte, „Gültig bis“ und jährliche Übung je
  // Kunde in der Normalform {kind, title, due, daysLeft, url, severity} (lib/deadlines.js). Ohne
  // `customer` über alle Kunden (Dashboard-Kachel); Kunden im Papierkorb fallen weg.
  app.get("/api/internal/deadlines", (req, res) => {
    if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
    const rawCustomer = String(req.query.customer || "").trim();
    if (rawCustomer && !/^[0-9a-f-]{8,64}$/i.test(rawCustomer)) return res.status(400).json({ error: "Ungültiger Kunde" });
    const rawDays = req.query.days === undefined ? "90" : String(req.query.days);
    const days = /^\d{1,3}$/.test(rawDays) ? Number(rawDays) : NaN;
    if (!(days >= 1 && days <= 365)) return res.status(400).json({ error: "days muss zwischen 1 und 365 liegen" });
    const now = Date.now();
    const rows = rawCustomer
      ? db.prepare("SELECT * FROM customers WHERE active = 1 AND central_id = ?").all(rawCustomer)
      : db.prepare("SELECT * FROM customers WHERE active = 1 AND central_id IS NOT NULL").all();
    const items = [];
    for (const c of rows) items.push(...deadlinesLib.deadlineItems({ customer: c, data: loadAll(c.id), now, baseUrl: PUBLIC_BASE_URL, days }));
    items.sort((x, y) => x.daysLeft - y.daysLeft || x.title.localeCompare(y.title, "de"));
    res.json({ items, days, customer: rawCustomer || null });
  });

  function dutyAttentionItems(c, data, customer, handbookUrl, now) {
    const out = [];
    // Review: kein festes Zeitfenster — ein Vorfall bleibt, solange eine Frist offen ist (z. B. die
    // NIS2-Abschlussmeldung einen Monat nach der Meldung). Erledigt ist eine Pflicht erst mit
    // Protokolleintrag („gemeldet“ oder begründet „nicht erforderlich“) oder Einschätzung „nein“.
    for (const inc of incQ.forCustomer.all(c.id)) {
      // Feinschliff A (E11): ein abgeschlossener Vorfall verschwindet aus „Heute“ — außer beim
      // Abschluss wurde bestätigt, dass offene Meldefristen weiterlaufen (duties_continue).
      if (inc.closed_at && !inc.duties_continue) continue;
      const clock = duties.dutyClock({ incident: inc, duties: data.duties, notifications: incQ.notifications.all(inc.id), profile: data.profile, now });
      const incUrl = inc.url || handbookUrl;
      for (const r of clock.rows) {
        if (!["offen", "ueberfaellig", "unverzueglich"].includes(r.state)) continue;
        const overdue = r.state === "ueberfaellig" || r.state === "unverzueglich";
        out.push({
          id: `emergency:meldefrist-${inc.id}-${r.key}`,
          severity: overdue || (r.remainingMs != null && r.remainingMs < 12 * duties.HOUR_MS) ? "critical" : "warning",
          module: "emergency",
          customer,
          object: { type: "incident", label: inc.title || `Vorfall ${inc.source_ref}`, url: incUrl },
          problem: `Meldefrist: ${r.label} (${r.deadlineText})${r.check ? " — Einschätzung prüfen" : ""}`,
          since: new Date(inc.aware_at).toISOString(),
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Vorfall öffnen", url: incUrl },
          actions: [{ label: "Vorfall öffnen", url: incUrl }, { label: "Notfallhandbuch", url: handbookUrl }],
          kind: "frist",
          dueAt: new Date(r.dueAt != null ? r.dueAt : inc.aware_at).toISOString(),
        });
      }
    }
    return out;
  }

  function exerciseAttentionItem(c, data, customer, url, now) {
    if (data.scenarios.length === 0) return null; // Handbuch noch nicht in Gebrauch
    const st = exercisesLib.exerciseStatus(data.exercises, data.scenarios, now);
    if (st.state === "ok") return null;
    const problem =
      st.state === "never"
        ? st.planned ? `Erste Notfallübung geplant am ${fmtDay(st.planned)}` : "Noch keine Notfallübung durchgeführt"
        : st.state === "due"
          ? `Notfallübung überfällig (zuletzt ${fmtDay(st.lastPerformed)})`
          : `Notfallübung fällig am ${fmtDay(st.nextDue)}`;
    const due = st.state === "never" ? st.planned : st.nextDue;
    return {
      id: `emergency:exercise-${c.id}`,
      severity: st.state === "due" ? "warning" : "info",
      module: "emergency",
      customer,
      object: { type: "handbook", label: `Notfallübung ${c.name}`, url },
      problem,
      since: st.lastPerformed ? new Date(`${st.lastPerformed}T00:00:00Z`).toISOString() : null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Öffnen", url },
      kind: "pruefung",
      dueAt: due ? new Date(`${due}T00:00:00Z`).toISOString() : null,
    };
  }

  // doku-Geräteakte (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 4): "Im Notfallplan"
  // für ein Gerät, das hier als System geführt wird -- source_key trägt genau den Geräteakte-
  // Schlüssel (g<id>/r<id>), mit dem ein aus doku übernommenes System hier ankam ("Aus doku
  // übernehmen", Paket K, oben). Dieselbe Auth/Antwortregel wie /summary oben.
  app.get("/api/internal/customers/:centralId/systems/by-source", (req, res) => {
    if (!customersAuthOk(req, ["doku"])) return res.status(404).json({ error: "Nicht gefunden" });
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
    if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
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

  // --- Vorfall-Modus in doku ↔ Meldepflichten (emergency-tiefe E4) ----------------------------------
  // doku meldet einen geöffneten Vorfall an (POST), zeigt Fristen-Uhr und Meldeprotokoll (GET) und
  // schreibt Kenntnisnahme/Einschätzung (PUT) und Meldungen (POST …/notifications). Review: EIGENES
  // Zugang nur für doku (Allowlist des Dienst-Tokens); jede Form von „nicht erlaubt“ ist 404. Der Kunde
  // kommt aus der zentralen Kennung im Pfad; ein Vorfall eines anderen Kunden ist über fremde
  // Kennungen nicht erreichbar (404). Wer gehandelt hat, schickt doku im Kopf X-Doku-Actor (dort
  // angemeldet und mit rmm.incident geprüft); emergency übernimmt ihn nur über den geprüften doku-Weg
  // und kennzeichnet ihn im Protokoll als „über doku: <Name>“ — ein Body-Feld zählt nicht.
  // Dienst-Token von doku.
  function incidentAuthOk(req) {
    return serviceAuth.authenticateService(req, { app: "emergency", allow: ["doku"] }).ok;
  }
  const internalJson = express.json({ limit: "32kb" });
  function internalCustomer(req, res) {
    if (!incidentAuthOk(req)) {
      res.status(404).json({ error: "Nicht gefunden" });
      return null;
    }
    const row = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row || !isActiveCustomer(row)) {
      res.status(404).json({ error: "Kunde nicht gefunden" });
      return null;
    }
    return row;
  }
  // → { name, label }: name = Person aus doku (Vorgabe für „gemeldet von“), label fürs Protokoll.
  function internalActor(req) {
    let name = "";
    try {
      // Nur vom legitimen Absender doku (Dienst-Token; im Übergang wie bisher).
      name = serviceAuth.trustCallerContext(req, ["doku"]) ? decodeURIComponent(req.header("X-Doku-Actor") || "") : "";
    } catch {
      name = "";
    }
    name = name.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 100);
    // "Dokumentation" statt Slug "doku" — Anzeigename aus APP_NAMES (shared/links.js), landet im
    // Änderungsprotokoll, server-seitig ohne Zugriff auf shared/ (eigenes Image).
    return { name, label: name ? `über Dokumentation: ${name}` : "über Dokumentation" };
  }
  const SOURCES = ["doku"];
  function internalIncident(req, res, customer) {
    if (!SOURCES.includes(req.params.source) || !/^[\w-]{1,64}$/.test(req.params.ref)) {
      res.status(404).json({ error: "Vorfall nicht gefunden" });
      return null;
    }
    const inc = incQ.bySource.get(req.params.source, req.params.ref);
    if (!inc || inc.customer_id !== customer.id) {
      res.status(404).json({ error: "Vorfall nicht gefunden", unknown: !inc });
      return null;
    }
    return inc;
  }
  const INCIDENT_PATH = "/api/internal/customers/:centralId/incidents/:source/:ref";

  app.post(INCIDENT_PATH, internalJson, (req, res) => {
    const customer = internalCustomer(req, res);
    if (!customer) return;
    if (!SOURCES.includes(req.params.source) || !/^[\w-]{1,64}$/.test(req.params.ref)) return res.status(404).json({ error: "Nicht gefunden" });
    const v = validateIncidentRegister(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const existing = incQ.bySource.get(req.params.source, req.params.ref);
    if (existing) {
      if (existing.customer_id !== customer.id) return res.status(409).json({ error: "Vorfall gehört zu einem anderen Kunden" });
      return res.json(incidentView(existing, customer));
    }
    const actor = internalActor(req);
    const inc = write(() => {
      const info = incQ.insert.run(customer.id, req.params.source, req.params.ref, v.value.title, v.value.url, v.value.opened_at, v.value.opened_at, actor.label, Date.now(), actor.label);
      logRevision(customer.id, null, `Vorfall angemeldet: ${v.value.title || req.params.ref} — Meldefristen laufen ab ${fmtStamp(v.value.opened_at)}`, { entity: "incident", entityId: Number(info.lastInsertRowid) }, actor.label);
      return incQ.byIdOnly.get(Number(info.lastInsertRowid));
    });
    res.status(201).json(incidentView(inc, customer));
  });

  app.get(INCIDENT_PATH, (req, res) => {
    const customer = internalCustomer(req, res);
    if (!customer) return;
    const inc = internalIncident(req, res, customer);
    if (!inc) return;
    res.json(incidentView(inc, customer));
  });

  app.put(INCIDENT_PATH, internalJson, (req, res) => {
    const customer = internalCustomer(req, res);
    if (!customer) return;
    const inc = internalIncident(req, res, customer);
    if (!inc) return;
    const v = validateIncidentUpdate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const updated = updateIncident(inc, v.value, null, internalActor(req).label);
    res.json(incidentView(updated, customer));
  });

  app.post(`${INCIDENT_PATH}/notifications`, internalJson, (req, res) => {
    const customer = internalCustomer(req, res);
    if (!customer) return;
    const inc = internalIncident(req, res, customer);
    if (!inc) return;
    const actor = internalActor(req);
    const r = addNotification(inc, req.body, null, actor.label, actor.name);
    if (r.error) return res.status(400).json({ error: r.error });
    res.status(201).json(incidentView(incQ.byIdOnly.get(inc.id), customer));
  });

  // Feinschliff A (E11): doku meldet den Abschluss des Vorfalls. { closedAt (ms), continueDuties }
  //   - continueDuties true: beim Abschluss waren Meldefristen offen und es wurde bestätigt, dass
  //     sie weiterlaufen → offene Fristen bleiben in „Heute“.
  //   - false: der Vorfall verschwindet aus „Heute“.
  //   - nicht angegeben (Nachzug abgeschlossener Vorfälle beim Start von doku): wurde der Vorfall
  //     hier erst NACH seinem Abschluss angemeldet (Lesezugriff auf einen Altfall), zählt er nicht;
  //     sonst vorsichtshalber „laufen weiter“.
  // Idempotent: ein schon abgeschlossener Vorfall bleibt, wie er ist. Unbekannt → 404 (kein Anlegen).
  app.post(`${INCIDENT_PATH}/close`, internalJson, (req, res) => {
    const customer = internalCustomer(req, res);
    if (!customer) return;
    const inc = internalIncident(req, res, customer);
    if (!inc) return;
    const b = req.body || {};
    const closedAt = Number(b.closedAt);
    if (!Number.isFinite(closedAt) || closedAt <= 0) return res.status(400).json({ error: "closedAt fehlt" });
    if (b.continueDuties !== undefined && typeof b.continueDuties !== "boolean") return res.status(400).json({ error: "continueDuties muss ein Wahrheitswert sein" });
    if (inc.closed_at) return res.json({ ...incidentView(inc, customer), alreadyClosed: true });
    const cont = b.continueDuties === undefined ? inc.created_at <= closedAt : b.continueDuties;
    const actor = internalActor(req);
    const updated = write(() => {
      incQ.close.run(Math.round(closedAt), actor.label, cont ? 1 : 0, inc.id);
      logRevision(customer.id, null, `Vorfall abgeschlossen: ${inc.title || inc.source_ref}${cont ? " — offene Meldefristen laufen weiter" : ""}`, { entity: "incident", entityId: inc.id }, actor.label);
      return incQ.byIdOnly.get(inc.id);
    });
    res.json(incidentView(updated, customer));
  });

  // --- Kundenportal: Notfallkarte und Handbuch (Tiefe-Runde portal-inhalte, Audit A5 E3) ----------
  // Dienst-Token von portal plus der von customers
  // signierte Kontext (X-Portal-Context, lib/portal-context.js, PORTAL_CONTEXT_SECRET). Sichtbar
  // NUR: Kontakte mit Zugang „alle Tickets“ (Geschäftsführung/IT-Verantwortliche), Kunde aktiv,
  // Schalter „Im Kundenportal zeigen“ am Handbuch an (handbook_meta.portal_visible, Vorgabe aus)
  // UND es gibt eine freigegebene Fassung -- geliefert wird ausschließlich deren festgeschriebener
  // Stand, nie der Entwurf, nie das Änderungsprotokoll mit Mitarbeiternamen. Jede Form von „nicht
  // berechtigt“ ist 404 bzw. {available:false}.
  const PORTAL_CONTEXT_SECRET = process.env.PORTAL_CONTEXT_SECRET || "";
  const portalContext = require("@emha/stack-core/portal-context");
  // Dienst-Token von portal.
  function portalAuthOk(req) {
    return serviceAuth.authenticateService(req, { app: "emergency", allow: ["portal"] }).ok;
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
    // E13: Nummern mit entzogener Einwilligung zeigt das Portal auch aus der Freigabe nicht mehr.
    return { row, snap: staffConsent.redactContacts(snap, releaseRedactionIds(row.customer_id)) };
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
      // Re-Audit S3 (niedrig): das Portal zeigte eine abgelaufene Fassung ohne Warnwort. Zustand wie
      // in der Console (lib/reminders.js): expired | expiring | ok | missing.
      validity: validityState(meta.valid_until || null).state,
      // emergency-tiefe E4: Alarmierungsstufen der freigegebenen Fassung (nur festgelegte Stufen,
      // Kette mit Rolle/Name/Telefon/Erreichbarkeit — nie E-Mail oder Notizen der Kontakte).
      alarmLevels: (Array.isArray(snap.alarm) ? snap.alarm : [])
        .filter((l) => l.defined)
        .map((l) => ({
          level: l.level,
          label: ALARM_LEVEL_LABELS[l.level] || l.level,
          criteria: l.criteria || "",
          decidedBy: l.decidedBy || "",
          chain: (l.chain || []).map((c) => ({ role: c.role || "", name: c.name || "", phone: c.phone || "", availability: c.availability || "", reachMinutes: c.reachMinutes ?? null })),
        })),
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
      ...pdfPartsOf(snap, row.released_at),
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

  // App-Sperre (Caddy → emergency): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use(appLock(INTERNAL_SECRET));
  app.set("trust proxy", true);
  app.use(sameOriginGuard());
  app.use(express.json({ limit: "256kb" }));
  // Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
  // allen Routen; fail-closed: ohne Auskunft von settings (nach Cache) 503 statt Standardrechten.
  app.use(perms.middleware(PERM_RULES));
  // Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
  app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "emergency", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username") }));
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
      // emergency-tiefe: Auswahllisten für Einstufung, Meldepflichten, Alarmierung, BIA, Übungen.
      disclaimer: duties.DISCLAIMER,
      nis2Classes: duties.NIS2_CLASS_LABELS,
      dpaAuthorities: duties.DPA_AUTHORITIES,
      triggers: duties.TRIGGER_LABELS,
      personalData: duties.PERSONAL_DATA_LABELS,
      significant: duties.SIGNIFICANT_LABELS,
      outcomes: duties.OUTCOME_LABELS,
      alarmLevels: ALARM_LEVEL_LABELS,
      exerciseKinds: exercisesLib.EXERCISE_KIND_LABELS,
      exerciseResults: exercisesLib.EXERCISE_RESULT_LABELS,
      impactLabels: bia.IMPACT_LABELS,
      impactLevels: bia.IMPACT_LEVELS,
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
    // Inhaltliche Änderungen (nicht: PDF-Export, Freigabe selbst, Übungen, Vorfälle) seit einem Zeitpunkt.
    contentRevisionsSince: db.prepare(
      "SELECT COUNT(*) AS n FROM revisions WHERE customer_id = ? AND created_at > ? AND entity IN ('customer','contact','system','scenario','meta','order','import','profile','duty','alarm','process')"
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

  const content = createContentLoader(db);
  function contactRow(r) {
    return { ...r, is_primary: !!r.is_primary };
  }
  function metaRow(customerId) {
    return content.meta(customerId);
  }
  // Ganzer Inhalt (lib/content.js) plus Freigabestatus. Seit emergency-tiefe auch Einstufung,
  // Meldepflichten, Alarmierung, Geschäftsprozesse und Übungen.
  function loadAll(customerId) {
    const data = content.load(customerId);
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
  // actorOverride: Name aus einem internen Aufruf (doku-Vorfall-Modus), dort gibt es keinen
  // Authentik-Kopf dieser App.
  function logRevision(customerId, req, summary, { entity = "", entityId = null, before = null, after = null } = {}, actorOverride = null) {
    const actor = actorOverride || (req ? actorOf(req) : "System");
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
  const SYSTEM_LOG_FIELDS = [...releases.SYSTEM_FIELDS, "backup_interval_hours"];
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
  function fmtStamp(ts) {
    return new Date(ts).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" });
  }

  // --- Vorfälle: Fristen-Uhr und Meldeprotokoll (emergency-tiefe E4) ------------------------------
  const incQ = {
    bySource: db.prepare("SELECT * FROM incidents WHERE source = ? AND source_ref = ?"),
    byIdOnly: db.prepare("SELECT * FROM incidents WHERE id = ?"),
    byId: db.prepare("SELECT * FROM incidents WHERE id = ? AND customer_id = ?"),
    list: db.prepare("SELECT * FROM incidents WHERE customer_id = ? ORDER BY aware_at DESC, id DESC LIMIT 100"),
    forCustomer: db.prepare("SELECT * FROM incidents WHERE customer_id = ? ORDER BY aware_at DESC LIMIT 500"),
    insert: db.prepare(
      `INSERT INTO incidents (customer_id, source, source_ref, title, url, opened_at, aware_at, aware_set_by, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    notifications: db.prepare("SELECT * FROM incident_notifications WHERE incident_id = ? ORDER BY reported_at DESC, id DESC"),
    close: db.prepare("UPDATE incidents SET closed_at = ?, closed_by = ?, duties_continue = ? WHERE id = ? AND closed_at IS NULL"),
    insertNotification: db.prepare(
      `INSERT INTO incident_notifications (incident_id, duty_key, outcome, recipient, channel, reference, note, reported_at, reported_by, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
  };
  const INCIDENT_FIELDS = ["aware_at", "personal_data", "significant"];

  function customerUrl(c) {
    return c.central_id ? `${PUBLIC_BASE_URL}/#/kunden?customer=${encodeURIComponent(c.central_id)}` : `${PUBLIC_BASE_URL}/#/kunden/${c.id}`;
  }
  // Alles, was doku und die eigene Oberfläche zu einem Vorfall zeigen.
  function incidentView(inc, customer, now = Date.now()) {
    const data = content.load(customer.id);
    const notes = incQ.notifications.all(inc.id);
    const clock = duties.dutyClock({ incident: inc, duties: data.duties, notifications: notes, profile: data.profile, now });
    const labelOf = new Map(duties.effectiveDuties(data.duties).map((d) => [d.key, d.label]));
    return {
      disclaimer: duties.DISCLAIMER,
      handbookUrl: customerUrl(customer),
      profile: duties.profileSummary(data.profile),
      incident: {
        id: inc.id,
        source: inc.source,
        ref: inc.source_ref,
        title: inc.title,
        url: inc.url,
        openedAt: inc.opened_at,
        awareAt: inc.aware_at,
        awareSetBy: inc.aware_set_by,
        awareSetAt: inc.aware_set_at,
        personalData: inc.personal_data,
        significant: inc.significant,
        closedAt: inc.closed_at || null,
        closedBy: inc.closed_by || "",
        continueDuties: !!inc.duties_continue,
      },
      clock,
      log: notes.map((n) => ({
        id: n.id,
        dutyKey: n.duty_key,
        dutyLabel: labelOf.get(n.duty_key) || n.duty_key,
        outcome: n.outcome,
        outcomeLabel: duties.OUTCOME_LABELS[n.outcome] || n.outcome,
        recipient: n.recipient,
        channel: n.channel,
        reference: n.reference,
        note: n.note,
        reportedAt: n.reported_at,
        reportedBy: n.reported_by,
        createdAt: n.created_at,
        createdBy: n.created_by,
      })),
      // Nur Pflichten, die in diesem Vorfall zählen, sind im Meldeprotokoll auswählbar.
      loggable: clock.rows.map((r) => ({ key: r.key, label: r.label, recipient: r.recipient, channel: r.channel })),
      labels: { personalData: duties.PERSONAL_DATA_LABELS, significant: duties.SIGNIFICANT_LABELS, outcomes: duties.OUTCOME_LABELS },
    };
  }
  function updateIncident(inc, value, req, actorOverride = null) {
    return write(() => {
      const next = { ...inc, ...value };
      const awareChanged = value.aware_at != null && value.aware_at !== inc.aware_at;
      db.prepare(
        `UPDATE incidents SET aware_at = ?, personal_data = ?, significant = ?${awareChanged ? ", aware_set_by = ?, aware_set_at = ?" : ""} WHERE id = ?`
      ).run(...[next.aware_at, next.personal_data, next.significant, ...(awareChanged ? [actorOverride || actorOf(req), Date.now()] : []), inc.id]);
      const diff = diffFields(inc, next, INCIDENT_FIELDS);
      if (diff.before && Object.keys(diff.before).length) {
        const parts = [];
        if (awareChanged) parts.push(`Kenntnisnahme ${fmtStamp(next.aware_at)}`);
        if (next.personal_data !== inc.personal_data) parts.push(`personenbezogene Daten: ${duties.PERSONAL_DATA_LABELS[next.personal_data]}`);
        if (next.significant !== inc.significant) parts.push(`erheblich (NIS2): ${duties.SIGNIFICANT_LABELS[next.significant]}`);
        logRevision(inc.customer_id, req, `Vorfall ${inc.title || inc.source_ref}: ${parts.join(", ")}`, { entity: "incident", entityId: inc.id, ...diff }, actorOverride);
      }
      return incQ.byIdOnly.get(inc.id);
    });
  }
  // personName: Vorgabe für „gemeldet von“ (ohne Kennzeichnung), actorOverride fürs Protokoll.
  function addNotification(inc, body, req, actorOverride = null, personName = null) {
    const data = content.load(inc.customer_id);
    const keys = duties.effectiveDuties(data.duties).map((d) => d.key);
    const v = validateNotification(body, keys);
    if (v.error) return v;
    const actor = actorOverride || actorOf(req);
    const n = v.value;
    write(() => {
      const info = incQ.insertNotification.run(inc.id, n.duty_key, n.outcome, n.recipient, n.channel, n.reference, n.note, n.reported_at, n.reported_by || personName || actor, Date.now(), actor);
      const label = (duties.effectiveDuties(data.duties).find((d) => d.key === n.duty_key) || {}).label || n.duty_key;
      logRevision(
        inc.customer_id, req,
        n.outcome === "gemeldet"
          ? `Vorfall ${inc.title || inc.source_ref}: ${label} gemeldet an ${n.recipient} am ${fmtStamp(n.reported_at)}${n.reference ? ` (Az. ${n.reference})` : ""}`
          : `Vorfall ${inc.title || inc.source_ref}: ${label} nicht erforderlich — ${n.note}`,
        { entity: "incident", entityId: inc.id, after: { meldung: Number(info.lastInsertRowid), pflicht: n.duty_key, ergebnis: n.outcome } },
        actorOverride
      );
    });
    return { ok: true };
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
    db.prepare("DELETE FROM consent_redactions WHERE customer_id = ?").run(req.customer.id);
    res.json({ ok: true });
  });

  // --- Kolleg:innen aus „Mein Konto" (profile, Re-Audit S4) --------------------------------------
  // Nur lesend und nur, wer in profile der Übernahme ins Notfallhandbuch zugestimmt hat
  // (notfall_freigabe). Die Oberfläche kopiert die Werte in einen normalen Kontakt — es entsteht
  // keine Verknüpfung, eine spätere Änderung im Profil wirkt hier nicht. Dasselbe Geheimnis wie
  // der Kundenstamm-Abgleich; ohne es oder ohne erreichbares profile: leere Liste.
  const PROFILE_URL = (process.env.PROFILE_URL || "http://profile:3000").replace(/\/+$/, "");
  // Feinschliff A (E13): der Kontakt merkt sich seitdem die Person (source_username); zieht sie die
  // Einwilligung zurück, entfernt der Abgleich unten die kopierten Nummern (lib/staff-consent.js).
  async function fetchStaffContacts({ limit = 200 } = {}) {
    if (!SERVICE_READY) return { available: false, contacts: [] };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const r = await serviceAuth.serviceFetch("profile", `${PROFILE_URL}/api/internal/staff-contacts`, {
        iss: "emergency",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!r.ok) return { available: false, contacts: [] };
      const data = await r.json();
      if (!data || !Array.isArray(data.contacts)) return { available: false, contacts: [] };
      const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
      const contacts = data.contacts.slice(0, limit).map((c) => ({
        username: str(c && c.username, 150),
        name: str(c && c.name, 120),
        email: str(c && c.email, 200),
        telefon: str(c && c.telefon, 40),
        mobil: str(c && c.mobil, 40),
      })).filter((c) => c.username && (c.telefon || c.mobil));
      return { available: true, contacts };
    } catch {
      return { available: false, contacts: [] };
    } finally {
      clearTimeout(timer);
    }
  }
  app.get("/api/staff-contacts", async (req, res) => {
    res.json(await fetchStaffContacts());
  });

  // Einwilligungs-Abgleich (E13): täglich (start() unten) und nach Bedarf in Tests. Nur MARKIEREN,
  // nie Nummern ändern: fehlt die Zustimmung, bekommt der Kontakt consent_revoked_at (für Kunden
  // geschwärzt, Punkt in „Heute“); stimmt die Person wieder zu, fällt die Markierung weg. Ist profile
  // nicht erreichbar, passiert nichts. Beides steht im Änderungsprotokoll.
  const consentQ = {
    linked: db.prepare("SELECT * FROM contacts WHERE source_username <> ''"),
    revokedIds: db.prepare("SELECT id FROM contacts WHERE customer_id = ? AND consent_revoked_at IS NOT NULL"),
    mark: db.prepare("UPDATE contacts SET consent_revoked_at = ?, consent_reviewed_at = NULL WHERE id = ?"),
    unmark: db.prepare("UPDATE contacts SET consent_revoked_at = NULL, consent_reviewed_at = NULL WHERE id = ?"),
    // Audit E5 (migrations/202612022100_consent_redactions.sql): gelöscht oder ohne erneute
    // Einwilligung entmarkiert — freigegebene Fassungen schwärzen weiter.
    keptIds: db.prepare("SELECT contact_id FROM consent_redactions WHERE customer_id = ?"),
    keep: db.prepare("INSERT OR IGNORE INTO consent_redactions (customer_id, contact_id, source_username, created_at) VALUES (?, ?, ?, ?)"),
    release: db.prepare("DELETE FROM consent_redactions WHERE contact_id = ?"),
  };
  function revokedContactIds(customerId) {
    return new Set(consentQ.revokedIds.all(customerId).map((r) => r.id));
  }
  // Für FREIGEGEBENE Fassungen (Portal, PDF einer Freigabe): live markierte Kontakte plus die
  // gemerkten. Der aktuelle Stand bleibt bei revokedContactIds — dort steht nach einer Änderung
  // die neue Nummer, die der Bearbeiter bewusst eingetragen hat.
  function releaseRedactionIds(customerId) {
    const ids = revokedContactIds(customerId);
    for (const r of consentQ.keptIds.all(customerId)) ids.add(r.contact_id);
    return ids;
  }
  // Nur innerhalb von write() aufrufen.
  function keepRedaction(contact, now = Date.now()) {
    if (contact && contact.consent_revoked_at) consentQ.keep.run(contact.customer_id, contact.id, contact.source_username || "", now);
  }
  async function runStaffConsentSync({ now = Date.now() } = {}) {
    const staff = await fetchStaffContacts({ limit: 5000 });
    if (!staff.available) return { checked: false, marked: 0, unmarked: 0 };
    const consenting = new Set(staff.contacts.map((c) => c.username));
    const { mark, unmark } = staffConsent.planConsentChanges(consentQ.linked.all(), consenting);
    for (const c of mark) {
      write(() => {
        consentQ.mark.run(now, c.id);
        logRevision(c.customer_id, null, `Einwilligung widerrufen („Mein Profil“): Nummern von ${quoted(c.name)} für Kunden geschwärzt — Kontakt prüfen`, { entity: "contact", entityId: c.id }, "System (Einwilligungs-Abgleich)");
      });
    }
    for (const c of unmark) {
      write(() => {
        consentQ.unmark.run(c.id);
        consentQ.release.run(c.id); // erneute Einwilligung: auch alte Fassungen wieder ungeschwärzt
        logRevision(c.customer_id, null, `Einwilligung erneut erteilt („Mein Profil“): Nummern von ${quoted(c.name)} wieder sichtbar`, { entity: "contact", entityId: c.id }, "System (Einwilligungs-Abgleich)");
      });
    }
    if (mark.length || unmark.length) console.log(`emergency: Einwilligungs-Abgleich — ${mark.length} markiert, ${unmark.length} Markierung(en) aufgehoben`);
    return { checked: true, marked: mark.length, unmarked: unmark.length };
  }
  app.runStaffConsentSync = runStaffConsentSync;

  // --- Kontakte -------------------------------------------------------------------------------
  app.get("/api/customers/:id/contacts", loadCustomer, (req, res) => {
    res.json({ contacts: q.contacts.all(req.customer.id).map(contactRow) });
  });

  app.post("/api/customers/:id/contacts", loadCustomer, (req, res) => {
    const v = validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const src = staffConsent.sourceUsernameOf(req.body);
    if (src.error) return res.status(400).json({ error: src.error });
    const c = v.value;
    const id = write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM contacts WHERE customer_id = ?").get(req.customer.id).n;
      const info = db
        .prepare("INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary, source_username) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(req.customer.id, c.role, c.name, c.phone, c.phone_alt, c.email, c.availability, next, c.is_primary, src.value || "");
      logRevision(req.customer.id, req, `Kontakt ${quoted(c.name)} angelegt`, { entity: "contact", entityId: Number(info.lastInsertRowid), ...diffFields(null, c, releases.CONTACT_FIELDS) });
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  app.put("/api/customers/:id/contacts/:cid", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    const v = validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const src = staffConsent.sourceUsernameOf(req.body);
    if (src.error) return res.status(400).json({ error: src.error });
    const c = v.value;
    // E13: neu aus dem Mitarbeiterprofil übernommen → Verknüpfung setzen (Markierung weg). Nummer
    // eines übernommenen Kontakts von Hand geändert → ab jetzt ein normaler Kontakt ohne Verknüpfung
    // (und ohne Markierung). Andere Änderungen lassen Verknüpfung und Markierung stehen.
    let source = req.child.source_username || "";
    let revokedAt = req.child.consent_revoked_at || null;
    let reviewedAt = req.child.consent_reviewed_at || null;
    const phoneChanged = String(c.phone || "") !== String(req.child.phone || "") || String(c.phone_alt || "") !== String(req.child.phone_alt || "");
    if (src.value !== undefined || (source && phoneChanged)) {
      source = src.value !== undefined ? src.value : "";
      revokedAt = null;
      reviewedAt = null;
    }
    write(() => {
      if (!revokedAt) keepRedaction(req.child);
      db.prepare("UPDATE contacts SET role = ?, name = ?, phone = ?, phone_alt = ?, email = ?, availability = ?, is_primary = ?, source_username = ?, consent_revoked_at = ?, consent_reviewed_at = ? WHERE id = ?")
        .run(c.role, c.name, c.phone, c.phone_alt, c.email, c.availability, c.is_primary, source, revokedAt, reviewedAt, req.child.id);
      logRevision(req.customer.id, req, `Kontakt ${quoted(c.name)} geändert`, { entity: "contact", entityId: req.child.id, ...diffFields(req.child, c, releases.CONTACT_FIELDS) });
    });
    res.json({ ok: true });
  });

  // E13: Aktionen zu einem Kontakt mit widerrufener Einwilligung (Recht emergency.bearbeiten).
  // „Nummer entfernen“ leert Telefon und Telefon (alternativ) — der alte Wert steht im
  // Änderungsprotokoll; „erledigt“ nimmt den Punkt aus „Heute“. Die Schwärzung für Kunden bleibt,
  // solange die Einwilligung fehlt.
  app.post("/api/customers/:id/contacts/:cid/consent/:action", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    const k = req.child;
    if (!k.consent_revoked_at) return res.status(409).json({ error: "Für diesen Kontakt ist keine Einwilligung widerrufen" });
    const now = Date.now();
    if (req.params.action === "remove-number") {
      write(() => {
        db.prepare("UPDATE contacts SET phone = '', phone_alt = '', consent_reviewed_at = ? WHERE id = ?").run(now, k.id);
        logRevision(req.customer.id, req, `Nummern von ${quoted(k.name)} entfernt (Einwilligung widerrufen)`, {
          entity: "contact", entityId: k.id, ...diffFields(k, { ...k, phone: "", phone_alt: "" }, ["phone", "phone_alt"]),
        });
      });
    } else if (req.params.action === "done") {
      write(() => {
        db.prepare("UPDATE contacts SET consent_reviewed_at = ? WHERE id = ?").run(now, k.id);
        logRevision(req.customer.id, req, `Widerrufene Einwilligung von ${quoted(k.name)} geprüft — erledigt (Nummer bleibt für Kunden geschwärzt)`, { entity: "contact", entityId: k.id });
      });
    } else {
      return res.status(404).json({ error: "Nicht gefunden" });
    }
    res.json({ contact: contactRow(q.contact.get(k.id, req.customer.id)) });
  });

  app.delete("/api/customers/:id/contacts/:cid", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    write(() => {
      keepRedaction(req.child);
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
          `INSERT INTO systems (customer_id, name, kind, criticality, location, depends_on, restart_order, recovery_steps, rto_hours, rpo_hours, backup_location, notes, backup_interval_hours)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(req.customer.id, s.name, s.kind, s.criticality, s.location, s.depends_on, s.restart_order, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes, s.backup_interval_hours);
      logRevision(req.customer.id, req, `System ${quoted(s.name)} angelegt`, { entity: "system", entityId: Number(info.lastInsertRowid), ...diffFields(null, s, SYSTEM_LOG_FIELDS) });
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
        `UPDATE systems SET name = ?, kind = ?, criticality = ?, location = ?, depends_on = ?, restart_order = ?, recovery_steps = ?, rto_hours = ?, rpo_hours = ?, backup_location = ?, notes = ?, backup_interval_hours = ? WHERE id = ?`
      ).run(s.name, s.kind, s.criticality, s.location, s.depends_on, s.restart_order, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes, s.backup_interval_hours, req.child.id);
      logRevision(req.customer.id, req, `System ${quoted(s.name)} geändert`, { entity: "system", entityId: req.child.id, ...diffFields(req.child, s, [...SYSTEM_LOG_FIELDS, "restart_order"]) });
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/systems/:sid", loadCustomer, childOf(q.system, "sid", "System"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM systems WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `System ${quoted(req.child.name)} gelöscht`, { entity: "system", entityId: req.child.id, ...diffFields(req.child, null, SYSTEM_LOG_FIELDS) });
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

  // --- Einstufung und Meldepflicht-Matrix (emergency-tiefe E4) ------------------------------------
  const PROFILE_LOG_FIELDS = releases.PROFILE_FIELDS;
  const DUTY_LOG_FIELDS = ["label", "recipient", "legal_basis", "deadline_hours", "deadline_rule", "trigger", "channel", "notes", "active"];
  const dutyQ = {
    list: db.prepare("SELECT * FROM notification_duties WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    one: db.prepare("SELECT * FROM notification_duties WHERE id = ? AND customer_id = ?"),
    insert: db.prepare(
      `INSERT INTO notification_duties (customer_id, key, label, recipient, legal_basis, deadline_hours, deadline_rule, trigger_kind, channel, notes, active, order_index)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
  };
  function dutiesPayload(customerId) {
    const d = content.load(customerId);
    return {
      disclaimer: duties.DISCLAIMER,
      profile: d.profile,
      summary: duties.profileSummary(d.profile),
      matrix: duties.dutyMatrix(d.profile, d.duties),
      customMatrix: d.duties.length > 0,
      duties: d.duties,
    };
  }

  app.get("/api/customers/:id/profile", loadCustomer, (req, res) => {
    res.json(dutiesPayload(req.customer.id));
  });

  app.put("/api/customers/:id/profile", loadCustomer, (req, res) => {
    const v = validateProfile(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    write(() => {
      const before = content.load(req.customer.id).profile;
      if (before) {
        db.prepare(
          `UPDATE notification_profile SET nis2_class = ?, kritis = ?, dpa_state = ?, dpa_contact = ?, insurer = ?, insurance_policy = ?, insurance_hotline = ?,
             insurance_deadline_hours = ?, notes = ?, updated_at = ?, updated_by = ? WHERE id = ?`
        ).run(p.nis2_class, p.kritis, p.dpa_state, p.dpa_contact, p.insurer, p.insurance_policy, p.insurance_hotline, p.insurance_deadline_hours, p.notes, Date.now(), actorOf(req), before.id);
      } else {
        db.prepare(
          `INSERT INTO notification_profile (customer_id, nis2_class, kritis, dpa_state, dpa_contact, insurer, insurance_policy, insurance_hotline, insurance_deadline_hours, notes, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(req.customer.id, p.nis2_class, p.kritis, p.dpa_state, p.dpa_contact, p.insurer, p.insurance_policy, p.insurance_hotline, p.insurance_deadline_hours, p.notes, Date.now(), actorOf(req));
      }
      logRevision(req.customer.id, req, `Einstufung Meldepflichten geändert (NIS2: ${duties.NIS2_CLASS_LABELS[p.nis2_class]}${p.kritis ? ", KRITIS" : ""})`, { entity: "profile", ...diffFields(before, p, PROFILE_LOG_FIELDS) });
    });
    res.json(dutiesPayload(req.customer.id));
  });

  // Standard-Matrix übernehmen (idempotent): legt nur Pflichten an, deren Kennung noch fehlt.
  app.post("/api/customers/:id/duties/from-standard", loadCustomer, (req, res) => {
    const created = write(() => {
      const existing = new Set(dutyQ.list.all(req.customer.id).map((d) => d.key));
      let next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM notification_duties WHERE customer_id = ?").get(req.customer.id).n;
      const keys = [];
      for (const d of duties.STANDARD_DUTIES) {
        if (existing.has(d.key)) continue;
        dutyQ.insert.run(req.customer.id, d.key, d.label, d.recipient, d.legal_basis, d.deadline_hours, d.deadline_rule, d.trigger, d.channel, d.notes, 1, next++);
        keys.push(d.key);
      }
      if (keys.length) logRevision(req.customer.id, req, `Standard-Meldepflichten übernommen (${keys.length})`, { entity: "duty", after: { pflichten: keys } });
      return keys;
    });
    res.status(created.length ? 201 : 200).json({ created: created.length, ...dutiesPayload(req.customer.id) });
  });

  app.post("/api/customers/:id/duties", loadCustomer, (req, res) => {
    const v = validateDuty(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const d = v.value;
    write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM notification_duties WHERE customer_id = ?").get(req.customer.id).n;
      const key = `eigene-${crypto.randomBytes(4).toString("hex")}`;
      const info = dutyQ.insert.run(req.customer.id, key, d.label, d.recipient, d.legal_basis, d.deadline_hours, d.deadline_rule, d.trigger, d.channel, d.notes, d.active, next);
      logRevision(req.customer.id, req, `Meldepflicht ${quoted(d.label)} angelegt`, { entity: "duty", entityId: Number(info.lastInsertRowid), ...diffFields(null, d, DUTY_LOG_FIELDS) });
    });
    res.status(201).json(dutiesPayload(req.customer.id));
  });

  function loadDuty(req, res, next) {
    const id = Number(req.params.did);
    const row = Number.isInteger(id) ? dutyQ.one.get(id, req.customer.id) : null;
    if (!row) return res.status(404).json({ error: "Meldepflicht nicht gefunden" });
    req.child = { ...row, trigger: row.trigger_kind };
    next();
  }

  app.put("/api/customers/:id/duties/:did", loadCustomer, loadDuty, (req, res) => {
    const v = validateDuty(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const d = v.value;
    write(() => {
      db.prepare(
        `UPDATE notification_duties SET label = ?, recipient = ?, legal_basis = ?, deadline_hours = ?, deadline_rule = ?, trigger_kind = ?, channel = ?, notes = ?, active = ? WHERE id = ?`
      ).run(d.label, d.recipient, d.legal_basis, d.deadline_hours, d.deadline_rule, d.trigger, d.channel, d.notes, d.active, req.child.id);
      logRevision(req.customer.id, req, `Meldepflicht ${quoted(d.label)} geändert`, { entity: "duty", entityId: req.child.id, ...diffFields(req.child, d, DUTY_LOG_FIELDS) });
    });
    res.json(dutiesPayload(req.customer.id));
  });

  app.delete("/api/customers/:id/duties/:did", loadCustomer, loadDuty, (req, res) => {
    write(() => {
      db.prepare("DELETE FROM notification_duties WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Meldepflicht ${quoted(req.child.label)} gelöscht`, { entity: "duty", entityId: req.child.id, ...diffFields(req.child, null, DUTY_LOG_FIELDS) });
    });
    res.json(dutiesPayload(req.customer.id));
  });

  // --- Alarmierungsstufen (emergency-tiefe E4) --------------------------------------------------------
  function alarmPayload(customerId) {
    const d = content.load(customerId);
    return { levels: d.alarm, labels: ALARM_LEVEL_LABELS, defaults: DEFAULT_ALARM_LEVELS };
  }
  function alarmLogValue(level) {
    if (!level) return null;
    return {
      kriterien: level.criteria || null,
      entscheidung: level.decidedBy || null,
      massnahmen: level.actions || null,
      kette: level.chain.map((c) => `${c.name}${c.reachMinutes != null ? ` (${c.reachMinutes} min)` : ""}`),
    };
  }

  app.get("/api/customers/:id/alarm", loadCustomer, (req, res) => {
    res.json(alarmPayload(req.customer.id));
  });

  // Vorlagen für nicht festgelegte Stufen (idempotent, Kette bleibt leer — die kennt nur der Kunde).
  app.post("/api/customers/:id/alarm/from-template", loadCustomer, (req, res) => {
    const created = write(() => {
      const have = new Set(content.load(req.customer.id).alarmLevels.map((l) => l.level));
      const levels = [];
      for (const key of ALARM_LEVELS) {
        if (have.has(key)) continue;
        const t = DEFAULT_ALARM_LEVELS[key];
        db.prepare("INSERT INTO alarm_levels (customer_id, level, criteria, decided_by, actions) VALUES (?, ?, ?, ?, ?)").run(req.customer.id, key, t.criteria, t.decided_by, t.actions);
        levels.push(ALARM_LEVEL_LABELS[key]);
      }
      if (levels.length) logRevision(req.customer.id, req, `Alarmierungsstufen aus Vorlage angelegt (${levels.join(", ")})`, { entity: "alarm", after: { stufen: levels } });
      return levels;
    });
    res.status(created.length ? 201 : 200).json({ created: created.length, ...alarmPayload(req.customer.id) });
  });

  app.put("/api/customers/:id/alarm/:level", loadCustomer, (req, res) => {
    const level = String(req.params.level);
    if (!ALARM_LEVELS.includes(level)) return res.status(404).json({ error: "Stufe nicht gefunden" });
    const contactIds = q.contacts.all(req.customer.id).map((c) => c.id);
    const v = validateAlarmLevel(req.body, contactIds);
    if (v.error) return res.status(400).json({ error: v.error });
    write(() => {
      const before = content.load(req.customer.id).alarm.find((l) => l.level === level);
      db.prepare("DELETE FROM alarm_levels WHERE customer_id = ? AND level = ?").run(req.customer.id, level);
      db.prepare("DELETE FROM alarm_chain WHERE customer_id = ? AND level = ?").run(req.customer.id, level);
      db.prepare("INSERT INTO alarm_levels (customer_id, level, criteria, decided_by, actions) VALUES (?, ?, ?, ?, ?)").run(req.customer.id, level, v.value.criteria, v.value.decided_by, v.value.actions);
      const ins = db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id, order_index, reach_minutes, note) VALUES (?, ?, ?, ?, ?, ?)");
      v.value.chain.forEach((c, i) => ins.run(req.customer.id, level, c.contactId, i, c.reachMinutes, c.note));
      const after = content.load(req.customer.id).alarm.find((l) => l.level === level);
      const d = diffFields(before && before.defined ? alarmLogValue(before) : null, alarmLogValue(after), ["kriterien", "entscheidung", "massnahmen", "kette"]);
      logRevision(req.customer.id, req, `Alarmierungsstufe ${quoted(ALARM_LEVEL_LABELS[level])} geändert`, { entity: "alarm", ...d });
    });
    res.json(alarmPayload(req.customer.id));
  });

  // --- Geschäftsprozesse / BIA light (emergency-tiefe E5) --------------------------------------------
  const processQ = {
    one: db.prepare("SELECT * FROM processes WHERE id = ? AND customer_id = ?"),
    insert: db.prepare(
      `INSERT INTO processes (customer_id, name, owner_contact_id, criticality, mtpd_hours, rto_target_hours, rpo_target_hours, emergency_operation,
         impact_finance, impact_legal, impact_reputation, impact_operations, notes, order_index)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    update: db.prepare(
      `UPDATE processes SET name = ?, owner_contact_id = ?, criticality = ?, mtpd_hours = ?, rto_target_hours = ?, rpo_target_hours = ?, emergency_operation = ?,
         impact_finance = ?, impact_legal = ?, impact_reputation = ?, impact_operations = ?, notes = ? WHERE id = ?`
    ),
    linksOf: db.prepare("SELECT system_id FROM process_systems WHERE process_id = ? ORDER BY system_id"),
    link: db.prepare("INSERT OR IGNORE INTO process_systems (process_id, system_id) VALUES (?, ?)"),
    unlinkAll: db.prepare("DELETE FROM process_systems WHERE process_id = ?"),
  };
  const PROCESS_LOG_FIELDS = [...bia.PROCESS_FIELDS, "systeme"];
  function processLogValue(p, systemNames) {
    return p ? { ...p, systeme: systemNames } : null;
  }
  function processesPayload(customerId) {
    const d = content.load(customerId);
    const findings = bia.biaFindings({ processes: d.processes, links: d.processLinks, systems: d.systems });
    const suggestion = bia.suggestRestartOrder({ processes: d.processes, links: d.processLinks, systems: d.systems });
    return {
      processes: d.processes.map((p) => ({ ...p, systemIds: d.processLinks.filter((l) => l.process_id === p.id).map((l) => l.system_id) })),
      findings,
      suggestion,
      impactLabels: bia.IMPACT_LABELS,
      impactLevels: bia.IMPACT_LEVELS,
    };
  }
  function systemNamesOf(customerId, ids) {
    const byId = new Map(q.systems.all(customerId).map((s) => [s.id, s.name]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }
  function processRefs(customerId) {
    return { contactIds: q.contacts.all(customerId).map((c) => c.id), systemIds: q.systems.all(customerId).map((s) => s.id) };
  }

  app.get("/api/customers/:id/processes", loadCustomer, (req, res) => {
    res.json(processesPayload(req.customer.id));
  });

  app.post("/api/customers/:id/processes", loadCustomer, (req, res) => {
    const v = validateProcess(req.body, processRefs(req.customer.id));
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    const id = write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM processes WHERE customer_id = ?").get(req.customer.id).n;
      const info = processQ.insert.run(req.customer.id, p.name, p.owner_contact_id, p.criticality, p.mtpd_hours, p.rto_target_hours, p.rpo_target_hours, p.emergency_operation,
        p.impact_finance, p.impact_legal, p.impact_reputation, p.impact_operations, p.notes, next);
      const newId = Number(info.lastInsertRowid);
      for (const sid of p.systemIds) processQ.link.run(newId, sid);
      logRevision(req.customer.id, req, `Geschäftsprozess ${quoted(p.name)} angelegt`, { entity: "process", entityId: newId, ...diffFields(null, processLogValue(p, systemNamesOf(req.customer.id, p.systemIds)), PROCESS_LOG_FIELDS) });
      return newId;
    });
    res.status(201).json({ id, ...processesPayload(req.customer.id) });
  });

  app.put("/api/customers/:id/processes/:pid", loadCustomer, childOf(processQ.one, "pid", "Geschäftsprozess"), (req, res) => {
    const v = validateProcess(req.body, processRefs(req.customer.id));
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    write(() => {
      const beforeIds = processQ.linksOf.all(req.child.id).map((r) => r.system_id);
      processQ.update.run(p.name, p.owner_contact_id, p.criticality, p.mtpd_hours, p.rto_target_hours, p.rpo_target_hours, p.emergency_operation,
        p.impact_finance, p.impact_legal, p.impact_reputation, p.impact_operations, p.notes, req.child.id);
      processQ.unlinkAll.run(req.child.id);
      for (const sid of p.systemIds) processQ.link.run(req.child.id, sid);
      logRevision(req.customer.id, req, `Geschäftsprozess ${quoted(p.name)} geändert`, {
        entity: "process",
        entityId: req.child.id,
        ...diffFields(processLogValue(req.child, systemNamesOf(req.customer.id, beforeIds)), processLogValue(p, systemNamesOf(req.customer.id, p.systemIds)), PROCESS_LOG_FIELDS),
      });
    });
    res.json(processesPayload(req.customer.id));
  });

  app.delete("/api/customers/:id/processes/:pid", loadCustomer, childOf(processQ.one, "pid", "Geschäftsprozess"), (req, res) => {
    write(() => {
      const ids = processQ.linksOf.all(req.child.id).map((r) => r.system_id);
      db.prepare("DELETE FROM processes WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Geschäftsprozess ${quoted(req.child.name)} gelöscht`, { entity: "process", entityId: req.child.id, ...diffFields(processLogValue(req.child, systemNamesOf(req.customer.id, ids)), null, PROCESS_LOG_FIELDS) });
    });
    res.json(processesPayload(req.customer.id));
  });

  app.patch("/api/customers/:id/processes/order", loadCustomer, reorder({ table: "processes", column: "order_index", label: "Geschäftsprozesse" }));

  // --- Übungen mit Nachweis (emergency-tiefe E6) -----------------------------------------------------
  const runbooks = createRunbooksClient({ baseUrl: RUNBOOKS_URL });
  const RUN_FINAL = ["erledigt", "abgebrochen"];
  const RUN_REFRESH_MS = 60 * 1000;
  const exerciseQ = {
    one: db.prepare("SELECT * FROM exercises WHERE id = ? AND customer_id = ?"),
    insert: db.prepare(
      `INSERT INTO exercises (customer_id, scenario_id, kind, title, planned_on, performed_on, participants, result, findings, measures, measures_due, measures_done, created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    update: db.prepare(
      `UPDATE exercises SET scenario_id = ?, kind = ?, title = ?, planned_on = ?, performed_on = ?, participants = ?, result = ?, findings = ?, measures = ?,
         measures_due = ?, measures_done = ?, updated_at = ? WHERE id = ?`
    ),
    setRun: db.prepare("UPDATE exercises SET run_id = ?, run_url = ?, run_status = ?, run_progress = ?, run_checked_at = ? WHERE id = ?"),
    runState: db.prepare("UPDATE exercises SET run_status = ?, run_progress = ?, run_checked_at = ? WHERE id = ?"),
  };
  const EXERCISE_LOG_FIELDS = ["kind", "title", "scenario_id", "planned_on", "performed_on", "participants", "result", "findings", "measures", "measures_due", "measures_done"];

  // Stand verknüpfter runbooks-Durchläufe nachziehen (höchstens einmal je Minute, kurzes Zeitlimit,
  // Fehler still — die Liste darf nie auf runbooks warten).
  async function refreshRuns(rows, centralId) {
    if (!runbooks.enabled || !centralId) return;
    const now = Date.now();
    const stale = rows.filter((e) => e.run_id && !RUN_FINAL.includes(e.run_status) && (!e.run_checked_at || now - e.run_checked_at > RUN_REFRESH_MS));
    await Promise.allSettled(
      stale.slice(0, 10).map(async (e) => {
        const s = await runbooks.runSummary(e.run_id, centralId);
        if (!s) {
          exerciseQ.runState.run("nicht_gefunden", null, now, e.id);
          return;
        }
        exerciseQ.runState.run(String(s.status || ""), Number.isFinite(Number(s.progress)) ? Number(s.progress) : null, now, e.id);
      })
    );
  }
  async function exercisesPayload(customer) {
    await refreshRuns(content.load(customer.id).exercises, customer.central_id);
    const d = content.load(customer.id);
    return {
      exercises: d.exercises,
      status: exercisesLib.exerciseStatus(d.exercises, d.scenarios),
      kinds: exercisesLib.EXERCISE_KIND_LABELS,
      results: exercisesLib.EXERCISE_RESULT_LABELS,
      runbooksAvailable: runbooks.enabled && !!customer.central_id,
    };
  }

  app.get("/api/customers/:id/exercises", loadCustomer, async (req, res) => {
    res.json(await exercisesPayload(req.customer));
  });

  app.post("/api/customers/:id/exercises", loadCustomer, async (req, res) => {
    const v = validateExercise(req.body, { scenarioIds: q.scenarios.all(req.customer.id).map((s) => s.id) });
    if (v.error) return res.status(400).json({ error: v.error });
    const e = v.value;
    const now = Date.now();
    write(() => {
      const info = exerciseQ.insert.run(req.customer.id, e.scenario_id, e.kind, e.title, e.planned_on, e.performed_on, e.participants, e.result, e.findings, e.measures, e.measures_due, e.measures_done, now, actorOf(req), now);
      logRevision(req.customer.id, req, `Übung ${quoted(e.title)} ${e.performed_on ? `durchgeführt am ${fmtDay(e.performed_on)}` : `geplant für ${fmtDay(e.planned_on)}`}`, { entity: "exercise", entityId: Number(info.lastInsertRowid), ...diffFields(null, e, EXERCISE_LOG_FIELDS) });
    });
    res.status(201).json(await exercisesPayload(req.customer));
  });

  app.put("/api/customers/:id/exercises/:eid", loadCustomer, childOf(exerciseQ.one, "eid", "Übung"), async (req, res) => {
    const v = validateExercise(req.body, { scenarioIds: q.scenarios.all(req.customer.id).map((s) => s.id) });
    if (v.error) return res.status(400).json({ error: v.error });
    const e = v.value;
    write(() => {
      exerciseQ.update.run(e.scenario_id, e.kind, e.title, e.planned_on, e.performed_on, e.participants, e.result, e.findings, e.measures, e.measures_due, e.measures_done, Date.now(), req.child.id);
      logRevision(req.customer.id, req, `Übung ${quoted(e.title)} geändert`, { entity: "exercise", entityId: req.child.id, ...diffFields(req.child, e, EXERCISE_LOG_FIELDS) });
    });
    res.json(await exercisesPayload(req.customer));
  });

  app.delete("/api/customers/:id/exercises/:eid", loadCustomer, childOf(exerciseQ.one, "eid", "Übung"), async (req, res) => {
    write(() => {
      db.prepare("DELETE FROM exercises WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Übung ${quoted(req.child.title)} gelöscht`, { entity: "exercise", entityId: req.child.id, ...diffFields(req.child, null, EXERCISE_LOG_FIELDS) });
    });
    res.json(await exercisesPayload(req.customer));
  });

  // Vorlagen „Notfallübung …“ aus runbooks (für den Knopf „Als Durchlauf starten“).
  app.get("/api/exercise-templates", async (req, res) => {
    if (!runbooks.enabled) return res.json({ available: false, templates: [] });
    try {
      res.json({ available: true, templates: await runbooks.templates() });
    } catch (err) {
      res.json({ available: false, templates: [], error: err.message });
    }
  });

  // Übung als runbooks-Durchlauf starten — nur auf Klick, verknüpft beide Seiten (Rückverweis im
  // Durchlauf auf die Übung, Durchlauf-Link an der Übung).
  app.post("/api/customers/:id/exercises/:eid/run", loadCustomer, childOf(exerciseQ.one, "eid", "Übung"), async (req, res) => {
    if (!req.customer.central_id || !runbooks.enabled) return res.status(409).json({ error: "Prozesse (runbooks) sind für diesen Kunden nicht angebunden" });
    if (req.child.run_id) return res.status(409).json({ error: "Für diese Übung läuft schon ein Durchlauf" });
    const templateId = Number(req.body && req.body.templateId);
    if (!Number.isInteger(templateId) || templateId <= 0) return res.status(400).json({ error: "Vorlage erforderlich" });
    let run;
    try {
      run = await runbooks.startRun({
        templateId,
        customerCentralId: req.customer.central_id,
        title: `${exercisesLib.EXERCISE_KIND_LABELS[req.child.kind] || "Übung"}: ${req.child.title}`,
        exerciseUrl: customerUrl(req.customer),
        requestedBy: actorOf(req),
        dueOn: req.child.planned_on || null,
      });
    } catch (err) {
      if (err instanceof RunbooksUnavailableError) return res.status(503).json({ error: err.message });
      return res.status(err.status === 400 ? 400 : 502).json({ error: err.message });
    }
    if (!run || !run.runId) return res.status(404).json({ error: `Kunde oder Vorlage in ${appName("runbooks")} nicht gefunden` });
    write(() => {
      exerciseQ.setRun.run(run.runId, String(run.url || ""), String(run.status || "offen"), Number.isFinite(Number(run.progress)) ? Number(run.progress) : null, Date.now(), req.child.id);
      logRevision(req.customer.id, req, `Übung ${quoted(req.child.title)} als Durchlauf in ${appName("runbooks")} gestartet`, { entity: "exercise", entityId: req.child.id, after: { durchlauf: run.url || run.runId } });
    });
    res.status(201).json(await exercisesPayload(req.customer));
  });

  // --- Vorfälle in der eigenen Oberfläche (emergency-tiefe E4) ---------------------------------------
  // Dieselbe Fristen-Uhr wie im doku-Vorfall-Modus. Vorfälle ohne RMM-Gerät (Anruf, Phishing-Meldung,
  // verlorenes Notebook) lassen sich hier direkt erfassen (Quelle „manuell“).
  app.get("/api/customers/:id/incidents", loadCustomer, (req, res) => {
    const d = content.load(req.customer.id);
    const now = Date.now();
    res.json({
      disclaimer: duties.DISCLAIMER,
      incidents: incQ.list.all(req.customer.id).map((inc) => {
        const clock = duties.dutyClock({ incident: inc, duties: d.duties, notifications: incQ.notifications.all(inc.id), profile: d.profile, now });
        return { id: inc.id, source: inc.source, title: inc.title, url: inc.url, awareAt: inc.aware_at, closedAt: inc.closed_at || null, continueDuties: !!inc.duties_continue, summary: clock.summary };
      }),
    });
  });

  app.post("/api/customers/:id/incidents", loadCustomer, (req, res) => {
    const b = req.body || {};
    const v = validateIncidentRegister({ title: b.title, url: "", openedAt: b.awareAt });
    if (v.error) return res.status(400).json({ error: v.error.replace("Geöffnet am", "Kenntnisnahme") });
    if (!v.value.title) return res.status(400).json({ error: "Titel erforderlich" });
    const actor = actorOf(req);
    const inc = write(() => {
      const ref = `m${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
      const info = incQ.insert.run(req.customer.id, "manuell", ref, v.value.title, "", v.value.opened_at, v.value.opened_at, actor, Date.now(), actor);
      logRevision(req.customer.id, req, `Vorfall erfasst: ${v.value.title} — Meldefristen laufen ab ${fmtStamp(v.value.opened_at)}`, { entity: "incident", entityId: Number(info.lastInsertRowid) });
      return incQ.byIdOnly.get(Number(info.lastInsertRowid));
    });
    res.status(201).json(incidentView(inc, req.customer));
  });

  app.get("/api/customers/:id/incidents/:iid", loadCustomer, childOf(incQ.byId, "iid", "Vorfall"), (req, res) => {
    res.json(incidentView(req.child, req.customer));
  });

  app.put("/api/customers/:id/incidents/:iid", loadCustomer, childOf(incQ.byId, "iid", "Vorfall"), (req, res) => {
    const v = validateIncidentUpdate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    res.json(incidentView(updateIncident(req.child, v.value, req), req.customer));
  });

  app.post("/api/customers/:id/incidents/:iid/notifications", loadCustomer, childOf(incQ.byId, "iid", "Vorfall"), (req, res) => {
    const r = addNotification(req.child, req.body, req);
    if (r.error) return res.status(400).json({ error: r.error });
    res.status(201).json(incidentView(incQ.byIdOnly.get(req.child.id), req.customer));
  });

  // --- „Aus doku übernehmen" (Paket K, docs/module/emergency.md „doku-Übernahme") --------------
  // Fakten kommen über denselben internen Kundenstamm-Abgleich (Dienst-Token)
  // direkt von doku. lib/doku-import.js entscheidet, was neu/geändert/unverändert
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
  // Audit C11 (2026-12-02): die Vorschau zeigt doku-Daten (Netze, Geräte-IPs, Provider-
  // Kundennummern), die doku selbst nur tool-doku zeigt. Ohne doku-Zugang deshalb keine Vorschau,
  // keine Übernahme und kein Aktualitäts-Hinweis.
  function mayReadDoku(req) {
    const u = authUser(req);
    return u.isAdmin || u.groups.includes("tool-doku");
  }
  const NO_DOKU_ACCESS = `Für die Übernahme aus ${appName("doku")} fehlt dir der Zugang zu ${appName("doku")}.`;

  app.get("/api/customers/:id/doku-import/preview", loadCustomer, async (req, res) => {
    if (!mayReadDoku(req)) return res.status(403).json({ error: NO_DOKU_ACCESS });
    if (!dokuAvailableFor(req.customer)) return res.status(409).json({ error: `Dieser Kunde ist nicht mit ${appName("doku")} verknüpft` });
    let facts;
    try {
      facts = await fetchDokuFacts({ baseUrl: DOKU_URL, centralId: req.customer.central_id });
    } catch (err) {
      if (err instanceof DokuUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
    if (!facts) return res.status(404).json({ error: `Kunde in ${appName("doku")} nicht gefunden` });
    const existingContacts = q.contacts.all(req.customer.id);
    const existingSystems = q.systems.all(req.customer.id);
    res.json(buildPreview(facts, existingContacts, existingSystems));
  });

  // Aktualitäts-Hinweis: beim Öffnen des Plans abgefragt, deshalb mit kurzem Zeitlimit und ohne
  // Fehler nach außen — ein nicht erreichbares doku darf den Plan nie blockieren (Auftrag Punkt 2).
  app.get("/api/customers/:id/doku-import/status", loadCustomer, async (req, res) => {
    if (!mayReadDoku(req) || !dokuAvailableFor(req.customer)) return res.json({ checked: false });
    try {
      const facts = await fetchDokuFacts({
        baseUrl: DOKU_URL,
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
    if (!mayReadDoku(req)) return res.status(403).json({ error: NO_DOKU_ACCESS });
    if (!dokuAvailableFor(req.customer)) return res.status(409).json({ error: `Dieser Kunde ist nicht mit ${appName("doku")} verknüpft` });
    const keys = req.body && Array.isArray(req.body.keys) ? req.body.keys.map(String).filter(Boolean) : null;
    if (!keys || keys.length === 0) return res.status(400).json({ error: "keys: mindestens ein Eintrag erforderlich" });

    let facts;
    try {
      facts = await fetchDokuFacts({ baseUrl: DOKU_URL, centralId: req.customer.central_id });
    } catch (err) {
      if (err instanceof DokuUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
    if (!facts) return res.status(404).json({ error: `Kunde in ${appName("doku")} nicht gefunden` });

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
        logRevision(req.customer.id, req, `Fakten aus ${appName("doku")} übernommen (${added} neu, ${updated} aktualisiert)`, {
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
      ...pdfPartsOf(data),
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
  // Inhalt + PDF des aktuellen Stands; geteilt von dieser Route und dem Export-Paket (P13).
  // E13: das PDF geht an den Kunden — Nummern mit widerrufener Einwilligung geschwärzt.
  async function currentHandbook(customer) {
    const data = staffConsent.redactContacts(loadAll(customer.id), revokedContactIds(customer.id));
    const stackBranding = await branding.load(customer.central_id).catch(() => null);
    const pdf = await buildHandbookPdf({
      ...pdfPartsOf(data),
      customer,
      contacts: data.contacts,
      systems: data.systems,
      scenarios: data.scenarios,
      meta: data.meta,
      revisions: q.revisions.all(customer.id),
      scenarioKindLabel: (kind) => SCENARIO_KIND_LABELS[kind] || kind,
      branding: { ...(stackBranding || {}), companyName: (stackBranding && stackBranding.companyName) || BRAND_NAME },
      releaseNote: releaseNoteOf(data.release),
    });
    return { data, pdf };
  }

  app.get("/api/customers/:id/handbook.pdf", loadCustomer, async (req, res) => {
    const { pdf } = await currentHandbook(req.customer);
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
      // emergency-tiefe: der Snapshot enthält auch Einstufung, Meldepflichten, Alarmierung,
      // Geschäftsprozesse und die Übungen (letzte 20) — PDF und Portal der Fassung lesen sie daraus.
      const full = content.load(req.customer.id);
      const data = {
        contacts: full.contacts,
        systems: full.systems,
        scenarios: full.scenarios,
        meta: full.meta,
        profile: full.profile,
        duties: full.duties,
        alarm: full.alarm,
        processes: full.processes,
        processLinks: full.processLinks,
      };
      const snapshot = {
        customer: { name: customer.name, address: customer.address },
        ...data,
        exercises: full.exercises.slice(0, 20),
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
    snap = staffConsent.redactContacts(snap, releaseRedactionIds(req.customer.id)); // E13, Audit E5
    const stackBranding = await branding.load(req.customer.central_id).catch(() => null);
    const pdf = await buildHandbookPdf({
      ...pdfPartsOf(snap, row.released_at),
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
  // überfällige Prüfungen, an tool-emergency. Läuft nur mit Dienst-Schlüssel (Zugang zu settings); ob die Mail
  // wirklich rausgeht, entscheidet settings (Ereignis emergency.review_due, Vorgabe aus). Wirft nie.
  async function runReminders(now = Date.now()) {
    if (!serviceAuth.canCall("settings")) return { sent: false, reason: "kein-secret" };
    const month = new Date(now).toISOString().slice(0, 7);
    const key = `${REMINDER_EVENT}:${month}`;
    if (db.prepare("SELECT 1 FROM reminder_log WHERE key = ?").get(key)) return { sent: false, reason: "schon-verschickt" };
    const rows = db
      .prepare(
        `SELECT c.id, c.name, m.valid_until, m.last_reviewed_at FROM customers c
         LEFT JOIN handbook_meta m ON m.customer_id = c.id WHERE c.active = 1 ORDER BY c.name`
      )
      .all()
      .map((r) => {
        // emergency-tiefe E6: überfällige Jahresübung (nur für Handbücher mit Szenarien).
        const d = content.load(r.id);
        if (d.scenarios.length === 0) return r;
        const st = exercisesLib.exerciseStatus(d.exercises, d.scenarios, now);
        return st.state === "due" ? { ...r, extra: [`Notfallübung überfällig (zuletzt ${fmtDay(st.lastPerformed)})`] } : r;
      });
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
  // E13: Einwilligungs-Abgleich mit profile kurz nach dem Start und dann täglich.
  const consentSync = () => app.runStaffConsentSync().catch((err) => console.error("emergency: Einwilligungs-Abgleich fehlgeschlagen:", err.message));
  setTimeout(consentSync, 2 * 60 * 1000).unref();
  setInterval(consentSync, 24 * 60 * 60 * 1000).unref();
  app.listen(PORT, () => console.log(`emergency listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start };
