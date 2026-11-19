// Ereignisse aus dem Kundenportal (Ereignis-Rückgrat, 2026-10-01): portal.login und
// portal.request für die Kunden-Zeitleiste und Webhooks.
//
// Das Portal kennt das Kundenstamm-Geheimnis bewusst nicht (ein kompromittiertes Portal soll nie
// an den ganzen Kundenstamm kommen). Gesendet wird deshalb über seinen vorhandenen Client
// (lib/customers-client.js, PORTAL_API_SECRET) an den eigenen, engen Pfad
// POST /api/internal/portal/events — customers nimmt dort nur portal.*-Typen an.
// Outbox in der Portal-Datenbank (Migration 5). In `data` nur die Ticketnummer — kein Titel, keine
// Beschreibung, keine E-Mail-Adresse; der Kontakt erscheint mit seinem Namen als Betreff.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

const crypto = require("crypto");

let lib = null;
try {
  lib = require("@emha/stack-core/stack-events");
} catch {
  lib = null;
}

const state = { emitter: null };

// transport(body) → { ok, status, body } (customers-client.postEvents).
function start(db, { transport, enabled = serviceAuth.canCall("customers"), log = console } = {}) {
  if (!lib || !enabled || typeof transport !== "function") return null;
  try {
    const adapter = lib.sqliteOutbox(db);
    adapter.init();
    // Kleine Batches: der Portal-Pfad in customers nimmt höchstens 64 KB je Anfrage.
    state.emitter = lib.createEventEmitter({ app: "portal", adapter, transport, batchSize: 10, log });
    Promise.resolve(state.emitter.start()).catch((err) => log.warn("portal: Ereignis-Outbox konnte nicht starten:", err.message));
  } catch (err) {
    log.warn("portal: Ereignis-Outbox nicht verfügbar:", err.message);
    state.emitter = null;
  }
  return state.emitter;
}

function useForTests({ emitter = null } = {}) {
  state.emitter = emitter;
}

function emit(type, { customerId, contactId, name, data }) {
  try {
    if (!state.emitter || !customerId) return null;
    return state.emitter.emit({
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type,
      ts: new Date().toISOString(),
      customer_id: String(customerId),
      actor: { kind: "user", name: String(name || "Kontakt im Portal").slice(0, 150) },
      subject: {
        type: "contact",
        id: String(contactId || ""),
        label: String(name || "Kontakt").slice(0, 300),
        ...(/^[A-Za-z0-9_-]{1,64}$/.test(String(contactId || "")) ? { ref: `emha:portal:contact:${contactId}` } : {}),
      },
      data,
    });
  } catch (err) {
    console.warn(`portal: Ereignis ${type} nicht abgelegt:`, err.message);
    return null;
  }
}

function login({ customerId, contactId, name, via }) {
  return emit("portal.login", { customerId, contactId, name, data: via ? { via: String(via).slice(0, 20) } : {} });
}

function request({ customerId, contactId, name, ticketLabel }) {
  return emit("portal.request", { customerId, contactId, name, data: { ticket: String(ticketLabel || "neu").slice(0, 40) } });
}

module.exports = { start, useForTests, login, request };
