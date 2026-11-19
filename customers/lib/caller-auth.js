// Aufrufer-Prüfung für die interne API des Kundenstamms (/api/internal/*, außer /portal/*).
//
// Härtung 2026-09-26 (Paket haert-secrets): Bisher öffnete EIN gemeinsames Geheimnis
// (CUSTOMERS_INTERNAL_SECRET, hier INTERNAL_SECRET) jeden internen Endpunkt für rund ein Dutzend
// Dienste. Ein kompromittierter Dienst konnte damit Kunden anlegen, löschen, Tags umbenennen oder
// die Glocke aller Nutzer beschreiben. Jetzt:
//   1. Jeder aufrufende Dienst hat ein EIGENES Geheimnis: CUSTOMERS_SECRET_<APP> (hier) =
//      CUSTOMERS_CALLER_SECRET (beim Aufrufer, lib/customers-caller.js stempelt es).
//   2. Der Aufrufer nennt sich im Header X-Stack-Caller (Rückfall: X-Origin-App). Fehlt der Name,
//      wird er über das Geheimnis gefunden (zeitkonstanter Vergleich gegen alle).
//   3. Jede Route hat eine Allowlist der Dienste, die sie wirklich brauchen (ROUTES unten,
//      Inventar aus dem Code vom 2026-09-26). Verifizierter Dienst außerhalb der Liste → 403.
//   4. Übergang ohne Ausfall: Solange ein Dienst KEIN eigenes Geheimnis hat, gilt für ihn das alte
//      gemeinsame (einmalige Warnung im Log). Die Allowlist wird dann nur protokolliert, nicht
//      durchgesetzt (der Name ist unbestätigt, eine Sperre brächte nur Ausfallrisiko). Anfragen
//      ganz ohne Namen gehen mit dem alten Geheimnis nur, solange noch irgendein bekannter Dienst
//      ohne eigenes Geheimnis ist. Sind alle gesetzt (scripts/secrets/add-customers-secrets.sh),
//      öffnet das alte Geheimnis /api/internal/* nicht mehr.
// Falsches oder fehlendes Geheimnis → 401. Das alte Geheimnis bleibt INTERNAL_SECRET dieses
// Dienstes für alles außerhalb von /api/internal/* (Caddy stempelt es auf die Oberfläche).
//
// Dienst-Tokens (Paket service-auth 2026-10-01, lib/service-auth.js): Ein gültiges X-Service-Token
// (aud customers) bestätigt den Aufrufer = iss; die Allowlist wird dann wie beim eigenen Geheimnis
// durchgesetzt (403). Ohne gültiges Token gilt der Weg oben weiter — mit eingerichtetem Schlüssel
// (strikt ist Standard) nicht mehr (401, Log „legacy abgelehnt"), sonst mit Log „legacy akzeptiert (würde ablehnen)".
"use strict";
const crypto = require("crypto");
const serviceAuth = require("@emha/stack-core/service-auth");

const SYNC = ["doku", "emergency", "runbooks", "speak", "status", "tickets"];
const PULL = [...SYNC, "go", "know", "labels", "lookup", "share", "settings"];
const BRANDING = ["doku", "emergency", "go", "know", "lookup", "runbooks", "status", "tickets", "settings"];
// Erzeuger des Ereigniskatalogs (client/stack-events.js PRODUCERS, ohne customers selbst und ohne
// portal — das Portal hat seinen eigenen Pfad /api/internal/portal/events).
const EVENTS = ["doku", "know", "pass", "runbooks", "settings", "share", "status", "tickets"];
const SETTINGS_ONLY = ["settings"];

