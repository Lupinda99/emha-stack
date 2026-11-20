// Aufrufer-Prüfung für die interne API des Kundenstamms (/api/internal/*, außer /portal/*).
//
// Nur Dienst-Tokens (@emha/stack-core/service-auth): ein gültiges X-Service-Token (aud customers)
// bestätigt den Aufrufer = iss, und jede Route hat eine Allowlist der Dienste, die sie wirklich
// brauchen (ROUTES unten, Inventar aus dem Code vom 2026-09-26). Kein oder ungültiges Token → 401,
// gültiges Token eines nicht erlaubten Dienstes → 403.
//
// Verlauf: Härtung 2026-09-26 (je Dienst ein eigenes Geheimnis CUSTOMERS_SECRET_<APP>), Tokens seit
// 2026-10-01, strikt seit 2026-11-18; die alten Geheimnisse (CUSTOMERS_INTERNAL_SECRET als
// Dienst-Geheimnis, CUSTOMERS_SECRET_<APP>) sind seit Paket vf-w3b-auth (2026-11-19) ganz entfernt.
"use strict";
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
  // Kunden-Starter (doku): Ansprechpartner gesammelt anlegen, Kundengruppen setzen.
  { methods: ["POST"], re: /^\/customers\/[^/]+\/contacts\/?$/, apps: ["doku"], name: "Ansprechpartner anlegen (Starter)" },
  { methods: ["PUT"], re: /^\/customers\/[^/]+\/groups\/?$/, apps: ["doku"], name: "Kundengruppen setzen (Starter)" },
  // Paket P13 on-offboarding: doku-Abbau-Checkliste fragt, ob es ein frisches Export-Paket gibt.
  { methods: ["GET"], re: /^\/customers\/[^/]+\/export-package\/latest\/?$/, apps: ["doku"], name: "Letztes Export-Paket" },
  { methods: ["GET"], re: /^\/customers\/[^/]+\/?$/, apps: ["doku", "tickets", "settings"], name: "Einzelner Kunde" }, // doku: Kunden-Starter (Namensprüfung, Übernehmen)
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
  // Ansprechpartner einzeln lesen/anlegen/ändern/löschen gibt es intern nicht (seit vf-w4-rest, kein Aufrufer):
  // ohne Regel gilt der Standard „abgelehnt" (403); der Weg ist die Oberfläche (/api/contacts, /api/customers/:id/contacts).
];

const KNOWN_CALLERS = [...new Set(ROUTES.flatMap((r) => r.apps))].sort();

function matchRoute(method, relPath) {
  const m = method === "HEAD" ? "GET" : method;
  return ROUTES.find((r) => r.methods.includes(m) && r.re.test(relPath)) || null;
}

function createCallerAuth({ log = console, env = process.env } = {}) {
  function middleware(req, res, next) {
    const p = req.path.toLowerCase();
    if (!(p === "/api/internal" || p.startsWith("/api/internal/")) || p.startsWith("/api/internal/portal/")) return next();
    const relPath = p.slice("/api/internal".length) || "/";
    const token = serviceAuth.verifyRequestToken(req, { app: "customers", env, log });
    if (!token || !token.ok) return res.status(401).type("text/plain").send("Unauthorized");
    const route = matchRoute(req.method, relPath);
    if (!route || !route.apps.includes(token.iss)) {
      serviceAuth.logLimited(`deny:${token.iss}:${req.method}:${relPath}`, `service-auth: ${token.iss} darf ${req.method} /api/internal${relPath} nicht aufrufen — abgelehnt.`, log);
      return res.status(403).json({ error: `Dienst ${token.iss} darf diesen Endpunkt nicht aufrufen.` });
    }
    req.stackCaller = { app: token.iss, verified: true, via: "token" };
    req.serviceCaller = token.iss;
    req.serviceAuthVia = "token";
    next();
  }
  return { middleware };
}

module.exports = { createCallerAuth, matchRoute, ROUTES, KNOWN_CALLERS };
