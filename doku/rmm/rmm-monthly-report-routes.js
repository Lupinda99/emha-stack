// rmm-monthly-report-routes.js — RMM-Monatsbericht je Kunde (Ausbau-Playbook 2026-09-24, Paket E;
// Nachlieferung „rmm-bericht2" 2026-09-24: Sammelmail statt Mail je Kunde, Firewall im Abschnitt
// Sicherheit).
//
// PDF mit Logos (pdfHeaderBand), abrufbar in der RMM-Ansicht eines Kunden ("Monatsbericht" im
// Mehr-Menü) und als ZIP für alle Kunden in der RMM-Übersicht. Automatischer Versand am 1. jedes
// Monats an Abonnenten von `doku.rmm_report_monthly` (Vorgabe: aus, Betreiber schaltet selbst ein)
// — createMonthlyReportJob(). EINE Sammelmail mit allen Kunden-PDFs im Anhang statt einer Mail je
// Kunde (Entscheidung Betreiber): settings' Anhang-Grenzen (parseAttachments in
// settings/lib/validate.js — höchstens 20 Anhänge, zusammen höchstens 10 MB) teilen die Mail bei
// Bedarf in "Teil 1/2 …" auf (lib/rmm-monthly-report.js' packReportsByLimit), nie wird dabei still
// ein Kunde weggelassen.
//
// Datengrundlage ausschließlich vorhandene RMM-Tabellen (Migrationen 003–030), keine neue Tabelle,
// keine Migration: Geräte/Kontakt aus rmm_agents + der jeweils letzte rmm_device_metrics-Wert,
// Patchstand aus rmm_device_patches, Alarme aus rmm_alerts. Kunden im Papierkorb (deleted_at) und
// widerrufene Agenten (status = 'revoked') bleiben draußen — wie im Compliance-Bericht
// (rmm-report.js), dessen Konventionen (LAST_CONTACT, Rechte) dieser Bericht übernimmt.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
// archiver wird erst in register() geladen (nicht hier oben): rmm-monthly-report-routes.test.js
// braucht nur createMonthlyReportJob/inSendWindow und läuft ohne node_modules (Playbook-Testlauf
// im nackten node:24-alpine) — ein Require auf Modulebene würde das brechen, obwohl der Test die
// ZIP-Route nie aufruft. Gleiches Muster wie rmm-report.js, das ganz ohne npm-Abhängigkeit auskommt.
const R = require("../lib/rmm-monthly-report");
const { attachmentHeader } = require("../lib/content-disposition");
const rateLimit = require("../rate-limit");
const alertKinds = require("../lib/alert-kinds");
const deviceAge = require("../public/device-age");
const { scopeOf } = require("../lib/rmm-scope");
const audience = require("../lib/notify-audience");

const LAST_CONTACT = (a) => `COALESCE(CASE WHEN ${a}.service_mode THEN ${a}.last_heartbeat_at ELSE ${a}.last_seen_at END, ${a}.last_seen_at)`;
const ALERT_STATUS_LABEL = { open: "Offen", acknowledged: "Bestätigt", resolved: "Behoben", suppressed: "Unterdrückt" };
const EVENT = "doku.rmm_report_monthly";
const TICK_MS = 10 * 60 * 1000;

async function customerFor(db, id) {
  const { rows } = await db.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return rows[0] || null;
}

// Alle Kunden mit mindestens einem nicht widerrufenen Agenten — dieselbe Abfrage wie
// buildOverview() in rmm-report.js, hier eigenständig, damit rmm-monthly-report-routes.js keine
// Abhängigkeit zu rmm-report.js braucht.
async function customersWithAgents(db) {
  // GROUP BY statt DISTINCT: bei SELECT DISTINCT muss jeder ORDER-BY-Ausdruck in der Auswahlliste
  // stehen, lower(c.name) tut das nicht (Postgres-Fehler 42P10) — GROUP BY hat diese Einschränkung
  // nicht, solange c.name (wie hier) selbst gruppiert ist.
  const { rows } = await db.query(
    `SELECT c.id, c.name FROM customers c
       JOIN rmm_agents a ON a.customer_id = c.id AND a.status <> 'revoked'
      WHERE c.deleted_at IS NULL
      GROUP BY c.id, c.name
      ORDER BY lower(c.name)`
  );
  return rows;
}

