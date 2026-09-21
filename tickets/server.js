// tickets — Service Desk mit Zeiterfassung, Wartungsverträgen und Leistungsnachweis. Routen und
// Verdrahtung; die Logik (SLA, Periodenfenster, Validierung, Bericht) liegt in lib/.
//
// PUBLIC PATHS: (ohne Anmeldung erreichbar, Caddy-@public-Matcher; alle rate-limitiert)
//   GET  /f/*                     Meldeformular-Seite (public/form.html)
//   GET  /form.css /form.js       Assets der Formularseite
//   GET  /api/public/form/:token  Kundenname zum Formular-Token
//   POST /api/public/form/:token  Ticket per Formular anlegen
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb, nextTicketNumber } = require("./lib/db");
const { rateLimiter } = require("./lib/ratelimit");
const { computeDueDates, ticketSla, DEFAULT_SLA, slaHoursFor, parseHours } = require("./lib/sla");
const { contractUsage, renewalState, todayIso } = require("./lib/contracts");
const V = require("./lib/validate");
const { emailAvailable, notify, ticketLabel } = require("./lib/mail");
const { leistungsnachweis, toCsv, validateRange } = require("./lib/report");

const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://tickets.${DOMAIN}`;
const PAGE_SIZE = 50;

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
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
  };
}

