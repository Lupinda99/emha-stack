// Ereignisse aus runbooks (Ereignis-Rückgrat, 2026-10-01): runbook.started, wenn ein Durchlauf
// in Arbeit geht, und runbook.finished bei Abschluss oder Abbruch (outcome erledigt|abgebrochen).
//
// Outbox in der runbooks-Datenbank (lib/stack-events.js sqliteOutbox, synchron angelegt) — emit()
// läuft in derselben Transaktion wie der Statuswechsel (syncRunStatus in server.js). In `data` nur
// Titel (gekürzt), Ergebnis und Vorlage — keine Schrittinhalte, keine Nachweise.
"use strict";

const crypto = require("crypto");
const serviceAuth = require("@emha/stack-core/service-auth");

let lib = null;
try {
  lib = require("@emha/stack-core/stack-events");
} catch {
  lib = null;
}

// Liefert den Emitter oder null (Ereignisse aus). Der Versandtimer startet erst mit start(), damit
// Tests und createApp() ohne Netz auskommen.
function createRunbookEvents(db, { baseUrl = process.env.CUSTOMERS_URL || "http://customers:3000", log = console } = {}) {
  let emitter = null;
  if (lib && serviceAuth.canCall("customers")) {
    try {
      const adapter = lib.sqliteOutbox(db);
      adapter.init();
      emitter = lib.createEventEmitter({ app: "runbooks", baseUrl, adapter, log });
    } catch (err) {
      log.warn("runbooks: Ereignis-Outbox nicht verfügbar:", err.message);
      emitter = null;
    }
  }

  // run: Zeile aus q.runById (title, customer_central_id, template_name). kind aus
  // lib/ticket-feedback.js kindForTransition: started | completed | cancelled.
  function transition(run, kind, { actor, url } = {}) {
    try {
      if (!emitter || !run) return null;
      const type = kind === "started" ? "runbook.started" : kind === "completed" || kind === "cancelled" ? "runbook.finished" : null;
      if (!type) return null;
      const title = String(run.title || "").trim() || `Durchlauf ${run.id}`;
      const data = { run: title.slice(0, 200) };
      if (type === "runbook.finished") data.outcome = kind === "completed" ? "erledigt" : "abgebrochen";
      if (run.template_name) data.template = String(run.template_name).slice(0, 120);
      return emitter.emit({
        schema: "stack.event/1",
        event_id: crypto.randomUUID(),
        type,
        ts: new Date().toISOString(),
        customer_id: run.customer_central_id || null,
        actor: actor ? { kind: "user", name: String(actor).slice(0, 150) } : { kind: "system", name: "runbooks" },
        subject: { type: "run", id: String(run.id), label: title.slice(0, 300), url: url || null, ref: `emha:runbooks:run:${run.id}` },
        data,
      });
    } catch (err) {
      console.warn("runbooks: Ereignis nicht abgelegt:", err.message);
      return null;
    }
  }

  return {
    emitter,
    transition,
    start() {
      if (emitter) Promise.resolve(emitter.start()).catch((err) => console.warn("runbooks: Ereignis-Outbox konnte nicht starten:", err.message));
    },
    outboxHandlers() {
      return lib ? lib.outboxHandlers({ app: "runbooks", getEmitter: () => emitter }) : null;
    },
  };
}

module.exports = { createRunbookEvents };
