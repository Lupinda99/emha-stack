// Anzeigenamen der Modulgruppen `tool-<slug>`. Welche Gruppen es gibt, liest der Dienst zur
// Laufzeit aus Authentik (alle Gruppen mit Präfix `tool-`); diese Tabelle liefert nur Namen,
// Reihenfolge und den Hinweis, ob das Modul laut Auslieferung ohnehin allen offensteht.
//
// Quelle der Namen: customers/lib/console/modules.js (Shell-Navigation). Quelle von `open`:
// authentik/blueprints/access-control.yaml — dort sind die Policies dieser Module `return True`
// (Zugang für alle Mitarbeiter); die Gruppe steuert bei ihnen Zuständigkeit und
// Benachrichtigungen (z. B. `tickets.new_unassigned` an Mitglieder von tool-tickets).
// Ändert ein Kunde die Policy in Authentik, stimmt der Hinweis nicht mehr — deshalb nur Hinweis,
// keine Logik daran.
"use strict";

const PREFIX = "tool-";
const ADMIN_GROUP = "admins";

const MODULES = [
  { slug: "customers", label: "Kunden", open: true },
  { slug: "tickets", label: "Service Desk", open: true },
  { slug: "doku", label: "Dokumentation", open: false },
  { slug: "know", label: "Wissen", open: false },
  { slug: "runbooks", label: "Runbooks", open: true },
  { slug: "emergency", label: "Notfallhandbuch", open: true },
  { slug: "status", label: "Monitoring", open: true },
  { slug: "go", label: "Kampagnen", open: false },
  { slug: "speak", label: "Ansagen", open: false },
  { slug: "labels", label: "Etiketten", open: true },
  { slug: "lookup", label: "Netzwerkanalyse", open: false },
  { slug: "pass", label: "Passwörter", open: false },
  { slug: "share", label: "Dateiversand", open: false },
  { slug: "convert", label: "Umwandeln", open: false },
  { slug: "sites", label: "Websites", open: false },
];

// Aus den Authentik-Gruppen die Modulliste bauen: bekannte zuerst in fester Reihenfolge, dann
// unbekannte `tool-*`-Gruppen alphabetisch mit dem Slug als Namen.
function modulesFromGroups(groups) {
  const bySlug = new Map();
  for (const g of groups || []) {
    if (typeof g.name !== "string" || !g.name.startsWith(PREFIX)) continue;
    const slug = g.name.slice(PREFIX.length);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) continue;
    bySlug.set(slug, g);
  }
  const out = [];
  for (const m of MODULES) {
    const g = bySlug.get(m.slug);
    if (!g) continue;
    out.push({ slug: m.slug, label: m.label, open: m.open, group: g.name, groupPk: g.pk });
    bySlug.delete(m.slug);
  }
  for (const slug of [...bySlug.keys()].sort()) {
    const g = bySlug.get(slug);
    out.push({ slug, label: slug, open: false, group: g.name, groupPk: g.pk });
  }
  return out;
}

module.exports = { MODULES, PREFIX, ADMIN_GROUP, modulesFromGroups };