async function agentsWithData(db, customerId, bounds) {
  const { rows } = await db.query(
    `SELECT a.id AS agent_id, a.hostname, a.os, l.name AS location_name, ${LAST_CONTACT("a")} AS last_contact,
            m.defender_ok, m.firewall_ok, m.bitlocker, m.disks, m.collected_at AS metrics_at,
            pend.open AS patches_open, pend.critical AS patches_critical, pend.failed AS patches_failed,
            inst.installed AS patches_installed_month
       FROM rmm_agents a
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN LATERAL (
         SELECT * FROM rmm_device_metrics dm
          WHERE a.general_device_id IS NOT NULL AND dm.general_device_id = a.general_device_id
          ORDER BY dm.collected_at DESC LIMIT 1) m ON true
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE dp.status IN ('detected', 'installing'))::int AS open,
                count(*) FILTER (WHERE dp.status IN ('detected', 'installing') AND dp.severity = 'Critical')::int AS critical,
                count(*) FILTER (WHERE dp.status = 'failed')::int AS failed
           FROM rmm_device_patches dp WHERE dp.agent_id = a.id) pend ON true
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS installed FROM rmm_device_patches dp
          WHERE dp.agent_id = a.id AND dp.status IN ('installed', 'reboot_required')
            AND dp.installed_at >= $2 AND dp.installed_at < $3) inst ON true
      WHERE a.customer_id = $1 AND a.status <> 'revoked'
      ORDER BY lower(a.hostname)`,
    [customerId, bounds.start, bounds.end]
  );
  return rows;
}

// Re-Audit R1 (N11): interne Sonderalarme (Vorfall, Gesundheits-Tor, Standort offline;
// lib/alert-kinds.js) sind unsere Werkzeuge, nicht der Zustand beim Kunden — ein vom Tor
// zurückgehaltenes Update stand sonst als „kritischer Alarm" im Kunden-PDF.
async function alertStats(db, customerId, bounds) {
  const internal = alertKinds.INTERNAL_KINDS;
  const [monthRes, openRes, listRes] = await Promise.all([
    db.query(
      `SELECT severity, count(*)::int AS n FROM rmm_alerts
        WHERE customer_id = $1 AND opened_at >= $2 AND opened_at < $3 AND NOT (kind = ANY($4::text[])) GROUP BY severity`,
      [customerId, bounds.start, bounds.end, internal]
    ),
    db.query(
      `SELECT severity, count(*)::int AS n FROM rmm_alerts
        WHERE customer_id = $1 AND status IN ('open', 'acknowledged') AND NOT (kind = ANY($2::text[])) GROUP BY severity`,
      [customerId, internal]
    ),
    // Für die Alarmtabelle im PDF — auf 200 begrenzt, damit ein sehr unruhiger Monat den Bericht
    // nicht sprengt; die Summen oben zählen trotzdem alle.
    db.query(
      `SELECT device_name, title, severity, status, opened_at FROM rmm_alerts
        WHERE customer_id = $1 AND opened_at >= $2 AND opened_at < $3 AND NOT (kind = ANY($4::text[]))
        ORDER BY opened_at DESC LIMIT 200`,
      [customerId, bounds.start, bounds.end, internal]
    ),
  ]);
  const byMonthSeverity = {};
  let monthTotal = 0;
  for (const r of monthRes.rows) { byMonthSeverity[r.severity] = r.n; monthTotal += r.n; }
  const byOpenSeverity = {};
  let openNow = 0;
  for (const r of openRes.rows) { byOpenSeverity[r.severity] = r.n; openNow += r.n; }
  return { byMonthSeverity, monthTotal, byOpenSeverity, openNow, list: listRes.rows };
}

// Datensicherung im Monat (Backup-Überwachung, Migration 053): je überwachtem Job die Läufe im
// Monat, die Erfolgsquote, die letzte erfolgreiche Sicherung und der Stand heute (Ampelwort).
// Später geladen: backup-routes.js zieht die Richtlinie (policy-store) nach.
async function backupStats(db, customerId, bounds, now) {
  const backups = require("./backups");
  const { loadJobs } = require("./backup-routes");
  const agents = (await db.query(
    `SELECT a.*, gd.name AS device_name FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE a.customer_id = $1 AND a.status <> 'revoked' AND EXISTS (SELECT 1 FROM rmm_backup_jobs j WHERE j.agent_id = a.id)
      ORDER BY lower(a.hostname)`, [customerId])).rows;
  if (!agents.length) return { jobs: [], total: 0, success: 0, warning: 0, failed: 0, rate: null, problems: 0 };
  const { jobs } = await loadJobs(db, agents, { now: new Date(now), withStrip: false });
  const shown = jobs.filter((j) => j.status !== "off");
  const runs = shown.length ? (await db.query(
    `SELECT job_id, started_at, result FROM rmm_backup_runs WHERE job_id = ANY($1::int[]) AND started_at >= $2 AND started_at < $3`,
    [shown.map((j) => j.id), bounds.start, bounds.end])).rows : [];
  const list = shown.map((j) => ({
    hostname: j.hostname, name: j.name, product: j.productLabel, status: j.statusLabel, lastSuccessAt: j.lastSuccessAt,
    ...backups.monthStats(runs.filter((r) => r.job_id === j.id), { from: bounds.start, to: bounds.end }),
  }));
  const sum = (k) => list.reduce((n, x) => n + x[k], 0);
  const total = sum("total");
  return {
    jobs: list, total, success: sum("success"), warning: sum("warning"), failed: sum("failed"),
    rate: total ? Math.round(((sum("success") + sum("warning")) / total) * 100) : null,
    problems: shown.filter((j) => ["failed", "overdue", "warning"].includes(j.status)).length,
  };
}

