// runbooks — Prozessvorlagen und Durchläufe mit Nachweis (Onboarding, Offboarding, Wartung …).
// Logik in lib/, hier nur Routen und Verdrahtung. Keine eigene Anmeldung: Identität kommt aus den
// X-Authentik-*-Headern, die Caddy nach forward_auth setzt; X-Internal-Auth sperrt Direktzugriffe.
//
// PUBLIC PATHS: keine — jeder Pfad (auch /api/*) liegt hinter forward_auth + X-Internal-Auth.
"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb } = require("./lib/db");
const { validateSteps, validateTemplate, validateRunCreate, validateRunPatch, validateCustomer } = require("./lib/validate");
const { computeProgress, deriveStatus, isOverdue, applyStepPatch, STATUSES } = require("./lib/progress");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError, UNAVAILABLE_MESSAGE } = require("./lib/customers-sync");

const DOMAIN = process.env.DOMAIN || "localhost";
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
        adapter: sqliteAdapter(db, {
          table: "customers",
          refs: [["runs", "customer_id"]],
          defaults: () => ({ created_at: Date.now() }),
        }),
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
    const row = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const now = Date.now();
    const runs = db.prepare("SELECT status, due_at FROM runs WHERE customer_id = ?").all(row.id);
    const open = runs.filter((r) => r.status === "offen" || r.status === "in_arbeit").length;
    const overdue = runs.filter((r) => isOverdue(r, now)).length;
    const done = runs.filter((r) => r.status === "erledigt").length;
    res.json({
      items: [
        { label: "Offene Durchläufe", value: open, url: `${PUBLIC_BASE_URL}/#/runs?customerId=${row.id}` },
        { label: "Überfällige Durchläufe", value: overdue, url: `${PUBLIC_BASE_URL}/#/runs?customerId=${row.id}&overdue=true` },
        { label: "Erledigte Durchläufe", value: done, url: `${PUBLIC_BASE_URL}/#/runs?customerId=${row.id}` },
      ],
    });
  });

  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use((req, res, next) => {
    if (!internalAuthOk(req, INTERNAL_SECRET)) return res.status(403).type("text/plain").send("Forbidden");
    next();
  });
  app.set("trust proxy", true);
  app.use(express.json({ limit: "256kb" }));
  app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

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
      `SELECT r.*, c.name AS customer_name, c.active AS customer_active, t.name AS template_name, u.name AS assignee_name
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
      `INSERT INTO runs (template_id, template_version, customer_id, title, subject, assignee, due_at, status, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'offen', ?, ?, ?)`
    ),
    deleteRun: db.prepare("DELETE FROM runs WHERE id = ?"),
    insertRunStep: db.prepare(
      `INSERT INTO run_steps (run_id, position, title, description, role, required, estimate_minutes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ),
    stepsForRun: db.prepare("SELECT * FROM run_steps WHERE run_id = ? ORDER BY position ASC, id ASC"),
    stepById: db.prepare("SELECT * FROM run_steps WHERE id = ? AND run_id = ?"),
    stepProgressAll: db.prepare("SELECT run_id, done, skipped FROM run_steps"),
    updateRunStatus: db.prepare("UPDATE runs SET status = ?, started_at = ?, completed_at = ? WHERE id = ?"),
  };

  function rememberUser(req) {
    const u = authUser(req);
    if (u.username) q.upsertUser.run(u.username, u.name, u.email, Date.now());
    return u;
  }

  // --- Ich ---------------------------------------------------------------------------------------
  app.get("/api/me", (req, res) => {
    const u = rememberUser(req);
    res.json({ username: u.username, name: u.name, email: u.email, isAdmin: u.isAdmin });
  });

  app.get("/api/users", (req, res) => {
    res.json({ users: q.users.all().map((u) => ({ username: u.username, name: u.name, email: u.email, lastSeenAt: u.last_seen_at })) });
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
    updateTemplate(row, v.value);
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
      assigneeName: r.assignee_name || r.assignee,
      dueAt: r.due_at,
      status: r.status,
      overdue: isOverdue(r, now),
      notes: r.notes,
      createdBy: r.created_by,
      createdAt: r.created_at,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      progress: computeProgress(steps),
    };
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
    if (query.assignee) rows = rows.filter((r) => r.assignee === String(query.assignee));
    if (query.templateId) rows = rows.filter((r) => String(r.template_id) === String(query.templateId));
    if (query.overdue === "true" || query.overdue === "1") rows = rows.filter((r) => isOverdue(r, now));
    if (query.q) {
      const needle = String(query.q).toLowerCase();
      rows = rows.filter((r) => [r.title, r.subject, r.customer_name, r.template_name, r.assignee, r.assignee_name].some((v) => v && String(v).toLowerCase().includes(needle)));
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
        const key = r.assignee || "";
        if (!byAssignee.has(key)) byAssignee.set(key, { assignee: key, assigneeName: r.assignee ? r.assigneeName : "Nicht zugewiesen", offen: 0, inArbeit: 0, ueberfaellig: 0 });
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
      mine: rows.filter((r) => r.assignee && r.assignee === me.username && (r.status === "offen" || r.status === "in_arbeit")),
    });
  });

  const createRun = db.transaction((v, template, by) => {
    const now = Date.now();
    const title = v.title || (v.subject ? `${template.name} – ${v.subject}` : template.name);
    const info = q.insertRun.run(template.id, template.version, v.customerId, title.slice(0, 200), v.subject, v.assignee, v.dueAt, v.notes, by, now);
    const steps = parseSteps(template.steps_json);
    steps.forEach((s, i) => {
      q.insertRunStep.run(info.lastInsertRowid, i + 1, s.title, s.description || "", s.role || "", s.required ? 1 : 0, s.estimate_minutes == null ? null : s.estimate_minutes);
    });
    return info.lastInsertRowid;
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

  // Schreibt den abgeleiteten Status samt started_at/completed_at zurück.
  function syncRunStatus(run, steps, now) {
    const status = deriveStatus(run.status, steps);
    const p = computeProgress(steps);
    const startedAt = run.started_at || (p.finished > 0 || status === "in_arbeit" ? now : null);
    const completedAt = status === "erledigt" ? run.completed_at || now : null;
    q.updateRunStatus.run(status, startedAt, completedAt, run.id);
    return status;
  }

  app.patch("/api/runs/:id", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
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
    const tx = db.transaction(() => {
      const sets = [];
      const args = [];
      if (p.assignee !== undefined) { sets.push("assignee = ?"); args.push(p.assignee); }
      if (p.dueAt !== undefined) { sets.push("due_at = ?"); args.push(p.dueAt); }
      if (p.notes !== undefined) { sets.push("notes = ?"); args.push(p.notes); }
      if (p.subject !== undefined) { sets.push("subject = ?"); args.push(p.subject); }
      if (sets.length) db.prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).run(...args, run.id);
      if (p.status !== undefined) {
        const now = Date.now();
        if (p.status === "abgebrochen") {
          q.updateRunStatus.run("abgebrochen", run.started_at, null, run.id);
        } else {
          // „offen“/„in_arbeit“ von Hand = Wiederaufnahme; der Schrittstand entscheidet dann mit.
          syncRunStatus({ ...run, status: p.status }, q.stepsForRun.all(run.id), now);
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
    q.deleteRun.run(run.id);
    res.json({ ok: true });
  });

  app.patch("/api/runs/:id/steps/:stepId", (req, res) => {
    const run = loadVisibleRun(req, res);
    if (!run) return;
    const step = q.stepById.get(req.params.stepId, run.id);
    if (!step) return res.status(404).json({ error: "Schritt nicht gefunden" });
    if (run.status === "abgebrochen") return res.status(400).json({ error: "Durchlauf ist abgebrochen — erst wieder aufnehmen" });
    const me = rememberUser(req);
    const now = Date.now();
    const r = applyStepPatch(step, req.body, { by: me.name || me.username, now });
    if (r.error) return res.status(400).json({ error: r.error });
    const cols = Object.keys(r.value);
    const tx = db.transaction(() => {
      db.prepare(`UPDATE run_steps SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => r.value[c]), step.id);
      syncRunStatus(run, q.stepsForRun.all(run.id), now);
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
    res.json({
      run: out,
      generatedAt: Date.now(),
      generatedBy: me.name || me.username,
      brandName: BRAND_NAME,
      steps: out.steps.map((s) => ({
        position: s.position,
        title: s.title,
        required: s.required,
        status: s.done ? "erledigt" : s.skipped ? "übersprungen" : "offen",
        by: s.doneBy,
        at: s.doneAt,
        note: [s.note, s.skipped && s.skipReason ? `Grund: ${s.skipReason}` : ""].filter(Boolean).join(" — "),
      })),
    });
  });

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
  // Im Container immer 3000; PORT nur für die lokale Prüfung neben anderen Apps.
  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, () => console.log(`runbooks listening on ${PORT} (${PUBLIC_BASE_URL})`));
}

if (require.main === module) start();

module.exports = { createApp, start, authUser, headerUtf8 };
