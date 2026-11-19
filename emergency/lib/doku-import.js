// „Aus doku übernehmen" (Paket K, 2026-09-24, docs/module/emergency.md „doku-Übernahme"): holt
// Fakten aus doku (GET /api/internal/customers/:centralId/emergency-facts, Geheimnis
// CUSTOMERS_INTERNAL_SECRET wie beim Kundenstamm-Abgleich — kein neues Geheimnis), formt sie in
// Kandidaten für die Tabellen `contacts`/`systems` um und vergleicht sie mit dem, was hier schon
// steht (erkannt am doku-Schlüssel `source_key`, siehe lib/db.js Migration 3).
//
// K2 (2026-09-24, Live-Test-Befund): `facts.contacts` kommt seither aus dem zentralen Kundenstamm
// (nicht mehr aus dem Domänen-Admin-Konto je Standort) und trägt Telefon/Telefon (alt)/E-Mail/
// Hauptkontakt mit — siehe buildCandidates unten.
//
// Reine Logik, keine Datenbankzugriffe außer den beiden übergebenen Zeilenlisten (existingContacts/
// existingSystems) — dieselbe Trennung wie doku/central-customers.js: server.js lädt, diese Datei
// entscheidet, api.test.js prüft die Entscheidung ohne echte SQLite-Datei.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

const crypto = require("crypto");

const DEFAULT_TIMEOUT_MS = 4000;

