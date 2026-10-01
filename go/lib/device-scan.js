"use strict";

// Kurzadresse für Geräte-Etiketten: GET /d/<token> leitet auf die Scan-Seite in doku
// (https://doku.<DOMAIN>/?scan=<token>#/scan/<token>). Der QR-Code auf dem labels-Aufkleber trägt nur diese
// Adresse — eine opake ID, kein Kunden- oder Gerätename, keine Zugangsdaten — und bleibt dadurch
// klein und lesbar.
//
// Bewusst keine Datenbank und kein Tracking: go ist sonst ein Kampagnen-Werkzeug mit Treffern und
// Besuchern, für ein Gerät am Rack wäre das fachlich wie datenschutzrechtlich falsch. Diese Route
// prüft nur das Muster und leitet weiter. Ob es das Gerät gibt und ob jemand es sehen darf,
// entscheidet doku hinter dem Login (Authentik); ein erratener Token führt dort höchstens zu
// „Nicht gefunden".
//
// Öffentlich erreichbar wie die Kurzcodes (Caddy: der Sammel-handle des go-Hosts, ohne
// forward_auth). Der Domain-Teil kommt aus der Umgebung, nie fest im Code.

const { DOMAIN } = require("./util");
const { notFoundPage } = require("./pages");

// 16 Zufallsbytes als base64url ohne Auffüllung = 22 Zeichen (doku Migration 062).
const SCAN_TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

function isScanToken(value) {
  return typeof value === "string" && SCAN_TOKEN_RE.test(value);
}

// Der Token steht zweimal in der Adresse: als Hash-Route (#/scan/<token>, die doku-Ansicht) und als
// Query (?scan=<token>). Beim Anmelden über Authentik geht der #-Teil verloren (der Server sieht ihn nie),
// die Query kommt mit zurück — doku macht dann daraus wieder #/scan/<token>. Wer schon angemeldet ist,
// landet direkt auf der Scan-Seite.
function scanTarget(domain, token) {
  return `https://doku.${domain}/?scan=${token}#/scan/${token}`;
}

function scanRedirect({ domain = DOMAIN } = {}) {
  return (req, res) => {
    // Nie in Zwischenspeichern oder Suchindizes halten. Referrer-Policy setzt Caddy am go-Host
    // (security_headers, strict-origin-when-cross-origin: an doku geht höchstens der Ursprung, nie
    // der Pfad mit dem Token) — ein zweiter Header hier ergäbe zwei Werte (Live-Befund Welle B).
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex, nofollow");
    const token = req.params.token;
    if (!isScanToken(token)) return res.status(404).type("html").send(notFoundPage());
    return res.redirect(302, scanTarget(domain, token));
  };
}

function mountDeviceScan(app, options) {
  app.get("/d/:token", scanRedirect(options));
}

module.exports = { SCAN_TOKEN_RE, isScanToken, scanTarget, scanRedirect, mountDeviceScan };
