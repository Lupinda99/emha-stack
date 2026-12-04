#!/usr/bin/env node
// Demo-Seed für customers: die drei fiktiven Demo-Kunden des Stacks mit Anschrift, Tags und
// Ansprechpartnern (Musterbau GmbH hat zwei). Idempotent über den NORMALISIERTEN Namen — genau
// den Schlüssel, über den auch die Apps ihre Kunden zuordnen. Ein zweiter Lauf legt nichts
// doppelt an. Läuft im Container per `node seed-demo.js`.
"use strict";

const { getDb, newId, nextVersion, logChange, findByNormalizedName } = require("./lib/db");
const { normalizeName } = require("./lib/normalize");
const { nextNumber } = require("./lib/numbers");
const V = require("./lib/validate");
const { recordEvent } = require("./lib/console/events");
const PORTAL_SECTIONS = require("./lib/portal-sections");
const GROUPS = require("./lib/groups");

const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || `https://customers.${process.env.DOMAIN || "localhost"}`).replace(/\/+$/, "");

// Nachtrag P2 (demo-konto): GENAU EIN Demo-Kunde bekommt Portalzugang, damit portal/seed-demo.js
// sofort einen Anmeldelink minten kann (dessen loginCandidates()-Suche geht diese drei Adressen
// der Reihe nach durch). Musterbau GmbH zuerst -- ihr Hauptansprechpartner (Petra Musterfrau) ist
// bereits der erste Kandidat dort.
const PORTAL_DEMO_CUSTOMER = "Musterbau GmbH";

