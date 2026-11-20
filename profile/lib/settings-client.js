// Schmaler Client für die interne API von settings (Re-Audit S4, „Mein Konto"): Benachrichtigungs-
// Vorlieben, Sicherheitsstand (letzte Anmeldung) und die Kollegenliste für die Vertretung. profile
// nennt settings immer den Benutzer aus SEINEM vertrauten Header X-Authentik-Username — der Browser
// kann keinen anderen Nutzer angeben (es gibt keinen Parameter dafür in den Routen von lib/app.js).
//
// Nie werfen: jede Antwort ist { ok, status, data } bzw. { ok:false, reason }. Ohne Dienst-Schlüssel
// (SERVICE_KEY_PROFILE) ist der Client inert (reason "nicht-verbunden").
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

const TIMEOUT_MS = 4000;

function createSettingsClient({ url = process.env.SETTINGS_URL || "http://settings:3000", fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  async function call(method, path, body) {
    if (!serviceAuth.canCall("settings")) return { ok: false, reason: "nicht-verbunden" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await serviceFetch("settings", url.replace(/\/+$/, "") + path, {
        fetch: fetchImpl,
        method,
        headers: { "Content-Type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      return { ok: res.ok, status: res.status, data };
    } catch {
      return { ok: false, reason: controller.signal.aborted ? "zeitueberschreitung" : "nicht-erreichbar" };
    } finally {
      clearTimeout(timer);
    }
  }
  const q = (user) => `?user=${encodeURIComponent(user)}`;
  return {
    connected: !!serviceAuth.canCall("settings"),
    notifications: (user) => call("GET", `/api/internal/user-notifications${q(user)}`),
    setNotifications: (user, changes) => call("PUT", `/api/internal/user-notifications${q(user)}`, changes),
    security: (user) => call("GET", `/api/internal/user-security${q(user)}`),
    users: () => call("GET", "/api/internal/users"),
  };
}

module.exports = { createSettingsClient };
