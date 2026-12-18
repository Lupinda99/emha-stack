// Wer darf welchen internen Endpunkt von settings aufrufen — Allowlist für Dienst-Tokens (Paket
// service-auth 2026-10-01, lib/service-auth.js). Ein gültiges X-Service-Token öffnet einen Pfad nur,
// wenn sein Absender (iss) hier steht; im strikten Betrieb (Standard) ist das der einzige Weg.
// Ohne eingerichtete Schlüssel (Entwicklung) gilt daneben weiter die Geheimnis-Matrix in server.js. Inventar aus dem Code vom
// 2026-10-01 (Kanten-Tabelle, Inventar Punkt 1). Pfade relativ zu /api/internal, klein geschrieben.
"use strict";

const PERMS = ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "runbooks", "share", "speak", "status", "tickets"];
const MAIL = ["doku", "emergency", "go", "runbooks", "share", "sites", "status", "tickets"];
// speak holt nur das Bundesland für die Feiertags-Vorbelegung (stack-company), sonst nichts aus MAIL.
const COMPANY = [...MAIL, "speak"];
// Fuß des Kundenportals und Ausweg auf den Endkunden-Seiten von share und pass (customer-exit, Design-Welle 4, TX-10):
// nur die schmale Antwort von /company/portal-public (Name, Telefon, E-Mail, Impressum, Datenschutz), nie die ganze Firma.
const PORTAL_PUBLIC = ["portal", "share", "pass"];
const BRANDING = ["customers", "doku", "emergency", "go", "know", "lookup", "portal", "runbooks", "status", "tickets"];

// staffOnly: diese Aufrufer bekommen von /users nur Kennung und Namen aktiver Konten.
const ROUTES = [
  { methods: ["GET"], re: /^\/permissions\/?$/, apps: PERMS },
  { methods: ["GET"], re: /^\/mail\/status\/?$/, apps: MAIL },
  { methods: ["POST"], re: /^\/mail\/send\/?$/, apps: MAIL },
  { methods: ["POST"], re: /^\/notify\/?$/, apps: MAIL },
  { methods: ["GET"], re: /^\/company\/?$/, apps: COMPANY },
  { methods: ["GET"], re: /^\/company\/logo\/?$/, apps: BRANDING },
  { methods: ["GET"], re: /^\/company\/privacy-url\/?$/, apps: ["portal"] },
  // Audit TK-02: Firmenname, Telefon, Impressum und Datenschutz für den Fuß des Kundenportals; seit Design-Welle 4 auch
  // für den Ausweg der Abrufseiten „Link nicht mehr gültig“ (share, pass; packages/stack-core/customer-exit.js).
  { methods: ["GET"], re: /^\/company\/portal-public\/?$/, apps: PORTAL_PUBLIC },
  { methods: ["POST"], re: /^\/portal\/login-mail\/?$/, apps: ["portal"] },
  { methods: ["POST"], re: /^\/portal\/reply-notify\/?$/, apps: ["tickets"] },
  // P16 csat: Zufriedenheitsabfrage nach dem Schließen (gleiche Seite wie reply-notify).
  { methods: ["POST"], re: /^\/portal\/csat-request\/?$/, apps: ["tickets"] },
  { methods: ["POST"], re: /^\/portal\/(invite-mail|address-changed-mail)\/?$/, apps: ["customers"] },
  { methods: ["GET"], re: /^\/users\/?$/, apps: ["doku", "profile", "customers"], staffOnly: ["customers"] },
  { methods: ["GET"], re: /^\/user-security\/?$/, apps: ["tickets", "profile"] },
  { methods: ["GET", "PUT"], re: /^\/user-notifications\/?$/, apps: ["profile"] },
  { methods: ["GET"], re: /^\/dmarc\/reports\/?$/, apps: ["status"] },
  { methods: ["GET"], re: /^\/billing\/templates(\/[^/]+)?\/?$/, apps: ["tickets"] },
  { methods: ["POST"], re: /^\/billing\/(push|cancel)\/*$/, apps: ["tickets"] },
  { methods: ["GET"], re: /^\/m365(\/.*)?$/, apps: ["doku"] },
  // Kanäle zentral (Welle 2 Vereinfachung 2026-11-18): Liste, Zustellung und Übernahme alter Kanäle.
  { methods: ["GET"], re: /^\/channels\/?$/, apps: ["status", "doku"] },
  { methods: ["POST"], re: /^\/channels\/import\/?$/, apps: ["status", "doku"] },
  { methods: ["POST"], re: /^\/channels\/[A-Za-z0-9_-]{1,80}\/send\/?$/, apps: ["status", "doku"] },
  // Aufmerksamkeit der Console (Paket secret-hygiene): fällige Schlüsselrotationen, nur für Superuser.
  { methods: ["GET"], re: /^\/attention\/?$/, apps: ["customers"] },
  // Paket H1: Details eines endgültig gelöschten Kunden im zentralen Protokoll schwärzen — doku nur
  // seine eigene Kopie, der Kundenstamm alle Apps. NUR mit Dienst-Token (server.js lässt hier kein
  // Übergangs-Geheimnis zu): der Absender bestimmt den Umfang.
  { methods: ["POST"], re: /^\/audit\/redact\/?$/, apps: ["doku", "customers"] },
];

function matchInternal(method, relPath) {
  const m = method === "HEAD" ? "GET" : method;
  return ROUTES.find((r) => r.methods.includes(m) && r.re.test(relPath)) || null;
}

module.exports = { ROUTES, matchInternal, PERMS, MAIL, BRANDING };
