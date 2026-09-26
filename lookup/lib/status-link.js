"use strict";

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

function createStatusLink({ baseUrl = "http://status:3000", secret, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function createMonitor({ host, type, customerCentralId, createTicket = false }) {
    if (!secret) return { ok: false, error: "status ist nicht angebunden (CUSTOMERS_INTERNAL_SECRET fehlt)" };
    let res;
    try {
      res = await fetch(`${baseUrl}/api/internal/monitors/from-lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Internal-Auth": secret },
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
  return { createMonitor, createMany };
}

module.exports = { createStatusLink, TRANSFER_TYPES, MAX_BULK };
