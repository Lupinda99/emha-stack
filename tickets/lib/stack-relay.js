// Relais eigene Tabellen → Ereignis-Rückgrat (2026-10-01): ticket.assigned und ticket.commented.
//
// Zugewiesen und kommentiert wird in tickets auf rund einem Dutzend Wegen (Oberfläche, API, Mail,
// Portal, Regeln, Massenaktion, 3CX …). Statt jeden Weg einzeln anzufassen, liest das Relais —
// wie der Webhook-Takt (lib/webhooks.js collect()) — neue Zeilen aus ticket_events (kind
// "assignee" mit neuem Zuständigen) und ticket_comments ab dem gemerkten Stand
// (stack_event_cursor, Migration 47) und legt je Zeile ein Ereignis in die Outbox. Stand und
// Ereignisse in EINER Transaktion: ein Absturz dazwischen verliert nichts und doppelt nichts.
//
// In `data` nur Nummer, Zuständiger (Anmeldename) und intern ja/nein — nie der Kommentartext.
"use strict";

const crypto = require("crypto");

const BATCH = 200;

function createStackRelay({ db, getEmitter, ticketUrl, ticketLabel, log = console, now = () => Date.now() } = {}) {
  const ticketStmt = () => db.prepare("SELECT t.*, c.central_id AS customer_central_id FROM tickets t LEFT JOIN customers c ON c.id = t.customer_id WHERE t.deleted_at IS NULL AND t.id = ?");

  function cursor() {
    let c = db.prepare("SELECT * FROM stack_event_cursor WHERE id = 1").get();
    if (!c) {
      db.prepare(`INSERT OR IGNORE INTO stack_event_cursor (id, event_id, comment_id) VALUES (1,
        (SELECT COALESCE(MAX(id), 0) FROM ticket_events), (SELECT COALESCE(MAX(id), 0) FROM ticket_comments))`).run();
      c = db.prepare("SELECT * FROM stack_event_cursor WHERE id = 1").get();
    }
    return c;
  }

  // Mail- und Portal-Kommentare tragen als Autor eine fremde Adresse oder „melder" — die gehört
  // nicht als Akteur in die Zeitleiste.
  function actorOf(author) {
    const a = String(author || "").trim();
    if (!a || a.includes("@") || a === "melder") return { kind: "system", name: "Kunde" };
    if (a === "automatik") return { kind: "system", name: "Automatik" };
    return { kind: "user", name: a.slice(0, 150) };
  }

  function base(t, type, { actor, ts }) {
    return {
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type,
      ts: new Date(ts || now()).toISOString(),
      customer_id: t.customer_central_id || null,
      actor,
      subject: { type: "ticket", id: String(t.id), label: ticketLabel(t.number), url: ticketUrl(t), ref: `emha:tickets:ticket:${t.id}` },
    };
  }

  // Ein Lauf. Ohne Emitter (Ereignisse aus) wird der Stand trotzdem nachgezogen — sonst käme beim
  // Einschalten die ganze Altlast auf einmal.
  function tick() {
    const emitter = getEmitter ? getEmitter() : null;
    const cur = cursor();
    const evs = db.prepare("SELECT id, ticket_id, actor, kind, payload, created_at FROM ticket_events WHERE id > ? ORDER BY id LIMIT ?").all(cur.event_id, BATCH);
    const comments = db.prepare("SELECT id, ticket_id, author, internal, created_at FROM ticket_comments WHERE id > ? ORDER BY id LIMIT ?").all(cur.comment_id, BATCH);
    if (!evs.length && !comments.length) return { emitted: 0 };
    let emitted = 0;
    db.transaction(() => {
      if (emitter) {
        const get = ticketStmt();
        for (const e of evs) {
          if (e.kind !== "assignee") continue;
          let p = {};
          try { p = JSON.parse(e.payload || "{}") || {}; } catch { p = {}; }
          if (!p.to) continue; // Zuständigkeit entfernt ist keine Zuweisung
          const t = get.get(e.ticket_id);
          if (!t) continue;
          const id = emitter.emit({
            ...base(t, "ticket.assigned", { actor: e.actor ? { kind: "user", name: String(e.actor).slice(0, 150) } : { kind: "system", name: p.auto ? "Automatik" : "tickets" }, ts: e.created_at }),
            data: { number: String(t.number || t.id), assignee: String(p.to).slice(0, 150), ...(p.from ? { previous: String(p.from).slice(0, 150) } : {}), ...(p.auto ? { auto: true } : {}) },
          });
          if (id) emitted++;
        }
        for (const c of comments) {
          const t = get.get(c.ticket_id);
          if (!t) continue;
          const id = emitter.emit({
            ...base(t, "ticket.commented", { actor: actorOf(c.author), ts: c.created_at }),
            data: { number: String(t.number || t.id), internal: !!c.internal },
          });
          if (id) emitted++;
        }
      }
      const last = (list, fallback) => (list.length ? list[list.length - 1].id : fallback);
      db.prepare("UPDATE stack_event_cursor SET event_id = ?, comment_id = ? WHERE id = 1").run(last(evs, cur.event_id), last(comments, cur.comment_id));
    })();
    return { emitted };
  }

  return {
    tick() {
      try {
        return tick();
      } catch (err) {
        if (log && typeof log.error === "function") log.error("tickets: Ereignis-Relais fehlgeschlagen:", err.message);
        return { emitted: 0 };
      }
    },
  };
}

module.exports = { createStackRelay };
