// runbooks — Prozessvorlagen und Durchläufe mit Nachweis (Onboarding, Offboarding, Wartung …).
// Logik in lib/, hier nur Routen und Verdrahtung. Keine eigene Anmeldung: Identität kommt aus den
// X-Authentik-*-Headern, die Caddy nach forward_auth setzt; X-Internal-Auth sperrt Direktzugriffe.
//
// PUBLIC PATHS: keine — jeder Pfad (auch /api/*) liegt hinter forward_auth + X-Internal-Auth.
"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb, withPurgeMarker } = require("./lib/db");
const {
  validateSteps, validateTemplate, validateRunCreate, validateRunPatch, validateCustomer,
  validateScheduleCreate, validateSchedulePatch, validateRuleCreate,
} = require("./lib/validate");
const { computeProgress, deriveStatus, isOverdue, applyStepPatch, describeStepChange, STATUSES } = require("./lib/progress");
const { DEFAULT_DUE_DAYS, LIMITS } = require("./lib/validate");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError, UNAVAILABLE_MESSAGE } = require("./lib/customers-sync");
const { sameOriginGuard } = require("./lib/sameOrigin");
const { RULES: PERM_RULES, guard: perms, mayChangeCompleted } = require("./lib/permissions");
const schedule = require("./lib/schedule");
const { notifyAutoStart } = require("./lib/notify");
// Geräteauswahl aus doku (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2) — Kopie des
// Musters aus tickets/lib/doku-devices.js, nur die Leseseite (fetchDevices): runbooks kennt selbst
// keine Geräte, die Auswahlliste beim Anlegen eines Durchlaufs kommt live aus doku.
const dokuDevices = require("./lib/doku-devices");