const HELP = `Demo-Seed für customers

Legt die drei fiktiven Demo-Kunden (Musterbau GmbH in Ulm, Zahnarztpraxis Dr. Beispiel in
Augsburg, Kanzlei Muster & Partner in Stuttgart) mit Anschrift, Tags und Ansprechpartnern an
sowie die dazugehörigen Tag-Vorschläge. Erkennt vorhandene Demo-Daten am normalisierten
Kundennamen und legt nichts doppelt an. Rollen der Ansprechpartner und den Abrechnungsstamm
(Debitorennummer, Zahlungsziel …) trägt er nur in leere Felder ein. Schaltet außerdem das
Kundenportal für Musterbau GmbH ein (idempotent) und vergibt dabei automatisch "Alle Tickets"
an ihren Hauptansprechpartner Petra Musterfrau -- dieselbe Regel wie beim Einschalten in der
Kundenakte -- damit portal/seed-demo.js einen Demo-Anmeldelink minten kann. Im Demo-Portal sind
zusätzlich die Bereiche Status, Dateien und Geräte eingeschaltet (Vorgabe für echte Kunden: aus).
Setzt einmalig die Automatik-Schalter (Musterbau an/an, Zahnarztpraxis an/aus, Kanzlei aus/aus);
steht dazu schon ein Eintrag im Änderungsprotokoll, bleibt der Schalter, wie er ist.
Belegt für Musterbau GmbH die Einrichtung halb vor (Stammdaten, Ansprechpartner, doku, Portal
erledigt; Vertrag, Monitore, Wissen, Notfall, Agent-Profil offen) — nur fehlende Schritte.
Legt drei Kundengruppen an (Wartungsvertrag Gold, Region Süd, Ohne Vertrag) und ordnet die Demo-Kunden
zu, solange sie noch in keiner Gruppe sind (Änderungen von Hand bleiben).

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

const DEMO_TAGS = [
  { name: "Wartungsvertrag", color: "gruen" },
  { name: "Bau", color: "gelb" },
  { name: "Gesundheitswesen", color: "blau" },
  { name: "Kanzlei", color: "blau" },
  { name: "Schlüsselkunde", color: "rot" },
];

function demoCustomers() {
  return [
    {
      name: "Musterbau GmbH",
      shortName: "Musterbau",
      status: "aktiv",
      industry: "Handwerk",
      website: "https://musterbau.example",
      email: "it@musterbau.example",
      phone: "0731 1234560",
      street: "Industriestraße 4",
      zip: "89073",
      city: "Ulm",
      country: "DE",
      vatId: "DE123456789",
      tags: ["Wartungsvertrag", "Bau", "Schlüsselkunde"],
      notes: "Bauunternehmen mit 25 Arbeitsplätzen, einem Server und Baustellen-Tablets.\nAnsprechpartner für IT ist die Verwaltung, Entscheidungen trifft die Geschäftsführung.",
      contacts: [
        { name: "Petra Musterfrau", role: "Verwaltungsleitung", email: "it@musterbau.example", phone: "0731 1234561", mobile: "0170 1234561", isPrimary: 1, notes: "Erste Anlaufstelle für alle Meldungen.", roles: ["technik", "buchhaltung"], mainRoles: ["technik", "buchhaltung"], preferredChannel: "telefon", availability: "Mo–Fr 7–16 Uhr" },
        { name: "Jonas Musterbauer", role: "Geschäftsführung", email: "gf@musterbau.example", phone: "0731 1234562", mobile: null, isPrimary: 0, notes: "Entscheidet über Anschaffungen.", roles: ["entscheider", "notfall"], mainRoles: ["entscheider", "notfall"], preferredChannel: "mobil", availability: "werktags, im Notfall auch abends" },
      ],
      billing: { debtor_number: "10001", ext_datev_account: "10001", payment_terms_days: 14, billing_email: "buchhaltung@musterbau.example" },
      automation: { autoTickets: true, autoResolve: true },
    },
    {
      name: "Zahnarztpraxis Dr. Beispiel",
      shortName: "Dr. Beispiel",
      status: "aktiv",
      industry: "Gesundheitswesen",
      website: "https://dr-beispiel.example",
      email: "praxis@dr-beispiel.example",
      phone: "0821 9876540",
      street: "Bahnhofstraße 12",
      zip: "86150",
      city: "Augsburg",
      country: "DE",
      vatId: null,
      tags: ["Wartungsvertrag", "Gesundheitswesen"],
      notes: "Praxis mit Praxissoftware auf einem Terminalserver und einem Röntgen-PC.",
      contacts: [
        { name: "Dr. Clara Beispiel", role: "Praxisinhaberin", email: "praxis@dr-beispiel.example", phone: "0821 9876540", mobile: null, isPrimary: 1, notes: null, roles: ["entscheider", "technik", "notfall"], mainRoles: ["entscheider", "technik", "notfall"], preferredChannel: "telefon", availability: "Mo, Di, Do 8–12 Uhr (außerhalb der Sprechstunde)" },
      ],
      billing: { debtor_number: "10002", ext_datev_account: "10002", payment_terms_days: 10, billing_name: "Dr. Clara Beispiel", billing_street: "Postfach 1122", billing_zip: "86001", billing_city: "Augsburg", billing_country: "DE" },
      automation: { autoTickets: true, autoResolve: false },
    },
    {
      name: "Kanzlei Muster & Partner",
      shortName: "Muster & Partner",
      status: "aktiv",
      industry: "Kanzlei",
      website: "https://muster-partner.example",
      email: "kanzlei@muster-partner.example",
      phone: "0711 4455660",
      street: "Königstraße 40",
      zip: "70173",
      city: "Stuttgart",
      country: "DE",
      vatId: "DE987654321",
      tags: ["Kanzlei"],
      notes: "Anwaltskanzlei mit beA-Anbindung und Dokumentenmanagement.",
      contacts: [
        { name: "Max Muster", role: "Rechtsanwalt, Partner", email: "kanzlei@muster-partner.example", phone: "0711 4455661", mobile: "0171 4455661", isPrimary: 1, notes: null, roles: ["entscheider", "buchhaltung"], mainRoles: ["entscheider", "buchhaltung"], preferredChannel: "email", availability: null },
      ],
      billing: { debtor_number: "10003", payment_terms_days: 30, billing_email: "buchhaltung@muster-partner.example" },
      automation: { autoTickets: false, autoResolve: false },
    },
  ];
}

// „Unser" Demo-Kunde (Welle C, Live-Befund): vom Seed selbst angelegt (origin_app 'seed-demo') ODER —
// wenn doku ihn zuerst im Kundenstamm angelegt hat (scripts/demo/seed-all.sh: doku läuft vor customers,
// Anlage über /api/internal/customers/match mit origin_app 'doku') — er trägt die erfundenen Daten
// dieses Seeds: E-Mail, Website oder ein Ansprechpartner unter einer .example-Domain (RFC 2606, kein
// echter Kunde hat eine). Ein echter Kunde mit zufällig demselben Namen wird so nie angefasst.
const isExample = (v) => /\.example(?:[/:?#]|$)/i.test(String(v || "").trim());
function isDemoCustomer(db, row) {
  if (!row || row.deleted_at || row.merged_into || row.purged_at) return false;
  if (row.origin_app === "seed-demo") return true;
  if (isExample(row.email) || isExample(row.website)) return true;
  return db.prepare("SELECT email FROM contacts WHERE customer_id = ? AND deleted_at IS NULL").all(row.id).some((c) => isExample(c.email));
}

// Namens-Stub aus /api/internal/customers/match (so legt doku die Demo-Kunden zuerst an): nur der
// Name — keine E-Mail, keine Website, keine Ansprechpartner. Den darf der Seed mit den Demo-Daten
// füllen; ein vorhandener Kunde mit echten Daten unter demselben Namen bleibt unangetastet.
function isNameStub(db, row) {
  if (!row || row.deleted_at || row.merged_into || row.purged_at) return false;
  if (row.email || row.website) return false;
  return !db.prepare("SELECT 1 FROM contacts WHERE customer_id = ? AND deleted_at IS NULL LIMIT 1").get(row.id);
}

function run({ dryRun = false } = {}) {
  const db = getDb();
  const now = Date.now();
  const summary = { customersCreated: 0, customersExisting: 0, contactsCreated: 0, contactsExisting: 0, tagsCreated: 0, enriched: 0, portalEnabled: 0, portalGranted: 0, automation: 0, portalSections: 0, onboarding: 0, foreign: 0 };

  const insertTag = db.prepare("INSERT INTO tags (name, color) VALUES (?, ?) ON CONFLICT(name) DO NOTHING");
  if (!dryRun) {
    for (const t of DEMO_TAGS) {
      const info = insertTag.run(t.name, t.color);
      if (info.changes > 0) summary.tagsCreated++;
    }
  } else {
    for (const t of DEMO_TAGS) if (!db.prepare("SELECT 1 FROM tags WHERE name = ?").get(t.name)) summary.tagsCreated++;
  }

  const insertCustomer = db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, short_name, status, industry, website, email, phone, street, zip, city, country,
       vat_id, notes, tags_json, custom_json, origin_app, created_by, created_at, updated_at, version)
     VALUES (@id, @number, @name, @name_norm, @short_name, @status, @industry, @website, @email, @phone, @street, @zip, @city, @country,
       @vat_id, @notes, @tags_json, '{}', 'seed-demo', 'seed-demo', @created_at, @updated_at, @version)`
  );
  const insertContact = db.prepare(
    `INSERT INTO contacts (id, customer_id, name, role, email, phone, mobile, is_primary, notes, roles_json, main_roles_json, preferred_channel, availability, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // Tiefe-Runde 2026-09-26: vorhandene Demo-Daten nur in LEERE Felder anreichern (Rollen,
  // Abrechnungsstamm) — nie etwas überschreiben, was jemand von Hand gepflegt hat.
  function enrichCustomer(customerId, billing) {
    if (!billing || dryRun) return;
    const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
    const sets = [];
    const params = [];
    for (const [col, value] of Object.entries(billing)) {
      if (row[col] != null && row[col] !== "") continue;
      if (col === "debtor_number" && db.prepare("SELECT 1 FROM customers WHERE debtor_number = ? AND id != ?").get(value, customerId)) continue;
      sets.push(`${col} = ?`);
      params.push(value);
    }
    if (!sets.length) return;
    db.prepare(`UPDATE customers SET ${sets.join(", ")}, updated_at = ?, version = ? WHERE id = ?`).run(...params, now, nextVersion(db), customerId);
    summary.enriched++;
  }

  // Paket P7 auto-vorgaenge: Automatik-Schalter der Demo-Kunden (Vorführung der drei Fälle). Nur an
  // „unseren" Kunden (isDemoCustomer). Welle C: idempotent auf den Sollwert — auch ein schon
  // vorhandener Demo-Kunde wird nachgezogen (vorher nur einmal, ein Live-Check ließ ihn verstellt).
  const AUTOMATION_COLUMNS = [
    ["autoTickets", "auto_tickets", "Automatische Vorgänge aus Störungen und Alarmen"],
    ["autoResolve", "auto_tickets_resolve", "Automatisch schließen bei Entwarnung"],
  ];
  function applyAutomation(customerId, automation) {
    if (!automation) return;
    const want = (key) => (automation[key] ? 1 : 0);
    const row = customerId ? db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId) : null;
    if (!row) {
      // Frischer --dry-run: der Kunde entsteht erst; gesetzt würde, was von der Vorgabe (an/an) abweicht.
      if (dryRun && AUTOMATION_COLUMNS.some(([key]) => !want(key))) summary.automation++;
      return;
    }
    if (!isDemoCustomer(db, row)) return;
    const diff = AUTOMATION_COLUMNS
      .filter(([key, col]) => row[col] !== want(key))
      .map(([key, col, label]) => ({ field: key, label, from: row[col] ? "an" : "aus", to: want(key) ? "an" : "aus" }));
    if (!diff.length) return;
    summary.automation++;
    if (dryRun) return;
    db.transaction(() => {
      db.prepare("UPDATE customers SET auto_tickets = ?, auto_tickets_resolve = ?, updated_at = ?, version = ? WHERE id = ?")
        .run(want("autoTickets"), want("autoResolve"), now, nextVersion(db), customerId);
      logChange(db, customerId, { actor: "seed-demo", app: "customers", ts: now, kind: "automatik", diff, summary: `Automatik geändert: ${diff.map((d) => d.label).join(", ")}` });
    })();
  }

  for (const def of demoCustomers()) {
    const existing = findByNormalizedName(db, def.name);
    let customerId = existing ? existing.id : null;
    if (existing && !isDemoCustomer(db, existing) && !isNameStub(db, existing)) {
      // Welle C: ein Kunde dieses Namens mit eigenen (echten) Daten — weder Kontakte noch
      // Abrechnungsstamm noch Schalter anfassen.
      summary.customersExisting++;
      summary.foreign++;
      console.log(`  "${def.name}" NICHT verändert: vorhanden, aber kein Demo-Kunde (keine Demo-Marke) — echte Kundendaten bleiben unangetastet.`);
      continue;
    }
    if (existing) {
      summary.customersExisting++;
    } else {
      summary.customersCreated++;
      if (!dryRun) {
        customerId = newId();
        db.transaction(() => {
          insertCustomer.run({
            id: customerId,
            number: nextNumber(db),
            name: def.name,
            name_norm: normalizeName(def.name),
            short_name: def.shortName,
            status: def.status,
            industry: def.industry,
            website: def.website,
            email: def.email,
            phone: def.phone,
            street: def.street,
            zip: def.zip,
            city: def.city,
            country: def.country,
            vat_id: def.vatId,
            notes: def.notes,
            tags_json: JSON.stringify(def.tags),
            created_at: now,
            updated_at: now,
            version: nextVersion(db),
          });
          logChange(db, customerId, { actor: "seed-demo", app: "customers", ts: now, summary: `Kunde angelegt: ${def.name}` });
        })();
      }
    }

    for (const c of def.contacts) {
      const present = customerId
        ? db.prepare("SELECT 1 FROM contacts WHERE customer_id = ? AND name = ? AND deleted_at IS NULL").get(customerId, c.name)
        : null;
      if (present) {
        summary.contactsExisting++;
        if (!dryRun) {
          const k = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND name = ? AND deleted_at IS NULL").get(customerId, c.name);
          if (k && k.roles_json === "[]" && k.main_roles_json === "[]" && !k.preferred_channel && !k.availability) {
            // Hauptkontakt je Rolle nur, wenn ihn beim Kunden noch niemand hat.
            const held = new Set(db.prepare("SELECT main_roles_json FROM contacts WHERE customer_id = ? AND deleted_at IS NULL AND id != ?").all(customerId, k.id).flatMap((r) => JSON.parse(r.main_roles_json || "[]")));
            db.prepare("UPDATE contacts SET roles_json = ?, main_roles_json = ?, preferred_channel = ?, availability = ?, updated_at = ?, version = ? WHERE id = ?")
              .run(JSON.stringify(c.roles || []), JSON.stringify((c.mainRoles || []).filter((r) => !held.has(r))), c.preferredChannel || null, c.availability || null, now, nextVersion(db), k.id);
            summary.enriched++;
          }
        }
        continue;
      }
      summary.contactsCreated++;
      if (dryRun || !customerId) continue;
      db.transaction(() => {
        insertContact.run(newId(), customerId, c.name, c.role, c.email, c.phone, c.mobile, c.isPrimary, c.notes, JSON.stringify(c.roles || []), JSON.stringify(c.mainRoles || []), c.preferredChannel || null, c.availability || null, now, now, nextVersion(db));
      })();
    }
    if (customerId) enrichCustomer(customerId, def.billing);
    applyAutomation(customerId, def.automation);
  }

  // Kundenportal-Vorführung: dieselben Spalten/dieselbe Reihenfolge wie server.js#updateCustomer
  // beim Einschalten (Stichtag portal_enabled_at nur beim ERSTEN Mal, automatische "alle Tickets"
  // für den Hauptansprechpartner, Re-Audit A4/Spec §9) -- server.js selbst bleibt unangetastet
  // (kein Risiko für die bestehende, gut getestete PATCH-Route/ihre Tests), hier nur idempotent
  // auf denselben Feldern nachgezogen: schon eingeschaltet -> nichts zu tun, zweiter Lauf 0 neu.
  //
  // Review-Befund K2: findByNormalizedName() (fuer die Anlage oben gedacht) eignet sich hier
  // bewusst NICHT -- sie liefert auch einen fremden oder geloeschten Treffer. Nur eine Zeile mit
  // origin_app = 'seed-demo' (von diesem Seed selbst gesetzt, s.o.) gilt als "unser" Demo-Kunde;
  // ein echter Kunde mit zufaellig demselben Namen bekommt so nie Portalzugang oder "Alle
  // Tickets" fuer seinen Hauptkontakt untergeschoben -- stattdessen nur ein Hinweis, nichts wird
  // angefasst.
  // Welle C: „unser" Demo-Kunde über isDemoCustomer (auch, wenn doku ihn zuerst angelegt hat).
  const portalCandidate = db
    .prepare("SELECT * FROM customers WHERE name_norm = ? AND deleted_at IS NULL AND merged_into IS NULL AND purged_at IS NULL")
    .get(normalizeName(PORTAL_DEMO_CUSTOMER));
  const portalCustomer = isDemoCustomer(db, portalCandidate) ? portalCandidate : null;
  if (portalCustomer) {
    // In einem frischen --dry-run existiert unser Demo-Kunde noch gar nicht (wird erst oben
    // eingefuegt, wenn dryRun=false) -- das behandelt der zweite Zweig unten separat.
    if (!portalCustomer.portal_enabled) {
      summary.portalEnabled++;
      if (!dryRun) {
        db.transaction(() => {
          const sets = ["portal_enabled = 1"];
          const params = [];
          if (!portalCustomer.portal_enabled_at) {
            sets.push("portal_enabled_at = ?");
            params.push(now);
          }
          sets.push("updated_at = ?", "version = ?");
          params.push(now, nextVersion(db));
          db.prepare(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`).run(...params, portalCustomer.id);
          logChange(db, portalCustomer.id, { actor: "seed-demo", app: "customers", ts: now, kind: "portal", summary: "Geändert: Kundenportal" });
          const primary = db.prepare("SELECT id, name, portal_access FROM contacts WHERE customer_id = ? AND is_primary = 1 AND deleted_at IS NULL").get(portalCustomer.id);
          if (primary && (!primary.portal_access || primary.portal_access === "none")) {
            db.prepare("UPDATE contacts SET portal_access = 'all', updated_at = ?, version = ? WHERE id = ?").run(now, nextVersion(db), primary.id);
            logChange(db, portalCustomer.id, {
              actor: "seed-demo", app: "customers", ts: now, kind: "portal", contactId: primary.id,
              diff: [{ field: "portalAccess", label: "Portalzugang", from: V.PORTAL_ACCESS_LABELS.none, to: V.PORTAL_ACCESS_LABELS.all }],
              summary: `Portalzugang „Alle Tickets“ für Hauptansprechpartner ${primary.name} gesetzt (Kundenportal eingeschaltet)`,
            });
            summary.portalGranted++;
          }
          // Review-Befund K2 (Nachtrag): dieselbe Timeline-Meldung wie server.js#updateCustomer
          // (emitCustomerEvent("customer.updated", …)) -- rein lokal (Tabelle `events`, Anzeige-
          // Ebene, kein Cross-App-Aufruf), recordEvent() wirft nie und schreibt nur ein gueltiges
          // Ereignis.
          recordEvent(db, {
            type: "customer.updated",
            customer_id: portalCustomer.id,
            actor: { kind: "system", name: "seed-demo" },
            subject: { type: "customer", id: portalCustomer.id, label: portalCustomer.name, url: `${PUBLIC_BASE_URL}/#/kunden/${encodeURIComponent(portalCustomer.id)}` },
            data: { fields: ["Kundenportal"] },
          });
        })();
      }
    }
    // P9 portal-eins: im Demo-Portal sind Status, Dateien und Geräte eingeschaltet (Vorführung der neuen
    // Bereiche; status/share-Seeds markieren dazu je zwei Monitore bzw. eine Freigabe). Idempotent:
    // schon an -> nichts zu tun.
    const sections = PORTAL_SECTIONS.parse(portalCustomer.portal_sections_json);
    if (!sections.status || !sections.files || !sections.devices) {
      summary.portalSections++;
      if (!dryRun) {
        db.transaction(() => {
          db.prepare("UPDATE customers SET portal_sections_json = ?, updated_at = ? WHERE id = ?").run(PORTAL_SECTIONS.serialize({ status: true, files: true, devices: true }), now, portalCustomer.id);
          logChange(db, portalCustomer.id, { actor: "seed-demo", app: "customers", ts: now, kind: "portal", summary: "Kundenportal-Abschnitte geändert: Status: an, Dateien: an, Geräte: an" });
        })();
      }
    }
    // P13 on-offboarding: Musterbau mit HALB erledigter Einrichtung (Stammdaten, Ansprechpartner,
    // doku, Portal erledigt; Vertrag, Monitore, Wissen, Notfall, Agent-Profil offen). INSERT OR
    // IGNORE je Schritt: ein zweiter Lauf und echter Fortschritt in der Akte bleiben unangetastet.
    const onboardingSeed = [
      ["stammdaten", "done", "Pflichtfelder ausgefüllt"],
      ["kontakte", "done", "2 Ansprechpartner mit E-Mail"],
      ["doku", "done", "In doku vorhanden"],
      ["portal", "done", "Portal an (Demo, ohne Einladungsmail)"],
    ];
    const hasStep = db.prepare("SELECT 1 FROM onboarding_steps WHERE customer_id = ? AND key = ?");
    const missingSteps = onboardingSeed.filter(([key]) => !hasStep.get(portalCustomer.id, key));
    if (missingSteps.length) {
      summary.onboarding++;
      if (!dryRun) {
        const ins = db.prepare("INSERT OR IGNORE INTO onboarding_steps (customer_id, key, state, detail, done_at, by, updated_at) VALUES (?, ?, ?, ?, ?, 'seed-demo', ?)");
        db.transaction(() => { for (const [key, state, detail] of missingSteps) ins.run(portalCustomer.id, key, state, detail, now, now); })();
      }
    }
  } else {
    // Kein eigener Demo-Kunde gefunden. Existiert einer mit demselben Namen, der aber NICHT von
    // diesem Seed stammt (echte Kundendaten oder ein fremder Testbestand), NICHTS anfassen, nur
    // sagen, warum. Existiert er noch gar nicht (frischer --dry-run vor der Anlage oben), zaehlt
    // das wie "wuerde eingeschaltet", genau wie die Zaehlung von Ansprechpartnern weiter oben
    // ohne echte customerId auskommt.
    if (portalCandidate) {
      console.log(`  Kundenportal NICHT verändert: ein Kunde "${PORTAL_DEMO_CUSTOMER}" existiert, wurde aber nicht von diesem Seed angelegt (keine Demo-Marke) — echte Kundendaten bleiben unangetastet.`);
    } else {
      summary.portalEnabled++;
      summary.portalSections++;
    }
  }

  summary.eventsCreated = seedTimeline(db, { dryRun, now });
  Object.assign(summary, seedGroups(db, { dryRun, now }));
  return summary;
}

