// Projekte light (Welle 4, Migration 43): ein Projekt bündelt Tickets eines Kunden, hat ein Budget
// (Stunden und/oder Betrag), eine einfache Aufgabenliste und einen Fortschritt aus den erfassten
// Zeiten aller Projekt-Tickets. Abgerechnet wird wie bisher am Ticket/Vertrag — das Projekt ist nur
// Zuordnung und Anzeige (keine Änderung an Abrechnungsläufen, GoBD unberührt).
//
//   GET    /api/projects?customerId=&status=&q=      Liste mit Fortschritt (status=offen = nicht abgeschlossen)
//   POST   /api/projects                             anlegen
//   GET    /api/projects/:id                         Seite: Kopf, Fortschritt, Aufgaben, Tickets, nächste Termine
//   PUT    /api/projects/:id                         ändern (nur die mitgeschickten Felder)
//   DELETE /api/projects/:id                         löschen (Tickets bleiben, verlieren nur die Zuordnung)
//   GET    /api/projects/:id/ticket-candidates?q=    Tickets des Kunden ohne Projekt (zum Zuordnen)
//   POST   /api/projects/:id/tasks                   Aufgabe anlegen
//   PUT    /api/project-tasks/:id                    Aufgabe ändern (Titel, Zuständig, Fälligkeit, erledigt)
//   DELETE /api/project-tasks/:id                    Aufgabe löschen
// Rechte (lib/permissions.js): Lesen „projekte.sehen", Schreiben „projekte.bearbeiten"; Beträge nur
// mit „preise.sehen". Die Zuordnung eines Tickets läuft über PATCH /api/tickets/:id { projectId }.
"use strict";

const AT = require("./activity-types");
const PRICING = require("./pricing");
const CT = require("./contracts");
const V = require("./validate");
const VIS = require("./visibility");

const STATUSES = ["geplant", "aktiv", "pausiert", "abgeschlossen"];
const STATUS_WORDS = { geplant: "geplant", aktiv: "aktiv", pausiert: "pausiert", abgeschlossen: "abgeschlossen" };
const STATUS_ORDER = { aktiv: 0, geplant: 1, pausiert: 2, abgeschlossen: 3 };
const WARN_PERCENT = 80;
const OVER_PERCENT = 100;
const LIMITS = { name: 200, description: 5000, task: 200, tasks: 200, hours: 100000, cents: 100000000000 };

// --- Budgetrechnung (rein, ohne Datenbank) -------------------------------------------------------
// Ganze Prozent, abgerundet: „80 %" heißt wirklich mindestens 80,0 — so passen Zahl und Warnstufe
// zusammen. Ohne Budget (0/null) gibt es keine Prozentzahl.
function percentOf(used, budget) {
  if (!(budget > 0)) return null;
  return Math.floor(((Number(used) || 0) * 100) / budget);
}

// Fortschritt gegen Budget. Sind Stunden UND Betrag gesetzt, bestimmt der höhere Wert die Stufe.
// state: none (kein Budget) · ok · warn (ab 80 %) · over (ab 100 %). Immer mit Wort und Zeichen.
// withPrices = false (Aufrufer ohne „preise.sehen"): kein Betragsteil (euro = null), und Prozent und
// Stufe hängen nur an den Stunden — ein Betragsprozent verriete das Verhältnis Verbrauch/Budget in €.
// amountHidden sagt dann, dass es ein (unsichtbares) Betragsbudget gibt.
function progress({ budgetMinutes = null, budgetCents = null, usedMinutes = 0, usedCents = 0, withPrices = true } = {}) {
  const hours = { budgetMinutes: budgetMinutes > 0 ? budgetMinutes : null, usedMinutes, percent: percentOf(usedMinutes, budgetMinutes) };
  const euro = withPrices ? { budgetCents: budgetCents > 0 ? budgetCents : null, usedCents, percent: percentOf(usedCents, budgetCents) } : null;
  const amountHidden = !withPrices && budgetCents > 0;
  const candidates = [["hours", hours.percent], ["amount", euro ? euro.percent : null]].filter(([, p]) => p != null);
  let percent = null;
  let driver = null;
  for (const [name, p] of candidates) {
    if (percent == null || p > percent) { percent = p; driver = name; }
  }
  const state = percent == null ? "none" : percent >= OVER_PERCENT ? "over" : percent >= WARN_PERCENT ? "warn" : "ok";
  const WORDS = { none: "kein Budget", ok: "im Rahmen", warn: "Warnung: über 80 % verbraucht", over: "Budget überschritten" };
  const SIGNS = { none: "–", ok: "✓", warn: "!", over: "✕" };
  const word = state === "none" && amountHidden ? "Budget als Betrag (nur mit Preisrecht sichtbar)" : WORDS[state];
  return { hours, euro, percent, driver, state, word, sign: SIGNS[state], amountHidden };
}

