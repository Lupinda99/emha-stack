"use strict";
// AttentionItem-Aufbereitung für GET /api/internal/attention (Ops-Console-Vertrag 2.1/2.2): reine,
// DB-freie Formkonvertierung, damit sie ohne Postgres testbar ist -- server.js liefert die
// Roh-Zeilen aus derselben Fälligkeits-Abfrage, die auch /api/entries-review-due nutzt (überfällige
// Prüfung), nur mit LIMIT 10 und den Kundenspalten dazu.
//
// Severity ist immer "info": eine überfällige Prüfung ist kein Ausfall und kein Fehler, nur ein
// Hinweis, dass jemand nochmal draufschauen sollte (Vertrag: "info, max 10").
const ATTENTION_LIMIT = 10;

function entryDeepLink(publicBaseUrl, entryId) {
  const base = String(publicBaseUrl || "").replace(/\/+$/, "");
  return `${base}/?entry=${encodeURIComponent(String(entryId))}`;
}

// rows: { id, title, customer, customer_central_id, due_since } -- älteste Fälligkeit zuerst
// (server.js sortiert per ORDER BY due_since ASC), hier nur noch auf ATTENTION_LIMIT gekappt, falls
// der Aufrufer selbst kein LIMIT gesetzt hat.
function buildAttentionItems(rows, publicBaseUrl) {
  return (rows || []).slice(0, ATTENTION_LIMIT).map((r) => {
    const url = entryDeepLink(publicBaseUrl, r.id);
    return {
      id: `know:${r.id}`,
      severity: "info",
      module: "know",
      customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer || "" } : null,
      object: { type: "entry", label: r.title, url },
      problem: "Prüfung fällig",
      since: new Date(r.due_since).toISOString(),
      impact: null,
      // owner/ownerName (2026-09-22, Review-Runde 1, Fachlogik Befund 2/Vertrag 2.1: owner ist der
      // Username für den "Nur meine"-Filter, ownerName die Anzeigeform): eine überfällige Prüfung
      // ist niemandem zugewiesen, beide bleiben null -- kein Verwechslungsrisiko wie bei
      // tickets/customers, know hatte vorher nur `owner`, jetzt beide Felder für den Vertrag.
      owner: null,
      ownerName: null,
      action: { label: "Prüfen", url },
      // Vertrag 2.3 (Heute-Runde 2026-09-26): seit wann die Prüfung fällig ist.
      kind: "pruefung",
      dueAt: new Date(r.due_since).toISOString(),
    };
  });
}

module.exports = { ATTENTION_LIMIT, buildAttentionItems, entryDeepLink };
