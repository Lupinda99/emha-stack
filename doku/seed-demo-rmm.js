"use strict";

// Demo-Daten für die RMM- und Betriebsfunktionen von doku (Agenten, Alarme, Vorfälle, Jobs, Patches,
// Wartungsfenster, Richtlinien, Benachrichtigungen, Microsoft 365, Fernsitzungen, Neustart-
// Rückfragen, Fristen-Erinnerungen, Papierkorb, Offboarding, Passwort-Historie).
//
// Wird von seed-demo.js aufgerufen, NACHDEM die drei Demo-Kunden stehen, und hängt sich an deren
// Standorte, Geräte, Benutzer und Zugänge. Eigenschaften wie beim Kunden-Seed:
//
//  1. IDEMPOTENT. Je Demo-Kunde genau einmal; die Marke ist ein audit_log-Eintrag
//     (actor 'seed-demo', entity_type 'rmm_demo'). Angefasst werden nur Kunden, die seed-demo.js
//     selbst angelegt hat (audit_log 'customer'/'created' von 'seed-demo') — ein echter Kunde, der
//     zufällig „Musterbau GmbH" heißt, bekommt keine erfundenen Agenten.
//  2. Nur INSERT, mit zwei Ausnahmen, die den App-Pfad gehen: der Papierkorb-Eintrag entsteht über
//     trash.moveToTrash() an einem eigens dafür angelegten Datensatz (die Funktion löscht diese eine
//     Zeile, wie beim Löschen in der Oberfläche), und Microsoft 365 läuft über applySnapshot() /
//     refreshSuggestions() aus lib/m365-sync.js — dieselben Funktionen wie der echte Abgleich.
//  3. Geheimnisse wie in der App: encryptField(value, fieldAad(Tabelle, Spalte, Kunde)).
//  4. Nichts Kundenübergreifendes: keine globalen Checks, Richtlinien, Freigaben, Skripte,
//     Agent-Releases, Feature-Flags, Fristen-Vorgaben oder Schwachstellen-Caches — das würde echte
//     Kunden und echte Agenten mit betreffen. Siehe EXCLUDED_TABLES.
//
// Die Marke im Prüfprotokoll macht den Kunden zum Demo-Kunden (lib/demo-customers.js): Check-Lauf,
// Alarm-Benachrichtigungen und Fristen-Mails überspringen ihn. Sonst gingen Offline-Alarme und
// Fristen-Erinnerungen über erfundene Kunden an echte Empfänger.
//
// Zeitstempel liegen RELATIV zum Lauf. Die Agenten melden sich nie wieder; ihre letzten
// Lebenszeichen sind so gestaffelt, dass die Fehlalarm-Schutzlogik (lib/intake-guard.js) daraus
// weder eine Eingangslücke noch einen „Standort offline" ableitet — siehe AGENT_STAMPS.

const nodeCrypto = require("crypto");
const { encryptField, fieldAad } = require("./crypto-fields");
// Grenze der Enrollment-Token (Paket H1): ohne npm-Pakete ladbar, gilt auch im Trockenlauf.
const enrollmentExpiry = require("./lib/enrollment-expiry");

const ACTOR = "seed-demo";
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Erfundene Techniker-Kürzel für created_by/acknowledged_by & Co.
const TECH = { a: "t.kaiser", b: "l.brenner", c: "j.albrecht" };

// Gleiche Form wie agent-api.newToken(): ohne das Präfix verwirft der Server den Token beim
// Registrieren stillschweigend — und das Installationspaket eines Demo-Standorts reicht genau
// diesen Token weiter (2026-09-28: „neue Geräte kommen nicht rein").
const enrollToken = () => "emha_" + nodeCrypto.randomBytes(32).toString("base64url");

// --- Welche Tabellen der Seed füllt und welche bewusst nicht ------------------------------------
//
// seed-demo-rmm.test.js gleicht diese Listen mit allen rmm_*-Tabellen der Migrationen ab: eine neue
// Migration mit neuer rmm_-Tabelle muss hier eingetragen werden — befüllt oder mit Begründung
// ausgenommen —, sonst wird die CI rot und die Tabelle bleibt nicht unbemerkt leer.

const SEEDED_TABLES = [
  "rmm_agents", "rmm_agent_credentials", "rmm_agent_reenrollments", "rmm_enrollment_profiles",
  "rmm_alerts", "rmm_checks", "rmm_check_state", "rmm_check_overrides",
  "rmm_commands", "rmm_device_groups",
  "rmm_device_metrics", "rmm_device_metrics_hourly", "rmm_device_metrics_daily",
  "rmm_device_patches", "rmm_patch_approvals", "rmm_patch_holds",
  "rmm_swupdate_state", "rmm_swupdate_approvals", "rmm_swupdate_log",
  "rmm_backup_agents", "rmm_backup_jobs", "rmm_backup_runs",
  "rmm_av_agents", "rmm_av_threats",
  "rmm_health_daily", "rmm_health_customer_daily", "rmm_device_events", "rmm_device_hardware",
  "rmm_automation_rules", "rmm_automation_runs", "rmm_automation_events",
  "rmm_device_secrets", "rmm_device_software", "rmm_device_software_upgrades", "rmm_software_catalog",
  "rmm_file_transfers", "rmm_incidents", "rmm_incident_events",
  "rmm_jobs", "rmm_job_runs", "rmm_job_run_targets", "rmm_scripts", "rmm_script_versions",
  "rmm_maintenance", "rmm_network_scans",
  "rmm_notification_rules", "rmm_notification_log",
  "rmm_policies", "rmm_policy_rules", "rmm_reboot_requests",
  "rmm_remote_sessions", "rmm_remote_grants", "rmm_terminal_sessions", "rmm_terminal_input",
  "rmm_snmp_targets", "rmm_snmp_status",
  "rmm_sync_suggestions", "rmm_sync_field_rules",
  // Nicht rmm_, aber aus derselben Runde:
  "m365_tenants", "m365_users", "m365_subscriptions", "m365_user_licenses", "m365_suggestions", "m365_sync_runs",
  "doku_reminder_log", "doku_reminder_overrides", "record_trash", "customer_offboarding",
  "secret_history", "secret_rotation_flags",
];

const EXCLUDED_TABLES = {
  rmm_agent_presence: "Merkzettel des Ereignis-Rückgrats (zuletzt gemeldeter Online-Zustand je Agent) — füllt der Check-Lauf selbst, Demo-Kunden nie",
  rmm_agent_releases: "global: ein Release würde echten Agenten als Update angeboten (signiertes Manifest nötig)",
  rmm_agent_versions: "globale Einzeilen-Konfiguration (empfohlene/Mindest-Version) für alle Agenten",
  rmm_feature_flags: "Schalter verändern das Verhalten der App, auch kundenbezogen — keine Demo-Daten",
  rmm_software_cpe: "globaler Cache des NVD-Abgleichs; erfundene Zuordnungen träfen echte Geräte mit derselben Software",
  rmm_software_cves: "globaler Cache des NVD-Abgleichs; erfundene CVEs erschienen bei echten Geräten",
  rmm_software_cve_checks: "globaler Cache des NVD-Abgleichs (füllt runCve aus der Demo-Software selbst)",
  rmm_ticket_outbox: "Warteschlange an die Tickets-App — jede Zeile würde dort ein echtes Ticket anlegen",
  rmm_mesh_users: "je echtem Authentik-Konto ein MeshCentral-Benutzer; der Aufräumlauf würde Fantasie-Konten in MeshCentral löschen wollen",
  rmm_inventory_uploads: "Rohdaten des Inventar-Sammlers; die Abgleich-Vorschläge kommen ohne Upload (rmm_sync_suggestions)",
  rmm_holds: "Bedenkzeit-Anträge entstehen nur aus echten Aktionen; ein erfundener gehaltener Befehl ginge nach Ablauf in die Warteschlange",
  rmm_signing_keys: "Signierschlüssel entstehen nur mit einem echten Authenticator (WebAuthn) — die Demo kann keine Signaturen erzeugen (Paket H2)",
  rmm_trustlist: "Vertrauensliste ist offline mit dem Release-Schlüssel signiert und gilt global für alle Agenten — nie erfinden",
  rmm_signature_blocks: "Sperrprotokoll der Automatik im Modus „erzwingen“ — füllt command-queue.js selbst, Demo-Kunden stehen auf „warnen“",
  rmm_hold_settings: "setzt seed-demo.js selbst (runBedenkzeit, idempotent, auch für schon befüllte Demo-Kunden) — nicht je RMM-Marke",
  rmm_compliance: "Ergebnis des Grundschutz-Abgleichs — rechnet lib/compliance-store.js aus Soll-Vorgaben und Gerätebild (seed-demo.js stößt ihn nach dem Seed an), nie von Hand",
  rmm_device_security: "Inventar-Block security liefert erst Agent 2.8; die Demo-Agenten sind 2.7 — ihre Regeln zeigen bewusst „unbekannt – ab Agent 2.8“",
  rmm_canary_hits: "Köder-Treffer meldet nur ein echter Agent ab 2.8; ein erfundener öffnete einen Vorfall mit angehaltener Automatik — die Demo zeigt die Richtlinie (Köderdateien an, nur melden)",
};

// Tabellen außerhalb von rmm_*, die bewusst leer bleiben (Bericht/Test, keine Pflicht):
const EXCLUDED_OTHER = {
  doku_reminder_settings: "globale Vorlaufstufen je Fristart — gelten für alle Kunden, Standard [60, 30, 7] bleibt",
};

// --- Letzte Lebenszeichen (Minuten vor dem Lauf) --------------------------------------------------
//
// Die Staffelung ist Absicht (lib/intake-guard.js, Stand Migration 050):
//  * Eingangslücke „total": nur Musterbau liegt im 30-Minuten-Fenster des jüngsten Agenten → ein
//    Kunde, keine Lücke (fleetMinCustomers 2).
//  * Eingangslücke „teilweise": nur die drei Musterbau-Server liegen in den 120 Minuten → ein Kunde
//    (serverMinCustomers 3). Praxis- und Kanzlei-Server sind älter als zwei Stunden.
//  * Standort offline: Standorte mit mindestens drei Agenten haben zwei oder drei Server, deren
//    Lebenszeichen mehr als 6 Minuten auseinander liegen (nie 60 % „gleichzeitig"); Bauhof und
//    Praxis haben innerhalb von 7 Tagen höchstens zwei Agenten.
const AGENT_STAMPS = {
  "Musterbau GmbH": {
    "SRV-DC01": 1, "HV-01": 9, "SRV-FILE01": 17,
    "PC-WEBER": 3, "PC-VOGEL": 12, "NB-SCHMITT": 20, "PC-EMPFANG": 25, "PC-KRUEGER": 120,
    "PC-BAUER": 26 * 60, "NB-HOFFMANN": 3 * 24 * 60,
    "PC-BAUHOF-01": 5 * 60, "NB-POLIER": 2 * 24 * 60,
  },
  "Zahnarztpraxis Dr. Beispiel": {
    "SRV-PRAXIS01": 3 * 60, "PC-EMPFANG-01": 220, "NB-CHEF": 9 * 24 * 60,
  },
  "Kanzlei Muster & Partner": {
    "SRV-KANZLEI01": 150, "SRV-TS01": 165, "PC-BUERO-03": 190, "PC-MUSTER": 240, "PC-PARTNER": 300,
    "PC-BUERO-02": 400, "PC-BUERO-01": 26 * 60, "NB-MUSTER": 2 * 24 * 60,
  },
};

// --- Software-Updates (Drittanbieter, WinGet; Welle 1 2026-09-30) ----------------------------------
//
// Musterbau: Richtlinie „automatisch installieren", Ring 2 mit 2 Tagen je Ring, PC-VOGEL ist das
// Testgerät (Ring 0). Chrome ist dort schon aktualisiert und für alle jetzt freigegeben; Acrobat
// scheitert an PC-WEBER dreimal (Programm offen) → Alarm; WhatsApp kommt aus dem Store (nicht
// verwaltbar), Java steht auf der Ausschlussliste (Fachsoftware braucht Java 8).
const SW_POLICY = {
  customer: { swUpdateMode: "auto", swUpdateRing: 2, swUpdateDelayDays: 2, swUpdateBlock: ["Oracle.JavaRuntimeEnvironment"], swUpdateReboot: "notify" },
  devices: { "PC-VOGEL": { swUpdateRing: 0 } },
};
// rows: [Gerät, Paket-ID, Name, installiert, verfügbar, Quelle, Zustand, Tage seit Erscheinen, Extra]
// log:  [Gerät, Paket-ID, Name, von, nach, Ergebnis, Grund, Tage her, von wem]
const SW_UPDATES = {
  "Musterbau GmbH": {
    rows: [
      ["PC-VOGEL", "Google.Chrome", "Google Chrome", "141.0.7390.55", "141.0.7390.55", "winget", "installed", 3, { installedDaysAgo: 1.9, result: "erfolgreich" }],
      ["PC-VOGEL", "7zip.7zip", "7-Zip 19.00 (x64)", "19.00", "25.01", "winget", "detected", 0.4, {}],
      ["PC-WEBER", "Google.Chrome", "Google Chrome", "140.0.7339.128", "141.0.7390.55", "winget", "detected", 3, {}],
      ["PC-WEBER", "Adobe.Acrobat.Reader.64-bit", "Adobe Acrobat Reader (64-bit)", "25.001.20531", "25.001.20566", "winget", "failed", 6,
        { attempts: 3, failStreak: 3, result: "Programm läuft gerade (in Benutzung)", attemptDaysAgo: 1 }],
      ["PC-WEBER", "Oracle.JavaRuntimeEnvironment", "Java 8 Update 441", "8.0.4410.7", "8.0.4510.10", "winget", "detected", 9, {}],
      ["NB-SCHMITT", "Zoom.Zoom", "Zoom Workplace (64-bit)", "6.1.0", "6.2.5", "winget", "detected", 5, {}],
      ["NB-SCHMITT", "9NKSQGP7F2NH", "WhatsApp", "2.2440.9.0", "2.2442.6.0", "msstore", "detected", 2, {}],
      ["PC-EMPFANG", "Notepad++.Notepad++", "Notepad++ (64-bit x64)", "8.7", "8.7", "winget", "reboot_required", 7, { installedDaysAgo: 2, result: "erfolgreich, Neustart nötig" }],
      ["PC-EMPFANG", "Mozilla.Firefox.de", "Mozilla Firefox (x64 de)", "130.0", "131.0.2", "winget", "detected", 1, {}],
      ["SRV-FILE01", "7zip.7zip", "7-Zip 23.01 (x64)", "23.01", "25.01", "winget", "detected", 0.4, {}],
    ],
    log: [
      ["PC-VOGEL", "Google.Chrome", "Google Chrome", "140.0.7339.128", "141.0.7390.55", "success", "erfolgreich", 1.9, "Software-Updates (Wartungsfenster)"],
      ["PC-EMPFANG", "Notepad++.Notepad++", "Notepad++ (64-bit x64)", "8.6.9", "8.7", "reboot", "erfolgreich, Neustart nötig", 2, "Software-Updates (Wartungsfenster)"],
      ["PC-WEBER", "Adobe.Acrobat.Reader.64-bit", "Adobe Acrobat Reader (64-bit)", "25.001.20531", "25.001.20566", "failed", "Programm läuft gerade (in Benutzung)", 3, "Software-Updates (Wartungsfenster)"],
      ["PC-WEBER", "Adobe.Acrobat.Reader.64-bit", "Adobe Acrobat Reader (64-bit)", "25.001.20531", "25.001.20566", "failed", "Programm läuft gerade (in Benutzung)", 2, "Software-Updates (Wartungsfenster)"],
      ["PC-WEBER", "Adobe.Acrobat.Reader.64-bit", "Adobe Acrobat Reader (64-bit)", "25.001.20531", "25.001.20566", "failed", "Programm läuft gerade (in Benutzung)", 1, "Software-Updates (Wartungsfenster)"],
      ["SRV-FILE01", "Mozilla.Firefox", "Mozilla Firefox", "", "", "not_applicable", "keine anwendbare Aktualisierung (schon aktuell)", 4, "l.brenner"],
    ],
    // [Paket, Entscheidung, Tage her, von wem, Notiz]
    approvals: [["Google.Chrome", "approved", 2.5, "l.brenner", "Sicherheitslücke, nicht auf Ring 2 warten"]],
    alert: { device: "PC-WEBER", package: "Adobe.Acrobat.Reader.64-bit", openedDaysAgo: 1 },
  },
};

// Schreibt die Software-Update-Demo EINES Kunden. agents: Map Hostname → Agent-Zeile; alertTime wie
// im Alarm-Abschnitt (vor bestehende Alarmregeln gerückt). Genutzt vom Erst-Seed
// (seedRmmForCustomer) und vom Nachzug für schon befüllte Demo-Kunden (seedSwUpdatesForCustomer).
async function seedSwUpdateRows(w, { c, customerId, agents, at, alertTime }) {
  const sw = SW_UPDATES[c.name];
  if (!sw) return;
  const DAYM = 24 * 60;
  for (const [host, pkg, name, installed, available, source, status, sinceDays, x] of sw.rows) {
    const a = agents.get(host);
    if (!a) continue;
    await w.ins("rmm_swupdate_state", {
      agent_id: a.id, package_id: pkg, name, source, installed_version: installed, available, status,
      first_seen_at: at(sinceDays * DAYM + 60), available_since: at(sinceDays * DAYM), last_seen_at: at(120),
      installed_at: x.installedDaysAgo ? at(x.installedDaysAgo * DAYM) : null,
      attempts: x.attempts || (x.installedDaysAgo ? 1 : 0), fail_streak: x.failStreak || 0,
      last_attempt_at: x.attemptDaysAgo ? at(x.attemptDaysAgo * DAYM) : x.installedDaysAgo ? at(x.installedDaysAgo * DAYM + 5) : null,
      last_result: x.result || "",
    });
  }
  for (const [host, pkg, name, from, to, outcome, reason, daysAgo, by] of sw.log) {
    const a = agents.get(host);
    if (!a) continue;
    await w.ins("rmm_swupdate_log", {
      customer_id: customerId, agent_id: a.id, hostname: host, package_id: pkg, name, from_version: from, to_version: to,
      outcome, reason, exit_code: outcome === "failed" ? (0x8a150101 | 0) : outcome === "reboot" ? 3010 : 0, created_by: by, created_at: at(daysAgo * DAYM),
    });
  }
  for (const [pkg, decision, daysAgo, by, note] of sw.approvals) {
    await w.ins("rmm_swupdate_approvals", {
      customer_id: customerId, package_id: pkg, decision, skip_rings: true, note, decided_by: by,
      decided_at: at(daysAgo * DAYM), effective_at: at(daysAgo * DAYM),
    });
  }
  if (sw.alert) {
    const a = agents.get(sw.alert.device);
    const row = sw.rows.find((r) => r[0] === sw.alert.device && r[1] === sw.alert.package);
    if (a && row) {
      await w.ins("rmm_alerts", {
        customer_id: customerId, general_device_id: a.general_device_id, device_name: sw.alert.device, check_id: null,
        title: `Software-Update fehlgeschlagen: ${row[2]}`,
        detail: `3× in Folge fehlgeschlagen: Programm läuft gerade (in Benutzung). Paket ${row[1]}, ${row[3]} → ${row[4]}. Die Richtlinie versucht es im nächsten Wartungsfenster erneut (höchstens 3× je Version).`,
        severity: "warning", status: "open", opened_at: alertTime(sw.alert.openedDaysAgo * DAYM), kind: "swupdate", location_id: a.location_id || null,
      });
    }
  }
}

// --- Datensicherung (Backup-Überwachung, Welle 2 2026-09-30) ---------------------------------------
//
// Musterbau: HV-01 sichert mit Veeam Backup & Replication — „Server täglich" läuft sauber, „Exchange
// und SQL" warnt dreimal in Folge (Warn-Alarm), die „Offsite-Kopie" meldet seit drei Tagen keinen
// Lauf mehr (Überfällig, eigene Schwelle 48 h). SRV-DC01 sichert mit der Windows-Server-Sicherung
// (täglich erfolgreich), SRV-FILE01 hat kein Sicherungsprogramm.
// pattern: Ergebnis je Tag, ÄLTESTER zuerst (S erfolgreich, W Warnung, F Fehler, - kein Lauf);
// lagMin: wie lange das Ende des jüngsten Tageslaufs zurückliegt.
const BACKUPS = {
  "Musterbau GmbH": {
    agents: {
      "HV-01": { veeam_br: "ok", veeam_agent: "not_installed", wsb: "not_configured" },
      "SRV-DC01": { veeam_br: "not_installed", veeam_agent: "not_installed", wsb: "ok" },
      "SRV-FILE01": { veeam_br: "not_installed", veeam_agent: "not_installed", wsb: "not_installed" },
    },
    jobs: [
      { host: "HV-01", product: "veeam_br", name: "Server täglich", type: "Backup", target: "NAS-Serverraum (Repository)",
        pattern: "SSSSSSSSSSSSSS", lagMin: 9 * 60, minutes: 42, sizeGb: 38, nextInMin: 15 * 60 },
      { host: "HV-01", product: "veeam_br", name: "Exchange und SQL", type: "Backup", target: "NAS-Serverraum (Repository)",
        pattern: "SSSSSSSSSSSWWW", lagMin: 8 * 60, minutes: 35, sizeGb: 21, nextInMin: 16 * 60,
        warning: "Unable to truncate SQL Server transaction logs on SRV-SQL01: access denied for the guest processing account." },
      { host: "HV-01", product: "veeam_br", name: "Offsite-Kopie Rechenzentrum", type: "BackupSync", target: "Cloud Connect (Rechenzentrum)",
        pattern: "SSSSSSSSSSS---", lagMin: 7 * 60, minutes: 95, sizeGb: 12, maxAgeHours: 48, nextNote: "After job: Server täglich" },
      { host: "SRV-DC01", product: "wsb", name: "Windows-Server-Sicherung", type: "Zeitplan", target: "USB-Platte (Sicherungsziel 1)",
        pattern: "SSSSSSSSSSSSSS", lagMin: 11 * 60, minutes: 18, nextInMin: 13 * 60 },
    ],
    alerts: [
      { job: "Exchange und SQL", type: "warning", severity: "warning", openedMin: 8 * 60 - 30 },
      { job: "Offsite-Kopie Rechenzentrum", type: "overdue", severity: "error", openedMin: 20 * 60 },
    ],
  },
};

// Schreibt die Backup-Demo EINES Kunden (Erst-Seed und Nachzug seedBackupsForCustomer). Die
// Zusammenfassung je Job rechnet backups.summarize() aus den erfundenen Läufen — wie der Server.
async function seedBackupRows(w, { c, agents, at, alertTime, customerId }) {
  const bk = BACKUPS[c.name];
  if (!bk) return;
  const backups = require("./rmm/backups");
  const DAYM = 24 * 60;
  const stamps = AGENT_STAMPS[c.name] || {};
  for (const [host, products] of Object.entries(bk.agents)) {
    const a = agents.get(host);
    if (!a) continue;
    const seen = stamps[host] || 10;
    await w.ins("rmm_backup_agents", {
      agent_id: a.id, products: J(Object.fromEntries(Object.entries(products).map(([k, state]) => [k, { state, detail: "" }]))),
      last_requested_at: at(seen + 3), last_result_at: at(seen + 2), next_due_at: at(seen - 117), last_error: "",
    });
  }
  const jobIds = new Map();
  for (const j of bk.jobs) {
    const a = agents.get(j.host);
    if (!a) continue;
    const days = j.pattern.length;
    const runs = [];
    for (let i = 0; i < days; i++) {
      const ch = j.pattern[i];
      if (ch === "-") continue;
      const endMin = (days - 1 - i) * DAYM + j.lagMin;
      const result = ch === "S" ? "success" : ch === "W" ? "warning" : "failed";
      runs.push({
        started_at: at(endMin + j.minutes), ended_at: at(endMin), result, duration_seconds: j.minutes * 60,
        size_bytes: j.sizeGb ? Math.round((j.sizeGb + ((i * 7) % 5) / 10) * 1024 ** 3) : null,
        message: result === "warning" ? j.warning || "" : result === "failed" ? j.failure || "" : "",
      });
    }
    const sum = backups.summarize(runs);
    const alert = (bk.alerts || []).find((x) => x.job === j.name);
    const row = await w.ins("rmm_backup_jobs", {
      agent_id: a.id, job_key: `${j.product}:${j.name.toLowerCase()}`, product: j.product, name: j.name, job_type: j.type, target: j.target,
      schedule_enabled: j.product === "wsb" ? null : true,
      next_run_at: j.nextInMin ? at(-j.nextInMin) : null, next_run_note: j.nextNote || "",
      last_run_at: sum.lastRunAt, last_result: sum.lastResult, last_duration_seconds: sum.lastDurationSeconds, last_size_bytes: sum.lastSizeBytes,
      last_message: sum.lastMessage, last_success_at: sum.lastSuccessAt, running: false, fail_streak: sum.failStreak, warn_streak: sum.warnStreak,
      max_age_hours: j.maxAgeHours || null, monitored: true, missing: false, alert_state: alert ? alert.type : "",
      first_seen_at: at(40 * DAYM), last_seen_at: at((stamps[j.host] || 10) + 2),
    });
    jobIds.set(j.name, { id: row.id, agent: a, job: j });
    for (const r of runs) await w.ins("rmm_backup_runs", { job_id: row.id, ...r });
  }
  for (const al of bk.alerts || []) {
    const x = jobIds.get(al.job);
    if (!x) continue;
    const lastOkMin = x.job.lagMin + (x.job.pattern.length - 1 - x.job.pattern.lastIndexOf("S")) * DAYM;
    const reason = al.type === "overdue"
      ? `Überfällig: letzte erfolgreiche Sicherung vor ${backups.hoursText(lastOkMin / 60)} (erlaubt: ${x.job.maxAgeHours || 26} h).`
      : `Warnung: letzter Lauf mit Warnung (3× in Folge): ${x.job.warning || ""}`;
    await w.ins("rmm_alerts", {
      customer_id: customerId, general_device_id: x.agent.general_device_id, device_name: x.job.host, check_id: null,
      title: `Datensicherung: ${x.job.name}`,
      detail: `${reason} Veeam Backup & Replication, Ziel ${x.job.target}, Gerät ${x.job.host}. Der Alarm schließt sich, sobald wieder eine Sicherung erfolgreich gemeldet wird.`,
      severity: al.severity, status: "open", opened_at: alertTime(al.openedMin), kind: "backup", location_id: x.agent.location_id || null,
      ticket_external_id: `backup:job:${x.id}`,
    });
  }
}

