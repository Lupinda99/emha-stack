// Kleine HTTP-Bausteine, die jede App gleich braucht (Architektur-Review M1, 2026-11-19).
// Vorher stand headerUtf8() in 27 Dateien und die App-Sperre in 15 server.js je neu geschrieben.
"use strict";
const serviceAuth = require("./service-auth");

// Authentik-/Caddy-Kopfzeilen kommen als Latin-1 an, enthalten aber UTF-8-Bytes (Bauregel 11):
// ohne Umkodierung wird aus „Häberle" „HÃ¤berle".
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

// App-Sperre Caddy → App (Bauregel 13): erste Middleware jeder App. Nur wer das eigene
// INTERNAL_SECRET im Kopf X-Internal-Auth mitschickt (das kennt nur Caddy), kommt weiter; sonst
// 403 „Forbidden". `secret` darf eine Zeichenkette, eine Liste oder eine Funktion sein (wie
// serviceAuth.hasLegacySecret). Ein leeres Geheimnis lässt nichts durch.
function appLock(secret) {
  return function appLockMiddleware(req, res, next) {
    if (!serviceAuth.hasLegacySecret(req, secret)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  };
}

// Pfad-Wächter (Audit-Nachprüfung 2026-12-02): zweite Middleware-Zeile jeder App, direkt nach
// express(). Express ordnet Routen ohne Rücksicht auf Groß-/Kleinschreibung zu und dekodiert
// :parameter — die Rechte-Tabellen, Rollenlader und Sperren der Apps vergleichen dagegen den rohen
// Pfad. Zwei Schreibweisen erreichten deshalb denselben Handler an den Prüfungen vorbei:
//   /API/…            → in doku blieb der Rollenlader aus, es galt die offenere Gruppenlogik;
//   /api/racks/%31    → ID-Muster (\d+) der Papierkorb- und Rechte-Prüfungen griffen nicht.
// Beides lehnt der Wächter ab, bevor irgendeine App-Logik läuft: ein /api-Präfix in anderer
// Schreibweise mit 404, prozentkodierte Buchstaben und Ziffern im Pfad mit 400. Kein ehrlicher
// Client schreibt so — encodeURIComponent und Uri.EscapeDataString kodieren A–Z, a–z, 0–9 nie.
// Die Abfragezeichenkette (?…) ist nicht betroffen.
const ENCODED_ALNUM = /%(?:3[0-9]|4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a])/i;
function apiPathGuard() {
  return function apiPathGuardMiddleware(req, res, next) {
    const p = String(req.path || "");
    const first = p.split("/")[1] || "";
    if (first !== "api" && first.toLowerCase() === "api") {
      return res.status(404).json({ error: "Nicht gefunden." });
    }
    if (ENCODED_ALNUM.test(p)) {
      return res.status(400).json({ error: "Ungültiger Pfad." });
    }
    next();
  };
}

// Gegenstück für den Selbstaufruf einer App über ihre eigene Sperre (Loopback der öffentlichen API
// in tickets/doku): setzt den Kopf, den sonst Caddy stempelt. serviceHeaders entfernt ihn bewusst,
// deshalb NACH serviceHeaders anwenden.
function appLockHeaders(secret) {
  return { "X-Internal-Auth": String(secret || "") };
}


// ---- Endkunden-Seiten (Design-Welle 4) -------------------------------------------------------------
// Marke aus der Umgebung (Whitelabel): BRAND_NAME, sonst DOMAIN — nie ein Name im Code.
function brandNameOf(env = process.env) {
  return String(env.BRAND_NAME || env.DOMAIN || "").trim();
}

// Titel öffentlicher Seiten: einheitlich „<Seitentitel> · <Marke>“ (Playbook 7f). Ohne Titel nur die
// Marke, ohne Marke nur der Titel; steht die Marke schon am Ende, wird sie nicht doppelt angehängt.
// Reiner Text — wer ihn in Markup setzt, entschärft ihn (escapeHtml). Im Browser: stack.pageTitle()
// aus shared/links.js, gleiche Regel.
function pageTitle(title, brand = brandNameOf()) {
  const t = String(title == null ? "" : title).replace(/\s+/g, " ").trim();
  const b = String(brand == null ? "" : brand).replace(/\s+/g, " ").trim();
  if (!t) return b;
  if (!b || t === b || t.endsWith(` · ${b}`)) return t;
  return `${t} · ${b}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// „Gibt es nicht“ für öffentliche Pfade ohne gültiges Token (status /p/, tickets /f/ und /t/): Status 404
// und eine Seite im Rahmen der übrigen Endkunden-Seiten, nicht das leere Gerüst der App. Die Optik ist
// die der 404-Seite des Dashboards (Kopf mit Marke, .view-header „Seite nicht gefunden“ + ein Satz),
// aber ohne Kontomenü und ohne Weg in den Stack. Kein Skript und kein Style im Markup (CSP script-src
// 'self'); die Seite braucht /shared/tokens.css, brand.js, theme.js, links.js und icons.js — das hat
// jede Endkunden-Seite schon. Wirft nie; Markenname und Texte sind entschärft.
//   res: Express-Antwort;  opts.customer: Sie-Form (Standard: du);  opts.brandName: sonst BRAND_NAME/DOMAIN;
//   opts.title/opts.lead: eigene Überschrift bzw. Satz (reiner Text).
const NOT_FOUND_TEXT = {
  customer: "Der Link ist nicht vollständig, abgelaufen oder wurde zurückgezogen. Bitte fragen Sie bei Ihrem Ansprechpartner nach einem neuen Link.",
  staff: "Diese Adresse gibt es nicht (mehr). Vielleicht ist der Link veraltet oder wurde falsch geschrieben.",
};
function notFoundPageHtml({ customer = false, brandName, title = "Seite nicht gefunden", lead } = {}) {
  const brand = brandName == null ? brandNameOf() : String(brandName);
  const text = lead || (customer ? NOT_FOUND_TEXT.customer : NOT_FOUND_TEXT.staff);
  return `<!doctype html>
<html lang="de"${customer ? " data-formal data-theme-auto" : ""} data-no-title>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(pageTitle(title, brand))}</title>
<link rel="stylesheet" href="/shared/tokens.css">
<link rel="stylesheet" href="/shared/branding/brand.css">
<link rel="icon" type="image/svg+xml" href="/shared/branding/favicon.svg">
<script src="/shared/brand.js"></script>
<script src="/shared/theme.js"></script>
<script src="/shared/links.js"></script>
<script src="/shared/icons.js"></script>
</head>
<body>
  <a class="skip-link" href="#main">Zum Hauptinhalt</a>
  <header class="app-header">
    <span class="brand" data-brand="name">${escapeHtml(brand)}</span>
    <nav>
      <button id="theme-toggle" class="icon-btn" aria-label="Dunkles Design umschalten"></button>
    </nav>
  </header>
  <main id="main" class="page-narrow" tabindex="-1">
    <div class="view-header">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(text)}</p>
      </div>
    </div>
  </main>
</body>
</html>`;
}
function sendNotFoundPage(res, opts = {}) {
  let html;
  try {
    html = notFoundPageHtml(opts);
  } catch {
    html = notFoundPageHtml({ customer: !!opts.customer });
  }
  res.status(404);
  res.set("Content-Type", "text/html; charset=utf-8");
  res.set("Cache-Control", "no-store");
  res.set("X-Robots-Tag", "noindex, nofollow");
  return res.send(html);
}

module.exports = { headerUtf8, appLock, appLockHeaders, apiPathGuard, brandNameOf, pageTitle, escapeHtml, notFoundPageHtml, sendNotFoundPage };
