// Client für den einen engen Endpunkt, den customers in `settings` benutzen darf (Kundenportal
// Schritt 4, "Einladung senden"): POST /api/internal/portal/invite-mail — Rumpf NUR {to, link}.
// Betreff und Text baut settings selbst (settings/lib/portal-invite-mail.js); customers kann
// darüber nie einen eigenen Betreff/Text unterschieben.
//
// Review 2026-09-24, Befund 6: Auth EIGENES Geheimnis PORTAL_INVITE_SECRET -- NICHT mehr
// CUSTOMERS_INTERNAL_SECRET (das kennen mehrere Apps fürs Firmenlogo bei settings, unnötig breit
// für einen Mailversand-Pfad) und NICHT SETTINGS_INTERNAL_SECRET (das öffnet den ganzen
// Mailversand/die ganze Benachrichtigung).
//
// Grundsatz wie die übrigen internen Clients: NIE werfen.
"use strict";

function config() {
  return {
    secret: process.env.PORTAL_INVITE_SECRET || "",
    baseUrl: String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, ""),
  };
}

function reasonFor(status) {
  if (status === 400) return "ungueltig";
  if (status === 429) return "zu-viele-anfragen";
  if (status >= 500 || status === undefined) return "dienst-fehler";
  return `http-${status}`;
}

async function sendInviteMail({ to, link }, { timeoutMs = 8000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await fetch(`${baseUrl}/api/internal/portal/invite-mail`, {
      method: "POST",
      headers: { "X-Internal-Auth": secret, "Content-Type": "application/json", Accept: "application/json" },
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

module.exports = { sendInviteMail };
