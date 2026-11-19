// Ereignis aus pass (Ereignis-Rückgrat, 2026-10-01): secret.viewed, wenn ein Empfänger ein
// Einmal-Geheimnis abruft — für die Timeline und Webhooks („wurde abgeholt").
//
// NIE im Ereignis: die Link-Kennung (sie IST der Zugang, 192 Bit), der Schlüssel (liegt nur im
// URL-Fragment), Chiffrat oder Passphrase. Die Kennung im Ereignis ist ein kurzer Hash der
// Link-Kennung — derselbe Abruf bleibt wiedererkennbar, der Link lässt sich daraus nicht bauen.
//
// pass kennt das Kundenstamm-Geheimnis bewusst nicht; gesendet wird mit dem eigenen, engen
// CUSTOMERS_CALLER_SECRET (compose: CUSTOMERS_SECRET_PASS), das customers nur für
// POST /api/internal/events annimmt. Ohne dieses Geheimnis bleiben Ereignisse aus.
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

function start(db, { baseUrl = process.env.CUSTOMERS_URL || "http://customers:3000", log = console } = {}) {
  if (!lib || !serviceAuth.canCall("customers")) {
    if (log && typeof log.warn === "function") log.warn("pass: Ereignisse aus (Dienst-Schlüssel SERVICE_KEY_PASS oder lib/stack-events.js fehlt).");
    return null;
  }
  try {
    const adapter = lib.sqliteOutbox(db);
    adapter.init(); // synchron vor dem ersten emit()
    state.emitter = lib.createEventEmitter({ app: "pass", baseUrl, adapter, log });
    Promise.resolve(state.emitter.start()).catch((err) => log.warn("pass: Ereignis-Outbox konnte nicht starten:", err.message));
  } catch (err) {
    log.warn("pass: Ereignis-Outbox nicht verfügbar:", err.message);
    state.emitter = null;
  }
  return state.emitter;
}

function useForTests({ emitter = null } = {}) {
  state.emitter = emitter;
}

function linkHash(id) {
  return crypto.createHash("sha256").update(String(id)).digest("hex").slice(0, 16);
}

// row: Zeile aus `secrets` NACH dem Abruf (read_count, max_reads, label, consumed_at).
function viewed(row) {
  try {
    if (!state.emitter || !row || !row.id) return null;
    const reads = Math.max(0, Number(row.read_count) || 0);
    const maxReads = Math.max(0, Number(row.max_reads) || 0);
    return state.emitter.emit({
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type: "secret.viewed",
      ts: new Date().toISOString(),
      customer_id: null,
      actor: { kind: "system", name: "Empfänger" },
      subject: { type: "secret", id: linkHash(row.id), label: String(row.label || "Einmal-Geheimnis").slice(0, 300) },
      data: { reads, maxReads, consumed: !!row.consumed_at },
    });
  } catch (err) {
    console.warn("pass: Ereignis secret.viewed nicht abgelegt:", err.message);
    return null;
  }
}

module.exports = { start, useForTests, viewed, linkHash };