class DokuUnavailableError extends Error {
  constructor(message, cause) {
    super(message || "doku nicht erreichbar");
    this.name = "DokuUnavailableError";
    this.status = 503;
    if (cause) this.cause = cause;
  }
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function normalizeFacts(data) {
  const d = data || {};
  return {
    contacts: arr(d.contacts),
    devices: arr(d.devices),
    network: arr(d.network),
    backup: arr(d.backup),
    m365: arr(d.m365),
    providers: arr(d.providers),
  };
}

// Holt die Fakten für einen Kunden. `null` heißt "doku kennt diesen Kunden nicht (mehr)" — kein
// Fehler, nur nichts zu holen (z. B. Kunde in dokus eigenem Papierkorb). Netzfehler/Timeout/5xx
// werden zu DokuUnavailableError (status 503), damit der Aufrufer sie von "nichts da" unterscheiden
// kann.
async function fetchDokuFacts({ baseUrl, centralId, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!serviceAuth.canCall("doku")) throw new DokuUnavailableError("doku-Anbindung nicht konfiguriert (kein Dienst-Schlüssel)");
  if (!centralId) throw new DokuUnavailableError("Kunde ist nicht mit dem Kundenstamm verknüpft");
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/emergency-facts`, {
      fetch: doFetch,
      iss: "emergency",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
  } catch (err) {
    throw new DokuUnavailableError(undefined, err);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new DokuUnavailableError(`doku antwortet mit Fehler (${res.status})`);
  let data;
  try {
    data = await res.json();
  } catch (err) {
    throw new DokuUnavailableError("doku lieferte keine gültige Antwort", err);
  }
  return normalizeFacts(data);
}

// --- Prüfsumme (Aktualitäts-Hinweis) -------------------------------------------------------------
// Kanonisch = sortierte Schlüssel je Objekt, Einträge je Gruppe nach `key` sortiert — ein
// Umsortieren auf doku-Seite (anderes ORDER BY) darf keinen falschen "geändert"-Hinweis auslösen.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonical(value[k]);
    return out;
  }
  return value == null ? "" : value;
}
function sortedFacts(facts) {
  const out = {};
  for (const group of Object.keys(facts).sort()) {
    out[group] = [...facts[group]].sort((a, b) => String(a.key).localeCompare(String(b.key)));
  }
  return out;
}
function checksumOf(facts) {
  const json = JSON.stringify(canonical(sortedFacts(facts)));
  return crypto.createHash("sha256").update(json).digest("hex");
}

// --- Kandidaten: doku-Fakten -> emergency-Zeilen ---------------------------------------------------
const DEVICE_KIND_MAP = [
  [/firewall/i, "Netz"],
  [/switch|router|access ?point|\bap\b|modem/i, "Netz"],
  [/server|nas/i, "Server"],
  [/telefon/i, "Telefonie"],
];
function mapDeviceKind(raw) {
  const s = String(raw || "");
  for (const [re, kind] of DEVICE_KIND_MAP) if (re.test(s)) return kind;
  return "Sonstiges";
}
function isFirewall(raw) {
  return /firewall/i.test(String(raw || ""));
}
function lines(pairs) {
  return pairs
    .filter(([, v]) => v)
    .map(([l, v]) => `${l}: ${v}`)
    .join("\n");
}

// Jeder Kandidat trägt `fields` (was in die Tabelle geschrieben wird), `source_key`/`source_url`
// und — nur bei Systemen — `category`/`categoryLabel` für die Gruppierung in der Vorschau.
//
// Kontakte (K2, 2026-09-24): doku liefert die Fakten seit der Umstellung auf den Kundenstamm
// zusätzlich mit `phone`/`phoneAlt`/`email`/`primary` (vorher nur `role`/`name`, aus dem
// Domänen-Admin-Feld je Standort). `is_primary` wird nur beim NEU-Anlegen gesetzt (server.js) —
// beim Aktualisieren bleibt, wer hier als Hauptkontakt markiert ist, unangetastet (siehe
// CONTACT_COMPARE_FIELDS unten, die is_primary bewusst nicht enthalten).
function buildCandidates(facts) {
  const contacts = (facts.contacts || []).map((c) => ({
    source_key: c.key,
    source_url: c.url || "",
    fields: {
      role: String(c.role || "").slice(0, 80),
      name: String(c.name || "").slice(0, 120),
      phone: String(c.phone || "").slice(0, 60),
      phone_alt: String(c.phoneAlt || "").slice(0, 60),
      email: String(c.email || "").slice(0, 200),
      is_primary: !!c.primary,
    },
  }));

  const systems = [];
  for (const d of facts.devices || []) {
    const firewall = isFirewall(d.kind);
    systems.push({
      source_key: d.key,
      source_url: d.url || "",
      category: firewall ? "firewall" : "device",
      categoryLabel: firewall ? "Firewall" : "Kritische Systeme / Server",
      fields: {
        name: String(d.name || "").slice(0, 120),
        kind: mapDeviceKind(d.kind),
        location: String(d.location || "").slice(0, 200),
        notes: d.ip ? `IP: ${d.ip}` : "",
        backup_location: "",
      },
    });
  }
  for (const n of facts.network || []) {
    systems.push({
      source_key: n.key,
      source_url: n.url || "",
      category: "internet",
      categoryLabel: "Internetanschluss",
      fields: {
        name: `Internetanschluss – ${n.location}`,
        kind: "Netz",
        location: String(n.location || "").slice(0, 200),
        notes: lines([
          ["Öffentliche IP", n.oeffentliche_ip],
          ["IP-Bereich", n.ip_adressbereich],
          ["DHCP-Bereich", n.dhcp_bereich],
          ["Gateway", n.gateway],
          ["DNS", n.dns],
          ["Domäne", n.domaene],
        ]),
        backup_location: "",
      },
    });
  }
  for (const b of facts.backup || []) {
    systems.push({
      source_key: b.key,
      source_url: b.url || "",
      category: "backup",
      categoryLabel: "Backup",
      fields: {
        name: `Backup – ${b.location}`,
        kind: "Dienst",
        location: String(b.location || "").slice(0, 200),
        notes: "",
        backup_location: String(b.note || "").slice(0, 300),
      },
    });
  }
  for (const m of facts.m365 || []) {
    systems.push({
      source_key: m.key,
      source_url: m.url || "",
      category: "m365",
      categoryLabel: "Microsoft 365",
      fields: {
        name: `Microsoft 365 – ${m.location}`,
        kind: "Cloud",
        location: String(m.location || "").slice(0, 200),
        notes: lines([
          ["Azure/Connect", m.azure_connect],
          ["Cloud-Paket", m.cloud_bundle],
          ["Mailsystem", m.mailsystem],
          ["Managed Service", m.managed_service],
        ]),
        backup_location: "",
      },
    });
  }
  for (const p of facts.providers || []) {
    systems.push({
      source_key: p.key,
      source_url: p.url || "",
      category: "provider",
      categoryLabel: "Dienstleister",
      fields: {
        name: `Dienstleister: ${p.name}`,
        kind: "Dienst",
        location: "",
        notes: lines([
          ["Kundennummer", p.customerNumber],
          ["Portal", p.portal],
        ]),
        backup_location: "",
      },
    });
  }
  return { contacts, systems };
}

// Vergleichsfelder je Tabelle: weicht eines davon vom vorhandenen Eintrag ab, gilt er als
// "geändert" — nur diese Felder werden bei einer Übernahme überschrieben (server.js), alles
// andere (Verfügbarkeit, Reihenfolge, ob Hauptkontakt, RTO/RPO, Kritikalität, Wiederanlaufschritte
// …) bleibt, was jemand hier von Hand gepflegt hat. Bei Kontakten jetzt zusätzlich Telefon/
// Telefon (alt)/E-Mail (K2, 2026-09-24) — `is_primary` bleibt bewusst außen vor, weil server.js
// es beim Aktualisieren nie überschreibt (nur beim Neuanlegen gesetzt); es in den Vergleich
// aufzunehmen würde "geändert" melden, obwohl eine Übernahme daran gar nichts ändern würde.
const CONTACT_COMPARE_FIELDS = ["role", "name", "phone", "phone_alt", "email"];
const SYSTEM_COMPARE_FIELDS = ["name", "kind", "location", "notes", "backup_location"];

function diffRows(candidates, existingBySourceKey, compareFields) {
  return candidates.map((cand) => {
    const existing = existingBySourceKey.get(cand.source_key) || null;
    if (!existing) return { ...cand, status: "neu", existing: null };
    const changed = compareFields.some((f) => String(existing[f] || "") !== String(cand.fields[f] || ""));
    return { ...cand, status: changed ? "geaendert" : "unveraendert", existing };
  });
}

// Alte, vor der Umstellung auf Kundenstamm-Kontakte übernommene "loc:<id>:admin"-Kontakte
// (Domänen-Admin je Standort): doku liefert sie seit K2 nicht mehr als Kontakt-Fakt, sie bleiben
// also für immer "nicht in den aktuellen Kandidaten". Nichts wird deswegen automatisch gelöscht
// (Auftrag: nur eine bewusste Nutzerhandlung schreibt/löscht) — buildPreview markiert sie nur, die
// Oberfläche zeigt sie als "nicht mehr in der Quelle", der Nutzer löscht sie selbst über die
// reguläre Kontaktverwaltung.
const LEGACY_ADMIN_CONTACT_KEY = /^loc:[^:]+:admin$/;
function orphanedAdminContacts(existingContacts, candidates) {
  const currentKeys = new Set(candidates.map((c) => c.source_key));
  return (existingContacts || [])
    .filter((c) => c.source_key && LEGACY_ADMIN_CONTACT_KEY.test(c.source_key) && !currentKeys.has(c.source_key))
    .map((c) => ({ id: c.id, source_key: c.source_key, role: c.role, name: c.name }));
}

// `existingContacts`/`existingSystems`: Zeilen aus der lokalen Datenbank (SELECT * — dürfen also
// mehr Felder tragen, als hier verglichen wird).
function buildPreview(facts, existingContacts, existingSystems) {
  const { contacts, systems } = buildCandidates(facts);
  const contactsByKey = new Map(existingContacts.filter((c) => c.source_key).map((c) => [c.source_key, c]));
  const systemsByKey = new Map(existingSystems.filter((s) => s.source_key).map((s) => [s.source_key, s]));
  return {
    contacts: diffRows(contacts, contactsByKey, CONTACT_COMPARE_FIELDS),
    systems: diffRows(systems, systemsByKey, SYSTEM_COMPARE_FIELDS),
    orphanedContacts: orphanedAdminContacts(existingContacts, contacts),
    checksum: checksumOf(facts),
  };
}

// --- Offene Änderungen je Eintrag (Tiefe-Runde 2026-09-26, Paket E2) ---------------------------
// Bisher speicherte eine Übernahme die Prüfsumme ALLER doku-Fakten — auch wenn der Nutzer nur einen
// Teil ausgewählt hatte, verschwand danach der Hinweis „neue Daten in doku“, obwohl abgewählte
// Änderungen offen blieben. Jetzt merkt sich jede Übernahme je Eintrag („contacts:<source_key>“)
// den übernommenen doku-Stand (Fingerabdruck der verglichenen Felder). Offen ist ein Eintrag, der
// sich vom lokalen Stand unterscheidet UND dessen doku-Stand nicht genau so schon übernommen wurde:
//   - abgewählte neue/geänderte Einträge bleiben offen;
//   - eine spätere Änderung in doku öffnet einen übernommenen Eintrag wieder;
//   - eine lokale Nachbearbeitung eines übernommenen Eintrags meldet nichts (doku unverändert).
function fingerprintOf(fields, compareFields) {
  const picked = {};
  for (const f of compareFields) picked[f] = fields && fields[f] != null ? String(fields[f]) : "";
  return crypto.createHash("sha256").update(JSON.stringify(picked)).digest("hex");
}
function previewKeys(preview) {
  return [
    ...preview.contacts.map((c) => ({ key: `contacts:${c.source_key}`, item: c, fingerprint: fingerprintOf(c.fields, CONTACT_COMPARE_FIELDS) })),
    ...preview.systems.map((s) => ({ key: `systems:${s.source_key}`, item: s, fingerprint: fingerprintOf(s.fields, SYSTEM_COMPARE_FIELDS) })),
  ];
}
// keyStates: Map key → fingerprint (doku_import_keys). legacyAcknowledged: Altbestand ohne
// Einzelstände, dessen Gesamtprüfsumme noch passt — gilt als vollständig übernommen.
function openChanges(preview, keyStates, { legacyAcknowledged = false } = {}) {
  if (legacyAcknowledged && keyStates.size === 0) return [];
  return previewKeys(preview)
    .filter(({ key, item, fingerprint }) => item.status !== "unveraendert" && keyStates.get(key) !== fingerprint)
    .map(({ key, item }) => ({ key, status: item.status }));
}

module.exports = {
  fingerprintOf,
  previewKeys,
  openChanges,
  CONTACT_COMPARE_FIELDS,
  SYSTEM_COMPARE_FIELDS,
  DokuUnavailableError,
  fetchDokuFacts,
  checksumOf,
  buildCandidates,
  buildPreview,
  mapDeviceKind,
  isFirewall,
  orphanedAdminContacts,
};
