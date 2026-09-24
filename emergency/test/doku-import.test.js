// lib/doku-import.js — reine Logik (Kandidaten aus doku-Fakten, Vorschau-Diff, Prüfsumme), ohne
// HTTP/Datenbank. Die API-Routen (Preview/Status/Übernahme) prüft test/doku-import-api.test.js
// gegen einen echten HTTP-Stub für doku.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checksumOf, buildCandidates, buildPreview, mapDeviceKind, isFirewall } = require("../lib/doku-import");

const SAMPLE_FACTS = {
  contacts: [{ key: "loc:3:admin", name: "M. Muster", role: "Domänen-Admin (Hauptstandort)", url: "https://doku.example.test/?customer=c-1#/kunde" }],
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
  assert.equal(contacts[0].source_key, "loc:3:admin");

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
  const existingContacts = [{ id: 1, source_key: "loc:3:admin", role: "Domänen-Admin (Hauptstandort)", name: "M. Muster" }];
  const existingSystems = [
    { id: 10, source_key: "gd:21", name: "FW-01", kind: "Netz", location: "Serverraum", notes: "IP: 10.0.0.1", backup_location: "" },
    { id: 11, source_key: "loc:3:backup", name: "Backup – Hauptstandort", kind: "Dienst", location: "Hauptstandort", notes: "", backup_location: "Anderer alter Stand" },
  ];
  const preview = buildPreview(SAMPLE_FACTS, existingContacts, existingSystems);
  assert.equal(preview.contacts.find((c) => c.source_key === "loc:3:admin").status, "unveraendert");
  assert.equal(preview.systems.find((s) => s.source_key === "gd:21").status, "unveraendert");
  const changedBackup = preview.systems.find((s) => s.source_key === "loc:3:backup");
  assert.equal(changedBackup.status, "geaendert");
  assert.equal(changedBackup.existing.backup_location, "Anderer alter Stand");
  // Neue Fakten ohne vorhandene Zeile bleiben "neu"
  assert.equal(preview.systems.find((s) => s.source_key === "rack:11").status, "neu");
});

test("buildPreview: leere Fakten liefern leere Gruppen, keine Ausnahme", () => {
  const preview = buildPreview({ contacts: [], devices: [], network: [], backup: [], m365: [], providers: [] }, [], []);
  assert.deepEqual(preview.contacts, []);
  assert.deepEqual(preview.systems, []);
});
