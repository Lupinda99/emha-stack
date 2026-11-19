"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
// Client für tickets' GET /api/internal/tickets/by-know-entry/:id ("Verwendet in Tickets" in der
// Artikelansicht, Ausbau-Runde 2026-09-24 "Rückverweise") -- dasselbe Muster wie
// lib/customersProxy.js/lib/customersInternal.js: 3 s Zeitlimit, und jeder Fehlschlag (kein
// Secret, tickets nicht erreichbar, Zeitüberschreitung, 404/500) endet in
// { available: false, tickets: [] }, nie in einer Ausnahme -- der Abschnitt "Verwendet in
// Tickets" blendet sich dann einfach aus, statt die Detailansicht zu blockieren.
//
// Auth: dasselbe CUSTOMERS_INTERNAL_SECRET, das know schon für den Kundenstamm-Abgleich kennt --
// tickets prüft seine Console-Fan-out-Routen (unter denen dieser Endpunkt liegt) ausschließlich
// dagegen, kein neues Geheimnis nötig.
const DEFAULT_BASE_URL = "http://tickets:3000";
const DEFAULT_TIMEOUT_MS = 3000;

function cleanTicket(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    id: raw.id != null ? Number(raw.id) : null,
    number: raw.number != null ? String(raw.number).slice(0, 20) : "",
    label: typeof raw.label === "string" ? raw.label.slice(0, 30) : "",
    title: typeof raw.title === "string" ? raw.title.slice(0, 300) : "",
    status: typeof raw.status === "string" ? raw.status.slice(0, 40) : "",
    statusWord: typeof raw.statusWord === "string" ? raw.statusWord.slice(0, 60) : "",
    url: typeof raw.url === "string" ? raw.url.slice(0, 500) : null,
  };
}

async function ticketsForEntry(entryId, { baseUrl = DEFAULT_BASE_URL, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const id = Number(entryId);
  if (!serviceAuth.canCall("tickets") || !Number.isInteger(id) || id <= 0) return { available: false, tickets: [] };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("tickets", `${root}/api/internal/tickets/by-know-entry/${id}`, {
      fetch: doFetch,
      iss: "know",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { available: false, tickets: [] };
    const data = await res.json().catch(() => null);
    const list = Array.isArray(data && data.tickets) ? data.tickets : [];
    return { available: true, tickets: list.map(cleanTicket).filter(Boolean) };
  } catch {
    return { available: false, tickets: [] };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { ticketsForEntry, DEFAULT_BASE_URL };
