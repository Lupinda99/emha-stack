#!/usr/bin/env node
// Demo-Seed für emergency: legt die drei fiktiven Demo-Kunden mit Notfallhandbuch-Daten an —
// Musterbau GmbH vollständig, Zahnarztpraxis Dr. Beispiel etwa zu 60 %, Kanzlei Muster & Partner
// nur mit Kontakten. Telefonnummern sind erfunden (0800-/0731-Muster), Domains .example.
// Idempotent über den Kundennamen: ein zweiter Lauf legt nichts doppelt an.
"use strict";

const { getDb } = require("./lib/db");
const { STANDARD_SCENARIOS } = require("./lib/templates");
const releases = require("./lib/releases");
const { createContentLoader } = require("./lib/content");
const { STANDARD_DUTIES } = require("./lib/duties");
const { DEFAULT_ALARM_LEVELS, ALARM_LEVELS } = require("./lib/alarm");

const HELP = `Demo-Seed für emergency

Legt drei fiktive Demo-Kunden mit Notfallkontakten, kritischen Systemen, Szenarien und
Handbuch-Angaben an, bei Musterbau zusätzlich Einstufung, Meldepflichten, Alarmierung,
Geschäftsprozesse und Übungen (auch als Ergänzung eines bestehenden Demo-Kunden). Erkennt vorhandene Demo-Daten am Kundennamen und legt nichts doppelt an.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

function inOneYear() {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}
function daysAgo(n) {
  return Date.now() - n * 24 * 60 * 60 * 1000;
}

function scenarioByKind(kind) {
  const t = STANDARD_SCENARIOS.find((s) => s.kind === kind);
  return { kind: t.kind, title: t.title, immediate_steps: t.immediate_steps, dont_do: t.dont_do, escalation: t.escalation };
}

const DEMO_CUSTOMERS = [
  {
    name: "Musterbau GmbH",
    address: "Musterstraße 12, 89073 Ulm",
    notes: "Bauunternehmen, 45 Arbeitsplätze, Serverraum im EG neben der Buchhaltung.",
    contacts: [
      { role: "Systemhaus Bereitschaft", name: "Systemhaus-Hotline (24/7)", phone: "0800 1234567", phone_alt: "0731 9876543", email: "notfall@systemhaus.example", availability: "rund um die Uhr", is_primary: 1 },
      { role: "IT-Verantwortlicher Kunde", name: "Peter Mustermann", phone: "0731 1234560", phone_alt: "0170 1234567", email: "p.mustermann@musterbau.example", availability: "Mo–Fr 7–17 Uhr" },
      { role: "Geschäftsführung", name: "Sabine Muster", phone: "0731 1234561", phone_alt: "0171 1234567", email: "s.muster@musterbau.example", availability: "werktags, im Notfall jederzeit" },
      { role: "Internetanbieter (Störung)", name: "Beispiel-Telekom Geschäftskunden", phone: "0800 3301000", phone_alt: "", email: "", availability: "24/7, Kundennummer 4711-0815 bereithalten" },
      { role: "Versicherung (Cyber)", name: "Muster-Versicherung AG, Schadenhotline", phone: "0800 5550100", phone_alt: "", email: "schaden@muster-versicherung.example", availability: "Mo–Fr 8–18 Uhr, Police MB-2024-117" },
    ],
    systems: [
      { name: "Firewall / Internetzugang", kind: "Netz", criticality: "hoch", location: "Serverraum EG, Rack 1 oben", depends_on: "Stromversorgung, Glasfaseranschluss", recovery_steps: "1. Netzteil und Glasfaser-Modem prüfen (LEDs).\n2. Firewall einschalten, 3 Minuten warten.\n3. Von einem Arbeitsplatz https://example.com aufrufen.\n4. Bei Ausfall: Konfigurationssicherung liegt im Passwort-Tresor des Systemhauses.", rto_hours: 4, rpo_hours: 24, backup_location: "Konfigurationsexport wöchentlich im Systemhaus-Tresor", notes: "" },
      { name: "Core-Switch", kind: "Netz", criticality: "hoch", location: "Serverraum EG, Rack 1", depends_on: "Stromversorgung", recovery_steps: "1. Einschalten, 2 Minuten warten, bis alle Port-LEDs stabil sind.\n2. Uplink zur Firewall prüfen (Port 48).", rto_hours: 4, rpo_hours: null, backup_location: "Konfiguration im Systemhaus-Tresor", notes: "Ersatzgerät beim Systemhaus vorrätig." },
      { name: "NAS Dateiablage", kind: "Server", criticality: "hoch", location: "Serverraum EG, Rack 1 Mitte", depends_on: "Core-Switch", recovery_steps: "1. Einschalten, Startvorgang dauert ca. 5 Minuten (Piepton).\n2. Freigaben prüfen: \\\\nas01\\projekte muss erreichbar sein.\n3. Bei Datenverlust: Snapshots der letzten 14 Tage direkt am NAS wiederherstellbar.", rto_hours: 8, rpo_hours: 24, backup_location: "Täglich auf externe Festplatte (Wechselset, Tresor Büro GF) + Cloud-Backup", notes: "" },
      { name: "Hypervisor HV01 (Domänencontroller, Fileserver)", kind: "Server", criticality: "hoch", location: "Serverraum EG, Rack 1 unten", depends_on: "Core-Switch, NAS Dateiablage", recovery_steps: "1. Einschalten, 10 Minuten warten.\n2. Reihenfolge der VMs: DC01 → FS01 → APP01.\n3. Anmeldung an einem Arbeitsplatz mit Domänenkonto testen.\n4. Bei Totalausfall Wiederherstellung aus Veeam-Backup durch das Systemhaus (ca. 6 Stunden).", rto_hours: 8, rpo_hours: 24, backup_location: "Veeam auf NAS + Offsite-Kopie beim Systemhaus", notes: "USV trägt ca. 25 Minuten." },
      { name: "Bausoftware (APP01)", kind: "Dienst", criticality: "mittel", location: "VM auf HV01", depends_on: "Hypervisor HV01, SQL-Server auf APP01", recovery_steps: "1. VM APP01 starten.\n2. Dienst „Bausoftware Server“ prüfen (services.msc).\n3. Testanmeldung durch die Buchhaltung.", rto_hours: 24, rpo_hours: 24, backup_location: "In Veeam-Sicherung von HV01 enthalten", notes: "Hersteller-Hotline: 0800 7778890 (fiktiv)" },
      { name: "Telefonanlage (Cloud-PBX)", kind: "Telefonie", criticality: "mittel", location: "Cloud, Anbieter Beispiel-Voice", depends_on: "Firewall / Internetzugang", recovery_steps: "1. Bei Internetausfall Rufumleitung auf Mobilnummer im Anbieterportal setzen (Zugang im Tresor).\n2. Tischtelefone neu starten, sobald Internet zurück ist.", rto_hours: 4, rpo_hours: null, backup_location: "Konfiguration beim Anbieter", notes: "" },
      { name: "Microsoft 365 (E-Mail, Teams)", kind: "Cloud", criticality: "mittel", location: "Cloud", depends_on: "Internetzugang", recovery_steps: "1. Status unter https://status.example prüfen.\n2. Zugriff per Mobilfunk-Hotspot möglich.\n3. Bei kompromittierten Konten: Systemhaus setzt Kennwörter zurück und beendet Sitzungen.", rto_hours: 8, rpo_hours: 24, backup_location: "Drittanbieter-Backup der Postfächer (täglich)", notes: "" },
    ],
    scenarios: ["ransomware", "stromausfall", "internetausfall", "datenverlust"].map(scenarioByKind).concat([
      { kind: "hardwaredefekt", title: "Hardwaredefekt am Server", immediate_steps: "Gerät ausschalten, wenn es Brand- oder Schmorgeruch gibt – sonst eingeschaltet lassen.\nFehlermeldung oder LED-Anzeige fotografieren.\nSystemhaus-Bereitschaft anrufen.\nErsatzteile/Ersatzgerät: siehe Notizen des Systems.", dont_do: "Kein Gerät öffnen.\nKeine Festplatten aus dem RAID ziehen.", escalation: "Systemhaus-Bereitschaft → Hersteller-Support (Service-Vertrag Nr. MB-HW-2024)." },
    ]),
    meta: { version: "2.1", valid_until: inOneYear(), approved_by: "Sabine Muster (Geschäftsführung)", last_reviewed_at: daysAgo(30), storage_note: "Gedruckt im roten Ordner „IT-Notfall“ im Sekretariat und im Serverraum; Notfallkarte am Schwarzen Brett.", custom_intro: "Dieses Handbuch beschreibt, was bei einem IT-Notfall in der Musterbau GmbH zu tun ist. Es richtet sich an alle Mitarbeitenden – nicht nur an die IT." },
  },
  {
    name: "Zahnarztpraxis Dr. Beispiel",
    address: "Beispielweg 3, 86150 Augsburg",
    notes: "Praxis mit 6 Behandlungsplätzen, Praxisverwaltung auf lokalem Server.",
    contacts: [
      { role: "Systemhaus Bereitschaft", name: "Systemhaus-Hotline (24/7)", phone: "0800 1234567", phone_alt: "", email: "notfall@systemhaus.example", availability: "rund um die Uhr", is_primary: 1 },
      { role: "IT-Verantwortliche Kundin", name: "Dr. Anna Beispiel", phone: "0821 5550123", phone_alt: "0172 5550123", email: "praxis@dr-beispiel.example", availability: "Praxiszeiten Mo–Fr" },
      { role: "Praxismanagement", name: "Karin Beispiel", phone: "0821 5550124", phone_alt: "", email: "", availability: "Mo–Do 8–17 Uhr" },
    ],
    systems: [
      { name: "Praxisserver (Praxisverwaltung, Röntgen)", kind: "Server", criticality: "hoch", location: "Abstellraum hinter der Anmeldung", depends_on: "Switch, USV", recovery_steps: "1. Einschalten, 5 Minuten warten.\n2. Praxisverwaltung an der Anmeldung starten.\n3. Röntgenbild-Abruf testen.", rto_hours: 4, rpo_hours: 24, backup_location: "Tägliche Sicherung auf externe Platte (Wechselset) + Cloud", notes: "" },
      { name: "Internetzugang / Router", kind: "Netz", criticality: "mittel", location: "Abstellraum, Regal oben", depends_on: "Stromversorgung", recovery_steps: "", rto_hours: 8, rpo_hours: null, backup_location: "", notes: "Telematikinfrastruktur hängt daran." },
    ],
    scenarios: ["ransomware", "stromausfall"].map(scenarioByKind),
    meta: { version: "1.0", valid_until: null, approved_by: "", last_reviewed_at: daysAgo(200), storage_note: "Ordner an der Anmeldung", custom_intro: "" },
  },
  {
    name: "Kanzlei Muster & Partner",
    address: "Musterplatz 1, 70173 Stuttgart",
    notes: "Rechtsanwaltskanzlei, 12 Arbeitsplätze, überwiegend Cloud-Dienste.",
    contacts: [
      { role: "Systemhaus Bereitschaft", name: "Systemhaus-Hotline (24/7)", phone: "0800 1234567", phone_alt: "", email: "notfall@systemhaus.example", availability: "rund um die Uhr", is_primary: 1 },
      { role: "Kanzleileitung", name: "RA Max Muster", phone: "0711 5550100", phone_alt: "0173 5550100", email: "m.muster@kanzlei-muster.example", availability: "werktags 8–19 Uhr" },
    ],
    systems: [],
    scenarios: [],
    meta: { version: "1.0", valid_until: null, approved_by: "", last_reviewed_at: null, storage_note: "", custom_intro: "" },
  },
];

// emergency-tiefe (BSI 200-4/NIS2): Einstufung, Meldepflicht-Matrix, Alarmierung, Geschäftsprozesse
// und zwei Übungen für Musterbau. Wird bei neuen Kunden vor der Demo-Freigabe angelegt und bei
// bestehenden Demo-Kunden nur ergänzt, solange dort noch nichts davon erfasst ist.
const BSI_DEMO = {
  "Musterbau GmbH": {
    profile: { nis2_class: "wichtig", kritis: 0, dpa_state: "BW", dpa_contact: "Datenschutzbeauftragte: Kanzlei Beispiel, 0731 5550000", insurer: "Muster-Versicherung AG", insurance_policy: "MB-2024-117", insurance_hotline: "0800 5550100", insurance_deadline_hours: 48 },
    chain: {
      notfall: [["Systemhaus Bereitschaft", 15], ["Geschäftsführung", 30], ["IT-Verantwortlicher Kunde", 60]],
      krise: [["Geschäftsführung", 30], ["Systemhaus Bereitschaft", 15], ["Versicherung (Cyber)", null]],
    },
    processes: [
      {
        name: "Auftragsannahme und Kalkulation", owner: "Geschäftsführung", criticality: "hoch", mtpd_hours: 24, rto_target_hours: 8, rpo_target_hours: 24,
        impact_finance: 3, impact_reputation: 2, impact_operations: 3,
        systems: ["Firewall / Internetzugang", "Core-Switch", "Hypervisor HV01 (Domänencontroller, Fileserver)", "Bausoftware (APP01)"],
        emergency_operation: ["Aufträge auf Papierformular (Ordner Sekretariat) annehmen", "Kalkulation vorläufig mit Tabellenvorlage auf einem Notebook"].join("\n"),
      },
      {
        name: "Baustellenkommunikation", owner: "IT-Verantwortlicher Kunde", criticality: "mittel", mtpd_hours: 8, rto_target_hours: 4, rpo_target_hours: null,
        impact_operations: 3,
        systems: ["Telefonanlage (Cloud-PBX)", "Microsoft 365 (E-Mail, Teams)"],
        emergency_operation: "Diensthandys nutzen, Rufumleitung im Anbieterportal setzen",
      },
    ],
    exercises: [
      { kind: "tabletop", title: "Planspiel Ransomware mit Geschäftsführung", scenario: "ransomware", performedDaysAgo: 120, participants: "Geschäftsführung, IT-Verantwortlicher, Systemhaus", result: "maengel", findings: "Versicherungs-Hotline war nicht bekannt; Offline-Backup nicht getestet.", measures: "Hotline auf die Notfallkarte; Rücksicherungstest einplanen", measuresDueDays: 30, measuresDone: 1 },
      { kind: "wiederherstellung", title: "Rücksicherung Fileserver aus Veeam", scenario: "datenverlust", plannedInDays: 45 },
    ],
  },
};

function addBsiExtras(db, customerId, extras) {
  const contacts = db.prepare("SELECT id, role FROM contacts WHERE customer_id = ?").all(customerId);
  const systems = db.prepare("SELECT id, name FROM systems WHERE customer_id = ?").all(customerId);
  const scenarios = db.prepare("SELECT id, kind FROM scenarios WHERE customer_id = ?").all(customerId);
  const byRole = (role) => (contacts.find((c) => c.role === role) || {}).id;
  const p = extras.profile;
  db.prepare(
    `INSERT INTO notification_profile (customer_id, nis2_class, kritis, dpa_state, dpa_contact, insurer, insurance_policy, insurance_hotline, insurance_deadline_hours, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Demo-Seed')`
  ).run(customerId, p.nis2_class, p.kritis, p.dpa_state, p.dpa_contact, p.insurer, p.insurance_policy, p.insurance_hotline, p.insurance_deadline_hours, Date.now());
  const insDuty = db.prepare(
    `INSERT INTO notification_duties (customer_id, key, label, recipient, legal_basis, deadline_hours, deadline_rule, trigger_kind, channel, notes, active, order_index)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  );
  STANDARD_DUTIES.forEach((d, i) => insDuty.run(customerId, d.key, d.label, d.recipient, d.legal_basis, d.deadline_hours, d.deadline_rule, d.trigger, d.channel, d.notes, i));
  for (const level of ALARM_LEVELS) {
    const t = DEFAULT_ALARM_LEVELS[level];
    db.prepare("INSERT INTO alarm_levels (customer_id, level, criteria, decided_by, actions) VALUES (?, ?, ?, ?, ?)").run(customerId, level, t.criteria, t.decided_by, t.actions);
    (extras.chain[level] || []).forEach(([role, reach], i) => {
      const cid = byRole(role);
      if (cid) db.prepare("INSERT INTO alarm_chain (customer_id, level, contact_id, order_index, reach_minutes) VALUES (?, ?, ?, ?, ?)").run(customerId, level, cid, i, reach);
    });
  }
  extras.processes.forEach((pr, i) => {
    const pid = Number(
      db
        .prepare(
          `INSERT INTO processes (customer_id, name, owner_contact_id, criticality, mtpd_hours, rto_target_hours, rpo_target_hours, emergency_operation, impact_finance, impact_legal, impact_reputation, impact_operations, order_index)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(customerId, pr.name, byRole(pr.owner) || null, pr.criticality, pr.mtpd_hours, pr.rto_target_hours, pr.rpo_target_hours, pr.emergency_operation,
          pr.impact_finance ?? null, pr.impact_legal ?? null, pr.impact_reputation ?? null, pr.impact_operations ?? null, i).lastInsertRowid
    );
    for (const name of pr.systems) {
      const s = systems.find((x) => x.name === name);
      if (s) db.prepare("INSERT OR IGNORE INTO process_systems (process_id, system_id) VALUES (?, ?)").run(pid, s.id);
    }
  });
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  for (const e of extras.exercises) {
    const sc = scenarios.find((x) => x.kind === e.scenario);
    db.prepare(
      `INSERT INTO exercises (customer_id, scenario_id, kind, title, planned_on, performed_on, participants, result, findings, measures, measures_due, measures_done, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Demo-Seed')`
    ).run(customerId, sc ? sc.id : null, e.kind, e.title, e.plannedInDays != null ? day(e.plannedInDays) : null, e.performedDaysAgo != null ? day(-e.performedDaysAgo) : null,
      e.participants || "", e.result || "", e.findings || "", e.measures || "", e.measuresDueDays != null ? day(-e.performedDaysAgo + e.measuresDueDays) : null, e.measuresDone ? 1 : 0, Date.now());
  }
}

