// Client für die Inhalte, die andere Apps fürs Kundenportal freigeben (Tiefe-Runde portal-inhalte):
// Anleitungen/Handbuch (know), Notfallkarte/-handbuch (emergency), Wartungsnachweise (runbooks),
// Monatsberichte (tickets). Dasselbe Muster wie lib/tickets-client.js: Geheimnis PORTAL_API_SECRET
// plus der von customers signierte Kontext (X-Portal-Context), unverändert durchgereicht. Jede
// Ziel-App prüft den Kontext selbst und filtert in SQL -- das Portal entscheidet hier NICHTS über
// Sichtbarkeit, es reicht nur durch.
//
// Grundsatz: nie werfen. {ok:false, status?} bei jedem Fehler, der Aufrufer macht daraus 404/503.
"use strict";

const { serviceFetch } = require("./service-auth");
const TARGETS = {
  know: () => process.env.KNOW_URL || "http://know:3000",
  emergency: () => process.env.EMERGENCY_URL || "http://emergency:3000",
  runbooks: () => process.env.RUNBOOKS_URL || "http://runbooks:3000",
  tickets: () => process.env.TICKETS_URL || "http://tickets:3000",
};

function urlFor(target, path) {
  const base = String((TARGETS[target] || (() => ""))()).replace(/\/+$/, "");
  return `${base}/api/internal/portal${path}`;
}

// Dienst-Token für die Ziel-App setzt serviceFetch (Paket service-auth); PORTAL_API_SECRET reist im
// Übergang als altes Geheimnis mit.
function headers(ctx, extra = {}) {
  return { "X-Portal-Context": ctx.context || "", ...extra };
}
const legacySecret = () => process.env.PORTAL_API_SECRET || "";

async function getJson(target, ctx, path, { timeoutMs = 5000 } = {}) {
  if (!process.env.PORTAL_API_SECRET || !TARGETS[target]) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch(target, urlFor(target, path), { legacySecret: legacySecret(), headers: headers(ctx, { Accept: "application/json" }), signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) return { ok: false, status: 404 };
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json().catch(() => null);
    return data ? { ok: true, data } : { ok: false, status: 502 };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

// Rohe Antwort für Downloads (PDF, Anhang) -- der Aufrufer streamt sie an den Browser weiter.
async function stream(target, ctx, path, { timeoutMs = 20000 } = {}) {
  if (!process.env.PORTAL_API_SECRET || !TARGETS[target]) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch(target, urlFor(target, path), { legacySecret: legacySecret(), headers: headers(ctx), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, response: res };
  } catch {
    return { ok: false, reason: "nicht-erreichbar" };
  }
}

module.exports = { getJson, stream, TARGETS };
