// Kundenstamm-Einstellungen (Nummernkreis, Papierkorb-Frist, Tags) für den Reiter „Werkzeuge".
//
// settings spricht customers ausschließlich über dessen interne API im Docker-Netz an
// (http://customers:3000/api/internal/{settings,tags}, Dienst-Token; im Übergang altes Geheimnis =
// CUSTOMERS_INTERNAL_SECRET — dasselbe Geheimnis, mit dem schon tickets, doku, status … den
// Kundenstamm abgleichen). Die Admin-Prüfung macht settings VORHER selbst (requireAdmin, frische
// Authentik-Auskunft); customers vertraut dem Aufrufer und schreibt X-Actor als Akteur ins
// Änderungsprotokoll. Caddy beantwortet /api/internal/* von außen mit 404.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
const TIMEOUT_MS = 5000;

// HTTP-Header sind Latin-1; customers dekodiert sie mit headerUtf8() zurück (Bauregel 11).
function latin1(value) {
  return Buffer.from(String(value || ""), "utf8").toString("latin1");
}

// Liefert { status, data }. Nicht eingerichtet → 503, nicht erreichbar → 502; Fehlertexte von
// customers (400/404/409: deutsche Validierungsmeldungen) werden durchgereicht, 5xx nie.
function createCustomersClient({ baseUrl, secret, fetch: fetchImpl, timeoutMs = TIMEOUT_MS } = {}) {
  const f = fetchImpl || ((...a) => globalThis.fetch(...a));
  const urlOf = () => (baseUrl !== undefined ? baseUrl : process.env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, "");
  const secretOf = () => (secret !== undefined ? secret : process.env.CUSTOMERS_INTERNAL_SECRET || "");

  async function request(method, path, { actor = "", body } = {}) {
    const key = secretOf();
    if (!key) return { status: 503, data: { error: "Kundenstamm nicht angebunden (CUSTOMERS_INTERNAL_SECRET fehlt bei settings)." } };
    const headers = { accept: "application/json" };
    if (actor) headers["x-actor"] = latin1(actor);
    if (body !== undefined) headers["content-type"] = "application/json";
    let res;
    try {
      res = await serviceFetch("customers", `${urlOf()}/api/internal${path}`, {
        fetch: f,
        iss: "settings",
        legacySecret: key,
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { status: 502, data: { error: "Kundenstamm nicht erreichbar." } };
    }
    const data = await res.json().catch(() => ({}));
    if (res.status >= 500 || res.status === 401 || res.status === 403) {
      // 401/403 heißt hier: Geheimnis passt nicht bzw. settings steht nicht in der Allowlist des
      // Kundenstamms (customers/lib/caller-auth.js) — ein Einrichtungsfehler, kein Rechteproblem des Nutzers.
      const error = res.status === 401 ? "Kundenstamm lehnt settings ab (CUSTOMERS_SECRET_SETTINGS bzw. CUSTOMERS_INTERNAL_SECRET verschieden)."
        : res.status === 403 ? "Kundenstamm lässt settings für diesen Endpunkt nicht zu (Allowlist)." : "Kundenstamm meldet einen Fehler.";
      return { status: 502, data: { error } };
    }
    return { status: res.status, data: data && typeof data === "object" ? data : {} };
  }

  return {
    // Kundenliste für die Auswahl „Microsoft 365 verbinden" (voller Abzug inkl. Tombstones; der
    // Aufrufer blendet gelöschte und zusammengeführte Kunden aus) und ein einzelner Kunde.
    list: () => request("GET", "/customers?since=0"),
    get: (id) => request("GET", `/customers/${encodeURIComponent(id)}`),
    settings: () => request("GET", "/settings"),
    saveSettings: (body, actor) => request("PUT", "/settings", { body, actor }),
    tags: () => request("GET", "/tags"),
    createTag: (body, actor) => request("POST", "/tags", { body, actor }),
    updateTag: (name, body, actor) => request("PUT", `/tags/${encodeURIComponent(name)}`, { body, actor }),
    deleteTag: (name, actor) => request("DELETE", `/tags/${encodeURIComponent(name)}`, { actor }),
    // Zusatzfelder (Paket „customers-felder"): Definitionen des Kundenstamms — Bezeichnung, Typ,
    // Pflicht, Reihenfolge. Werte je Kunde bleiben allein in customers (Kundenakte).
    fields: () => request("GET", "/fields"),
    createField: (body, actor) => request("POST", "/fields", { body, actor }),
    updateField: (id, body, actor) => request("PUT", `/fields/${encodeURIComponent(id)}`, { body, actor }),
    deleteField: (id, actor) => request("DELETE", `/fields/${encodeURIComponent(id)}`, { actor }),
    // Posteingang der Glocke (Kanal „In-App", lib/notify.js inboxPayload): Empfänger sind schon
    // aufgelöst und gefiltert, customers prüft nur noch Form und Herkunft.
    pushInbox: (body) => request("POST", "/inbox", { body }),
    // Ereignis-Rückgrat (2026-10-01): Karte „Ereignisse" im Reiter Protokoll — Zustand je App
    // (customers fragt die Apps bzw. kennt ihre letzte Meldung) und „Erneut zustellen".
    eventsOverview: () => request("GET", "/events/overview"),
    eventsRetry: (app, actor) => request("POST", "/events/outbox-retry", { body: { app }, actor }),
  };
}

module.exports = { createCustomersClient };
