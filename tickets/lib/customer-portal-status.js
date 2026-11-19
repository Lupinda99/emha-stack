// Live-Abfrage "hat dieser Kunde das Kundenportal eingeschaltet?" für die Ticketakte (Ausbau,
// Review 2026-09-24 "Zusätzlich"): der Schalter "Im Kundenportal sichtbar" zeigt sich nur, wenn ja.
// Rein für die Anzeige -- der eigentliche Zugriffsschutz prüft weiterhin customers/tickets live bei
// JEDER Portal-Anfrage selbst (lib/portal-internal.js), dieser Wert entscheidet nichts
// Sicherheitsrelevantes. Deshalb: kein Zwischenspeicher in der DB, kurze Zeitüberschreitung, und
// bei jeder Störung still "nein" -- eine Ticketakte darf daran nie scheitern.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");

// Review 2026-09-24, Befund 7: contactLinkFor()/notifyPortalContactOfReply() in server.js brauchen
// zusätzlich zum reinen Ja/Nein den Stichtag (portalEnabledAt) -- ohne ihn ließe sich VISIBLE_SQL
// (siehe lib/portal-internal.js) nicht nachbilden, und ein Portal-Link/eine Hinweismail könnte auf
// ein Ticket zeigen, das der Kontakt im Portal (noch) gar nicht sehen kann. Fail soft: bei jeder
// Störung {enabled:false, enabledAt:null} -- nie werfen, eine Ticketakte/Benachrichtigung darf
// daran nicht scheitern.
async function customerPortalInfo(centralId, { baseUrl, secret, fetchImpl, timeoutMs = 2500 } = {}) {
  if (!centralId || !secret) return { enabled: false, enabledAt: null };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "http://customers:3000").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("customers", `${root}/api/internal/customers/${encodeURIComponent(centralId)}`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { enabled: false, enabledAt: null };
    const data = await res.json().catch(() => null);
    const customer = data && data.customer;
    return { enabled: !!(customer && customer.portalEnabled), enabledAt: (customer && customer.portalEnabledAt) || null };
  } catch {
    return { enabled: false, enabledAt: null };
  } finally {
    clearTimeout(timer);
  }
}

async function customerHasPortal(centralId, opts) {
  return (await customerPortalInfo(centralId, opts)).enabled;
}

module.exports = { customerHasPortal, customerPortalInfo };
