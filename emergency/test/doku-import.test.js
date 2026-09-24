// lib/doku-import.js — reine Logik (Kandidaten aus doku-Fakten, Vorschau-Diff, Prüfsumme), ohne
// HTTP/Datenbank. Die API-Routen (Preview/Status/Übernahme) prüft test/doku-import-api.test.js
// gegen einen echten HTTP-Stub für doku.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checksumOf, buildCandidates, buildPreview, mapDeviceKind, isFirewall, orphanedAdminContacts } = require("../lib/doku-import");

// Seit K2 (2026-09-24) kommen Kontakte aus dem Kundenstamm (nicht mehr `domaenen_admin` je
// Standort) — Schlüssel `kst:<id>`, mit Telefon/Telefon (alt)/E-Mail/Hauptkontakt.
const SAMPLE_FACTS = {
  contacts: [
    { key: "kst:101", name: "M. Muster", role: "IT-Leitung", phone: "0731 1234560", phoneAlt: "0170 1234560", email: "m.muster@example.test", primary: true, url: "https://customers.example.test/#/kunden/c-1" },
  ],
  devices: [
    { key: "gd:21", name: "FW-01", kind: "Firewall", location: "Serverraum", ip: "10.0.0.1", url: "https://doku.example.test/?customer=c-1&device=21#/geraet" },
    { key: "rack:11", name: "SRV-FILE", kind: "Server", location: "Hauptstandort", ip: "", url: "https://doku.example.test/?customer=c-1#/geraete" },
  ],
  network: [
    {
      key: "loc:3:internet",
      location: "Hauptstandort",
      oeffentliche_ip: "203.0.113.9",
      ip_adressbereich: "10.0.0.0/24",
      dhcp_bereich: "",
      gateway: "10.0.0.1",
      dns: "10.0.0.1",
      domaene: "muster.local",
      url: "https://doku.example.test/?customer=c-1#/kunde",
    },
  ],
  backup: [{ key: "loc:3:backup", location: "Hauptstandort", note: "Veeam, täglich 22 Uhr", url: "https://doku.example.test/?customer=c-1#/kunde" }],
  m365: [{ key: "loc:3:m365", location: "Hauptstandort", azure_connect: "Tenant muster.onmicrosoft.com", cloud_bundle: "Business Premium", mailsystem: "Exchange Online", managed_service: "", url: "https://doku.example.test/?customer=c-1#/kunde" }],
  providers: [{ key: "prov:31", name: "Telekom Business", customerNumber: "KD-1234", portal: "https://geschaeftskunden.telekom.de", url: "https://doku.example.test/?customer=c-1#/zugangsdaten" }],
};

test("mapDeviceKind/isFirewall: erkennt Firewall/Netz/Server, Rest Sonstiges", () => {
  assert.equal(mapDeviceKind("Firewall"), "Netz");
  assert.equal(isFirewall("Firewall"), true);
  assert.equal(mapDeviceKind("Switch 24-Port"), "Netz");
  assert.equal(mapDeviceKind("Server"), "Server");
  assert.equal(mapDeviceKind("NAS"), "Server");
  assert.equal(mapDeviceKind("Telefonanlage"), "Telefonie");
  assert.equal(mapDeviceKind("Drucker"), "Sonstiges");
  assert.equal(isFirewall("Server"), false);
});