// --- Virenschutz (Welle 4 2026-09-30) ------------------------------------------------------------
//
// Musterbau: Arbeitsplätze mit Microsoft Defender (geschützt), PC-VOGEL mit Sophos Intercept X
// (Defender passiv), PC-BAUHOF-01 mit Signaturen von vor neun Tagen (Warnung), NB-HOFFMANN ohne
// wirksamen Virenschutz (Defender ausgeschaltet, Alarm), PC-EMPFANG mit einer Erkennung in
// Quarantäne (Bedrohungsalarm). Die drei Server ohne Sicherheitscenter: Defender direkt.
// Die Produktliste rechnet av.mergeProducts() aus einem erfundenen Skriptergebnis — wie der Server.
// Fortgeschrieben wird die Demo vom Takt (av-engine.refreshDemo): alle Zeitpunkte wandern mit.
const AV = {
  "Musterbau GmbH": {
    devices: {
      "SRV-DC01": { kind: "server" }, "HV-01": { kind: "server" }, "SRV-FILE01": { kind: "server" },
      "PC-WEBER": { kind: "defender" }, "NB-SCHMITT": { kind: "defender" }, "PC-KRUEGER": { kind: "defender" },
      "PC-BAUER": { kind: "defender" }, "NB-POLIER": { kind: "defender" },
      "PC-VOGEL": { kind: "sophos" },
      "PC-BAUHOF-01": { kind: "defender", sigAgeDays: 9, alert: "outdated" },
      "NB-HOFFMANN": { kind: "none", alert: "none" },
      "PC-EMPFANG": { kind: "defender", threat: { name: "Trojan:Win32/Demo.B!ml", path: "C:\\…\\Downloads\\Rechnung_2026-09.pdf.exe", status: "quarantined", severity: "schwerwiegend", hoursAgo: 50 } },
    },
  },
};

// Erfundenes, ausgewertetes Skriptergebnis (Form wie lib/av-parse.parseOutput) je Demo-Art.
function avDemoParsed(kind, { sigAgeDays = 0 } = {}) {
  const parse = require("./lib/av-parse");
  const sc = (name, ps) => ({ name, vendor: parse.vendorOf(name), productState: ps, decoded: parse.decodeProductState(ps), exe: "" });
  const defender = (over = {}) => ({ present: true, error: "", mode: "Normal", service: true, antivirus: true, rtp: true, tamper: true,
    sigAgeDays, sigUpdatedAt: null, sigVersion: "1.419.112.0", engineVersion: "1.1.25080.4", productVersion: "4.18.25080.5",
    quickScanAt: null, fullScanAt: null, serviceState: "running", threatError: "", ...over });
  if (kind === "server") return { securityCenter: { state: "not_available", detail: "Server-Betriebssystem ohne Sicherheitscenter" }, os: { server: true }, scProducts: [], defender: defender(), thirdParty: [] };
  if (kind === "sophos") {
    return { securityCenter: { state: "ok", detail: "" }, os: { server: false },
      scProducts: [sc("Sophos Intercept X", 266240), sc("Windows Defender", 393472)],
      defender: defender({ mode: "Passive Mode", rtp: false, tamper: null }),
      thirdParty: [{ key: "sophos", label: "Sophos", installed: true, running: true, service: "SEDService", version: "2024.3.1.2", name: "Sophos Endpoint Agent" }] };
  }
  if (kind === "none") {
    return { securityCenter: { state: "ok", detail: "" }, os: { server: false },
      scProducts: [sc("Windows Defender", 393472)], defender: defender({ antivirus: false, rtp: false, tamper: false }), thirdParty: [] };
  }
  return { securityCenter: { state: "ok", detail: "" }, os: { server: false },
    scProducts: [sc("Windows Defender", sigAgeDays > 7 ? 397584 : 397568)], defender: defender(), thirdParty: [] };
}

// Schreibt die Virenschutz-Demo EINES Kunden (Erst-Seed und Nachzug seedAvForCustomer).
async function seedAvRows(w, { c, agents, at, alertTime, customerId }) {
  const sc = AV[c.name];
  if (!sc) return;
  const av = require("./rmm/av");
  const DAYM = 24 * 60;
  for (const [host, x] of Object.entries(sc.devices)) {
    const a = agents.get(host);
    if (!a) continue;
    const parsed = avDemoParsed(x.kind, { sigAgeDays: x.sigAgeDays || 0 });
    const products = av.mergeProducts(parsed);
    const sigAgeMin = (x.sigAgeDays || 0) * DAYM + 5 * 60 + (host.length * 7) % 120;
    await w.ins("rmm_av_agents", {
      agent_id: a.id, last_requested_at: at(9), last_result_at: at(8), next_due_at: at(-230), last_error: "",
      os_server: parsed.os.server, sc_state: parsed.securityCenter.state,
      products: J(products), defender: J(parsed.defender),
      firewall: J({ profiles: { Domain: true, Private: true, Public: true }, products: [], error: "" }),
      sig_updated_at: at(sigAgeMin), last_scan_at: x.kind === "none" ? at(12 * DAYM) : at(18 * 60 + (host.length * 13) % 300),
      last_scan_type: "Schnellscan", alert_state: x.alert || "", monitoring: true,
    });
    if (x.threat) {
      const t = x.threat;
      await w.ins("rmm_av_threats", {
        agent_id: a.id, detection_key: demoGuid(`av:${host}:${t.name}`), threat_id: 2147735505, name: t.name, severity: t.severity,
        path: t.path, status: t.status, detected_at: at(t.hoursAgo * 60), remediated_at: at(t.hoursAgo * 60 - 1),
        first_seen_at: at(t.hoursAgo * 60 - 20), last_seen_at: at(8), alerted: true,
      });
      await w.ins("rmm_alerts", {
        customer_id: customerId, general_device_id: a.general_device_id, device_name: host, check_id: null,
        title: av.threatAlertTitle([{ name: t.name }]),
        detail: av.threatAlertDetail([{ name: t.name, status: t.status, path: t.path }], { hostname: host }),
        severity: "critical", status: "open", opened_at: alertTime(t.hoursAgo * 60 - 20), kind: "av", location_id: a.location_id || null,
        ticket_external_id: `av:threats:${a.id}`,
      });
    }
    if (x.alert) {
      const now = at(0);
      const v = av.evaluate({ products, defender: parsed.defender, sig_updated_at: at(sigAgeMin), last_result_at: at(8) }, { now });
      await w.ins("rmm_alerts", {
        customer_id: customerId, general_device_id: a.general_device_id, device_name: host, check_id: null,
        title: av.alertTitle(x.alert), detail: av.alertDetail(v, { hostname: host }),
        severity: x.alert === "outdated" ? "warning" : "error", status: "open", opened_at: alertTime(x.alert === "outdated" ? 3 * DAYM : 26 * 60),
        kind: "av", location_id: a.location_id || null, ticket_external_id: `av:agent:${a.id}`,
      });
    }
  }
}

// --- Gesundheitsscore (Paket D1, 2026-10-01) ------------------------------------------------------
//
// Musterbau: PC-KRUEGER ist das kritische Gerät — ein kritisches Windows-Update steht seit 41 Tagen
// aus und Defender meldet einen offenen Fund (mit Bedrohungsalarm); sein Wert fällt in den letzten
// Tagen unter 60. SRV-DC01 ist das gesunde Gerät (gemeldet, nichts offen außer dem allgemeinen
// .NET-Update). Dazu 30 Tage Verlauf je Agent (Anfang → Ende, leicht schwankend) und je Tag das
// Kundenmittel daraus — den heutigen Wert rechnet der Tagesjob bzw. die Geräteseite selbst.
const HEALTH = {
  "Musterbau GmbH": {
    critical: {
      host: "PC-KRUEGER",
      patch: { kb: "KB5098801", title: "2026-08 Kumulatives Update für Windows 11 Version 24H2 für x64-basierte Systeme (KB5098801)", days: 41 },
      threat: { name: "Trojan:Win32/Demo.K!ml", path: "C:\\…\\AppData\\Local\\Temp\\setup_tool.exe", hoursAgo: 20 },
    },
    good: "SRV-DC01",
    // Verlauf: [Wert vor 30 Tagen, Wert gestern]; nicht genannte Agenten [96, 95].
    history: {
      "PC-KRUEGER": [88, 40], "SRV-DC01": [97, 96], "SRV-FILE01": [80, 62], "NB-HOFFMANN": [78, 52],
      "PC-BAUER": [92, 66], "NB-POLIER": [90, 64], "PC-BAUHOF-01": [88, 80], "PC-EMPFANG": [94, 82], "PC-VOGEL": [90, 86],
    },
  },
};

// --- Wartung-Delta (Paket G1, 2026-10-02) --------------------------------------------------------------
//
// Musterbau: eine wöchentliche Wartungsserie Sonntag 02:00–05:00 für den Server-Standort (Zentrale Ulm, dort
// stehen SRV-DC01, SRV-FILE01 und HV-01) mit „Patches bevorzugt“ — mit den Terminen der letzten drei Wochen als
// Verlauf und denen der nächsten sieben Tage —, dazu ein Arbeitsplatz mit laufendem Ad-hoc-Fenster („Wartung
// jetzt“, zwei Stunden, vor 25 Minuten begonnen). Die Serienzeile ist selbst kein Fenster (lib/maintenance.js).
const MAINTENANCE_DELTA = {
  "Musterbau GmbH": {
    series: [
      { scope: "location", location: "Zentrale Ulm", recurrence: { weekdays: [7], start_time: "02:00", duration_min: 180, tz: "Europe/Berlin", until: null },
        preferPatching: true, reason: "Wöchentliches Patchfenster der Server", pastWeeks: 3 },
    ],
    adhoc: [{ device: "PC-VOGEL", startMin: -25, hours: 2, reason: "Treiber-Update vor Ort (Wartung jetzt)" }],
  },
};

// Verlauf eines Agenten: von start nach end über `days` Tage, deterministisch schwankend (± 3).
function healthCurve(host, [start, end], days = 30) {
  const out = [];
  for (let i = days; i >= 1; i -= 1) {
    const t = (days - i) / (days - 1);
    const wobble = ((nodeCrypto.createHash("md5").update(`${host}/${i}`).digest()[0] % 7) - 3);
    const v = Math.round(start + (end - start) * t + (i > 2 ? wobble : 0));
    out.push({ daysAgo: i, score: Math.max(0, Math.min(100, v)) });
  }
  return out;
}

// Schreibt die Gesundheitsscore-Demo EINES Kunden (Erst-Seed und Nachzug seedHealthForCustomer).
async function seedHealthRows(w, { c, customerId, agents, at, alertTime, now }) {
  const sc = HEALTH[c.name];
  if (!sc) return;
  const hs = require("./lib/health-score");
  const av = require("./rmm/av");
  const crit = agents.get(sc.critical.host);
  if (crit) {
    const p = sc.critical.patch;
    await w.ins("rmm_device_patches", {
      agent_id: crit.id, update_id: demoGuid(`update/${p.kb}`), revision: 200, title: p.title, kb: p.kb, severity: "Critical", categories: ["Security Updates"],
      update_type: 1, size_mb: 790, reboot_behavior: 1, released_at: at((p.days + 1) * 24 * 60), status: "detected",
      first_seen_at: at(p.days * 24 * 60), last_seen_at: at(6 * 60), installed_at: null, attempts: 0, last_result: "", last_attempt_at: null,
    });
    const t = sc.critical.threat;
    await w.ins("rmm_av_threats", {
      agent_id: crit.id, detection_key: demoGuid(`av:${sc.critical.host}:${t.name}`), threat_id: 2147735512, name: t.name, severity: "schwerwiegend",
      path: t.path, status: "active", detected_at: at(t.hoursAgo * 60), remediated_at: null,
      first_seen_at: at(t.hoursAgo * 60 - 20), last_seen_at: at(8), alerted: true,
    });
    await w.ins("rmm_alerts", {
      customer_id: customerId, general_device_id: crit.general_device_id, device_name: sc.critical.host, check_id: null,
      title: av.threatAlertTitle([{ name: t.name }]),
      detail: av.threatAlertDetail([{ name: t.name, status: "active", path: t.path }], { hostname: sc.critical.host }),
      severity: "critical", status: "open", opened_at: alertTime(t.hoursAgo * 60 - 20), kind: "av", location_id: crit.location_id || null,
      ticket_external_id: `av:threats:${crit.id}`,
    });
  }
  // Verlauf: nur Agenten, die einen Wert bekommen (aktiv, nicht auf Freigabe wartend) — und nur Demo-Agenten (Befund F4).
  const today = hs.berlinDay(now);
  const perDay = new Map();
  for (const [host, a] of agents) {
    if (!isDemoAgent(c, a) || a.status !== "active" || a.approval_pending_at) continue;
    for (const pt of healthCurve(host, sc.history[host] || [96, 95])) {
      const day = hs.addDays(today, -pt.daysAgo);
      await w.ins("rmm_health_daily", { agent_id: a.id, day, score: pt.score, reasons_json: J([]), created_at: at(pt.daysAgo * 24 * 60 - 330) });
      if (!perDay.has(day)) perDay.set(day, []);
      perDay.get(day).push(pt.score);
    }
  }
  for (const [day, list] of perDay) {
    const agg = hs.customerScore(list);
    await w.ins("rmm_health_customer_daily", { customer_id: customerId, day, score: agg.score, devices: agg.devices });
  }
}

// --- Grundschutz (Paket G2, 2026-10-02) ------------------------------------------------------------
//
// Musterbau: die Richtlinie des Kunden bekommt die Vorlage Grundschutz (Soll-Vorgaben); PC-VOGEL hat
// „AnyDesk“ in der Programmliste (verbotene Software, Schwere hoch), PC-WEBER meldet BitLocker „Nicht
// aktiviert“. Die Ergebnisse (rmm_compliance) rechnet der Abgleich selbst — seed-demo.js stößt ihn nach
// dem Seed an. Bewusst die Kundenrichtlinie und NICHT die Globalen Einstellungen: der Seed ändert nie
// etwas, das für alle (auch echte) Kunden gilt; mit dem Demo-Kunden verschwinden auch seine Vorgaben.
// Die Felder ab Agent 2.8 (SMBv1, RDP, Bildschirmsperre …) bleiben bei den Demo-Agenten (2.7) bewusst
// „unbekannt – ab Agent 2.8“.
const GRUNDSCHUTZ = {
  "Musterbau GmbH": {
    template: "grundschutz",
    forbidden: { host: "PC-VOGEL", software: [["AnyDesk", "8.0.1", "AnyDesk Software GmbH"]] },
    noBitlocker: "PC-WEBER",
    // Köderdateien (Paket H4): in der Kundenrichtlinie an, nur melden. Die Demo-Agenten (2.7) legen keine
    // Köder — die Geräteseite zeigt deshalb „ab Agent 2.8“. Treffer werden nie erfunden (EXCLUDED_TABLES).
    canary: { canaryEnabled: true, canaryAction: "alert" },
  },
};

// Köderdateien-Einstellung der Demo-Kundenrichtlinie setzen — idempotent und schonend: vorhandene Werte
// der Richtlinie gewinnen (jsonb ||), und nur, solange dort noch nichts zu Köderdateien steht. Für Erst-Seed
// und Nachzug (seed-demo.js runGrundschutz).
async function ensureCanaryDemo(db, c, customerId) {
  const sc = GRUNDSCHUTZ[c.name];
  if (!sc || !sc.canary || !db) return 0;
  const r = await db.query(
    `UPDATE rmm_policies SET settings = $2::jsonb || settings
      WHERE scope = 'customer' AND customer_id = $1 AND NOT (settings ? 'canaryEnabled')`, [customerId, J(sc.canary)]);
  return r.rowCount || 0;
}

// Schreibt die Grundschutz-Demo EINES Kunden (Erst-Seed und Nachzug seedGrundschutzForCustomer).
async function seedGrundschutzRows(w, { c, customerId, agents, at, now }) {
  const sc = GRUNDSCHUTZ[c.name];
  if (!sc) return;
  const compliance = require("./lib/compliance");
  const v = compliance.validateRules(compliance.TEMPLATES[sc.template].rules);
  if (v.error) throw new Error(`Demo-Grundschutz ${c.name}: ${v.error}`);
  // Kundenrichtlinie: die vorhandene Zeile (der Erst-Seed legt sie oben an) oder eine neue ohne Einstellungen.
  let policyId = w.dry ? w.fake() : null;
  if (!w.dry) {
    const cur = await w.query(`SELECT id FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1`, [customerId]);
    policyId = cur.rows[0] ? cur.rows[0].id
      : (await w.ins("rmm_policies", { scope: "customer", customer_id: customerId, settings: J({}), updated_by: TECH.a, updated_at: at(2 * 24 * 60) })).id;
  }
  for (const [kind, r] of Object.entries(v.rules)) {
    await w.ins("rmm_policy_rules", {
      policy_id: policyId, kind, config: J(r.config), severity: r.severity, active: r.active, updated_by: TECH.a,
      created_at: at(2 * 24 * 60), updated_at: at(2 * 24 * 60),
    }, { skipConflict: true });
  }
  if (!w.dry) await ensureCanaryDemo(w, c, customerId);
  const nameKey = w.dry ? () => "" : require("./rmm/software-inventory").nameKey;
  const fa = agents.get(sc.forbidden.host);
  if (fa) {
    for (const [name, version, publisher] of sc.forbidden.software) {
      await w.ins("rmm_device_software", {
        agent_id: fa.id, name, version, publisher, install_date: isoDay(now - 6 * DAY).replace(/-/g, ""), arch: "x64", name_key: nameKey(name), seen_at: at(60),
      }, { skipConflict: true });
    }
  }
  // Ohne BitLocker: der jüngste Messwert des Geräts sagt „Nicht aktiviert“ (die übrigen Werte bleiben);
  // hat das Gerät noch keinen Messwert, bekommt es einen (sonst bliebe die Regel „unbekannt“).
  const nb = agents.get(sc.noBitlocker);
  if (nb && nb.general_device_id) {
    const upd = await w.query(
      `UPDATE rmm_device_metrics SET bitlocker = 'Nicht aktiviert'
        WHERE general_device_id = $1 AND collected_at = (SELECT max(collected_at) FROM rmm_device_metrics WHERE general_device_id = $1)`,
      [nb.general_device_id]);
    if (!upd.rowCount) {
      await w.ins("rmm_device_metrics", {
        general_device_id: nb.general_device_id, agent_id: nb.id, collected_at: at(3), cpu_percent: 9, mem_percent: 41, mem_total_gb: 16,
        disks: J([{ drive: "C:", freeGb: 182.4, totalGb: 476 }]), uptime_seconds: 3 * 86400, logged_on_user: "",
        pending_reboot: false, defender_ok: true, firewall_ok: true, bitlocker: "Nicht aktiviert",
      });
    }
  }
}

// --- Echte Agenten in Demo-Kunden (Nachzug rp, Befund F4) ------------------------------------------------
//
// Ein echter Rechner kann in einen Demo-Kunden eingeschrieben sein (Produktion: DESKTOP-4DNMTAB, Agent 2.7.4, bei
// Musterbau). Die Nachzüge lesen ALLE Agenten des Kunden; wer namentlich bekannte Demo-Rechner nachschlägt (Grundschutz,
// Software-Updates, Sicherung, Virenschutz, Automatik, Signatur, kritischer Fund der Gesundheit), trifft den echten nie —
// wer über alle aktiven Agenten läuft (Inventar-Tiefe, Geräte-Ereignisse, Gesundheitsverlauf), gab ihm erfundene Daten.
// Erkennung: die Demo-Agenten legt der Seed selbst mit der MachineGuid demoGuid(Kunde/Rechner/mg) an; ein echter Agent
// meldet die seines Windows und trifft sie nie (auch nicht unter einem Demo-Rechnernamen).
function isDemoAgent(c, a) {
  return Boolean(c && a && a.hostname && a.machine_guid === demoGuid(`${c.name}/${a.hostname}/mg`));
}

// Demo-Hardware erkennt man an den erfundenen Seriennummern: jede Platte aus demoHardware trägt „DEMO-…“, ein echter
// Agent meldet nie eine solche. Fester SQL-Text auf rmm_device_hardware h.
const DEMO_HARDWARE_SQL = `jsonb_path_exists(h.data, '$.disks[*].serial ? (@ starts with "DEMO-")')`;

// Löscht Demo-Hardware an echten Agenten EINES Demo-Kunden (idempotent: ein zweiter Lauf findet nichts mehr). dryRun
// liest nur. Rückgabe: die betroffenen Agenten [{ id, hostname }].
async function cleanupDemoHardware(db, c, customerId, { dryRun = false } = {}) {
  if (!db || !SCENARIOS[c.name]) return [];
  const rows = (await db.query(
    `SELECT a.id, a.hostname, a.machine_guid FROM rmm_device_hardware h JOIN rmm_agents a ON a.id = h.agent_id
      WHERE a.customer_id = $1 AND ${DEMO_HARDWARE_SQL} ORDER BY lower(a.hostname), a.id`, [customerId])).rows;
  const real = rows.filter((a) => !isDemoAgent(c, a)).map((a) => ({ id: a.id, hostname: a.hostname }));
  if (!dryRun && real.length) {
    await db.query(`DELETE FROM rmm_device_hardware h WHERE h.agent_id = ANY($1::int[]) AND ${DEMO_HARDWARE_SQL}`, [real.map((a) => a.id)]);
  }
  return real;
}