// Alle paar Minuten nachsehen, ob ein Zeitplan fällig ist — der "tägliche Job" aus dem Auftrag ist
// technisch dieser Check (idempotent über schedule_runs, siehe startScheduledRun weiter unten), nur
// öfter als einmal am Tag angestoßen, damit ein Neustart um Mitternacht keinen ganzen Tag verliert.
const SCHEDULE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für Druckansichten (lib/stack-branding.js, Kopie von settings/client/; shared/print-brand.js).
const { createBranding } = require("./lib/stack-branding");
const branding = createBranding({ app: "runbooks" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://runbooks.${DOMAIN}`;

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

function authUser(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  const username = headerUtf8(req, "X-Authentik-Username");
  const name = headerUtf8(req, "X-Authentik-Name");
  return {
    username,
    name: name || username,
    email: headerUtf8(req, "X-Authentik-Email"),
    groups,
    isAdmin: groups.includes("admins"),
  };
}

// Zeitkonstanter Vergleich des X-Internal-Auth-Headers. Ein leeres Secret passt nie — sonst wäre
// eine App ohne konfiguriertes Secret für jeden offen.
function internalAuthOk(req, secret) {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(secret);
  return want.length > 0 && got.length === want.length && crypto.timingSafeEqual(got, want);
}

function parseSteps(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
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

  // --- Zentraler Kundenstamm (customers) ----------------------------------------------------------
  // Die lokale Tabelle `customers` ist ab hier nur noch ein Cache; Schreiben geht immer zuerst über
  // den Kundenstamm (createCustomerSync). Ohne CUSTOMERS_INTERNAL_SECRET bleibt sync = null: die App
  // läuft mit der lokalen Liste wie bisher weiter, Kunden anlegen/umbenennen/löschen antwortet 503.
  const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";

  const CUSTOMERS_INTERNAL_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";
  const sync = CUSTOMERS_INTERNAL_SECRET
    ? createCustomerSync({
        app: "runbooks",
        baseUrl: CUSTOMERS_URL,
        secret: CUSTOMERS_INTERNAL_SECRET,
        // customers.created_at ist NOT NULL ohne eigenen DEFAULT; `defaults` lässt die Bibliothek
        // sie beim Anlegen trotzdem mitschreiben (kein Tabellen-Rebuild nötig).
        // Re-Audit R3 R-R1: Protokoll nur beim ENDGÜLTIGEN Löschen (lib/db.js withPurgeMarker).
        adapter: withPurgeMarker(db, sqliteAdapter(db, {
          table: "customers",
          // audit_log: Snapshots enthalten Kundendaten und gehen beim endgültigen Löschen mit.
          refs: [["runs", "customer_id"], ["audit_log", "customer_id"]],
          defaults: () => ({ created_at: Date.now() }),
        })),
      })
    : null;
  if (!sync) console.warn("runbooks: CUSTOMERS_INTERNAL_SECRET fehlt — Kundenstamm-Sync ist aus, lokale Kundenliste bleibt wie bisher.");
  app.locals.sync = sync;

  app.get("/healthz", (req, res) => res.status(200).send("ok"));
  app.get("/readyz", (req, res) => {
    try {
      db.prepare("SELECT 1").get();
      res.status(200).send("ready");
    } catch {
      res.status(503).send("db");
    }
  });

  // Kunden-Cockpit: der Kundenstamm fragt hier Zahlen zu einem Kunden ab. Eigene Middleware, die VOR
  // der normalen Internal-Auth-Sperre registriert wird — geprüft wird ausschließlich
  // CUSTOMERS_INTERNAL_SECRET (nicht das app-eigene INTERNAL_SECRET). Ohne konfiguriertes Secret oder
  // mit falschem Header antwortet die Route mit 404, nie mit 403 (sie verrät nicht, dass es sie gibt).
  app.get("/api/internal/customers/:centralId/summary", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const row = db.prepare("SELECT id, active FROM customers WHERE central_id = ?").get(req.params.centralId);
    // Kunde im Papierkorb: keine Kennzahlen (wie emergency) — seine Durchläufe gelten als nicht vorhanden.
    if (!row || !row.active) return res.status(404).json({ error: "Nicht gefunden" });
    const now = Date.now();
    // Abgebrochene Durchläufe zählen im Nenner nicht mit („3/5 laufend“ meint die gültigen).
    const runs = db.prepare("SELECT status, due_at FROM runs WHERE customer_id = ? AND status <> 'abgebrochen'").all(row.id);
    const open = runs.filter((r) => r.status === "offen" || r.status === "in_arbeit").length;
    const overdue = runs.filter((r) => isOverdue(r, now)).length;
    // Deep-Link-Konvention (Z5): ?customer=<centralId>, nicht mehr die lokale ID.
    const runsUrl = `${PUBLIC_BASE_URL}/#/runs?customer=${req.params.centralId}`;
    res.json({
      items: [
        { kind: "runbook", label: "Laufende Durchläufe", value: `${open}/${runs.length}`, url: runsUrl },
        {
          kind: "runbook",
          label: "Überfällige Durchläufe",
          value: overdue,
          url: `${runsUrl}&overdue=true`,
          ...(overdue > 0 ? { severity: "warning" } : {}),
        },
      ],
    });
  });

  // --- Console-Fan-out: attention/search (Auth: CUSTOMERS_INTERNAL_SECRET, wie summary) -----------
  const MAINTENANCE_LOOKAHEAD_MS = 7 * 24 * 60 * 60 * 1000;
  const CRITICAL_OVERDUE_MS = 7 * 24 * 60 * 60 * 1000;
  // Vertrag 2.2 verlangt absolute URLs MIT ?customer=<centralId> (Review 1, Befund 18) — ohne den
  // Parameter verliert die Shell beim Sprung den Kundenkontext.
  const runUrl = (id, centralId) => `${PUBLIC_BASE_URL}/#/runs/${id}${centralId ? `?customer=${encodeURIComponent(centralId)}` : ""}`;

  // Zuständige Person ODER Gruppe (R1): eine Gruppe ist kein Benutzername — owner bleibt dann leer
  // (nicht filterbar über X-Authentik-Username), ownerName nennt die Gruppe.
  const ownerFields = (r) =>
    r.assignee
      ? { owner: r.assignee, ownerName: r.assignee_name || r.assignee }
      : r.assignee_group
        ? { owner: null, ownerName: `Gruppe ${r.assignee_group}` }
        : { owner: null, ownerName: null };

  app.get("/api/internal/attention", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const now = Date.now();
    const items = [];
    // Vertrag (Lead, Korrekturrunde 1): `owner` = Username (maschinenlesbar, filterbar über
    // X-Authentik-Username), `ownerName` = Anzeigename. `assignee` ist bei runbooks bereits der
    // Username (siehe assigneeOptions() im Frontend); die Anzeige kommt aus users_seen.

    // Überfällige Durchläufe: warning, ab 7 Tagen überfällig critical.
    const overdueRows = db
      .prepare(
        `SELECT r.id, r.title, r.due_at, r.assignee, r.assignee_group, u.name AS assignee_name,
                c.name AS customer_name, c.central_id AS customer_central_id
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN users_seen u ON u.username = r.assignee
         WHERE r.due_at IS NOT NULL AND r.due_at < ? AND r.status IN ('offen','in_arbeit')
           AND (r.customer_id IS NULL OR c.active = 1)`
      )
      .all(now);
    for (const r of overdueRows) {
      const overdueDays = Math.floor((now - r.due_at) / (24 * 60 * 60 * 1000));
      const url = runUrl(r.id, r.customer_central_id);
      items.push({
        id: `runbooks:run-overdue-${r.id}`,
        severity: now - r.due_at > CRITICAL_OVERDUE_MS ? "critical" : "warning",
        module: "runbooks",
        customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
        object: { type: "run", label: r.title, url },
        problem: `Durchlauf überfällig seit ${overdueDays} ${overdueDays === 1 ? "Tag" : "Tagen"}`,
        since: new Date(r.due_at).toISOString(),
        impact: null,
        ...ownerFields(r),
        action: { label: "Öffnen", url },
        // Vertrag 2.3 (Heute-Runde 2026-09-26): Fälligkeit des Durchlaufs.
        kind: "runbook",
        dueAt: new Date(r.due_at).toISOString(),
      });
    }

    // Fällige Wartungs-Runbooks: Vorlagenkategorie "Wartung", fällig innerhalb der nächsten 7 Tage,
    // noch nicht überfällig (die sind schon oben erfasst) — info.
    const maintenanceRows = db
      .prepare(
        `SELECT r.id, r.title, r.due_at, r.assignee, r.assignee_group, u.name AS assignee_name,
                c.name AS customer_name, c.central_id AS customer_central_id
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN templates t ON t.id = r.template_id
         LEFT JOIN users_seen u ON u.username = r.assignee
         WHERE r.due_at IS NOT NULL AND r.due_at >= ? AND r.due_at <= ? AND r.status IN ('offen','in_arbeit')
           AND t.category LIKE '%wartung%' AND (r.customer_id IS NULL OR c.active = 1)`
      )
      .all(now, now + MAINTENANCE_LOOKAHEAD_MS);
    for (const r of maintenanceRows) {
      const url = runUrl(r.id, r.customer_central_id);
      items.push({
        id: `runbooks:run-maintenance-${r.id}`,
        severity: "info",
        module: "runbooks",
        customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
        object: { type: "run", label: r.title, url },
        problem: `Wartungs-Runbook fällig am ${new Date(r.due_at).toLocaleDateString("de-DE")}`,
        since: new Date(r.due_at).toISOString(),
        impact: null,
        ...ownerFields(r),
        action: { label: "Öffnen", url },
        kind: "runbook",
        dueAt: new Date(r.due_at).toISOString(),
      });
    }

    // Pflichtschritt übersprungen ohne Nachweis (kein proof_url) — info.
    const skippedRows = db
      .prepare(
        `SELECT s.id AS step_id, s.title AS step_title, s.done_at, r.id AS run_id, r.title AS run_title,
                r.assignee, r.assignee_group, u.name AS assignee_name, c.name AS customer_name, c.central_id AS customer_central_id
         FROM run_steps s JOIN runs r ON r.id = s.run_id LEFT JOIN customers c ON c.id = r.customer_id
         LEFT JOIN users_seen u ON u.username = r.assignee
         WHERE s.required = 1 AND s.skipped = 1 AND (s.proof_url IS NULL OR s.proof_url = '')
           AND (r.customer_id IS NULL OR c.active = 1)`
      )
      .all();
    for (const s of skippedRows) {
      const url = runUrl(s.run_id, s.customer_central_id);
      items.push({
        id: `runbooks:step-skipped-${s.step_id}`,
        severity: "info",
        module: "runbooks",
        customer: s.customer_central_id ? { id: s.customer_central_id, name: s.customer_name } : null,
        object: { type: "run", label: s.run_title, url },
        problem: `Pflichtschritt „${s.step_title}“ übersprungen ohne Nachweis`,
        since: s.done_at ? new Date(s.done_at).toISOString() : null,
        impact: null,
        ...ownerFields(s),
        action: { label: "Öffnen", url },
      });
    }

    // Stapelschutz (R1): der letzte Termin eines Zeitplans wurde übersprungen, weil der vorige
    // Durchlauf desselben Kunden noch offen ist — solange der offen bleibt, ein Hinweis (warning).
    const skippedScheduleRows = db
      .prepare(
        `SELECT sr.schedule_id, sr.customer_id, sr.due_at, r.id AS run_id, r.title, r.assignee, r.assignee_group,
                u.name AS assignee_name, c.name AS customer_name, c.central_id AS customer_central_id
         FROM schedule_runs sr
         JOIN runs r ON r.id = sr.skipped_open_run_id
         JOIN customers c ON c.id = sr.customer_id
         LEFT JOIN users_seen u ON u.username = r.assignee
         WHERE r.status IN ('offen','in_arbeit') AND c.active = 1
           AND sr.id = (SELECT MAX(sr2.id) FROM schedule_runs sr2 WHERE sr2.schedule_id = sr.schedule_id AND sr2.customer_id = sr.customer_id)`
      )
      .all();
    for (const r of skippedScheduleRows) {
      const url = runUrl(r.run_id, r.customer_central_id);
      items.push({
        id: `runbooks:schedule-skipped-${r.schedule_id}-${r.customer_id}`,
        severity: "warning",
        module: "runbooks",
        customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
        object: { type: "run", label: r.title, url },
        problem: `Vorheriger Durchlauf noch offen — Termin vom ${new Date(r.due_at).toLocaleDateString("de-DE")} nicht gestartet`,
        since: new Date(r.due_at).toISOString(),
        impact: null,
        ...ownerFields(r),
        action: { label: "Öffnen", url },
      });
    }

    res.json({ items });
  });

  app.get("/api/internal/search", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const qText = String(req.query.q || "").trim();
    const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 20));
    if (qText.length < 2) return res.json({ results: [] });
    const needle = qText.toLowerCase();
    const results = [];

    for (const t of q.templates.all()) {
      if (t.archived) continue;
      // Review 1, Befund 22: description/category können NULL sein — ungefiltert stünde "null" im
      // Heuhaufen und die Suche nach "null" träfe jede Vorlage ohne Beschreibung/Kategorie.
      const hay = [t.name, t.description, t.category].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(needle)) continue;
      results.push({
        type: "runbook-template",
        label: t.name,
        sub: t.category || null,
        url: `${PUBLIC_BASE_URL}/#/templates/${t.id}`,
        customer: null,
        score: t.name.toLowerCase().startsWith(needle) ? 2 : 1,
      });
    }

    const runRows = db
      .prepare(
        `SELECT r.id, r.title, r.subject, r.status, c.name AS customer_name, c.central_id AS customer_central_id
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id
         WHERE r.status IN ('offen','in_arbeit') AND (r.customer_id IS NULL OR c.active = 1)`
      )
      .all();
    for (const r of runRows) {
      const hay = `${r.title} ${r.subject} ${r.customer_name || ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
      results.push({
        type: "runbook-run",
        label: r.title,
        sub: r.customer_name || null,
        url: runUrl(r.id, r.customer_central_id),
        customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
        score: r.title.toLowerCase().startsWith(needle) ? 2 : 1,
      });
    }

    results.sort((a, b) => b.score - a.score);
    res.json({ results: results.slice(0, limit) });
  });

  // --- Automatisierung: interne Endpunkte für tickets (Auth: CUSTOMERS_INTERNAL_SECRET, wie oben) -
  // Muster wie doku's /api/internal/customers/:centralId/devices: 404 statt 403 bei fehlendem/
  // falschem Secret (verrät nicht, dass es die Route gibt), 404 bei unbekanntem Kunden/Ticket.

  // Welche Vorlage(n) schlägt runbooks für eine Ticket-Kategorie vor (Regeln, Reiter
  // "Automatisierung"). Nur aktive Regeln auf nicht archivierte Vorlagen, Groß-/Kleinschreibung
  // ignoriert (wie tickets/lib/automations.js sameText()).
  app.get("/api/internal/rules", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const category = String(req.query.category || "").trim();
    if (!category) return res.json({ templates: [] });
    const rows = q.rulesByCategory.all(category);
    res.json({ templates: rows.map((r) => ({ ruleId: r.id, templateId: r.template_id, templateName: r.template_name })) });
  });

  // Durchlauf für den Kunden eines Tickets anlegen — nur auf ausdrücklichen Klick in tickets, nie
  // von selbst (Auftrag Z2: "Kein automatisches Starten ohne Klick"). Verknüpft den Durchlauf mit
  // dem Ticket (ticket_id, ticket_ref als absolute URL — rendert im Durchlauf automatisch als Link,
  // siehe public/app.js /^https?:\/\//-Prüfung an ticketRef).
  // express.json() hängt sonst erst nach dem INTERNAL_SECRET-Gate weiter unten — diese Route liegt
  // bewusst davor (wie /api/internal/attention & Co., Auth über CUSTOMERS_INTERNAL_SECRET statt dem
  // app-eigenen Secret), braucht aber als einzige hier einen Body. Deshalb ein eigener, lokaler
  // Parser nur für diese Route statt die globale Reihenfolge anzufassen.
  app.post("/api/internal/runs", express.json({ limit: "16kb" }), (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const body = req.body || {};
    const templateId = Number(body.templateId);
    if (!Number.isInteger(templateId) || templateId <= 0) return res.status(400).json({ error: "Vorlage erforderlich" });
    const ticket = body.ticket && typeof body.ticket === "object" ? body.ticket : null;
    const ticketId = ticket ? Number(ticket.id) : NaN;
    if (!ticket || !Number.isInteger(ticketId) || ticketId <= 0) return res.status(400).json({ error: "Ticket erforderlich" });
    const centralId = String(body.customerCentralId || "").trim();
    if (!centralId) return res.status(400).json({ error: "Kunde erforderlich" });
    const customer = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(centralId);
    if (!customer || !customer.active) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const template = q.templateById.get(templateId);
    if (!template) return res.status(404).json({ error: "Vorlage nicht gefunden" });
    if (template.archived) return res.status(400).json({ error: "Archivierte Vorlage kann nicht gestartet werden" });
    const by = String(body.requestedBy || "tickets").slice(0, 120);
    const ticketLabel = ticket.number ? `Ticket ${ticket.number}` : `Ticket ${ticketId}`;
    const title = `${template.name} – ${ticketLabel}`;
    const ticketRef = typeof ticket.url === "string" ? ticket.url.slice(0, 500) : "";
    const runId = createRun(
      { customerId: customer.id, title, subject: "", assignee: "", dueAt: null, notes: "" },
      template, by, { source: "ticket", ticketId, ticketRef }
    );
    const detail = runDetail(runId);
    res.status(201).json({ runId, url: runUrl(runId, centralId), title: detail.title, status: detail.status, progress: detail.progress });
  });

  // Welche Durchläufe sind mit diesem Ticket verknüpft (mit Fortschritt) — tickets zeigt sie in der
  // Ticketakte. Nur sichtbare Durchläufe (Kunde nicht im Papierkorb), wie überall sonst.
  app.get("/api/internal/tickets/:ticketId/runs", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const ticketId = Number(req.params.ticketId);
    if (!Number.isInteger(ticketId) || ticketId <= 0) return res.json({ runs: [] });
    const now = Date.now();
    const rows = q.runsByTicketId.all(ticketId).map((r) => {
      const steps = q.stepsForRun.all(r.id);
      const row = runRow(r, steps, now);
      return { id: row.id, title: row.title, status: row.status, overdue: row.overdue, progress: row.progress, url: runUrl(row.id, row.customerCentralId) };
    });
    res.json({ runs: rows });
  });

  // Notfallübungen aus emergency (emergency-tiefe E6): Vorlagen, Durchlauf anlegen, Stand abfragen.
  // q/createRun/runDetail werden weiter unten definiert — deshalb als späte Aufrufe übergeben.
  require("./lib/exercise-api").register(app, {
    express, db, secret: CUSTOMERS_INTERNAL_SECRET, internalAuthOk, getQ: () => q,
    createRun: (...a) => createRun(...a), runDetail: (id) => runDetail(id), runUrl,
  });

  // Offboarding (doku, Paket rmm-p1-offboarding): offene Durchläufe und aktive Zeitpläne eines
  // Technikers (`user` = Anmeldename, wie runs.assignee). Nur lesend, dieselbe Auth/Antwortregel
  // wie oben; umgehängt wird in runbooks selbst (Link auf die gefilterte Liste).
  app.get("/api/internal/offboarding", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const user = String(req.query.user || "").trim().slice(0, 150);
    if (!user) return res.status(404).end();
    const runs = db
      .prepare(
        `SELECT r.id, r.title, r.status, r.due_at, c.name AS customer_name, c.central_id AS customer_central_id
           FROM runs r LEFT JOIN customers c ON c.id = r.customer_id
          WHERE lower(r.assignee) = lower(?) AND r.status IN ('offen','in_arbeit') ORDER BY r.due_at IS NULL, r.due_at`
      )
      .all(user);
    const schedules = db
      .prepare(
        `SELECT s.id, s.interval, t.name AS template_name FROM schedules s LEFT JOIN templates t ON t.id = s.template_id
          WHERE s.active = 1 AND s.assignee_kind = 'user' AND lower(s.assignee) = lower(?) ORDER BY s.id`
      )
      .all(user);
    res.json({
      count: runs.length + schedules.length,
      items: [
        ...runs.slice(0, 50).map((r) => ({ id: r.id, label: `Durchlauf #${r.id}`, title: r.title, customer: r.customer_name || "", statusWord: r.status === "in_arbeit" ? "in Arbeit" : "offen", url: runUrl(r.id, r.customer_central_id) })),
        ...schedules.map((s) => ({ id: s.id, label: "Zeitplan", title: s.template_name || `Zeitplan #${s.id}`, customer: "", statusWord: `aktiv (${s.interval})`, url: `${PUBLIC_BASE_URL}/#/templates` })),
      ],
      listUrl: `${PUBLIC_BASE_URL}/#/runs?assignee=${encodeURIComponent(user)}`,
    });
  });

  // Welche Durchläufe betreffen dieses Gerät (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag
  // Punkt 2) — doku zeigt sie als Karte "Runbooks" der Geräteakte. Dieselbe Auth/Antwortregel wie
  // oben (CUSTOMERS_INTERNAL_SECRET, 404 statt 403/400), `customer` ist die ZENTRALE Kundenkennung
  // (doku kennt runbooks' lokale IDs nicht), `device` der Geräteakte-Schlüssel (g<id>/r<id>).
  app.get("/api/internal/devices/runs", (req, res) => {
    if (!internalAuthOk(req, CUSTOMERS_INTERNAL_SECRET)) return res.status(404).end();
    const centralId = String(req.query.customer || "").trim();
    const deviceKey = String(req.query.device || "").trim().slice(0, 40);
    if (!centralId || !deviceKey) return res.json({ runs: [] });
    const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
    if (!customer) return res.json({ runs: [] });
    const now = Date.now();
    const rows = q.runsByDeviceKey.all(customer.id, deviceKey).map((r) => {
      const steps = q.stepsForRun.all(r.id);
      const row = runRow(r, steps, now);
      return { id: row.id, title: row.title, status: row.status, overdue: row.overdue, progress: row.progress, url: runUrl(row.id, row.customerCentralId) };
    });
    res.json({ runs: rows });
  });

  // --- Kundenportal: Wartungsnachweise (Tiefe-Runde portal-inhalte, Audit A5 R10) -----------------
  // Eigenes Geheimnis PORTAL_API_SECRET (nicht CUSTOMERS_INTERNAL_SECRET) plus der von customers
  // signierte Kontext (X-Portal-Context, PORTAL_CONTEXT_SECRET). Sichtbar NUR für Kontakte mit Zugang
  // „alle Tickets“: abgeschlossene Durchläufe (status erledigt) eines AKTIVEN Kunden, bei denen ein
  // Mitarbeiter „Im Kundenportal zeigen“ eingeschaltet hat (runs.portal_visible, Vorgabe aus). Filter
  // in SQL; nach außen nur die opake runs.portal_ref und die Felder aus lib/portal-nachweis.js.
  const PORTAL_API_SECRET = process.env.PORTAL_API_SECRET || "";
  const PORTAL_CONTEXT_SECRET = process.env.PORTAL_CONTEXT_SECRET || "";
  const portalContext = require("./lib/portal-context");
  const portalNachweis = require("./lib/portal-nachweis");
  const PORTAL_RUNS_SQL = `SELECT r.*, t.name AS template_name, c.name AS customer_name
       FROM runs r
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN templates t ON t.id = r.template_id
      WHERE c.central_id = ? AND c.active = 1 AND r.portal_visible = 1 AND r.status = 'erledigt' AND r.portal_ref IS NOT NULL
        AND r.portal_snapshot IS NOT NULL`;
  // Re-Audit R3 R-R1: nach außen NUR die beim Freigeben festgeschriebene Kopie (runs.portal_snapshot,
  // aus dem run_completed-Snapshot), nie der Live-Stand der Schritte.
  function portalCustomer(req) {
    if (!internalAuthOk(req, PORTAL_API_SECRET) || !PORTAL_CONTEXT_SECRET) return null;
    const ctx = portalContext.verify(req.header("X-Portal-Context"), PORTAL_CONTEXT_SECRET);
    return ctx && ctx.scope === "all" ? ctx.customerCentralId : null;
  }
  function portalRun(req) {
    const centralId = portalCustomer(req);
    const ref = String(req.params.ref || "");
    if (!centralId || !ref || ref.length > 100) return null;
    return db.prepare(`${PORTAL_RUNS_SQL} AND r.portal_ref = ?`).get(centralId, ref) || null;
  }
  const portalRouter = express.Router();
  portalRouter.use((req, res, next) => {
    if (!internalAuthOk(req, PORTAL_API_SECRET)) return res.status(404).end();
    res.set("Cache-Control", "no-store");
    next();
  });
  portalRouter.get("/wartung", (req, res) => {
    const centralId = portalCustomer(req);
    if (!centralId) return res.json({ nachweise: [] });
    const rows = db.prepare(`${PORTAL_RUNS_SQL} ORDER BY r.completed_at DESC, r.id DESC LIMIT 200`).all(centralId);
    const views = rows.map(portalNachweis.portalView).filter(Boolean);
    res.json({
      nachweise: views.map((v) => ({ ref: v.ref, title: v.title, deviceName: v.deviceName || "", templateName: v.templateName || "", completedAt: v.completedAt })),
    });
  });
  portalRouter.get("/wartung/:ref", (req, res) => {
    const view = portalNachweis.portalView(portalRun(req));
    if (!view) return res.status(404).end();
    res.json(view);
  });
  portalRouter.get("/wartung/:ref/nachweis.pdf", (req, res, next) => portalPdf(req, res).catch(next));
  async function portalPdf(req, res) {
    const run = portalRun(req);
    const view = portalNachweis.portalView(run);
    if (!view) return res.status(404).end();
    const pdf = await portalNachweis.nachweisPdf(view, { brandName: BRAND_NAME, customerName: run.customer_name || "" });
    const day = view.completedAt ? new Date(view.completedAt).toISOString().slice(0, 10) : "offen";
    res.set("Content-Type", "application/pdf");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Disposition", `attachment; filename="Wartungsnachweis-${day}.pdf"`);
    res.send(pdf);
  }
  portalRouter.use((req, res) => res.status(404).end());
  app.use("/api/internal/portal", portalRouter);

  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use((req, res, next) => {
    if (!internalAuthOk(req, INTERNAL_SECRET)) return res.status(403).type("text/plain").send("Forbidden");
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

  // --- Sichtbarkeit: Datensätze eines Kunden mit active = 0 gelten als „im Papierkorb“ und damit ---
  // in jeder Liste, Kennzahl und jedem Bericht als nicht vorhanden. Ein zentrales SQL-Fragment statt
  // verstreuter Bedingungen; run_steps braucht keine eigene Prüfung (kein customer_id, hängt per
  // ON DELETE CASCADE an runs). Direktaufruf per ID läuft über loadVisibleRun() weiter unten.
  const VISIBLE_CUSTOMER_SQL = "(r.customer_id IS NULL OR c.active = 1)";

  // --- Statements ---------------------------------------------------------------------------------
  const q = {
    upsertUser: db.prepare(
      `INSERT INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET name = excluded.name, email = excluded.email, last_seen_at = excluded.last_seen_at`
    ),
    users: db.prepare("SELECT username, name, email, last_seen_at FROM users_seen ORDER BY name COLLATE NOCASE, username"),
    customers: db.prepare("SELECT * FROM customers ORDER BY active DESC, name COLLATE NOCASE"),
    customerById: db.prepare("SELECT * FROM customers WHERE id = ?"),
    customerRunCounts: db.prepare("SELECT customer_id, COUNT(*) AS n FROM runs GROUP BY customer_id"),

    templates: db.prepare("SELECT * FROM templates ORDER BY archived ASC, name COLLATE NOCASE"),
    templateById: db.prepare("SELECT * FROM templates WHERE id = ?"),
    insertTemplate: db.prepare(
      `INSERT INTO templates (name, description, category, steps_json, version, archived, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?)`
    ),
    updateTemplate: db.prepare("UPDATE templates SET name = ?, description = ?, category = ?, steps_json = ?, version = ?, updated_at = ? WHERE id = ?"),
    setArchived: db.prepare("UPDATE templates SET archived = ?, updated_at = ? WHERE id = ?"),
    insertVersion: db.prepare("INSERT INTO template_versions (template_id, version, steps_json, created_at) VALUES (?, ?, ?, ?)"),
    versions: db.prepare("SELECT id, version, steps_json, created_at FROM template_versions WHERE template_id = ? ORDER BY version DESC"),
    // Kennzahl "Durchläufe" je Vorlage: zählt Durchläufe von Kunden im Papierkorb nicht mit.
    templateRunCounts: db.prepare(
      `SELECT r.template_id AS template_id, COUNT(*) AS n FROM runs r
       LEFT JOIN customers c ON c.id = r.customer_id
       WHERE ${VISIBLE_CUSTOMER_SQL}
       GROUP BY r.template_id`
    ),

    // runById liefert zusätzlich customer_active mit (NULL ohne Kunden) — die Grundlage für den
    // 404-Sonderfall "Kunde im Papierkorb" bei Direktaufruf (siehe loadVisibleRun unten).
    runById: db.prepare(
      `SELECT r.*, c.name AS customer_name, c.active AS customer_active, c.central_id AS customer_central_id,
              t.name AS template_name, u.name AS assignee_name
       FROM runs r
       LEFT JOIN customers c ON c.id = r.customer_id
       LEFT JOIN templates t ON t.id = r.template_id
       LEFT JOIN users_seen u ON u.username = r.assignee
       WHERE r.id = ?`
    ),
    // Zentraler Sichtbarkeits-Filter (VISIBLE_CUSTOMER_SQL): Durchläufe eines Kunden mit active = 0
    // gelten überall als nicht vorhanden — Liste, Dashboard-Kennzahlen und Report hängen alle an
    // dieser einen Abfrage statt an verstreuten Bedingungen.
    runsAll: db.prepare(
      `SELECT r.*, c.name AS customer_name, t.name AS template_name, u.name AS assignee_name
       FROM runs r
       LEFT JOIN customers c ON c.id = r.customer_id
       LEFT JOIN templates t ON t.id = r.template_id
       LEFT JOIN users_seen u ON u.username = r.assignee
       WHERE ${VISIBLE_CUSTOMER_SQL}
       ORDER BY CASE r.status WHEN 'in_arbeit' THEN 0 WHEN 'offen' THEN 1 WHEN 'erledigt' THEN 2 ELSE 3 END,
                COALESCE(r.due_at, 9223372036854775807) ASC, r.created_at DESC`
    ),
    insertRun: db.prepare(
      `INSERT INTO runs (template_id, template_version, customer_id, title, subject, assignee, assignee_group, due_at, status, notes, created_by, created_at, source, schedule_id, ticket_id, ticket_ref, device_key, device_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'offen', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    deleteRun: db.prepare("DELETE FROM runs WHERE id = ?"),
    insertRunStep: db.prepare(
      `INSERT INTO run_steps (run_id, position, title, description, role, required, estimate_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ),
    stepsForRun: db.prepare("SELECT * FROM run_steps WHERE run_id = ? ORDER BY position ASC, id ASC"),
    stepById: db.prepare("SELECT * FROM run_steps WHERE id = ? AND run_id = ?"),
    stepProgressAll: db.prepare("SELECT run_id, done, skipped FROM run_steps"),
    updateRunStatus: db.prepare(
      "UPDATE runs SET status = ?, started_at = ?, completed_at = ?, first_completed_at = COALESCE(first_completed_at, ?) WHERE id = ?"
    ),
    // Ereignisprotokoll (R2) — nur INSERT, nie UPDATE/DELETE.
    insertEvent: db.prepare(
      `INSERT INTO audit_log (run_id, step_id, entity, entity_id, action, reason, before_json, after_json, actor, at, customer_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    eventsForRun: db.prepare("SELECT * FROM audit_log WHERE run_id = ? ORDER BY at ASC, id ASC"),
    openRunForSchedule: db.prepare(
      `SELECT id FROM runs WHERE schedule_id = ? AND customer_id = ? AND status IN ('offen','in_arbeit')
       ORDER BY created_at DESC LIMIT 1`
    ),
    markScheduleRunSkipped: db.prepare(
      "UPDATE schedule_runs SET skipped_open_run_id = ? WHERE schedule_id = ? AND customer_id = ? AND due_at = ?"
    ),
    lastSkipForSchedule: db.prepare(
      `SELECT sr.due_at, sr.customer_id, c.name AS customer_name, r.id AS run_id
       FROM schedule_runs sr JOIN runs r ON r.id = sr.skipped_open_run_id JOIN customers c ON c.id = sr.customer_id
       WHERE sr.schedule_id = ? AND r.status IN ('offen','in_arbeit')
       ORDER BY sr.due_at DESC`
    ),
    runsByTicketId: db.prepare(
      `SELECT r.*, c.name AS customer_name, t.name AS template_name, u.name AS assignee_name
       FROM runs r
       LEFT JOIN customers c ON c.id = r.customer_id
       LEFT JOIN templates t ON t.id = r.template_id
       LEFT JOIN users_seen u ON u.username = r.assignee
       WHERE r.ticket_id = ? AND ${VISIBLE_CUSTOMER_SQL}
       ORDER BY r.created_at DESC`
    ),
    // Durchläufe eines Geräts (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2): dieselbe
    // Form wie runsByTicketId oben, nach Kunde UND Geräteschlüssel statt Ticket-ID -- ein
    // device_key allein wäre nicht eindeutig (jeder Kunde zählt g1/r1 für sich).
    runsByDeviceKey: db.prepare(
      `SELECT r.*, c.name AS customer_name, c.central_id AS customer_central_id, t.name AS template_name, u.name AS assignee_name
       FROM runs r
       LEFT JOIN customers c ON c.id = r.customer_id
       LEFT JOIN templates t ON t.id = r.template_id
       LEFT JOIN users_seen u ON u.username = r.assignee
       WHERE r.customer_id = ? AND r.device_key = ? AND ${VISIBLE_CUSTOMER_SQL}
       ORDER BY r.created_at DESC`
    ),

    // --- Zeitpläne -------------------------------------------------------------------------------
    insertSchedule: db.prepare(
      `INSERT INTO schedules (template_id, interval, weekday, day_of_month, month, assignee, assignee_kind, active, next_run_at, created_by, created_at, due_days, skip_if_open)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
    ),
    scheduleById: db.prepare("SELECT * FROM schedules WHERE id = ?"),
    schedulesForTemplate: db.prepare("SELECT * FROM schedules WHERE template_id = ? ORDER BY created_at ASC"),
    allSchedules: db.prepare("SELECT * FROM schedules ORDER BY next_run_at ASC"),
    deleteSchedule: db.prepare("DELETE FROM schedules WHERE id = ?"),
    scheduleCustomerIds: db.prepare("SELECT customer_id FROM schedule_customers WHERE schedule_id = ?"),
    scheduleCustomerNames: db.prepare(
      `SELECT c.id, c.name, c.active FROM schedule_customers sc JOIN customers c ON c.id = sc.customer_id
       WHERE sc.schedule_id = ? ORDER BY c.name COLLATE NOCASE`
    ),
    scheduleActiveCustomers: db.prepare(
      `SELECT c.* FROM schedule_customers sc JOIN customers c ON c.id = sc.customer_id
       WHERE sc.schedule_id = ? AND c.active = 1`
    ),
    deleteScheduleCustomers: db.prepare("DELETE FROM schedule_customers WHERE schedule_id = ?"),
    insertScheduleCustomer: db.prepare("INSERT OR IGNORE INTO schedule_customers (schedule_id, customer_id) VALUES (?, ?)"),
    claimScheduleRun: db.prepare(
      `INSERT OR IGNORE INTO schedule_runs (schedule_id, customer_id, due_at, created_at) VALUES (?, ?, ?, ?)`
    ),
    linkScheduleRun: db.prepare("UPDATE schedule_runs SET run_id = ? WHERE schedule_id = ? AND customer_id = ? AND due_at = ?"),

    // --- Kategorie → Vorlage-Regeln ---------------------------------------------------------------
    insertRule: db.prepare("INSERT INTO automation_rules (category, template_id, active, created_by, created_at) VALUES (?, ?, 1, ?, ?)"),
    ruleById: db.prepare("SELECT * FROM automation_rules WHERE id = ?"),
    allRules: db.prepare("SELECT * FROM automation_rules ORDER BY category COLLATE NOCASE"),
    rulesByCategory: db.prepare(
      `SELECT r.*, t.name AS template_name FROM automation_rules r JOIN templates t ON t.id = r.template_id
       WHERE r.active = 1 AND t.archived = 0 AND lower(r.category) = lower(?)`
    ),
    deleteRule: db.prepare("DELETE FROM automation_rules WHERE id = ?"),
    setRuleActive: db.prepare("UPDATE automation_rules SET active = ? WHERE id = ?"),
  };

  function rememberUser(req) {
    const u = authUser(req);
    if (u.username) q.upsertUser.run(u.username, u.name, u.email, Date.now());
    return u;
  }

  // --- Ereignisprotokoll (R2) ---------------------------------------------------------------------
  // Jede Änderung an einem Durchlauf (Schritte, Kopfdaten, Status, Löschen) und an der
  // Automatisierung (Vorlagen archivieren, Zeitpläne, Regeln) landet mit Vorher-/Nachher-Werten in
  // audit_log. Nur INSERT — es gibt keinen Weg, eine Zeile zu ändern oder zu löschen.
  // customerId: Kundenbezug (für das endgültige Löschen). Ohne Angabe über den Durchlauf ermittelt.
  const runCustomer = db.prepare("SELECT customer_id FROM runs WHERE id = ?");
  function logEvent({ runId = null, stepId = null, entity = "run", entityId = null, action, reason = null, before = null, after = null, actor = "", at = Date.now(), customerId }) {
    const cid = customerId !== undefined ? customerId : runId != null ? (runCustomer.get(runId) || {}).customer_id ?? null : null;
    q.insertEvent.run(
      runId, stepId, entity, entityId, action, reason ? String(reason).slice(0, LIMITS.eventReason) : null,
      before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after),
      String(actor || "").slice(0, 200), at, cid
    );
  }
  function actorName(req) {
    const u = rememberUser(req);
    return u.name || u.username || "unbekannt";
  }
  function reasonOf(body) {
    const r = body && typeof body.reason === "string" ? body.reason.trim() : "";
    return r ? r.slice(0, LIMITS.eventReason) : null;
  }

  const EVENT_LABELS = {
    run_created: "Durchlauf angelegt",
    run_changed: "Kopfdaten geändert",
    run_status: "Status geändert",
    run_cancelled: "Durchlauf abgebrochen",
    run_completed: "Durchlauf abgeschlossen (Nachweis festgeschrieben)",
    run_deleted: "Durchlauf gelöscht",
    step_done: "Schritt erledigt",
    step_skipped: "Schritt übersprungen",
    step_reopened: "Schritt zurückgesetzt",
    step_note: "Notiz geändert",
    step_proof: "Nachweis-Link geändert",
    step_changed: "Schritt geändert",
    schedule_skipped: "Zeitplan-Termin übersprungen (dieser Durchlauf war noch offen)",
    run_portal: "Sichtbarkeit im Kundenportal geändert",
  };
  // Änderungen nach dem ersten Abschluss, die den Nachweis inhaltlich betreffen.
  const CONTENT_ACTIONS = new Set(["run_changed", "step_done", "step_skipped", "step_reopened", "step_note", "step_proof", "step_changed"]);
  function parseJson(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  function eventRow(e, stepTitles) {
    const after = parseJson(e.after_json);
    return {
      id: e.id,
      at: e.at,
      actor: e.actor,
      action: e.action,
      label: EVENT_LABELS[e.action] || e.action,
      reason: e.reason || "",
      stepId: e.step_id,
      stepTitle: e.step_id != null ? stepTitles.get(e.step_id) || "" : "",
      before: parseJson(e.before_json),
      // Der festgeschriebene Abschlussstand ist groß — für die Anzeige reicht die Prüfsumme.
      after: e.action === "run_completed" && after ? { sha256: after.sha256 } : after,
    };
  }
  function runEvents(run, steps) {
    const stepTitles = new Map(steps.map((s) => [s.id, `${s.position}. ${s.title}`]));
    return q.eventsForRun.all(run.id).map((e) => eventRow(e, stepTitles));
  }
  function changesAfterCompletion(run, events) {
    if (!run.first_completed_at) return 0;
    return events.filter((e) => e.at > run.first_completed_at && CONTENT_ACTIONS.has(e.action)).length;
  }
  // Festgeschriebener Abschlussstand: Kopfdaten + alle Schritte als JSON, dazu SHA-256 — eine
  // spätere Änderung ist damit gegen den unterschriebenen Stand nachweisbar.
  function completionSnapshot(runId) {
    const r = q.runById.get(runId);
    const steps = q.stepsForRun.all(runId).map(stepRow);
    const snapshot = {
      run: {
        id: r.id, title: r.title, subject: r.subject, customer: r.customer_name || null, template: r.template_name || null,
        templateVersion: r.template_version, assignee: r.assignee || null, assigneeGroup: r.assignee_group || null,
        dueAt: r.due_at, ticketRef: r.ticket_ref || "", device: r.device_name || "", source: r.source, completedAt: r.completed_at,
      },
      steps: steps.map((s) => ({ position: s.position, title: s.title, required: s.required, done: s.done, skipped: s.skipped, skipReason: s.skipReason, doneBy: s.doneBy, doneAt: s.doneAt, note: s.note, proofUrl: s.proofUrl })),
    };
    const sha256 = crypto.createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
    return { sha256, snapshot };
  }

  // --- Ich ---------------------------------------------------------------------------------------
  branding.mountRoutes(app);
  app.get("/api/me", async (req, res, next) => {
    const u = rememberUser(req);
    try {
      // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
      res.json({ username: u.username, name: u.name, email: u.email, isAdmin: u.isAdmin, ...(await perms.summary(req)) });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/users", (req, res) => {
    res.json({ users: q.users.all().map((u) => ({ username: u.username, name: u.name, email: u.email, lastSeenAt: u.last_seen_at })) });
  });

  // --- Assistent-Profil (Vertrag 2.4) -------------------------------------------------------------
  // Nur das Profil — ohne eigenes Backend für /api/assistant/interpret zeigt das Widget den
  // generischen Platzhalter, aber Titel/Beispiele kommen schon von hier.
  app.get("/api/assistant/profile", (req, res) => {
    res.json({
      title: "Runbook-Assistent",
      intro: "Frag nach dem nächsten Schritt, fehlenden Nachweisen oder lass den Abschlussbericht vorbereiten.",
      placeholder: "z. B. Erkläre den nächsten Schritt",
      examples: ["Erkläre den nächsten Schritt", "Welche Nachweise fehlen im Durchlauf?", "Bereite den Abschlussbericht vor"],
      capabilities: [],
    });
  });

  // --- Kunden ------------------------------------------------------------------------------------
  // Die Tabelle ist nur noch der Cache des Kundenstamms: gelesen wird lokal (ensureFresh holt bei
  // Bedarf nach), geschrieben wird immer zuerst zentral (sync.create/rename/remove). Ohne
  // CUSTOMERS_INTERNAL_SECRET ist sync null — Schreiben antwortet 503, Lesen bleibt unverändert.
  function customerRow(c) {
    return { id: c.id, name: c.name, createdAt: c.created_at, centralId: c.central_id || null, number: c.number || null, active: !!c.active };
  }
  function actorOf(req) {
    const u = authUser(req);
    return u.username || u.name;
  }
  // Fehler des Kundenstamms in eine Antwort übersetzen: Dienst nicht erreichbar → 503,
  // Namensdublette → 409 samt `existing`. Alles andere gehört in den zentralen Error-Handler.
  function sendCustomersError(res, err) {
    if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
    if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
    throw err;
  }
  app.get("/api/customers", async (req, res) => {
    if (sync) await sync.ensureFresh();
    const counts = new Map(q.customerRunCounts.all().map((r) => [r.customer_id, r.n]));
    res.json({ customers: q.customers.all().map((c) => ({ ...customerRow(c), runCount: counts.get(c.id) || 0 })) });
  });
  app.post("/api/customers", async (req, res) => {
    const v = validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (!sync) return res.status(503).json({ error: UNAVAILABLE_MESSAGE });
    try {
      const row = await sync.create({ name: v.value.name, actor: actorOf(req) });
      res.status(201).json(customerRow(row));
    } catch (err) {
      sendCustomersError(res, err);
    }
  });
  app.put("/api/customers/:id", async (req, res) => {
    const row = q.customerById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (!sync) return res.status(503).json({ error: UNAVAILABLE_MESSAGE });
    try {
      const updated = await sync.rename(row.id, v.value.name, actorOf(req));
      res.json(customerRow(updated));
    } catch (err) {
      sendCustomersError(res, err);
    }
  });
  app.delete("/api/customers/:id", async (req, res) => {
    const row = q.customerById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!sync) return res.status(503).json({ error: UNAVAILABLE_MESSAGE });
    try {
      // Soft-Delete im Kundenstamm: die lokale Zeile wird inaktiv, nicht gelöscht — Durchläufe
      // behalten ihre Zuordnung (anders als früher, wo DELETE die Zeile entfernte und
      // runs.customer_id per ON DELETE SET NULL auf NULL fiel).
      await sync.remove(row.id, actorOf(req));
      res.json({ ok: true });
    } catch (err) {
      sendCustomersError(res, err);
    }
  });

  // --- Gerät (doku, Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2) ---------------------
  // runbooks kennt selbst keine Geräte; die Auswahlliste für "Durchlauf anlegen" kommt aus doku und
  // braucht dessen ZENTRALE Kundenkennung. Fehlt sie (kein Kundenstamm angebunden), bleibt der
  // Baustein aus (dasselbe Muster wie tickets' GET /api/customers/:id/devices).
  app.get("/api/customers/:id/devices", async (req, res) => {
    const customer = q.customerById.get(req.params.id);
    if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
    const result = await dokuDevices.fetchDevices(customer.central_id || null, {
      baseUrl: process.env.DOKU_URL || "http://doku:3000",
      secret: CUSTOMERS_INTERNAL_SECRET,
    });
    res.json(result);
  });

  // --- Vorlagen ----------------------------------------------------------------------------------
  function templateRow(t, { withSteps = true, runCount } = {}) {
    const steps = parseSteps(t.steps_json);
    const out = {
      id: t.id,
      name: t.name,
      description: t.description,
      category: t.category,
      version: t.version,
      archived: !!t.archived,
      createdBy: t.created_by,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      stepCount: steps.length,
      requiredCount: steps.filter((s) => s.required).length,
      estimateMinutes: steps.reduce((sum, s) => sum + (Number(s.estimate_minutes) || 0), 0),
    };
    if (runCount !== undefined) out.runCount = runCount;
    if (withSteps) out.steps = steps;
    return out;
  }

  app.get("/api/templates", (req, res) => {
    const counts = new Map(q.templateRunCounts.all().map((r) => [r.template_id, r.n]));
    let rows = q.templates.all();
    if (req.query.archived === "false" || req.query.archived === "0") rows = rows.filter((t) => !t.archived);
    if (req.query.archived === "true" || req.query.archived === "1") rows = rows.filter((t) => !!t.archived);
    res.json({ templates: rows.map((t) => templateRow(t, { withSteps: false, runCount: counts.get(t.id) || 0 })) });
  });

  app.get("/api/templates/:id", (req, res) => {
    const t = q.templateById.get(req.params.id);
    if (!t) return res.status(404).json({ error: "Nicht gefunden" });
    res.json(templateRow(t));
  });

  const createTemplate = db.transaction((v, by) => {
    const now = Date.now();
    const json = JSON.stringify(v.steps);
    const info = q.insertTemplate.run(v.name, v.description, v.category, json, by, now, now);
    q.insertVersion.run(info.lastInsertRowid, 1, json, now);
    return info.lastInsertRowid;
  });

  app.post("/api/templates", (req, res) => {
    const v = validateTemplate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const by = rememberUser(req).name;
    const id = createTemplate(v.value, by);
    res.status(201).json(templateRow(q.templateById.get(id)));
  });

  // Jede Änderung an den Schritten erhöht die Version und legt eine Kopie ab; reine Änderungen an
  // Name/Beschreibung/Kategorie nicht (die Versionshistorie zeigt, was ein Durchlauf kopiert hat).
  // Verglichen wird in normalisierter Form (beide Seiten durch validateSteps), damit weder
  // Schlüsselreihenfolge noch `required: true` gegen `1` eine Scheinänderung ergeben.
  function normalizedStepsJson(steps) {
    const r = validateSteps(steps);
    return JSON.stringify(r.error ? steps : r.value);
  }
  const updateTemplate = db.transaction((row, v) => {
    const now = Date.now();
    const json = JSON.stringify(v.steps);
    const stepsChanged = json !== normalizedStepsJson(parseSteps(row.steps_json));
    const version = stepsChanged ? row.version + 1 : row.version;
    q.updateTemplate.run(v.name, v.description, v.category, json, version, now, row.id);
    if (stepsChanged) q.insertVersion.run(row.id, version, json, now);
    return version;
  });

  app.put("/api/templates/:id", (req, res) => {
    const row = q.templateById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (row.archived) return res.status(400).json({ error: "Archivierte Vorlage kann nicht bearbeitet werden" });
    const v = validateTemplate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const version = updateTemplate(row, v.value);
    logEvent({
      entity: "template", entityId: row.id, action: "template_updated", actor: actorName(req),
      before: { name: row.name, category: row.category, version: row.version },
      after: { name: v.value.name, category: v.value.category, version },
    });
    res.json(templateRow(q.templateById.get(row.id)));
  });

  app.post("/api/templates/:id/duplicate", (req, res) => {
    const row = q.templateById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const by = rememberUser(req).name;
    const name = `${row.name} (Kopie)`.slice(0, 120);
    const id = createTemplate({ name, description: row.description, category: row.category, steps: parseSteps(row.steps_json) }, by);
    res.status(201).json(templateRow(q.templateById.get(id)));
  });

  app.patch("/api/templates/:id/archive", (req, res) => {
    const row = q.templateById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const archived = req.body && req.body.archived === false ? 0 : 1;
    q.setArchived.run(archived, Date.now(), row.id);
    if (archived !== row.archived) {
      logEvent({ entity: "template", entityId: row.id, action: archived ? "template_archived" : "template_restored", actor: actorName(req), before: { name: row.name } });
    }
    res.json(templateRow(q.templateById.get(row.id)));
  });

  app.get("/api/templates/:id/versions", (req, res) => {
    const row = q.templateById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({
      templateId: row.id,
      currentVersion: row.version,
      versions: q.versions.all(row.id).map((v) => {
        const steps = parseSteps(v.steps_json);
        return { id: v.id, version: v.version, createdAt: v.created_at, stepCount: steps.length, steps };
      }),
    });
  });

  // --- Zeitpläne (Paket J: Durchläufe automatisch starten) ----------------------------------------
  function dedupeByCustomer(rows) {
    const seen = new Set();
    return rows.filter((r) => (seen.has(r.customer_id) ? false : seen.add(r.customer_id)));
  }
  function scheduleLogView(s) {
    return {
      templateId: s.template_id, interval: s.interval, weekday: s.weekday, dayOfMonth: s.day_of_month, month: s.month,
      assignee: s.assignee, assigneeKind: s.assignee_kind, active: !!s.active, dueDays: s.due_days, skipIfOpen: !!s.skip_if_open,
      customerIds: q.scheduleCustomerIds.all(s.id).map((c) => c.customer_id),
    };
  }
  function scheduleRow(s) {
    const tpl = q.templateById.get(s.template_id);
    const customers = q.scheduleCustomerNames.all(s.id);
    return {
      id: s.id,
      templateId: s.template_id,
      templateName: tpl ? tpl.name : null,
      templateArchived: tpl ? !!tpl.archived : true,
      interval: s.interval,
      weekday: s.weekday,
      dayOfMonth: s.day_of_month,
      month: s.month,
      rhythm: schedule.describe({ interval: s.interval, weekday: s.weekday, dayOfMonth: s.day_of_month, month: s.month }),
      assignee: s.assignee,
      assigneeKind: s.assignee_kind,
      active: !!s.active,
      nextRunAt: s.next_run_at,
      dueDays: s.due_days,
      skipIfOpen: !!s.skip_if_open,
      // Stapelschutz-Protokoll: je Kunde der letzte übersprungene Termin, solange der vorige
      // Durchlauf noch offen ist.
      skipped: dedupeByCustomer(q.lastSkipForSchedule.all(s.id)).map((k) => ({ customerName: k.customer_name, dueAt: k.due_at, runId: k.run_id })),
      customerIds: customers.map((c) => c.id),
      customers: customers.map((c) => ({ id: c.id, name: c.name, active: !!c.active })),
      createdBy: s.created_by,
      createdAt: s.created_at,
    };
  }

  const createSchedule = db.transaction((v, by, now) => {
    const next = schedule.firstRunAt({ interval: v.interval, weekday: v.weekday, dayOfMonth: v.dayOfMonth, month: v.month }, now);
    if (next == null) return { error: "Termin konnte nicht berechnet werden" };
    const info = q.insertSchedule.run(v.templateId, v.interval, v.weekday, v.dayOfMonth, v.month, v.assignee, v.assigneeKind, next, by, now, v.dueDays, v.skipIfOpen);
    for (const cid of v.customerIds) q.insertScheduleCustomer.run(info.lastInsertRowid, cid);
    return { id: info.lastInsertRowid };
  });

  app.get("/api/templates/:id/schedules", (req, res) => {
    const tpl = q.templateById.get(req.params.id);
    if (!tpl) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ schedules: q.schedulesForTemplate.all(tpl.id).map(scheduleRow) });
  });

  app.get("/api/schedules", (req, res) => {
    res.json({ schedules: q.allSchedules.all().map(scheduleRow) });
  });

  app.post("/api/templates/:id/schedules", (req, res) => {
    const tpl = q.templateById.get(req.params.id);
    if (!tpl) return res.status(404).json({ error: "Nicht gefunden" });
    if (tpl.archived) return res.status(400).json({ error: "Archivierte Vorlage kann nicht geplant werden" });
    const v = validateScheduleCreate({ ...req.body, templateId: tpl.id });
    if (v.error) return res.status(400).json({ error: v.error });
    for (const cid of v.value.customerIds) {
      const c = q.customerById.get(cid);
      if (!c) return res.status(400).json({ error: "Kunde nicht gefunden" });
    }
    const by = rememberUser(req).name;
    const result = createSchedule(v.value, by, Date.now());
    if (result.error) return res.status(400).json({ error: result.error });
    const created = q.scheduleById.get(result.id);
    logEvent({ entity: "schedule", entityId: created.id, action: "schedule_created", actor: by, after: scheduleLogView(created) });
    res.status(201).json(scheduleRow(created));
  });

  app.patch("/api/schedules/:id", (req, res) => {
    const row = q.scheduleById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = validateSchedulePatch(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    for (const cid of p.customerIds) {
      if (!q.customerById.get(cid)) return res.status(400).json({ error: "Kunde nicht gefunden" });
    }
    // Jedes Feld ist einzeln optional (Pausieren/Aktivieren schickt nur { active }) — fehlende
    // Felder behalten den bisherigen Wert. Termin nur neu berechnen, wenn der Takt sich WIRKLICH
    // ändert, sonst würde ein reines Ein-/Ausschalten den nächsten Termin unbeabsichtigt verschieben.
    const interval = p.hasInterval ? p.interval : row.interval;
    const weekday = p.hasInterval ? p.weekday : row.weekday;
    const dayOfMonth = p.hasInterval ? p.dayOfMonth : row.day_of_month;
    const month = p.hasInterval ? p.month : row.month;
    const assignee = p.hasAssignee ? p.assignee : row.assignee;
    const assigneeKind = p.hasAssignee ? p.assigneeKind : row.assignee_kind;
    const rhythmChanged = p.hasInterval && (interval !== row.interval || weekday !== row.weekday || dayOfMonth !== row.day_of_month || month !== row.month);
    const next = rhythmChanged ? schedule.firstRunAt({ interval, weekday, dayOfMonth, month }, Date.now()) : row.next_run_at;
    if (next == null) return res.status(400).json({ error: "Termin konnte nicht berechnet werden" });
    const active = p.active !== undefined ? p.active : row.active;
    const dueDays = p.hasDueDays ? p.dueDays : row.due_days;
    const skipIfOpen = p.hasSkipIfOpen ? p.skipIfOpen : row.skip_if_open;
    const before = scheduleLogView(row);
    const actor = actorName(req);
    const tx = db.transaction(() => {
      db.prepare("UPDATE schedules SET interval = ?, weekday = ?, day_of_month = ?, month = ?, assignee = ?, assignee_kind = ?, active = ?, next_run_at = ?, due_days = ?, skip_if_open = ? WHERE id = ?")
        .run(interval, weekday, dayOfMonth, month, assignee, assigneeKind, active, next, dueDays, skipIfOpen, row.id);
      if (p.hasCustomerIds) {
        q.deleteScheduleCustomers.run(row.id);
        for (const cid of p.customerIds) q.insertScheduleCustomer.run(row.id, cid);
      }
      logEvent({ entity: "schedule", entityId: row.id, action: "schedule_updated", actor, before, after: scheduleLogView(q.scheduleById.get(row.id)) });
    });
    tx();
    res.json(scheduleRow(q.scheduleById.get(row.id)));
  });

  app.delete("/api/schedules/:id", (req, res) => {
    const row = q.scheduleById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const before = scheduleLogView(row);
    q.deleteSchedule.run(row.id);
    logEvent({ entity: "schedule", entityId: row.id, action: "schedule_deleted", actor: actorName(req), before });
    res.json({ ok: true });
  });

  // --- Regeln Ticket-Kategorie → Vorlage (Reiter "Automatisierung") -------------------------------
  function ruleRow(r) {
    const tpl = q.templateById.get(r.template_id);
    return {
      id: r.id,
      category: r.category,
      templateId: r.template_id,
      templateName: tpl ? tpl.name : null,
      templateArchived: tpl ? !!tpl.archived : true,
      active: !!r.active,
      createdBy: r.created_by,
      createdAt: r.created_at,
    };
  }

  app.get("/api/rules", (req, res) => {
    res.json({ rules: q.allRules.all().map(ruleRow) });
  });

  app.post("/api/rules", (req, res) => {
    const v = validateRuleCreate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const tpl = q.templateById.get(v.value.templateId);
    if (!tpl) return res.status(400).json({ error: "Vorlage nicht gefunden" });
    const by = rememberUser(req).name;
    const info = q.insertRule.run(v.value.category, v.value.templateId, by, Date.now());
    logEvent({ entity: "rule", entityId: Number(info.lastInsertRowid), action: "rule_created", actor: by, after: { category: v.value.category, templateId: v.value.templateId } });
    res.status(201).json(ruleRow(q.ruleById.get(info.lastInsertRowid)));
  });

  app.patch("/api/rules/:id", (req, res) => {
    const row = q.ruleById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const active = req.body && req.body.active === false ? 0 : 1;
    q.setRuleActive.run(active, row.id);
    if (active !== row.active) logEvent({ entity: "rule", entityId: row.id, action: active ? "rule_enabled" : "rule_disabled", actor: actorName(req), before: { category: row.category, templateId: row.template_id } });
    res.json(ruleRow(q.ruleById.get(row.id)));
  });

  app.delete("/api/rules/:id", (req, res) => {
    const row = q.ruleById.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    q.deleteRule.run(row.id);
    logEvent({ entity: "rule", entityId: row.id, action: "rule_deleted", actor: actorName(req), before: { category: row.category, templateId: row.template_id, active: !!row.active } });
    res.json({ ok: true });
  });

  // --- Durchläufe --------------------------------------------------------------------------------
  function stepRow(s) {
    return {
      id: s.id,
      position: s.position,
      title: s.title,
      description: s.description,
      role: s.role,
      required: !!s.required,
      estimateMinutes: s.estimate_minutes,
      done: !!s.done,
      doneBy: s.done_by,
      doneAt: s.done_at,
      skipped: !!s.skipped,
      skipReason: s.skip_reason,
      note: s.note,
      proofUrl: s.proof_url || "",
    };
  }

  function runRow(r, steps, now) {
    return {
      id: r.id,
      templateId: r.template_id,
      templateName: r.template_name,
      templateVersion: r.template_version,
      customerId: r.customer_id,
      customerName: r.customer_name,
      title: r.title,
      subject: r.subject,
      assignee: r.assignee,
      assigneeGroup: r.assignee_group || "",
      // Anzeige: Person vor Gruppe — eine übernommene Gruppen-Aufgabe zeigt die Person.
      assigneeName: r.assignee ? r.assignee_name || r.assignee : r.assignee_group ? `Gruppe ${r.assignee_group}` : "",
      dueAt: r.due_at,
      status: r.status,
      overdue: isOverdue(r, now),
      notes: r.notes,
      ticketRef: r.ticket_ref || "",
      ticketId: r.ticket_id ?? null,
      deviceKey: r.device_key || "",
      deviceName: r.device_name || "",
      source: r.source || "manual",
      scheduleId: r.schedule_id ?? null,
      customerCentralId: r.customer_central_id || null,
      createdBy: r.created_by,
      createdAt: r.created_at,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      firstCompletedAt: r.first_completed_at ?? null,
      portalVisible: !!r.portal_visible,
      portalReleasedAt: r.portal_visible ? r.portal_released_at ?? null : null,
      portalReleasedBy: r.portal_visible ? r.portal_released_by || "" : "",
      portalSha256: r.portal_visible ? r.portal_sha256 || null : null,
      progress: computeProgress(steps),
    };
  }
  // „Meine“ Durchläufe: mir persönlich zugewiesen oder — ohne Person — einer meiner Gruppen (R1).
  function isMine(r, me) {
    if (r.assignee) return r.assignee === me.username;
    return !!r.assigneeGroup && me.groups.includes(r.assigneeGroup);
  }

  // Fortschritt aller Durchläufe in einem Rutsch (statt einer Abfrage je Zeile).
  function stepsByRun() {
    const map = new Map();
    for (const s of q.stepProgressAll.all()) {
      if (!map.has(s.run_id)) map.set(s.run_id, []);
      map.get(s.run_id).push(s);
    }
    return map;
  }

  function listRuns(query) {
    const now = Date.now();
    const steps = stepsByRun();
    let rows = q.runsAll.all();
    if (query.status && STATUSES.includes(query.status)) rows = rows.filter((r) => r.status === query.status);
    if (query.customerId) rows = rows.filter((r) => String(r.customer_id) === String(query.customerId));
    if (query.assignee) {
      const a = String(query.assignee);
      rows = a.startsWith("group:") ? rows.filter((r) => !r.assignee && r.assignee_group === a.slice(6)) : rows.filter((r) => r.assignee === a);
    }
    if (query.templateId) rows = rows.filter((r) => String(r.template_id) === String(query.templateId));
    if (query.overdue === "true" || query.overdue === "1") rows = rows.filter((r) => isOverdue(r, now));
    if (query.q) {
      const needle = String(query.q).toLowerCase();
      rows = rows.filter((r) => [r.title, r.subject, r.customer_name, r.template_name, r.assignee, r.assignee_name, r.assignee_group].some((v) => v && String(v).toLowerCase().includes(needle)));
    }
    return rows.map((r) => runRow(r, steps.get(r.id) || [], now));
  }

  app.get("/api/runs", (req, res) => {
    res.json({ runs: listRuns(req.query) });
  });

  app.get("/api/dashboard", (req, res) => {
    const me = rememberUser(req);
    const now = Date.now();
    const steps = stepsByRun();
    const rows = q.runsAll.all().map((r) => runRow(r, steps.get(r.id) || [], now));
    const counts = { offen: 0, inArbeit: 0, erledigt: 0, abgebrochen: 0, ueberfaellig: 0 };
    const byAssignee = new Map();
    for (const r of rows) {
      if (r.status === "offen") counts.offen++;
      else if (r.status === "in_arbeit") counts.inArbeit++;
      else if (r.status === "erledigt") counts.erledigt++;
      else counts.abgebrochen++;
      if (r.overdue) counts.ueberfaellig++;
      if (r.status === "offen" || r.status === "in_arbeit") {
        const key = r.assignee || (r.assigneeGroup ? `group:${r.assigneeGroup}` : "");
        if (!byAssignee.has(key)) byAssignee.set(key, { assignee: key, assigneeName: key ? r.assigneeName : "Nicht zugewiesen", offen: 0, inArbeit: 0, ueberfaellig: 0 });
        const a = byAssignee.get(key);
        if (r.status === "offen") a.offen++;
        else a.inArbeit++;
        if (r.overdue) a.ueberfaellig++;
      }
    }
    res.json({
      counts,
      byAssignee: [...byAssignee.values()].sort((a, b) => b.ueberfaellig - a.ueberfaellig || b.inArbeit + b.offen - (a.inArbeit + a.offen) || a.assigneeName.localeCompare(b.assigneeName, "de")),
      overdue: rows.filter((r) => r.overdue),
      mine: rows.filter((r) => isMine(r, me) && (r.status === "offen" || r.status === "in_arbeit")),
    });
  });

  // extra: { source, scheduleId, ticketId, ticketRef } — alle optional, Vorgabe = von Hand
  // angelegt. Vom Zeitplan-Job (startScheduledRun) und vom internen Endpunkt für tickets genutzt,
  // damit ein Durchlauf von Anfang an weiß, wodurch er entstanden ist (Oberfläche, Berichte).
  const createRun = db.transaction((v, template, by, extra = {}) => {
    const now = Date.now();
    const title = v.title || (v.subject ? `${template.name} – ${v.subject}` : template.name);
    const info = q.insertRun.run(
      template.id, template.version, v.customerId, title.slice(0, 200), v.subject, v.assignee, v.assigneeGroup || "", v.dueAt, v.notes, by, now,
      extra.source || "manual", extra.scheduleId ?? null, extra.ticketId ?? null, extra.ticketRef || "",
      v.deviceKey || "", v.deviceName || ""
    );
    const steps = parseSteps(template.steps_json);
    steps.forEach((s, i) => {
      q.insertRunStep.run(info.lastInsertRowid, i + 1, s.title, s.description || "", s.role || "", s.required ? 1 : 0, s.estimate_minutes == null ? null : s.estimate_minutes);
    });
    const runId = Number(info.lastInsertRowid);
    logEvent({
      runId, entityId: runId, action: "run_created", actor: by, at: now,
      after: { source: extra.source || "manual", templateVersion: template.version, assignee: v.assignee || null, assigneeGroup: v.assigneeGroup || null, dueAt: v.dueAt },
    });
    return runId;
  });

  app.post("/api/runs", (req, res) => {
    const v = validateRunCreate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const template = q.templateById.get(v.value.templateId);
    if (!template) return res.status(400).json({ error: "Vorlage nicht gefunden" });
    if (template.archived) return res.status(400).json({ error: "Archivierte Vorlage kann nicht gestartet werden" });
    if (v.value.customerId != null) {
      const c = q.customerById.get(v.value.customerId);
      // Ein Kunde im Papierkorb gilt als nicht vorhanden — auch als Ziel eines neuen Durchlaufs.
      if (!c || !c.active) return res.status(400).json({ error: "Kunde nicht gefunden" });
    }
    const by = rememberUser(req).name;
    const id = createRun(v.value, template, by);
    res.status(201).json(runDetail(id));
  });

  function runDetail(id) {
    const r = q.runById.get(id);
    if (!r) return null;
    const steps = q.stepsForRun.all(r.id);
    const out = runRow(r, steps, Date.now());
    out.steps = steps.map(stepRow);
    return out;
  }

  // Direktaufruf per ID: ein Durchlauf, dessen Kunde im Papierkorb ist, antwortet 404 mit einer
  // eigenen Meldung statt der generischen "Nicht gefunden" — das unterscheidet eine bewusste Sperre
  // von einem falschen Link. Jede Route, die einen Durchlauf per ID lädt, geht über diesen Helfer.
  function loadVisibleRun(req, res) {
    const row = q.runById.get(req.params.id);
    if (!row) {
      res.status(404).json({ error: "Nicht gefunden" });
      return null;
    }
    if (row.customer_id != null && !row.customer_active) {
      res.status(404).json({ error: "Kunde im Papierkorb" });
      return null;
    }
    return row;
  }

  app.get("/api/runs/:id", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    res.json(runDetail(run.id));
  });

  // Schreibt den abgeleiteten Status samt started_at/completed_at zurück und protokolliert den
  // Wechsel. `prevStatus` ist der tatsächlich gespeicherte Status (bei der Wiederaufnahme ruft PATCH
  // mit dem gewünschten Status auf). Beim Wechsel auf „erledigt“ wird der Stand festgeschrieben
  // (JSON + SHA-256, R2).
  // Re-Audit R3 R-R1: Verlässt ein freigegebener Durchlauf den Status „erledigt“ (Schritt
  // zurückgesetzt, wieder aufgenommen, abgebrochen), fällt die Portal-Freigabe weg — nach erneutem
  // Abschluss erscheint er erst wieder, wenn jemand mit „runbooks.portal“ neu freigibt.
  function withdrawPortal(runId, now, actor, reason) {
    const info = db.prepare("UPDATE runs SET portal_visible = 0 WHERE id = ? AND portal_visible = 1").run(runId);
    if (info.changes) {
      logEvent({ runId, entityId: runId, action: "run_portal", actor, at: now, reason, before: { portalVisible: true }, after: { portalVisible: false } });
    }
  }
  // Letzter festgeschriebener Abschlussstand ({ sha256, snapshot }) aus dem Protokoll.
  function latestCompletion(runId) {
    const e = db.prepare("SELECT after_json FROM audit_log WHERE run_id = ? AND action = 'run_completed' ORDER BY at DESC, id DESC LIMIT 1").get(runId);
    const c = e ? parseJson(e.after_json) : null;
    return c && c.snapshot ? c : null;
  }

  function syncRunStatus(run, steps, now, actor, prevStatus = run.status) {
    const status = deriveStatus(run.status, steps);
    const p = computeProgress(steps);
    const startedAt = run.started_at || (p.finished > 0 || status === "in_arbeit" ? now : null);
    const completedAt = status === "erledigt" ? run.completed_at || now : null;
    q.updateRunStatus.run(status, startedAt, completedAt, completedAt, run.id);
    if (status !== prevStatus) {
      logEvent({ runId: run.id, entityId: run.id, action: "run_status", actor, at: now, before: { status: prevStatus }, after: { status } });
      if (status === "erledigt") logEvent({ runId: run.id, entityId: run.id, action: "run_completed", actor, at: now, after: completionSnapshot(run.id) });
    }
    if (status !== "erledigt") withdrawPortal(run.id, now, actor, "Durchlauf wieder geöffnet — nach erneutem Abschluss neu freigeben");
    return status;
  }

  app.patch("/api/runs/:id", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    if (!mayChangeCompleted(req, res, run)) return;
    const v = validateRunPatch(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    // Abgebrochen = schreibgeschützt (wie die Schritte); nur die Wiederaufnahme selbst darf im
    // selben Aufruf Zuständigkeit/Frist/Notizen mitbringen. Erledigtes lässt sich nicht abbrechen.
    if (run.status === "abgebrochen" && p.status === undefined) {
      return res.status(400).json({ error: "Durchlauf ist abgebrochen — erst wieder aufnehmen" });
    }
    if (run.status === "erledigt" && p.status === "abgebrochen") {
      return res.status(400).json({ error: "Erledigter Durchlauf kann nicht abgebrochen werden" });
    }
    const actor = actorName(req);
    const reason = reasonOf(req.body);
    const tx = db.transaction(() => {
      const now = Date.now();
      const sets = [];
      const args = [];
      const before = {};
      const after = {};
      const change = (field, column, value) => {
        if (value === undefined) return;
        sets.push(`${column} = ?`);
        args.push(value);
        if ((run[column] ?? null) !== (value ?? null)) {
          before[field] = run[column] ?? null;
          after[field] = value ?? null;
        }
      };
      change("assignee", "assignee", p.assignee);
      change("dueAt", "due_at", p.dueAt);
      change("notes", "notes", p.notes);
      change("subject", "subject", p.subject);
      change("ticketRef", "ticket_ref", p.ticketRef);
      if (sets.length) db.prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).run(...args, run.id);
      // Kopfdaten (auch fremder Durchläufe) nur mit Protokoll (R2).
      if (Object.keys(after).length) logEvent({ runId: run.id, entityId: run.id, action: "run_changed", actor, at: now, reason, before, after });
      if (p.status !== undefined) {
        if (p.status === "abgebrochen") {
          q.updateRunStatus.run("abgebrochen", run.started_at, null, null, run.id);
          withdrawPortal(run.id, now, actor, "Durchlauf abgebrochen");
          if (run.status !== "abgebrochen") {
            logEvent({ runId: run.id, entityId: run.id, action: "run_cancelled", actor, at: now, reason, before: { status: run.status }, after: { status: "abgebrochen" } });
          }
        } else {
          // „offen“/„in_arbeit“ von Hand = Wiederaufnahme; der Schrittstand entscheidet dann mit.
          syncRunStatus({ ...run, status: p.status }, q.stepsForRun.all(run.id), now, actor, run.status);
        }
      }
    });
    tx();
    res.json(runDetail(run.id));
  });

  app.delete("/api/runs/:id", (req, res) => {
    if (!authUser(req).isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
    const run = loadVisibleRun(req, res);
    if (!run) return;
    // Das Protokoll überlebt das Löschen (audit_log ohne Fremdschlüssel): wer hat welchen
    // Durchlauf mit welchem Stand entfernt.
    const snapshot = completionSnapshot(run.id);
    db.transaction(() => {
      q.deleteRun.run(run.id);
      logEvent({ runId: run.id, entityId: run.id, action: "run_deleted", actor: actorName(req), reason: reasonOf(req.body), before: snapshot, customerId: run.customer_id ?? null });
    })();
    res.json({ ok: true });
  });

  app.patch("/api/runs/:id/steps/:stepId", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    if (!mayChangeCompleted(req, res, run)) return;
    const step = q.stepById.get(req.params.stepId, run.id);
    if (!step) return res.status(404).json({ error: "Schritt nicht gefunden" });
    if (run.status === "abgebrochen") return res.status(400).json({ error: "Durchlauf ist abgebrochen — erst wieder aufnehmen" });
    const me = rememberUser(req);
    const actor = me.name || me.username;
    const now = Date.now();
    const r = applyStepPatch(step, req.body, { by: actor, now });
    if (r.error) return res.status(400).json({ error: r.error });
    const cols = Object.keys(r.value);
    const change = describeStepChange(step, r.value);
    const tx = db.transaction(() => {
      db.prepare(`UPDATE run_steps SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => r.value[c]), step.id);
      if (change.changed) {
        const reason = change.action === "step_skipped" ? r.value.skip_reason : reasonOf(req.body);
        logEvent({ runId: run.id, stepId: step.id, entity: "step", entityId: step.id, action: change.action, actor, at: now, reason, before: change.before, after: change.after });
      }
      syncRunStatus(run, q.stepsForRun.all(run.id), now, actor);
    });
    tx();
    res.json(runDetail(run.id));
  });

  // Druckdaten für den Nachweis: alles, was auf dem Papier stehen muss, in einem Aufruf.
  app.get("/api/runs/:id/report", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    const out = runDetail(run.id);
    const me = rememberUser(req);
    const events = runEvents(run, q.stepsForRun.all(run.id));
    const completed = [...events].reverse().find((e) => e.action === "run_completed");
    res.json({
      run: out,
      generatedAt: Date.now(),
      generatedBy: me.name || me.username,
      brandName: BRAND_NAME,
      // Herkunft und Verknüpfungen gehören auf den Nachweis (R2).
      source: out.source,
      ticketRef: out.ticketRef,
      deviceName: out.deviceName,
      changesAfterCompletion: changesAfterCompletion(run, events),
      completionHash: completed && completed.after ? completed.after.sha256 : null,
      events,
      steps: out.steps.map((s) => ({
        position: s.position,
        title: s.title,
        required: s.required,
        status: s.done ? "erledigt" : s.skipped ? "übersprungen" : "offen",
        by: s.doneBy,
        at: s.doneAt,
        note: [s.note, s.skipped && s.skipReason ? `Grund: ${s.skipReason}` : ""].filter(Boolean).join(" — "),
        proofUrl: s.proofUrl,
      })),
    });
  });

  // Schalter „Im Kundenportal zeigen“ (Tiefe-Runde portal-inhalte, Audit A5 R10): nur für erledigte
  // Durchläufe mit Kunde; der Kunde (Kontakte mit „alle Tickets“) sieht dann Titel, Gerät, Datum und
  // je Schritt Titel/Status/Datum -- nie Notizen, Nachweis-Links oder Namen. Steht im Protokoll.
  app.patch("/api/runs/:id/portal", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    const body = req.body || {};
    if (typeof body.visible !== "boolean") return res.status(400).json({ error: "visible (true/false) erforderlich" });
    if (body.visible && run.status !== "erledigt") return res.status(409).json({ error: "Nur abgeschlossene Durchläufe können im Kundenportal erscheinen." });
    if (body.visible && run.customer_id == null) return res.status(409).json({ error: "Der Durchlauf hat keinen Kunden." });
    const ref = run.portal_ref || crypto.randomBytes(18).toString("base64url");
    const actor = actorName(req);
    db.transaction(() => {
      if (body.visible) {
        // Re-Audit R3 R-R1: Freigabe = Kopie des festgeschriebenen Abschlussstands (run_completed).
        // Fehlt er (Abschluss vor dem Protokoll), wird er jetzt aus dem erledigten Stand erzeugt und
        // als eigener run_completed-Eintrag festgeschrieben.
        let completion = latestCompletion(run.id);
        if (!completion) {
          completion = completionSnapshot(run.id);
          logEvent({ runId: run.id, entityId: run.id, action: "run_completed", actor, reason: "Für die Portal-Freigabe festgeschrieben", after: completion });
        }
        const view = portalNachweis.portalFromCompletion(completion);
        db.prepare(
          "UPDATE runs SET portal_visible = 1, portal_ref = ?, portal_snapshot = ?, portal_sha256 = ?, portal_released_at = ?, portal_released_by = ? WHERE id = ?"
        ).run(ref, JSON.stringify(view), completion.sha256 || null, Date.now(), actor, run.id);
        logEvent({ runId: run.id, action: "run_portal", before: { portalVisible: !!run.portal_visible }, after: { portalVisible: true, sha256: completion.sha256 || null }, actor });
      } else {
        db.prepare("UPDATE runs SET portal_visible = 0, portal_ref = ? WHERE id = ?").run(ref, run.id);
        logEvent({ runId: run.id, action: "run_portal", before: { portalVisible: !!run.portal_visible }, after: { portalVisible: false }, actor });
      }
    })();
    res.json(runDetail(run.id));
  });

  app.get("/api/runs/:id/events", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    const events = runEvents(run, q.stepsForRun.all(run.id));
    res.json({ events, changesAfterCompletion: changesAfterCompletion(run, events) });
  });

  // Protokoll der Automatisierung (Vorlagen archivieren, Zeitpläne, Regeln) für den Reiter
  // „Automatisierung“ — neueste zuerst.
  app.get("/api/audit-log", (req, res) => {
    // Recht „runbooks.protokoll“ prüft die Regeltabelle (lib/permissions.js).
    const entities = ["template", "schedule", "rule"];
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const rows = db
      .prepare(`SELECT * FROM audit_log WHERE entity IN (${entities.map(() => "?").join(",")}) ORDER BY at DESC, id DESC LIMIT ?`)
      .all(...entities, limit);
    res.json({ events: rows.map((e) => ({ ...eventRow(e, new Map()), entity: e.entity, entityId: e.entity_id })) });
  });

  // --- Zeitplan-Job: fällige Zeitpläne automatisch starten (Auftrag Z1) ----------------------------
  // Beansprucht die Fälligkeit (schedule_id, customer_id, due_at) UND legt den Durchlauf in EINER
  // Transaktion an: INSERT OR IGNORE auf den UNIQUE-Index entscheidet, wer zuerst kommt — ein
  // zweiter, gleichzeitiger oder späterer Lauf des Jobs (Neustart, zwei Repliken, der 15-Minuten-
  // Takt kommt vor Ablauf der vorigen Fälligkeit erneut vorbei) sieht `changes === 0` und lässt die
  // Finger davon, statt einen zweiten Durchlauf für dieselbe Fälligkeit anzulegen.
  //
  // R1: Frist = geplanter Termin + due_days (Vorgabe 7 Tage), eine Gruppe landet in assignee_group
  // statt als Scheinbenutzer in assignee, und mit skip_if_open (Vorgabe an) entsteht kein weiterer
  // Durchlauf, solange der vorige desselben Zeitplans/Kunden offen ist — der Termin wird trotzdem
  // beansprucht (kein erneuter Versuch alle 15 Minuten) und als übersprungen protokolliert.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const startScheduledRun = db.transaction((sched, customer, template, dueAt, now) => {
    const claim = q.claimScheduleRun.run(sched.id, customer.id, dueAt, now);
    if (claim.changes === 0) return null; // schon gestartet (frühere Ausführung)
    if (sched.skip_if_open) {
      const open = q.openRunForSchedule.get(sched.id, customer.id);
      if (open) {
        q.markScheduleRunSkipped.run(open.id, sched.id, customer.id, dueAt);
        logEvent({ runId: open.id, entity: "schedule", entityId: sched.id, action: "schedule_skipped", actor: "Zeitplan", at: now, after: { dueAt } });
        return { skippedFor: open.id };
      }
    }
    const isGroup = sched.assignee_kind === "group";
    const dueDays = Number.isInteger(sched.due_days) && sched.due_days > 0 ? sched.due_days : DEFAULT_DUE_DAYS;
    const title = `${template.name} – ${customer.name}`;
    const runId = createRun(
      {
        customerId: customer.id, title, subject: "", notes: "",
        assignee: isGroup ? "" : sched.assignee, assigneeGroup: isGroup ? sched.assignee : "",
        dueAt: dueAt + dueDays * DAY_MS,
      },
      template, "Zeitplan", { source: "schedule", scheduleId: sched.id }
    );
    q.linkScheduleRun.run(runId, sched.id, customer.id, dueAt);
    return { runId };
  });

  // Ein Durchlauf des Zeitplan-Jobs. Exportiert (app.runDueSchedules), damit Tests ihn mit einer
  // festen Zeit aufrufen können, statt auf den Intervall-Timer zu warten (wie tickets.runMinuteJob).
  async function runDueSchedules(now = Date.now()) {
    const started = [];
    for (const sched of schedule.due(db, now)) {
      const dueAt = sched.next_run_at;
      const template = q.templateById.get(sched.template_id);
      if (!template || template.archived) {
        console.warn(`runbooks: Zeitplan ${sched.id} übersprungen — Vorlage fehlt oder ist archiviert`);
      } else {
        for (const customer of q.scheduleActiveCustomers.all(sched.id)) {
          const result = startScheduledRun(sched, customer, template, dueAt, now);
          const runId = result ? result.runId : null;
          if (result == null) {
            console.log(`runbooks: für Zeitplan „${template.name}“, Kunde „${customer.name}“, Fälligkeit ${new Date(dueAt).toISOString()} schon gestartet`);
          } else if (result.skippedFor) {
            console.log(`runbooks: Zeitplan „${template.name}“, Kunde „${customer.name}“: Termin ${new Date(dueAt).toISOString()} übersprungen — Durchlauf ${result.skippedFor} ist noch offen`);
          } else {
            started.push({
              runId, templateName: template.name, customerName: customer.name, customerCentralId: customer.central_id || null,
              assignee: sched.assignee, assigneeKind: sched.assignee_kind,
            });
          }
        }
      }
      // Immer weiterschalten (auch wenn die Vorlage fehlt oder kein aktiver Kunde übrig ist) — sonst
      // versucht der Job denselben toten Zeitplan alle 15 Minuten erneut. `sched` ist die rohe
      // DB-Zeile (snake_case: day_of_month) — advance()/catchUp() erwarten dayOfMonth; ohne diese
      // Umbenennung läse Number(undefined) daraus NaN und advance() rutschte auf den camelCase-Fallback
      // (aktueller Tag statt geplanter Tag), was die Monatsende-Klemmung nach ein paar Läufen verliert.
      const plan = { interval: sched.interval, weekday: sched.weekday, dayOfMonth: sched.day_of_month, month: sched.month };
      const next = schedule.catchUp(sched.next_run_at, plan, now) || now + schedule.DAY_MS;
      db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run(next, sched.id);
    }
    for (const s of started) {
      await notifyAutoStart({
        templateName: s.templateName, customerName: s.customerName, runId: s.runId,
        runUrl: runUrl(s.runId, s.customerCentralId), assignee: s.assignee, assigneeKind: s.assigneeKind,
      }).catch((err) => console.error("runbooks: Benachrichtigung fehlgeschlagen:", err.message));
    }
    return started;
  }
  app.runDueSchedules = runDueSchedules;

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here is by definition an error no route turned into its own clear
  // message, so it carries internal detail that must not reach a client.
  app.use((err, req, res, next) => {
    if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Ungültiges JSON" });
    if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Anfrage zu groß" });
    console.error("Unhandled route error:", err);
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    const message = status === 500 ? "Interner Fehler" : "Ungültige Anfrage";
    if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
      return res.status(status).json({ error: message });
    }
    res.status(status).type("text/plain").send(message);
  });

  return app;
}

async function start() {
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });
  const app = createApp();
  // sync.start() nach dem Öffnen der DB (die in createApp() bereits offen ist): Übernahme
  // vorhandener Zeilen ohne central_id, erster Pull, Hintergrund-Timer (unref).
  if (app.locals.sync) await app.locals.sync.start();
  // Zeitplan-Job: unref'd, er hält den Prozess nicht am Leben und blockiert kein sauberes Beenden.
  // Ein Fehler wird geloggt, der nächste Durchlauf versucht es erneut (wie tickets.runMinuteJob).
  setInterval(() => {
    app.runDueSchedules().catch((err) => console.error("runbooks: Zeitplan-Job fehlgeschlagen:", err.message));
  }, SCHEDULE_CHECK_INTERVAL_MS).unref();
  // Im Container immer 3000; PORT nur für die lokale Prüfung neben anderen Apps.
  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, () => console.log(`runbooks listening on ${PORT} (${PUBLIC_BASE_URL})`));
}

if (require.main === module) start();

module.exports = { createApp, start, authUser, headerUtf8 };
