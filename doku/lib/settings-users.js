// Wer in Authentik existiert und aktiv ist — über settings GET /api/internal/users (Paket
// rmm-p1-offboarding). Für den Aufräumlauf der MeshCentral-Konten und die Offboarding-Ansicht.
// Grundsatz: nie werfen. null = unbekannt (settings nicht erreichbar oder nicht eingerichtet) —
// dann löscht der Aufräumlauf NICHTS wegen Authentik, lieber zu spät als ein aktives Konto zu früh.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

async function fetchUsers({ fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  if (!serviceAuth.canCall("settings") || !fetchImpl) return null;
  const base = (process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, "");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await serviceFetch("settings", `${base}/api/internal/users`, {
      fetch: fetchImpl,
      iss: "doku",
      headers: { accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.users)) return null;
    return data.users
      .filter((u) => u && typeof u.username === "string")
      // superuser: Merkmal aus Authentik (settings), für den Kundenkreis im Hintergrund (lib/owner-scope.js).
      .map((u) => ({ uid: String(u.uid || ""), username: u.username, name: String(u.name || ""), email: String(u.email || ""), active: Boolean(u.active), superuser: u.superuser === true }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchUsers };
