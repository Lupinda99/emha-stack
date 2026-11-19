// Client für den engen Endpunkt in `settings`, der Kundenportal-Kontakte über eine neue
// Techniker-Antwort informiert (Kundenportal Schritt 3, Spec: "Mail-Benachrichtigungen an den
// Kontakt bei Techniker-Antwort ohne Inhalt"). Nach dem Muster von settings' bestehendem
// POST /api/internal/portal/login-mail: der Rumpf trägt NUR {to, link}, settings baut Betreff und
// Text selbst aus festem Text (settings/lib/portal-reply-mail.js) -- tickets kann darüber also nie
// einen eigenen Betreff/Text an eine beliebige Adresse schicken lassen.
//
// Auth: PORTAL_NOTIFY_SECRET (Review 2026-09-24, Befund 6) -- EIGENES Geheimnis, NICHT
// PORTAL_API_SECRET: das kennt auch das Portal selbst (für seine eigenen Aufrufe an customers/
// tickets/settings' login-mail) -- mit PORTAL_API_SECRET könnte ein kompromittiertes Portal diesen
// Pfad also selbst erreichen und Benachrichtigungsmails an beliebige hinterlegte Adressen auslösen.
// PORTAL_NOTIFY_SECRET kennen NUR tickets und settings.
//
// Grundsatz wie die übrigen internen Clients (customers-client.js im Portal, stack-mail.js hier):
// NIE werfen. Ein Fehler ergibt {ok:false, reason} mit einer groben Klasse -- nie der rohe Text der
// Gegenstelle (der könnte von einem SMTP-Server/einer Bounce-Nachricht stammen).
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");

function config() {
  return {
    secret: process.env.PORTAL_NOTIFY_SECRET || "",
    baseUrl: String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, ""),
  };
}

function reasonFor(status) {
  if (status === 400) return "ungueltig";
  if (status === 429) return "zu-viele-anfragen";
  if (status >= 500 || status === undefined) return "dienst-fehler";
  return `http-${status}`;
}

async function sendReplyNotify({ to, link }, { timeoutMs = 8000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("settings", `${baseUrl}/api/internal/portal/reply-notify`, {
      legacySecret: secret,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ to, link }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, status: res.status, reason: reasonFor(res.status) };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

// P16 csat: Zufriedenheitsabfrage nach dem Schließen. Gleicher enger Pfad und dasselbe Geheimnis wie
// oben; der Rumpf trägt NUR {to, link, number, subject} -- Text und Betreff der Mail baut settings
// (lib/portal-csat-mail.js), vom Ticket stehen darin Nummer und Betreff, sonst nichts. Antwort von
// settings kann { ok: true, skipped: "abgeschaltet" } sein (Admin hat die Mail global abgeschaltet).
async function sendCsatRequest({ to, link, number, subject }, { timeoutMs = 8000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("settings", `${baseUrl}/api/internal/portal/csat-request`, {
      legacySecret: secret,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ to, link, number, subject }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 200 && res.status < 300) {
      const data = await res.json().catch(() => ({}));
      return data && data.skipped ? { ok: true, skipped: true } : { ok: true };
    }
    return { ok: false, status: res.status, reason: reasonFor(res.status) };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

module.exports = { sendReplyNotify, sendCsatRequest };
