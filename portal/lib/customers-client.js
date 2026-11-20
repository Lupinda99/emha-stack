// Client für die internen Portal-Endpunkte in customers (Spec §1.2). Eigenes Dienst-Token
// (Absender portal, Allowlist je Route in customers/lib/portal-internal.js bzw. caller-auth.js) -- das Portal
// bekommt bewusst keinen Zugang zur übrigen internen API (§1.1: ein kompromittiertes Portal soll nie den
// ganzen Kundenstamm lesen können).
//
// Grundsatz wie bei stack-mail.js: NIE werfen. Ein nicht erreichbarer Kundenstamm ergibt
// {ok:false}, der Aufrufer entscheidet, ob das ein 503 (Live-Check, fail closed) oder ein "keine
// Kandidaten" (Login) ist.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

function config() {
  return {
    baseUrl: String(process.env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, ""),
  };
}

async function call(method, path, { body, timeoutMs = 4000, headers = {} } = {}) {
  const { baseUrl } = config();
  if (!serviceAuth.canCall("customers")) return { ok: false, reason: "kein-secret" };
  try {
    const init = { method, headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(timeoutMs) };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await serviceFetch("customers", `${baseUrl}${path}`, init);
    if (res.status === 404) return { ok: false, reason: "nicht-gefunden", status: 404 };
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, status: res.status, data: await res.json().catch(() => null) };
    const data = await res.json().catch(() => null);
    return { ok: true, data: data || {} };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

// POST /api/internal/portal/login-candidates {email} → [{contactId, customerId, customerName}]
// Liefert IMMER ein Array (nie null) -- ein nicht erreichbarer Kundenstamm ergibt eine leere
// Liste, damit der Login-Fluss trotzdem mit der immer-gleichen 202-Antwort weiterläuft.
async function loginCandidates(email) {
  const r = await call("POST", "/api/internal/portal/login-candidates", { body: { email } });
  if (!r.ok || !Array.isArray(r.data.candidates)) return [];
  return r.data.candidates;
}

// GET /api/internal/portal/contacts/:id → Live-Check (Spec §2.4). {ok:true, contact} oder
// {ok:false, reason}. reason "nicht-gefunden" heißt "kein gültiger Zugang mehr" (404 vom
// Kundenstamm); jeder andere reason heißt "Kundenstamm nicht erreichbar" -- der Aufrufer MUSS das
// unterscheiden (503 statt 401), sonst würde eine Netzwerkstörung wie eine Sperre wirken oder,
// schlimmer, ein "durchwinken" nahelegen.
async function liveContact(contactId) {
  const r = await call("GET", `/api/internal/portal/contacts/${encodeURIComponent(contactId)}`);
  if (!r.ok) return r;
  return { ok: true, contact: r.data };
}

// GET /api/internal/portal/customers/:id/logo -- rohe Bilddaten für die eigene Sitzung, NIE für
// eine vom Client gelieferte Kennung (server.js übergibt ausschließlich die Kundenkennung der
// eigenen Sitzung, nie einen Pfad-Parameter -- sonst ließe sich das Logo jedes Kunden erraten).
async function customerLogo(customerId) {
  const { baseUrl } = config();
  if (!serviceAuth.canCall("customers")) return { ok: false };
  try {
    const res = await serviceFetch("customers", `${baseUrl}/api/internal/portal/customers/${encodeURIComponent(customerId)}/logo`, {
      headers: {},
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ok: false };
    return { ok: true, contentType: res.headers.get("content-type") || "application/octet-stream", buffer: Buffer.from(await res.arrayBuffer()) };
  } catch {
    return { ok: false };
  }
}

// PATCH /api/internal/portal/contacts/:id/profile („Mein Profil“, Tiefe-Runde portal-inhalte) --
// der einzige schreibende Portalweg in customers. Der signierte Kontext geht mit; customers prüft
// selbst, dass er genau zu diesem Kontakt gehört, und nimmt nur Name/Telefon/Mobil/Benachrichtigungen.
function updateProfile(contactId, context, body) {
  return call("PATCH", `/api/internal/portal/contacts/${encodeURIComponent(contactId)}/profile`, { body, headers: { "X-Portal-Context": context || "" } });
}

// Ereignis-Rückgrat (2026-10-01): portal.login/portal.request an den eigenen Pfad des Portals
// (customers nimmt dort nur portal.*-Typen an). Rückgabe in der Form, die lib/stack-events.js als
// `transport` erwartet: { ok, status, body }.
async function postEvents(payload) {
  const r = await call("POST", "/api/internal/portal/events", { body: payload, timeoutMs: 4000 });
  return { ok: !!r.ok, status: r.ok ? 200 : r.status || 0, body: r.ok ? r.data : null, error: r.ok ? null : r.reason || null };
}

module.exports = { updateProfile, loginCandidates, liveContact, customerLogo, postEvents };
