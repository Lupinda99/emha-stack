// Client für die engen Verwaltungs-Endpunkte im Kundenportal (App `portal`), Kundenportal
// Schritt 4: "Einladung senden", "Sitzungen beenden", Portal-Aktivität/CSV, DSGVO-Purge.
//
// Review 2026-09-24, Befund 6: EIGENES Geheimnis PORTAL_ADMIN_SECRET, NICHT PORTAL_API_SECRET --
// das öffnet in portal auch die lesenden Endpunkte, die customers/tickets für jede Portal-Anfrage
// aufrufen. Ein kompromittiertes customers soll für "Sitzungen beenden"/DSGVO-Purge nicht auch
// noch das breitere Geheimnis mitbekommen.
//
// Grundsatz wie die übrigen internen Clients im Stack: NIE werfen. Ein nicht erreichbares Portal
// ergibt {ok:false, reason}, der Aufrufer entscheidet über die Fehlermeldung.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
function config() {
  return {
    secret: process.env.PORTAL_ADMIN_SECRET || "",
    baseUrl: String(process.env.PORTAL_URL || "http://portal:3000").replace(/\/+$/, ""),
  };
}

async function call(method, path, { timeoutMs = 5000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("portal", `${baseUrl}${path}`, {
      method,
      legacySecret: secret,
      headers: { Accept: "application/json" },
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

// {ok:true, data:{link}} -- ein frischer Magic-Link-Token für diesen Kontakt (mintet ihn im Portal,
// entwertet vorherige offene Token desselben Kontakts). customers verschickt den Link selbst über
// settings' engen Mailversand-Pfad (das Portal sieht dabei nie die Klartext-Adresse).
function inviteLink(contactCentralId) {
  return call("POST", `/api/internal/contacts/${encodeURIComponent(contactCentralId)}/invite-link`);
}

// Alle Sitzungen und offenen Anmelde-Token dieses Kontakts sofort löschen ("Sitzungen beenden").
function revoke(contactCentralId) {
  return call("POST", `/api/internal/contacts/${encodeURIComponent(contactCentralId)}/revoke`);
}

// {ok:true, data:{lastLoginAt, events:[{ts, kind, label}]}} für die Anzeige "zuletzt angemeldet"
// und die CSV-Auskunft in der Kundenakte.
function activity(contactCentralId) {
  return call("GET", `/api/internal/contacts/${encodeURIComponent(contactCentralId)}/activity`);
}

// DSGVO: Sitzungen/Token löschen, Prüfprotokoll pseudonymisieren -- beim endgültigen Löschen eines
// Kontakts (server.js deleteContact()).
function purge(contactCentralId) {
  return call("POST", `/api/internal/contacts/${encodeURIComponent(contactCentralId)}/purge`);
}

module.exports = { inviteLink, revoke, activity, purge };