// --- Inventar-Tiefe (Agent 2.9, Migration 080) ---------------------------------------------------------
//
// Der Block hardware je Demo-Gerät mit aktivem Agenten — erfunden, deterministisch aus dem Rechnernamen, und durch
// dieselbe Prüfung wie im Eingang (normalizeHardware). Die Demo-Agenten melden Version 2.7.0; der Block steht trotzdem
// da, damit Geräteseite (Details › Hardware, Laufwerke, Netzwerkadapter, Betriebssystem und Software), Gruppenfelder
// hw.*, die Checks und die Grundschutz-Regeln TPM/Secure Boot etwas zu zeigen haben. Agenten aus outdatedAgents
// (2.6.0) bekommen bewusst keinen: dort steht „nicht gemeldet (ab Agent 2.9)“. Je Kunde ein alter Arbeitsplatz ohne
// TPM und mit Secure Boot aus (der zweite Arbeitsplatz), ein Notebook mit schwachem Akku (das zweite Notebook).
function demoHardware(host, { now = Date.now(), customer = "", index = 0, server = false, notebook = false } = {}) {
  const h = nodeCrypto.createHash("sha256").update(`doku-demo-hw:${customer}/${host}`).digest();
  const pick = (list, i) => list[h[i] % list.length];
  const serial = (prefix, i) => `DEMO-${prefix}${h.readUInt32BE(i).toString(16).toUpperCase().padStart(8, "0")}`;
  const old = !server && !notebook && index === 1;
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const day = (msAgo) => iso(msAgo).slice(0, 10);
  const YEAR = 365.25 * 86400000;
  const mac = (i) => ["02", ...[0, 1, 2, 3, 4].map((k) => h[i + k].toString(16).padStart(2, "0"))].join(":").toUpperCase();
  const cpu = server ? { name: "Intel(R) Xeon(R) Silver 4310 CPU @ 2.10GHz", cores: 12, logicalProcessors: 24, maxClockMHz: 2100, sockets: 1 }
    : old ? { name: "Intel(R) Core(TM) i5-6500 CPU @ 3.20GHz", cores: 4, logicalProcessors: 4, maxClockMHz: 3192, sockets: 1 }
      : pick([{ name: "Intel(R) Core(TM) i5-1345U", cores: 10, logicalProcessors: 12, maxClockMHz: 1600, sockets: 1 },
        { name: "Intel(R) Core(TM) i7-13700", cores: 16, logicalProcessors: 24, maxClockMHz: 2100, sockets: 1 },
        { name: "AMD Ryzen 7 PRO 7840U w/ Radeon 780M Graphics", cores: 8, logicalProcessors: 16, maxClockMHz: 3301, sockets: 1 }], 0);
  const slotGb = server ? 32 : old ? 4 : notebook ? 8 : 16;
  const slotCount = server ? 4 : 2;
  const slots = Array.from({ length: slotCount }, (_, i) => ({
    bankLabel: server ? `DIMM_A${i + 1}` : notebook ? `Controller0-ChannelA-DIMM${i}` : `DIMM ${i + 1}`,
    capacityGb: slotGb, speedMHz: server ? 3200 : old ? 2133 : 4800,
    manufacturer: pick(["Samsung", "SK Hynix", "Micron", "Kingston"], 1),
    partNumber: server ? "M393A4K40EB3-CWE" : old ? "HMA451U6AFR8N-TF" : pick(["M425R1GB4BB0-CQK", "HMCG66AGBSA095N", "KF548C38-16"], 2),
  }));
  const disks = server
    ? [0, 1].map((i) => ({ model: "SAMSUNG MZ7L3960HCJR", serial: serial("SSD", 4 + i * 4), sizeGb: 894, mediaType: "SSD", busType: "RAID", firmware: "JXTC404Q" }))
    : old ? [{ model: "ST500DM002-1SB10A", serial: serial("HDD", 4), sizeGb: 466, mediaType: "HDD", busType: "SATA", firmware: "DD26" }]
      : [{ model: pick(["Samsung SSD 980 PRO 1TB", "KIOXIA KXG80ZNV512G", "WD PC SN740 SDDPNQD-512G"], 3), serial: serial("NVME", 4), sizeGb: pick([954, 477, 477], 3), mediaType: "NVMe", busType: "NVMe", firmware: pick(["5B2QGXA7", "AEGA0102", "73110000"], 3) }];
  const nics = [{
    name: notebook ? "WLAN" : "Ethernet", description: notebook ? "Intel(R) Wi-Fi 6E AX211 160MHz" : server ? "Broadcom NetXtreme Gigabit Ethernet" : "Intel(R) Ethernet Connection (17) I219-LM",
    mac: mac(8), ipv4: [`10.20.${(h[13] % 4) + 1}.${(h[14] % 200) + 20}`], ipv6: [], dhcp: !server, speedMbps: notebook ? 1201 : 1000, up: true,
    driverVersion: notebook ? "23.60.0.10" : server ? "214.0.0.0" : "12.19.2.45",
  }];
  if (notebook) nics.push({ name: "Ethernet", description: "Intel(R) Ethernet Connection (16) I219-V", mac: mac(16), ipv4: [], ipv6: [], dhcp: true, speedMbps: null, up: false, driverVersion: "12.19.2.45" });
  const biosAge = server ? 2.6 : old ? 8.4 : 1 + (h[17] % 30) / 10;
  const monitors = server ? [] : notebook
    ? [{ manufacturer: "LG Display", model: "LGD07A1", serial: "", yearOfManufacture: new Date(now - biosAge * YEAR).getUTCFullYear(), sizeInches: 14 },
      { manufacturer: "Dell", model: "DELL P2723DE", serial: serial("MON", 20), yearOfManufacture: 2023, sizeInches: 27 }]
    : [{ manufacturer: old ? "Fujitsu" : pick(["Dell", "Iiyama", "Philips"], 18), model: old ? "B24T-7 LED" : pick(["DELL P2422H", "PL2493H", "243V7"], 18), serial: serial("MON", 20), yearOfManufacture: old ? 2016 : 2021 + (h[19] % 3), sizeInches: 24 }];
  const usb = server ? [] : [
    { name: "USB-Eingabegerät", vendorId: "046D", productId: "C534", class: "hid" },
    ...(notebook ? [{ name: "Jabra Evolve2 65", vendorId: "0B0E", productId: "24DC", class: "audio" }] : []),
    ...(index === 0 && !notebook ? [{ name: "USB-Massenspeichergerät", vendorId: "0781", productId: "5581", class: "storage" }] : []),
  ];
  const tenantId = demoGuid(`${customer}/tenant`);
  return {
    cpu, memory: { totalGb: slotGb * slotCount, slotsTotal: server ? 16 : notebook ? 2 : 4, slots }, disks, nics,
    bios: { vendor: server ? "Dell Inc." : old ? "FUJITSU // AMI" : pick(["LENOVO", "HP", "Dell Inc."], 21), version: server ? "1.13.2" : old ? "V5.0.0.11 R1.29.0" : `1.${h[22] % 30}.0`, releaseDate: day(biosAge * YEAR), smbiosVersion: server || !old ? "3.4" : "3.0", firmwareType: "UEFI" },
    tpm: old ? { present: false, version: "", ready: false, manufacturer: "" } : { present: true, version: "2.0", ready: true, manufacturer: server ? "STM" : "INTC" },
    secureBoot: !old,
    battery: notebook ? { present: true, designCapacity: 57000, fullChargeCapacity: index === 1 ? 30200 : 49600, cycleCount: index === 1 ? 612 : 143, healthPercent: index === 1 ? 53 : 87 }
      : { present: false, designCapacity: null, fullChargeCapacity: null, cycleCount: null, healthPercent: null },
    monitors, usb,
    entra: server ? { joined: "none", tenantId: null, tenantName: null, deviceId: null }
      : notebook ? { joined: "azureAd", tenantId, tenantName: customer, deviceId: demoGuid(`${customer}/${host}/entra`) }
        : { joined: "hybrid", tenantId, tenantName: customer, deviceId: demoGuid(`${customer}/${host}/entra`) },
    os: {
      edition: server ? "ServerStandard" : "Professional", displayVersion: server ? "21H2" : "24H2", build: server ? "20348.4171" : "26100.6584",
      installDate: iso((biosAge - 0.2) * YEAR), lastBootTime: iso((2 + (h[23] % 5)) * 86400000), locale: "de-DE", timeZone: "W. Europe Standard Time",
      netVersions: server ? ["Framework 4.8", ".NET 8.0.20"] : ["Framework 4.8.1", ".NET Desktop 8.0.20"],
      powershellVersion: server ? "5.1.20348.4171" : "5.1.26100.6584", powershellCoreVersion: index === 0 ? "7.5.3" : "",
      officeVersion: server ? "" : "16.0.19127.20264", officeProduct: server ? "" : "O365BusinessRetail",
      browsers: server ? [{ name: "Microsoft Edge", version: "140.0.3485.94" }] : [{ name: "Google Chrome", version: "141.0.7390.66" }, { name: "Microsoft Edge", version: "140.0.3485.94" }],
      javaVersions: index === 0 && !server ? ["Temurin JRE 17.0.16.8"] : [],
      windowsFeatures: server ? ["NetFx4-AdvSrvs", "Printing-Foundation-Features", "SearchEngine-Client-Package"] : ["MediaPlayback", "MSRDC-Infrastructure", "NetFx4-AdvSrvs", "Printing-Foundation-Features", "SmbDirect"],
      storeApps: server ? [] : [
        { name: "Microsoft.WindowsCalculator", version: "11.2508.4.0", publisher: "Microsoft Corporation" },
        { name: "Microsoft.CompanyPortal", version: "11.2.1495.0", publisher: "Microsoft Corporation" },
        { name: "Microsoft.WindowsTerminal", version: "1.22.12111.0", publisher: "Microsoft Corporation" },
        { name: "MSTeams", version: "25255.703.3981.1698", publisher: "Microsoft Corporation" },
      ],
    },
    lastLogon: server ? { user: `${customer.split(" ")[0].toUpperCase()}\\admin.demo`, at: iso(6 * 3600000) } : { user: `${customer.split(" ")[0].toUpperCase()}\\${host.split("-").pop().toLowerCase()}`, at: iso(3 * 3600000) },
    notes: {},
    collectedAt: iso(5 * 3600000),
  };
}

