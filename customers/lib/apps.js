// Die Apps, die in der Kundenakte eine Cockpit-Kachel bekommen. Der Kundenstamm fragt jede von
// ihnen über das Docker-Netz `edge` unter ihrem Dienstnamen nach einer Zusammenfassung zu diesem Kunden:
//
//   GET http://<slug>:3000/api/internal/customers/<centralId>/summary
//   Header: X-Service-Token (lib/service-auth.js; Übergang: CUSTOMERS_INTERNAL_SECRET)
//   Antwort: { items: [{ kind: "count", label: "Offene Tickets", value: 3, url: "https://tickets.<domain>/…" }] }
//
// Die App kennt den Kunden über ihre Spalte `central_id`. Antwortet sie nicht, fehlerhaft oder zu
// langsam, zeigt die Kachel "nicht erreichbar" — nie ein Fehler der ganzen Seite.
//
// Die Rechte- und Fähigkeitentabelle der Operations Console steht in lib/console/modules.js;
// diese Liste hier ist nur die Reihenfolge der Kacheln in der Kundenakte.
"use strict";

const COCKPIT_APPS = [
  { slug: "tickets", label: "Service Desk" },
  { slug: "doku", label: "Dokumentation" },
  { slug: "status", label: "Monitoring" },
  { slug: "runbooks", label: "Runbooks" },
  { slug: "emergency", label: "Notfallhandbuch" },
  { slug: "know", label: "Wissen" },
  { slug: "go", label: "Kampagnen" },
  // speak hat seit dem 21.09. einen funktionierenden summary-Endpunkt (speak/server.js), war
  // aber nie verdrahtet (Architektur Z6).
  { slug: "speak", label: "Ansagen" },
  // Ausbau-Runde 2026-09-24 "Rückverweise": share bekam noch nie eine Kundenstamm-Anbindung --
  // die Kachel zeigt die Zahl aktiver Freigaben dieses Kunden (share/server.js summary-Route).
  { slug: "share", label: "Dateiversand" },
  // Tiefe-Paket lookup-go-tiefe (L-3): Watchlist-Einträge und Prüfungen der letzten 30 Tage je Kunde.
  { slug: "lookup", label: "Netzwerkanalyse" },
];

function summaryPath(centralId) {
  return `/api/internal/customers/${encodeURIComponent(centralId)}/summary`;
}

function summaryUrl(slug, centralId) {
  return `http://${slug}:3000${summaryPath(centralId)}`;
}

function appBySlug(slug) {
  return COCKPIT_APPS.find((a) => a.slug === slug) || null;
}

module.exports = { COCKPIT_APPS, summaryUrl, summaryPath, appBySlug };
