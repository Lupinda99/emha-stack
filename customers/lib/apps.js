// Die Apps, die in der Kundenakte eine Cockpit-Kachel bekommen. Der Kundenstamm fragt jede von
// ihnen im Docker-Netz `web` unter ihrem Dienstnamen nach einer Zusammenfassung zu diesem Kunden:
//
//   GET http://<slug>:3000/api/internal/customers/<centralId>/summary
//   Header: X-Internal-Auth: <CUSTOMERS_INTERNAL_SECRET>
//   Antwort: { items: [{ label: "Offene Tickets", value: 3, url: "https://tickets.<domain>/…" }] }
//
// Die App kennt den Kunden über ihre Spalte `central_id`. Antwortet sie nicht, fehlerhaft oder zu
// langsam, zeigt die Kachel "nicht erreichbar" — nie ein Fehler der ganzen Seite.
"use strict";

const COCKPIT_APPS = [
  { slug: "tickets", label: "Service Desk" },
  { slug: "doku", label: "Dokumentation" },
  { slug: "status", label: "Monitoring" },
  { slug: "runbooks", label: "Runbooks" },
  { slug: "emergency", label: "Notfallkarte" },
  { slug: "know", label: "Wissen" },
  { slug: "go", label: "Kampagnen" },
];

function summaryUrl(slug, centralId) {
  return `http://${slug}:3000/api/internal/customers/${encodeURIComponent(centralId)}/summary`;
}

function appBySlug(slug) {
  return COCKPIT_APPS.find((a) => a.slug === slug) || null;
}

module.exports = { COCKPIT_APPS, summaryUrl, appBySlug };
