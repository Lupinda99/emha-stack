// Signierter Kontext fürs Kundenportal (Review 2026-09-24, Befund 2). Ersetzt die früheren
// Klartext-Header X-Portal-Customer/-Contact/-Scope, die tickets ungeprüft übernahm -- ein
// kompromittiertes Portal hätte sie frei erfinden können. Stattdessen stellt customers beim
// Live-Check (GET /api/internal/portal/contacts/:id, lib/portal-internal.js) eine kurzlebige,
// HMAC-signierte Bestätigung aus. Das Portal reicht sie nur unverändert durch (lib/tickets-
// client.js, Header X-Portal-Context); tickets verifiziert sie selbst mit demselben Geheimnis.
//
// Eigenes Geheimnis PORTAL_CONTEXT_SECRET -- NUR customers (signiert) und die Apps, die Inhalte
// fürs Portal liefern (prüfen: tickets, seit der Tiefe-Runde portal-inhalte auch know, runbooks,
// emergency) kennen es, nicht das Portal selbst (sonst könnte ein kompromittiertes Portal sich
// seinen eigenen Kontext ausstellen).
//
// KANONISCHE DATEI: byteidentische Kopien liegen unter tickets/, know/, runbooks/, emergency/ und
// (seit P9 portal-eins) status/ und share/lib/portal-context.js
// (customers/test/portal-context-copy.test.js wacht darüber). Nie eine Kopie allein ändern.
//
// Format: base64url(JSON-Nutzlast) + "." + HMAC-SHA256(Nutzlast, Geheimnis) in Hex. Keine
// bestehende JWT-Bibliothek nötig (keine npm-Abhängigkeit) -- die Nutzlast ist winzig und fest.
"use strict";
const crypto = require("crypto");

const MAX_TTL_MS = 60 * 1000;
const DEFAULT_TTL_MS = 30 * 1000;
const MAX_TOKEN_LEN = 2000;

function b64urlEncode(str) {
  return Buffer.from(str, "utf8").toString("base64url");
}
function b64urlDecode(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

function hmac(secret, payloadB64) {
  return crypto.createHmac("sha256", String(secret || "")).update(payloadB64, "utf8").digest("hex");
}

const MAX_NAME_LEN = 200;
const MAX_EMAIL_LEN = 254;
const MAX_SECTIONS = 20;
const SECTION_RE = /^[a-z][a-z0-9-]{0,31}$/;

// P9 portal-eins: freigeschaltete Portal-Abschnitte (customers.portal_sections_json, z. B.
// ["status", "files"]). Nur Kurznamen, keine Doppelten -- was nicht passt, fällt weg.
function cleanSections(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const s of list) {
    if (typeof s === "string" && SECTION_RE.test(s) && !out.includes(s)) out.push(s);
    if (out.length >= MAX_SECTIONS) break;
  }
  return out;
}

// Stellt einen neuen Kontext aus. `ttlMs` höchstens MAX_TTL_MS (Vorgabe entscheidungsgemäß 60 s,
// siehe Review-Beschluss) -- der Token lebt nur den einen Augenblick zwischen dem Live-Check in
// customers und dem unmittelbar folgenden Aufruf von portal an tickets.
//
// Kundenportal Schritt 3 ("Antworten"): `name` (der Kontaktname) reist seit hier mit -- tickets
// braucht ihn als Autor einer Portal-Antwort ("Autor = Kontaktname", Spec Schritt 3). Das Portal
// selbst sieht den Namen nie zusätzlich, er steckt nur in der signierten, kurzlebigen Nutzlast, die
// es ohnehin nur durchreicht.
//
// P9 portal-eins: `sections` (Liste der freigeschalteten Portal-Abschnitte) reist ebenso nur hier
// mit -- die Ziel-App (status, share) prüft ihren Abschnitt selbst im signierten Kontext, nie in
// einer Angabe des Portals.
function sign({ contactCentralId, customerCentralId, scope, portalEnabledAt = null, name = null, email = null, sections = [] }, secret, { ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  if (!secret) return null;
  const exp = now + Math.min(Math.max(1, ttlMs), MAX_TTL_MS);
  const payload = {
    contactCentralId, customerCentralId, scope, portalEnabledAt,
    name: name ? String(name).slice(0, MAX_NAME_LEN) : null,
    // Bugfix 2026-09-24, Befund 4: reist wie `name` NUR in dieser kurzlebigen, signierten
    // Nutzlast mit -- tickets braucht sie fuer Melder/E-Mail eines im Portal angelegten Tickets
    // ("Kunde/Kontakt aus dem Rumpf wird nie uebernommen").
    email: email ? String(email).slice(0, MAX_EMAIL_LEN) : null,
    sections: cleanSections(sections),
    exp,
  };
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const sig = hmac(secret, payloadB64);
  return `${payloadB64}.${sig}`;
}

// Prüft einen Kontext-Token: Format, Signatur (zeitkonstant), Ablauf, Pflichtfelder. Liefert bei
// jeder Form von "ungültig" schlicht `null` -- der Aufrufer behandelt das wie "kein Kontext" (404),
// nie mit einer unterschiedlichen Fehlermeldung (kein Seitenkanal für "fast richtig").
function verify(token, secret, { now = Date.now() } = {}) {
  if (!secret || typeof token !== "string" || !token || token.length > MAX_TOKEN_LEN) return null;
  const dot = token.indexOf(".");
  if (dot === -1) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const want = hmac(secret, payloadB64);
  const gotBuf = Buffer.from(sig);
  const wantBuf = Buffer.from(want);
  if (gotBuf.length !== wantBuf.length || !crypto.timingSafeEqual(gotBuf, wantBuf)) return null;
  let payload;
  try {
    payload = JSON.parse(b64urlDecode(payloadB64));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const { contactCentralId, customerCentralId, scope, exp } = payload;
  if (typeof contactCentralId !== "string" || !contactCentralId) return null;
  if (typeof customerCentralId !== "string" || !customerCentralId) return null;
  if (scope !== "own" && scope !== "all") return null;
  if (!Number.isFinite(exp) || exp <= now) return null;
  if (payload.portalEnabledAt != null && !Number.isFinite(payload.portalEnabledAt)) return null;
  if (payload.name != null && typeof payload.name !== "string") return null;
  if (payload.email != null && typeof payload.email !== "string") return null;
  // Fehlt das Feld (Aussteller vor P9), gilt „kein Abschnitt freigeschaltet“; ist es keine Liste,
  // stimmt mit der Nutzlast etwas nicht -- wie jedes andere kaputte Pflichtfeld: ungültig.
  if (payload.sections != null && !Array.isArray(payload.sections)) return null;
  return {
    contactCentralId,
    customerCentralId,
    scope,
    portalEnabledAt: Number.isFinite(payload.portalEnabledAt) ? payload.portalEnabledAt : null,
    name: typeof payload.name === "string" ? payload.name.slice(0, MAX_NAME_LEN) : null,
    email: typeof payload.email === "string" ? payload.email.slice(0, MAX_EMAIL_LEN) : null,
    sections: cleanSections(payload.sections),
  };
}

// P9 portal-eins: ist der Abschnitt `name` in einem (schon verifizierten) Kontext freigeschaltet?
// Ohne Kontext immer nein -- die Ziel-App antwortet dann mit 404 wie bei jedem fremden Pfad.
function hasSection(ctx, name) {
  return !!ctx && Array.isArray(ctx.sections) && ctx.sections.includes(name);
}

module.exports = { sign, verify, hasSection, MAX_TTL_MS };
