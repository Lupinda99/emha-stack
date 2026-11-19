// Client für share (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 3): welche Freigaben
// sind mit einem Ticket verknüpft ("Freigaben zu diesem Ticket", Karte "Hilfen" der Ticketakte).
//
// Wie lib/doku-devices.js/lib/runbooks-client.js: braucht CUSTOMERS_INTERNAL_SECRET (kein neues
// Geheimnis — share kennt dasselbe Secret über dessen neuen /api/internal/customers/:centralId/
// summary). Alles, was schiefgehen kann (kein Secret, share nicht erreichbar, Zeitüberschreitung,
// 404/500), endet in { available: false, shares: [] } — nie in einem Fehler, der die Ticketansicht
// sprengt.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const DEFAULT_BASE_URL = "http://share:3000";
const DEFAULT_TIMEOUT_MS = 3000;

function cleanShare(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    id: raw.id != null ? String(raw.id) : null,
    title: typeof raw.title === "string" ? raw.title.slice(0, 300) : "",
    kind: raw.kind === "request" ? "request" : "send",
    status: typeof raw.status === "string" ? raw.status.slice(0, 40) : "",
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : null,
    url: typeof raw.url === "string" ? raw.url.slice(0, 500) : null,
  };
}

async function sharesForTicket(number, overrides = {}) {
  const num = String(number || "").trim();
  const baseUrl = overrides.baseUrl || process.env.SHARE_URL || DEFAULT_BASE_URL;
  const secret = overrides.secret || process.env.CUSTOMERS_INTERNAL_SECRET || "";
  const timeoutMs = overrides.timeoutMs || DEFAULT_TIMEOUT_MS;
  const doFetch = overrides.fetchImpl || ((...args) => globalThis.fetch(...args));
  if (!secret || !num) return { available: false, shares: [] };
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("share", `${root}/api/internal/tickets/${encodeURIComponent(num)}/shares`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { available: false, shares: [] };
    const data = await res.json().catch(() => null);
    const list = Array.isArray(data && data.shares) ? data.shares : [];
    return { available: true, shares: list.map(cleanShare).filter(Boolean) };
  } catch {
    return { available: false, shares: [] };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { sharesForTicket, DEFAULT_BASE_URL };
