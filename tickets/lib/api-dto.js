// Öffentliche Datenform der REST-API v1 und der Webhooks (Welle 4, Paket „API und Webhooks").
// Bewusst eine eigene, schmale Liste statt der Antworten der Oberfläche: was hier nicht steht,
// verlässt den Service Desk nicht (keine Preise, keine Vertragsbeträge, keine internen Merker).
// Zeitpunkte als ISO-8601 (UTC).
"use strict";

function iso(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function ticketLabel(number) {
  return `T-${number}`;
}

function createDto(db, { baseUrl }) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const q = {
    customer: db.prepare("SELECT id, name, central_id FROM customers WHERE id = ?"),
    team: db.prepare("SELECT id, name FROM teams WHERE id = ?"),
    user: db.prepare("SELECT name FROM users_seen WHERE username = ?"),
  };
  function userRef(username) {
    if (!username) return null;
    const u = q.user.get(username);
    return { username, name: (u && u.name) || username };
  }
  function ticket(row) {
    if (!row) return null;
    const c = q.customer.get(row.customer_id);
    const team = row.team_id ? q.team.get(row.team_id) : null;
    return {
      id: row.id,
      number: row.number,
      label: ticketLabel(row.number),
      title: row.title,
      description: row.description || "",
      status: row.status,
      priority: row.priority,
      category: row.category || null,
      source: row.source || null,
      customer: c ? { id: c.id, centralId: c.central_id || null, name: c.name } : null,
      assignee: userRef(row.assignee),
      team: team ? { id: team.id, name: team.name } : null,
      reporter: row.reporter_name || row.reporter_email ? { name: row.reporter_name || null, email: row.reporter_email || null } : null,
      dueAt: iso(row.due_at),
      firstResponseAt: iso(row.first_response_at),
      resolvedAt: iso(row.resolved_at),
      closedAt: iso(row.closed_at),
      sla: { responseDueAt: iso(row.sla_response_due_at), resolveDueAt: iso(row.sla_resolve_due_at) },
      createdBy: row.created_by || null,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      url: `${root}/#/tickets/${row.id}`,
    };
  }
  function comment(row) {
    return {
      id: row.id,
      ticketId: row.ticket_id,
      author: row.author,
      internal: !!row.internal,
      body: row.body,
      createdAt: iso(row.created_at),
    };
  }
  // Aufgabe eines Tickets (D3, Tabelle ticket_checklist). Nur Text und Stand — nie Verlauf oder Vorlage.
  function task(row) {
    return {
      id: row.id,
      position: row.position,
      text: row.text,
      done: !!row.done,
      doneAt: iso(row.done_at),
      doneBy: row.done_by || null,
    };
  }
  // Aufgaben samt Fortschritt; requiredBeforeClose: die Vorlage verlangt sie vor dem Schließen.
  function tasks(ticketRow) {
    const rows = db.prepare("SELECT id, position, text, done, done_by, done_at FROM ticket_checklist WHERE ticket_id = ? ORDER BY position ASC, id ASC").all(ticketRow.id);
    const done = rows.filter((r) => r.done).length;
    return {
      data: rows.map(task),
      summary: { total: rows.length, done, open: rows.length - done, requiredBeforeClose: !!ticketRow.require_checklist_before_close },
    };
  }
  function customer(row, openTickets) {
    return {
      id: row.id,
      centralId: row.central_id || null,
      name: row.name,
      active: row.active == null ? true : !!row.active,
      ...(openTickets !== undefined ? { openTickets } : {}),
    };
  }
  return { ticket, comment, task, tasks, customer, iso };
}

module.exports = { createDto, iso, ticketLabel };
