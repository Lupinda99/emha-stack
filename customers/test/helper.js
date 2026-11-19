// Gemeinsame Hilfen der Tests. KEIN *.test.js — wird vom Testlauf nicht als Testdatei geladen.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

// Muss VOR dem require("../server") laufen: lib/db liest CUSTOMERS_DATA_DIR beim ersten getDb().
function setup(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.CUSTOMERS_DATA_DIR = dir;
  process.env.INTERNAL_SECRET = "test";
  // Dienst-Schlüssel, damit die interne API Tokens prüfen kann. Ausgehende Anbindungen bleiben aus,
  // wenn die Testdatei nicht vorher selbst etwas eingerichtet hat (früher: keine Dienst-Geheimnisse).
  if (!process.env.SERVICE_PUBKEYS) {
    const kit = require("@emha/stack-core/service-auth-testkit");
    kit.install("customers", { off: kit.APPS.filter((a) => a !== "customers") });
  }
  process.env.UI_SECRET = "test"; // App-Sperre der Oberfläche (CUSTOMERS_UI_SECRET), kein Rückfall mehr
  return dir;
}

const AUTH = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "a.schmidt",
  "X-Authentik-Name": "Anna Schmidt",
  "X-Authentik-Email": "a.schmidt@example",
  "X-Authentik-Groups": "admins|tool-customers",
};
const USER = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-customers" };

// Liefert eine call()-Funktion, die gegen den aktuellen Server spricht. `getBase` ist eine
// Funktion, weil die Basis-URL erst im before()-Hook feststeht.
// Seit vf-w3b-auth gibt es auf /api/internal/* nur Dienst-Tokens. Viele fachliche Tests riefen die
// interne API mit dem früheren gemeinsamen Geheimnis („test") plus Absendernamen auf; call() schickt
// solche Aufrufe als Token des genannten Absenders (X-Origin-App/X-Stack-Caller), ohne Namen als Token
// eines laut lib/caller-auth.js erlaubten Dienstes. Negativtests („altes Geheimnis allein") geben
// `legacy: true` mit und gehen unverändert hinaus. Portal-Pfade sind davon ausgenommen.
function asToken(method, url, headers) {
  const p = String(url).split("?")[0].toLowerCase();
  if (!p.startsWith("/api/internal/") || p.startsWith("/api/internal/portal/")) return headers;
  const lower = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (lower["x-service-token"] || lower["x-internal-auth"] !== "test") return headers;
  const { matchRoute } = require("../lib/caller-auth");
  const route = matchRoute(method, p.slice("/api/internal".length) || "/");
  const named = String(lower["x-stack-caller"] || lower["x-origin-app"] || "").toLowerCase();
  const apps = route ? route.apps : [];
  // Pfade, die laut Allowlist kein Dienst aufrufen darf (Ansprechpartner schreiben): früher ging das
  // anonym mit dem gemeinsamen Geheimnis. Die Tests nehmen dafür den gleichwertigen Weg der Oberfläche.
  if (route && !apps.length) return { ui: url.replace(/^\/api\/internal\//, "/api/"), headers: { ...AUTH, ...headers } };
  // Ein genannter Dienst ruft als er selbst (auch wenn die Allowlist ihn ablehnt → 403);
  // Pseudo-Absender wie „import" oder ein fehlender Name nehmen einen erlaubten Dienst.
  const kit = require("@emha/stack-core/service-auth-testkit");
  const iss = kit.APPS.includes(named) ? named : apps.includes("tickets") ? "tickets" : apps[0] || "tickets";
  return kit.headers(iss, "customers", headers);
}

function caller(getBase) {
  return async function call(method, url, { body, headers = AUTH, raw = false, contentType, legacy = false } = {}) {
    if (!legacy) {
      const t = asToken(method, url, headers);
      if (t && t.ui) { url = t.ui; headers = t.headers; } else headers = t;
    }
    const isText = typeof body === "string";
    const res = await fetch(getBase() + url, {
      method,
      headers: { ...headers, ...(body ? { "content-type": contentType || (isText ? "text/csv" : "application/json") } : {}) },
      body: body ? (isText ? body : JSON.stringify(body)) : undefined,
    });
    if (raw) return res;
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { text }; }
    return { status: res.status, data, headers: res.headers, text };
  };
}

async function listen(app) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return server;
}

module.exports = { setup, caller, listen, AUTH, USER };
