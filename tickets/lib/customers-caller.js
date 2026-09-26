// Eigenes Geheimnis je Dienst für Aufrufe an den Kundenstamm (Härtung 2026-09-26, Paket
// haert-secrets). KANONISCH liegt diese Datei in customers/client/customers-caller.js; die Apps
// halten BYTE-IDENTISCHE Kopien unter <app>/lib/ (geprüft von scripts/test/customers-secrets-env.test.js).
//
// Einmal ganz oben in server.js:  require("./lib/customers-caller").install({ app: "<app>" });
//
// Danach wird jeder fetch() an den Kundenstamm (Origin von CUSTOMERS_URL, Pfad /api/internal/*,
// nicht /api/internal/portal/*), der noch das gemeinsame CUSTOMERS_INTERNAL_SECRET trägt, auf das
// eigene Geheimnis CUSTOMERS_CALLER_SECRET (compose: ${CUSTOMERS_SECRET_<APP>:-}) umgestempelt und
// bekommt den Absendernamen im Header X-Stack-Caller. So müssen die vielen Aufrufstellen
// (customers-sync, stack-events, stack-branding, Proxys …) nicht einzeln angefasst werden, und
// Aufrufe an ANDERE Dienste mit dem gemeinsamen Geheimnis bleiben unverändert.
//
// Ist CUSTOMERS_CALLER_SECRET leer, ändert install() nichts (Übergang: customers akzeptiert dann
// weiter das gemeinsame Geheimnis für diesen Dienst, siehe customers/lib/caller-auth.js).
"use strict";

const INSTALLED = Symbol.for("stack.customersCaller");

function stampHeaders(headers, { app, secret, legacy }) {
  const isAuthKey = (k) => k.toLowerCase() === "x-internal-auth";
  if (headers && typeof headers.get === "function" && typeof headers.set === "function") {
    if (headers.get("x-internal-auth") !== legacy) return null;
    const h = new Headers(headers);
    h.set("X-Internal-Auth", secret);
    h.set("X-Stack-Caller", app);
    return h;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers || {});
  const current = entries.find(([k]) => isAuthKey(k));
  if (!current || current[1] !== legacy) return null;
  const out = {};
  for (const [k, v] of entries) if (!isAuthKey(k) && k.toLowerCase() !== "x-stack-caller") out[k] = v;
  out["X-Internal-Auth"] = secret;
  out["X-Stack-Caller"] = app;
  return out;
}

// Liefert eine fetch-Funktion, die Aufrufe an den Kundenstamm umstempelt. Für Tests exportiert.
function wrapFetch(baseFetch, { app, secret, legacy, baseUrl }) {
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return baseFetch; }
  return function customersCallerFetch(input, init) {
    try {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : null;
      if (href) {
        const u = new URL(href);
        const p = u.pathname.toLowerCase();
        if (u.origin === origin && p.startsWith("/api/internal/") && !p.startsWith("/api/internal/portal/")) {
          const stamped = stampHeaders(init && init.headers, { app, secret, legacy });
          if (stamped) init = { ...init, headers: stamped };
        }
      }
    } catch { /* nie den eigentlichen Aufruf verhindern */ }
    return baseFetch.call(this, input, init);
  };
}

function install({ app, env = process.env, target = globalThis } = {}) {
  const secret = env.CUSTOMERS_CALLER_SECRET || "";
  const legacy = env.CUSTOMERS_INTERNAL_SECRET || "";
  if (!app || !secret || !legacy || typeof target.fetch !== "function" || target[INSTALLED]) return false;
  if (secret === legacy) {
    console.warn(`customers-caller (${app}): CUSTOMERS_CALLER_SECRET gleicht dem gemeinsamen Geheimnis — ignoriert.`);
    return false;
  }
  const baseUrl = env.CUSTOMERS_URL || "http://customers:3000";
  target.fetch = wrapFetch(target.fetch, { app, secret, legacy, baseUrl });
  target[INSTALLED] = true;
  return true;
}

module.exports = { install, wrapFetch, stampHeaders };
