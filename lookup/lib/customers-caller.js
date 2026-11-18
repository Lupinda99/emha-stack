// Eigenes Geheimnis je Dienst für Aufrufe an den Kundenstamm (Härtung 2026-09-26, Paket
// haert-secrets). KANONISCH liegt diese Datei in customers/client/customers-caller.js; die Apps
// halten BYTE-IDENTISCHE Kopien unter <app>/lib/ (geprüft von scripts/test/customers-secrets-env.test.js).
//
// Einmal ganz oben in server.js:  require("./lib/customers-caller").install({ app: "<app>" });
//
// install() legt zugleich die eigene Identität für service-auth.js fest (Dienst-Tokens, Paket
// service-auth 2026-10-01; die Kopie liegt daneben). Danach bekommt jeder fetch() an den
// Kundenstamm (Origin von CUSTOMERS_URL, Pfad /api/internal/*, nicht /api/internal/portal/*) das
// eigene Geheimnis CUSTOMERS_CALLER_SECRET (compose: ${CUSTOMERS_SECRET_<APP>:-}) als altes
// Geheimnis, den Absendernamen und — falls die Aufrufstelle keins mitgibt — ein Dienst-Token
// (aud customers). Aufrufstellen nutzen serviceFetch/serviceHeaders aus service-auth.js; dieser
// Wrapper ist der Übergang für das Kundenstamm-eigene Geheimnis. Aufrufe an ANDERE Dienste bleiben
// unverändert.
//
// Ist CUSTOMERS_CALLER_SECRET leer und hat der Dienst keinen eigenen Dienstschlüssel, ändert
// install() an fetch nichts (Übergang: customers akzeptiert dann weiter das gemeinsame Geheimnis für
// diesen Dienst, siehe customers/lib/caller-auth.js).
"use strict";
const serviceAuth = require("./service-auth");

const INSTALLED = Symbol.for("stack.customersCaller");
const LEGACY = "X-Internal-Auth";
const CALLER = "X-Stack-Caller";
const TOKEN = serviceAuth.TOKEN_HEADER;
const OWN = new Set([LEGACY, CALLER].map((h) => h.toLowerCase()));

// Mit Token (vom Aufrufer oder hier signiert) gehen KEINE alten Header mehr mit (strikt ist Standard,
// Paket vf-w2-h) — auch ein von der Aufrufstelle selbst gesetztes X-Internal-Auth fliegt raus. Nur
// ohne eigenen Dienstschlüssel (Entwicklung, Tests) stempelt der Wrapper wie bisher Geheimnis + Name.
function stampHeaders(headers, { app, secret, env = process.env }) {
  const token = () => serviceAuth.signServiceToken({ iss: app, aud: "customers", env });
  if (headers && typeof headers.get === "function" && typeof headers.set === "function") {
    const h = new Headers(headers);
    if (!h.get(TOKEN)) {
      const t = token();
      if (t) h.set(TOKEN, t);
    }
    if (h.get(TOKEN)) {
      h.delete(LEGACY);
      h.delete(CALLER);
      return h;
    }
    if (secret) h.set(LEGACY, secret);
    h.set(CALLER, app);
    return h;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers || {});
  const out = {};
  let tokenValue = "";
  for (const [k, v] of entries) {
    const lower = String(k).toLowerCase();
    if (lower === TOKEN.toLowerCase() && v) tokenValue = v;
    if (!OWN.has(lower) || (lower === LEGACY.toLowerCase() && !secret)) out[k] = v;
  }
  if (!tokenValue) {
    const t = token();
    if (t) out[TOKEN] = t;
  }
  if (tokenValue || out[TOKEN]) {
    for (const k of Object.keys(out)) if (OWN.has(k.toLowerCase())) delete out[k];
    return out;
  }
  if (secret) out[LEGACY] = secret;
  out[CALLER] = app;
  return out;
}

// Liefert eine fetch-Funktion, die Aufrufe an den Kundenstamm umstempelt. Für Tests exportiert.
function wrapFetch(baseFetch, { app, secret, baseUrl, env = process.env }) {
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return baseFetch; }
  return function customersCallerFetch(input, init) {
    try {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : null;
      if (href) {
        const u = new URL(href);
        const p = u.pathname.toLowerCase();
        if (u.origin === origin && p.startsWith("/api/internal/") && !p.startsWith("/api/internal/portal/")) {
          init = { ...init, headers: stampHeaders(init && init.headers, { app, secret, env }) };
        }
      }
    } catch { /* nie den eigentlichen Aufruf verhindern */ }
    return baseFetch.call(this, input, init);
  };
}

function install({ app, env = process.env, target = globalThis } = {}) {
  if (app) serviceAuth.configure({ app, env });
  let secret = env.CUSTOMERS_CALLER_SECRET || "";
  if (secret && secret === (env.CUSTOMERS_INTERNAL_SECRET || "")) {
    console.warn(`customers-caller (${app}): CUSTOMERS_CALLER_SECRET gleicht dem gemeinsamen Geheimnis — ignoriert.`);
    secret = "";
  }
  if (!app || (!secret && !serviceAuth.hasOwnKey(app, env)) || typeof target.fetch !== "function" || target[INSTALLED]) return false;
  const baseUrl = env.CUSTOMERS_URL || "http://customers:3000";
  target.fetch = wrapFetch(target.fetch, { app, secret, baseUrl, env });
  target[INSTALLED] = true;
  return true;
}

module.exports = { install, wrapFetch, stampHeaders };
