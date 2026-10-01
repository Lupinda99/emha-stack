#!/usr/bin/env node
// Demo-Seed für status: legt die drei fiktiven Demo-Kunden aus
// docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6 an, je mit drei
// erreichbaren Monitoren (Website/Mailserver/Zertifikat), einem inaktiven Backup-Heartbeat und
// einer öffentlichen Statusseite. Idempotent über den Kundennamen bzw. Monitor-/Seitentitel: ein
// zweiter Lauf legt nichts doppelt an. Läuft im Container per `node seed-demo.js`.
"use strict";

const crypto = require("crypto");
const { getDb } = require("./lib/db");
// Direkt aus dem Checker-Modul statt über lib/checkers — dnsdrift lädt keine npm-Pakete.
const { snapshotDns, DEFAULT_DRIFT_TYPES } = require("./lib/checkers/dnsdrift");
const { berlinMonthBounds, previousMonthKey } = require("./lib/monthly-report");

const HELP = `Demo-Seed für status

Legt drei fiktive Demo-Kunden mit je acht Monitoren (Website, Mailserver, Zertifikat, Blacklist,
Domain-Ablauf, E-Mail-Sicherheit, DNS-Änderung, SMTP), einem inaktiven Backup-Heartbeat-Monitor
und einer öffentlichen Statusseite an. Bei Musterbau GmbH erscheinen Website und Mailserver
zusätzlich im Kundenportal („Im Kundenportal zeigen“) und mit einem Verfügbarkeitsverlauf für den
Vormonat (Kundenbericht: Website, Mailserver, je eine kurze Störung). Erkennt vorhandene Demo-Daten am
Kundennamen/Monitor-/Seitentitel und legt nichts doppelt an.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

const DEMO_CUSTOMERS = [
  { name: "Musterbau GmbH", publicTitle: "Musterbau GmbH — Status" },
  { name: "Zahnarztpraxis Dr. Beispiel", publicTitle: "Zahnarztpraxis Dr. Beispiel — Status" },
  { name: "Kanzlei Muster & Partner", publicTitle: "Kanzlei Muster & Partner — Status" },
];

const HEARTBEAT_NAME = "Nächtliches Backup";

// Kundenbericht (P10 monatsbericht): Verfügbarkeitsverlauf des Vormonats für Musterbau, damit der
// Abschnitt „Verfügbarkeit“ im Monatsbericht echte Werte zeigt. Je Stunde 12 Prüfungen (5-Minuten-
// Takt); in einer Stunde fallen ein paar aus, dazu passt je eine Störung. Nur für die Monitore
// Website und Mailserver, nur wenn für den Vormonat noch keine Stundenzeilen da sind.
const HISTORY_CUSTOMER = "Musterbau GmbH";
const HISTORY_OUTAGES = [
  // Monitor, Stunde im Monat (0 = erste Stunde), Prüfungen „oben“ von 12, Störung von/bis (Minuten in der Stunde)
  { monitor: "Website", hour: 11 * 24 + 2, up: 6, fromMin: 10, toMin: 40, cause: "HTTP 503 (Wartungsfenster des Hosters)" },
  { monitor: "Mailserver", hour: 19 * 24 + 8, up: 9, fromMin: 20, toMin: 35, cause: "Zeitüberschreitung beim Verbindungsaufbau" },
];
const HOUR_MS = 60 * 60 * 1000;

function seedMonthlyHistory(db, customerId, dryRun, summary) {
  const key = previousMonthKey();
  const bounds = berlinMonthBounds(key);
  const hours = Math.round((bounds.end - bounds.start) / HOUR_MS);
  for (const spec of HISTORY_OUTAGES) {
    const m = findMonitorByName(db, customerId, spec.monitor);
    if (!m) continue;
    const have = db.prepare("SELECT COUNT(*) AS n FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ? AND hour_ts < ?").get(m.id, bounds.start, bounds.end).n;
    if (have > 0) {
      summary.historyExisting++;
      continue;
    }
    summary.historyCreated++;
    if (dryRun) continue;
    const insertHour = db.prepare("INSERT INTO checks_hourly (monitor_id, hour_ts, up_count, total_count, avg_latency_ms) VALUES (?, ?, ?, 12, ?)");
    db.transaction(() => {
      for (let h = 0; h < hours; h += 1) insertHour.run(m.id, bounds.start + h * HOUR_MS, h === spec.hour ? spec.up : 12, 40 + (h % 7) * 3);
      const at = bounds.start + spec.hour * HOUR_MS;
      db.prepare("INSERT INTO incidents (monitor_id, started_at, resolved_at, cause) VALUES (?, ?, ?, ?)").run(m.id, at + spec.fromMin * 60000, at + spec.toMin * 60000, spec.cause);
    })();
  }
}

// P9 portal-eins: im Demo-Kundenportal zeigt Musterbau GmbH genau diese zwei Monitore (Monitorname
// → Anzeigename im Portal). Die übrigen bleiben intern -- Vorgabe ist „nicht im Portal“.
const PORTAL_DEMO_CUSTOMER = "Musterbau GmbH";
const PORTAL_DEMO_MONITORS = { Website: "Website", Mailserver: "E-Mail-Server" };

// Gleiche, garantiert erreichbare Ziele (RFC 2606 .example/.com/.org) für alle drei Kunden — nur
// der Kunde unterscheidet die Monitore, nicht das Ziel. Neuer Aufruf pro Kunde, damit niemand
// versehentlich dasselbe config-Objekt für mehrere INSERTs mutiert.
function demoMonitors() {
  return [
    { kind: "http", name: "Website", target: "https://example.com", config: {}, intervalSeconds: 300 },
    { kind: "tcp", name: "Mailserver", target: "example.com:443", config: {}, intervalSeconds: 300 },
    { kind: "tls", name: "Zertifikat", target: "example.org:443", config: { tlsWarnDays: 21 }, intervalSeconds: 21600 },
    { kind: "blacklist", name: "Blacklist Mailserver", target: "example.com", config: {}, intervalSeconds: 21600 },
    { kind: "domain", name: "Domain-Ablauf", target: "example.org", config: { domainWarnDays: 30 }, intervalSeconds: 86400 },
    { kind: "emailsec", name: "E-Mail-Sicherheit", target: "example.com", config: { dkimSelectors: [], requireDkim: false, requireDmarcEnforce: false }, intervalSeconds: 21600 },
    { kind: "dnsdrift", name: "DNS-Änderung", target: "example.com", config: { types: DEFAULT_DRIFT_TYPES.slice() }, intervalSeconds: 3600 },
    // Kein `port` in der config — der Port gehört ins Ziel (host[:port]), sonst gewinnt er dort.
    // Port 587 statt 25: ausgehend ist 25 auf vielen Servern gesperrt, ein Demo-Monitor auf 25
    // stünde von Anfang an auf „Zeitüberschreitung".
    { kind: "smtp", name: "Mailserver SMTP", target: "example.com:587", config: { starttls: true, tlsWarnDays: 21 }, intervalSeconds: 300 },
  ];
}

// Im Serverpfad ist eine leere Basis verboten (der Monitor würde sich selbst bestätigen); im Seed
// ist sie der bessere Kompromiss: die Demo-Domains lösen in einer abgeschotteten Umgebung
// womöglich nicht auf, und ein Monitor, der „geändert" zeigt, ist aussagekräftiger als einer, der
// „keine Basis erfasst" zeigt. --dry-run fragt gar nicht erst.
async function driftBaseline(target, types, dryRun) {
  if (dryRun) return {};
  try {
    // Kurzer Timeout: der Seed darf nicht minutenlang an einem stummen Resolver hängen.
    return await snapshotDns(target, types, { timeoutMs: 3000 });
  } catch {
    return {};
  }
}

function findCustomer(db, name) {
  return db.prepare("SELECT * FROM customers WHERE name = ?").get(name);
}
function findMonitorByName(db, customerId, name) {
  return db.prepare("SELECT * FROM monitors WHERE customer_id = ? AND name = ?").get(customerId, name);
}
function findPublicPage(db, customerId, title) {
  return db.prepare("SELECT * FROM public_pages WHERE customer_id = ? AND title = ?").get(customerId, title);
}

// async, weil ein dnsdrift-Monitor ohne erfasste DNS-Basis nichts vergleichen kann.
async function run({ dryRun = false } = {}) {
  const db = getDb();
  const summary = {
    customersCreated: 0, customersExisting: 0,
    monitorsCreated: 0, monitorsExisting: 0,
    heartbeatsCreated: 0, heartbeatsExisting: 0,
    pagesCreated: 0, pagesExisting: 0,
    portalMarked: 0,
    historyCreated: 0, historyExisting: 0,
  };

  for (const customerDef of DEMO_CUSTOMERS) {
    let customer = findCustomer(db, customerDef.name);
    if (customer) {
      summary.customersExisting++;
    } else {
      summary.customersCreated++;
      if (!dryRun) {
        const info = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run(customerDef.name, Date.now());
        customer = { id: info.lastInsertRowid, name: customerDef.name };
      }
    }
    // In --dry-run auf einem frisch angelegten Kunden gibt es noch keine id — Monitore/Heartbeat/
    // Seite werden dann nur gezählt ("würde angelegt"), nie geschrieben.
    const customerId = customer ? customer.id : null;

    const linkedMonitorIds = [];
    for (const m of demoMonitors()) {
      const existing = customerId ? findMonitorByName(db, customerId, m.name) : null;
      if (existing) {
        summary.monitorsExisting++;
        linkedMonitorIds.push(existing.id);
        continue;
      }
      summary.monitorsCreated++;
      if (!dryRun && customerId) {
        const now = Date.now();
        const config = { ...m.config };
        if (m.kind === "dnsdrift") {
          config.baseline = await driftBaseline(m.target, config.types, dryRun);
          config.baselineAt = now;
        }
        const info = db
          .prepare(
            `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 2, 1, 0, 0, ?, ?)`
          )
          .run(m.kind, m.name, customerId, m.target, JSON.stringify(config), m.intervalSeconds, now, now);
        db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
        linkedMonitorIds.push(info.lastInsertRowid);
      }
    }

    // Im Kundenportal zeigen (nur Musterbau, nur die zwei Demo-Monitore; idempotent).
    if (customerDef.name === PORTAL_DEMO_CUSTOMER) {
      for (const [monitorName, portalName] of Object.entries(PORTAL_DEMO_MONITORS)) {
        const m = customerId ? findMonitorByName(db, customerId, monitorName) : null;
        if (m && m.portal_visible && m.portal_name) continue;
        summary.portalMarked++;
        if (!dryRun && m) db.prepare("UPDATE monitors SET portal_visible = 1, portal_name = COALESCE(NULLIF(portal_name, ''), ?), updated_at = ? WHERE id = ?").run(portalName, Date.now(), m.id);
      }
    }

    if (customerDef.name === HISTORY_CUSTOMER && customerId) seedMonthlyHistory(db, customerId, dryRun, summary);

    // Backup-Heartbeat startet inaktiv (active = 0), damit er nicht sofort als gestört auffällt —
    // er würde erst rot, sobald jemand ihn aktiviert und die erste Frist ohne Signal verstreicht.
    const existingHeartbeat = customerId ? findMonitorByName(db, customerId, HEARTBEAT_NAME) : null;
    if (existingHeartbeat) {
      summary.heartbeatsExisting++;
    } else {
      summary.heartbeatsCreated++;
      if (!dryRun && customerId) {
        const now = Date.now();
        const config = JSON.stringify({
          heartbeatToken: crypto.randomBytes(24).toString("hex"),
          heartbeatIntervalSec: 24 * 60 * 60,
          heartbeatGraceSec: 4 * 60 * 60,
        });
        const info = db
          .prepare(
            `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
             VALUES ('heartbeat', ?, ?, NULL, ?, 300, 1, 0, 0, 0, ?, ?)`
          )
          .run(HEARTBEAT_NAME, customerId, config, now, now);
        db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
      }
    }

    const existingPage = customerId ? findPublicPage(db, customerId, customerDef.publicTitle) : null;
    if (existingPage) {
      summary.pagesExisting++;
    } else {
      summary.pagesCreated++;
      if (!dryRun && customerId) {
        const token = crypto.randomBytes(20).toString("hex");
        const info = db
          .prepare("INSERT INTO public_pages (customer_id, token, title, created_at) VALUES (?, ?, ?, ?)")
          .run(customerId, token, customerDef.publicTitle, Date.now());
        const insertLink = db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, ?)");
        for (const monitorId of linkedMonitorIds) insertLink.run(info.lastInsertRowid, monitorId, null);
      }
    }
  }

  return summary;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`status Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Monitore ${verb}: ${summary.monitorsCreated} (bereits vorhanden: ${summary.monitorsExisting})`);
  console.log(`  Backup-Heartbeats ${verb}: ${summary.heartbeatsCreated} (bereits vorhanden: ${summary.heartbeatsExisting})`);
  console.log(`  Öffentliche Statusseiten ${verb}: ${summary.pagesCreated} (bereits vorhanden: ${summary.pagesExisting})`);
  if (summary.historyCreated) console.log(`  Verfügbarkeitsverlauf Vormonat ${dryRun ? "würde angelegt" : "angelegt"}: ${summary.historyCreated} Monitor(e) von ${HISTORY_CUSTOMER}`);
  if (summary.portalMarked) console.log(`  Im Kundenportal ${dryRun ? "würden gezeigt" : "gezeigt"}: ${summary.portalMarked} Monitor(e) von ${PORTAL_DEMO_CUSTOMER}`);
  if (!dryRun && summary.customersCreated === 0 && summary.monitorsCreated === 0 && summary.heartbeatsCreated === 0 && summary.pagesCreated === 0 && summary.portalMarked === 0 && summary.historyCreated === 0) {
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
  run({ dryRun })
    .then((summary) => printSummary(summary, dryRun))
    .catch((err) => {
      console.error("Demo-Seed fehlgeschlagen:", err.message);
      process.exit(1);
    });
}

module.exports = { run, DEMO_CUSTOMERS, demoMonitors, HEARTBEAT_NAME };