// Kundengruppen (P4 rl-sms-kundengruppen): drei Gruppen, Demo-Kunden verteilt. Gruppen werden nur angelegt, wenn der
// Name fehlt (name_norm); zugeordnet wird nur ein Demo-Kunde OHNE Gruppen — was jemand von Hand geändert hat, bleibt.
const DEMO_GROUPS = [
  { name: "Wartungsvertrag Gold", color: "gelb" },
  { name: "Region Süd", color: "blau" },
  { name: "Ohne Vertrag", color: "grau" },
];
const DEMO_GROUP_MEMBERS = {
  "Musterbau GmbH": ["Wartungsvertrag Gold", "Region Süd"],
  "Zahnarztpraxis Dr. Beispiel": ["Region Süd"],
  "Kanzlei Muster & Partner": ["Ohne Vertrag"],
};

function seedGroups(db, { dryRun = false, now = Date.now() } = {}) {
  const out = { groupsCreated: 0, groupsAssigned: 0 };
  const byNorm = (name) => db.prepare("SELECT * FROM customer_groups WHERE name_norm = ?").get(normalizeName(name));
  const ids = new Map();
  for (const g of DEMO_GROUPS) {
    const existing = byNorm(g.name);
    if (existing) { ids.set(g.name, existing.id); continue; }
    out.groupsCreated++;
    if (dryRun) continue;
    const made = GROUPS.createGroup(db, { name: g.name, color: g.color }, { actor: "seed-demo", app: "seed-demo", now });
    if (made.group) ids.set(g.name, made.group.id);
  }
  const byName = db.prepare("SELECT * FROM customers WHERE name_norm = ? AND deleted_at IS NULL AND merged_into IS NULL AND purged_at IS NULL");
  for (const [customerName, groupNames] of Object.entries(DEMO_GROUP_MEMBERS)) {
    const row = byName.get(normalizeName(customerName));
    if (!row || !isDemoCustomer(db, row)) continue;
    if (GROUPS.groupsOf(db, row.id).length) continue;
    const want = groupNames.map((n) => ids.get(n)).filter(Boolean);
    if (dryRun) { if (!ids.size || want.length) out.groupsAssigned++; continue; }
    if (!want.length) continue;
    GROUPS.setCustomerGroups(db, row, want, { actor: "seed-demo", app: "seed-demo", now });
    out.groupsAssigned++;
  }
  return out;
}

