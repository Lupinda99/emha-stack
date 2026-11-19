// Ereignisse aus share (Ereignis-Rückgrat, 2026-10-01): share.created und share.downloaded an den
// Kundenstamm (Timeline, Webhooks in tickets).
//
// share hat keine Datenbank — die Outbox ist eine JSON-Datei im Datenvolume
// (lib/stack-events.js fileOutbox, /data/shares/events/outbox.json, im Backup wie die Freigaben).
// In `data` nur Art, Anzahl Dateien und Download-Zähler — nie Token, Passwort, Nachricht oder
// Dateinamen (die Freigabe-Kennung ist die interne uuid, NICHT das Link-Token).
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

const crypto = require("crypto");
const path = require("path");

let lib = null;
try {
  lib = require("@emha/stack-core/stack-events");
} catch {
  lib = null;
}

const state = { emitter: null, base: "" };

function start({ dataDir, baseUrl = process.env.CUSTOMERS_URL || "http://customers:3000", publicBase = "", log = console } = {}) {
  state.base = String(publicBase || "").replace(/\/+$/, "");
  if (!lib || !serviceAuth.canCall("customers") || !dataDir) {
    if (log && typeof log.warn === "function") log.warn("share: Ereignisse aus (Dienst-Schlüssel oder lib/stack-events.js fehlt).");
    return null;
  }
  try {
    const adapter = lib.fileOutbox(path.join(dataDir, "events", "outbox.json"));
    adapter.init();
    state.emitter = lib.createEventEmitter({ app: "share", baseUrl, adapter, log });
    Promise.resolve(state.emitter.start()).catch((err) => log.warn("share: Ereignis-Outbox konnte nicht starten:", err.message));
  } catch (err) {
    log.warn("share: Ereignis-Outbox nicht verfügbar:", err.message);
    state.emitter = null;
  }
  return state.emitter;
}

function useForTests({ emitter = null, base = "" } = {}) {
  state.emitter = emitter;
  state.base = base;
}

function subjectOf(entry) {
  const url = entry.customerCentralId ? `${state.base}/?customer=${encodeURIComponent(entry.customerCentralId)}` : `${state.base}/`;
  return {
    type: "share",
    id: String(entry.id),
    label: String(entry.title || (entry.kind === "request" ? "Datei-Anfrage" : "Freigabe")).slice(0, 300),
    url,
    ref: `emha:share:share:${entry.id}`,
  };
}

function emit(type, entry, actor, data) {
  try {
    if (!state.emitter || !entry || !entry.id) return null;
    return state.emitter.emit({
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type,
      ts: new Date().toISOString(),
      customer_id: entry.customerCentralId || null,
      actor,
      subject: subjectOf(entry),
      data,
    });
  } catch (err) {
    console.warn(`share: Ereignis ${type} nicht abgelegt:`, err.message);
    return null;
  }
}

function created(entry) {
  const who = String(entry.createdByUsername || entry.createdBy || "").trim();
  return emit("share.created", entry, who ? { kind: "user", name: who.slice(0, 150) } : { kind: "system", name: "share" },
    { kind: entry.kind === "request" ? "request" : "send", ...(entry.ticketNumber ? { ticket: String(entry.ticketNumber).slice(0, 40) } : {}) });
}

// Ein Abruf über den öffentlichen Link (Einzeldatei oder ZIP). Der Empfänger ist anonym.
function downloaded(entry, fileCount) {
  return emit("share.downloaded", entry, { kind: "system", name: "Empfänger" },
    { kind: "send", files: Math.max(0, Number(fileCount) || 0), downloads: Math.max(0, Number(entry.downloadCount) || 0) });
}

function outboxHandlers() {
  return lib ? lib.outboxHandlers({ app: "share", getEmitter: () => state.emitter }) : null;
}

module.exports = { start, useForTests, created, downloaded, outboxHandlers };
