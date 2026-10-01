// Eigenes Geheimnis je Dienst für Aufrufe an den Kundenstamm (Härtung 2026-09-26, Paket
// haert-secrets). KANONISCH liegt diese Datei in customers/client/customers-caller.js; die Apps
// halten BYTE-IDENTISCHE Kopien unter <app>/lib/ (geprüft von scripts/test/customers-secrets-env.test.js).
//
// Einmal ganz oben in server.js:  require("./lib/customers-caller").install({ app: "<app>" });
//
// Danach bekommt jeder fetch() an den Kundenstamm (Origin von CUSTOMERS_URL, Pfad /api/internal/*,
// nicht /api/internal/portal/*) das eigene Geheimnis CUSTOMERS_CALLER_SECRET (compose:
// ${CUSTOMERS_SECRET_<APP>:-}) als X-Internal-Auth und den Absendernamen als X-Stack-Caller —
// unabhängig davon, was die Aufrufstelle selbst gesetzt hat (meist das gemeinsame
// CUSTOMERS_INTERNAL_SECRET, künftig evtl. nichts). So müssen die vielen Aufrufstellen
// (customers-sync, stack-events, stack-branding, Proxys …) nicht einzeln angefasst werden, und
// Aufrufe an ANDERE Dienste bleiben unverändert.
//
// Ist CUSTOMERS_CALLER_SECRET leer, ändert install() nichts (Übergang: customers akzeptiert dann
// weiter das gemeinsame Geheimnis für diesen Dienst, siehe customers/lib/caller-auth.js).
"use strict";

const INSTALLED = Symbol.for("stack.customersCaller");
const OWN = new Set(["x-internal-auth", "x-stack-caller"]);

function stampHeaders(headers, { app, secret }) {
  if (headers && typeof headers.get === "function" && typeof headers.set === "function") {
    const h = new Headers(headers);
    h.set("X-Internal-Auth", secret);
    h.set("X-Stack-Caller", app);
    return h;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers || {});
  const out = {};
  for (const [k, v] of entries) if (!OWN.has(String(k).toLowerCase())) out[k] = v;
  out["X-Internal-Auth"] = secret;
  out["X-Stack-Caller"] = app;
  return out;
}

// Liefert eine fetch-Funktion, die Aufrufe an den Kundenstamm umstempelt. Für Tests exportiert.
function wrapFetch(baseFetch, { app, secret, baseUrl }) {
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return baseFetch; }
  return function customersCallerFetch(input, init) {
    try {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : null;
      if (href) {
        const u = new URL(href);
        const p = u.pathname.toLowerCase();
        if (u.origin === origin && p.startsWith("/api/internal/") && !p.startsWith("/api/internal/portal/")) {
          init = { ...init, headers: stampHeaders(init && init.headers, { app, secret }) };
        }
      }
    } catch { /* nie den eigentlichen Aufruf verhindern */ }
    return baseFetch.call(this, input, init);
  };
}

function install({ app, env = process.env, target = globalThis } = {}) {
  const secret = env.CUSTOMERS_CALLER_SECRET || "";
  if (!app || !secret || typeof target.fetch !== "function" || target[INSTALLED]) return false;
  if (secret === (env.CUSTOMERS_INTERNAL_SECRET || "")) {
    console.warn(`customers-caller (${app}): CUSTOMERS_CALLER_SECRET gleicht dem gemeinsamen Geheimnis — ignoriert.`);
    return false;
  }
  const baseUrl = env.CUSTOMERS_URL || "http://customers:3000";
  target.fetch = wrapFetch(target.fetch, { app, secret, baseUrl });
  target[INSTALLED] = true;
  return true;
}

module.exports = { install, wrapFetch, stampHeaders };