// Ereignis-Rückgrat (2026-10-01): ein paar Ereignisse der neuen Katalogtypen in der Zeitleiste des
// ersten Demo-Kunden, damit die Kundenakte zeigt, was doku, know, runbooks und das Portal jetzt
// melden. Feste event_ids → idempotent (INSERT OR IGNORE). Ohne Links: es gibt die Objekte in den
// anderen Apps nicht wirklich, ein Link liefe ins Leere.
const DEMO_TIMELINE = [
  { id: "demo-backbone-01", app: "doku", type: "device.offline", hoursAgo: 30, subject: { type: "device", id: "demo-srv", label: "SRV-DEMO-01" }, data: { device: "SRV-DEMO-01" } },
  { id: "demo-backbone-02", app: "doku", type: "device.online", hoursAgo: 29, subject: { type: "device", id: "demo-srv", label: "SRV-DEMO-01" }, data: { device: "SRV-DEMO-01" } },
  { id: "demo-backbone-03", app: "doku", type: "backup.failed", hoursAgo: 20, subject: { type: "device", id: "demo-srv", label: "SRV-DEMO-01" }, data: { alarm: "Datensicherung Veeam (Demo)" } },
  { id: "demo-backbone-04", app: "doku", type: "backup.ok_again", hoursAgo: 8, subject: { type: "device", id: "demo-srv", label: "SRV-DEMO-01" }, data: { alarm: "Datensicherung Veeam (Demo)" } },
  { id: "demo-backbone-05", app: "know", type: "knowledge.created", hoursAgo: 6, subject: { type: "entry", id: "demo-kb", label: "VPN-Zugang einrichten (Demo)" }, data: { entry: "VPN-Zugang einrichten (Demo)", visibility: "kunde" } },
  { id: "demo-backbone-06", app: "runbooks", type: "runbook.finished", hoursAgo: 4, subject: { type: "run", id: "demo-run", label: "Onboarding (Demo)" }, data: { run: "Onboarding (Demo)", outcome: "erledigt" } },
  { id: "demo-backbone-07", app: "portal", type: "portal.login", hoursAgo: 2, subject: { type: "contact", id: "demo-contact", label: "Demo-Ansprechpartner" }, data: {} },
];

