"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

// Watchlist-Eintrag → dauerhafter Monitor in status (Ausbau-Playbook 2026-09-24, Paket F).
// Spricht status intern an (POST /api/internal/monitors/from-lookup, gesichert mit
// CUSTOMERS_INTERNAL_SECRET wie die übrigen App-übergreifenden Routen). status legt nie doppelt
// an: gleiche Art + gleiches Ziel liefert den vorhandenen Monitor.

const DEFAULT_TIMEOUT_MS = 5000;

// Übernahmearten (Tiefe-Paket lookup-go-tiefe, L-1): lookup-Art → Monitor-Art in status.
//   ssl → tls (Zertifikat) · domain → domain (Domain-Ablauf) · blacklist → blacklist (DNSBL)
//   emailsec → emailsec (SPF/DKIM/DMARC) · dns → dnsdrift (DNS-Einträge ändern sich)
// status kennt dieselbe Tabelle (status/server.js, from-lookup) und lehnt Unbekanntes ab.
const TRANSFER_TYPES = {
  ssl: "Zertifikat",
  domain: "Domain-Ablauf",
  blacklist: "Blacklist",
  emailsec: "Mail-Konfiguration",
  dns: "DNS-Änderungen",
};
const MAX_BULK = 50;

function createStatusLink({ baseUrl = "http://status:3000", timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function createMonitor({ host, type, customerCentralId, createTicket = false }) {
    if (!serviceAuth.canCall("status")) return { ok: false, error: "status ist nicht angebunden (Dienst-Schlüssel fehlt)" };
    let res;
    try {
      res = await serviceFetch("status", `${baseUrl}/api/internal/monitors/from-lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host, type, customerCentralId: customerCentralId || null, createTicket: !!createTicket }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, error: "status ist nicht erreichbar" };
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || !data.monitor) {
      return { ok: false, error: (data && data.error) || `status antwortet mit ${res.status}` };
    }
    return { ok: true, monitor: { id: Number(data.monitor.id), name: String(data.monitor.name || "") }, existing: !!data.existing };
  }
  // Stapel nacheinander (status legt je Aufruf an; parallel gäbe es Dubletten-Rennen). Ein Fehler
  // bricht den Stapel nicht ab — jede Zeile bekommt ihr eigenes Ergebnis.
  async function createMany(items) {
    const out = [];
    for (const item of items) {
      const r = await createMonitor(item);
      out.push({ host: item.host, type: item.type, ...r });
    }
    return out;
  }
  // L-9: Zustand der übernommenen Monitore (GET /api/internal/monitors/states, je Aufruf bis 200
  // Kennungen). Liefert { ok: true, states: Map<id, { active, name }> } — eine fehlende Kennung
  // heißt „in status gelöscht“. Bei jedem Fehler { ok: false }: dann ändert lookup NICHTS (ein
  // nicht erreichbares status darf keine Übernahme zurücknehmen).
  async function monitorStates(ids) {
    if (!serviceAuth.canCall("status")) return { ok: false, error: "status ist nicht angebunden" };
    const unique = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const states = new Map();
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      let data = null;
      try {
        const res = await serviceFetch("status", `${baseUrl}/api/internal/monitors/states?ids=${chunk.join(",")}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return { ok: false, error: `status antwortet mit ${res.status}` };
        data = await res.json();
      } catch {
        return { ok: false, error: "status ist nicht erreichbar" };
      }
      if (!data || !Array.isArray(data.items)) return { ok: false, error: "status antwortet unerwartet" };
      for (const m of data.items) states.set(Number(m.id), { active: m.active !== false, name: String(m.name || "") });
    }
    return { ok: true, states };
  }
  return { createMonitor, createMany, monitorStates };
}

module.exports = { createStatusLink, TRANSFER_TYPES, MAX_BULK };