function createApp() {
  const app = express();
  const db = getDb();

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
  app.use(express.json({ limit: "256kb" }));
  app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

  function requireAdmin(req, res, next) {
    if (!authUser(req).isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
    next();
  }

  // --- Statements ---------------------------------------------------------------------------------
  const q = {
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    contract: db.prepare("SELECT * FROM contracts WHERE id = ?"),
    ticket: db.prepare("SELECT * FROM tickets WHERE id = ?"),
    touchUser: db.prepare(
      `INSERT INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET name = excluded.name, email = excluded.email, last_seen_at = excluded.last_seen_at`
    ),
    insertEvent: db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)"),
  };

  function customerName(id) {
    const c = id ? q.customer.get(id) : null;
    return c ? c.name : null;
  }
  function userDisplayNames() {
    const map = new Map();
    for (const u of db.prepare("SELECT username, name FROM users_seen").all()) map.set(u.username, u.name || u.username);
    return map;
  }

  function customerRow(row) {
    return {
      id: row.id,
      name: row.name,
      contactName: row.contact_name,
      contactEmail: row.contact_email,
      notes: row.notes,
      formEnabled: !!row.form_enabled,
      // Token nur, wenn aktiv — ein deaktiviertes Formular hat keinen nutzbaren Link.
      formToken: row.form_enabled ? row.form_token : null,
      formUrl: row.form_enabled && row.form_token ? `${PUBLIC_BASE_URL}/f/${row.form_token}` : null,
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
      hourlyRate: row.hourly_rate,
      slaResponseHours: parseHours(row.sla_response_hours),
      slaResolveHours: parseHours(row.sla_resolve_hours),
      active: !!row.active,
      notes: row.notes,
      usage,
      createdAt: row.created_at,
    };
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
      reporterName: row.reporter_name,
      reporterEmail: row.reporter_email,
      source: row.source,
      dueAt: row.due_at,
      firstResponseAt: row.first_response_at,
      resolvedAt: row.resolved_at,
      closedAt: row.closed_at,
      slaResponseDueAt: row.sla_response_due_at,
      slaResolveDueAt: row.sla_resolve_due_at,
      sla: ticketSla(row, now),
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function addEvent(ticketId, actor, kind, payload, now) {
    q.insertEvent.run(ticketId, actor || null, kind, JSON.stringify(payload || {}), now);
  }

  // Vertrag für ein neues Ticket: explizit gewählt (muss zum Kunden gehören) oder der erste
  // aktive Vertrag des Kunden, sonst keiner (dann gilt der Standard-SLA).
  function resolveContract(customerId, contractId) {
    if (contractId) {
      const c = q.contract.get(contractId);
      if (!c || c.customer_id !== customerId) return { error: "Vertrag gehört nicht zu diesem Kunden" };
      return { contract: c };
    }
    const c = db.prepare("SELECT * FROM contracts WHERE customer_id = ? AND active = 1 ORDER BY id ASC LIMIT 1").get(customerId);
    return { contract: c || null };
  }

  function createTicket({ value, source, actor, now }) {
    const customer = q.customer.get(value.customerId);
    if (!customer) return { error: "Kunde nicht gefunden", status: 404 };
    const resolved = resolveContract(customer.id, value.contractId);
    if (resolved.error) return { error: resolved.error, status: 400 };
    const contract = resolved.contract;
    const due = computeDueDates({ createdAt: now, priority: value.priority, contract });
    const insert = db.prepare(
      `INSERT INTO tickets (number, customer_id, contract_id, title, description, status, priority, category, assignee,
         reporter_name, reporter_email, source, due_at, sla_response_due_at, sla_resolve_due_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'neu', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const id = db.transaction(() => {
      const number = nextTicketNumber(db);
      const info = insert.run(
        number, customer.id, contract ? contract.id : null, value.title, value.description, value.priority, value.category, value.assignee,
        value.reporterName, value.reporterEmail, source, value.dueAt, due.slaResponseDueAt, due.slaResolveDueAt, actor, now, now
      );
      addEvent(info.lastInsertRowid, actor, "created", { source, priority: value.priority }, now);
      if (value.assignee) addEvent(info.lastInsertRowid, actor, "assignee", { from: null, to: value.assignee }, now);
      return info.lastInsertRowid;
    })();
    return { ticket: q.ticket.get(id) };
  }

  // --- Me / Users -----------------------------------------------------------------------------------
  app.get("/api/me", (req, res) => {
    const u = authUser(req);
    if (u.username) q.touchUser.run(u.username, u.name || null, u.email || null, Date.now());
    res.json({ username: u.username, name: u.name, email: u.email, isAdmin: u.isAdmin, emailAvailable: emailAvailable(), brandName: BRAND_NAME });
  });

  app.get("/api/users", (req, res) => {
    const rows = db.prepare("SELECT username, name, email, last_seen_at AS lastSeenAt FROM users_seen ORDER BY name COLLATE NOCASE ASC, username ASC").all();
    res.json({ users: rows });
  });

  app.get("/api/meta", (req, res) => {
    res.json({ statuses: V.STATUSES, priorities: V.PRIORITIES, categories: V.CATEGORY_SUGGESTIONS, defaultSla: DEFAULT_SLA, pageSize: PAGE_SIZE });
  });

  // --- Customers ------------------------------------------------------------------------------------
  app.get("/api/customers", (req, res) => {
    const rows = db.prepare("SELECT * FROM customers ORDER BY name COLLATE NOCASE ASC").all();
    const openCount = db.prepare("SELECT customer_id, COUNT(*) AS n FROM tickets WHERE status NOT IN ('geloest','geschlossen') GROUP BY customer_id").all();
    const contractCount = db.prepare("SELECT customer_id, COUNT(*) AS n FROM contracts WHERE active = 1 GROUP BY customer_id").all();
    const open = new Map(openCount.map((r) => [r.customer_id, r.n]));
    const contracts = new Map(contractCount.map((r) => [r.customer_id, r.n]));
    res.json({ customers: rows.map((r) => ({ ...customerRow(r), openTickets: open.get(r.id) || 0, activeContracts: contracts.get(r.id) || 0 })) });
  });

  app.get("/api/customers/:id", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const today = todayIso();
    const contracts = db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY active DESC, id ASC").all(row.id).map((c) => contractRow(c, today));
    res.json({ ...customerRow(row), contracts });
  });

  app.post("/api/customers", (req, res) => {
    const v = V.validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      const info = db
        .prepare("INSERT INTO customers (name, contact_name, contact_email, notes, form_enabled, created_at) VALUES (?, ?, ?, ?, 0, ?)")
        .run(v.value.name, v.value.contactName, v.value.contactEmail, v.value.notes, Date.now());
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Kunde mit diesem Namen existiert bereits" });
      throw err;
    }
  });

  app.put("/api/customers/:id", (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      db.prepare("UPDATE customers SET name = ?, contact_name = ?, contact_email = ?, notes = ? WHERE id = ?").run(v.value.name, v.value.contactName, v.value.contactEmail, v.value.notes, row.id);
      res.json({ ok: true });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Kunde mit diesem Namen existiert bereits" });
      throw err;
    }
  });

  app.delete("/api/customers/:id", requireAdmin, (req, res) => {
    const row = q.customer.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const tickets = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ?").get(row.id).n;
    if (tickets > 0) return res.status(409).json({ error: `Kunde hat ${tickets} Ticket(s) und kann nicht gelöscht werden` });
    db.prepare("DELETE FROM customers WHERE id = ?").run(row.id);
    res.json({ ok: true });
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
    let rows = db.prepare("SELECT * FROM contracts ORDER BY customer_id ASC, active DESC, id ASC").all();
    if (req.query.customerId) rows = rows.filter((r) => String(r.customer_id) === String(req.query.customerId));
    res.json({ contracts: rows.map((c) => contractRow(c, today)) });
  });

  app.get("/api/contracts/:id", (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    res.json(contractRow(row, todayIso()));
  });

  app.post("/api/contracts", (req, res) => {
    const v = V.validateContract(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (!q.customer.get(v.value.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const c = v.value;
    const info = db
      .prepare(
        `INSERT INTO contracts (customer_id, name, kind, hours_included, period, period_start, renews_at, hourly_rate, sla_response_hours, sla_resolve_hours, active, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(c.customerId, c.name, c.kind, c.hoursIncluded, c.period, c.periodStart, c.renewsAt, c.hourlyRate, c.slaResponseHours ? JSON.stringify(c.slaResponseHours) : null, c.slaResolveHours ? JSON.stringify(c.slaResolveHours) : null, c.active, c.notes, Date.now());
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put("/api/contracts/:id", (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateContract({ ...req.body, customerId: row.customer_id });
    if (v.error) return res.status(400).json({ error: v.error });
    const c = v.value;
    db.prepare(
      `UPDATE contracts SET name = ?, kind = ?, hours_included = ?, period = ?, period_start = ?, renews_at = ?, hourly_rate = ?, sla_response_hours = ?, sla_resolve_hours = ?, active = ?, notes = ? WHERE id = ?`
    ).run(c.name, c.kind, c.hoursIncluded, c.period, c.periodStart, c.renewsAt, c.hourlyRate, c.slaResponseHours ? JSON.stringify(c.slaResponseHours) : null, c.slaResolveHours ? JSON.stringify(c.slaResolveHours) : null, c.active, c.notes, row.id);
    res.json({ ok: true });
  });

  app.delete("/api/contracts/:id", requireAdmin, (req, res) => {
    const row = q.contract.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("DELETE FROM contracts WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // --- Tickets --------------------------------------------------------------------------------------
  const SORTABLE = { updated: "t.updated_at", created: "t.created_at", number: "t.number", priority: "prio_rank", status: "t.status", customer: "c.name", due: "t.sla_resolve_due_at" };

  app.get("/api/tickets", (req, res) => {
    const where = [];
    const params = [];
    const f = req.query;
    if (f.status) {
      const list = String(f.status).split(",").filter((s) => V.STATUSES.includes(s));
      if (list.length) {
        where.push(`t.status IN (${list.map(() => "?").join(",")})`);
        params.push(...list);
      }
    } else if (f.open === "1") {
      where.push("t.status NOT IN ('geloest','geschlossen')");
    }
    if (f.customerId) { where.push("t.customer_id = ?"); params.push(Number(f.customerId) || 0); }
    if (f.assignee) { where.push("t.assignee = ?"); params.push(String(f.assignee)); }
    if (f.priority && V.PRIORITIES.includes(f.priority)) { where.push("t.priority = ?"); params.push(f.priority); }
    if (f.q) {
      const like = `%${String(f.q).slice(0, 100)}%`;
      const numeric = String(f.q).replace(/^t-?/i, "");
      where.push("(t.title LIKE ? OR t.description LIKE ? OR t.reporter_name LIKE ? OR CAST(t.number AS TEXT) = ?)");
      params.push(like, like, like, numeric);
    }
    const sortCol = SORTABLE[f.sort] || SORTABLE.updated;
    const dir = f.dir === "asc" ? "ASC" : "DESC";
    const page = Math.max(1, Number(f.page) || 1);
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const base = `FROM tickets t JOIN customers c ON c.id = t.customer_id ${whereSql}`;
    const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...params).n;
    const rows = db
      .prepare(
        `SELECT t.*, c.name AS customer_name,
           CASE t.priority WHEN 'kritisch' THEN 4 WHEN 'hoch' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END AS prio_rank
         ${base} ORDER BY ${sortCol} ${dir}, t.id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const now = Date.now();
    const names = userDisplayNames();
    res.json({ tickets: rows.map((r) => ticketRow(r, now, names)), total, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) });
  });

  app.post("/api/tickets", (req, res) => {
    const v = V.validateTicket(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const u = authUser(req);
    const result = createTicket({ value: v.value, source: "intern", actor: u.username, now: Date.now() });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ id: result.ticket.id, number: result.ticket.number, label: ticketLabel(result.ticket.number) });
  });

  app.get("/api/tickets/:id", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const now = Date.now();
    const names = userDisplayNames();
    const t = ticketRow(row, now, names);
    const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
    t.contract = contract ? contractRow(contract, todayIso()) : null;
    t.slaHours = slaHoursFor(contract, row.priority);
    t.comments = db.prepare("SELECT id, author, body, internal, created_at AS createdAt FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC, id ASC").all(row.id)
      .map((c) => ({ ...c, internal: !!c.internal, authorName: names.get(c.author) || c.author }));
    t.timeEntries = db.prepare("SELECT id, author, minutes, billable, description, worked_on AS workedOn, contract_id AS contractId, created_at AS createdAt FROM time_entries WHERE ticket_id = ? ORDER BY worked_on ASC, id ASC").all(row.id)
      .map((e) => ({ ...e, billable: !!e.billable, authorName: names.get(e.author) || e.author }));
    t.totalMinutes = t.timeEntries.reduce((s, e) => s + e.minutes, 0);
    t.billableMinutes = t.timeEntries.filter((e) => e.billable).reduce((s, e) => s + e.minutes, 0);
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
    if (!q.customer.get(val.customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const resolved = resolveContract(val.customerId, val.contractId);
    if (resolved.error) return res.status(400).json({ error: resolved.error });
    const contract = resolved.contract;
    const now = Date.now();
    const contractId = contract ? contract.id : null;
    // Kunde/Vertrag geändert → SLA neu aus dem (neuen) Vertrag, Anlagezeit bleibt der Bezug.
    const due = computeDueDates({ createdAt: row.created_at, priority: row.priority, contract });
    db.transaction(() => {
      db.prepare(
        `UPDATE tickets SET customer_id = ?, contract_id = ?, title = ?, description = ?, category = ?, reporter_name = ?, reporter_email = ?, due_at = ?,
           sla_response_due_at = ?, sla_resolve_due_at = ?, updated_at = ? WHERE id = ?`
      ).run(val.customerId, contractId, val.title, val.description, val.category, val.reporterName, val.reporterEmail, val.dueAt, due.slaResponseDueAt, due.slaResolveDueAt, now, row.id);
      // Zeiteinträge tragen Kunde und Vertrag denormalisiert (Leistungsnachweis, Kontingent) — sie
      // folgen dem Ticket, sonst zählte die Zeit beim alten Kunden weiter.
      if (val.customerId !== row.customer_id || contractId !== row.contract_id) {
        db.prepare("UPDATE time_entries SET customer_id = ?, contract_id = ? WHERE ticket_id = ?").run(val.customerId, contractId, row.id);
      }
    })();
    res.json({ ok: true });
  });

  app.patch("/api/tickets/:id", async (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTicketPatch(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const p = v.value;
    const u = authUser(req);
    const now = Date.now();
    let resolvedNow = false;
    db.transaction(() => {
      if (p.status !== undefined && p.status !== row.status) {
        const sets = ["status = ?"];
        const params = [p.status];
        if (p.status === "geloest") {
          if (!row.resolved_at) { sets.push("resolved_at = ?"); params.push(now); }
          sets.push("closed_at = NULL");
          resolvedNow = true;
        } else if (p.status === "geschlossen") {
          if (!row.resolved_at) { sets.push("resolved_at = ?"); params.push(now); }
          sets.push("closed_at = ?"); params.push(now);
        } else {
          // Wiedereröffnung oder normaler Wechsel: Erledigungszeiten zurücksetzen.
          sets.push("resolved_at = NULL", "closed_at = NULL");
        }
        sets.push("updated_at = ?"); params.push(now, row.id);
        db.prepare(`UPDATE tickets SET ${sets.join(", ")} WHERE id = ?`).run(...params);
        addEvent(row.id, u.username, "status", { from: row.status, to: p.status }, now);
      }
      if (p.assignee !== undefined && p.assignee !== row.assignee) {
        db.prepare("UPDATE tickets SET assignee = ?, updated_at = ? WHERE id = ?").run(p.assignee, now, row.id);
        addEvent(row.id, u.username, "assignee", { from: row.assignee, to: p.assignee }, now);
        if (row.status === "neu" && p.status === undefined) {
          db.prepare("UPDATE tickets SET status = 'offen' WHERE id = ?").run(row.id);
          addEvent(row.id, u.username, "status", { from: "neu", to: "offen", auto: true }, now);
        }
      }
      if (p.priority !== undefined && p.priority !== row.priority) {
        const contract = row.contract_id ? q.contract.get(row.contract_id) : null;
        const due = computeDueDates({ createdAt: row.created_at, priority: p.priority, contract });
        db.prepare("UPDATE tickets SET priority = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, updated_at = ? WHERE id = ?").run(p.priority, due.slaResponseDueAt, due.slaResolveDueAt, now, row.id);
        addEvent(row.id, u.username, "priority", { from: row.priority, to: p.priority }, now);
      }
    })();
    const updated = q.ticket.get(row.id);
    if (resolvedNow) await notify("resolved", updated);
    res.json(ticketRow(updated, now, userDisplayNames()));
  });

  app.post("/api/tickets/:id/comments", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateComment(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const u = authUser(req);
    const now = Date.now();
    const id = db.transaction(() => {
      const info = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, ?, ?)").run(row.id, u.username || "unbekannt", v.value.body, v.value.internal, now);
      // Erste öffentliche Antwort eines Mitarbeiters = Reaktion im SLA-Sinn. Interne Notizen zählen
      // nicht, der Melder sieht sie nie.
      if (!v.value.internal && !row.first_response_at) {
        db.prepare("UPDATE tickets SET first_response_at = ?, updated_at = ? WHERE id = ?").run(now, now, row.id);
      } else {
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
      }
      return info.lastInsertRowid;
    })();
    res.status(201).json({ id, firstResponseAt: q.ticket.get(row.id).first_response_at });
  });

  // --- Time entries ---------------------------------------------------------------------------------
  app.get("/api/time-entries", (req, res) => {
    const where = [];
    const params = [];
    if (req.query.ticketId) { where.push("e.ticket_id = ?"); params.push(Number(req.query.ticketId) || 0); }
    if (req.query.customerId) { where.push("e.customer_id = ?"); params.push(Number(req.query.customerId) || 0); }
    if (req.query.from) { where.push("e.worked_on >= ?"); params.push(String(req.query.from)); }
    if (req.query.to) { where.push("e.worked_on <= ?"); params.push(String(req.query.to)); }
    const rows = db
      .prepare(`SELECT e.*, t.number, t.title FROM time_entries e JOIN tickets t ON t.id = e.ticket_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY e.worked_on DESC, e.id DESC LIMIT 500`)
      .all(...params);
    res.json({ entries: rows.map((e) => ({ id: e.id, ticketId: e.ticket_id, number: e.number, title: e.title, customerId: e.customer_id, contractId: e.contract_id, author: e.author, minutes: e.minutes, billable: !!e.billable, description: e.description, workedOn: e.worked_on, createdAt: e.created_at })) });
  });

  app.post("/api/tickets/:id/time", (req, res) => {
    const row = q.ticket.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = V.validateTimeEntry(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const u = authUser(req);
    const now = Date.now();
    const id = db.transaction(() => {
      const info = db
        .prepare("INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, description, worked_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(row.id, row.customer_id, row.contract_id, u.username || "unbekannt", v.value.minutes, v.value.billable, v.value.description, v.value.workedOn || todayIso(now), now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, row.id);
      return info.lastInsertRowid;
    })();
    res.status(201).json({ id });
  });

  app.put("/api/time-entries/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM time_entries WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (row.author !== u.username && !u.isAdmin) return res.status(403).json({ error: "Nur der Ersteller oder ein Administrator darf den Eintrag ändern" });
    const v = V.validateTimeEntry(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    db.prepare("UPDATE time_entries SET minutes = ?, billable = ?, description = ?, worked_on = ? WHERE id = ?").run(v.value.minutes, v.value.billable, v.value.description, v.value.workedOn || row.worked_on, row.id);
    res.json({ ok: true });
  });

  app.delete("/api/time-entries/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM time_entries WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const u = authUser(req);
    if (row.author !== u.username && !u.isAdmin) return res.status(403).json({ error: "Nur der Ersteller oder ein Administrator darf den Eintrag löschen" });
    db.prepare("DELETE FROM time_entries WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  // --- Reports --------------------------------------------------------------------------------------
  app.get("/api/reports/leistungsnachweis", (req, res) => {
    const customerId = Number(req.query.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) return res.status(400).json({ error: "customerId erforderlich" });
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const rangeErr = validateRange(from, to);
    if (rangeErr) return res.status(400).json({ error: rangeErr });
    const report = leistungsnachweis(db, { customerId, from, to });
    if (!report) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (req.query.format === "csv") {
      // Header-Werte müssen Latin-1 sein (Node wirft sonst ERR_INVALID_CHAR): ASCII-Fallback im
      // `filename`, der echte Name UTF-8-kodiert im `filename*` (RFC 5987), das Browser bevorzugen.
      const stem = `leistungsnachweis_${report.customer.name.slice(0, 60)}_${from}_${to}.csv`;
      const ascii = stem.replace(/[^A-Za-z0-9._-]+/g, "_");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(stem)}`);
      return res.send(toCsv(report));
    }
    res.json(report);
  });

  // --- Dashboard ------------------------------------------------------------------------------------
  app.get("/api/dashboard", (req, res) => {
    const u = authUser(req);
    const now = Date.now();
    const names = userDisplayNames();
    const byStatus = {};
    for (const s of V.STATUSES) byStatus[s] = 0;
    for (const r of db.prepare("SELECT status, COUNT(*) AS n FROM tickets GROUP BY status").all()) byStatus[r.status] = r.n;
    const openRows = db.prepare("SELECT t.*, c.name AS customer_name FROM tickets t JOIN customers c ON c.id = t.customer_id WHERE t.status NOT IN ('geloest','geschlossen') ORDER BY t.updated_at DESC").all();
    const open = openRows.map((r) => ticketRow(r, now, names));
    const slaViolated = open.filter((t) => t.sla.worst === "verletzt");
    const slaSoon = open.filter((t) => t.sla.worst === "bald_faellig");
    const mine = open.filter((t) => t.assignee && t.assignee === u.username);
    const overdue = open.filter((t) => t.dueAt && t.dueAt < now);
    const unassigned = open.filter((t) => !t.assignee);
    const resolvedLast7 = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE resolved_at >= ?").get(now - 7 * 24 * 3600 * 1000).n;
    // Die Listen sind auf 50 Zeilen gekappt, die Zähler nicht — die Kacheln lesen die Zähler.
    res.json({
      byStatus,
      openTotal: open.length,
      unassignedCount: unassigned.length,
      slaViolatedCount: slaViolated.length,
      slaSoonCount: slaSoon.length,
      mineCount: mine.length,
      overdueCount: overdue.length,
      resolvedLast7,
      slaViolated: slaViolated.slice(0, 50),
      mine: mine.slice(0, 50),
      overdue: overdue.slice(0, 50),
    });
  });

  // --- Public form ----------------------------------------------------------------------------------
  const formPageLimiter = rateLimiter({ windowMs: 60000, max: 60 });
  const formPostLimiter = rateLimiter({ windowMs: 60000, max: 10 });

  function customerByToken(token) {
    if (!token || token.length > 128) return null;
    const row = db.prepare("SELECT * FROM customers WHERE form_token = ? AND form_enabled = 1").get(token);
    return row || null;
  }

  app.get("/f/:token", formPageLimiter, (req, res) => {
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
    const value = {
      customerId: customer.id, contractId: null, title: v.value.subject, description: v.value.description, priority: v.value.priority,
      category: "Störung", assignee: null, reporterName: v.value.name, reporterEmail: v.value.email, dueAt: null,
    };
    const result = createTicket({ value, source: "formular", actor: null, now: Date.now() });
    if (result.error) return res.status(result.status).json({ error: result.error });
    await notify("created", result.ticket);
    res.status(201).json({ ok: true, number: result.ticket.number, label: ticketLabel(result.ticket.number) });
  });

  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Nicht gefunden" });
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here carries internal detail that must not reach a client.
  // Logged is only the stack, not the error object: body-parser hangs the raw request body
  // (Melder-Daten aus dem öffentlichen Formular) as `err.body` onto parse errors.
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
  // Im Stack immer 3000; PORT nur für die lokale Prüfung, wenn 3000 schon belegt ist.
  const PORT = Number(process.env.PORT) || 3000;
  return createApp().listen(PORT, () => console.log(`tickets listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start, authUser, headerUtf8 };
