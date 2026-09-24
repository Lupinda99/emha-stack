"use strict";

// Watchlist-Eintrag → dauerhafter Monitor in status (Ausbau-Playbook 2026-09-24, Paket F).
// Spricht status intern an (POST /api/internal/monitors/from-lookup, gesichert mit
// CUSTOMERS_INTERNAL_SECRET wie die übrigen App-übergreifenden Routen). status legt nie doppelt
// an: gleiche Art + gleiches Ziel liefert den vorhandenen Monitor.

const DEFAULT_TIMEOUT_MS = 5000;

function createStatusLink({ baseUrl = "http://status:3000", secret, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function createMonitor({ host, type, customerCentralId }) {
    if (!secret) return { ok: false, error: "status ist nicht angebunden (CUSTOMERS_INTERNAL_SECRET fehlt)" };
    let res;
    try {
      res = await fetch(`${baseUrl}/api/internal/monitors/from-lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Internal-Auth": secret },
        body: JSON.stringify({ host, type, customerCentralId: customerCentralId || null }),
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
  return { createMonitor };
}

module.exports = { createStatusLink };