test("buildCandidates: ein Kandidat je Fakt, Systeme mit Kategorie-Etikett, Firewall gesondert erkannt", () => {
  const { contacts, systems } = buildCandidates(SAMPLE_FACTS);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].fields.name, "M. Muster");
  assert.equal(contacts[0].fields.role, "IT-Leitung");
  assert.equal(contacts[0].source_key, "kst:101");
  // Telefon/Telefon (alt)/E-Mail/Hauptkontakt seit K2 (2026-09-24, Kundenstamm-Kontakte).
  assert.equal(contacts[0].fields.phone, "0731 1234560");
  assert.equal(contacts[0].fields.phone_alt, "0170 1234560");
  assert.equal(contacts[0].fields.email, "m.muster@example.test");
  assert.equal(contacts[0].fields.is_primary, true);

  assert.equal(systems.length, 6); // 2 Geräte + 1 Internet + 1 Backup + 1 M365 + 1 Dienstleister
  const firewall = systems.find((s) => s.source_key === "gd:21");
  assert.equal(firewall.category, "firewall");
  assert.equal(firewall.fields.kind, "Netz");
  assert.match(firewall.fields.notes, /IP: 10\.0\.0\.1/);

  const device = systems.find((s) => s.source_key === "rack:11");
  assert.equal(device.category, "device");
  assert.equal(device.fields.kind, "Server");

  const internet = systems.find((s) => s.source_key === "loc:3:internet");
  assert.equal(internet.category, "internet");
  assert.match(internet.fields.notes, /Öffentliche IP: 203\.0\.113\.9/);
  assert.match(internet.fields.notes, /Gateway: 10\.0\.0\.1/);

  const backup = systems.find((s) => s.source_key === "loc:3:backup");
  assert.equal(backup.category, "backup");
  assert.equal(backup.fields.backup_location, "Veeam, täglich 22 Uhr");
  assert.equal(backup.fields.notes, "");

  const m365 = systems.find((s) => s.source_key === "loc:3:m365");
  assert.equal(m365.category, "m365");
  assert.match(m365.fields.notes, /muster\.onmicrosoft\.com/);

  const provider = systems.find((s) => s.source_key === "prov:31");
  assert.equal(provider.category, "provider");
  assert.match(provider.fields.name, /Telekom Business/);
  assert.match(provider.fields.notes, /Kundennummer: KD-1234/);
});

test("buildCandidates: übernimmt nie ein Passwort-/Geheimnisfeld, auch wenn eines im Rohfakt steckt", () => {
  // Verteidigungstest: buildCandidates liest nur benannte Unterfelder, nie das ganze Objekt — ein
  // zusätzliches Feld im Rohfakt (simuliert einen Fehler auf doku-Seite) darf nie durchrutschen.
  const dirty = {
    ...SAMPLE_FACTS,
    devices: [{ key: "gd:1", name: "X", kind: "Server", location: "L", ip: "1.2.3.4", passwort: "geheim123", url: "" }],
  };
  const { systems } = buildCandidates(dirty);
  const json = JSON.stringify(systems).toLowerCase();
  assert.ok(!json.includes("geheim123"));
  assert.ok(!json.includes("passwort"));
});

test("checksumOf: gleiche Fakten in anderer Reihenfolge -> gleiche Prüfsumme; andere Fakten -> andere", () => {
  const reordered = { ...SAMPLE_FACTS, devices: [...SAMPLE_FACTS.devices].reverse() };
  assert.equal(checksumOf(SAMPLE_FACTS), checksumOf(reordered));

  const changed = { ...SAMPLE_FACTS, backup: [{ ...SAMPLE_FACTS.backup[0], note: "anderer Text" }] };
  assert.notEqual(checksumOf(SAMPLE_FACTS), checksumOf(changed));
});

test("buildPreview: ohne vorhandene Zeilen ist alles \"neu\"", () => {
  const preview = buildPreview(SAMPLE_FACTS, [], []);
  assert.ok(preview.contacts.every((c) => c.status === "neu"));
  assert.ok(preview.systems.every((s) => s.status === "neu"));
  assert.equal(preview.checksum, checksumOf(SAMPLE_FACTS));
});

test("buildPreview: unveränderter Bestand -> \"unveraendert\", geänderter Wert -> \"geaendert\"", () => {
  const existingContacts = [
    { id: 1, source_key: "kst:101", role: "IT-Leitung", name: "M. Muster", phone: "0731 1234560", phone_alt: "0170 1234560", email: "m.muster@example.test", is_primary: 1 },
  ];
  const existingSystems = [
    { id: 10, source_key: "gd:21", name: "FW-01", kind: "Netz", location: "Serverraum", notes: "IP: 10.0.0.1", backup_location: "" },
    { id: 11, source_key: "loc:3:backup", name: "Backup – Hauptstandort", kind: "Dienst", location: "Hauptstandort", notes: "", backup_location: "Anderer alter Stand" },
  ];
  const preview = buildPreview(SAMPLE_FACTS, existingContacts, existingSystems);
  assert.equal(preview.contacts.find((c) => c.source_key === "kst:101").status, "unveraendert");
  assert.equal(preview.systems.find((s) => s.source_key === "gd:21").status, "unveraendert");
  const changedBackup = preview.systems.find((s) => s.source_key === "loc:3:backup");
  assert.equal(changedBackup.status, "geaendert");
  assert.equal(changedBackup.existing.backup_location, "Anderer alter Stand");
  // Neue Fakten ohne vorhandene Zeile bleiben "neu"
  assert.equal(preview.systems.find((s) => s.source_key === "rack:11").status, "neu");
});

