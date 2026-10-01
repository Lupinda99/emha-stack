// „Kunde abbauen" (offboarding-routes.js) ↔ Export-Paket der Kundenakte (Paket P13 on-offboarding).
//
// 1. Der Schritt „export" verweist auf das Export-Paket im Kundenstamm (alle Apps, nicht nur doku)
//    und gilt als erledigt, sobald es dort ein Paket gibt, das jünger als 7 Tage ist. Gefragt wird
//    customers GET /api/internal/customers/:central/export-package/latest (Allowlist nur doku,
//    customers-caller stempelt das eigene Geheimnis). Kein Feld in doku nötig (keine Migration).
// 2. Ist die Checkliste vollständig, meldet doku EINMAL `customer.offboarded` an die Ereignisbasis
//    (POST customers /api/internal/events, geprüft mit validateEvent aus lib/stack-events.js).
//    Der Merker ist eine Zeile `abgeschlossen` in customer_offboarding (nicht in DECOMMISSION_STEPS,
//    erscheint also nicht in der Liste); wird ein Schritt wieder geöffnet, fällt der Merker weg.
//    Sobald doku eine eigene Outbox hat (Paket P2), gehört der Versand dorthin.
// Nur Node-Bordmittel (läuft im nackten Testcontainer).
"use strict";
const { validateEvent } = require("./stack-events");

const FRESH_MS = 7 * 24 * 3600 * 1000;
const DONE_MARKER = "abgeschlossen";
const TIMEOUT_MS = 3000;

function config(env = process.env) {
  return {
    baseUrl: String(env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, ""),
    secret: env.CUSTOMERS_INTERNAL_SECRET || "",
  };
}

async function latestExportPackage(centralId, { fetchImpl = globalThis.fetch, env = process.env, timeoutMs = TIMEOUT_MS, now = Date.now() } = {}) {
  const { baseUrl, secret } = config(env);
  if (!centralId) return { available: false, reason: "nicht mit dem Kundenstamm verknüpft" };
  if (!secret || !fetchImpl) return { available: false, reason: "Kundenstamm nicht angebunden" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl}/api/internal/customers/${encodeURIComponent(centralId)}/export-package/latest`, {
      headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return { available: false, reason: `Kundenstamm antwortet mit ${res.status}` };
    const data = await res.json().catch(() => null);
    const latest = data && data.latest;
    if (!latest || !Number.isFinite(Number(latest.createdAt))) return { available: true, latest: null, fresh: false };
    const createdAt = Number(latest.createdAt);
    return { available: true, latest: { createdAt, downloadable: !!latest.available }, fresh: now - createdAt < FRESH_MS };
  } catch {
    return { available: false, reason: "Kundenstamm nicht erreichbar" };
  } finally {
    clearTimeout(timer);
  }
}

// Der Schritt „export" mit dem Paket-Zustand: ein frisches Paket hakt ihn ab (auto), ein von Hand
// abgehakter bleibt, wie er ist. `link` baut die Oberfläche mit window.stack.url("customers").
function withExportPackage(step, pkg, centralId) {
  const link = centralId ? { app: "customers", path: `/#/kunden/${encodeURIComponent(centralId)}/export` } : null;
  const out = { ...step, package: pkg, link };
  if (!step.done_at && pkg && pkg.fresh) {
    out.done_at = new Date(pkg.latest.createdAt).toISOString();
    out.done_by = "Export-Paket";
    out.auto = true;
  }
  return out;
}

function allDone(steps) {
  return steps.length > 0 && steps.every((s) => s.done_at);
}

function offboardedEvent({ centralId, name, actor, steps }) {
  return {
    type: "customer.offboarded",
    customer_id: centralId,
    actor: { kind: actor ? "user" : "system", name: actor || null },
    subject: { type: "customer", id: centralId, label: name },
    data: { steps: steps.map((s) => s.key), exportPackage: steps.some((s) => s.key === "export" && s.auto) },
  };
}

// Best effort: ein nicht zugestelltes Ereignis darf den Abbau nie aufhalten.
async function sendEvent(event, { fetchImpl = globalThis.fetch, env = process.env, timeoutMs = TIMEOUT_MS, log = console } = {}) {
  const v = validateEvent(event);
  if (v.error) {
    if (log && log.warn) log.warn(`doku: Ereignis ${event && event.type} verworfen — ${v.error}`);
    return { ok: false, error: v.error };
  }
  const { baseUrl, secret } = config(env);
  if (!secret || !fetchImpl) return { ok: false, error: "Kundenstamm nicht angebunden" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl}/api/internal/events`, {
      method: "POST",
      headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ events: [v.value] }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    return { ok: true, eventId: v.value.event_id };
  } catch (err) {
    if (log && log.warn) log.warn(`doku: Ereignis ${event.type} nicht zugestellt: ${err && err.message}`);
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { FRESH_MS, DONE_MARKER, latestExportPackage, withExportPackage, allDone, offboardedEvent, sendEvent };