// Reihenfolge zählt: die erste passende Regel gilt. Pfade relativ zu /api/internal.
const ROUTES = [
  { methods: ["GET"], re: /^\/customers\/?$/, apps: PULL, name: "Kundenliste (Pull)" },
  { methods: ["POST"], re: /^\/customers\/match\/?$/, apps: SYNC, name: "Kunden zuordnen" },
  { methods: ["POST"], re: /^\/customers\/?$/, apps: SYNC, name: "Kunde anlegen" },
  { methods: ["GET"], re: /^\/customers\/[^/]+\/logo\/?$/, apps: BRANDING, name: "Kundenlogo" },
  { methods: ["GET"], re: /^\/customers\/[^/]+\/billing\/?$/, apps: ["tickets"], name: "Abrechnungsdaten" },
  // Paket P7 auto-vorgaenge: Kundenschalter für Alarm-Tickets (doku, status) und Auto-Lösen (tickets).
  { methods: ["GET"], re: /^\/customers\/[^/]+\/automation\/?$/, apps: ["doku", "status", "tickets"], name: "Automatik-Schalter" },
  { methods: ["GET"], re: /^\/customers\/[^/]+\/contacts\/?$/, apps: ["doku"], name: "Ansprechpartner eines Kunden" },
  { methods: ["POST"], re: /^\/customers\/[^/]+\/restore\/?$/, apps: ["doku"], name: "Kunde wiederherstellen" },
  // Paket P13 on-offboarding: doku-Abbau-Checkliste fragt, ob es ein frisches Export-Paket gibt.
  { methods: ["GET"], re: /^\/customers\/[^/]+\/export-package\/latest\/?$/, apps: ["doku"], name: "Letztes Export-Paket" },
  { methods: ["GET"], re: /^\/customers\/[^/]+\/?$/, apps: ["tickets", "settings"], name: "Einzelner Kunde" },
  { methods: ["PUT", "DELETE"], re: /^\/customers\/[^/]+\/?$/, apps: SYNC, name: "Kunde ändern/löschen" },
  { methods: ["GET"], re: /^\/lookup\/?$/, apps: ["tickets"], name: "Kunde per E-Mail" },
  { methods: ["GET", "POST", "PUT", "DELETE"], re: /^\/(tags|fields)(\/[^/]+)?\/?$/, apps: SETTINGS_ONLY, name: "Tags/Zusatzfelder" },
  { methods: ["GET", "PUT"], re: /^\/settings\/?$/, apps: SETTINGS_ONLY, name: "Kundenstamm-Einstellungen" },
  { methods: ["POST"], re: /^\/inbox\/?$/, apps: SETTINGS_ONLY, name: "Posteingang der Glocke" },
  // P12: zentrales Protokoll — settings holt das Änderungsprotokoll ab.
  { methods: ["GET"], re: /^\/audit-export\/?$/, apps: SETTINGS_ONLY, name: "Protokoll-Export" },
  { methods: ["POST"], re: /^\/events\/?$/, apps: EVENTS, name: "Ereignisse" },
  { methods: ["GET"], re: /^\/events\/overview\/?$/, apps: SETTINGS_ONLY, name: "Ereignis-Übersicht (Karte Ereignisse)" },
  { methods: ["POST"], re: /^\/events\/outbox-retry\/?$/, apps: SETTINGS_ONLY, name: "Ereignisse erneut zustellen" },
  { methods: ["POST"], re: /^\/sync-status\/?$/, apps: SYNC, name: "Sync-Status" },
  // Welle A (Nacharbeit P5): der Assistent von doku und tickets holt den Sammel-Katalog serverseitig.
  { methods: ["GET"], re: /^\/assistant-catalog\/?$/, apps: ["doku", "tickets"], name: "Sammel-Katalog des Assistenten" },
  // Ansprechpartner einzeln lesen/anlegen/ändern/löschen: im Code ruft das derzeit KEIN Dienst auf.
  { methods: ["GET", "POST", "PUT", "DELETE"], re: /^\/(contacts\/[^/]+|customers\/[^/]+\/contacts)\/?$/, apps: [], name: "Ansprechpartner schreiben" },
];

const KNOWN_CALLERS = [...new Set(ROUTES.flatMap((r) => r.apps))].sort();

