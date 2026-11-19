"use strict";
// customersInternal -- Hilfsbausteine für die beiden internen Endpunkte, die der zentrale
// Kundenstamm (`customers`) bzw. tickets bei know abrufen: das Cockpit (`/summary`) und die
// KB-Treffervorschläge (`/search`). Siehe docs/superpowers/specs/2026-09-21-kundenstamm-design.md
// ("Kunden-Cockpit") und den Integrations-Auftrag, Variante B Punkt 3.
//
// Reine, DB-freie Bausteine hier (Auth-Middleware, WHERE-Klausel, Deep-Link-URLs), damit sie ohne
// Postgres testbar sind (siehe test/customersInternal.test.js) -- die eigentlichen pool.query()-
// Aufrufe bleiben in server.js.

const serviceAuth = require("@emha/stack-core/service-auth");

// Eigene Prüfung NUR gegen CUSTOMERS_INTERNAL_SECRET (nicht gegen das INTERNAL_SECRET dieser App
// selbst) -- der Kundenstamm kennt ausschließlich dieses eine, stackweite Geheimnis. Muss in
// server.js VOR der allgemeinen Internal-Auth-Sperre registriert werden UND für /api/internal/*
// die Antwort selbst abschließen (nie next() an die allgemeine Sperre durchreichen), sonst würde
// diese zusätzlich noch das app-eigene INTERNAL_SECRET verlangen, das der Kundenstamm nicht kennt.
//
// Fehlt CUSTOMERS_INTERNAL_SECRET in der Umgebung, antwortet JEDER Pfad unter /api/internal/* mit
// 404 (der Endpunkt existiert dann praktisch nicht) statt mit 403 -- eine falsch/gar nicht
// konfigurierte Installation soll nicht verraten, dass es diese Route überhaupt gibt.
//
// Seit Paket service-auth (2026-10-01) zuerst ein Dienst-Token (lib/service-auth.js); `allowFor(req)`
// nennt die erlaubten Absender je Pfad (undefined = jede App aus SERVICE_PUBKEYS). Das Geheimnis
// ist nur noch Übergang (im strikten Betrieb — Standard — abgelehnt).
function createInternalAuthMiddleware(secret, allowFor = () => undefined) {
  return function internalAuth(req, res, next) {
    if (serviceAuth.authenticateService(req, { app: "know", allow: allowFor(req), legacy: secret }).ok) return next();
    if (!secret) return res.status(404).end();
    return res.status(403).type("text/plain").send("Forbidden");
  };
}

// Wer welchen internen Pfad aufruft (Kanten-Tabelle, Inventar 2026-10-01); Pfad relativ zu /api/internal.
const INTERNAL_CALLERS = [
  [/^\/customers\/[^/]+\/summary\/?$/, ["customers"]],
  [/^\/search\/?$/, ["tickets", "doku"]],
  [/^\/assistant\/?$/, ["doku"]],
  [/^\/console-search\/?$/, ["customers"]],
  [/^\/attention\/?$/, ["customers"]],
  [/^\/entries\/from-ticket\/?$/, ["tickets"]],
  // Welle A (2026-10-01): Chip „Verknüpft" (P4), Aktionskatalog des Assistenten (P5) und die Outbox
  // des Ereignis-Rückgrats (P2, Karte „Ereignisse" über customers) — alle nur vom Kundenstamm.
  [/^\/related\/?$/, ["customers"]],
  [/^\/assistant-catalog\/?$/, ["customers"]],
  [/^\/events\/outbox-(status|retry)\/?$/, ["customers"]],
  // Welle C: das zentrale Protokoll (P12) holt nur settings ab, das Export-Paket der Kundenakte
  // (P13) nur der Kundenstamm.
  [/^\/audit-export\/?$/, ["settings"]],
  [/^\/export\/?$/, ["customers"]],
];
function internalCallersFor(req) {
  const hit = INTERNAL_CALLERS.find(([re]) => re.test(req.path));
  return hit ? hit[1] : undefined;
}

// Zählt Einträge, die zu einem Kunden gehören: entweder schon über `customer_central_id`
// verknüpft, oder (wenn der Aufrufer den aktuellen Kundennamen mitschickt) noch per reinem
// Freitextnamen -- ältere/nicht neu gespeicherte Einträge tragen central_id sonst nie. `name` ist
// bewusst optional: der generische Cockpit-Aufruf aus dem Kundenstamm (design.md) schickt nur die
// centralId, kein `name`-Query-Parameter -- ohne ihn zählt ausschließlich die central_id-Spalte.
// `centralId` darf seit K1 (2026-09-26) auch eine Liste sein: der Kunde samt zusammengeführter
// Quellkunden, deren Kennung ältere Einträge noch tragen.
function buildSummaryWhere(centralId, name) {
  if (Array.isArray(centralId)) {
    const ids = centralId.map((v) => String(v || "").trim()).filter(Boolean);
    const n = String(name || "").trim();
    return n
      ? { sql: "(customer_central_id = ANY($1::text[]) OR (customer_central_id IS NULL AND lower(trim(customer)) = lower(trim($2))))", params: [ids, n] }
      : { sql: "customer_central_id = ANY($1::text[])", params: [ids] };
  }
  const id = String(centralId || "").trim();
  const trimmedName = String(name || "").trim();
  if (!trimmedName) {
    return { sql: "customer_central_id = $1", params: [id] };
  }
  return {
    sql: "(customer_central_id = $1 OR lower(trim(customer)) = lower(trim($2)))",
    params: [id, trimmedName],
  };
}

// Deep-Link ins Frontend fürs Cockpit: know hat keine Hash-Route je Kunde, deshalb ein
// Query-Parameter, den public/app.js beim Laden liest und auf den Kundenfilter anwendet (siehe
// dort, applyDeepLinkFromLocation). `name` bevorzugt (matcht den bestehenden textbasierten Filter
// direkt).
//
// 2026-09-22 (Ops-Console-Vertrag 1.1, Punkt 4): die verbindliche Deep-Link-Konvention ist
// überall `?customer=<centralId>` (uuid), nicht mehr ein eigenes `?customerCentralId=`-Feld --
// jede App erkennt am Wert selbst, ob es eine uuid (central_id) oder ein Freitextname ist (siehe
// isUuidLike in public/consoleLink.js). `?customerCentralId=` bleibt in app.js als Alt-Parameter
// zusätzlich lesbar, für längst verschickte/gespeicherte Links.
function summaryUrl(publicBaseUrl, centralId, name) {
  const base = String(publicBaseUrl || "").replace(/\/+$/, "");
  const trimmedName = String(name || "").trim();
  const qs = trimmedName
    ? `customer=${encodeURIComponent(trimmedName)}`
    : `customer=${encodeURIComponent(String(centralId || ""))}`;
  return `${base}/?${qs}`;
}

// Deep-Link zu einem einzelnen Treffer (KB-Vorschläge in tickets): öffnet den Eintrag direkt beim
// Laden (siehe applyDeepLinkFromLocation/openDetail in public/app.js).
function searchEntryUrl(publicBaseUrl, entryId) {
  const base = String(publicBaseUrl || "").replace(/\/+$/, "");
  return `${base}/?entry=${encodeURIComponent(String(entryId))}`;
}

module.exports = { createInternalAuthMiddleware, internalCallersFor, buildSummaryWhere, summaryUrl, searchEntryUrl };