// Virenschutz im Monat (Virenschutz-Überwachung, Migration 054): Stand heute je Gerät (mit/ohne
// wirksamen Schutz, Signaturen) und die Defender-Erkennungen, die im Monat gefunden wurden.
// Später geladen: av-routes.js zieht die Richtlinie (policy-store) nach.
async function avStats(db, customerId, bounds, now) {
  const { loadAgents, countsOf } = require("./av-routes");
  const av = require("./av");
  const agents = (await db.query(
    `SELECT a.*, gd.name AS device_name FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      WHERE a.customer_id = $1 AND a.status = 'active'
      ORDER BY lower(a.hostname)`, [customerId])).rows;
  if (!agents.length) return { devices: [], counts: null, threats: [] };
  // Wie die Ansicht (av-routes.js): alle aktiven Geräte des Kunden, auch ohne Ergebnis („unbekannt“) — sonst weichen die Zahlen ab.
  const list = await loadAgents(db, agents, { now: new Date(now) });
  const threats = (await db.query(
    `SELECT a.hostname, t.agent_id, t.name, t.status, t.detected_at FROM rmm_av_threats t JOIN rmm_agents a ON a.id = t.agent_id
      WHERE a.customer_id = $1 AND t.detected_at >= $2 AND t.detected_at < $3 ORDER BY t.detected_at`, [customerId, bounds.start, bounds.end])).rows
    .map((t) => ({ hostname: t.hostname, agentId: t.agent_id, name: t.name, status: (av.THREAT_STATUS[t.status] || av.THREAT_STATUS.unknown).label,
      open: ["active", "failed", "unknown"].includes(t.status), detectedAt: t.detected_at }));
  const perAgent = new Map();
  for (const t of threats) perAgent.set(t.agentId, (perAgent.get(t.agentId) || 0) + 1);
  const c = countsOf(list);
  return {
    devices: list.map((a) => ({ hostname: a.hostname, product: a.primary || "–", status: a.statusLabel, signatures: a.sig.text, threatsMonth: perAgent.get(a.agentId) || 0 })),
    counts: { devices: c.devices, protected: c.ok, noEffective: c.noEffective, outdated: c.outdated, unknown: c.unknown },
    threats,
  };
}

