"use strict";

const { checkedByStatus } = require("./status-reconcile");

// Kachel „Netzwerkanalyse“ in der Kundenakte (Tiefe-Paket lookup-go-tiefe, L-3). Der Kundenstamm
// fragt GET /api/internal/customers/:centralId/summary (customers/lib/cockpit.js) und bekommt
// Zeilen im Vertrag von customers/lib/console/fanout.js (label, value, url, kind, severity).
//
// Reine Funktion: Eingabe sind die Watchlist-Einträge DIESES Kunden und die Verlaufszahlen.

const DAY_MS = 86400000;

// Ablauf-Befund eines Watchlist-Eintrags in Tagen (Zertifikat oder Domain), sonst null.
function daysLeft(e) {
  if (e.ssl && Number.isFinite(e.ssl.daysRemaining)) return e.ssl.daysRemaining;
  if (e.domainExpiry && Number.isFinite(e.domainExpiry.daysRemaining)) return e.domainExpiry.daysRemaining;
  return null;
}

function buildCustomerSummary({ centralId, entries, stats, baseUrl, periodDays = 30 }) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const q = `?customer=${encodeURIComponent(centralId)}`;
  // Ein in status pausierter Monitor zählt als eigene Prüfung (L-9, lib/status-reconcile.js).
  const inStatus = entries.filter(checkedByStatus).length;
  const own = entries.filter((e) => !checkedByStatus(e));
  const expiring = own.filter((e) => {
    const d = daysLeft(e);
    return e.error || (d != null && d <= 30);
  }).length;
  const items = [];
  if (entries.length) {
    items.push({
      kind: "count",
      label: "Watchlist-Einträge",
      value: entries.length,
      url: `${root}/${q}#watchlist`,
      // Schlüssel des Dienstvertrags (Kundenakte-Fan-out, docs/module/lookup.md) — kein Anzeigetext, bleibt wie er ist.
      meta: { "in status": inStatus },
    });
  }
  if (expiring) {
    items.push({ kind: "alarm", label: "Ablauf oder Fehler (Watchlist)", value: expiring, severity: "warning", url: `${root}/${q}#watchlist` });
  }
  items.push({
    kind: "count",
    label: `Prüfungen (${periodDays} Tage)`,
    value: stats.checks,
    url: `${root}/${q}#history`,
    ...(stats.findings ? { meta: { "mit Befund": stats.findings } } : {}),
  });
  if (stats.last) {
    const when = new Date(stats.last.timestamp).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });
    items.push({
      kind: "activity",
      label: `Letzte Prüfung: ${stats.last.host}`,
      value: `${when} · ${stats.last.summary || stats.last.type}`,
      url: `${root}/${q}#history`,
    });
  }
  return { items };
}

module.exports = { buildCustomerSummary, daysLeft, DAY_MS };
