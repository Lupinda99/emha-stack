// Client für die internen, nur lesenden Portal-Endpunkte in tickets (Spec §1.2). Identität geht als
// EIN HMAC-signierter Kontext-Header (X-Portal-Context, Review 2026-09-24 Befund 2) -- nicht mehr
// als Klartext-Header, die das Portal selbst hätte setzen können. Der Token kommt von customers'
// Live-Check (lib/customers-client.js liveContact(), Feld `context`) und wird hier UNVERÄNDERT
// durchgereicht; tickets verifiziert ihn selbst (PORTAL_CONTEXT_SECRET, das Portal nicht kennt) und
// filtert selbst in SQL auf den darin enthaltenen Kunden/Kontakt.
"use strict";

function config() {
  return {
    secret: process.env.PORTAL_API_SECRET || "",
    baseUrl: String(process.env.TICKETS_URL || "http://tickets:3000").replace(/\/+$/, ""),
  };
}

function ctxHeaders(ctx) {
  return { "X-Portal-Context": ctx.context };
}

async function call(ctx, method, path, { timeoutMs = 5000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "X-Internal-Auth": secret, Accept: "application/json", ...ctxHeaders(ctx) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) return { ok: false, reason: "nicht-gefunden", status: 404 };
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, status: res.status };
    const data = await res.json().catch(() => null);
    return { ok: true, data: data || {} };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

function ticketsList(ctx, { state, page, number } = {}) {
  const qs = new URLSearchParams();
  qs.set("state", state === "erledigt" ? "erledigt" : "offen");
  if (page) qs.set("page", String(page));
  if (number) qs.set("number", String(number));
  return call(ctx, "GET", `/api/internal/portal/tickets?${qs.toString()}`);
}

function ticketDetail(ctx, ref) {
  return call(ctx, "GET", `/api/internal/portal/tickets/${encodeURIComponent(ref)}`);
}

// Streamt den Anhang direkt weiter (kein res.json()) -- der Aufrufer bekommt die rohe Response,
// um sie 1:1 an den Browser durchzureichen (Content-Disposition/Content-Type kommen aus tickets).
async function attachmentStream(ctx, ref, { timeoutMs = 15000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await fetch(`${baseUrl}/api/internal/portal/attachments/${encodeURIComponent(ref)}`, {
      headers: { "X-Internal-Auth": secret, ...ctxHeaders(ctx) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, response: res };
  } catch {
    return { ok: false, reason: "nicht-erreichbar" };
  }
}

module.exports = { ticketsList, ticketDetail, attachmentStream };
