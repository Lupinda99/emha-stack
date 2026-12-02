"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

// Server-Proxy zu doku: liefert die Geräte eines Kunden für "Aus doku übernehmen" (Paket C,
// docs/plans/2026-09-24-ausbau-playbook.md). Kein Cache wie lib/customers-proxy.js — das ist kein
// Tastendruck-Feld, sondern ein bewusster Klick ("Geräte laden" nach Kundenauswahl), und die Liste
// soll dann immer den aktuellen Stand zeigen statt bis zu 60s alt zu sein.
//
// Derselbe Weg wie beim Kundenstamm-Proxy (Dienst-Token von labels): doku sichert seinen
// Cockpit-Endpunkt (/api/internal/customers/:centralId/devices) per Allowlist, nicht mit einem eigenen Geheimnis
// (siehe doku/server.js, doku/central-customers.js — derselbe Router, der auch die Summary/Users-
// Kacheln beantwortet). labels braucht kein neues Geheimnis in .env.
//
// Verhalten:
//   - ohne Dienst-Schlüssel oder ohne centralId: { devices: [], available: false }
//   - Kunde unbekannt ODER im zentralen Papierkorb (doku antwortet dann 404, central-customers.js
//     findLocalId({activeOnly:true})): { devices: [], available: true, notFound: true } — ein
//     Aufrufer unterscheidet damit "doku nicht erreichbar" von "dieser Kunde hat hier nichts".
//   - Netzfehler/Timeout/anderer HTTP-Fehler/kaputtes JSON: { devices: [], available: false }
//
// Jedes Gerät wird auf eine feste, geprüfte Form gebracht (nur die Felder, die labels braucht) —
// eine spätere Erweiterung von doku antwortet also nie mit unerwarteten zusätzlichen Feldern in
// labels' Etikettenzeilen.

const DEFAULT_TIMEOUT_MS = 5000;

// Kurzadresse aus dem Geräte-Angebot von doku (Paket P11 „scan-seite“): https://go.<domain>/d/<22
// Zeichen>. Alles andere wird verworfen — in den QR-Code kommt nur diese Form, nie ein beliebiger
// Text aus einer Antwort. `qrUrl` ist, was auf das Etikett gedruckt wird: die Kurzadresse, sonst
// (älteres doku ohne scanUrl) die lange Adresse, damit alter Stand und alte Etiketten weitergehen.
const SCAN_URL_RE = /^https?:\/\/[^\s/?#]+\/d\/[A-Za-z0-9_-]{22}$/;

function toDevice(d) {
  const url = typeof d.url === "string" ? d.url : "";
  const scanUrl = typeof d.scanUrl === "string" && SCAN_URL_RE.test(d.scanUrl) ? d.scanUrl : "";
  return {
    id: String(d.id),
    source: d.source === "rack" ? "rack" : "general",
    name: String(d.name || ""),
    kind: d.kind ? String(d.kind) : "",
    location: d.location ? String(d.location) : "",
    ip: d.ip ? String(d.ip) : "",
    serial: d.serial ? String(d.serial) : "",
    url,
    scanUrl,
    qrUrl: scanUrl || url,
  };
}

function createDokuProxy({ baseUrl = "http://doku:3000", timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl, log = console } = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  function warn(msg) {
    if (log && typeof log.warn === "function") log.warn(`doku-proxy: ${msg}`);
  }

  return {
    async devices(centralId) {
      if (!serviceAuth.canCall("doku") || !centralId) return { devices: [], available: false };
      let res;
      try {
        res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/devices`, {
          fetch: doFetch,
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        warn(`Abruf fehlgeschlagen: ${(err && err.message) || err}`);
        return { devices: [], available: false };
      }
      if (res.status === 404) return { devices: [], available: true, notFound: true };
      if (!res.ok) {
        warn(`HTTP ${res.status}`);
        return { devices: [], available: false };
      }
      let data;
      try {
        data = await res.json();
      } catch (err) {
        warn(`Antwort nicht lesbar: ${(err && err.message) || err}`);
        return { devices: [], available: false };
      }
      const rows = Array.isArray(data.devices) ? data.devices : [];
      const devices = rows.filter((d) => d && d.id != null && d.name).map(toDevice);
      return { devices, available: true };
    },
  };
}

// Audit C16 (2026-12-02): die Geräteliste trägt IP-Adressen und Seriennummern, die doku selbst nur
// tool-doku zeigt. labels reicht sie deshalb nur an admins oder Mitglieder von tool-doku weiter.
function mayUseDoku(groups) {
  const list = Array.isArray(groups) ? groups : [];
  return list.includes("admins") || list.includes("tool-doku");
}

module.exports = { createDokuProxy, mayUseDoku };