function seedTimeline(db, { dryRun = false, now = Date.now() } = {}) {
  const byName = db.prepare("SELECT * FROM customers WHERE name_norm = ? AND deleted_at IS NULL AND merged_into IS NULL AND purged_at IS NULL");
  const customer = demoCustomers().map((d) => byName.get(normalizeName(d.name))).find((row) => isDemoCustomer(db, row));
  if (!customer) return dryRun ? DEMO_TIMELINE.length : 0;
  let created = 0;
  for (const e of DEMO_TIMELINE) {
    if (db.prepare("SELECT 1 FROM events WHERE event_id = ?").get(e.id)) continue;
    created++;
    if (dryRun) continue;
    recordEvent(db, {
      event_id: e.id,
      type: e.type,
      ts: new Date(now - e.hoursAgo * 3600 * 1000).toISOString(),
      customer_id: customer.id,
      actor: { kind: "system", name: "seed-demo" },
      subject: e.subject,
      data: e.data,
    }, { app: e.app });
  }
  return created;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`customers Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Ansprechpartner ${verb}: ${summary.contactsCreated} (bereits vorhanden: ${summary.contactsExisting})`);
  console.log(`  Tag-Vorschläge ${verb}: ${summary.tagsCreated}`);
  if (summary.enriched) console.log(`  Ergänzt (Rollen/Abrechnung in leere Felder): ${summary.enriched}`);
  if (summary.automation) console.log(`  Automatik-Schalter ${dryRun ? "würden gesetzt" : "gesetzt"}: ${summary.automation} Kunde(n)`);
  if (summary.portalEnabled) {
    console.log(`  Kundenportal ${dryRun ? "würde eingeschaltet" : "eingeschaltet"} für "${PORTAL_DEMO_CUSTOMER}"${summary.portalGranted ? " (Hauptansprechpartner bekommt \"Alle Tickets\")" : ""}`);
  }
  if (summary.portalSections) {
    console.log(`  Portal-Bereiche Status, Dateien und Geräte ${dryRun ? "würden eingeschaltet" : "eingeschaltet"} für "${PORTAL_DEMO_CUSTOMER}"`);
  }
  if (summary.groupsCreated || summary.groupsAssigned) console.log(`  Kundengruppen ${verb}: ${summary.groupsCreated}, Kunden zugeordnet: ${summary.groupsAssigned}`);
  if (summary.eventsCreated) console.log(`  Zeitleiste: ${summary.eventsCreated} Demo-Ereignis(se) ${verb}`);
  if (summary.onboarding) console.log(`  Einrichtung (halb erledigt) ${dryRun ? "würde vorbelegt" : "vorbelegt"} für "${PORTAL_DEMO_CUSTOMER}"`);
  if (!dryRun && summary.customersCreated === 0 && summary.contactsCreated === 0 && summary.tagsCreated === 0 && !summary.enriched && !summary.portalEnabled && !summary.portalSections && !summary.automation && !summary.eventsCreated && !summary.onboarding && !summary.groupsCreated && !summary.groupsAssigned) {
    console.log("  Bereits vorhanden — nichts zu tun.");
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  try {
    printSummary(run({ dryRun }), dryRun);
  } catch (err) {
    console.error("Demo-Seed fehlgeschlagen:", err.message);
    process.exit(1);
  }
}

module.exports = { run, demoCustomers, isDemoCustomer, DEMO_TAGS, DEMO_GROUPS, DEMO_GROUP_MEMBERS };
