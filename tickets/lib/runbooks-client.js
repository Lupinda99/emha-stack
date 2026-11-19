// Client für runbooks (Paket J, Ausbau-Runde 2026-09-24): Vorschlag "Runbook R starten" bei
// passender Ticket-Kategorie, den Durchlauf tatsächlich anlegen (nur auf Klick, nie von selbst),
// und die mit einem Ticket verknüpften Durchläufe samt Fortschritt anzeigen.
//
// Wie lib/doku-devices.js: braucht CUSTOMERS_INTERNAL_SECRET (kein neues Geheimnis — runbooks kennt
// dasselbe Secret, siehe dessen /api/internal/customers/:centralId/summary). Alles, was schiefgehen
// kann (kein Secret, runbooks nicht erreichbar, Zeitüberschreitung), endet in { available: false,
// reason } — nie in einem Fehler, der eine Ticketansicht sprengt.
const { serviceFetch } = require("@emha/stack-core/service-auth");
const DEFAULT_BASE_URL = "http://runbooks:3000";
const DEFAULT_TIMEOUT_MS = 4000;

function config(overrides) {
  return {
    baseUrl: (overrides && overrides.baseUrl) || process.env.RUNBOOKS_URL || DEFAULT_BASE_URL,
    secret: (overrides && overrides.secret) || process.env.CUSTOMERS_INTERNAL_SECRET || "",
    timeoutMs: (overrides && overrides.timeoutMs) || DEFAULT_TIMEOUT_MS,
    fetchImpl: (overrides && overrides.fetchImpl) || ((...args) => globalThis.fetch(...args)),
  };
}

async function doCall(path, { method = "GET", body, ...overrides } = {}) {
  const { baseUrl, secret, timeoutMs, fetchImpl } = config(overrides);
  if (!secret) return { available: false, reason: "kein-secret" };
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("runbooks", `${root}${path}`, {
      fetch: fetchImpl,
      iss: "tickets",
      legacySecret: secret,
      method,
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (res.status === 404) return { available: false, reason: "nicht-gefunden" };
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      return { available: false, reason: (data && data.error) || `http-${res.status}` };
    }
    const data = await res.json().catch(() => null);
    return { available: true, data: data || {} };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "fehler" };
  } finally {
    clearTimeout(timer);
  }
}

// GET /api/internal/rules?category=<K> → welche Vorlage(n) runbooks für diese Kategorie vorschlägt.
async function fetchSuggestion(category, overrides) {
  const text = String(category || "").trim();
  if (!text) return { available: true, templates: [] };
  const r = await doCall(`/api/internal/rules?category=${encodeURIComponent(text)}`, overrides);
  if (!r.available) return r;
  const templates = Array.isArray(r.data.templates) ? r.data.templates : [];
  return { available: true, templates: templates.map((t) => ({ templateId: t.templateId, templateName: t.templateName })) };
}

// POST /api/internal/runs — legt den Durchlauf an. Nur auf Klick (server.js ruft dies ausschließlich
// aus der Route, die der Klick "Runbook starten" auslöst).
// ticket: { id, number, title, url, assignee?, dueAt?, device? } — runbooks übernimmt Zuständigen,
// Frist und Gerät (Tiefe-Runde runbooks-tiefe, R3); ticketStatusOnComplete: "" | "geloest" | "geschlossen".
async function startRun({ templateId, customerCentralId, ticket, requestedBy, ticketStatusOnComplete = "" }, overrides) {
  const r = await doCall("/api/internal/runs", { method: "POST", body: { templateId, customerCentralId, ticket, requestedBy, ticketStatusOnComplete }, ...overrides });
  if (!r.available) return r;
  return { available: true, runId: r.data.runId, url: r.data.url, title: r.data.title, status: r.data.status, progress: r.data.progress };
}

// GET /api/internal/tickets/:ticketId/runs — Durchläufe, die mit diesem Ticket verknüpft sind.
async function fetchLinkedRuns(ticketId, overrides) {
  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0) return { available: true, runs: [] };
  const r = await doCall(`/api/internal/tickets/${id}/runs`, overrides);
  if (!r.available) return r;
  const runs = Array.isArray(r.data.runs) ? r.data.runs : [];
  return { available: true, runs };
}

module.exports = { fetchSuggestion, startRun, fetchLinkedRuns, DEFAULT_BASE_URL };
