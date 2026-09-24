// Live-Abfrage "hat dieser Kunde das Kundenportal eingeschaltet?" für die Ticketakte (Ausbau,
// Review 2026-09-24 "Zusätzlich"): der Schalter "Im Kundenportal sichtbar" zeigt sich nur, wenn ja.
// Rein für die Anzeige -- der eigentliche Zugriffsschutz prüft weiterhin customers/tickets live bei
// JEDER Portal-Anfrage selbst (lib/portal-internal.js), dieser Wert entscheidet nichts
// Sicherheitsrelevantes. Deshalb: kein Zwischenspeicher in der DB, kurze Zeitüberschreitung, und
// bei jeder Störung still "nein" -- eine Ticketakte darf daran nie scheitern.
"use strict";

async function customerHasPortal(centralId, { baseUrl, secret, fetchImpl, timeoutMs = 2500 } = {}) {
  if (!centralId || !secret) return false;
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "http://customers:3000").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(`${root}/api/internal/customers/${encodeURIComponent(centralId)}`, {
      headers: { "X-Internal-Auth": secret, "X-Origin-App": "tickets", accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return !!(data && data.customer && data.customer.portalEnabled);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { customerHasPortal };