function hasBsiData(db, customerId) {
  for (const t of ["notification_profile", "notification_duties", "alarm_levels", "processes", "exercises"]) {
    if (db.prepare(`SELECT 1 FROM ${t} WHERE customer_id = ? LIMIT 1`).get(customerId)) return true;
  }
  return false;
}

function findCustomer(db, name) {
  return db.prepare("SELECT * FROM customers WHERE name = ?").get(name);
}

function run({ dryRun = false } = {}) {
  const db = getDb();
  const summary = { customersCreated: 0, customersExisting: 0, contactsCreated: 0, systemsCreated: 0, scenariosCreated: 0, bsiAdded: 0 };
  const content = createContentLoader(db);
  const snapshotOf = (customer, full) => ({
    customer: { name: customer.name, address: customer.address },
    contacts: full.contacts, systems: full.systems, scenarios: full.scenarios, meta: full.meta,
    profile: full.profile, duties: full.duties, alarm: full.alarm, processes: full.processes, processLinks: full.processLinks,
    exercises: full.exercises.slice(0, 20), revisions: [],
  });

  const insertCustomer = db.prepare("INSERT INTO customers (name, address, notes, created_at) VALUES (?, ?, ?, ?)");
  const insertContact = db.prepare("INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const insertSystem = db.prepare(
    "INSERT INTO systems (customer_id, name, kind, criticality, location, depends_on, restart_order, recovery_steps, rto_hours, rpo_hours, backup_location, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insertScenario = db.prepare("INSERT INTO scenarios (customer_id, kind, title, immediate_steps, dont_do, escalation, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const insertMeta = db.prepare("INSERT INTO handbook_meta (customer_id, version, valid_until, approved_by, last_reviewed_at, storage_note, custom_intro) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const insertRevision = db.prepare("INSERT INTO revisions (customer_id, actor, summary, created_at) VALUES (?, ?, ?, ?)");
  // Demo-Kunden mit „Freigegeben durch“ bekommen eine echte Freigabe (E1), damit die Demo den
  // Status „✓ freigegeben“ zeigt statt „noch nicht freigegeben“.
  const insertRelease = db.prepare(
    `INSERT INTO handbook_releases (customer_id, version_no, version_label, approved_by, approved_on, note, released_by, released_at, content_hash, snapshot_json, snapshot_sha256)
     VALUES (?, 1, ?, ?, ?, 'Demo-Freigabe', 'Demo-Seed', ?, ?, ?, ?)`
  );

  const tx = db.transaction(() => {
    for (const def of DEMO_CUSTOMERS) {
      // Idempotenz am Kundennamen: existiert der Kunde, wird nichts darunter angefasst — auch nicht
      // ergänzt, damit ein Seed nie in echte, nachträglich bearbeitete Daten hineinschreibt.
      const existing = findCustomer(db, def.name);
      if (existing) {
        summary.customersExisting++;
        // BSI-Ergänzung (emergency-tiefe) nur, solange beim Demo-Kunden nichts davon erfasst ist.
        const extras = BSI_DEMO[def.name];
        if (!extras || hasBsiData(db, existing.id)) continue;
        summary.bsiAdded++;
        if (dryRun) continue;
        const latest = db.prepare("SELECT * FROM handbook_releases WHERE customer_id = ? ORDER BY version_no DESC, id DESC LIMIT 1").get(existing.id);
        const wasCurrent = !!latest && latest.content_hash === releases.contentHash({ customer: existing, ...content.load(existing.id) });
        addBsiExtras(db, existing.id, extras);
        insertRevision.run(existing.id, "Demo-Seed", "Demo-Daten ergänzt: Einstufung, Meldepflichten, Alarmierung, Geschäftsprozesse, Übungen", Date.now());
        // War die Demo-Freigabe aktuell, bleibt sie es: neue Demo-Freigabe mit dem ergänzten Stand.
        if (wasCurrent && !latest.legacy) {
          const full = content.load(existing.id);
          const versionNo = releases.nextVersionNo(db.prepare("SELECT version_no, version_label FROM handbook_releases WHERE customer_id = ?").all(existing.id));
          const label = releases.nextVersionLabel(versionNo);
          db.prepare("UPDATE handbook_meta SET version = ? WHERE customer_id = ?").run(label, existing.id);
          const snapshot = JSON.stringify(snapshotOf(existing, content.load(existing.id)));
          db.prepare(
            `INSERT INTO handbook_releases (customer_id, version_no, version_label, approved_by, approved_on, note, released_by, released_at, content_hash, snapshot_json, snapshot_sha256)
             VALUES (?, ?, ?, ?, ?, 'Demo-Freigabe (BSI-Ergänzung)', 'Demo-Seed', ?, ?, ?, ?)`
          ).run(existing.id, versionNo, label, latest.approved_by, new Date().toISOString().slice(0, 10), Date.now(),
            releases.contentHash({ customer: existing, ...full }), snapshot, releases.sha256(snapshot));
        }
        continue;
      }
      summary.customersCreated++;
      summary.contactsCreated += def.contacts.length;
      summary.systemsCreated += def.systems.length;
      summary.scenariosCreated += def.scenarios.length;
      if (BSI_DEMO[def.name]) summary.bsiAdded++;
      if (dryRun) continue;
      const now = Date.now();
      const customerId = Number(insertCustomer.run(def.name, def.address, def.notes, now).lastInsertRowid);
      def.contacts.forEach((c, i) => insertContact.run(customerId, c.role, c.name, c.phone, c.phone_alt || "", c.email || "", c.availability || "", i, c.is_primary ? 1 : 0));
      def.systems.forEach((s, i) => insertSystem.run(customerId, s.name, s.kind, s.criticality, s.location, s.depends_on, i, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes));
      def.scenarios.forEach((s, i) => insertScenario.run(customerId, s.kind, s.title, s.immediate_steps, s.dont_do, s.escalation, i));
      insertMeta.run(customerId, def.meta.version, def.meta.valid_until, def.meta.approved_by, def.meta.last_reviewed_at, def.meta.storage_note, def.meta.custom_intro);
      insertRevision.run(customerId, "Demo-Seed", `Kunde „${def.name}“ mit Demo-Daten angelegt`, now);
      if (BSI_DEMO[def.name]) addBsiExtras(db, customerId, BSI_DEMO[def.name]);
      if (def.meta.approved_by) {
        const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
        // Gleicher Inhalt wie die Prüfsumme des Servers (lib/content.js), inkl. BSI-Ergänzung.
        const data = content.load(customerId);
        const snapshot = JSON.stringify(snapshotOf(customer, data));
        insertRelease.run(customerId, def.meta.version, def.meta.approved_by, new Date(def.meta.last_reviewed_at || now).toISOString().slice(0, 10), now,
          releases.contentHash({ customer, ...data }), snapshot, releases.sha256(snapshot));
      }
    }
  });
  tx();
  return summary;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`emergency Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Kontakte ${verb}: ${summary.contactsCreated}`);
  console.log(`  Systeme ${verb}: ${summary.systemsCreated}`);
  console.log(`  Szenarien ${verb}: ${summary.scenariosCreated}`);
  console.log(`  BSI-Ergänzung (Meldepflichten, Alarmierung, Prozesse, Übungen): ${summary.bsiAdded}`);
  if (!dryRun && summary.customersCreated === 0 && summary.bsiAdded === 0) console.log("  Bereits vorhanden — nichts zu tun.");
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

module.exports = { run, DEMO_CUSTOMERS };