test("buildPreview: geänderte Telefonnummer eines Kontakts -> \"geaendert\", is_primary-Abweichung allein nicht", () => {
  // Nur `phone` weicht ab: gilt als "geaendert" (Telefon ist seit K2 ein Vergleichsfeld).
  const withDifferentPhone = [
    { id: 1, source_key: "kst:101", role: "IT-Leitung", name: "M. Muster", phone: "0731 0000000", phone_alt: "0170 1234560", email: "m.muster@example.test", is_primary: 1 },
  ];
  assert.equal(buildPreview(SAMPLE_FACTS, withDifferentPhone, []).contacts[0].status, "geaendert");

  // Alle Vergleichsfelder identisch, nur is_primary weicht ab (lokal wurde der Haken woanders
  // gesetzt): is_primary ist bewusst KEIN Vergleichsfeld -> "unveraendert", nichts wird angetastet.
  const withDifferentPrimary = [
    { id: 1, source_key: "kst:101", role: "IT-Leitung", name: "M. Muster", phone: "0731 1234560", phone_alt: "0170 1234560", email: "m.muster@example.test", is_primary: 0 },
  ];
  assert.equal(buildPreview(SAMPLE_FACTS, withDifferentPrimary, []).contacts[0].status, "unveraendert");
});

test("buildPreview: leere Fakten liefern leere Gruppen, keine Ausnahme", () => {
  const preview = buildPreview({ contacts: [], devices: [], network: [], backup: [], m365: [], providers: [] }, [], []);
  assert.deepEqual(preview.contacts, []);
  assert.deepEqual(preview.systems, []);
  assert.deepEqual(preview.orphanedContacts, []);
});

// --- Alte loc:*:admin-Kontakte, die doku seit K2 nicht mehr liefert (Live-Test-Befund) -----------

test("orphanedAdminContacts: alter loc:*:admin-Kontakt, den die aktuellen Fakten nicht mehr kennen, wird gemeldet", () => {
  const existing = [
    { id: 5, source_key: "loc:3:admin", role: "Domänen-Admin (Hauptstandort)", name: "M. Muster (alt)" },
    { id: 6, source_key: "kst:101", role: "IT-Leitung", name: "M. Muster" }, // aktueller Kontakt, kein Waisenkind
    { id: 7, source_key: "gd:21", role: "", name: "" }, // kein loc:*:admin-Muster, wird ignoriert
  ];
  const { contacts } = buildCandidates(SAMPLE_FACTS);
  const orphaned = orphanedAdminContacts(existing, contacts);
  assert.equal(orphaned.length, 1);
  assert.equal(orphaned[0].id, 5);
  assert.equal(orphaned[0].source_key, "loc:3:admin");
  assert.equal(orphaned[0].name, "M. Muster (alt)");
});

test("orphanedAdminContacts: buildPreview meldet ihn in orphanedContacts, aber NICHT in contacts (nichts wird automatisch geschrieben/gelöscht)", () => {
  const existingContacts = [{ id: 5, source_key: "loc:3:admin", role: "Domänen-Admin (Hauptstandort)", name: "M. Muster (alt)" }];
  const preview = buildPreview(SAMPLE_FACTS, existingContacts, []);
  assert.equal(preview.orphanedContacts.length, 1);
  assert.equal(preview.orphanedContacts[0].source_key, "loc:3:admin");
  // Der neue Kandidat "kst:101" ist "neu" (existingContacts kennt ihn nicht) — der alte Eintrag
  // taucht in `contacts` gar nicht auf, es gibt für ihn keinen Kandidaten aus den aktuellen Fakten.
  assert.equal(preview.contacts.length, 1);
  assert.equal(preview.contacts[0].source_key, "kst:101");
  assert.equal(preview.contacts[0].status, "neu");
});

test("orphanedAdminContacts: kein Waisenkind, wenn kein loc:*:admin-Kontakt existiert", () => {
  const preview = buildPreview(SAMPLE_FACTS, [], []);
  assert.deepEqual(preview.orphanedContacts, []);
});
