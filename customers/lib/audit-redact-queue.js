// Systemweit endgültig gelöschter Kunde → Details im zentralen Protokoll schwärzen, in ALLEN Apps
// (Paket H1 „Härtung klein“ 2026-10-02, Punkt 3; docs/betrieb/aufbewahrung.md).
//
// purgeCustomerRow (lib/trash.js) trägt die Kennung in die Warteschlange ein — in derselben
// Transaktion wie das Löschen, in der vorhandenen Tabelle meta (Schlüssel audit_redact_pending, JSON-
// Liste der Kennungen; keine eigene Migration nötig). retry() meldet sie settings:
// POST /api/internal/audit/redact mit Dienst-Token (serviceFetch, Absender customers; settings nimmt
// dort kein Übergangs-Geheimnis an und schwärzt für den Kundenstamm alle Apps). Erst nach Bestätigung
// verschwindet der Eintrag; gerade nicht erreichbar → der tägliche Aufräumlauf versucht es erneut
// (wie lib/portal-purge-queue.js). Nur Kennungen, nie Namen. Wirft nie.
"use strict";

const { serviceFetch, signServiceToken } = require("@emha/stack-core/service-auth");
const { plural } = require("@emha/stack-core/plural");
const { getMeta, setMeta } = require("./db");

const KEY = "audit_redact_pending";
const MAX = 1000;
const PATH = "/api/internal/audit/redact";

function pending(db) {
  try {
    const v = JSON.parse(getMeta(db, KEY) || "[]");
    return Array.isArray(v) ? v.filter((s) => typeof s === "string" && s) : [];
  } catch {
    return [];
  }
}

function queue(db, centralId) {
  const id = String(centralId || "").trim();
  if (!id) return;
  const list = pending(db);
  if (list.includes(id)) return;
  list.push(id);
  if (list.length > MAX) console.warn(`customers: mehr als ${MAX} Schwärzungen offen — die ältesten werden nicht mehr gemeldet (settings prüfen)`);
  setMeta(db, KEY, JSON.stringify(list.slice(-MAX)));
}

function unqueue(db, id) {
  setMeta(db, KEY, JSON.stringify(pending(db).filter((x) => x !== id)));
}

function reasonOf(err) {
  return err && /abort|timeout/i.test(`${err.name} ${err.message}`) ? "zeitueberschreitung" : "nicht-erreichbar";
}

// Alle offenen Einträge melden. Liefert ein Promise (Tests warten darauf); Aufrufer im Betrieb dürfen
// es ignorieren.
async function retry(db, { fetchImpl = null, log = console, timeoutMs = 5000 } = {}) {
  let sent = 0;
  let failed = 0;
  let lastError = null;
  const ids = pending(db);
  // Ohne eigenen Dienstschlüssel lehnt settings ab (kein Übergangs-Geheimnis auf diesem Pfad) — dann
  // gar nicht erst anfragen; die Einträge bleiben, bis SERVICE_KEY_CUSTOMERS gesetzt ist.
  if (ids.length && !signServiceToken({ iss: "customers", aud: "settings" })) {
    if (log && log.warn) log.warn(`customers: ${plural(ids.length, "Schwärzung", "Schwärzungen")} im zentralen Protokoll offen — kein Dienstschlüssel (SERVICE_KEY_CUSTOMERS)`);
    return { sent: 0, failed: ids.length, lastError: "kein-dienstschluessel" };
  }
  for (const id of ids) {
    let error = null;
    try {
      const res = await serviceFetch("settings", PATH, {
        method: "POST",
        iss: "customers",
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
        timeoutMs,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ customerCentralId: id }),
      });
      if (!res.ok) error = `http-${res.status}`;
    } catch (err) {
      error = reasonOf(err);
    }
    if (error) {
      failed++;
      lastError = error;
    } else {
      sent++;
      try { unqueue(db, id); } catch { /* nächster Lauf */ }
    }
  }
  if (failed && log && log.warn) log.warn(`customers: ${plural(failed, "Schwärzung", "Schwärzungen")} im zentralen Protokoll noch offen (settings: ${lastError}) — nächster Versuch beim täglichen Aufräumen`);
  return { sent, failed, lastError };
}

module.exports = { queue, retry, pending, KEY, MAX };
