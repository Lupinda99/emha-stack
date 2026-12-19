// completeness.js — Doku-Reifegrad: reine Bewertungsfunktion ohne Datenbankzugriff.
//
// `assess(facts)` bekommt eine Handvoll bereits gezählter Fakten — die eigentlichen SQL-Abfragen
// laufen in einer eigenen Route (`GET /api/customers/:id/completeness`, späterer Task) und übergeben
// hier nur noch Zahlen/Booleans. Bewusst eine reine Funktion (keine DB, keine Seiteneffekte): sie
// lässt sich damit ohne TEST_DB mit `node --test` prüfen — gleiches Muster wie `lib/alive-customer.js`
// — und der Task, der die Fakten sammelt, kann sie unverändert aufrufen. Das Ergebnis füllt die
// Kachel „Doku-Reifegrad NN %" auf dem Kunden-Dashboard (aufklappbare Liste ✓/✗ + Hinweis + Link zum
// Reiter) und das Badge in der Kundenliste.
//
// Prüfungen, Gewichte (Summe 100) und Schwellwerte aus Spec §6.2.
"use strict";

const WEIGHTS = {
  networkBasics: 15,
  domainAdmin: 10,
  backup: 10,
  providers: 10,
  devices: 5,
  devicesLocation: 10,
  devicesIp: 5,
  users: 5,
  licensesExpiry: 10,
  documentsOrRacks: 5,
  contacts: 5,
  overdue: 10,
};

// Schwellwerte der Quoten-Prüfungen ("≥ 90 %" / "≥ 80 %", Spec §6.2).
const LOCATION_QUOTA = 0.9;
const IP_QUOTA = 0.8;
const LICENSE_EXPIRY_QUOTA = 0.9;

// Eine Quote braucht eine Basis > 0, sonst wäre "0 von 0" rechnerisch 100 % — genau das will die
// Prüfung nicht zeigen. `null` heißt hier "keine Basis vorhanden", die Aufrufer entscheiden pro
// Prüfung, welchen Hinweistext sie dafür anzeigen (z. B. "noch keine Geräte").
function quota(numerator, denominator) {
  if (!denominator) return null;
  return numerator / denominator;
}

function normalizeLocations(locations) {
  return Array.isArray(locations) ? locations : [];
}

// Standort-Prüfungen: ok nur, wenn es mindestens einen Standort gibt UND ALLE Standorte die
// genannten Felder haben. Bewusst kein Durchschnitt/keine Quote: bei "9 von 10 Standorten
// vollständig" würde eine Quote die eine Lücke im Rauschen verschwinden lassen, dabei ist gerade der
// eine unvollständige Standort im Notfall der, der fehlt.
function allLocationsHave(locations, fields) {
  return locations.length > 0 && locations.every((loc) => fields.every((f) => Boolean(loc && loc[f])));
}