function normalizeApp(v) {
  const s = String(v || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(s) ? s : "";
}

// CUSTOMERS_SECRET_<APP>=… → Map app → Geheimnis. <APP> groß, "_" steht für "-".
function parseAppSecrets(env = process.env) {
  const map = new Map();
  for (const [key, value] of Object.entries(env)) {
    const m = /^CUSTOMERS_SECRET_([A-Z0-9_]+)$/.exec(key);
    if (!m || !value) continue;
    const app = normalizeApp(m[1].replace(/_/g, "-"));
    if (app) map.set(app, String(value));
  }
  return map;
}

// Zeitkonstant auch bei verschiedener Länge (beide Seiten werden gehasht).
function safeEqual(a, b) {
  if (!a || !b) return false;
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function matchRoute(method, relPath) {
  const m = method === "HEAD" ? "GET" : method;
  return ROUTES.find((r) => r.methods.includes(m) && r.re.test(relPath)) || null;
}

function createCallerAuth({ legacySecret = "", appSecrets = parseAppSecrets(), knownCallers = KNOWN_CALLERS, log = console, env = process.env } = {}) {
  const warned = new Set();
  const warnOnce = (key, msg) => {
    if (warned.has(key)) return;
    warned.add(key);
    log.warn(msg);
  };
  const allHaveOwn = () => knownCallers.every((app) => appSecrets.has(app));

  // Prüft eine Anfrage; relPath ist der Pfad relativ zu /api/internal (klein geschrieben).
  function check({ method, relPath, secret, claimed }) {
    const got = String(secret || "");
    if (!got) return { status: 401 };
    let app = normalizeApp(claimed);
    if (!app) {
      // Kein Name: über das Geheimnis finden (alle Vergleiche laufen, kein frühes Ende).
      let found = "";
      for (const [name, value] of appSecrets) if (safeEqual(got, value) && !found) found = name;
      app = found;
    }
    let verified = false;
    if (app && appSecrets.has(app)) {
      if (!safeEqual(got, appSecrets.get(app))) return { status: 401 };
      verified = true;
    } else {
      // Rückfall auf das gemeinsame Geheimnis — nur für Dienste ohne eigenes.
      if (!safeEqual(got, legacySecret)) return { status: 401 };
      if (!app || !knownCallers.includes(app)) {
        if (allHaveOwn()) return { status: 401 };
        warnOnce(`anon:${app}`, `customers: interner Aufruf ${app ? `von unbekanntem Dienst „${app}"` : "ohne Absendernamen"} mit dem gemeinsamen CUSTOMERS_INTERNAL_SECRET (${method} /api/internal${relPath}) — Übergang, bitte eigenes Geheimnis einrichten.`);
        return { status: 0, app: app || null, verified: false };
      }
      warnOnce(`legacy:${app}`, `customers: ${app} nutzt noch das gemeinsame CUSTOMERS_INTERNAL_SECRET — CUSTOMERS_SECRET_${app.toUpperCase().replace(/-/g, "_")} fehlt (scripts/secrets/add-customers-secrets.sh).`);
    }
    const route = matchRoute(method, relPath);
    const allowed = !!route && route.apps.includes(app);
    if (!allowed) {
      if (verified) return { status: 403, app, route };
      warnOnce(`would:${app}:${method}:${route ? route.name : relPath}`, `customers: Allowlist würde ${app} für ${method} /api/internal${relPath} ablehnen (noch gemeinsames Geheimnis, daher durchgelassen).`);
    }
    return { status: 0, app, verified };
  }

  function middleware(req, res, next) {
    const p = req.path.toLowerCase();
    if (!(p === "/api/internal" || p.startsWith("/api/internal/")) || p.startsWith("/api/internal/portal/")) return next();
    const relPath = p.slice("/api/internal".length) || "/";
    const token = serviceAuth.verifyRequestToken(req, { app: "customers", env, log });
    if (token && token.ok) {
      const route = matchRoute(req.method, relPath);
      if (route && route.apps.includes(token.iss)) {
        req.stackCaller = { app: token.iss, verified: true, via: "token" };
        req.serviceCaller = token.iss;
        req.serviceAuthVia = "token";
        return next();
      }
      // Nicht erlaubt: strict → 403. Im Übergang nur protokollieren und den alten Weg prüfen lassen
      // (der setzt die Allowlist für Dienste mit eigenem Geheimnis ohnehin durch) — sonst fiele beim
      // Einspielen der Schlüssel ein bisher nur protokollierter Aufruf sofort aus.
      if (serviceAuth.isStrict("customers", env)) return res.status(403).json({ error: `Dienst ${token.iss} darf diesen Endpunkt nicht aufrufen.` });
      warnOnce(`token-would:${token.iss}:${req.method}:${route ? route.name : relPath}`, `customers: Allowlist würde ${token.iss} (Dienst-Token) für ${req.method} /api/internal${relPath} ablehnen (Übergang, daher alter Weg).`);
    }
    const { secret, claimed } = serviceAuth.legacyCredentials(req);
    const result = check({ method: req.method, relPath, secret, claimed });
    if (result.status === 401) return res.status(401).type("text/plain").send("Unauthorized");
    if (result.status === 403) return res.status(403).json({ error: `Dienst ${result.app} darf diesen Endpunkt nicht aufrufen.` });
    if (!serviceAuth.admitLegacy(req, { app: "customers", env, log, claimed: result.app || claimed })) return res.status(401).type("text/plain").send("Unauthorized");
    req.stackCaller = { app: result.app, verified: result.verified, via: "legacy" };
    req.serviceCaller = result.app || null;
    req.serviceAuthVia = "legacy";
    next();
  }

  return { middleware, check };
}

module.exports = { createCallerAuth, parseAppSecrets, matchRoute, safeEqual, ROUTES, KNOWN_CALLERS };
