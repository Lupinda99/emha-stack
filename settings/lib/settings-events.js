// Ereignisse aus settings (Ereignis-Rückgrat, 2026-10-01): user.role_changed, wenn ein Admin die
// Rollen eines Nutzers ändert. Outbox in der settings-Datenbank (lib/stack-events.js
// sqliteOutbox, idempotent angelegt). In `data` nur Rollennamen vorher/nachher — die Rechte selbst
// stehen im Protokoll (audit) und in den Rollen.
"use strict";

const crypto = require("crypto");

let lib = null;
try {
  lib = require("@emha/stack-core/stack-events");
} catch {
  lib = null;
}

const state = { emitter: null, base: "" };

function start(db, { baseUrl = process.env.CUSTOMERS_URL || "http://customers:3000", publicBase = "", log = console } = {}) {
  state.base = String(publicBase || "").replace(/\/+$/, "");
  if (!lib || !require("@emha/stack-core/service-auth").canCall("customers")) return null;
  try {
    const adapter = lib.sqliteOutbox(db);
    adapter.init();
    state.emitter = lib.createEventEmitter({ app: "settings", baseUrl, adapter, log });
    Promise.resolve(state.emitter.start()).catch((err) => log.warn("settings: Ereignis-Outbox konnte nicht starten:", err.message));
  } catch (err) {
    log.warn("settings: Ereignis-Outbox nicht verfügbar:", err.message);
    state.emitter = null;
  }
  return state.emitter;
}

function useForTests({ emitter = null, base = "" } = {}) {
  state.emitter = emitter;
  state.base = base;
}

function emitter() {
  return state.emitter;
}

const names = (list) => (Array.isArray(list) ? list.map((n) => String(n).slice(0, 80)).slice(0, 20) : []);

function roleChanged({ username, before, after, actor }) {
  try {
    if (!state.emitter || !username) return null;
    return state.emitter.emit({
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type: "user.role_changed",
      ts: new Date().toISOString(),
      customer_id: null,
      actor: actor ? { kind: "user", name: String(actor).slice(0, 150) } : { kind: "system", name: "settings" },
      subject: { type: "user", id: String(username).slice(0, 64), label: String(username).slice(0, 300), url: state.base ? `${state.base}/#/benutzer` : null },
      data: { before: names(before), after: names(after) },
    });
  } catch (err) {
    console.warn("settings: Ereignis user.role_changed nicht abgelegt:", err.message);
    return null;
  }
}

async function localStatus() {
  if (!state.emitter) return { app: "settings", enabled: false, pending: 0, dead: 0, lastError: null, lastDeadAt: null };
  return state.emitter.outboxStatus();
}

async function retryLocal() {
  if (!state.emitter) return 0;
  const n = await state.emitter.retryDead();
  Promise.resolve(state.emitter.flush()).catch(() => {});
  return n;
}

// Klartext-Titel eines Ereignistyps aus dem Ereigniskatalog („Kunde angelegt“ statt customer.created); unbekannt → null.
function eventTitle(type) {
  const entry = lib && typeof lib.catalogEntry === "function" ? lib.catalogEntry(type) : null;
  return entry && entry.title ? entry.title : null;
}

module.exports = { start, useForTests, emitter, roleChanged, localStatus, retryLocal, eventTitle };