function assess(facts) {
  const f = facts || {}; // fehlende Fakten (auch `assess()` ganz ohne Argument) werfen nie
  const locations = normalizeLocations(f.locations);

  const providers = Number(f.providers) || 0;
  const devices = Number(f.devices) || 0;
  // Schrankgeräte ohne Doku-Datensatz (Design-Welle 5, TX-05): sie sind Geräte und zählen mit. Standort und IP kennen sie nicht;
  // die Quoten bleiben deshalb auf den dokumentierten Geräten, und der Hinweis sagt, was zu tun ist.
  const rackOnly = Number(f.rack_only_devices) || 0;
  const rackOnlyHint = `${rackOnly} ${rackOnly === 1 ? "Schrankgerät ist" : "Schrankgeräte sind"} vorhanden, aber noch nicht als Gerät übernommen`;
  const users = Number(f.users) || 0;
  const licenses = Number(f.licenses) || 0;
  const documents = Number(f.documents) || 0;
  const racks = Number(f.racks) || 0;
  const overdue = Number(f.overdue) || 0;

  const devicesLocationQuota = quota(Number(f.devices_with_location) || 0, devices);
  const devicesIpQuota = quota(Number(f.devices_with_ip) || 0, devices);
  const licensesExpiryQuota = quota(Number(f.licenses_with_expiry) || 0, licenses);

  // Ob für diesen Kunden überhaupt schon irgendetwas dokumentiert ist — nur für die
  // "keine überfälligen Fristen"-Prüfung gebraucht: bei einem komplett leeren, unbearbeiteten Kunden
  // ist "0 überfällig" keine erbrachte Leistung, sondern schlicht nichts erfasst. Ohne diese
  // Ausnahme bekäme ein brandneuer Kunde allein durch Abwesenheit von Fristen 10 der 100 Punkte
  // geschenkt, und ein "leerer Kunde" käme nie auf Score 0.
  const hasAnyData =
    locations.length > 0 ||
    providers > 0 ||
    devices > 0 ||
    rackOnly > 0 ||
    users > 0 ||
    licenses > 0 ||
    documents > 0 ||
    racks > 0 ||
    Boolean(f.has_contacts);

  const checks = [
    {
      key: "network-basics",
      label: "Netzwerk-Grunddaten je Standort",
      ok: allLocationsHave(locations, ["has_ip_range", "has_gateway", "has_dns"]),
      weight: WEIGHTS.networkBasics,
      hint: "IP-Bereich, Gateway und DNS für jeden Standort eintragen",
      tab: "network-overview",
    },
    {
      key: "domain-admin",
      label: "Domäne und Domänen-Admin je Standort",
      ok: allLocationsHave(locations, ["has_domain", "has_domain_admin"]),
      weight: WEIGHTS.domainAdmin,
      hint: "Domäne und Domänen-Admin für jeden Standort eintragen",
      tab: "network-overview",
    },
    {
      key: "backup",
      label: "Backup dokumentiert",
      ok: allLocationsHave(locations, ["has_backup"]),
      weight: WEIGHTS.backup,
      hint: "Backup-Lösung für jeden Standort eintragen",
      tab: "network-overview",
    },
    {
      key: "providers",
      label: "Provider-Zugang vorhanden",
      ok: providers >= 1,
      weight: WEIGHTS.providers,
      hint: "Mindestens einen Zugang mit Kategorie Provider anlegen",
      tab: "access-credentials",
    },
    {
      key: "devices",
      label: "Geräte dokumentiert",
      ok: devices + rackOnly >= 1,
      weight: WEIGHTS.devices,
      hint: "Mindestens ein Gerät anlegen",
      tab: "general-devices",
    },
    {
      key: "devices-location",
      label: "Geräte mit Standort verknüpft",
      ok: devicesLocationQuota !== null && devicesLocationQuota >= LOCATION_QUOTA,
      weight: WEIGHTS.devicesLocation,
      hint: devices === 0 ? (rackOnly > 0 ? rackOnlyHint : "noch keine Geräte") : "Mindestens 90 % der Geräte einem Standort zuordnen",
      tab: "general-devices",
    },
    {
      key: "devices-ip",
      label: "Geräte mit IP-Adresse",
      ok: devicesIpQuota !== null && devicesIpQuota >= IP_QUOTA,
      weight: WEIGHTS.devicesIp,
      hint: devices === 0 ? (rackOnly > 0 ? rackOnlyHint : "noch keine Geräte") : "Mindestens 80 % der Geräte mit IP-Adresse pflegen",
      tab: "general-devices",
    },
    {
      key: "users",
      label: "Benutzer dokumentiert",
      ok: users >= 1,
      weight: WEIGHTS.users,
      hint: "Mindestens einen Benutzer anlegen",
      tab: "users",
    },
    {
      key: "licenses-expiry",
      label: "Lizenzen mit Ablaufdatum",
      ok: licensesExpiryQuota !== null && licensesExpiryQuota >= LICENSE_EXPIRY_QUOTA,
      weight: WEIGHTS.licensesExpiry,
      hint: licenses === 0 ? "noch keine Lizenzen" : "Mindestens 90 % der Lizenzen mit Ablaufdatum pflegen",
      tab: "licenses",
    },
    {
      key: "documents-or-racks",
      label: "Dokument oder Schrank vorhanden",
      ok: documents >= 1 || racks >= 1,
      weight: WEIGHTS.documentsOrRacks,
      hint: "Mindestens ein Dokument oder einen Schrank anlegen",
      tab: "documents",
    },
    {
      key: "contacts",
      label: "Ansprechpartner dokumentiert",
      ok: Boolean(f.has_contacts),
      weight: WEIGHTS.contacts,
      hint: "Ansprechpartner im Dokument „Kontakte“ eintragen",
      tab: "documents",
    },
    {
      key: "overdue",
      label: "Keine überfälligen Fristen",
      ok: hasAnyData && overdue === 0,
      weight: WEIGHTS.overdue,
      hint: hasAnyData ? "Überfällige Lizenzen, Domains oder Zertifikate erneuern" : "noch nichts erfasst",
      tab: "licenses",
    },
  ];

  const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
  const okWeight = checks.reduce((sum, c) => sum + (c.ok ? c.weight : 0), 0);
  const score = totalWeight > 0 ? Math.round((100 * okWeight) / totalWeight) : 0;

  return { score, checks };
}

module.exports = { assess };