async function seedHardwareRows(w, { c, agents, now }) {
  const sc = SCENARIOS[c.name] || {};
  const outdated = new Set(sc.outdatedAgents || []);
  const hw = require("./lib/hardware-inventory");
  const counters = { workstation: 0, notebook: 0 };
  for (const [host, a] of [...agents.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    // Nur Demo-Agenten (Befund F4) — ein echter Rechner im Demo-Kunden behält seinen eigenen Stand.
    if (!isDemoAgent(c, a) || a.status !== "active" || outdated.has(host)) continue;
    const server = isServer(host);
    const notebook = isNotebook(host);
    const index = server ? 0 : counters[notebook ? "notebook" : "workstation"]++;
    const data = hw.normalizeHardware(demoHardware(host, { now, customer: c.name, index, server, notebook }), { now });
    if (!data) throw new Error(`Demo-Hardware ${c.name}/${host}: Prüfung abgelehnt`);
    const { collectedAt, ...rest } = data;
    await w.ins("rmm_device_hardware", { agent_id: a.id, data: J(rest), collected_at: collectedAt, received_at: collectedAt }, { skipConflict: true });
  }
}

// --- Geräte-Ereignisse (Paket P2 timeline, Migration 072) --------------------------------------------
//
// Je Demo-Gerät mit aktivem, freigegebenem Agenten 10–20 Ereignisse über 60 Tage: Neustarts alle 5–8 Tage
// (deterministisch je Gerät), drei Software-Änderungen (installiert, aktualisiert, entfernt) und die
// Agent-Aktualisierung auf die laufende Version. Je Kunde EIN RAM-Ausbau (8 → 16 GB) am ersten Arbeitsplatz —
// an jedem Gerät wäre er unglaubwürdig. Die Sätze kommen aus lib/device-events.js (dieselben wie live).
const TIMELINE_SOFTWARE = [
  { install: ["Notepad++ (64-bit x64)", "8.7.9", "Notepad++ Team"], update: ["Google Chrome", "139.0.7258.155", "140.0.7339.128", "Google LLC"], remove: ["TeamViewer", "15.58.5", "TeamViewer Germany GmbH"] },
  { install: ["VLC media player", "3.0.21", "VideoLAN"], update: ["Mozilla Firefox (x64 de)", "142.0.1", "143.0", "Mozilla"], remove: ["Java 8 Update 451", "8.0.4510.10", "Oracle Corporation"] },
  { install: ["PDF24 Creator", "11.26.1", "Geek Software GmbH"], update: ["Microsoft Edge", "139.0.3405.125", "140.0.3485.54", "Microsoft Corporation"], remove: ["WinRAR 6.24 (64-Bit)", "6.24.0", "win.rar GmbH"] },
];

const TIMELINE_BUNDLE_SIZE = 13;
const TIMELINE_BUNDLE_APPS = [
  ["7-Zip", "24.07", "24.09", "Igor Pavlov"], ["Adobe Acrobat Reader", "24.003", "25.001", "Adobe"], ["Zoom Workplace", "6.1.0", "6.2.3", "Zoom"],
  ["Microsoft Teams", "24.4", "25.1", "Microsoft Corporation"], ["Git", "2.45.1", "2.46.0", "The Git Development Community"],
  ["Visual C++ 2015-2022 Redistributable (x64)", "14.38", "14.40", "Microsoft Corporation"], ["Paint.NET", "5.0.9", "5.1.1", "dotPDN LLC"],
  ["FileZilla", "3.67.0", "3.68.1", "Tim Kosse"], ["Python 3.12", "3.12.3", "3.12.7", "Python Software Foundation"], ["Node.js", "20.14.0", "20.18.0", "OpenJS Foundation"],
  ["LibreOffice", "24.2.3", "24.8.2", "The Document Foundation"], ["Thunderbird", "128.0", "128.3", "Mozilla"], ["KeePass", "2.56", "2.57", "Dominik Reichl"],
];

// Ereignisse eines Geräts: [{ minAgo, kind, summary, detail, at? }], neueste zuletzt nicht garantiert.
function timelineEvents(host, { now = Date.now(), version = "2.7.0", ram = false, hw = true, bundle = false } = {}) {
  const ev = require("./lib/device-events");
  const h = nodeCrypto.createHash("md5").update(`${host}/timeline`).digest();
  const out = [];
  // Neustarts: alle 5–8 Tage, versetzt um 0–23 Stunden; Zeitpunkt über detectReboot wie im Eingang.
  const every = (5 + (h[0] % 4)) * DAY;
  let prevBoot = now - 61 * DAY;
  for (let t = now - 60 * DAY + (h[1] % 24) * HOUR; t < now - HOUR; t += every) {
    const prevAt = t - 5 * MIN;
    const r = ev.detectReboot((prevAt - prevBoot) / 1000, prevAt, 300, t + 5 * MIN);
    if (r) out.push({ ...r, minAgo: Math.round((now - t) / MIN) });
    prevBoot = t;
  }
  const sw = TIMELINE_SOFTWARE[h[2] % TIMELINE_SOFTWARE.length];
  const base = { name: "Basis", version: "1" };
  const one = (list) => list[0];
  const item = ([name, version, publisher]) => ({ name, version, publisher });
  const changes = [
    [50, one(ev.diffSoftware([base], [base, item(sw.install)]))],
    [31, one(ev.diffSoftware([{ name: sw.update[0], version: sw.update[1], publisher: sw.update[3] }], [{ name: sw.update[0], version: sw.update[2], publisher: sw.update[3] }]))],
    [12, one(ev.diffSoftware([base, item(sw.remove)], [base]))],
  ];
  for (const [days, e] of changes) if (e) out.push({ ...e, minAgo: days * 24 * 60 + (h[3] % 600) });
  const upd = ev.agentUpdated("2.6.0", version);
  if (upd) out.push({ ...upd, minAgo: 20 * 24 * 60 + (h[4] % 300) });
  if (ram) {
    const [hwe] = ev.diffHardware({ memGb: 7.8 }, { memGb: 15.9 });
    out.push({ ...hwe, tag: "hw", minAgo: 25 * 24 * 60 + 90 });
  } else if (hw) {
    // Jedes weitere Gerät: ein Hardware-Ereignis in den letzten Tagen (sichtbar im Zeitfenster „Alle“), je Gerät anders.
    const steps = [[3.8, 7.8], [7.8, 15.9], [15.9, 31.8]];
    const [from, to] = steps[h[5] % steps.length];
    const [hwe] = ev.diffHardware({ memGb: from }, { memGb: to });
    out.push({ ...hwe, tag: "hw", minAgo: (3 + (h[6] % 7)) * 24 * 60 + (h[7] % 600) });
  }
  if (bundle) {
    // Ein Softwarelauf, der 13 Programme in derselben Minute aktualisiert: in der Oberfläche EIN aufklappbarer
    // Eintrag „13 Programme geändert“. Alle Ereignisse tragen denselben Zeitpunkt.
    const before = TIMELINE_BUNDLE_APPS.map(([name, v, , pub]) => ({ name, version: v, publisher: pub }));
    const after = TIMELINE_BUNDLE_APPS.map(([name, , v, pub]) => ({ name, version: v, publisher: pub }));
    const minAgo = 2 * 24 * 60 + (h[8] % 300);
    for (const e of ev.diffSoftware(before, after)) out.push({ ...e, tag: "bundle", detail: { ...(e.detail || {}), demo: "bundle" }, minAgo });
  }
  return out;
}

// Schreibt die Geräte-Ereignisse EINES Kunden (Erst-Seed und Nachzug seedTimelineForCustomer). Idempotent je Art:
// Grundereignisse nur für Agenten ganz ohne Ereignisse, das Hardware-Ereignis nur für Agenten ohne ein solches, die
// Bündelgruppe (13 Programme in einer Minute) an höchstens zwei Arbeitsplätzen je Kunde.
async function seedTimelineRows(w, { c, customerId, agents, now }) {
  const rowsOf = async (sql) => (await w.query(sql, [customerId])).rows;
  const hasAny = new Set((await rowsOf(`SELECT DISTINCT agent_id FROM rmm_device_events WHERE customer_id = $1`)).map((r) => r.agent_id));
  const hasHw = new Set((await rowsOf(`SELECT DISTINCT agent_id FROM rmm_device_events WHERE customer_id = $1 AND kind = 'hardware.changed'`)).map((r) => r.agent_id));
  const bundled = new Set((await rowsOf(`SELECT DISTINCT agent_id FROM rmm_device_events WHERE customer_id = $1 AND detail->>'demo' = 'bundle'`)).map((r) => r.agent_id));
  let bundlesLeft = 2 - bundled.size;
  let ramDone = [...agents.values()].some((a) => hasHw.has(a.id) && isDemoAgent(c, a));
  for (const [host, a] of agents) {
    // Nur Demo-Agenten (Befund F4): ein echter Rechner im Demo-Kunden bekommt keine erfundenen Ereignisse.
    if (!isDemoAgent(c, a) || a.status !== "active" || a.approval_pending_at) continue;
    const ram = !ramDone && !isServer(host) && !hasHw.has(a.id);
    if (ram) ramDone = true;
    const bundle = bundlesLeft > 0 && !isServer(host) && !bundled.has(a.id);
    if (bundle) bundlesLeft -= 1;
    for (const e of timelineEvents(host, { now, version: a.agent_version || "2.7.0", ram, bundle })) {
      if (!e.tag && hasAny.has(a.id)) continue;
      if (e.tag === "hw" && hasHw.has(a.id)) continue;
      const t = e.at instanceof Date ? e.at : new Date(now - e.minAgo * MIN);
      await w.ins("rmm_device_events", {
        agent_id: a.id, general_device_id: a.general_device_id || null, customer_id: customerId, kind: e.kind,
        at: t, summary: e.summary, detail: J(e.detail || {}), created_at: t,
      });
    }
  }
}

// --- Automatik-Regeln (Paket P5, Migration 075) ----------------------------------------------------
//
// Musterbau: eine eingeschaltete Regel „Druckdienst gestoppt: starten, sonst Ticket" (Vorlage 1) mit
// Verlauf — ein Lauf, der beim ersten Start gelang, einer, bei dem beide Starts scheiterten und das
// Ticket entstand, einer, der in einer Wartung übersprungen wurde —, dazu eine ausgeschaltete Regel
// „Gesundheit unter 60: Tag „prüfen“". Die Befehle der Läufe tragen automation_run_id und erscheinen
// am Gerät unter Aktivitäten mit „Automatik: <Regel>". Ein paar gemerkte Ereignisse füllen den
// Trockenlauf. Demo-Kunden bekommen von der Engine ohnehin nichts nach außen (lib/automation-engine.js).
// Die ausgeschaltete Regel hieß bis zum Nachzug rp „Gesundheit unter 40“ mit der Bedingung „unter 40“ — der Auslöser
// (device.health_dropped) heißt aber „Gesundheitsscore unter 60“, und die Liste zeigte beides nebeneinander (Hinweis c).
// Jetzt heißt sie wie ihr Auslöser und braucht keine Bedingung; fixDemoAutomationRule zieht die alte Zeile nach.
const AUTOMATION = {
  "Musterbau GmbH": {
    active: {
      name: "Druckdienst gestoppt: starten, sonst Ticket",
      event: "alarm.raised",
      conditions: [{ field: "alarm.check_type", op: "equals", value: "service_running" }],
      // Aktionen wie Vorlage 1 (lib/automation-rules.js TEMPLATES „service-restart"), feste Schlüssel.
      template: "service-restart",
      keys: ["demo0start01", "demo0start02", "demo0ticket1"],
      runs: [
        { host: "PC-WEBER", hoursAgo: 30, outcome: "ok" },
        { host: "PC-EMPFANG", hoursAgo: 9, outcome: "failed" },
        { host: "PC-VOGEL", hoursAgo: 3, outcome: "maintenance" },
      ],
    },
    inactive: {
      name: "Gesundheit unter 60: Tag „prüfen“",
      event: "device.health_dropped",
      conditions: [],
      actions: [{ key: "demo0tag0001", kind: "add_tag", params: { tag: "prüfen" }, onlyIf: "always" }],
      legacy: { name: "Gesundheit unter 40: Tag „prüfen“", conditions: [{ field: "health.score", op: "less_than", value: "40" }] },
    },
  },
};

// Hinweis c (Nachzug rp): die frühere Fassung der ausgeschalteten Demo-Regel auf den heutigen Stand bringen — nur die
// unveränderte Seed-Zeile (alter Name, Seed-Beschreibung, Auslöser und Bedingung wie gesät); wer sie von Hand geändert
// hat, behält seine Fassung. dryRun zählt nur. Rückgabe: Zahl der (zu) ändernden Zeilen.
async function fixDemoAutomationRule(db, c, customerId, { dryRun = false } = {}) {
  const r = AUTOMATION[c.name] && AUTOMATION[c.name].inactive;
  if (!r || !r.legacy || !db) return 0;
  const where = `customer_id = $1 AND name = $2 AND description = 'Demo-Regel (frei erfunden)'
     AND trigger->>'event' = $3 AND conditions = $4::jsonb`;
  const params = [customerId, r.legacy.name, r.event, J(r.legacy.conditions)];
  if (dryRun) return (await db.query(`SELECT count(*)::int AS n FROM rmm_automation_rules WHERE ${where}`, params)).rows[0].n;
  const upd = await db.query(
    `UPDATE rmm_automation_rules SET name = $5, conditions = $6::jsonb, updated_at = now() WHERE ${where}
        AND NOT EXISTS (SELECT 1 FROM rmm_automation_rules x WHERE x.customer_id = $1 AND x.name = $5)`,
    [...params, r.name, J(r.conditions)]);
  return upd.rowCount || 0;
}

// Schreibt die Automatik-Demo EINES Kunden (Erst-Seed und Nachzug seedAutomationForCustomer).
async function seedAutomationRows(w, { c, customerId, agents, at }) {
  const sc = AUTOMATION[c.name];
  if (!sc) return;
  const R = require("./lib/automation-rules");
  const tpl = R.TEMPLATES.find((t) => t.id === sc.active.template).rule;
  const actions = tpl.actions.map((a, i) => ({ key: sc.active.keys[i], kind: a.kind, params: { ...a.params }, onlyIf: a.onlyIf }));
  const ruleRow = (r, enabled, created) => ({
    customer_id: customerId, name: r.name, description: "Demo-Regel (frei erfunden)", enabled, trigger: J({ event: r.event }),
    conditions: J(r.conditions), actions: J(r.actions), cooldown_minutes: 60, max_per_hour: 20, stop_on_error: false, run_in_maintenance: false,
    created_by: TECH.a, updated_by: TECH.a, created_at: at(created), updated_at: at(created),
  });
  const active = await w.ins("rmm_automation_rules", ruleRow({ ...sc.active, actions }, true, 10 * 24 * 60));
  await w.ins("rmm_automation_rules", ruleRow(sc.inactive, false, 6 * 24 * 60));
  const by = `Automatik: ${sc.active.name}`;
  let lastRun = null;
  for (const [i, run] of sc.active.runs.entries()) {
    const a = agents.get(run.host);
    if (!a) continue;
    const started = at(run.hoursAgo * 60);
    const ref = `alarm.raised:demo:${i + 1}`;
    const steps = actions.map((x) => ({ key: x.key, kind: x.kind, label: R.actionLabel(x), onlyIf: x.onlyIf, status: "skipped" }));
    let status = "success";
    let reason = "";
    if (run.outcome === "maintenance") {
      status = "skipped";
      reason = "Gerät steht in einem Wartungsfenster.";
    } else if (run.outcome === "ok") {
      steps[0].status = "success";
      steps[1].error = "nicht nötig — die vorige Aktion ist nicht fehlgeschlagen";
      steps[2].error = "nicht nötig — die vorige Aktion ist nicht fehlgeschlagen";
    } else {
      steps[0].status = "failed";
      steps[0].error = "Befehl fehlgeschlagen (Exit-Code 1)";
      steps[1].status = "failed";
      steps[1].error = "Befehl fehlgeschlagen (Exit-Code 1)";
      steps[2].status = "success";
      status = "failed";
      reason = "Dienst starten: Befehl fehlgeschlagen (Exit-Code 1)";
    }
    const row = await w.ins("rmm_automation_runs", {
      rule_id: active.id, rule_name: sc.active.name, customer_id: customerId, general_device_id: a.general_device_id, agent_id: a.id,
      event_type: "alarm.raised", event_ref: ref, started_at: started, finished_at: new Date(started.getTime() + 4 * MIN), status, steps: J(steps), reason,
    });
    await w.ins("rmm_automation_events", {
      event_type: "alarm.raised", event_ref: ref, customer_id: customerId, general_device_id: a.general_device_id, agent_id: a.id,
      data: J({ alarm: "Dienst Spooler läuft nicht", severity: "error" }), at: started,
    });
    // Befehle der ausgeführten Dienst-Starts, mit Verweis auf den Lauf.
    for (const [k, st] of steps.entries()) {
      if (st.kind !== "restart_service" || (st.status !== "success" && st.status !== "failed")) continue;
      const t = new Date(started.getTime() + k * 2 * MIN);
      const cmd = await w.ins("rmm_commands", {
        customer_id: customerId, agent_id: a.id, type: "SERVICE_START", params: J({ service: "Spooler" }), status: st.status, created_by: by, created_at: t,
        expires_at: new Date(t.getTime() + 30 * MIN), delivered_at: new Date(t.getTime() + 20000), finished_at: new Date(t.getTime() + 60000),
        exit_code: st.status === "success" ? 0 : 1, output: st.status === "success" ? "Dienst gestartet." : "Der Dienst konnte nicht gestartet werden.",
        source: "automation", automation_run_id: row.id,
      });
      st.commandId = cmd.id;
      st.at = new Date(t.getTime() + 60000).toISOString();
    }
    await w.query(`UPDATE rmm_automation_runs SET steps = $2::jsonb WHERE id = $1`, [row.id, J(steps)]);
    lastRun = started;
  }
  if (lastRun) await w.query(`UPDATE rmm_automation_rules SET last_run_at = $2 WHERE id = $1`, [active.id, lastRun]);
}

// Nachzug Automatik (Paket P5) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über das,
// was da ist: gibt es beim Kunden schon eine Regel mit dem Namen einer Demo-Regel, passiert nichts.
// Aufrufer: seed-demo.js runAutomation (Transaktion und Marke dort).
async function seedAutomationForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  const sc = AUTOMATION[c.name];
  if (!sc) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const names = [sc.active.name, sc.inactive.name, ...(sc.inactive.legacy ? [sc.inactive.legacy.name] : [])];
  const have = await db.query(`SELECT 1 FROM rmm_automation_rules WHERE customer_id = $1 AND name = ANY($2::text[]) LIMIT 1`, [customerId, names]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  await seedAutomationRows(w, { c, customerId, agents, at });
  return { counts };
}

// --- Signierte Befehle (Paket H2, 2026-10-02) --------------------------------------------------------
//
// Musterbau: die Kundenrichtlinie steht auf „Signierte Befehle: warnen“ — so zeigen Befehlslisten, Skriptlauf-Details,
// Skriptbibliothek (Spalte Signatur) und die Attention „unsignierte Befehle in 24 h“ etwas. Schlüssel legt der Seed nie
// an: WebAuthn braucht einen echten Authenticator, und ein erfundener Schlüssel in der Vertrauensliste wäre ein
// Sicherheitsproblem. Zwei frühere Ad-hoc-Befehle tragen „unsigniert“ (Pflicht und Modus warn, keine Signatur); die
// Demo-Agenten (2.7) melden kein Ergebnisfeld — das kommt erst mit Agent 2.8.
const SIGNATUR = {
  "Musterbau GmbH": {
    mode: "warn",
    commands: [
      { host: "SRV-FILE01", type: "RUN_POWERSHELL", min: 95, params: { command: "Get-SmbShare | Select-Object Name, Path", timeoutSeconds: 120 }, output: "Name   Path\r\n----   ----\r\nDaten  D:\\Daten" },
      { host: "PC-VOGEL", type: "RUN_CMD", min: 260, params: { command: "ipconfig /flushdns", timeoutSeconds: 60 }, output: "Der DNS-Auflösungscache wurde geleert." },
    ],
  },
};

async function seedSignaturRows(w, { c, customerId, agents, at }) {
  const sc = SIGNATUR[c.name];
  if (!sc) return;
  // Kundenrichtlinie: Modus nur setzen, wenn die Ebene ihn noch nicht hat (wer ihn am Demo-Kunden geändert hat, behält ihn).
  if (!w.dry) {
    const cur = (await w.query(`SELECT id, settings FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1`, [customerId])).rows[0];
    if (!cur) {
      await w.ins("rmm_policies", { scope: "customer", customer_id: customerId, settings: J({ signedCommands: sc.mode }), updated_by: TECH.a, updated_at: at(24 * 60) });
    } else if (!Object.prototype.hasOwnProperty.call(cur.settings || {}, "signedCommands")) {
      await w.query(`UPDATE rmm_policies SET settings = settings || $2::jsonb WHERE id = $1`, [cur.id, J({ signedCommands: sc.mode })]);
    }
  } else {
    await w.ins("rmm_policies", { scope: "customer", customer_id: customerId, settings: J({ signedCommands: sc.mode }) });
  }
  for (const cm of sc.commands) {
    const a = agents.get(cm.host);
    if (!a) continue;
    const err = require("./rmm/command-state").validateParams(cm.type, cm.params);
    if (err) throw new Error(`Demo-Befehl ${cm.type}: ${err}`);
    const created = at(cm.min);
    await w.ins("rmm_commands", {
      customer_id: customerId, agent_id: a.id, type: cm.type, params: J(cm.params), status: "success", created_by: TECH.b, created_at: created,
      expires_at: new Date(created.getTime() + 30 * MIN), delivered_at: new Date(created.getTime() + 15000), finished_at: new Date(created.getTime() + 40000),
      exit_code: 0, output: cm.output, source: "manual", signature_required: true, signature_mode: sc.mode,
    });
  }
}

const ROLE_OF = {
  "SRV-DC01": "domain-controller", "HV-01": "hyper-v-host", "SRV-FILE01": "windows-server",
  "SRV-PRAXIS01": "windows-server", "SRV-KANZLEI01": "domain-controller", "SRV-TS01": "terminal-server",
};

function isServer(host) {
  return Boolean(ROLE_OF[host]);
}
function isNotebook(host) {
  return host.startsWith("NB-");
}

// Deterministische, erkennbar erfundene GUID aus einem Namen.
function demoGuid(seed) {
  const h = nodeCrypto.createHash("sha256").update(`doku-demo:${seed}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function randomHash() {
  return nodeCrypto.createHash("sha256").update(nodeCrypto.randomBytes(32)).digest("hex");
}
function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// --- Patches (erfunden, Titel im Stil von Windows Update) ------------------------------------------

const PATCHES = [
  { kb: "KB5099101", title: "2026-09 Kumulatives Update für Windows 11 Version 24H2 für x64-basierte Systeme (KB5099101)", severity: "Critical", categories: ["Security Updates"], size: 812, reboot: 1, days: 12 },
  { kb: "KB5099102", title: "2026-09 Kumulatives Update für Windows Server 2022 für x64-basierte Systeme (KB5099102)", severity: "Critical", categories: ["Security Updates"], size: 604, reboot: 1, days: 12, server: true },
  { kb: "KB5099210", title: "2026-09 Kumulatives Update für .NET Framework 3.5 und 4.8.1 (KB5099210)", severity: "Important", categories: ["Updates"], size: 71, reboot: 0, days: 9 },
  { kb: "KB5099300", title: "Update für Microsoft Defender Antivirus-Antischadsoftwareplattform (KB5099300)", severity: "", categories: ["Definition Updates"], size: 12, reboot: 0, days: 2 },
  { kb: "KB5099400", title: "Intel Corporation - Display - 31.0.101.9999 (Demo-Treiber)", severity: "", categories: ["Drivers"], size: 480, reboot: 1, days: 20 },
];

// --- Inventar-Abgleich (Paket P6, 2026-10-01) -------------------------------------------------------
//
// Musterbau: ein Lagerrechner, den die Dokumentation kennt (PC-LAGER, ohne Agent → RMM › Abgleich ›
// „Verwaiste Geräte"), und ein Agent, der sich als „pc-lager" meldet, aber nicht von selbst verknüpft
// wurde — Seriennummer und MAC stehen außen am Gerät und verknüpfen deshalb nie automatisch
// (device-match.js AUTO_LINK_FIELDS). Er steht unter „Unverknüpfte Agenten" mit dem Vorschlag
// „Seriennummer stimmt · Hostname stimmt · MAC-Adresse stimmt"; ein Klick auf „Verknüpfen" löst beides.
// Zahnarztpraxis und Kanzlei haben ohnehin Arbeitsplätze ohne Agent (nicht in AGENT_STAMPS).
const RECONCILE = {
  "Musterbau GmbH": {
    device: { name: "PC-LAGER", typ: "PC", os: "Windows 11 Pro", ort: "Bauhof Neu-Ulm", ip: "10.11.0.110", mac: "F8:BC:12:0B:00:6E", serial: "DEMO-LAGER-0001", note: "Lagerrechner Bauhof (Demo für den Abgleich)" },
    agent: { hostname: "pc-lager", stamp: 40, ort: "Bauhof Neu-Ulm" },
  },
};

async function seedReconcileRows(w, { c, customerId, locations, profileId, at }) {
  const sc = RECONCILE[c.name];
  if (!sc) return;
  const loc = locations.get(sc.device.ort) || null;
  await w.ins("general_devices", {
    customer_id: customerId, location_id: loc, name: sc.device.name, geraetetyp: sc.device.typ, os: sc.device.os,
    ip_adresse: sc.device.ip, mac_adresse: sc.device.mac, serial: sc.device.serial, bemerkungen: sc.device.note, created_by: TECH.a,
  });
  const a = await w.ins("rmm_agents", {
    customer_id: customerId, location_id: locations.get(sc.agent.ort) || null, profile_id: profileId,
    hostname: sc.agent.hostname, machine_guid: demoGuid(`${c.name}/${sc.agent.hostname}/mg`), smbios_uuid: demoGuid(`${c.name}/${sc.agent.hostname}/smbios`).toUpperCase(),
    serial: sc.device.serial, credential_hash: randomHash(), agent_version: "2.7.0", status: "active",
    enrolled_at: at(sc.agent.stamp + 60), last_seen_at: at(sc.agent.stamp), last_heartbeat_at: at(sc.agent.stamp), heartbeat_state: "ok", service_mode: true,
    os: sc.device.os, device_type: "desktop", detected_role: "windows-workstation", ip_address: sc.device.ip, mac_address: sc.device.mac,
  });
  await w.ins("rmm_agent_credentials", { agent_id: a.id, credential_hash: a.credential_hash, valid_from: at(sc.agent.stamp + 60), reason: "enroll" });
}

// Nachzug für Demo-Kunden, deren RMM-Daten schon vor dem Abgleich standen. Idempotent über das, was
// da ist: gibt es das Gerät oder den Agenten schon, passiert nichts. Aufrufer: seed-demo.js
// runReconcile (Transaktion und Marke dort).
async function seedReconcileForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  const sc = RECONCILE[c.name];
  if (!sc) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const have = await db.query(
    `SELECT 1 FROM general_devices WHERE customer_id = $1 AND name = $2
     UNION ALL SELECT 1 FROM rmm_agents WHERE customer_id = $1 AND hostname = $3 LIMIT 1`,
    [customerId, sc.device.name, sc.agent.hostname]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  const locations = await loadNames(w, customerId, `SELECT id, name FROM locations WHERE customer_id = $1`);
  const profile = (await db.query(
    `SELECT id FROM rmm_enrollment_profiles WHERE customer_id = $1 AND revoked_at IS NULL ORDER BY id LIMIT 1`, [customerId])).rows[0];
  await seedReconcileRows(w, { c, customerId, locations, profileId: profile ? profile.id : null, at });
  return { counts };
}

// --- Die Demo-Szenarien je Kunde ------------------------------------------------------------------
//
// Als Daten, damit --dry-run und der Unit-Test dieselben Zahlen sehen wie der Schreiblauf.

// Portzustände eines Switches, wie der Agent sie per SNMP liest; up: Nummern mit Verbindung.
const switchPorts = (n, up) => Array.from({ length: n }, (_, i) => ({ name: `Gi1/0/${i + 1}`, adminUp: true, operUp: up.includes(i + 1) }));

const SCENARIOS = {
  "Musterbau GmbH": {
    profile: { name: "Zentrale Ulm (Standard)", location: "Zentrale Ulm", uses: 12 },
    extraAgents: [
      // Ausgemusterter Rechner: Agent widerrufen, Gerät gibt es in der Doku nicht mehr.
      { hostname: "PC-ALT-03", status: "revoked", stamp: 45 * 24 * 60, retired: true },
      // Neu registriert über ein Profil mit Freigabe — wartet in der Quarantäne.
      { hostname: "NB-NEU-01", status: "quarantined", stamp: 40, approvalPending: true, location: "Zentrale Ulm" },
    ],
    outdatedAgents: ["PC-BAUER"],
    meshNodes: true,
    policies: [
      { scope: "customer", settings: { patchMode: "approve", scriptsEnabled: true, terminalEnabled: true, filesAccess: "read", lapsEnabled: true, ...SW_POLICY.customer } },
      { scope: "location", location: "Bauhof Neu-Ulm", settings: { patchDay: "sun", patchHour: 20 } },
      { scope: "device", device: "SRV-DC01", settings: { rebootPolicy: "notify" } },
      { scope: "device", device: "PC-VOGEL", settings: SW_POLICY.devices["PC-VOGEL"] },
    ],
    groups: [
      { name: "Server", rules: { all: [{ field: "geraetetyp", operator: "equals", value: "Server" }] } },
      { name: "Notebooks", rules: { all: [{ field: "geraetetyp", operator: "equals", value: "Notebook" }] } },
      { name: "Neustart ausstehend", rules: { all: [{ field: "metrics.pending_reboot", operator: "equals", value: "true" }] } },
    ],
    checks: [
      // P7: laute Prüfung ohne Ticket („nie“), obwohl der Kunde automatische Vorgänge an hat.
      { key: "cpu", name: "CPU dauerhaft über 90 %", type: "cpu_percent", params: { greaterThan: 90 }, severity: "warning", threshold: 6, ticketMode: "never" },
      { key: "spooler", name: "Druckwarteschlange läuft", type: "service_running", params: { service: "Spooler" }, severity: "warning", role: "windows-server" },
    ],
    overrides: [{ check: "cpu", device: "HV-01", mode: "threshold", params: { greaterThan: 97 }, failureThreshold: 10, note: "Hyper-V-Host läuft nachts unter Last (Sicherung)" }],
    alerts: [
      { key: "disk", check: "@global:disk_free_percent", device: "SRV-FILE01", title: "C: unter 10 % frei", detail: "Wert: 6,2 % frei (14,7 GB von 237 GB)", severity: "error", status: "open", openedMin: 5 * 60, assignee: TECH.a, note: "Alte Veeam-Protokolle prüfen, ggf. D: erweitern", failures: 5, value: "6.2" },
      { key: "reboot", check: "@global:pending_reboot", device: "PC-VOGEL", title: "Neustart ausstehend", detail: "Seit dem Patchtag wartet ein Neustart", severity: "warning", status: "acknowledged", openedMin: 30 * 60, ackMin: 26 * 60, ackBy: TECH.b, note: "Nutzer hat Neustart für heute Abend zugesagt", failures: 12, value: "true" },
      { key: "cpu", check: "cpu", device: "HV-01", title: "CPU dauerhaft über 90 %", detail: "Wert: 97 %", severity: "warning", status: "resolved", openedMin: 27 * 60, resolvedMin: 25 * 60, resolvedBy: "Check", failures: 0, value: "34" },
      { key: "defender", check: "@global:defender_off", device: "NB-HOFFMANN", title: "Defender ausgeschaltet", detail: "Echtzeitschutz aus (Drittanbieter-Test)", severity: "critical", status: "suppressed", openedMin: 4 * 24 * 60, ackMin: 4 * 24 * 60 - 30, ackBy: TECH.a, suppressDays: 14, note: "ESET-Umstellung läuft, Defender bewusst aus", failures: 3, value: "false" },
      { key: "help", kind: "help", device: "PC-WEBER", title: "Hilfe angefordert: Anna Weber", detail: "„Der Plotter im Planungsbüro druckt seit heute Morgen nichts mehr.“", severity: "warning", status: "open", openedMin: 50 },
    ],
    notificationRules: [
      { name: "Bereitschaft Handy (ntfy)", channel: "ntfy", minSeverity: "error", secret: { url: "https://ntfy.invalid/musterbau-demo" }, quiet: [22, 6], repeat: 60 },
      { name: "Technik-Postfach", channel: "email", minSeverity: "warning", recipients: "technik@musterbau.example", repeat: 0 },
    ],
    notificationLog: [
      { rule: 0, alert: "disk", kind: "opened", ok: true, min: 5 * 60 - 1, detail: "ntfy: zugestellt" },
      { rule: 1, alert: "disk", kind: "opened", ok: true, min: 5 * 60 - 1, detail: "E-Mail an technik@musterbau.example" },
      { rule: 0, alert: "disk", kind: "repeat", ok: true, min: 4 * 60, detail: "ntfy: zugestellt" },
      { rule: 0, alert: "disk", kind: "repeat", ok: false, min: 3 * 60, detail: "ntfy: Zeitüberschreitung nach 10 s" },
      { rule: 1, alert: "reboot", kind: "opened", ok: true, min: 30 * 60 - 1, detail: "E-Mail an technik@musterbau.example" },
      { rule: 1, alert: "cpu", kind: "opened", ok: true, min: 27 * 60 - 1, detail: "E-Mail an technik@musterbau.example" },
      { rule: 1, alert: "cpu", kind: "resolved", ok: true, min: 25 * 60, detail: "E-Mail an technik@musterbau.example" },
      { rule: 0, alert: "defender", kind: "opened", ok: true, min: 4 * 24 * 60 - 1, detail: "ntfy: zugestellt" },
    ],
    metrics: {
      "SRV-FILE01": { cpu: 22, mem: 71, memGb: 32, disks: [["C:", 14.7, 237], ["D:", 612.4, 1863]] },
      "SRV-DC01": { cpu: 8, mem: 48, memGb: 16, disks: [["C:", 61.2, 127]] },
      "HV-01": { cpu: 34, mem: 82, memGb: 128, disks: [["C:", 88.5, 237], ["D:", 1210.8, 3726]] },
      "PC-VOGEL": { cpu: 12, mem: 58, memGb: 16, disks: [["C:", 201.3, 476]], pendingReboot: true },
      "NB-HOFFMANN": { cpu: 5, mem: 40, memGb: 8, disks: [["C:", 18.9, 237]], defender: false, bitlocker: "On" },
    },
    maintenance: [
      { scope: "customer", startDays: -6, hours: 4, reason: "Patchtag Samstag (Server und Arbeitsplätze)", endedEarlyMin: null },
      { scope: "device", device: "HV-01", startDays: 3, hours: 3, reason: "Firmware-Update Hyper-V-Host (geplant)" },
    ],
    scripts: [
      {
        key: "temp", name: "Temporäre Dateien bereinigen", category: "Wartung", language: "powershell",
        description: "Löscht Dateien in %TEMP% und C:\\Windows\\Temp, die älter als N Tage sind.",
        versions: [
          { body: "$tage = 7\nGet-ChildItem $env:TEMP -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$tage) } | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue\n", parameters: [], note: "Erste Fassung" },
          { body: "param([int]$Tage = 7)\n$ziele = @($env:TEMP, 'C:\\Windows\\Temp')\nforeach ($z in $ziele) {\n  Get-ChildItem $z -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$Tage) } | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue\n}\nWrite-Output \"Bereinigt: $($ziele -join ', ')\"\n", parameters: [{ name: "Tage", type: "number", required: false, default: "7" }], note: "Auch C:\\Windows\\Temp, Tage als Parameter" },
        ],
      },
      {
        key: "spool", name: "Druckwarteschlange zurücksetzen", category: "Drucker", language: "cmd",
        description: "Hält den Spooler an, leert die Warteschlange und startet ihn neu.",
        versions: [{ body: "net stop spooler\ndel /Q /F %systemroot%\\System32\\spool\\PRINTERS\\*\nnet start spooler\n", parameters: [], note: "" }],
      },
    ],
    jobs: [
      {
        key: "cleanup", name: "Wöchentliche Bereinigung", description: "Temporäre Dateien auf allen Arbeitsplätzen entfernen.",
        script: "temp", target: { hosts: ["PC-WEBER", "PC-VOGEL", "PC-KRUEGER", "PC-BAUER", "NB-SCHMITT"] },
        schedule: { kind: "weekly", days: ["sat"], time: "03:00" }, enabled: false, owner: "ehemaliger.techniker",
        pausedReason: "Besitzer ehemaliger.techniker ist deaktiviert (Offboarding-Abgleich)",
        runs: [
          { startedDays: -9, trigger: "schedule", targets: { "PC-WEBER": "success", "PC-VOGEL": "success", "PC-KRUEGER": "success", "PC-BAUER": "success", "NB-SCHMITT": "success" } },
          { startedDays: -2, trigger: "schedule", targets: { "PC-WEBER": "success", "PC-VOGEL": "success", "PC-KRUEGER": "failed", "PC-BAUER": "expired", "NB-SCHMITT": "success" } },
        ],
      },
      {
        key: "spool", name: "Druckprobleme beheben", description: "Druckwarteschlange auf den Servern zurücksetzen.",
        script: "spool", target: { hosts: ["SRV-FILE01", "SRV-DC01"] }, schedule: { kind: "manual" }, enabled: true,
        runs: [
          // Läuft gerade: ein Server fertig, der andere hat den Befehl noch nicht abgeholt.
          { startedMin: -20, trigger: "manual", targets: { "SRV-FILE01": "success", "SRV-DC01": "pending" }, running: true },
        ],
      },
    ],
    commands: [
      { host: "SRV-FILE01", type: "PATCH_SCAN", params: {}, status: "success", min: 6 * 60, output: "5 Updates gefunden, 2 davon installiert" },
      { host: "PC-VOGEL", type: "RESTART_SERVICE", params: { service: "Spooler" }, status: "success", min: 3 * 60, output: "Dienst Spooler neu gestartet" },
      { host: "HV-01", type: "RESTART_SERVICE", params: { service: "vmms" }, status: "failed", min: 28 * 60, exitCode: 1, output: "Der Dienst konnte nicht beendet werden (Zeitüberschreitung 30 s)." },
      { host: "NB-HOFFMANN", type: "BITLOCKER_BACKUP", params: {}, status: "expired", min: 3 * 24 * 60 + 90, output: "" },
      { host: "SRV-FILE01", type: "SOFTWARE_UPGRADES", params: {}, status: "success", min: 8 * 60, output: "3 Aktualisierungen verfügbar" },
    ],
    patchHosts: ["SRV-DC01", "SRV-FILE01", "HV-01", "PC-WEBER", "PC-VOGEL", "PC-KRUEGER", "NB-SCHMITT"],
    patchApprovals: [
      { kb: "KB5099101", decision: "approved", note: "Nach Test auf PC-EMPFANG freigegeben" },
      { kb: "KB5099102", decision: "approved", note: "" },
      { kb: "KB5099210", decision: "deferred", deferDays: 7, note: "Nevaris-Hersteller prüft .NET-Update noch" },
      { kb: "KB5099400", decision: "declined", note: "Grafiktreiber nur über Hersteller-Tool" },
    ],
    patchHolds: [{ kb: "KB5099210", source: "gate", reason: "Gesundheits-Tor: 1 von 3 Geräten im Ring 0 mit Fehler 0x80070643", stats: { ring: 0, total: 3, failed: 1 } }],
    rebootRequests: [
      { host: "PC-VOGEL", status: "prompting", reason: "Updates installiert (KB5099101)", deadlineHours: 46, prompts: 2, lastAnswer: "later", createdMin: 26 * 60 },
      { host: "PC-WEBER", status: "done", reason: "Updates installiert (KB5099101)", deadlineHours: -150, prompts: 1, lastAnswer: "now", createdMin: 9 * 24 * 60, finishedMin: 9 * 24 * 60 - 15 },
    ],
    remoteSessions: [
      { host: "PC-WEBER", mode: "desktop", consent: "user-consent", by: TECH.a, openedMin: 45, minutes: 18 },
      { host: "SRV-DC01", mode: "desktop", consent: "unattended", by: TECH.b, openedMin: 2 * 24 * 60, minutes: 35 },
      { host: "SRV-FILE01", mode: "files", consent: "unattended", by: TECH.a, openedMin: 6 * 24 * 60, minutes: 10 },
    ],
    terminalSessions: [
      { host: "SRV-FILE01", shell: "powershell", by: TECH.a, openedMin: 5 * 60 - 10, minutes: 12, input: ["Get-PSDrive C", "Get-ChildItem D:\\Veeam\\Logs | Measure-Object -Sum Length", "exit"] },
      { host: "PC-VOGEL", shell: "cmd", by: TECH.b, openedMin: 26 * 60, minutes: 4, input: ["ipconfig /all", "exit"] },
    ],
    fileTransfers: [
      { host: "SRV-FILE01", direction: "from_device", path: "D:\\Veeam\\Logs\\Job.Sicherung.log", status: "failed", detail: "Datei ist gesperrt (vom Prozess Veeam.Backup.Manager.exe verwendet)", min: 4 * 60 },
      { host: "PC-VOGEL", direction: "to_device", path: "C:\\Users\\Public\\Desktop\\Anleitung-VPN.pdf", status: "done", size: 482113, min: 2 * 24 * 60 },
    ],
    secrets: [
      { host: "NB-HOFFMANN", kind: "bitlocker", label: "C:", keyId: "{demo-b1-0001}", value: "112233-445566-778899-001122-334455-667788-990011-223344" },
      { host: "PC-WEBER", kind: "laps", label: "Administrator", value: "Demo-LAPS-7Qx!2026" },
    ],
    software: {
      "SRV-FILE01": [["Veeam Backup & Replication", "12.3.1", "Veeam Software Group GmbH"], ["7-Zip 23.01 (x64)", "23.01", "Igor Pavlov"], ["Microsoft Edge", "140.0.3485.54", "Microsoft Corporation"]],
      "PC-VOGEL": [["Nevaris Build", "2026.1", "Nevaris Bausoftware"], ["Microsoft 365 Apps for business - de-de", "16.0.19127.20100", "Microsoft Corporation"], ["Adobe Acrobat Reader (64-bit)", "25.001.20531", "Adobe"], ["7-Zip 19.00 (x64)", "19.00", "Igor Pavlov"], ["Google Chrome", "140.0.7339.128", "Google LLC"]],
      "PC-WEBER": [["Microsoft 365 Apps for business - de-de", "16.0.19127.20100", "Microsoft Corporation"], ["Adobe Acrobat Reader (64-bit)", "25.001.20531", "Adobe"], ["Google Chrome", "140.0.7339.128", "Google LLC"]],
    },
    upgrades: {
      "SRV-FILE01": [["7zip.7zip", "7-Zip", "23.01", "25.01"]],
      "PC-VOGEL": [["7zip.7zip", "7-Zip", "19.00", "25.01"], ["Google.Chrome", "Google Chrome", "140.0.7339.128", "141.0.7390.55"]],
    },
    catalog: [
      { name: "7-Zip", winget: "7zip.7zip", version: "", description: "Packprogramm, immer aktuelle Version" },
      { name: "Adobe Acrobat Reader", winget: "Adobe.Acrobat.Reader.64-bit", version: "", description: "PDF-Anzeige für alle Arbeitsplätze" },
      { name: "Google Chrome", winget: "Google.Chrome", version: "", description: "Zweitbrowser für das Bauportal" },
    ],
    networkScan: {
      host: "SRV-FILE01", location: "Zentrale Ulm", network: "10.10.0.0/24", min: 7 * 60,
      known: ["FW-01", "SW-CORE-01", "SW-ACC-01", "SRV-DC01", "SRV-FILE01", "HV-01", "NAS-01", "AP-EG-01", "AP-OG-01", "DRU-BUERO-01", "DRU-PLAN-01", "TEL-ANLAGE", "PC-WEBER", "PC-VOGEL"],
      unknown: [{ ip: "10.10.0.150", mac: "02:00:5E:10:00:96", name: "" }, { ip: "10.10.0.151", mac: "02:00:5E:10:00:97", name: "android-demo" }],
    },
    snmp: [
      { device: "DRU-BUERO-01", poller: "SRV-FILE01", profile: "printer", community: "demo-public", ok: true, data: { sysName: "DRU-BUERO-01", sysDescr: "Demo Farblaser MFP 4000", uptimeSec: 864000, supplies: [{ name: "Schwarz", percent: 64 }, { name: "Cyan", percent: 12 }, { name: "Magenta", percent: 41 }, { name: "Gelb", percent: 38 }] } },
      { device: "SW-CORE-01", poller: "SRV-DC01", profile: "switch", community: "demo-public", ok: true, data: { sysName: "SW-CORE-01", sysDescr: "Demo Switch 48P PoE", uptimeSec: 3456000, interfaces: [{ name: "Gi1/0/1", adminUp: true, operUp: true }, { name: "Gi1/0/2", adminUp: true, operUp: true }, { name: "Gi1/0/24", adminUp: true, operUp: false }, { name: "Te1/1/1", adminUp: true, operUp: true }] } },
      // Steht im Demo-Schrank als „Switch Büro 1. OG“ (seed-demo.js DEMO_ZUSTAND): an 13 und 14 steckt etwas, das niemand eingetragen hat.
      { device: "SW-ACC-01", poller: "SRV-DC01", profile: "switch", community: "demo-public", ok: true, data: { sysName: "SW-ACC-01", sysDescr: "Demo Switch 24P PoE", uptimeSec: 3456000, interfaces: switchPorts(26, [1, 2, 3, 4, 5, 6, 8, 13, 14, 23, 24, 25, 26]) } },
    ],
    syncSuggestions: [
      { device: "PC-KRUEGER", field: "os", documented: "Windows 11 Pro", detected: "Windows 11 Pro 24H2 (Build 26100)", kind: "conflict" },
      { device: "NB-SCHMITT", field: "ip_adresse", documented: "10.10.0.106", detected: "10.10.0.131", kind: "conflict" },
      { device: "PC-EMPFANG", field: "bemerkungen", documented: "", detected: "Seriennummer laut BIOS: DEMO-SN-4711", kind: "append" },
    ],
    syncFieldRules: [{ field: "mac_adresse" }],
    m365: {
      tenantName: "Musterbau GmbH", domain: "musterbau.example",
      subscriptions: [
        { sku: "SPB", friendly: "Microsoft 365 Business Premium", enabled: 12, consumed: 11 },
        { sku: "EXCHANGESTANDARD", friendly: "Exchange Online (Plan 1)", enabled: 2, consumed: 2 },
      ],
      // Benutzer aus der Doku per E-Mail; mfa: r = registriert, n = nicht registriert, u = unbekannt
      users: [
        { mail: "a.weber@musterbau.example", name: "Anna Weber", mfa: "r", skus: ["SPB"], admin: ["Globaler Administrator"] },
        { mail: "j.vogel@musterbau.example", name: "Jonas Vogel", mfa: "r", skus: ["SPB"] },
        { mail: "s.krueger@musterbau.example", name: "Sabine Krüger", mfa: "n", skus: ["SPB"] },
        { mail: "t.bauer@musterbau.example", name: "Thomas Bauer", mfa: "r", skus: ["SPB"] },
        { mail: "k.hoffmann@musterbau.example", name: "Katrin Hoffmann", mfa: "r", skus: ["SPB"] },
        { mail: "m.schmitt@musterbau.example", name: "Michael Schmitt", mfa: "u", skus: ["SPB"] },
        { mail: "l.fischer@musterbau.example", name: "Laura Fischer", mfa: "r", skus: ["SPB"] },
        { mail: "p.neumann@musterbau.example", name: "Peter Neumann", mfa: "r", skus: ["SPB"], disabled: true },
        { mail: "s.lang@musterbau.example", name: "Stefan Lang", mfa: "r", skus: ["SPB"] },
        { mail: "n.brandt@musterbau.example", name: "Nadine Brandt", mfa: "n", skus: ["SPB"] },
        { mail: "l.hartung@musterbau.example", name: "Lea Hartung", mfa: "n", skus: ["SPB"], job: "Bauleitung (neu)" },
        { mail: "polier.bauhof@musterbau.example", name: "Polier Bauhof", mfa: "u", skus: ["EXCHANGESTANDARD"] },
        { mail: "buchhaltung@musterbau.example", name: "Postfach Buchhaltung", mfa: "u", skus: ["EXCHANGESTANDARD"] },
      ],
    },
    trash: [
      { table: "general_devices", row: { name: "PC-ALT-03", geraetetyp: "PC", ip_adresse: "10.10.0.99", os: "Windows 10 Pro", bemerkungen: "Ausgemustert, Festplatte vernichtet (Protokoll im Ordner Entsorgung)" } },
    ],
    secretHistory: [
      { table: "access_credentials", match: "Firewall FW-01 (pfSense)", field: "passwort", versions: [["Demo-2025!pfSense-alt", 190, TECH.c], ["Demo-2026!pfSense-Q2", 95, TECH.a]] },
      { table: "wlans", match: "Musterbau-Gast", field: "passwort", versions: [["Demo-2026!Gast-Q2", 88, TECH.b]] },
      { table: "network_overview", match: "Zentrale Ulm", field: "domaenen_admin_passwort", versions: [["Demo-2025!Musterbau", 210, TECH.c]] },
    ],
    reminders: {
      extraLicense: { produkt: "Adobe Acrobat Pro (Team)", lizenz: "3 Plätze", daysLeft: -6, installiert_auf: "PC-WEBER, PC-VOGEL, NB-HOFFMANN", sonstiges: "Abgelaufen — Kündigung oder Verlängerung klären" },
      logLicenses: ["ESET PROTECT Entry (Virenschutz)", "Veeam Backup Essentials"],
    },
  },

  "Zahnarztpraxis Dr. Beispiel": {
    profile: { name: "Praxis Augsburg", location: "Praxis Augsburg", uses: 4 },
    extraAgents: [],
    outdatedAgents: ["NB-CHEF"],
    meshNodes: true,
    policies: [{ scope: "customer", settings: { patchMode: "scan", remoteConsent: "user-consent", filesAccess: "none" } }],
    groups: [{ name: "Behandlungsräume", rules: { any: [{ field: "name", operator: "contains", value: "BEHANDLUNG" }, { field: "name", operator: "contains", value: "ROENTGEN" }] } }],
    checks: [
      { key: "praxisdb", name: "Datenbankdienst der Praxissoftware läuft", type: "service_running", params: { service: "PraxisDB" }, severity: "critical", role: "windows-server", threshold: 2 },
    ],
    overrides: [],
    alerts: [
      { key: "offline", check: "@global:agent_offline_minutes", device: "SRV-PRAXIS01", title: "Agent seit 30 min offline", detail: "Letztes Lebenszeichen vor 3 Stunden", severity: "error", status: "open", openedMin: 150, failures: 1, value: "150" },
      { key: "malware", kind: "incident", device: "PC-EMPFANG-01", title: "Sicherheitsvorfall: Schadsoftware erkannt", detail: "Defender: Trojan:Win32/Demo.A!ml in einem Mail-Anhang", severity: "critical", status: "resolved", openedMin: 12 * 24 * 60, resolvedMin: 11 * 24 * 60, resolvedBy: TECH.a },
    ],
    notificationRules: [{ name: "Praxis-Alarme an Technik", channel: "email", minSeverity: "error", recipients: "technik@praxis-beispiel.example", repeat: 0 }],
    notificationLog: [{ rule: 0, alert: "offline", kind: "opened", ok: true, min: 149, detail: "E-Mail an technik@praxis-beispiel.example" }],
    metrics: { "SRV-PRAXIS01": { cpu: 14, mem: 63, memGb: 32, disks: [["C:", 74.2, 237], ["D:", 402.9, 931]] } },
    maintenance: [{ scope: "location", location: "Praxis Augsburg", startDays: 5, hours: 2, reason: "Umzug Router (Praxis geschlossen)" }],
    scripts: [],
    jobs: [],
    commands: [
      { host: "SRV-PRAXIS01", type: "PATCH_SCAN", params: {}, status: "success", min: 5 * 60, output: "3 Updates gefunden" },
      { host: "PC-EMPFANG-01", type: "RESTART_SERVICE", params: { service: "Spooler" }, status: "success", min: 6 * 24 * 60, output: "Dienst Spooler neu gestartet" },
    ],
    patchHosts: ["SRV-PRAXIS01", "PC-EMPFANG-01"],
    patchApprovals: [],
    patchHolds: [],
    rebootRequests: [],
    remoteSessions: [{ host: "PC-EMPFANG-01", mode: "desktop", consent: "user-consent", by: TECH.b, openedMin: 12 * 24 * 60 - 20, minutes: 40 }],
    terminalSessions: [],
    fileTransfers: [],
    secrets: [{ host: "NB-CHEF", kind: "bitlocker", label: "C:", keyId: "{demo-b1-0101}", value: "221100-554433-887766-110022-443355-776688-009911-332244" }],
    software: { "SRV-PRAXIS01": [["Praxisverwaltung Server", "8.4.2", "Demo Dental Software"], ["G DATA Security Client", "15.8.0", "G DATA CyberDefense AG"]] },
    upgrades: {},
    catalog: [],
    networkScan: null,
    snmp: [{ device: "DRU-EMPFANG", poller: "SRV-PRAXIS01", profile: "printer", community: "demo-praxis", ok: false, error: "Zeitüberschreitung (keine Antwort auf SNMP v2c)", data: { sysName: "", sysDescr: "", uptimeSec: null } }],
    syncSuggestions: [{ device: "SRV-PRAXIS01", field: "os", documented: "Windows Server 2022", detected: "Windows Server 2022 Standard (Build 20348)", kind: "conflict" }],
    syncFieldRules: [],
    m365: null,
    trash: [
      { table: "it_users", row: { benutzer: "praktikum", email: "praktikum@praxis-beispiel.example", sonstiges: "Praktikum Frühjahr, Konto deaktiviert", passwort: "Demo-2026!Praktikum" } },
    ],
    secretHistory: [{ table: "it_users", match: "admin.praxis", field: "passwort", versions: [["Demo-2025!PraxisAdmin", 120, TECH.b]] }],
    reminders: { extraLicense: null, logLicenses: ["G DATA Antivirus Business"] },
    incidents: [
      {
        device: "PC-EMPFANG-01", kind: "malware", status: "closed", alert: "malware", isolation: "released", openedMin: 12 * 24 * 60, closedMin: 11 * 24 * 60,
        summary: "Defender meldet Trojaner in Mail-Anhang am Empfang", closeNote: "Anhang nicht geöffnet, Vollscan sauber, Kennwort der Empfangskraft vorsorglich geändert",
        events: [
          ["opened", 0, "Vorfall eröffnet", "Aus Alarm „Schadsoftware erkannt“", TECH.a],
          ["command", 3, "Gerät isolieren", "Isolierung per Windows-Firewall", TECH.a, "isolate", "success"],
          ["isolation", 4, "isoliert", "Nur noch Verbindung zum Verwaltungsserver", "agent"],
          ["command", 10, "Defender-Ereignisse (24 h)", "3 Ereignisse gesichert", TECH.a, "events-defender", "success"],
          ["note", 90, "Rücksprache mit der Praxis", "Anhang wurde nicht geöffnet, Mail gelöscht", TECH.a],
          ["command", 240, "Isolierung aufheben", "", TECH.a, "release", "success"],
          ["closed", 24 * 60, "Vorfall abgeschlossen", "Vollscan sauber", TECH.a],
        ],
      },
    ],
  },

  "Kanzlei Muster & Partner": {
    profile: { name: "Kanzlei Stuttgart", location: "Kanzlei Stuttgart", uses: 9 },
    revokedProfile: { name: "Altes Profil (bis 2025)", location: "Kanzlei Stuttgart" },
    extraAgents: [],
    outdatedAgents: [],
    meshNodes: false,
    policies: [{ scope: "customer", settings: { patchMode: "approve", remoteConsent: "user-consent", terminalEnabled: false, bitlockerBackup: true } }],
    groups: [{ name: "Terminalserver", rules: { all: [{ field: "name", operator: "contains", value: "TS" }] } }],
    checks: [
      { key: "cert", name: "Zertifikat Terminalserver", type: "cert_expiry", params: { host: "ts.kanzlei-muster.example", port: 443, days: 30 }, severity: "warning", role: "terminal-server" },
      // P7: Ticket „immer“, obwohl die Kanzlei automatische Vorgänge aus hat.
      { key: "backup", name: "Backup-Fehler im Ereignisprotokoll", type: "eventlog_match", params: { log: "Application", source: "Veeam Agent", level: "Error", minCount: 1, minutes: 1440 }, severity: "error", role: "domain-controller", ignoreMaintenance: true, ticketMode: "always" },
    ],
    overrides: [],
    alerts: [
      { key: "incident", kind: "incident", device: "PC-BUERO-03", title: "Sicherheitsvorfall: Ransomware-Verdacht", detail: "Viele umbenannte Dateien (*.lockdemo) auf dem Netzlaufwerk K:", severity: "critical", status: "open", openedMin: 200, assignee: TECH.a },
      { key: "cert", check: "cert", device: "SRV-TS01", title: "Zertifikat Terminalserver", detail: "Läuft in 21 Tagen ab", severity: "warning", status: "acknowledged", openedMin: 2 * 24 * 60, ackMin: 2 * 24 * 60 - 60, ackBy: TECH.b, note: "Verlängerung beim Anbieter beauftragt", failures: 2, value: "21" },
      { key: "backup", check: "backup", device: "SRV-KANZLEI01", title: "Backup-Fehler im Ereignisprotokoll", detail: "Veeam Agent: Sicherung auf NAS-KANZLEI fehlgeschlagen (Ziel voll)", severity: "error", status: "resolved", openedMin: 4 * 24 * 60, resolvedMin: 3 * 24 * 60, resolvedBy: TECH.c, failures: 0, value: "0" },
    ],
    notificationRules: [],
    notificationLog: [],
    metrics: {
      "SRV-KANZLEI01": { cpu: 11, mem: 55, memGb: 32, disks: [["C:", 90.1, 237], ["D:", 1320.5, 3726]] },
      "SRV-TS01": { cpu: 46, mem: 77, memGb: 64, disks: [["C:", 55.8, 237]] },
      "PC-BUERO-03": { cpu: 88, mem: 71, memGb: 16, disks: [["C:", 120.3, 476]] },
    },
    maintenance: [{ scope: "device", device: "SRV-TS01", startDays: -0.05, hours: 30, reason: "Umzug der Benutzerprofile auf neue Freigabe" }],
    scripts: [
      {
        key: "gpupdate", name: "Gruppenrichtlinien aktualisieren", category: "Active Directory", language: "cmd",
        description: "gpupdate /force ohne Abmeldung.", versions: [{ body: "gpupdate /force /wait:120\n", parameters: [], note: "" }],
      },
    ],
    jobs: [
      {
        key: "gp", name: "Richtlinien nach Änderung verteilen", description: "Nach GPO-Änderungen auf allen Arbeitsplätzen ausführen.",
        script: "gpupdate", target: { hosts: ["PC-MUSTER", "PC-PARTNER", "PC-BUERO-01", "PC-BUERO-02"] }, schedule: { kind: "manual" }, enabled: true,
        runs: [{ startedDays: -5, trigger: "manual", targets: { "PC-MUSTER": "success", "PC-PARTNER": "success", "PC-BUERO-01": "warning", "PC-BUERO-02": "success" } }],
      },
    ],
    commands: [
      { host: "SRV-KANZLEI01", type: "PATCH_SCAN", params: {}, status: "success", min: 4 * 60, output: "2 Updates gefunden" },
      { host: "SRV-TS01", type: "RESTART_SERVICE", params: { service: "TermService" }, status: "cancelled", min: 30 * 60, output: "Vom Techniker abgebrochen" },
    ],
    patchHosts: ["SRV-KANZLEI01", "SRV-TS01", "PC-MUSTER", "PC-PARTNER"],
    patchApprovals: [{ kb: "KB5099102", decision: "approved", note: "Terminalserver zuerst" }],
    patchHolds: [],
    rebootRequests: [{ host: "SRV-TS01", status: "cancelled", reason: "Updates installiert (KB5099102)", deadlineHours: -20, prompts: 3, lastAnswer: "later", createdMin: 3 * 24 * 60, finishedMin: 2 * 24 * 60 }],
    remoteSessions: [{ host: "PC-BUERO-03", mode: "desktop", consent: "user-consent", by: TECH.a, openedMin: 195, minutes: 12 }],
    terminalSessions: [{ host: "SRV-KANZLEI01", shell: "powershell", by: TECH.c, openedMin: 4 * 24 * 60 - 30, minutes: 8, input: ["Get-VBRJob | Select Name, LastResult", "exit"] }],
    fileTransfers: [],
    secrets: [{ host: "PC-MUSTER", kind: "laps", label: "Administrator", value: "Demo-LAPS-Kanzlei!9" }],
    software: { "PC-BUERO-03": [["Kanzleisoftware Arbeitsplatz", "26.2", "Demo Kanzlei-Software"], ["Microsoft 365 Apps for business - de-de", "16.0.19127.20100", "Microsoft Corporation"]] },
    upgrades: {},
    catalog: [],
    networkScan: null,
    snmp: [],
    syncSuggestions: [],
    syncFieldRules: [],
    m365: null,
    reenrollments: [{ host: "PC-BUERO-02", minutesAgo: 180, sourceIp: "198.51.100.77" }],
    trash: [],
    secretHistory: [],
    rotationFlags: [
      { table: "access_credentials", match: "Sophos XGS (Firewall)", field: "passwort", reason: "Offboarding j.albrecht: Wert wurde in den letzten 90 Tagen aufgedeckt" },
      { table: "access_credentials", match: "Microsoft 365 Admin Center", field: "passwort", reason: "Offboarding j.albrecht: Wert wurde in den letzten 90 Tagen aufgedeckt" },
      { table: "access_credentials", match: "Synology DSM (NAS-KANZLEI)", field: "passwort", reason: "Offboarding j.albrecht: Wert wurde kopiert", cleared: true },
    ],
    offboarding: [
      { step: "export", daysAgo: 3, by: TECH.a, note: "ZIP per Kurier an Herrn Muster übergeben" },
      { step: "handover", daysAgo: 1, by: TECH.a, note: "Übergabeprotokoll unterschrieben zurück" },
    ],
    reminders: { extraLicense: null, logLicenses: ["Kanzleisoftware SmartCard-Verlängerung"], overrideLicense: { produkt: "Kanzleisoftware SmartCard-Verlängerung", stages: [90, 30, 14, 3] } },
    incidents: [
      {
        device: "PC-BUERO-03", kind: "ransomware", status: "open", alert: "incident", isolation: "isolated", openedMin: 195,
        summary: "Viele umbenannte Dateien auf K:, Lösegeld-Notiz auf dem Desktop",
        events: [
          ["opened", 0, "Vorfall eröffnet", "Aus Alarm „Ransomware-Verdacht“", TECH.a],
          ["automation", 1, "Automatik angehalten", "Jobs und Behebungen für dieses Gerät pausiert", TECH.a],
          ["command", 2, "Beweis-Snapshot (Skript)", "Prozessliste, Netzwerkverbindungen, geplante Aufgaben gesichert", TECH.a, "snapshot", "success"],
          ["command", 4, "Gerät isolieren", "Isolierung per Windows-Firewall", TECH.a, "isolate", "success"],
          ["isolation", 5, "isoliert", "Nur noch Verbindung zum Verwaltungsserver", "agent"],
          ["command", 12, "Sicherheitsprotokoll (24 h)", "Anmeldung von Konto k.hartmann um 07:41 von 10.30.0.105", TECH.a, "events-security", "success"],
          ["note", 40, "Kanzlei informiert", "Frau Partner informiert, Netzlaufwerk K: vorsorglich getrennt", TECH.a],
        ],
      },
    ],
  },
};

// --- Zählwerk ----------------------------------------------------------------------------------------

const COUNT_LABELS = {
  rmm_agents: "Agenten", rmm_agent_credentials: "Agent-Anmeldedaten", rmm_agent_reenrollments: "Neuregistrierungen",
  rmm_enrollment_profiles: "Registrierungs-Profile", rmm_alerts: "Alarme", rmm_checks: "Checks", rmm_check_state: "Check-Zustände",
  rmm_check_overrides: "Check-Ausnahmen", rmm_commands: "Befehle", rmm_device_groups: "Gerätegruppen",
  rmm_device_metrics: "Messwerte", rmm_device_metrics_hourly: "Messwerte (Stunde)", rmm_device_metrics_daily: "Messwerte (Tag)",
  rmm_device_patches: "Patches je Gerät", rmm_patch_approvals: "Patch-Freigaben", rmm_patch_holds: "Patch-Sperren",
  rmm_swupdate_state: "Software-Updates je Gerät", rmm_swupdate_approvals: "Software-Update-Freigaben", rmm_swupdate_log: "Software-Update-Verlauf",
  rmm_backup_agents: "Backup-Abfragestand", rmm_backup_jobs: "Sicherungsjobs", rmm_backup_runs: "Sicherungsläufe",
  rmm_av_agents: "Virenschutz-Stand", rmm_av_threats: "Virenschutz-Erkennungen",
  rmm_health_daily: "Gesundheitsscore je Gerät (Tage)", rmm_health_customer_daily: "Gesundheitsscore je Kunde (Tage)",
  rmm_device_events: "Geräte-Ereignisse", rmm_device_hardware: "Hardware-Inventar (Agent 2.9)",
  rmm_automation_rules: "Automatik-Regeln", rmm_automation_runs: "Automatik-Läufe", rmm_automation_events: "Automatik-Ereignisse (Trockenlauf)",
  rmm_device_secrets: "BitLocker/LAPS", rmm_device_software: "Software je Gerät", rmm_device_software_upgrades: "Software-Updates",
  rmm_software_catalog: "Softwarekatalog", rmm_file_transfers: "Dateiübertragungen", rmm_incidents: "Vorfälle",
  rmm_incident_events: "Vorfall-Ereignisse", rmm_jobs: "Jobs", rmm_job_runs: "Job-Läufe", rmm_job_run_targets: "Job-Ziele",
  rmm_scripts: "Skripte", rmm_script_versions: "Skript-Fassungen", rmm_maintenance: "Wartungsfenster",
  rmm_network_scans: "Netzwerk-Scans", rmm_notification_rules: "Alarmregeln", rmm_notification_log: "Benachrichtigungen",
  rmm_policies: "Richtlinien", rmm_policy_rules: "Soll-Vorgaben (Grundschutz)", rmm_reboot_requests: "Neustart-Rückfragen", rmm_remote_sessions: "Fernsitzungen",
  rmm_remote_grants: "Fernsteuerungs-Rechte", rmm_terminal_sessions: "Terminal-Sitzungen", rmm_terminal_input: "Terminal-Eingaben",
  rmm_snmp_targets: "SNMP-Ziele", rmm_snmp_status: "SNMP-Status", rmm_sync_suggestions: "Abgleich-Vorschläge",
  rmm_sync_field_rules: "Abgleich-Feldregeln", m365_tenants: "M365-Tenants", m365_users: "M365-Benutzer",
  m365_subscriptions: "M365-Abonnements", m365_user_licenses: "M365-Lizenzzuordnungen", m365_suggestions: "M365-Vorschläge",
  m365_sync_runs: "M365-Abgleichläufe", doku_reminder_log: "Fristen-Erinnerungen", doku_reminder_overrides: "Fristen-Ausnahmen",
  record_trash: "Papierkorb", customer_offboarding: "Offboarding-Schritte", secret_history: "Passwort-Historie",
  secret_rotation_flags: "Rotations-Hinweise", licenses: "Lizenzen (zusätzlich)", general_devices: "Geräte (Papierkorb und Abgleich)",
  it_users: "Benutzer (für den Papierkorb)",
};

// --- Schreib- bzw. Zähllauf ----------------------------------------------------------------------------
//
// Ein Durchlauf für beides: `db` ist entweder ein pg-Client in einer Transaktion (Schreiblauf) oder
// null (--dry-run). Im Trockenlauf zählt ins() nur und gibt erfundene IDs zurück; Nachschlagen
// liefert für jeden Namen eine ID. So stammen die Zahlen der Vorschau aus demselben Code wie der
// Schreiblauf (Ausnahme: die Zahl der M365-Vorschläge rechnet erst refreshSuggestions()).

function createWriter(db, counts) {
  let fakeId = 1000;
  return {
    dry: !db,
    // skipConflict: ON CONFLICT DO NOTHING — nur für Zeilen, die die App selbst schon angelegt haben
    // kann (doku_reminder_log). Gezählt wird nur, was wirklich eingefügt wurde.
    async ins(table, row, { skipConflict = false } = {}) {
      if (!db) {
        counts[table] = (counts[table] || 0) + 1;
        return { id: ++fakeId, ...row };
      }
      const cols = Object.keys(row);
      const vals = cols.map((c) => row[c]);
      const ph = cols.map((_, i) => `$${i + 1}`);
      const { rows } = await db.query(
        `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${ph.join(", ")})${skipConflict ? " ON CONFLICT DO NOTHING" : ""} RETURNING *`, vals);
      if (rows[0]) counts[table] = (counts[table] || 0) + 1;
      return rows[0] || null;
    },
    async query(sql, params) {
      if (!db) return { rows: [], rowCount: 0 };
      return db.query(sql, params);
    },
    fake() {
      return ++fakeId;
    },
  };
}

const J = (v) => JSON.stringify(v);

// Name → id. Im Trockenlauf bekommt jeder Name beim ersten Zugriff eine erfundene, feste ID.
class DryNames extends Map {
  constructor(w) {
    super();
    this.w = w;
  }
  get(k) {
    if (!super.has(k)) super.set(k, this.w.fake());
    return super.get(k);
  }
}

async function loadNames(w, customerId, sql) {
  if (w.dry) return new DryNames(w);
  const map = new Map();
  for (const r of (await w.query(sql, [customerId])).rows) map.set(r.name, r.id);
  return map;
}

// Agenten eines Demo-Kunden für die Nachzüge (Rechnername → Zeile): nur die, die der Seed selbst angelegt hat
// (isDemoAgent, Befund F4) — ein echter Rechner im Demo-Kunden bekommt aus keinem Nachzug erfundene Daten, auch nicht
// unter dem Namen eines Demo-Rechners.
async function loadDemoAgents(db, c, customerId) {
  const agents = new Map();
  for (const a of (await db.query(`SELECT * FROM rmm_agents WHERE customer_id = $1 ORDER BY id`, [customerId])).rows) {
    if (isDemoAgent(c, a)) agents.set(a.hostname, a);
  }
  return agents;
}

// Die Hauptfunktion: alle RMM-Demo-Daten EINES Kunden. `c` ist der Kunde aus DEMO_CUSTOMERS.
async function seedRmmForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  const sc = SCENARIOS[c.name];
  if (!sc) return counts;
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const inMin = (m) => new Date(now + m * MIN);
  // Geheimnisse wie in der App: AES-256-GCM mit AAD (Tabelle, Spalte, Kunde). Der Trockenlauf
  // braucht keinen Schlüssel und verschlüsselt nichts.
  const seal = (table, field, value) => (w.dry ? "" : encryptField(String(value ?? ""), fieldAad(table, field, customerId)));
  // Späte Module: nur im Schreiblauf nötig bzw. ohne npm-Pakete ladbar (siehe Kopf von seed-demo.js).
  const policies = require("./rmm/policies");
  const deviceGroups = require("./rmm/device-groups");
  const scriptsLib = require("./rmm/scripts");
  const jobSchedule = require("./rmm/job-schedule");
  const commandState = require("./rmm/command-state");
  const maintenanceLib = require("./lib/maintenance");
  const secretHistory = require("./lib/secret-history");

  const devices = await loadNames(w, customerId, `SELECT id, name FROM general_devices WHERE customer_id = $1`);
  const locations = await loadNames(w, customerId, `SELECT id, name FROM locations WHERE customer_id = $1`);
  const deviceLoc = new Map();
  if (!w.dry) {
    for (const r of (await w.query(`SELECT id, location_id, name, os, ip_adresse, mac_adresse FROM general_devices WHERE customer_id = $1`, [customerId])).rows) {
      deviceLoc.set(r.name, r);
    }
  }
  const devInfo = (name) => {
    if (w.dry) {
      const d = c.devices.find((x) => x.name === name) || {};
      return { id: devices.get(name), location_id: locations.get(d.ort), os: d.os || "", ip_adresse: d.ip || "", mac_adresse: d.mac || "" };
    }
    return deviceLoc.get(name) || null;
  };

  // Alarme, deren Regel-Frische vor jeder bestehenden aktiven Regel liegt (lib/alert-notifier.js,
  // dueKind: nur Alarme NACH dem Anlegen einer Regel werden gemeldet). Sonst verschickte eine
  // vorhandene kundenübergreifende Regel beim nächsten Takt Mails zu den Demo-Alarmen.
  let ruleFloor = null;
  if (!w.dry) {
    const r = await w.query(
      `SELECT min(created_at) AS t FROM rmm_notification_rules WHERE enabled AND (customer_id IS NULL OR customer_id = $1)`, [customerId]);
    ruleFloor = r.rows[0] && r.rows[0].t ? new Date(r.rows[0].t).getTime() : null;
  }
  const alertTime = (minAgo) => {
    const t = now - minAgo * MIN;
    return new Date(ruleFloor !== null && t >= ruleFloor ? ruleFloor - MIN : t);
  };

  // --- Registrierungs-Profile -------------------------------------------------------------------
  // Dieselbe Grenze wie der Trigger aus Migration 068 (höchstens 90 Tage ab Ausstellung, nie ohne
  // Ablauf) — schon im Trockenlauf geprüft, damit ein Demo-Wert nicht erst in der Datenbank scheitert.
  const capped = (row) => {
    if (!enrollmentExpiry.withinCap(row.created_at, row.expires_at)) throw new Error(`Demo-Profil „${row.name}“ verletzt die 90-Tage-Grenze der Enrollment-Token`);
    return row;
  };
  const profile = await w.ins("rmm_enrollment_profiles", capped((() => {
    const token = enrollToken();
    return {
      customer_id: customerId, location_id: locations.get(sc.profile.location) || null, name: sc.profile.name,
      token_hash: nodeCrypto.createHash("sha256").update(token).digest("hex"),
      token_enc: seal("rmm_enrollment_profiles", "token_enc", token),
      // Höchstens 90 Tage ab Ausstellung (Migration 068, Trigger): ausgestellt vor 60, gültig noch 25 Tage.
      expires_at: inMin(25 * 24 * 60), max_uses: 25, use_count: sc.profile.uses, last_used_at: at(5 * 24 * 60),
      created_by: TECH.a, created_at: at(60 * 24 * 60), default_role: "", purpose: "Arbeitsplätze und Server", auto_approve: false,
    };
  })()));
  if (sc.revokedProfile) {
    const token = enrollToken();
    await w.ins("rmm_enrollment_profiles", capped({
      customer_id: customerId, location_id: locations.get(sc.revokedProfile.location) || null, name: sc.revokedProfile.name,
      token_hash: nodeCrypto.createHash("sha256").update(token).digest("hex"),
      token_enc: seal("rmm_enrollment_profiles", "token_enc", token),
      enabled: false, revoked_at: at(200 * 24 * 60), use_count: 7, created_by: TECH.c, created_at: at(500 * 24 * 60), auto_approve: true,
      // Ablauf Pflicht (Migration 068): 60 Tage nach der Ausstellung, lange vor dem Widerruf.
      expires_at: at(440 * 24 * 60),
    }));
  }

  // --- Agenten -------------------------------------------------------------------------------------
  const agents = new Map(); // hostname -> row
  const stamps = AGENT_STAMPS[c.name] || {};
  for (const [host, stampMin] of Object.entries(stamps)) {
    const d = devInfo(host);
    if (!d || !d.id) continue;
    const seen = at(stampMin);
    const role = ROLE_OF[host] || (isNotebook(host) ? "windows-notebook" : "windows-workstation");
    const server = isServer(host);
    const a = await w.ins("rmm_agents", {
      customer_id: customerId, location_id: d.location_id || null, profile_id: profile.id, general_device_id: d.id,
      hostname: host, machine_guid: demoGuid(`${c.name}/${host}/mg`), smbios_uuid: demoGuid(`${c.name}/${host}/smbios`).toUpperCase(),
      serial: `DEMO-${nodeCrypto.createHash("md5").update(host).digest("hex").slice(0, 8).toUpperCase()}`,
      credential_hash: randomHash(), agent_version: (sc.outdatedAgents || []).includes(host) ? "2.6.0" : "2.7.0",
      status: "active", enrolled_at: at(60 * 24 * 60 + stampMin), last_seen_at: seen, last_heartbeat_at: seen,
      heartbeat_state: "ok", service_mode: true, os: d.os || (server ? "Windows Server 2022" : "Windows 11 Pro"),
      device_type: server ? "server" : isNotebook(host) ? "notebook" : "desktop", ip_address: d.ip_adresse || "", mac_address: d.mac_adresse || "",
      detected_role: role, onboarded_at: at(60 * 24 * 60), last_patch_scan_at: at(stampMin + 6 * 60),
      last_patch_install_at: at(stampMin + 7 * 24 * 60), patch_pending_reboot: host === "PC-VOGEL",
      mesh_node_id: sc.meshNodes ? `node//demo${demoGuid(host).replace(/-/g, "").slice(0, 20)}` : "",
      mesh_group: sc.meshNodes ? (server ? "unattended" : "consent") : "",
      software_scanned_at: at(stampMin + 60), clock_offset_seconds: host === "PC-BAUER" ? 312 : 0, clock_offset_at: seen,
    });
    agents.set(host, a);
    await w.ins("rmm_agent_credentials", { agent_id: a.id, credential_hash: a.credential_hash, valid_from: at(20 * 24 * 60), reason: "rotation" });
  }
  // Ein älterer, durch Rotation abgelöster Schlüssel an einem Server — die Rotation soll sichtbar sein.
  const firstServer = [...agents.keys()].find(isServer);
  if (firstServer) {
    const a = agents.get(firstServer);
    const cur = w.dry ? { id: w.fake() } : (await w.query(`SELECT id FROM rmm_agent_credentials WHERE agent_id = $1 AND valid_until IS NULL`, [a.id])).rows[0];
    await w.ins("rmm_agent_credentials", { agent_id: a.id, credential_hash: randomHash(), valid_from: at(60 * 24 * 60), valid_until: at(20 * 24 * 60), replaced_by: cur.id, reason: "enroll" });
  }
  for (const x of sc.extraAgents || []) {
    const a = await w.ins("rmm_agents", {
      customer_id: customerId, location_id: x.location ? locations.get(x.location) || null : null, profile_id: profile.id,
      hostname: x.hostname, machine_guid: demoGuid(`${c.name}/${x.hostname}/mg`), smbios_uuid: demoGuid(`${c.name}/${x.hostname}/smbios`).toUpperCase(),
      serial: `DEMO-${x.hostname}`, credential_hash: randomHash(), agent_version: "2.7.0", status: x.status,
      enrolled_at: at(x.stamp + 60), last_seen_at: at(x.stamp), last_heartbeat_at: at(x.stamp), os: "Windows 11 Pro",
      device_type: x.hostname.startsWith("NB-") ? "notebook" : "desktop", detected_role: x.hostname.startsWith("NB-") ? "windows-notebook" : "windows-workstation",
      revoked_at: x.status === "revoked" ? at(x.stamp - 60) : null,
      retired_at: x.retired ? at(x.stamp - 60) : null, retired_by: x.retired ? TECH.b : "",
      approval_pending_at: x.approvalPending ? at(x.stamp) : null, enroll_source_ip: x.approvalPending ? "198.51.100.23" : "",
      pending_match: x.approvalPending ? "neu" : "",
    });
    if (x.status !== "revoked") {
      await w.ins("rmm_agent_credentials", { agent_id: a.id, credential_hash: a.credential_hash, valid_from: at(x.stamp + 60), reason: "enroll" });
    }
  }
  // Inventar-Abgleich: ein Gerät ohne Agent und ein Agent ohne Gerät (RECONCILE oben).
  await seedReconcileRows(w, { c, customerId, locations, profileId: profile.id, at });
  for (const r of sc.reenrollments || []) {
    const a = agents.get(r.host);
    if (!a) continue;
    await w.ins("rmm_agent_reenrollments", {
      agent_id: a.id, customer_id: customerId, location_id: a.location_id, profile_id: profile.id, hostname: r.host,
      machine_guid: demoGuid(`${c.name}/${r.host}/mg-neu`), smbios_uuid: a.smbios_uuid, serial: a.serial, agent_version: "2.7.0",
      os: "Windows 11 Pro", device_type: "desktop", ip_address: a.ip_address, mac_address: a.mac_address,
      credential_hash: randomHash(), status: "pending", source_ip: r.sourceIp, requested_at: at(r.minutesAgo),
    });
  }

  // --- Richtlinien, Gruppen ----------------------------------------------------------------------
  for (const p of sc.policies) {
    const v = policies.validateLayer(p.settings);
    if (v.error) throw new Error(`Demo-Richtlinie ${c.name}/${p.scope}: ${v.error}`);
    const row = { scope: p.scope, settings: J(p.settings), updated_by: TECH.a, updated_at: at(30 * 24 * 60) };
    if (p.scope === "customer") row.customer_id = customerId;
    if (p.scope === "location") { row.location_id = locations.get(p.location); if (!row.location_id) continue; }
    if (p.scope === "device") { row.general_device_id = devices.get(p.device); if (!row.general_device_id) continue; }
    await w.ins("rmm_policies", row);
  }
  for (const g of sc.groups) {
    const err = deviceGroups.validateRules(g.rules);
    if (err) throw new Error(`Demo-Gruppe ${g.name}: ${err}`);
    await w.ins("rmm_device_groups", { customer_id: customerId, name: g.name, rules: J(g.rules), created_by: TECH.a, created_at: at(40 * 24 * 60) });
  }

  // --- Checks, Zustände, Ausnahmen -----------------------------------------------------------------
  const checks = new Map();
  for (const ck of sc.checks) {
    const row = await w.ins("rmm_checks", {
      customer_id: customerId, name: ck.name, type: ck.type, params: J(ck.params), severity: ck.severity,
      failure_threshold: ck.threshold || 3, enabled: true, created_by: TECH.a, created_at: at(50 * 24 * 60),
      scope_role: ck.role || "", ticket_mode: ck.ticketMode || "inherit", ignore_maintenance: ck.ignoreMaintenance === true,
    });
    checks.set(ck.key, row);
  }
  for (const o of sc.overrides) {
    const ck = checks.get(o.check);
    const devId = devices.get(o.device);
    if (!ck || !devId) continue;
    await w.ins("rmm_check_overrides", {
      check_id: ck.id, general_device_id: devId, mode: o.mode, params: J(o.params || {}), failure_threshold: o.failureThreshold || null,
      note: o.note, created_by: TECH.b, created_at: at(10 * 24 * 60),
    });
  }
  // Standard-Checks ohne Kunde (Migration 011) — die vorbereiteten Alarme hängen, wo es passt, an
  // ihnen wie ein echter Alarm. Der Check-Lauf fasst Demo-Kunden nicht an (lib/demo-customers.js),
  // die Alarme bleiben also so stehen, wie sie hier angelegt werden.
  const globalChecks = new Map();
  const checkFor = async (key) => {
    if (!key) return null;
    if (!key.startsWith("@global:")) return checks.get(key) || null;
    const type = key.slice(8);
    if (!globalChecks.has(type)) {
      globalChecks.set(type, w.dry
        ? { id: w.fake(), name: "" }
        : (await w.query(`SELECT id, name FROM rmm_checks WHERE customer_id IS NULL AND enabled AND type = $1 ORDER BY id LIMIT 1`, [type])).rows[0] || null);
    }
    return globalChecks.get(type);
  };

  // --- Alarme ----------------------------------------------------------------------------------
  //
  const alerts = new Map();
  const alertShift = new Map();
  for (const al of sc.alerts) {
    const d = devInfo(al.device);
    if (!d || !d.id) continue;
    const ck = await checkFor(al.check);
    const opened = alertTime(al.openedMin);
    // Musste opened_at vor eine bestehende Alarmregel rücken, rücken Bestätigung, Notiz, Behebung
    // und Protokoll um dasselbe Stück mit — die Reihenfolge bleibt stimmig.
    const shift = opened.getTime() - (now - al.openedMin * MIN);
    const atA = (minAgo) => new Date(now - minAgo * MIN + shift);
    alertShift.set(al.key, shift);
    const row = {
      customer_id: customerId, general_device_id: d.id, device_name: al.device, check_id: ck ? ck.id : null,
      title: ck && ck.name ? ck.name : al.title, detail: al.detail, severity: al.severity, status: al.status, opened_at: opened,
      kind: al.kind || "", location_id: d.location_id || null, assignee: al.assignee || "",
      ticket_label: al.ticketLabel || "",
    };
    if (al.note) Object.assign(row, { note: al.note, note_by: al.ackBy || al.assignee || TECH.a, note_at: atA((al.ackMin || al.openedMin) - 5) });
    if (al.ackMin) Object.assign(row, { acknowledged_at: atA(al.ackMin), acknowledged_by: al.ackBy });
    if (al.status === "suppressed") row.suppressed_until = inMin(al.suppressDays * 24 * 60);
    if (al.status === "resolved") Object.assign(row, { resolved_at: atA(al.resolvedMin), resolved_by: al.resolvedBy || "Check" });
    const a = await w.ins("rmm_alerts", row);
    alerts.set(al.key, a);
    if (ck) {
      await w.ins("rmm_check_state", {
        check_id: ck.id, general_device_id: d.id, consecutive_failures: al.failures || 0, last_value: String(al.value ?? ""),
        last_evaluated_at: at((AGENT_STAMPS[c.name] || {})[al.device] || 0),
      });
    }
  }

  // --- Benachrichtigungen (Regeln AUS: sonst schickte die App bei jedem neuen Demo-Alarm los) ------
  const rules = [];
  for (const r of sc.notificationRules) {
    rules.push(await w.ins("rmm_notification_rules", {
      name: r.name, enabled: false, customer_id: customerId, min_severity: r.minSeverity, channel: r.channel,
      recipients: r.recipients || "",
      target_secret: r.secret ? seal("rmm_notification_rules", "target_secret", J(r.secret)) : "",
      quiet_start: r.quiet ? r.quiet[0] : null, quiet_end: r.quiet ? r.quiet[1] : null, repeat_minutes: r.repeat || 0,
      created_by: TECH.a, created_at: at(60 * 24 * 60), updated_at: at(2 * 60),
    }));
  }
  for (const l of sc.notificationLog) {
    const rule = rules[l.rule];
    const al = alerts.get(l.alert);
    if (!rule || !al) continue;
    await w.ins("rmm_notification_log", { rule_id: rule.id, alert_id: al.id, kind: l.kind, ok: l.ok, detail: l.detail, created_at: new Date(now - l.min * MIN + (alertShift.get(l.alert) || 0)) });
  }

  // --- Messwerte ---------------------------------------------------------------------------------
  for (const [host, m] of Object.entries(sc.metrics)) {
    const a = agents.get(host);
    if (!a) continue;
    const stamp = stamps[host];
    const disks = (drop = 0) => m.disks.map(([drive, freeGb, totalGb]) => ({ drive, freeGb: Math.max(0.5, +(freeGb + drop).toFixed(1)), totalGb }));
    for (let i = 11; i >= 0; i--) {
      const wobble = ((i * 37) % 11) - 5;
      await w.ins("rmm_device_metrics", {
        general_device_id: a.general_device_id, agent_id: a.id, collected_at: at(stamp + i * 5), received_at: at(stamp + i * 5),
        cpu_percent: Math.max(1, m.cpu + wobble), mem_percent: Math.max(5, m.mem + wobble / 2), mem_total_gb: m.memGb,
        disks: J(disks(i * 0.05)), uptime_seconds: 86400 * 6 + (12 - i) * 300, logged_on_user: isServer(host) ? "" : `DEMO\\${host.toLowerCase()}`,
        pending_reboot: m.pendingReboot === true, defender_ok: m.defender !== false, firewall_ok: true, bitlocker: m.bitlocker || "On",
        watch: J({ services: { Spooler: "Running", WinDefend: m.defender === false ? "Stopped" : "Running", wuauserv: "Running" }, processes: {}, probes: {} }),
        disk_health: J([{ model: isServer(host) ? "Demo Enterprise SSD 960GB" : "Demo NVMe SSD 512GB", health: "Healthy", wearPct: 4, tempC: 36 }]),
      });
    }
    // Stundenwerte 7 Tage, Tageswerte 30 Tage (die Diagramme im Gerät)
    const hourBase = Math.floor((now - stamp * MIN) / HOUR) * HOUR;
    for (let h = 1; h <= 7 * 24; h++) {
      const day = (h % 24) >= 8 && (h % 24) <= 18 ? 1 : 0;
      const cpu = Math.min(99, m.cpu + day * 12 + ((h * 13) % 9));
      const mem = Math.min(99, m.mem + day * 6 + ((h * 7) % 5));
      await w.ins("rmm_device_metrics_hourly", {
        general_device_id: a.general_device_id, hour: new Date(hourBase - h * HOUR), cpu_avg: cpu, cpu_max: Math.min(100, cpu + 18),
        mem_avg: mem, mem_max: Math.min(100, mem + 7), disk_c_free_min: +(m.disks[0][1] + h * 0.02).toFixed(1),
        disks_min: J(disks(h * 0.02)), samples: 12,
      });
    }
    const dayBase = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
    for (let dd = 1; dd <= 30; dd++) {
      const free = +(m.disks[0][1] + dd * 0.4).toFixed(1);
      await w.ins("rmm_device_metrics_daily", {
        general_device_id: a.general_device_id, day: isoDay(dayBase - dd * DAY), cpu_avg: m.cpu + 4, cpu_max: Math.min(100, m.cpu + 40),
        mem_avg: m.mem, mem_max: Math.min(100, m.mem + 15), disk_c_free_min: free, disks_min: J(disks(dd * 0.4)), samples: 288,
      });
    }
  }

  // --- Wartungsfenster -------------------------------------------------------------------------
  for (const mw of sc.maintenance) {
    const start = now + mw.startDays * DAY;
    const row = { scope: mw.scope, customer_id: customerId, starts_at: new Date(start), ends_at: new Date(start + mw.hours * HOUR), reason: mw.reason, created_by: TECH.a, created_at: at(Math.max(60, -mw.startDays * 24 * 60 + 24 * 60)) };
    if (mw.scope === "device") { row.general_device_id = devices.get(mw.device); if (!row.general_device_id) continue; }
    if (mw.scope === "location") { row.location_id = locations.get(mw.location); if (!row.location_id) continue; }
    if (mw.startDays > 0) {
      // Nur zukünftige Fenster gehen durch die App-Prüfung (vergangene würde sie als „Ende in der Vergangenheit" ablehnen).
      const v = maintenanceLib.validateWindow({
        scope: mw.scope, customerId, deviceId: row.general_device_id, locationId: row.location_id,
        startsAt: row.starts_at.toISOString(), until: row.ends_at.toISOString(), reason: mw.reason,
      }, new Date(now));
      if (v && v.error) throw new Error(`Demo-Wartungsfenster ${c.name}: ${v.error}`);
    }
    await w.ins("rmm_maintenance", row);
  }
  await seedMaintenanceRows(w, { c, customerId, devices, locations, now });

  // --- Skripte und Jobs ------------------------------------------------------------------------
  const scriptVersions = new Map(); // key -> [versionRows]
  for (const s of sc.scripts) {
    const script = await w.ins("rmm_scripts", {
      customer_id: customerId, name: s.name, description: s.description, language: s.language, category: s.category,
      created_by: TECH.a, created_at: at(70 * 24 * 60),
    });
    const list = [];
    for (let i = 0; i < s.versions.length; i++) {
      const v = scriptsLib.validateVersionInput({ language: s.language, body: s.versions[i].body, parameters: s.versions[i].parameters, timeoutSeconds: 300 });
      if (v.error) throw new Error(`Demo-Skript ${s.name}: ${v.error}`);
      list.push(await w.ins("rmm_script_versions", {
        script_id: script.id, version: i + 1, body: v.body, sha256: v.sha256, parameters: J(v.parameters), timeout_seconds: v.timeoutSeconds,
        note: s.versions[i].note, published_by: TECH.a, published_at: at((70 - i * 30) * 24 * 60),
      }));
    }
    scriptVersions.set(s.key, list);
  }
  const addCommand = async (a, { type, params, status, createdAt, output = "", exitCode = null, source = "manual", scriptVersionId = null, jobRunId = null, by = TECH.a, expiresAt = null }) => {
    const err = commandState.validateParams(type, params);
    if (err) throw new Error(`Demo-Befehl ${type}: ${err}`);
    const final = ["success", "failed", "warning", "expired", "cancelled"].includes(status);
    const delivered = status !== "queued" && status !== "expired";
    return w.ins("rmm_commands", {
      customer_id: customerId, agent_id: a.id, type, params: J(params), status, created_by: by, created_at: createdAt,
      expires_at: expiresAt || new Date(createdAt.getTime() + 60 * MIN), delivered_at: delivered ? new Date(createdAt.getTime() + 20000) : null,
      finished_at: final ? new Date(createdAt.getTime() + (status === "expired" ? 60 * MIN : 90000)) : null,
      exit_code: final && status !== "expired" && status !== "cancelled" ? (exitCode ?? (status === "success" ? 0 : 1)) : null,
      output, source, script_version_id: scriptVersionId, job_run_id: jobRunId,
    });
  };
  for (const j of sc.jobs) {
    const versions = scriptVersions.get(j.script) || [];
    const v = versions[versions.length - 1];
    if (!v) continue;
    const sched = jobSchedule.validateSchedule(j.schedule);
    if (sched.error) throw new Error(`Demo-Job ${j.name}: ${sched.error}`);
    const stepKey = demoGuid(`${c.name}/${j.key}/step`).replace(/-/g, "").slice(0, 12);
    const steps = [{ key: stepKey, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, continueOnError: false, label: commandState.commandDef("RUN_SCRIPT").label }];
    const targetAgents = j.target.hosts.map((h) => agents.get(h)).filter(Boolean);
    const job = await w.ins("rmm_jobs", {
      customer_id: customerId, name: j.name, description: j.description, steps: J(steps), target: J({ agentIds: targetAgents.map((a) => a.id) }),
      schedule: J(sched.schedule), window_minutes: 480, enabled: j.enabled,
      next_run_at: j.enabled && sched.schedule.kind !== "manual" ? jobSchedule.nextRunAt(sched.schedule, new Date(now)) : null,
      last_run_at: j.runs.length ? (j.runs[j.runs.length - 1].startedMin !== undefined ? at(-j.runs[j.runs.length - 1].startedMin) : new Date(now + j.runs[j.runs.length - 1].startedDays * DAY)) : null,
      created_by: j.owner || TECH.a, created_at: at(60 * 24 * 60), updated_by: TECH.a, updated_at: at(10 * 24 * 60),
      owner: j.owner || "", paused_reason: j.pausedReason || "",
    });
    for (const r of j.runs) {
      const started = r.startedMin !== undefined ? at(-r.startedMin) : new Date(now + r.startedDays * DAY);
      const expires = new Date(started.getTime() + 480 * MIN);
      const finals = Object.values(r.targets).every((s) => ["success", "failed", "warning", "expired", "cancelled"].includes(s));
      const run = await w.ins("rmm_job_runs", {
        job_id: job.id, customer_id: customerId, job_name: j.name, steps: J(steps), trigger: r.trigger, started_by: r.trigger === "manual" ? TECH.a : "Zeitplan",
        started_at: started, expires_at: expires, finished_at: finals ? new Date(started.getTime() + 25 * MIN) : null,
      });
      for (const [host, status] of Object.entries(r.targets)) {
        const a = agents.get(host);
        if (!a) continue;
        const cmdStatus = status === "pending" ? "queued" : status;
        const cmd = await addCommand(a, {
          type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, status: cmdStatus, createdAt: started,
          output: status === "success" ? "Bereinigt." : status === "failed" ? "Zugriff verweigert: C:\\Windows\\Temp\\MsiA1B2.tmp" : status === "warning" ? "Einige Richtlinien konnten nicht angewendet werden." : "",
          exitCode: status === "warning" ? 1 : null, source: "job", scriptVersionId: v.id, jobRunId: run.id, expiresAt: expires,
          by: r.trigger === "manual" ? TECH.a : "Zeitplan",
        });
        await w.ins("rmm_job_run_targets", {
          run_id: run.id, agent_id: a.id, hostname: host, step_index: 0, status, command_id: cmd.id,
          detail: status === "failed" ? "Schritt 1 fehlgeschlagen (Exit 1)" : status === "expired" ? "Gerät war im Zeitfenster nicht online" : "",
          updated_at: finals || status !== "pending" ? new Date(started.getTime() + 2 * MIN) : started,
        });
      }
    }
  }
  for (const cm of sc.commands) {
    const a = agents.get(cm.host);
    if (!a) continue;
    await addCommand(a, { type: cm.type, params: cm.params, status: cm.status, createdAt: at(cm.min), output: cm.output, exitCode: cm.exitCode ?? null });
  }

  // --- Patches ---------------------------------------------------------------------------------
  const updateId = (kb) => demoGuid(`update/${kb}`);
  for (const host of sc.patchHosts) {
    const a = agents.get(host);
    if (!a) continue;
    const server = isServer(host);
    for (const p of PATCHES) {
      if (p.server === true && !server) continue;
      if (p.kb === "KB5099101" && server) continue;
      if (p.categories[0] === "Drivers" && server) continue;
      let status = "installed";
      let result = "";
      let attempts = 1;
      if (p.kb === "KB5099210") status = "detected";
      if (p.kb === "KB5099400") status = "detected";
      if (host === "PC-VOGEL" && p.kb === "KB5099101") status = "reboot_required";
      if (host === "SRV-FILE01" && p.kb === "KB5099210") { status = "failed"; result = "0x80070643"; attempts = 2; }
      if (status === "detected") attempts = 0;
      await w.ins("rmm_device_patches", {
        agent_id: a.id, update_id: updateId(p.kb), revision: 200, title: p.title, kb: p.kb, severity: p.severity, categories: p.categories,
        update_type: p.categories[0] === "Drivers" ? 2 : 1, size_mb: p.size, reboot_behavior: p.reboot, released_at: at(p.days * 24 * 60),
        status, first_seen_at: at((p.days - 1) * 24 * 60), last_seen_at: at(stamps[host] + 6 * 60),
        installed_at: status === "installed" || status === "reboot_required" ? at((p.days - 3) * 24 * 60) : null,
        attempts, last_result: result, last_attempt_at: attempts ? at((p.days - 3) * 24 * 60) : null,
      });
    }
  }
  for (const pa of sc.patchApprovals) {
    await w.ins("rmm_patch_approvals", {
      update_id: updateId(pa.kb), customer_id: customerId, decision: pa.decision, defer_until: pa.deferDays ? inMin(pa.deferDays * 24 * 60) : null,
      note: pa.note, decided_by: TECH.a, decided_at: at(8 * 24 * 60),
    });
  }
  for (const h of sc.patchHolds) {
    await w.ins("rmm_patch_holds", { update_id: updateId(h.kb), customer_id: customerId, source: h.source, reason: h.reason, stats: J(h.stats), held_by: "Gesundheits-Tor", held_at: at(3 * 24 * 60) });
  }

  // --- Neustart-Rückfragen ------------------------------------------------------------------------
  for (const rr of sc.rebootRequests) {
    const a = agents.get(rr.host);
    if (!a) continue;
    await w.ins("rmm_reboot_requests", {
      agent_id: a.id, customer_id: customerId, reason: rr.reason, requested_by: "Patch-Engine", deadline_at: inMin(rr.deadlineHours * 60),
      defer_minutes: 60, next_prompt_at: rr.status === "prompting" ? inMin(45) : at(rr.finishedMin || 0), status: rr.status, prompts: rr.prompts,
      last_answer: rr.lastAnswer, created_at: at(rr.createdMin), finished_at: rr.finishedMin ? at(rr.finishedMin) : null,
    });
  }

  // --- Fernsitzungen, Terminal, Dateien ------------------------------------------------------------
  for (const rs of sc.remoteSessions) {
    const a = agents.get(rs.host);
    if (!a) continue;
    const meshUser = `user//t-${nodeCrypto.createHash("sha256").update(rs.by).digest("hex").slice(0, 12)}`;
    const s = await w.ins("rmm_remote_sessions", {
      agent_id: a.id, customer_id: customerId, opened_by: rs.by, mode: rs.mode, consent: rs.consent, opened_at: at(rs.openedMin),
      mesh_user: meshUser, closed_at: at(rs.openedMin - rs.minutes),
    });
    // Recht zeitlich begrenzt, längst abgelaufen und von MeshCentral bestätigt — der Aufräumlauf
    // (runMeshCleanup) hat damit nichts mehr zu tun.
    await w.ins("rmm_remote_grants", {
      session_id: s.id, agent_id: a.id, mesh_user: meshUser, node_id: a.mesh_node_id || `node//demo-${rs.host.toLowerCase()}`,
      mode: rs.mode, granted_by: rs.by, granted_at: at(rs.openedMin), expires_at: at(rs.openedMin - 60),
      revoked_at: at(rs.openedMin - rs.minutes), revoked_by: rs.by, revoke_reason: "abgelaufen", mesh_synced: true,
    });
  }
  for (const ts of sc.terminalSessions) {
    const a = agents.get(ts.host);
    if (!a) continue;
    const s = await w.ins("rmm_terminal_sessions", {
      id: w.dry ? undefined : nodeCrypto.randomUUID(), agent_id: a.id, customer_id: customerId, shell: ts.shell, opened_by: ts.by,
      opened_at: at(ts.openedMin), closed_at: at(ts.openedMin - ts.minutes), close_reason: "vom Techniker beendet",
    });
    let i = 0;
    for (const line of ts.input) {
      await w.ins("rmm_terminal_input", { session_id: s.id, at: at(ts.openedMin - 1 - i++), text: line });
    }
  }
  for (const ft of sc.fileTransfers) {
    const a = agents.get(ft.host);
    if (!a) continue;
    await w.ins("rmm_file_transfers", {
      agent_id: a.id, customer_id: customerId, direction: ft.direction, path: ft.path, file_name: ft.path.split("\\").pop(),
      size: ft.size || 0, received: ft.status === "done" ? ft.size || 0 : 0, status: ft.status, detail: ft.detail || "",
      created_by: TECH.a, created_at: at(ft.min), expires_at: inMin(24 * 60),
    });
  }

  // --- BitLocker/LAPS -----------------------------------------------------------------------------
  for (const s of sc.secrets) {
    const a = agents.get(s.host);
    if (!a) continue;
    await w.ins("rmm_device_secrets", {
      agent_id: a.id, customer_id: customerId, kind: s.kind, label: s.label, key_id: s.keyId || "",
      secret_enc: seal("rmm_device_secrets", "secret_enc", s.value),
      state: "current", created_at: at(20 * 24 * 60), confirmed_at: at(20 * 24 * 60 - 5),
    });
  }

  // --- Software ----------------------------------------------------------------------------------
  const nameKey = w.dry ? () => "" : require("./rmm/software-inventory").nameKey;
  for (const [host, list] of Object.entries(sc.software)) {
    const a = agents.get(host);
    if (!a) continue;
    for (const [name, version, publisher] of list) {
      await w.ins("rmm_device_software", { agent_id: a.id, name, version, publisher, install_date: isoDay(now - 90 * DAY).replace(/-/g, ""), arch: "x64", name_key: nameKey(name), seen_at: at(stamps[host] + 60) });
    }
  }
  for (const [host, list] of Object.entries(sc.upgrades)) {
    const a = agents.get(host);
    if (!a) continue;
    for (const [pkg, name, version, available] of list) {
      await w.ins("rmm_device_software_upgrades", { agent_id: a.id, package_id: pkg, name, version, available, seen_at: at(stamps[host] + 60) });
    }
  }
  for (const s of sc.catalog) {
    await w.ins("rmm_software_catalog", { customer_id: customerId, name: s.name, winget_id: s.winget, version: s.version, description: s.description, created_by: TECH.a, created_at: at(30 * 24 * 60) });
  }
  await seedSwUpdateRows(w, { c, customerId, agents, at, alertTime });
  await seedBackupRows(w, { c, customerId, agents, at, alertTime });
  await seedAvRows(w, { c, customerId, agents, at, alertTime });
  await seedHealthRows(w, { c, customerId, agents, at, alertTime, now });
  await seedGrundschutzRows(w, { c, customerId, agents, at, now });
  await seedTimelineRows(w, { c, customerId, agents, now });
  await seedAutomationRows(w, { c, customerId, agents, at });
  await seedSignaturRows(w, { c, customerId, agents, at });
  await seedHardwareRows(w, { c, agents, now });

  // --- Netzwerk-Scan, SNMP -----------------------------------------------------------------------
  if (sc.networkScan) {
    const ns = sc.networkScan;
    const a = agents.get(ns.host);
    if (a) {
      const known = ns.known.map((n) => devInfo(n)).filter((d) => d && d.ip_adresse);
      const list = [
        ...known.map((d, i) => ({ ip: d.ip_adresse, mac: d.mac_adresse, name: [...devices.keys()].find((k) => devices.get(k) === d.id) || "", ping: true, rttMs: 1 + (i % 4), snmpName: "", snmpDescr: "" })),
        ...ns.unknown.map((u) => ({ ip: u.ip, mac: u.mac, name: u.name, ping: true, rttMs: 3, snmpName: "", snmpDescr: "" })),
      ];
      await w.ins("rmm_network_scans", { customer_id: customerId, location_id: locations.get(ns.location) || null, agent_id: a.id, network: ns.network, devices: J(list), created_by: TECH.a, created_at: at(ns.min) });
    }
  }
  for (const s of sc.snmp) {
    const d = devInfo(s.device);
    const poller = agents.get(s.poller);
    if (!d || !d.id || !poller) continue;
    const t = await w.ins("rmm_snmp_targets", {
      customer_id: customerId, general_device_id: d.id, poller_agent_id: poller.id, host: d.ip_adresse, profile: s.profile,
      community_enc: seal("rmm_snmp_targets", "community_enc", s.community), created_by: TECH.a, created_at: at(30 * 24 * 60),
    });
    await w.ins("rmm_snmp_status", { target_id: t.id, collected_at: at(stamps[s.poller] || 0), ok: s.ok, error: s.error || "", data: J(s.data) });
  }

  // --- Abgleich-Vorschläge -----------------------------------------------------------------------
  for (const sg of sc.syncSuggestions) {
    const d = devInfo(sg.device);
    if (!d || !d.id) continue;
    await w.ins("rmm_sync_suggestions", {
      customer_id: customerId, location_id: d.location_id || null, general_device_id: d.id, agent_id: agents.get(sg.device) ? agents.get(sg.device).id : null,
      field_name: sg.field, documented_value: sg.documented, detected_value: sg.detected, kind: sg.kind, detected_at: at(20 * 60),
    });
  }
  for (const r of sc.syncFieldRules) {
    await w.ins("rmm_sync_field_rules", { customer_id: customerId, field_name: r.field, created_by: TECH.a, created_at: at(40 * 24 * 60) });
  }

  // --- Vorfälle ----------------------------------------------------------------------------------
  for (const inc of sc.incidents || []) {
    const d = devInfo(inc.device);
    const a = agents.get(inc.device);
    if (!d || !d.id) continue;
    const opened = at(inc.openedMin);
    const row = await w.ins("rmm_incidents", {
      customer_id: customerId, general_device_id: d.id, agent_id: a ? a.id : null, device_name: inc.device, kind: inc.kind, status: inc.status,
      summary: inc.summary, isolation: inc.isolation, isolated_at: new Date(opened.getTime() + 4 * MIN),
      released_at: inc.isolation === "released" ? new Date(opened.getTime() + 240 * MIN) : null,
      automation_paused: inc.status === "open", alert_id: alerts.get(inc.alert) ? alerts.get(inc.alert).id : null,
      ticket_label: "", opened_by: TECH.a, opened_at: opened,
      closed_by: inc.status === "closed" ? TECH.a : "", closed_at: inc.closedMin ? at(inc.closedMin) : null, close_note: inc.closeNote || "",
    });
    // Die Befehle eines Vorfalls sind Bibliotheksskripte mit fester Serveradresse; als Demo reicht
    // die Zeitleiste (command_id bleibt leer, Status steht im Ereignis selbst).
    for (const [kind, offset, title, detail, actor, cmdRole, status] of inc.events) {
      await w.ins("rmm_incident_events", {
        incident_id: row.id, at: new Date(opened.getTime() + offset * MIN), kind, role: cmdRole || "", title, detail, command_id: null,
        status: status || "", finished_at: kind === "command" ? new Date(opened.getTime() + (offset + 1) * MIN) : null, actor,
      });
    }
  }

  // --- Microsoft 365 (über den App-Pfad) ---------------------------------------------------------------
  if (sc.m365) {
    const m = sc.m365;
    const tenantId = demoGuid(`${c.name}/tenant`);
    const tenant = await w.ins("m365_tenants", {
      customer_id: customerId, tenant_id: tenantId, display_name: m.tenantName, primary_domain: m.domain, demo: true, connected: true,
      mfa_source: "ok", sign_in_available: true, entra_p1: true, last_sync_at: at(35), last_status: "ok", created_at: at(40 * 24 * 60), updated_at: at(35),
    });
    const skuGuid = (sku) => demoGuid(`sku/${sku}`);
    const snap = {
      users: m.users.map((u) => ({
        objectId: demoGuid(`${c.name}/user/${u.mail}`), upn: u.mail, displayName: u.name, mail: u.mail, accountEnabled: !u.disabled,
        userType: "Member", jobTitle: u.job || "", department: "", onPremSynced: true, lastSignInAt: u.disabled ? at(40 * 24 * 60).toISOString() : at(2 * 60).toISOString(),
        mfaState: { r: "registered", n: "not_registered", u: "unknown" }[u.mfa], mfaMethods: u.mfa === "r" ? ["microsoftAuthenticatorPush"] : [],
        isAdmin: Boolean(u.admin), adminRoles: u.admin || [], skuIds: u.skus.map(skuGuid),
      })),
      subscriptions: m.subscriptions.map((s) => ({
        skuId: skuGuid(s.sku), skuPartNumber: s.sku, friendlyName: s.friendly, enabledUnits: s.enabled, consumedUnits: s.consumed,
        capabilityStatus: "Enabled", nextLifecycleAt: inMin(120 * 24 * 60).toISOString(),
      })),
    };
    if (w.dry) {
      counts.m365_users = (counts.m365_users || 0) + snap.users.length;
      counts.m365_subscriptions = (counts.m365_subscriptions || 0) + snap.subscriptions.length;
      counts.m365_user_licenses = (counts.m365_user_licenses || 0) + snap.users.reduce((n, u) => n + u.skuIds.length, 0);
    } else {
      const m365Sync = require("./lib/m365-sync");
      const res = await m365Sync.applySnapshot(db, { tenantRowId: tenant.id, customerId, snap });
      const created = await m365Sync.refreshSuggestions(db, { tenantRowId: tenant.id, customerId });
      counts.m365_users = (counts.m365_users || 0) + res.users;
      counts.m365_subscriptions = (counts.m365_subscriptions || 0) + res.subscriptions;
      counts.m365_user_licenses = (counts.m365_user_licenses || 0) + snap.users.reduce((n, u) => n + u.skuIds.length, 0);
      counts.m365_suggestions = (counts.m365_suggestions || 0) + created;
      snap.suggestions = created;
    }
    await w.ins("m365_sync_runs", {
      tenant_row_id: tenant.id, customer_id: customerId, tenant_id: tenantId, trigger: "manuell", started_by: TECH.a,
      started_at: at(36), finished_at: at(35), status: "ok", users_count: snap.users.length, subscriptions_count: snap.subscriptions.length,
      suggestions_created: snap.suggestions || 0, warnings: J([]),
    });
    await w.ins("m365_sync_runs", {
      tenant_row_id: tenant.id, customer_id: customerId, tenant_id: tenantId, trigger: "manuell", started_by: TECH.a,
      started_at: at(24 * 60 + 36), finished_at: at(24 * 60 + 35), status: "warnung", users_count: snap.users.length,
      subscriptions_count: snap.subscriptions.length, suggestions_created: 0, warnings: J(["Anmeldeprotokolle nur 7 Tage verfügbar (ohne Entra ID P1 im Test-Tenant)"]),
    });
  }

  // --- Fristen-Erinnerungen ------------------------------------------------------------------------
  const rem = sc.reminders || {};
  const licenseByName = await loadNames(w, customerId, `SELECT id, produkt AS name FROM licenses WHERE customer_id = $1`);
  const licenseDates = new Map();
  for (const l of c.licenses) licenseDates.set(l.produkt, l.ablaufdatum);
  const logLicenses = [...(rem.logLicenses || [])];
  if (rem.extraLicense) {
    const x = rem.extraLicense;
    const date = isoDay(now + x.daysLeft * DAY);
    const l = await w.ins("licenses", {
      customer_id: customerId, produkt: x.produkt, lizenz: x.lizenz, ablaufdatum: date, sonstiges: x.sonstiges,
      installiert_auf: x.installiert_auf, created_by: ACTOR,
    });
    licenseByName.set(x.produkt, l.id);
    licenseDates.set(x.produkt, date);
    logLicenses.push(x.produkt);
  }
  for (const produkt of logLicenses) {
    const id = licenseByName.get(produkt);
    const date = licenseDates.get(produkt);
    if (!id || !date) continue;
    const due = Date.parse(`${date}T00:00:00Z`);
    const daysLeft = Math.floor((due - now) / DAY);
    // Genau die Stufen, die an diesem Tag schon fällig waren — dieselbe Buchführung wie der Mailjob,
    // der sie danach nicht noch einmal verschickt.
    for (const stage of [60, 30, 7]) {
      if (daysLeft > stage) continue;
      await w.ins("doku_reminder_log", { kind: "license", record_id: id, field_key: "ablaufdatum", stage_days: stage, due_date: date, sent_at: new Date(due - stage * DAY + 7 * HOUR) }, { skipConflict: true });
    }
  }
  if (rem.overrideLicense) {
    const id = licenseByName.get(rem.overrideLicense.produkt);
    if (id) {
      await w.ins("doku_reminder_overrides", { kind: "license", record_id: id, field_key: "ablaufdatum", stages_json: J(rem.overrideLicense.stages), updated_by: TECH.a, updated_at: at(15 * 24 * 60) });
    }
  }

  // --- Passwort-Historie und „rotieren empfohlen" ---------------------------------------------------
  const lookupSecretRecord = async (table, match) => {
    if (w.dry) return w.fake();
    const q = {
      access_credentials: `SELECT id FROM access_credentials WHERE customer_id = $1 AND anwendung = $2`,
      wlans: `SELECT w.id FROM wlans w JOIN locations l ON l.id = w.location_id WHERE l.customer_id = $1 AND w.ssid = $2`,
      it_users: `SELECT id FROM it_users WHERE customer_id = $1 AND benutzer = $2`,
      network_overview: `SELECT n.location_id AS id FROM network_overview n JOIN locations l ON l.id = n.location_id WHERE l.customer_id = $1 AND l.name = $2`,
    }[table];
    const r = await w.query(`${q} LIMIT 1`, [customerId, match]);
    return r.rows[0] ? r.rows[0].id : null;
  };
  for (const h of sc.secretHistory || []) {
    if (!secretHistory.TARGETS[h.table] || !secretHistory.TARGETS[h.table].fields.includes(h.field)) throw new Error(`Demo-Historie: ${h.table}.${h.field} hat keine Historie`);
    const id = await lookupSecretRecord(h.table, h.match);
    if (!id) continue;
    for (const [value, daysAgo, by] of h.versions) {
      await w.ins("secret_history", {
        customer_id: customerId, table_name: h.table, record_id: id, field: h.field,
        value_enc: seal(h.table, h.field, value), replaced_at: at(daysAgo * 24 * 60), replaced_by: by,
      });
    }
  }
  for (const f of sc.rotationFlags || []) {
    const id = await lookupSecretRecord(f.table, f.match);
    if (!id) continue;
    await w.ins("secret_rotation_flags", {
      table_name: f.table, record_id: id, field: f.field, customer_id: customerId, reason: f.reason, flagged_by: TECH.a, flagged_at: at(2 * 24 * 60),
      cleared_at: f.cleared ? at(24 * 60) : null, cleared_by: f.cleared ? `${TECH.b} (abgehakt)` : "",
    });
  }

  // --- Offboarding ---------------------------------------------------------------------------------
  for (const s of sc.offboarding || []) {
    await w.ins("customer_offboarding", { customer_id: customerId, step: s.step, done_at: at(s.daysAgo * 24 * 60), done_by: s.by, note: s.note });
  }

  // --- Papierkorb (App-Pfad trash.moveToTrash) -------------------------------------------------
  for (const t of sc.trash || []) {
    const base = { customer_id: customerId, created_by: ACTOR };
    let row;
    if (t.table === "general_devices") {
      row = await w.ins("general_devices", { ...base, ...t.row, passwort: seal("general_devices", "passwort", ""), location_id: locations.get("Zentrale Ulm") || null });
    } else if (t.table === "it_users") {
      row = await w.ins("it_users", { ...base, ...t.row, passwort: seal("it_users", "passwort", t.row.passwort) });
    } else {
      continue;
    }
    counts.record_trash = (counts.record_trash || 0) + 1;
    if (!w.dry) {
      const trash = require("./trash");
      await trash.moveToTrash(db, { table: t.table, id: row.id, customerId, actor: TECH.b });
    }
  }

  return counts;
}