// Hardwarealter (Paket rl-suche-bericht, Migration 073): Verteilung aller dokumentierten Geräte des
// Kunden nach Anschaffungsdatum und die ältesten zehn mit Garantie-Stand. Gerechnet ab dem heutigen
// Berliner Kalendertag (das Datum ist ein Bestand, kein Monatswert), nie geschätzt: Geräte ohne
// Anschaffungsdatum zählen nicht mit. Eine Nebenquelle wie die übrigen: fällt sie aus, steht im
// Bericht der Satz „Keine Anschaffungsdaten gepflegt.“
async function hardwareAgeStats(db, customerId, now) {
  const { rows } = await db.query(
    `SELECT name, anschaffungsdatum, warranty_until FROM general_devices WHERE customer_id = $1 AND anschaffungsdatum <> ''`,
    [customerId]
  );
  const total = (await db.query(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1`, [customerId])).rows[0].n;
  return { ...deviceAge.distribution(rows, deviceAge.berlinToday(now)), total };
}

// `bounds`: Voreinstellung die UTC-Monatsgrenzen des RMM-PDFs; der Kundenbericht im Service Desk
// (lib/customer-report.js) reicht Europe/Berlin-Grenzen herein und nutzt damit dieselben Abfragen.
async function buildMonthlyReport(db, customerId, monthKey, { now = Date.now(), bounds = R.monthBounds(monthKey) } = {}) {
  const customer = await customerFor(db, customerId);
  if (!customer) return null;
  const [agentRows, alerts, backupsMonth, avMonth, grundschutz, hardwareAge] = await Promise.all([
    agentsWithData(db, customerId, bounds),
    alertStats(db, customerId, bounds),
    // Darf den Bericht nie verhindern: ohne Tabelle/Daten einfach ohne Abschnittsinhalt.
    backupStats(db, customerId, bounds, now).catch((err) => { console.error("Monatsbericht, Datensicherung:", err.message); return null; }),
    avStats(db, customerId, bounds, now).catch((err) => { console.error("Monatsbericht, Virenschutz:", err.message); return null; }),
    // Sicherheits-Grundschutz (Paket G2): Stand des letzten Abgleichs; null ohne Soll-Vorgaben.
    require("../lib/compliance-store").reportSection(db, customerId).catch((err) => { console.error("Monatsbericht, Grundschutz:", err.message); return null; }),
    hardwareAgeStats(db, customerId, now).catch((err) => { console.error("Monatsbericht, Hardwarealter:", err.message); return null; }),
  ]);

  const devices = agentRows.map((row) => ({
    agentId: row.agent_id,
    hostname: row.hostname,
    os: row.os,
    location: row.location_name || "",
    lastContact: row.last_contact,
    online: R.classifyOnline(row.last_contact, now),
    patches: {
      open: row.patches_open || 0,
      critical: row.patches_critical || 0,
      failed: row.patches_failed || 0,
      installedMonth: row.patches_installed_month || 0,
    },
    disk: R.diskWarnings(row.disks),
    defender: R.boolStatus(row.defender_ok, "aktiv", "nicht aktiv"),
    firewall: R.firewallStatus(row.firewall_ok),
    bitlocker: R.bitlockerStatus(row.bitlocker),
    metricsAt: row.metrics_at,
  }));

  const diskRows = [];
  for (const d of devices) for (const w of d.disk) diskRows.push({ hostname: d.hostname, ...w });

  return {
    customer,
    month: monthKey,
    monthLabel: R.monthLabel(monthKey),
    generatedAt: new Date(now).toISOString(),
    devices: {
      total: devices.length,
      online: devices.filter((d) => d.online.state === "online").length,
      offline: devices.filter((d) => d.online.state === "offline").length,
      unknown: devices.filter((d) => d.online.state === "unknown").length,
      list: devices,
    },
    patching: {
      installedTotal: devices.reduce((s, d) => s + d.patches.installedMonth, 0),
      openTotal: devices.reduce((s, d) => s + d.patches.open, 0),
      criticalTotal: devices.reduce((s, d) => s + d.patches.critical, 0),
      failedTotal: devices.reduce((s, d) => s + d.patches.failed, 0),
    },
    alerts,
    disk: { count: diskRows.length, rows: diskRows },
    backups: backupsMonth,
    antivirus: avMonth,
    grundschutz,
    hardwareAge,
  };
}

// Eine Zeile Sicherheits-Grundschutz für Übersicht und Abschnitt (Paket G2).
function grundschutzKpiLine(g) {
  const day = g.checkedDay ? `; Stand ${g.checkedDay.slice(8, 10)}.${g.checkedDay.slice(5, 7)}.${g.checkedDay.slice(0, 4)}` : "";
  if (g.percent === null || g.percent === undefined) return `Sicherheits-Grundschutz: noch kein Befund (${g.unknown} Prüfungen unbekannt)${day}`;
  return `Sicherheits-Grundschutz: ${g.percent} % der geprüften Vorgaben erfüllt (${g.ok} erfüllt, ${g.deviation} abweichend, ${g.unknown} unbekannt)`
    + `${g.high ? `, davon ${g.high} ${g.high === 1 ? "Abweichung" : "Abweichungen"} hoch` : ""}${day}`;
}

// Eine Zeile Virenschutz für Übersicht und Abschnitt: Geräte mit/ohne wirksamen Schutz, Bedrohungen.
function avKpiLine(v) {
  const c = v.counts;
  const open = v.threats.filter((t) => t.open).length;
  return `Virenschutz: ${c.protected} von ${c.devices} ${c.devices === 1 ? "Gerät" : "Geräten"} wirksam geschützt, ${c.noEffective} ohne wirksamen Schutz`
    + `${c.outdated ? `, ${c.outdated} mit veralteten Signaturen` : ""}${c.unknown ? `, ${c.unknown} ohne aktuellen Stand` : ""}; `
    + `Bedrohungen im Monat: ${v.threats.length}${v.threats.length ? (open ? ` (${open} nicht beseitigt)` : " (alle beseitigt)") : ""}`;
}

// --- PDF ----------------------------------------------------------------------------------------
// Hochformat, Übersicht oben, dann Abschnitte — wie vom Auftrag verlangt. Nutzt ausschließlich die
// PDF-Hilfen aus server.js (per DI, siehe register()), keine eigene Zeichenlogik.
async function buildReportPdf(pdf, report) {
  const { newDoc, headerBand, footer, toBuffer, table, sectionHeading, margin, colors, brandingFor } = pdf;
  const doc = newDoc("portrait");
  if (brandingFor) doc.stackBranding = await brandingFor(report.customer.id);
  // Die Sammelzusage MUSS vor dem ersten Schreiben stehen (siehe documentPdfBuffer in
  // documents-routes.js für dieselbe Reihenfolge und Begründung).
  const bufferPromise = toBuffer(doc);
  const width = doc.page.width - margin * 2;
  headerBand(doc, "RMM-Monatsbericht", `${report.customer.name} · ${report.monthLabel}`);

  sectionHeading(doc, "Übersicht");
  const bySeverity = R.SEVERITY_ORDER.filter((s) => report.alerts.byMonthSeverity[s])
    .map((s) => `${report.alerts.byMonthSeverity[s]} ${R.SEVERITY_LABEL[s]}`)
    .join(", ");
  const kpis = [
    `Geräte: ${report.devices.total} (${report.devices.online} online, ${report.devices.offline} offline${
      report.devices.unknown ? `, ${report.devices.unknown} ohne Meldung` : ""
    })`,
    `Updates installiert im Monat: ${report.patching.installedTotal}`,
    `Updates ausstehend: ${report.patching.openTotal}${report.patching.criticalTotal ? ` (davon ${report.patching.criticalTotal} kritisch)` : ""}, fehlgeschlagen: ${report.patching.failedTotal}`,
    `Alarme im Monat: ${report.alerts.monthTotal}${bySeverity ? ` (${bySeverity})` : ""}, aktuell offen: ${report.alerts.openNow}`,
    `Speicherplatz knapp: ${report.disk.count} Laufwerk${report.disk.count === 1 ? "" : "e"}`,
    ...(report.backups && report.backups.jobs.length ? [
      `Datensicherung: ${report.backups.total} Läufe${report.backups.rate !== null ? ` (${report.backups.rate} % erfolgreich)` : ""}, ${report.backups.failed} fehlgeschlagen; heute ${report.backups.problems ? `${report.backups.problems} Job${report.backups.problems === 1 ? "" : "s"} mit Problemen` : "alle Jobs in Ordnung"}`,
    ] : []),
    ...(report.antivirus && report.antivirus.counts ? [avKpiLine(report.antivirus)] : []),
    ...(report.grundschutz ? [grundschutzKpiLine(report.grundschutz)] : []),
    ...(deviceAge.kpiLine(report.hardwareAge) ? [deviceAge.kpiLine(report.hardwareAge)] : []),
  ];
  doc.font("Body").fontSize(9.5).fillColor(colors.text);
  for (const line of kpis) {
    doc.text(line, margin, doc.y, { width });
    doc.moveDown(0.25);
  }

  sectionHeading(doc, "Geräte");
  table(doc, {
    x: margin, width,
    columns: [
      { label: "Gerät", weight: 3 }, { label: "Standort", weight: 2 }, { label: "Betriebssystem", weight: 3 },
      { label: "Status", weight: 2 }, { label: "Zuletzt gesehen", weight: 2 },
    ],
    rows: report.devices.list.map((d) => ({
      cells: [
        d.hostname, d.location, d.os,
        d.online.state === "online" ? "Online" : d.online.state === "offline" ? "Offline" : "Unbekannt",
        d.online.label,
      ],
    })),
  });

  sectionHeading(doc, "Patchstand");
  table(doc, {
    x: margin, width,
    columns: [
      { label: "Gerät", weight: 3 }, { label: "Ausstehend", weight: 2 }, { label: "Kritisch", weight: 2 },
      { label: "Fehlgeschlagen", weight: 2 }, { label: "Installiert im Monat", weight: 2 },
    ],
    rows: report.devices.list.map((d) => ({
      cells: [d.hostname, d.patches.open, d.patches.critical, d.patches.failed, d.patches.installedMonth],
    })),
  });

  sectionHeading(doc, "Speicherplatz knapp");
  table(doc, {
    x: margin, width,
    columns: [{ label: "Gerät", weight: 3 }, { label: "Laufwerk", weight: 2 }, { label: "Frei", weight: 3 }, { label: "Status", weight: 2 }],
    rows: report.disk.rows.map((r) => ({
      cells: [r.hostname, r.drive, `${Math.round(r.pct)} % (${r.freeGb.toFixed(1)} / ${r.totalGb.toFixed(1)} GB)`, r.status === "fail" ? "Kritisch" : "Warnung"],
    })),
  });

  sectionHeading(doc, "Datensicherung");
  if (report.backups && report.backups.jobs.length) {
    table(doc, {
      x: margin, width,
      columns: [
        { label: "Gerät", weight: 2 }, { label: "Job", weight: 3 }, { label: "Läufe", weight: 1 }, { label: "Erfolgreich", weight: 2 },
        { label: "Warnung", weight: 1.5 }, { label: "Fehler", weight: 1.5 }, { label: "Letzte erfolgreiche", weight: 2.5 }, { label: "Stand heute", weight: 2 },
      ],
      rows: report.backups.jobs.map((j) => ({
        cells: [
          j.hostname, `${j.name} (${j.product})`, j.total, j.rate === null ? "–" : `${j.success} (${j.rate} %)`, j.warning, j.failed,
          j.lastSuccessAt ? new Date(j.lastSuccessAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "–",
          j.status,
        ],
      })),
    });
  } else {
    doc.font("Body").fontSize(9).fillColor(colors.muted)
      .text("Keine überwachten Sicherungsjobs (Veeam, Windows-Server-Sicherung) bei diesem Kunden.", margin, doc.y, { width });
    doc.moveDown(0.5);
  }

  sectionHeading(doc, "Virenschutz");
  if (report.antivirus && report.antivirus.counts) {
    doc.font("Body").fontSize(9).fillColor(colors.text).text(avKpiLine(report.antivirus), margin, doc.y, { width });
    doc.moveDown(0.4);
    table(doc, {
      x: margin, width,
      columns: [
        { label: "Gerät", weight: 3 }, { label: "Virenschutz", weight: 3 }, { label: "Stand heute", weight: 2.5 },
        { label: "Signaturen", weight: 2.5 }, { label: "Bedrohungen im Monat", weight: 2 },
      ],
      rows: report.antivirus.devices.map((d) => ({ cells: [d.hostname, d.product, d.status, d.signatures, d.threatsMonth] })),
    });
    if (report.antivirus.threats.length) {
      table(doc, {
        x: margin, width,
        columns: [{ label: "Erkannt", weight: 2.5 }, { label: "Gerät", weight: 2.5 }, { label: "Bedrohung", weight: 4 }, { label: "Status", weight: 2 }],
        rows: report.antivirus.threats.map((t) => ({
          cells: [new Date(t.detectedAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }),
            t.hostname, t.name, t.status],
        })),
      });
    }
  } else {
    doc.font("Body").fontSize(9).fillColor(colors.muted)
      .text("Noch kein Gerät mit Virenschutz-Überwachung bei diesem Kunden.", margin, doc.y, { width });
    doc.moveDown(0.5);
  }

  sectionHeading(doc, "Sicherheit");
  // Firewall-Spalte: Entscheidung Betreiber (rmm-bericht2). Gleiche Reihenfolge wie im
  // Compliance-Bericht (rmm-report.js' CRITERIA: Virenschutz, Firewall, Verschlüsselung).
  table(doc, {
    x: margin, width,
    columns: [
      { label: "Gerät", weight: 3 }, { label: "Virenschutz", weight: 2 },
      { label: "Firewall", weight: 2 }, { label: "Verschlüsselung", weight: 2 },
    ],
    rows: report.devices.list.map((d) => ({
      cells: [d.hostname, d.defender.label, R.statusCell(d.firewall), d.bitlocker.label],
    })),
  });

  // Sicherheits-Grundschutz (Paket G2): je Vorgabe die Zahl der Geräte erfüllt/abweichend/unbekannt —
  // Stand des letzten Abgleichs. Den ausführlichen Nachweis gibt es als eigenes PDF in der Kundenakte.
  sectionHeading(doc, "Sicherheits-Grundschutz");
  if (report.grundschutz) {
    doc.font("Body").fontSize(9).fillColor(colors.text).text(grundschutzKpiLine(report.grundschutz), margin, doc.y, { width });
    doc.moveDown(0.4);
    table(doc, {
      x: margin, width,
      columns: [{ label: "Vorgabe", weight: 5 }, { label: "Erfüllt", weight: 1.5 }, { label: "Abweichend", weight: 1.7 }, { label: "Unbekannt", weight: 1.7 }],
      rows: report.grundschutz.rules.map((r) => ({ cells: [r.label, r.ok, r.deviation, r.unknown] })),
    });
    doc.font("Body").fontSize(8).fillColor(colors.muted)
      .text("Zahlen je Vorgabe: Geräte. „Unbekannt“ heißt: der Agent liefert das Feld noch nicht (ab Agent-Version 2.8) oder es gibt keinen aktuellen Messwert; unbekannt zählt nicht in den Prozentwert.", margin, doc.y, { width });
    doc.moveDown(0.5);
  } else {
    doc.font("Body").fontSize(9).fillColor(colors.muted)
      .text("Für die Geräte dieses Kunden gilt keine Soll-Vorgabe (Grundschutz).", margin, doc.y, { width });
    doc.moveDown(0.5);
  }

  // Hardwarealter: Verteilung und die ältesten Geräte; ohne gepflegtes Datum nur der Satz.
  sectionHeading(doc, "Hardwarealter");
  const hw = report.hardwareAge;
  doc.font("Body").fontSize(9).fillColor(hw && hw.dated ? colors.text : colors.muted).text(deviceAge.summaryLine(hw), margin, doc.y, { width });
  doc.moveDown(0.4);
  if (hw && hw.dated) {
    table(doc, {
      x: margin, width,
      columns: [{ label: "Gerät", weight: 3 }, { label: "Anschaffung", weight: 2 }, { label: "Alter (Jahre)", weight: 2 }, { label: "Garantie", weight: 4 }],
      rows: hw.oldest.map((o) => ({ cells: [o.name, deviceAge.germanDate(o.anschaffungsdatum), deviceAge.formatAge(o.ageYears), o.warranty] })),
    });
    if (hw.dated > hw.oldest.length) {
      doc.font("Body").fontSize(7.5).fillColor(colors.muted)
        .text(`Zeigt die ältesten ${hw.oldest.length} von ${hw.dated} Geräten mit Anschaffungsdatum.`, margin, doc.y, { width });
    }
  }

  sectionHeading(doc, "Alarme im Monat");
  table(doc, {
    x: margin, width,
    columns: [
      { label: "Gerät", weight: 2 }, { label: "Titel", weight: 4 }, { label: "Schwere", weight: 2 },
      { label: "Status", weight: 2 }, { label: "Geöffnet", weight: 2 },
    ],
    rows: report.alerts.list.map((a) => ({
      cells: [
        a.device_name || "–", a.title, R.SEVERITY_LABEL[a.severity] || a.severity,
        ALERT_STATUS_LABEL[a.status] || a.status, new Date(a.opened_at).toLocaleString("de-DE"),
      ],
    })),
  });
  if (report.alerts.monthTotal > report.alerts.list.length) {
    doc.font("Body").fontSize(7.5).fillColor(colors.muted)
      .text(`Zeigt die neuesten ${report.alerts.list.length} von ${report.alerts.monthTotal} Alarmen.`, margin, doc.y, { width });
  }

  footer(doc);
  doc.end();
  return bufferPromise;
}

// --- HTTP-Routen ----------------------------------------------------------------------------------
function register(app, { pool, requirePermission, logAudit, currentUser, pdf }) {
  const archiver = require("archiver");
  function resolveMonth(req, res) {
    const raw = req.query.month;
    const key = raw ? String(raw) : R.previousMonthKey();
    if (!R.parseMonthKey(key)) {
      res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein." });
      return null;
    }
    if (R.isFutureMonth(key)) {
      res.status(400).json({ error: "Monat liegt in der Zukunft." });
      return null;
    }
    return key;
  }

  app.get(
    "/api/customers/:id/rmm-monthly-report",
    rateLimit.perUser(10, "rmm-monthly-report", currentUser),
    async (req, res) => {
      if (!requirePermission(req, res, "rmm.view")) return;
      const month = resolveMonth(req, res);
      if (!month) return;
      try {
        // Kundenkreis: fremder Kunde wie ein unbekannter (der Riegel prüft :id schon; hier zur Sicherheit).
        if (!scopeOf(req).has(Number(req.params.id))) return res.status(404).json({ error: "Kunde nicht gefunden." });
        const report = await buildMonthlyReport(pool, Number(req.params.id), month);
        if (!report) return res.status(404).json({ error: "Kunde nicht gefunden." });
        const buffer = await buildReportPdf(pdf, report);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", attachmentHeader(R.reportFileName(report.customer.name, month)));
        await logAudit(pool, {
          customerId: report.customer.id, customerName: report.customer.name, entityType: "rmm_report",
          entityName: report.customer.name, action: "export",
          detail: `RMM-Monatsbericht PDF (${report.monthLabel}, ${report.devices.total} Geräte)`, actor: currentUser(req),
        });
        res.send(buffer);
      } catch (err) {
        console.error("rmm-monthly-report error", err);
        if (!res.headersSent) res.status(500).json({ error: "Bericht konnte nicht erstellt werden." });
      }
    }
  );

  app.get(
    "/api/rmm/monthly-reports.zip",
    rateLimit.perUser(3, "rmm-monthly-report-zip", currentUser),
    async (req, res) => {
      if (!requirePermission(req, res, "rmm.view")) return;
      const month = resolveMonth(req, res);
      if (!month) return;
      try {
        // Kundenkreis: nur Berichte sichtbarer Kunden ins ZIP (customersWithAgents bleibt global für den
        // Monatsversand im Hintergrund).
        const customers = scopeOf(req).filterRows(await customersWithAgents(pool), "id");
        const files = [];
        for (const c of customers) {
          const report = await buildMonthlyReport(pool, c.id, month);
          if (!report || !report.devices.total) continue;
          const buffer = await buildReportPdf(pdf, report);
          files.push({ name: R.reportFileName(report.customer.name, month), buffer });
        }
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Disposition", attachmentHeader(`RMM-Monatsberichte_${month}.zip`));
        const archive = archiver("zip", { zlib: { level: 6 } });
        archive.on("error", (err) => {
          console.error("rmm-monthly-report zip error", err);
          if (!res.headersSent) res.status(500).end();
        });
        archive.pipe(res);
        for (const f of files) archive.append(f.buffer, { name: f.name });
        await archive.finalize();
        await logAudit(pool, {
          entityType: "rmm_report", entityName: `Monatsberichte ${month}`, action: "export",
          detail: `RMM-Monatsberichte als ZIP (${R.monthLabel(month)}, ${files.length} Kunden)`, actor: currentUser(req),
        });
      } catch (err) {
        console.error("rmm-monthly-report zip error", err);
        if (!res.headersSent) res.status(500).json({ error: "Export fehlgeschlagen." });
      }
    }
  );
}

// --- Automatischer Versand ------------------------------------------------------------------------
// Am 1. jedes Monats früh an Abonnenten von `doku.rmm_report_monthly` (Vorgabe: aus, Betreiber
// schaltet selbst ein). Muster wie createDigestJob in lib/deadline-digest.js: Zeitfenster +
// Monatsmerker im Speicher (ein doku-Prozess), zusätzlich schützt settings selbst per dedupeKey
// eine Stunde lang gegen Doppelversand desselben Teils. Kein Versand an Kundenadressen (nur
// `recipients.groups`).
//
// EINE Sammelmail statt einer je Kunde (Entscheidung Betreiber, rmm-bericht2): alle Kunden-PDFs
// als Anhang, Mailtext mit kurzer Übersicht je Kunde. Sprengt die Zahl oder Größe der Anhänge die
// settings-Grenzen (parseAttachments in settings/lib/validate.js), teilt packReportsByLimit in
// mehrere Mails "Teil 1/2 …" auf — nie wird dabei still ein Kunde weggelassen.
function inSendWindow(now) {
  const p = R.berlinParts(now);
  return p.day === 1 && p.hour >= 6 && p.hour < 8;
}

// Nimmt Datenbank/PDF ausschließlich über injizierte Funktionen entgegen (statt `pool`/`pdf`
// direkt zu benutzen) — dieselbe Trennung wie `collectDeps` in lib/deadline-digest.js, damit sich
// Zeitfenster, Monatsmerker und die Versandschleife selbst ohne Datenbank testen lassen
// (rmm-monthly-report-routes.test.js). register() unten verdrahtet die echten Funktionen.
// centralOf(ids) (optional): Map lokale Kunden-ID → zentrale Kennung für den Kundenkreis (P7, lib/notify-audience.js).
function createMonthlyReportJob({ listCustomers, buildReport, buildPdf, notify, baseUrl, log = console, centralOf = null, enforce }) {
  let lastMonth = null;
  let running = false;

  async function runOnce({ now = Date.now(), force = false } = {}) {
    if (!serviceAuth.canCall("settings")) return { skipped: "kein-secret" };
    if (!force && !inSendWindow(now)) return { skipped: "ausserhalb-fenster" };
    const month = R.previousMonthKey(now);
    if (!force && lastMonth === month) return { skipped: "schon-gesendet" };
    if (running) return { skipped: "laeuft" };
    running = true;
    try {
      const customers = await listCustomers();
      const items = [];
      for (const c of customers) {
        const report = await buildReport(c.id, month, { now });
        if (!report || !report.devices.total) continue;
        const buffer = await buildPdf(report);
        items.push({
          customerId: c.id, report, buffer, pdfBytes: buffer.length,
          filename: R.reportFileName(report.customer.name, month),
        });
      }
      items.sort((a, b) => a.report.customer.name.localeCompare(b.report.customer.name, "de"));
      const parts = R.packReportsByLimit(items);

      let sentCustomers = 0;
      let sentMails = 0;
      let allOk = true;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const partIndex = i + 1;
        const totalParts = parts.length;
        const reports = part.map((it) => it.report);
        const payload = {
          app: "doku",
          event: EVENT,
          recipients: { groups: ["tool-doku"] },
          subject: R.collectiveMailSubject(month, { partIndex, totalParts }),
          text: R.buildCollectiveMailText(reports, { baseUrl, month, partIndex, totalParts }),
          dedupeKey: totalParts > 1 ? `${EVENT}:${month}:${partIndex}` : `${EVENT}:${month}`,
          attachments: part.map((it) => ({
            filename: it.filename,
            contentType: "application/pdf",
            contentBase64: it.buffer.toString("base64"),
          })),
        };
        if (baseUrl) payload.url = `${baseUrl}/#/rmm`;
        // Kundenkreis (P7): Sammelmail über mehrere Kunden nur an Unbeschränkte, über einen Kunden an dessen Kreis.
        const customerId = await audience.forCustomers(part.map((it) => it.customerId), centralOf, { enforce, what: "monatsbericht", log });
        if (customerId) payload.customerId = customerId;
        const r = await notify(payload);
        if (r && r.ok) {
          sentCustomers += part.length;
          sentMails += r.sent || 0;
        } else {
          allOk = false;
          log.error(`doku: RMM-Monatsbericht (Teil ${partIndex}/${totalParts}) nicht zugestellt: ${(r && r.reason) || "unbekannt"}`);
        }
      }
      // Nur bei vollem Erfolg als erledigt merken — bei einem Fehlschlag versucht es der nächste
      // Takt im selben Fenster erneut (baut alle Teile neu); settings' dedupeKey verhindert dabei
      // doppelte Mails für bereits erfolgreich beschickte Teile (wie beim Fristen-Digest).
      if (allOk) lastMonth = month;
      return { sent: allOk, month, customers: sentCustomers, mails: sentMails, parts: parts.length };
    } catch (err) {
      log.error("doku: RMM-Monatsbericht fehlgeschlagen:", err.message);
      return { error: true };
    } finally {
      running = false;
    }
  }

  function start(intervalMs = TICK_MS) {
    if (!serviceAuth.canCall("settings")) return null;
    const timer = setInterval(() => { runOnce().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  return { runOnce, start };
}

module.exports = {
  EVENT, register, buildMonthlyReport, buildReportPdf, customersWithAgents, inSendWindow, createMonthlyReportJob, alertStats, avStats, avKpiLine, grundschutzKpiLine,
};
