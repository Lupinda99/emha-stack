// lib/pdf.js — Smoke-Test wie im Auftrag verlangt: PDF-Kopf "%PDF-", mindestens eine Seite. Kein
// PDF-Parser nötig, nur ein Blick auf die rohen Bytes (Seitenobjekte tragen "/Type /Page").
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildHandbookPdf } = require("../lib/pdf");

test("buildHandbookPdf: erzeugt ein gültiges PDF mit Deckblatt, Kontakten, Systemen, Szenarien", async () => {
  const customer = { id: 1, name: "Musterbau GmbH", address: "Musterstraße 1" };
  const contacts = [
    { name: "Hotline", role: "Systemhaus Bereitschaft", phone: "0800 1234567", phone_alt: "", email: "hotline@example.test", availability: "rund um die Uhr", is_primary: 1 },
    { name: "Peter Muster", role: "IT-Verantwortlicher Kunde", phone: "0731 1234560", phone_alt: "0170 1234567", email: "p@example.test", availability: "Mo–Fr 8–17 Uhr", is_primary: 0 },
  ];
  const systems = [
    {
      name: "Server SRV-FILE", kind: "Server", criticality: "hoch", location: "Serverraum",
      depends_on: "Netzwerk, USV", restart_order: 0, recovery_steps: "1. Netzwerk prüfen\n2. Server einschalten\n3. Dienste starten",
      rto_hours: 4, rpo_hours: 1, backup_location: "NAS im Serverraum", notes: "IP: 10.0.0.10",
    },
  ];
  const scenarios = [
    { kind: "ransomware", title: "Ransomware / Verschlüsselung", immediate_steps: "Netzwerkkabel ziehen\nSystemhaus anrufen", dont_do: "Kein Lösegeld zahlen", escalation: "Systemhaus-Bereitschaft -> Geschäftsführung" },
  ];
  const meta = { version: "1.0", valid_until: "2999-12-31", approved_by: "Geschäftsführung", last_reviewed_at: Date.now(), storage_note: "Roter Ordner im Sekretariat", custom_intro: "Dieses Handbuch gilt für den Standort Ulm." };
  const revisions = [{ actor: "Tina Tester", summary: "Kontakt „Hotline“ angelegt", created_at: Date.now() }];

  const buffer = await buildHandbookPdf({
    customer, contacts, systems, scenarios, meta, revisions,
    scenarioKindLabel: (k) => (k === "ransomware" ? "Ransomware / Verschlüsselung" : k),
    branding: null,
  });

  assert.ok(Buffer.isBuffer(buffer));
  assert.equal(buffer.slice(0, 5).toString("latin1"), "%PDF-");
  const text = buffer.toString("latin1");
  const pageCount = (text.match(/\/Type\s*\/Page(?!s)/g) || []).length;
  assert.ok(pageCount >= 1, `erwartete mindestens eine Seite, gefunden: ${pageCount}`);
  assert.ok(buffer.length > 1000, "PDF wirkt zu klein für den erzeugten Inhalt");
});

test("buildHandbookPdf: leerer Kunde (keine Kontakte/Systeme/Szenarien) erzeugt trotzdem ein gültiges PDF", async () => {
  const buffer = await buildHandbookPdf({
    customer: { id: 2, name: "Leerer Kunde" },
    contacts: [], systems: [], scenarios: [],
    meta: { version: "1.0", valid_until: null, approved_by: "", last_reviewed_at: null, storage_note: "", custom_intro: "" },
    revisions: [],
    scenarioKindLabel: (k) => k,
    branding: null,
  });
  assert.equal(buffer.slice(0, 5).toString("latin1"), "%PDF-");
});
