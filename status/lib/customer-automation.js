// Kundenschalter „Automatische Vorgänge" (Paket P7 auto-vorgaenge, 2026-10-01). KANONISCH liegt
// diese Datei in customers/client/customer-automation.js; doku, status und tickets halten
// BYTE-IDENTISCHE Kopien unter <app>/lib/ (geprüft von customers/test/client-copies.test.js).
//
// Je Kunde zwei Schalter in der Kundenakte (customers, Migration 16), Vorgabe jeweils AN:
//   autoTickets — Störungen (status) und Alarme (doku-RMM) legen selbst Tickets an,
//   autoResolve — tickets löst ein Alarm-Ticket, wenn sich alle seine Alarme erholt haben.
// Checks und Monitore tragen dazu eine Dreistufe (TICKET_MODES): „inherit" (Kundenvorgabe) folgt
// autoTickets, „always" legt immer ein Ticket an, „never" nie (decide() unten).
//
// Abfrage: GET <CUSTOMERS_URL>/api/internal/customers/:centralId/automation → { autoTickets,
// autoResolve }. Das Geheimnis des Aufrufers stempelt lib/customers-caller.js um; hier steht wie bei
// allen anderen Aufrufen an customers das gemeinsame CUSTOMERS_INTERNAL_SECRET. Header (Dienst-Token,
// Paket service-auth) setzt serviceFetch aus der Kopie von service-auth.js daneben.
//
// Regeln:
//   • Zwischenspeicher je Kunde 60 s; gleichzeitige Abfragen desselben Kunden teilen sich einen Aufruf.
//   • customers nicht erreichbar oder Antwort unbrauchbar → letzter bekannter Wert (auch abgelaufen),
//     sonst die Vorgabe (beide an). `source` sagt, woher der Wert kommt:
//     fresh | cache | stale | default | unconfigured | none.
//   • Nicht eingerichtet (weder CUSTOMERS_INTERNAL_SECRET noch CUSTOMERS_CALLER_SECRET) → Vorgabe
//     ohne Netzaufruf, `source: "unconfigured"` (tickets nimmt dann seine globale Einstellung).
//   • Ohne gültige Kundenkennung → Vorgabe, `source: "none"`.
//   • get() wirft nie.
"use strict";
const { serviceFetch } = require("./service-auth");

const TTL_MS = 60 * 1000;
const TIMEOUT_MS = 3000;
const MAX_ENTRIES = 5000;
const DEFAULTS = Object.freeze({ autoTickets: true, autoResolve: true });
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

const TICKET_MODES = Object.freeze(["inherit", "always", "never"]);
const TICKET_MODE_LABELS = Object.freeze({ inherit: "Kundenvorgabe", always: "immer", never: "nie" });

// Gültige Dreistufe oder null.
function normalizeTicketMode(value) {
  const v = String(value == null ? "" : value).trim().toLowerCase();
  return TICKET_MODES.includes(v) ? v : null;
}

// Alter Wahrheitswert (Schalter „Ticket anlegen") → Dreistufe: an → immer, aus → Kundenvorgabe.
function ticketModeFromLegacy(enabled) {
  return enabled ? "always" : "inherit";
}

// Entsteht ein Ticket? mode: Dreistufe des Checks/Monitors; customerAuto: autoTickets des Kunden
// (true/false) oder null, wenn es keinen Kunden gibt (dann gilt nur „immer").
function decide(mode, customerAuto) {
  const m = normalizeTicketMode(mode) || "inherit";
  if (m === "always") return true;
  if (m === "never") return false;
  return customerAuto === true;
}

function createCustomerAutomation({ app = "", env = process.env, fetchImpl = null, ttlMs = TTL_MS, timeoutMs = TIMEOUT_MS, now = () => Date.now(), log = console } = {}) {
  const cache = new Map();
  const pending = new Map();
  const warned = new Set();
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const baseUrl = () => String(env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, "");
  const secret = () => env.CUSTOMERS_INTERNAL_SECRET || env.CUSTOMERS_CALLER_SECRET || "";
  const configured = () => !!secret();
  const out = (v, source) => ({ autoTickets: v.autoTickets, autoResolve: v.autoResolve, source });

  async function load(id) {
    const res = await serviceFetch("customers", `${baseUrl()}/api/internal/customers/${encodeURIComponent(id)}/automation`, {
      fetch: doFetch,
      legacySecret: secret(),
      iss: app || undefined,
      env,
      timeoutMs,
    });
    if (!res.ok) throw new Error(`customers antwortet mit HTTP ${res.status}`);
    const body = await res.json().catch(() => null);
    if (!body || typeof body.autoTickets !== "boolean" || typeof body.autoResolve !== "boolean") throw new Error("Antwort ohne Schalter");
    return { autoTickets: body.autoTickets, autoResolve: body.autoResolve };
  }

  function remember(id, value) {
    if (cache.size >= MAX_ENTRIES && !cache.has(id)) cache.clear();
    cache.set(id, { ...value, at: now() });
    warned.delete(id);
  }

  async function get(centralId) {
    const id = String(centralId == null ? "" : centralId).trim();
    if (!id || !ID_RE.test(id)) return out(DEFAULTS, "none");
    if (!configured()) return out(DEFAULTS, "unconfigured");
    const hit = cache.get(id);
    if (hit && now() - hit.at < ttlMs) return out(hit, "cache");
    if (!pending.has(id)) {
      const job = load(id)
        .then((value) => {
          remember(id, value);
          return out(value, "fresh");
        })
        .catch((err) => {
          if (!warned.has(id)) {
            warned.add(id);
            if (log && typeof log.warn === "function") log.warn(`${app || "app"}: Automatik-Schalter des Kunden ${id} nicht abrufbar (${err && err.message ? err.message : err}) — ${cache.has(id) ? "letzter bekannter Wert" : "Vorgabe an"}.`);
          }
          const last = cache.get(id);
          return last ? out(last, "stale") : out(DEFAULTS, "default");
        })
        .finally(() => pending.delete(id));
      pending.set(id, job);
    }
    return pending.get(id);
  }

  // Nach einer Änderung in der eigenen Oberfläche (oder in Tests) den Zwischenspeicher leeren.
  function clear(centralId) {
    if (centralId == null) cache.clear();
    else cache.delete(String(centralId).trim());
  }

  return { get, clear, configured };
}

module.exports = {
  createCustomerAutomation, decide, normalizeTicketMode, ticketModeFromLegacy,
  TICKET_MODES, TICKET_MODE_LABELS, DEFAULTS, TTL_MS,
};
