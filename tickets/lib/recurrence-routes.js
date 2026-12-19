// Routen „Wiederkehrende Störungen und Problem-Tickets“ (Paket D2 wiederkehrend, 2026-10-01).
// Erkennung und Regeln liegen in lib/recurrence.js; hier nur HTTP, Prüfung und das Zusammenspiel
// mit den Bausteinen des Service Desks (createTicket, setStatus, addEvent …), die server.js
// hereinreicht — ein Problem-Ticket entsteht so genau wie jedes andere Ticket.
//
// Rechte stehen in lib/permissions.js (RULES): Problem-Ticket anlegen braucht „Tickets bearbeiten“
// und „Tickets anlegen“, Hinzufügen/Ignorieren/Einhängen „Tickets bearbeiten“; die Übersicht (GET
// /api/recurrences) braucht wie die übrige Auswertung „abrechnung.sehen“, ein einzelnes Muster keins.
// Die Sichtbarkeit (ohne „Alle Tickets sehen“) gilt für die Vorfälle eines Musters wie in der Liste.
"use strict";

const REC = require("./recurrence");

const CLOSED = ["geloest", "geschlossen"];

function posInt(v) {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

function createRecurrenceApi(deps) {
  const { db, authUser, ticketLabel, statusWord, PERMISSIONS, VIS, LIMITS } = deps;
  const q = {
    ticket: db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?"),
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    setParent: db.prepare("UPDATE tickets SET parent_id = ?, updated_at = ? WHERE id = ?"),
    setProblem: db.prepare("UPDATE ticket_recurrences SET problem_ticket_id = ?, updated_at = ? WHERE id = ?"),
    ensureCategory: db.prepare("INSERT OR IGNORE INTO categories (name, sort_order, active, created_at) VALUES (?, 60, 1, ?)"),
    hide: db.prepare("UPDATE tickets SET portal_hidden = 1 WHERE id = ?"),
    lastComment: db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at DESC, id DESC LIMIT 1"),
    note: db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)"),
  };

  // Sichtbarkeit je Ticket: Rolle (eigene/alle) UND Kundenkreis (req.scope). Ein fremdes Ticket ist
  // damit überall „nicht gefunden“ — Eltern, Kinder, Problem-Ticket als Ziel.
  function visibleFn(req) {
    const u = authUser(req);
    const allTickets = !req.perms || req.perms.has("tickets.alle-sehen");
    const scoped = !req.scope.all;
    if (allTickets && !scoped) return null;
    return (row) => (row.customer_id === undefined || req.scope.has(row.customer_id)) && (allTickets || PERMISSIONS.ticketVisible(req, row, u.username));
  }
  const ctxFor = (req) => ({ ticketLabel, statusWord, visible: visibleFn(req) });
  const briefTicket = (row) => (row ? { id: row.id, number: row.number, label: ticketLabel(row.number), title: row.title, status: row.status, statusWord: statusWord(row.status), createdAt: row.created_at } : null);

  // Muster lesen; unsichtbare Vorfälle fallen heraus, ein Muster ganz ohne sichtbaren Vorfall auch.
  function viewFor(req, row) {
    const view = REC.viewRecurrence(db, row, ctxFor(req));
    return view && view.incidents.length ? view : null;
  }

  // Für GET /api/tickets/:id: Eltern, Kinder und das Muster, zu dem das Ticket gehört.
  function ticketExtras(req, row) {
    const parent = row.parent_id ? q.ticket.get(row.parent_id) : null;
    const visible = visibleFn(req);
    const children = REC.childrenOf(db, row.id).filter((c) => !visible || visible(c)).map(briefTicket);
    const rec = REC.recurrenceForTicket(db, row.id);
    return {
      parent: parent && (!visible || visible(parent)) ? briefTicket(parent) : null,
      children,
      isProblem: (row.category || "") === REC.PROBLEM_CATEGORY || children.length > 0,
      recurrence: rec ? viewFor(req, rec) : null,
    };
  }

  // Einen Einzelfall einhängen (in der Transaktion des Aufrufers). Liefert true, wenn sich etwas änderte.
  function attachChild(child, parent, actor, now) {
    if (child.parent_id === parent.id) return false;
    q.setParent.run(parent.id, now, child.id);
    deps.addEvent(child.id, actor, "problem", { aktion: "eingehaengt", other: parent.number }, now);
    deps.addEvent(parent.id, actor, "problem", { aktion: "einzelfall", other: child.number }, now);
    return true;
  }

  // Vorfälle eines Musters unter ein Problem-Ticket hängen. Wer die Regeln nicht erfüllt (anderes
  // Problem-Ticket, selbst Problem-Ticket, anderer Kunde), bleibt, wie er ist — gezählt als skipped.
  function attachIncidents(rec, parent, actor, now) {
    let attached = 0;
    let skipped = 0;
    for (const id of REC.parseIds(rec.ticket_ids_json)) {
      const child = q.ticket.get(id);
      if (!child || child.id === parent.id) continue;
      if (child.parent_id && child.parent_id !== parent.id) { skipped++; continue; }
      if (!REC.checkParent(db, child, parent).ok) { skipped++; continue; }
      if (attachChild(child, parent, actor, now)) attached++;
    }
    q.setProblem.run(parent.id, now, rec.id);
    return { attached, skipped };
  }

  // Beim Lösen/Schließen des Problem-Tickets mit „Einzelfälle mitlösen“ (PATCH, in dessen
  // Transaktion): jedes offene Kind bekommt denselben Status und eine interne Notiz mit der Lösung
  // (der jüngste Kommentar des Problem-Tickets). Die Melder-Benachrichtigung läuft danach wie bei
  // jedem Lösen (afterTicketChange in server.js) — Rückgabe: die geänderten Kinder.
  // skip(child) → true: dieses Kind bleibt offen (server.js: für den Nutzer unsichtbar oder mit offenen
  // Pflicht-Aufgaben — die lassen sich nur einzeln mit Bestätigung abschließen, wie bei der Massenaktion).
  function resolveChildrenInTx(parent, status, actor, now, { skip = null } = {}) {
    if (!CLOSED.includes(status)) return [];
    const solution = q.lastComment.get(parent.id);
    const label = ticketLabel(parent.number);
    const text = `${status === "geschlossen" ? "Geschlossen" : "Gelöst"} mit Problem-Ticket ${label} („${parent.title}“).${solution ? `\n\nLösung aus ${label}:\n${solution.body}` : ""}`.slice(0, LIMITS.comment || 20000);
    const out = [];
    for (const child of REC.childrenOf(db, parent.id)) {
      if (CLOSED.includes(child.status)) continue;
      if (typeof skip === "function" && skip(child)) continue;
      q.note.run(child.id, actor || "unbekannt", text, now);
      const r = deps.setStatus(child, status, actor, now, { problem: parent.number });
      deps.addEvent(child.id, actor, "problem", { aktion: "mitgeloest", other: parent.number, status }, now);
      out.push({ id: child.id, resolvedNow: r.resolvedNow });
    }
    return out;
  }

  function mount(app) {
    app.get("/api/recurrences", (req, res) => {
      const kind = req.query.kind ? String(req.query.kind) : null;
      if (kind && !REC.KINDS.includes(kind)) return res.status(400).json({ error: `Art muss eine aus ${REC.KINDS.join(", ")} sein` });
      const customerId = req.query.customerId ? posInt(String(req.query.customerId)) : null;
      if (req.query.customerId && !customerId) return res.status(400).json({ error: "Ungültiger Kunde" });
      if (customerId) req.scope.require(customerId); // Kundenfilter gegen den Kundenkreis (404 wie unbekannt)
      const dismissed = req.query.dismissed === "1" || req.query.dismissed === "true";
      const items = REC.listRecurrences(db, { customerId, kind, dismissed, scope: req.scope }).map((row) => viewFor(req, row)).filter(Boolean);
      res.json({ items, windows: { alarm: REC.ALARM_WINDOW_DAYS, anfrage: REC.DESK_WINDOW_DAYS }, minCount: REC.MIN_COUNT });
    });

    app.get("/api/recurrences/:id", (req, res) => {
      const view = viewFor(req, REC.getRecurrence(db, posInt(req.params.id)));
      if (!view) return res.status(404).json({ error: "Muster nicht gefunden" });
      res.json(view);
    });

    // „Passenden Wissenseintrag prüfen“: know-Suche (lib/know-search.js) nach dem normalisierten Titel.
    app.get("/api/recurrences/:id/knowledge", async (req, res) => {
      const view = viewFor(req, REC.getRecurrence(db, posInt(req.params.id)));
      if (!view) return res.status(404).json({ error: "Muster nicht gefunden" });
      const result = await deps.knowSearch(view.normalizedTitle, req);
      res.json({ ...result, query: view.normalizedTitle });
    });

    // Offene Problem-Tickets eines Kunden (Auswahl „Zu Problem hinzufügen“).
    app.get("/api/problems", (req, res) => {
      const customerId = posInt(String(req.query.customerId || ""));
      if (!customerId) return res.status(400).json({ error: "Kunde erforderlich" });
      req.scope.require(customerId);
      const visible = visibleFn(req);
      res.json({ items: REC.problemChoices(db, customerId).filter((t) => !visible || visible(t)).map(briefTicket) });
    });

    app.post("/api/recurrences/:id/problem", (req, res) => {
      const body = req.body || {};
      // Prüfung zuerst und ablehnend (Bauregel 16): ein eigener Titel muss passen.
      const title = body.title == null || body.title === "" ? null : String(body.title).trim();
      if (title !== null && (!title || title.length > LIMITS.title)) return res.status(400).json({ error: `Titel muss 1 bis ${LIMITS.title} Zeichen haben` });
      const rec = REC.getRecurrence(db, posInt(req.params.id));
      const view = rec && viewFor(req, rec);
      if (!view) return res.status(404).json({ error: "Muster nicht gefunden" });
      if (!VIS.guardCustomer(db, rec.customer_id, res, req.scope)) return undefined;
      if (view.problem && view.problem.word === "offen") return res.status(409).json({ error: `Es gibt schon ein offenes Problem-Ticket ${view.problem.label}` });
      const u = authUser(req);
      const now = Date.now();
      const lines = view.incidents.slice(0, 20).map((i) => `- ${i.label} ${i.title} (${i.statusWord})`);
      const description = `${view.kindWord}: ${view.countText}.\n\nVorfälle:\n${lines.join("\n")}`.slice(0, LIMITS.description || 20000);
      const result = db.transaction(() => {
        q.ensureCategory.run(REC.PROBLEM_CATEGORY, now);
        const created = deps.createTicket({
          value: {
            customerId: rec.customer_id, contractId: null, title: (title || `Problem: ${rec.title}`).slice(0, LIMITS.title), description,
            priority: "normal", category: REC.PROBLEM_CATEGORY, assignee: u.username || null, teamId: null,
            reporterName: null, reporterEmail: null, dueAt: null, tagIds: [], templateId: null, contactCentralId: null, skipAi: true,
          },
          source: "intern",
          actor: u.username || null,
          now,
        });
        if (created.error) return created;
        // Problem-Tickets sind Innenarbeit: nie im Kundenportal.
        q.hide.run(created.ticket.id);
        const parent = q.ticket.get(created.ticket.id);
        return { ticket: parent, ...attachIncidents(rec, parent, u.username || null, now) };
      })();
      if (result.error) return res.status(result.status || 400).json({ error: result.error });
      if (typeof deps.announceNewTicket === "function") deps.announceNewTicket(result.ticket.id, u.username);
      res.status(201).json({ id: result.ticket.id, number: result.ticket.number, label: ticketLabel(result.ticket.number), attached: result.attached, skipped: result.skipped });
    });

    app.post("/api/recurrences/:id/attach", (req, res) => {
      const problemId = posInt((req.body || {}).problemId);
      if (!problemId) return res.status(400).json({ error: "Problem-Ticket erforderlich" });
      const rec = REC.getRecurrence(db, posInt(req.params.id));
      if (!rec || !viewFor(req, rec)) return res.status(404).json({ error: "Muster nicht gefunden" });
      const parent = q.ticket.get(problemId);
      const visible = visibleFn(req);
      if (!parent || (visible && !visible(parent))) return res.status(404).json({ error: "Problem-Ticket nicht gefunden" });
      if (parent.customer_id !== rec.customer_id) return res.status(400).json({ error: "Problem-Ticket und Muster müssen zum selben Kunden gehören" });
      if (parent.parent_id) return res.status(400).json({ error: `${ticketLabel(parent.number)} ist selbst ein Einzelfall und kann kein Problem-Ticket sein` });
      if (REC.parseIds(rec.ticket_ids_json).includes(parent.id)) return res.status(400).json({ error: `${ticketLabel(parent.number)} ist ein Vorfall dieses Musters, kein Problem-Ticket` });
      if (CLOSED.includes(parent.status)) return res.status(409).json({ error: `Das Problem-Ticket ${ticketLabel(parent.number)} ist schon gelöst` });
      const u = authUser(req);
      const now = Date.now();
      const out = db.transaction(() => attachIncidents(rec, parent, u.username || null, now))();
      res.json({ ok: true, problemId: parent.id, label: ticketLabel(parent.number), ...out });
    });

    app.post("/api/recurrences/:id/dismiss", (req, res) => {
      const v = REC.validateDismiss(req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      const rec = REC.getRecurrence(db, posInt(req.params.id));
      if (!rec || !viewFor(req, rec)) return res.status(404).json({ error: "Muster nicht gefunden" });
      REC.dismiss(db, rec.id, { reason: v.value.reason, actor: authUser(req).username || null, now: Date.now() });
      res.json({ ok: true });
    });

    app.delete("/api/recurrences/:id/dismiss", (req, res) => {
      const rec = REC.getRecurrence(db, posInt(req.params.id));
      if (!rec || !viewFor(req, rec)) return res.status(404).json({ error: "Muster nicht gefunden" });
      REC.restore(db, rec.id, { now: Date.now() });
      res.json({ ok: true });
    });

    // Eltern/Kind von Hand: { parentId } hängt ein, { parentId: null } löst.
    app.put("/api/tickets/:id/parent", (req, res) => {
      const body = req.body || {};
      if (!("parentId" in body)) return res.status(400).json({ error: "parentId erforderlich (null löst die Verknüpfung)" });
      const parentId = body.parentId === null ? null : posInt(body.parentId);
      if (body.parentId !== null && !parentId) return res.status(400).json({ error: "Ungültiges Problem-Ticket" });
      const child = q.ticket.get(req.params.id);
      if (!child) return res.status(404).json({ error: "Nicht gefunden" });
      if (!VIS.guardCustomer(db, child.customer_id, res, req.scope)) return undefined;
      const u = authUser(req);
      const now = Date.now();
      if (parentId === null) {
        if (child.parent_id) {
          const old = q.ticket.get(child.parent_id);
          db.transaction(() => {
            q.setParent.run(null, now, child.id);
            deps.addEvent(child.id, u.username, "problem", { aktion: "ausgehaengt", other: old ? old.number : null }, now);
            if (old) deps.addEvent(old.id, u.username, "problem", { aktion: "einzelfall_entfernt", other: child.number }, now);
          })();
        }
        return res.json({ ok: true, parent: null });
      }
      const parent = q.ticket.get(parentId);
      const visible = visibleFn(req);
      const check = REC.checkParent(db, child, parent && (!visible || visible(parent)) ? parent : null);
      if (check.error) return res.status(check.status || 400).json({ error: check.error });
      db.transaction(() => {
        // Ein Einzelfall wechselt das Problem-Ticket: das alte erfährt es im Verlauf.
        if (child.parent_id && child.parent_id !== parent.id) {
          const old = q.ticket.get(child.parent_id);
          if (old) deps.addEvent(old.id, u.username, "problem", { aktion: "einzelfall_entfernt", other: child.number }, now);
        }
        attachChild(child, parent, u.username, now);
      })();
      res.json({ ok: true, parent: briefTicket(q.ticket.get(parent.id)) });
    });
  }

  return { mount, ticketExtras, resolveChildrenInTx };
}

module.exports = { createRecurrenceApi };