// --- Verbrauch aus den Zeiteinträgen -------------------------------------------------------------
// Erfasste Zeit aller Tickets eines Projekts (auch schon abgerechnete: das Budget ist der
// Gesamtrahmen). Betrag: abgerechnete Minuten × Stundensatz des Vertrags am Eintrag; Zeit im
// Vertrag „enthalten" kostet 0, ein Eintrag ohne Satz ("Preis offen") zählt nicht mit.
function usageFor(db, projectIds) {
  const out = new Map();
  const ids = projectIds.filter((id) => Number.isInteger(id));
  for (const id of ids) out.set(id, { minutes: 0, billableMinutes: 0, cents: 0, openPrice: 0, includedMinutes: 0, entries: 0 });
  if (!ids.length) return out;
  const types = AT.typeMap(db);
  const contracts = new Map();
  const contractOf = (cid) => {
    if (!cid) return null;
    if (!contracts.has(cid)) contracts.set(cid, db.prepare("SELECT * FROM contracts WHERE id = ?").get(cid) || null);
    return contracts.get(cid);
  };
  const rows = db
    .prepare(`SELECT t.project_id AS project_id, t.contract_id AS ticket_contract_id, e.* FROM time_entries e JOIN tickets t ON t.id = e.ticket_id AND t.deleted_at IS NULL WHERE t.project_id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids);
  for (const e of rows) {
    const u = out.get(e.project_id);
    const b = AT.entryBilling(e, types);
    u.entries += 1;
    u.minutes += e.minutes;
    if (b.billable) u.billableMinutes += e.minutes;
    // Der Satz kommt vom Vertrag der Buchung; fehlt der (Zeit vor der Vertragszuordnung), gilt der Vertrag des Tickets.
    const amt = PRICING.timeAmount(contractOf(e.contract_id || e.ticket_contract_id), b.billed, b.billable);
    if (amt.mode === "enthalten") u.includedMinutes += e.minutes;
    if (amt.mode === "offen") u.openPrice += 1;
    else if (amt.amountCents) u.cents += amt.amountCents;
  }
  return out;
}

function taskCountsFor(db, projectIds) {
  const out = new Map();
  const ids = projectIds.filter((id) => Number.isInteger(id));
  for (const id of ids) out.set(id, { open: 0, done: 0, overdue: 0 });
  if (!ids.length) return out;
  const today = CT.todayIso();
  const rows = db.prepare(`SELECT project_id, done, due_date FROM project_tasks WHERE project_id IN (${ids.map(() => "?").join(",")})`).all(...ids);
  for (const r of rows) {
    const c = out.get(r.project_id);
    if (r.done) c.done += 1;
    else {
      c.open += 1;
      if (r.due_date && r.due_date < today) c.overdue += 1;
    }
  }
  return out;
}

// --- Validierung (eigener, ablehnender Schritt vor dem Schreiben) --------------------------------
// Einzeilig: Steuerzeichen und Zeilenumbrüche werden zu einem Leerzeichen.
function oneLine(v) {
  // eslint-disable-next-line no-control-regex
  return String(v == null ? "" : v).replace(/[\x00-\x1f\x7f]+/g, " ").replace(/ {2,}/g, " ").trim();
}

// existing = gespeicherte Zeile (PUT: nur mitgeschickte Felder ändern sich).
function validateProject(body, { existing = null, canPrice = true } = {}) {
  const b = body || {};
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (!existing || has("customerId")) {
    const id = Number(b.customerId);
    if (!Number.isInteger(id) || id <= 0) return { error: "Kunde erforderlich" };
    out.customerId = id;
  }
  if (!existing || has("name")) {
    const name = oneLine(b.name);
    if (!name) return { error: "Projektname erforderlich" };
    if (name.length > LIMITS.name) return { error: `Projektname darf höchstens ${LIMITS.name} Zeichen haben` };
    out.name = name;
  }
  if (has("description")) {
    const d = b.description == null ? "" : String(b.description).trim();
    if (d.length > LIMITS.description) return { error: `Beschreibung darf höchstens ${LIMITS.description} Zeichen haben` };
    out.description = d || null;
  }
  if (has("owner")) {
    const o = b.owner == null ? "" : String(b.owner).trim();
    if (o.length > V.LIMITS.username) return { error: "Ungültiger Benutzername" };
    out.owner = o || null;
  }
  if (!existing || has("status")) {
    const s = b.status === undefined || b.status === null || b.status === "" ? "geplant" : b.status;
    if (!STATUSES.includes(s)) return { error: `Status muss ${STATUSES.join(", ")} sein` };
    out.status = s;
  }
  for (const [key, label] of [["startDate", "Start"], ["endDate", "Ende"]]) {
    if (!has(key)) continue;
    if (b[key] === null || b[key] === "") out[key] = null;
    else if (CT.isIsoDay(b[key])) out[key] = b[key];
    else return { error: `${label}: ungültiges Datum` };
  }
  const start = out.startDate !== undefined ? out.startDate : existing ? existing.start_date : null;
  const end = out.endDate !== undefined ? out.endDate : existing ? existing.end_date : null;
  if (start && end && end < start) return { error: "Das Ende liegt vor dem Start" };
  if (has("budgetHours")) {
    if (b.budgetHours === null || b.budgetHours === "") out.budgetMinutes = null;
    else {
      const h = Number(b.budgetHours);
      if (!Number.isFinite(h) || h < 0 || h > LIMITS.hours) return { error: "Stundenbudget: eine Zahl von 0 bis 100.000" };
      out.budgetMinutes = h === 0 ? null : Math.round(h * 60);
    }
  }
  if (has("budgetCents")) {
    if (!canPrice) return { error: "Dafür fehlt das Recht „Stundensätze und Materialpreise sehen“.", forbidden: true };
    if (b.budgetCents === null || b.budgetCents === "") out.budgetCents = null;
    else {
      const c = Number(b.budgetCents);
      if (!Number.isInteger(c) || c < 0 || c > LIMITS.cents) return { error: "Betragsbudget: ganze Cent, nicht negativ" };
      out.budgetCents = c === 0 ? null : c;
    }
  }
  if (has("quoteId")) {
    if (b.quoteId === null || b.quoteId === "") out.quoteId = null;
    else {
      const id = Number(b.quoteId);
      if (!Number.isInteger(id) || id <= 0) return { error: "Ungültiges Angebot" };
      out.quoteId = id;
    }
  }
  return { value: out };
}

function validateTask(body, { existing = null } = {}) {
  const b = body || {};
  const out = {};
  const has = (k) => b[k] !== undefined;
  if (!existing || has("title")) {
    const t = oneLine(b.title);
    if (!t) return { error: "Aufgabentitel erforderlich" };
    if (t.length > LIMITS.task) return { error: `Aufgabentitel darf höchstens ${LIMITS.task} Zeichen haben` };
    out.title = t;
  }
  if (has("assignee")) {
    const a = b.assignee == null ? "" : String(b.assignee).trim();
    if (a.length > V.LIMITS.username) return { error: "Ungültiger Benutzername" };
    out.assignee = a || null;
  }
  if (has("dueDate")) {
    if (b.dueDate === null || b.dueDate === "") out.dueDate = null;
    else if (CT.isIsoDay(b.dueDate)) out.dueDate = b.dueDate;
    else return { error: "Fälligkeit: ungültiges Datum" };
  }
  if (has("done")) out.done = b.done === true || b.done === 1 || b.done === "1" ? 1 : 0;
  return { value: out };
}

// --- Zeilen → JSON -------------------------------------------------------------------------------
function taskRow(r, names) {
  const today = CT.todayIso();
  return {
    id: r.id, projectId: r.project_id, title: r.title, assignee: r.assignee || null,
    assigneeName: r.assignee ? (names && names.get(r.assignee)) || r.assignee : null,
    dueDate: r.due_date || null, done: !!r.done, doneAt: r.done_at || null,
    overdue: !r.done && !!r.due_date && r.due_date < today,
  };
}

function projectRow(r, { usage, tasks, names, customerName, withPrices = true }) {
  const u = usage || { minutes: 0, billableMinutes: 0, cents: 0, openPrice: 0, includedMinutes: 0, entries: 0 };
  return {
    id: r.id, customerId: r.customer_id, customerName: customerName != null ? customerName : r.customer_name || null,
    name: r.name, description: r.description || null, owner: r.owner || null,
    ownerName: r.owner ? (names && names.get(r.owner)) || r.owner : null,
    status: r.status, statusWord: STATUS_WORDS[r.status] || r.status,
    startDate: r.start_date || null, endDate: r.end_date || null,
    budgetMinutes: r.budget_minutes || null, budgetHours: r.budget_minutes ? r.budget_minutes / 60 : null,
    budgetCents: r.budget_cents || null, quoteId: r.quote_id || null,
    usedMinutes: u.minutes, billableMinutes: u.billableMinutes, usedCents: u.cents, openPriceEntries: u.openPrice, includedMinutes: u.includedMinutes || 0,
    progress: progress({ budgetMinutes: r.budget_minutes, budgetCents: r.budget_cents, usedMinutes: u.minutes, usedCents: u.cents, withPrices }),
    tasks: tasks || { open: 0, done: 0, overdue: 0 },
    demo: !!r.demo,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

// Zusammenfassung für die Kundenakte (Cockpit): laufende Projekte zählen, die zwei mit dem
// höchsten Budgetverbrauch als eigene Zeilen. Beträge kommen nicht vor (nur Prozent und Stunden);
// ohne „preise.sehen" des Aufrufers (withPrices = false) zählt nur das Stunden-Prozent.
function summaryItems(db, customer, { url, withPrices = true }) {
  const rows = db.prepare("SELECT * FROM projects WHERE customer_id = ? AND status IN ('geplant','aktiv','pausiert') ORDER BY id").all(customer.id);
  if (!rows.length) return [];
  const usage = usageFor(db, rows.map((r) => r.id));
  const items = [{ kind: "count", label: "Laufende Projekte", value: rows.length, url }];
  const ranked = rows
    .map((r) => ({ r, p: progress({ budgetMinutes: r.budget_minutes, budgetCents: r.budget_cents, usedMinutes: usage.get(r.id).minutes, usedCents: usage.get(r.id).cents, withPrices }) }))
    .sort((a, b) => (b.p.percent == null ? -1 : b.p.percent) - (a.p.percent == null ? -1 : a.p.percent))
    .slice(0, 2);
  for (const { r, p } of ranked) {
    items.push({
      kind: "count", label: `Projekt: ${r.name}`,
      value: p.percent == null ? STATUS_WORDS[r.status] : `${p.sign} ${p.percent} % vom Budget (${p.word})`,
      url, severity: p.state === "over" ? "critical" : p.state === "warn" ? "warning" : null,
    });
  }
  return items;
}

// Projekt je Ticket-Id (Anzeige im Abrechnungslauf: nur Anzeige, nie gespeichert).
function projectsForTickets(db, ticketIds) {
  const out = new Map();
  const ids = [...new Set(ticketIds.filter((id) => Number.isInteger(id)))];
  if (!ids.length) return out;
  const rows = db
    .prepare(`SELECT t.id AS ticket_id, p.id AS id, p.name AS name FROM tickets t JOIN projects p ON p.id = t.project_id WHERE t.deleted_at IS NULL AND t.id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids);
  for (const r of rows) out.set(r.ticket_id, { id: r.id, name: r.name });
  return out;
}

