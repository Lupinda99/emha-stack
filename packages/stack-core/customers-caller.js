// Dienst-Token für alle Aufrufe an den Kundenstamm, auch an Stellen, die fetch() direkt benutzen.
// Liegt einmal in packages/stack-core (require("@emha/stack-core/customers-caller"), Architektur-Review M1).
//
// Einmal ganz oben in server.js:  require("@emha/stack-core/customers-caller").install({ app: "<app>" });
//
// install() legt zugleich die eigene Identität für service-auth.js fest. Danach bekommt jeder fetch()
// an den Kundenstamm (Origin von CUSTOMERS_URL, Pfad /api/internal/*, nicht /api/internal/portal/*)
// ein Dienst-Token (aud customers), falls die Aufrufstelle keins mitgibt; alte Header
// (X-Internal-Auth, X-Stack-Caller) fliegen raus. Aufrufe an ANDERE Dienste bleiben unverändert.
// Ohne eigenen Dienst-Schlüssel ändert install() nichts (Verlauf: bis 2026-11-19 stempelte der
// Wrapper zusätzlich das Geheimnis CUSTOMERS_CALLER_SECRET; entfernt mit Paket vf-w3b-auth).
"use strict";
const serviceAuth = require("./service-auth");

const INSTALLED = Symbol.for("stack.customersCaller");
const TOKEN = serviceAuth.TOKEN_HEADER;
const OWN = new Set(["X-Internal-Auth", "X-Stack-Caller", "X-Origin-App"].map((h) => h.toLowerCase()));

function stampHeaders(headers, { app, env = process.env }) {
  const token = () => serviceAuth.signServiceToken({ iss: app, aud: "customers", env });
  if (headers && typeof headers.get === "function" && typeof headers.set === "function") {
    const h = new Headers(headers);
    for (const k of OWN) h.delete(k);
    if (!h.get(TOKEN)) {
      const t = token();
      if (t) h.set(TOKEN, t);
    }
    return h;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers || {});
  const out = {};
  let has = false;
  for (const [k, v] of entries) {
    const lower = String(k).toLowerCase();
    if (OWN.has(lower)) continue;
    if (lower === TOKEN.toLowerCase() && v) has = true;
    out[k] = v;
  }
  if (!has) {
    const t = token();
    if (t) out[TOKEN] = t;
  }
  return out;
}

function wrapFetch(baseFetch, { app, baseUrl, env = process.env }) {
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return baseFetch; }
  return function customersCallerFetch(input, init) {
    try {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : null;
      if (href) {
        const u = new URL(href);
        const p = u.pathname.toLowerCase();
        if (u.origin === origin && p.startsWith("/api/internal/") && !p.startsWith("/api/internal/portal/")) {
          init = { ...init, headers: stampHeaders(init && init.headers, { app, env }) };
        }
      }
    } catch { /* nie den eigentlichen Aufruf verhindern */ }
    return baseFetch.call(this, input, init);
  };
}

function install({ app, env = process.env, target = globalThis } = {}) {
  if (app) serviceAuth.configure({ app, env });
  if (!app || !serviceAuth.hasOwnKey(app, env) || typeof target.fetch !== "function" || target[INSTALLED]) return false;
  const baseUrl = env.CUSTOMERS_URL || "http://customers:3000";
  target.fetch = wrapFetch(target.fetch, { app, baseUrl, env });
  target[INSTALLED] = true;
  return true;
}

module.exports = { install, wrapFetch, stampHeaders };