// Nachzug für Demo-Kunden, die ihre RMM-Daten schon VOR den Software-Updates bekommen haben (die
// RMM-Marke steht, seedRmmForCustomer läuft für sie nie wieder). Idempotent über das, was da ist:
// hat schon ein Agent des Kunden eine Zeile in rmm_swupdate_state, passiert nichts. Die Richtlinie
// bekommt nur Schlüssel, die sie noch nicht hat (wer am Demo-Kunden etwas eingestellt hat, behält
// es). Aufrufer: seed-demo.js runSwUpdates (Transaktion und Marke dort).
async function seedSwUpdatesForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!SW_UPDATES[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const have = await db.query(`SELECT 1 FROM rmm_swupdate_state WHERE agent_id = ANY($1::int[]) LIMIT 1`, [[...agents.values()].map((a) => a.id)]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  const r = await db.query(`SELECT min(created_at) AS t FROM rmm_notification_rules WHERE enabled AND (customer_id IS NULL OR customer_id = $1)`, [customerId]);
  const floor = r.rows[0] && r.rows[0].t ? new Date(r.rows[0].t).getTime() : null;
  const alertTime = (minAgo) => { const t = now - minAgo * MIN; return new Date(floor !== null && t >= floor ? floor - MIN : t); };
  // Richtlinie: fehlende Schlüssel ergänzen bzw. die Ebene anlegen.
  const merge = async (where, params, settings, insert) => {
    const cur = (await db.query(`SELECT id, settings FROM rmm_policies WHERE ${where}`, params)).rows[0];
    if (!cur) {
      await w.ins("rmm_policies", { ...insert, settings: J(settings), updated_by: TECH.a, updated_at: at(3 * 24 * 60) });
      return;
    }
    const add = Object.fromEntries(Object.entries(settings).filter(([k]) => !Object.prototype.hasOwnProperty.call(cur.settings || {}, k)));
    if (Object.keys(add).length) await db.query(`UPDATE rmm_policies SET settings = settings || $2::jsonb WHERE id = $1`, [cur.id, J(add)]);
  };
  await merge(`scope = 'customer' AND customer_id = $1`, [customerId], SW_POLICY.customer, { scope: "customer", customer_id: customerId });
  for (const [host, settings] of Object.entries(SW_POLICY.devices)) {
    const a = agents.get(host);
    if (!a || !a.general_device_id) continue;
    await merge(`scope = 'device' AND general_device_id = $1`, [a.general_device_id], settings, { scope: "device", general_device_id: a.general_device_id });
  }
  await seedSwUpdateRows(w, { c, customerId, agents, at, alertTime });
  return { counts };
}

// Nachzug für Demo-Kunden, deren RMM-Daten schon vor der Backup-Überwachung standen. Idempotent
// über das, was da ist: hat schon ein Agent des Kunden einen Abfragestand oder Sicherungsjob,
// passiert nichts. Aufrufer: seed-demo.js runBackups (Transaktion und Marke dort).
async function seedBackupsForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!BACKUPS[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const ids = [...agents.values()].map((a) => a.id);
  const have = await db.query(
    `SELECT 1 FROM rmm_backup_jobs WHERE agent_id = ANY($1::int[]) UNION ALL SELECT 1 FROM rmm_backup_agents WHERE agent_id = ANY($1::int[]) LIMIT 1`, [ids]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  const r = await db.query(`SELECT min(created_at) AS t FROM rmm_notification_rules WHERE enabled AND (customer_id IS NULL OR customer_id = $1)`, [customerId]);
  const floor = r.rows[0] && r.rows[0].t ? new Date(r.rows[0].t).getTime() : null;
  const alertTime = (minAgo) => { const t = now - minAgo * MIN; return new Date(floor !== null && t >= floor ? floor - MIN : t); };
  await seedBackupRows(w, { c, customerId, agents, at, alertTime });
  return { counts };
}

// Nachzug für Demo-Kunden, deren RMM-Daten schon vor der Virenschutz-Überwachung standen.
// Idempotent über das, was da ist: hat schon ein Agent des Kunden einen Virenschutz-Stand, passiert
// nichts. Aufrufer: seed-demo.js runAv (Transaktion und Marke dort).
async function seedAvForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!AV[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const ids = [...agents.values()].map((a) => a.id);
  const have = await db.query(
    `SELECT 1 FROM rmm_av_agents WHERE agent_id = ANY($1::int[]) UNION ALL SELECT 1 FROM rmm_av_threats WHERE agent_id = ANY($1::int[]) LIMIT 1`, [ids]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  const r = await db.query(`SELECT min(created_at) AS t FROM rmm_notification_rules WHERE enabled AND (customer_id IS NULL OR customer_id = $1)`, [customerId]);
  const floor = r.rows[0] && r.rows[0].t ? new Date(r.rows[0].t).getTime() : null;
  const alertTime = (minAgo) => { const t = now - minAgo * MIN; return new Date(floor !== null && t >= floor ? floor - MIN : t); };
  await seedAvRows(w, { c, customerId, agents, at, alertTime });
  return { counts };
}

// Berichtsverlauf des Vormonats (P10 monatsbericht): damit der Kundenbericht im Service Desk für den
// Vormonat in jedem Abschnitt Werte zeigt — Datensicherungsläufe, eine beseitigte Bedrohung,
// installierte Updates und zwei Alarme (einer davon am Monatsende noch offen) —, egal an welchem Tag
// der Demo-Seed läuft (die übrigen Demo-Daten liegen relativ zum Lauf und reichen nicht in den
// Vormonat). Je Bereich idempotent über „im Vormonat schon etwas da?“; nur INSERT, nur Tabellen, die
// der Seed ohnehin füllt, und nur an Agenten/Jobs, die der Seed dem Demo-Kunden angelegt hat.
// Aufrufer: seed-demo.js runReportHistory (Kunde aus dem Seed, nie ein echter). Mit `customer` (der Kunde aus
// DEMO_CUSTOMERS) nur die Demo-Agenten (isDemoAgent, Befund F4) — sonst bekäme der überwachte Sicherungsjob eines echten
// Rechners im Demo-Kunden erfundene Läufe.
async function seedReportHistoryForCustomer(db, customerId, { now = Date.now(), customer = null } = {}) {
  const R = require("./lib/rmm-monthly-report");
  const bounds = R.berlinMonthBounds(R.previousMonthKey(now));
  const start = bounds.start.getTime();
  const end = bounds.end.getTime();
  const counts = {};
  const w = createWriter(db, counts);
  const inMonth = (dayOfMonth, hourUtc = 0) => new Date(start + (dayOfMonth - 1) * DAY + hourUtc * HOUR);
  const days = Math.round((end - start) / DAY);
  const agents = (await db.query(`SELECT id, hostname, general_device_id, machine_guid FROM rmm_agents WHERE customer_id = $1 AND status <> 'revoked' ORDER BY id`, [customerId])).rows
    .filter((a) => !customer || isDemoAgent(customer, a));
  if (!agents.length) return { counts, skipped: "keine Agenten" };
  const ids = agents.map((a) => a.id);

  // Datensicherung: je überwachtem Job ein Lauf pro Nacht; im ersten Job eine Warnung (Tag 9) und
  // ein Fehler (Tag 17), alle übrigen erfolgreich.
  const jobs = (await db.query(`SELECT id FROM rmm_backup_jobs WHERE agent_id = ANY($1::int[]) AND monitored ORDER BY id`, [ids])).rows;
  for (const [ji, job] of jobs.entries()) {
    const have = (await db.query(`SELECT 1 FROM rmm_backup_runs WHERE job_id = $1 AND started_at >= $2 AND started_at < $3 LIMIT 1`, [job.id, new Date(start), new Date(end)])).rows.length;
    if (have) continue;
    for (let d = 1; d <= days; d += 1) {
      const result = ji === 0 && d === 9 ? "warning" : ji === 0 && d === 17 ? "failed" : "success";
      await w.ins("rmm_backup_runs", {
        job_id: job.id, started_at: inMonth(d, 0), ended_at: new Date(inMonth(d, 0).getTime() + 40 * MIN), result, duration_seconds: 40 * 60,
        size_bytes: result === "failed" ? null : 20 * 1024 ** 3 + d * 1024 ** 2,
        message: result === "warning" ? "Einzelne Dateien übersprungen (gesperrt)" : result === "failed" ? "Zielspeicher nicht erreichbar" : "",
      });
    }
  }

  // Virenschutz: eine im Monat erkannte und beseitigte Bedrohung am ersten Gerät mit Virenschutz-Stand.
  const av = (await db.query(`SELECT a.id, a.hostname FROM rmm_av_agents x JOIN rmm_agents a ON a.id = x.agent_id WHERE a.id = ANY($1::int[]) ORDER BY a.id LIMIT 1`, [ids])).rows[0];
  if (av) {
    const have = (await db.query(`SELECT 1 FROM rmm_av_threats WHERE agent_id = ANY($1::int[]) AND detected_at >= $2 AND detected_at < $3 LIMIT 1`, [ids, new Date(start), new Date(end)])).rows.length;
    if (!have) {
      await w.ins("rmm_av_threats", {
        agent_id: av.id, detection_key: demoGuid(`av:report-history:${av.hostname}`), threat_id: 2147735503, name: "Trojan:Win32/Wacatac.B!ml", severity: "Severe",
        path: "C:\Users\Public\Downloads\rechnung.exe", status: "removed", detected_at: inMonth(12, 9), remediated_at: inMonth(12, 9),
        first_seen_at: inMonth(12, 9), last_seen_at: inMonth(12, 10), alerted: true,
      });
    }
  }

  // Updates: im Vormonat installierte Patches (drei neue Zeilen am ersten Gerät, wenn dort im Vormonat
  // noch nichts installiert wurde) — nur INSERT, wie der übrige Seed.
  const haveInstalled = (await db.query(`SELECT 1 FROM rmm_device_patches WHERE agent_id = ANY($1::int[]) AND installed_at >= $2 AND installed_at < $3 LIMIT 1`, [ids, new Date(start), new Date(end)])).rows.length;
  if (!haveInstalled) {
    const monthly = [
      ["KB5099901", "2026-09 Kumulatives Update für Windows 11", "Critical", 2],
      ["KB5099902", "2026-09 Sicherheitsupdate .NET Framework", "Important", 5],
      ["KB5099903", "Windows-Tool zum Entfernen schädlicher Software", "Moderate", 9],
    ];
    for (const [kb, title, severity, day] of monthly) {
      await w.ins("rmm_device_patches", {
        agent_id: agents[0].id, update_id: demoGuid(`update/${kb}`), revision: 200, title, kb, severity, categories: ["Security Updates"], update_type: 1,
        size_mb: 120, reboot_behavior: 0, released_at: inMonth(day - 1 > 0 ? day - 1 : 1, 0), status: "installed", first_seen_at: inMonth(day, 1), last_seen_at: inMonth(day, 3),
        installed_at: inMonth(day, 3), attempts: 1, last_result: "", last_attempt_at: inMonth(day, 3),
      });
    }
  }

  // Alarme: einer im Monat geöffnet und behoben, einer im Monat geöffnet und erst im Folgemonat
  // behoben (am Monatsende noch offen). Beide längst gelöst, stören also die offene Alarmliste nicht.
  const haveAlert = (await db.query(`SELECT 1 FROM rmm_alerts WHERE customer_id = $1 AND opened_at >= $2 AND opened_at < $3 LIMIT 1`, [customerId, new Date(start), new Date(end)])).rows.length;
  if (!haveAlert) {
    const a = agents[0];
    await w.ins("rmm_alerts", {
      customer_id: customerId, general_device_id: a.general_device_id, device_name: a.hostname, check_id: null, title: "Laufwerk C: fast voll (unter 10 % frei)",
      detail: "Frei: 8 % von 237 GB. Alte Profile und Updates bereinigt.", severity: "warning", status: "resolved",
      opened_at: inMonth(6, 7), resolved_at: inMonth(8, 12), resolved_by: TECH.a,
    });
    await w.ins("rmm_alerts", {
      customer_id: customerId, general_device_id: a.general_device_id, device_name: a.hostname, check_id: null, title: "Windows Update seit 14 Tagen ausstehend",
      detail: "Ein kritisches Update wartet auf einen Neustart.", severity: "error", status: "resolved",
      opened_at: inMonth(24, 6), resolved_at: new Date(end + 2 * DAY), resolved_by: TECH.b,
    });
  }
  return { counts };
}

// Schreibt die Wartung-Delta-Demo EINES Kunden (Erst-Seed und Nachzug seedMaintenanceForCustomer): Serienzeile,
// ihre Termine (Verlauf der letzten Wochen mit Ereignis-Marken, die nächsten sieben Tage) und laufende
// Ad-hoc-Fenster. Fehlt ein Standort oder Gerät, wird der Eintrag übersprungen.
async function seedMaintenanceRows(w, { c, customerId, devices, locations, now }) {
  const sc = MAINTENANCE_DELTA[c.name];
  if (!sc) return;
  const series = require("./lib/maintenance-series");
  const when = (ms) => new Date(ms);
  for (const [i, s] of sc.series.entries()) {
    const locationId = s.scope === "location" ? locations.get(s.location) : null;
    if (s.scope === "location" && !locationId) continue;
    const seriesId = demoGuid(`maintenance-series/${c.name}/${i}`);
    const validFrom = now - 28 * DAY;
    const base = { scope: s.scope, customer_id: customerId, location_id: locationId, reason: s.reason, created_by: TECH.a, prefer_patching: Boolean(s.preferPatching), series_id: seriesId };
    await w.ins("rmm_maintenance", {
      ...base, starts_at: when(validFrom), ends_at: when(validFrom + s.recurrence.duration_min * MIN), created_at: when(validFrom), recurrence: J(s.recurrence),
    }, { skipConflict: true });
    const terms = series.nextOccurrences(s.recurrence, when(now - (s.pastWeeks || 0) * 7 * DAY), when(now + series.HORIZON_DAYS * DAY), { notBefore: when(validFrom) });
    for (const o of terms) {
      await w.ins("rmm_maintenance", {
        ...base, starts_at: o.startsAt, ends_at: o.endsAt, created_at: when(validFrom),
        started_event_at: o.startsAt.getTime() <= now ? o.startsAt : null, ended_event_at: o.endsAt.getTime() <= now ? o.endsAt : null,
      }, { skipConflict: true });
    }
  }
  for (const a of sc.adhoc || []) {
    const deviceId = devices.get(a.device);
    if (!deviceId) continue;
    const start = now + a.startMin * MIN;
    await w.ins("rmm_maintenance", {
      scope: "device", customer_id: customerId, general_device_id: deviceId, starts_at: when(start), ends_at: when(start + a.hours * HOUR),
      reason: a.reason, created_by: TECH.b, created_at: when(start), started_event_at: when(start),
    });
  }
}

// Nachzug Wartung-Delta (Paket G1) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über das, was da
// ist: gibt es die Demo-Serie schon, passiert nichts.
async function seedMaintenanceForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  const sc = MAINTENANCE_DELTA[c.name];
  if (!sc) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const have = await db.query("SELECT 1 FROM rmm_maintenance WHERE customer_id = $1 AND series_id = ANY($2::uuid[]) LIMIT 1",
    [customerId, sc.series.map((_, i) => demoGuid(`maintenance-series/${c.name}/${i}`))]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  const devices = await loadNames(w, customerId, "SELECT id, name FROM general_devices WHERE customer_id = $1");
  const locations = await loadNames(w, customerId, "SELECT id, name FROM locations WHERE customer_id = $1");
  await seedMaintenanceRows(w, { c, customerId, devices, locations, now });
  return { counts };
}

// Nachzug Gesundheitsscore (Paket D1) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über
// das, was da ist: gibt es schon Tageswerte oder den Demo-Fund, passiert nichts.
async function seedHealthForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  const sc = HEALTH[c.name];
  if (!sc) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const ids = [...agents.values()].map((a) => a.id);
  const have = await db.query(
    `SELECT 1 FROM rmm_health_daily WHERE agent_id = ANY($1::int[])
     UNION ALL SELECT 1 FROM rmm_av_threats WHERE agent_id = ANY($1::int[]) AND detection_key = $2 LIMIT 1`,
    [ids, demoGuid(`av:${sc.critical.host}:${sc.critical.threat.name}`)]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  const r = await db.query(`SELECT min(created_at) AS t FROM rmm_notification_rules WHERE enabled AND (customer_id IS NULL OR customer_id = $1)`, [customerId]);
  const floor = r.rows[0] && r.rows[0].t ? new Date(r.rows[0].t).getTime() : null;
  const alertTime = (minAgo) => { const t = now - minAgo * MIN; return new Date(floor !== null && t >= floor ? floor - MIN : t); };
  await seedHealthRows(w, { c, customerId, agents, at, alertTime, now });
  return { counts };
}

// Nachzug Grundschutz (Paket G2) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über das,
// was da ist: hat die Richtlinie des Kunden schon eine Soll-Vorgabe, passiert nichts (wer die Vorgaben
// am Demo-Kunden von Hand geändert hat, behält sie).
async function seedGrundschutzForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!GRUNDSCHUTZ[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const have = await db.query(
    `SELECT 1 FROM rmm_policy_rules r JOIN rmm_policies p ON p.id = r.policy_id WHERE p.scope = 'customer' AND p.customer_id = $1 LIMIT 1`, [customerId]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  await seedGrundschutzRows(w, { c, customerId, agents, at, now });
  return { counts };
}

// Nachzug Geräte-Ereignisse (Paket P2 timeline) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über
// das, was da ist: hat ein Agent des Kunden schon Ereignisse, passiert nichts.
async function seedTimelineForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!SCENARIOS[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  await seedTimelineRows(w, { c, customerId, agents, now });
  if (!counts.rmm_device_events) return { counts, skipped: "schon vorhanden" };
  return { counts };
}

// Nachzug signierte Befehle (Paket H2) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über das, was
// da ist: trägt die Kundenrichtlinie schon „Signierte Befehle“, passiert nichts (auch nicht an den Befehlen).
async function seedSignaturForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!SIGNATUR[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const at = (minAgo) => new Date(now - minAgo * MIN);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const have = await db.query(
    `SELECT 1 FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1 AND settings ? 'signedCommands' LIMIT 1`, [customerId]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  await seedSignaturRows(w, { c, customerId, agents, at });
  return { counts };
}

// Nachzug Inventar-Tiefe (Agent 2.9, Migration 080) für Demo-Kunden, deren RMM-Daten schon standen. Idempotent über
// das, was da ist: hat ein Agent des Kunden schon einen Hardware-Block, passiert nichts.
async function seedHardwareForCustomer(db, c, customerId, { now = Date.now(), counts = {} } = {}) {
  if (!SCENARIOS[c.name]) return { counts, skipped: "kein Szenario" };
  const w = createWriter(db, counts);
  const agents = await loadDemoAgents(db, c, customerId);
  if (!agents.size) return { counts, skipped: "keine Agenten" };
  const have = await db.query(`SELECT 1 FROM rmm_device_hardware WHERE agent_id = ANY($1::int[]) LIMIT 1`, [[...agents.values()].map((a) => a.id)]);
  if (have.rows.length) return { counts, skipped: "schon vorhanden" };
  await seedHardwareRows(w, { c, agents, now });
  return { counts };
}

// Zahlen für --dry-run: derselbe Code ohne Datenbank.
async function dryRunCounts(customers) {
  const per = [];
  const total = {};
  for (const c of customers) {
    if (!SCENARIOS[c.name]) continue;
    const counts = {};
    await seedRmmForCustomer(null, c, 1, { counts });
    per.push({ name: c.name, counts });
    for (const [k, v] of Object.entries(counts)) total[k] = (total[k] || 0) + v;
  }
  return { per, total };
}

module.exports = {
  SCENARIOS, AGENT_STAMPS, SEEDED_TABLES, EXCLUDED_TABLES, EXCLUDED_OTHER, COUNT_LABELS, PATCHES,
  SW_UPDATES, SW_POLICY, BACKUPS, AV, RECONCILE, HEALTH, GRUNDSCHUTZ, MAINTENANCE_DELTA, AUTOMATION, SIGNATUR, avDemoParsed, ensureCanaryDemo, seedRmmForCustomer, seedSwUpdatesForCustomer, seedBackupsForCustomer, seedAvForCustomer,
  seedReconcileForCustomer, seedReportHistoryForCustomer, seedHealthForCustomer, seedGrundschutzForCustomer, seedMaintenanceForCustomer, healthCurve, seedTimelineForCustomer, timelineEvents, TIMELINE_SOFTWARE, TIMELINE_BUNDLE_SIZE,
  seedAutomationForCustomer, seedSignaturForCustomer, seedHardwareForCustomer, demoHardware, isDemoAgent, loadDemoAgents, cleanupDemoHardware,
  DEMO_HARDWARE_SQL, fixDemoAutomationRule,
  dryRunCounts, demoGuid, enrollToken,
};