// Ergänzt Positionen (mit ticketId) um { projectId, projectName }.
function annotateItems(db, items) {
  const map = projectsForTickets(db, (items || []).map((it) => it.ticketId));
  return (items || []).map((it) => {
    const p = it.ticketId ? map.get(it.ticketId) : null;
    return { ...it, projectId: p ? p.id : null, projectName: p ? p.name : null };
  });
}

// --- Routen --------------------------------------------------------------------------------------
// deps: { db, authUser, addEvent, userDisplayNames, ticketLabel, visibilityCondition, guardCustomer }
function registerProjectRoutes(app, deps) {
  const { db, authUser, addEvent, userDisplayNames, ticketLabel, visibilityCondition } = deps;
  const getProject = db.prepare("SELECT p.*, c.name AS customer_name FROM projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ?");
  const getTask = db.prepare("SELECT * FROM project_tasks WHERE id = ?");
  const canPrice = (req) => !req.perms || req.perms.has("preise.sehen");

  // Kunde im Papierkorb → das Projekt ist nicht mehr da (wie Tickets und Verträge).
  function loadProject(req, res) {
    const row = getProject.get(Number(req.params.id) || 0);
    if (!row) { res.status(404).json({ error: "Projekt nicht gefunden" }); return null; }
    if (!VIS.guardCustomer(db, row.customer_id, res, req.scope)) return null;
    return row;
  }

  function fullRow(row, names, req) {
    const usage = usageFor(db, [row.id]).get(row.id);
    const tasks = taskCountsFor(db, [row.id]).get(row.id);
    return projectRow(row, { usage, tasks, names, withPrices: canPrice(req) });
  }

  app.get("/api/projects", (req, res) => {
    const where = [VIS.activeCustomerSql("p.customer_id", req.scope)];
    const values = [];
    const customerId = Number(req.query.customerId);
    if (req.query.customerId && Number.isInteger(customerId) && customerId > 0) { req.scope.require(customerId); where.push("p.customer_id = ?"); values.push(customerId); }
    const status = String(req.query.status || "");
    if (status === "offen") where.push("p.status <> 'abgeschlossen'");
    else if (STATUSES.includes(status)) { where.push("p.status = ?"); values.push(status); }
    const text = String(req.query.q || "").trim().slice(0, 100);
    if (text) { where.push("(p.name LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"); const like = `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`; values.push(like, like); }
    const rows = db.prepare(`SELECT p.*, c.name AS customer_name FROM projects p JOIN customers c ON c.id = p.customer_id WHERE ${where.join(" AND ")} ORDER BY p.id`).all(...values);
    const ids = rows.map((r) => r.id);
    const usage = usageFor(db, ids);
    const tasks = taskCountsFor(db, ids);
    const names = userDisplayNames();
    const ticketCounts = new Map(db.prepare(`SELECT project_id, COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND project_id IN (${ids.map(() => "?").join(",") || "NULL"}) GROUP BY project_id`).all(...ids).map((r) => [r.project_id, r.n]));
    const projects = rows
      .map((r) => ({ ...projectRow(r, { usage: usage.get(r.id), tasks: tasks.get(r.id), names, withPrices: canPrice(req) }), ticketCount: ticketCounts.get(r.id) || 0 }))
      .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.endDate || "9999").localeCompare(b.endDate || "9999") || a.name.localeCompare(b.name, "de"));
    res.json({ projects, statuses: STATUSES });
  });

  app.post("/api/projects", (req, res) => {
    const v = validateProject(req.body, { canPrice: canPrice(req) });
    if (v.error) return res.status(v.forbidden ? 403 : 400).json({ error: v.error });
    const val = v.value;
    req.scope.require(val.customerId); // Kunde im Rumpf: fremd = unbekannt (404)
    if (!db.prepare("SELECT 1 FROM customers WHERE id = ?").get(val.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!VIS.guardCustomer(db, val.customerId, res, req.scope)) return undefined;
    const u = authUser(req);
    const now = Date.now();
    const info = db
      .prepare(
        `INSERT INTO projects (customer_id, name, description, owner, status, start_date, end_date, budget_minutes, budget_cents, quote_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(val.customerId, val.name, val.description || null, val.owner || null, val.status, val.startDate || null, val.endDate || null, val.budgetMinutes || null, val.budgetCents || null, val.quoteId || null, u.username || null, now, now);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  app.get("/api/projects/:id", (req, res) => {
    const row = loadProject(req, res);
    if (!row) return undefined;
    const names = userDisplayNames();
    const project = fullRow(row, names, req);
    const cond = visibilityCondition ? visibilityCondition(req, authUser(req).username) : null;
    const tickets = db
      .prepare(
        `SELECT t.id, t.number, t.title, t.status, t.assignee, t.priority,
                COALESCE((SELECT SUM(e.minutes) FROM time_entries e WHERE e.ticket_id = t.id), 0) AS minutes
           FROM tickets t WHERE t.deleted_at IS NULL AND t.project_id = ?${cond ? ` AND ${cond.sql}` : ""} ORDER BY t.number DESC`
      )
      .all(row.id, ...(cond ? cond.values : []))
      .map((t) => ({ id: t.id, number: t.number, label: ticketLabel(t.number), title: t.title, status: t.status, priority: t.priority, assignee: t.assignee || null, assigneeName: t.assignee ? names.get(t.assignee) || t.assignee : null, minutes: t.minutes }));
    const tasks = db.prepare("SELECT * FROM project_tasks WHERE project_id = ? ORDER BY done ASC, sort_order ASC, id ASC").all(row.id).map((r) => taskRow(r, names));
    const appointments = db
      .prepare(
        `SELECT a.id, a.starts_at, a.ends_at, a.location, a.username, t.id AS ticket_id, t.number, t.title
           FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
          WHERE t.project_id = ? AND a.status = 'geplant' AND a.ends_at > ?${cond ? ` AND ${cond.sql}` : ""}
          ORDER BY a.starts_at ASC LIMIT 5`
      )
      .all(row.id, Date.now(), ...(cond ? cond.values : []))
      .map((a) => ({ id: a.id, startsAt: a.starts_at, endsAt: a.ends_at, location: a.location, username: a.username || null, userName: a.username ? names.get(a.username) || a.username : null, ticketId: a.ticket_id, ticketLabel: ticketLabel(a.number), ticketTitle: a.title }));
    res.json({ ...project, tickets, taskList: tasks, appointments });
  });

  app.put("/api/projects/:id", (req, res) => {
    const row = loadProject(req, res);
    if (!row) return undefined;
    const v = validateProject(req.body, { existing: row, canPrice: canPrice(req) });
    if (v.error) return res.status(v.forbidden ? 403 : 400).json({ error: v.error });
    const val = v.value;
    if (val.customerId !== undefined && val.customerId !== row.customer_id) {
      const tickets = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND project_id = ?").get(row.id).n;
      if (tickets) return res.status(400).json({ error: "Der Kunde lässt sich nicht ändern, solange Tickets zum Projekt gehören. Erst die Tickets herauslösen." });
      req.scope.require(val.customerId);
      if (!db.prepare("SELECT 1 FROM customers WHERE id = ?").get(val.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
      if (!VIS.guardCustomer(db, val.customerId, res, req.scope)) return undefined;
    }
    const pick = (key, cur) => (val[key] !== undefined ? val[key] : cur);
    db.prepare(
      `UPDATE projects SET customer_id = ?, name = ?, description = ?, owner = ?, status = ?, start_date = ?, end_date = ?,
         budget_minutes = ?, budget_cents = ?, quote_id = ?, updated_at = ? WHERE id = ?`
    ).run(
      pick("customerId", row.customer_id), pick("name", row.name), pick("description", row.description),
      pick("owner", row.owner), pick("status", row.status), pick("startDate", row.start_date), pick("endDate", row.end_date),
      pick("budgetMinutes", row.budget_minutes), pick("budgetCents", row.budget_cents), pick("quoteId", row.quote_id), Date.now(), row.id
    );
    res.json({ ok: true });
  });

  app.delete("/api/projects/:id", (req, res) => {
    const row = loadProject(req, res);
    if (!row) return undefined;
    const u = authUser(req);
    const now = Date.now();
    db.transaction(() => {
      const tickets = db.prepare("SELECT id FROM tickets WHERE deleted_at IS NULL AND project_id = ?").all(row.id);
      db.prepare("UPDATE tickets SET project_id = NULL WHERE project_id = ?").run(row.id);
      for (const t of tickets) addEvent(t.id, u.username, "project", { from: row.name, to: null, deleted: true }, now);
      db.prepare("DELETE FROM projects WHERE id = ?").run(row.id);
    })();
    res.json({ ok: true });
  });

  // Tickets desselben Kunden ohne Projekt — Auswahl für „Ticket zuordnen“ auf der Projektseite.
  app.get("/api/projects/:id/ticket-candidates", (req, res) => {
    const row = loadProject(req, res);
    if (!row) return undefined;
    const cond = visibilityCondition ? visibilityCondition(req, authUser(req).username) : null;
    const text = String(req.query.q || "").trim().slice(0, 100);
    const like = `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const rows = db
      .prepare(
        `SELECT t.id, t.number, t.title, t.status FROM tickets t
          WHERE t.deleted_at IS NULL AND t.customer_id = ? AND t.project_id IS NULL${cond ? ` AND ${cond.sql}` : ""}
            ${text ? "AND (t.title LIKE ? ESCAPE '\\' OR ('T-' || t.number) LIKE ? ESCAPE '\\')" : ""}
          ORDER BY t.number DESC LIMIT 50`
      )
      .all(row.customer_id, ...(cond ? cond.values : []), ...(text ? [like, like] : []));
    res.json({ tickets: rows.map((t) => ({ id: t.id, number: t.number, label: ticketLabel(t.number), title: t.title, status: t.status })) });
  });

  app.post("/api/projects/:id/tasks", (req, res) => {
    const row = loadProject(req, res);
    if (!row) return undefined;
    const v = validateTask(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const n = db.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(sort_order), 0) AS m FROM project_tasks WHERE project_id = ?").get(row.id);
    if (n.n >= LIMITS.tasks) return res.status(400).json({ error: `Ein Projekt kann höchstens ${LIMITS.tasks} Aufgaben haben` });
    const now = Date.now();
    const info = db
      .prepare("INSERT INTO project_tasks (project_id, title, assignee, due_date, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.id, v.value.title, v.value.assignee || null, v.value.dueDate || null, n.m + 1, now);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, row.id);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  function loadTask(req, res) {
    const task = getTask.get(Number(req.params.id) || 0);
    if (!task) { res.status(404).json({ error: "Aufgabe nicht gefunden" }); return null; }
    const project = getProject.get(task.project_id);
    if (!project || !VIS.guardCustomer(db, project.customer_id, res, req.scope)) return null;
    return task;
  }

  app.put("/api/project-tasks/:id", (req, res) => {
    const task = loadTask(req, res);
    if (!task) return undefined;
    const v = validateTask(req.body, { existing: task });
    if (v.error) return res.status(400).json({ error: v.error });
    const val = v.value;
    const now = Date.now();
    const done = val.done !== undefined ? val.done : task.done;
    const doneAt = done ? (task.done ? task.done_at : now) : null;
    const doneBy = done ? (task.done ? task.done_by : authUser(req).username || null) : null;
    db.prepare("UPDATE project_tasks SET title = ?, assignee = ?, due_date = ?, done = ?, done_at = ?, done_by = ? WHERE id = ?").run(
      val.title !== undefined ? val.title : task.title,
      val.assignee !== undefined ? val.assignee : task.assignee,
      val.dueDate !== undefined ? val.dueDate : task.due_date,
      done, doneAt, doneBy, task.id
    );
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, task.project_id);
    res.json({ ok: true });
  });

  app.delete("/api/project-tasks/:id", (req, res) => {
    const task = loadTask(req, res);
    if (!task) return undefined;
    db.prepare("DELETE FROM project_tasks WHERE id = ?").run(task.id);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(Date.now(), task.project_id);
    res.json({ ok: true });
  });
}

// Zuordnung eines Tickets (PATCH /api/tickets/:id { projectId }): Prüfung als eigener, ablehnender
// Schritt. Liefert { error } oder { project } (project = null: Zuordnung entfernen).
function checkAssignment(db, ticketRow, projectId) {
  if (projectId === null) return { project: null };
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
  if (!project) return { error: "Projekt nicht gefunden" };
  if (project.customer_id !== ticketRow.customer_id) return { error: "Das Projekt gehört zu einem anderen Kunden als das Ticket" };
  if (project.status === "abgeschlossen" && ticketRow.project_id !== project.id) return { error: "Das Projekt ist abgeschlossen. Erst den Status ändern, dann Tickets zuordnen." };
  return { project };
}

module.exports = {
  STATUSES, STATUS_WORDS, WARN_PERCENT, OVER_PERCENT, LIMITS,
  percentOf, progress, usageFor, taskCountsFor, validateProject, validateTask, projectRow, taskRow, summaryItems,
  projectsForTickets, annotateItems, registerProjectRoutes, checkAssignment,
};
