// Compliance-Bericht je Kunde (Masterplan Kap. 110–112): der Stand aller Agenten auf einer Seite,
// druckbar und als CSV — das, was ein Kunde im Quartalsgespräch sehen will.
//
// Jedes Gerät wird gegen feste Kriterien geprüft. Ein Kriterium ist "ok", "warn", "fail" oder
// "unknown" (keine Daten — das ist KEIN Verstoß, wird aber gezählt, damit Lücken auffallen).
// Ein Gerät gilt als konform, wenn kein Kriterium "fail" ist.
const commandState = require("./command-state");
const hardwareInventory = require("../lib/hardware-inventory");
const { scopeOf } = require("../lib/rmm-scope");

const LAST_CONTACT = (a) => `COALESCE(CASE WHEN ${a}.service_mode THEN ${a}.last_heartbeat_at ELSE ${a}.last_seen_at END, ${a}.last_seen_at)`;

const CRITERIA = [
  { key: "online", label: "Erreichbar" },
  { key: "agent", label: "Agent aktuell" },
  { key: "patches", label: "Updates" },
  { key: "defender", label: "Virenschutz" },
  { key: "firewall", label: "Firewall" },
  { key: "bitlocker", label: "Verschlüsselung" },
  // Agent 2.9 (Inventar-Tiefe): nur „prüfen“, nie Verstoß — alte Server ohne TPM oder mit BIOS-Start sollen den
  // Bericht nicht rot färben; die verbindliche Vorgabe ist die Grundschutz-Regel (tpm_ready, secure_boot_on).
  { key: "tpm", label: "TPM" },
  { key: "secureBoot", label: "Secure Boot" },
  { key: "disk", label: "Speicherplatz" },
  { key: "reboot", label: "Neustart" },
  { key: "alerts", label: "Alarme" },
];

// Reine Bewertung einer Zeile — testbar ohne Datenbank.
function assess(row, { now = Date.now(), recommended = "" } = {}) {
  const r = {};
  const contact = row.last_contact ? new Date(row.last_contact).getTime() : null;
  const hours = contact ? (now - contact) / 3600000 : null;
  r.online = hours === null ? ["fail", "nie gemeldet"]
    : hours <= 1 ? ["ok", "online"]
    : hours <= 24 * 7 ? ["warn", `zuletzt vor ${hours < 48 ? Math.round(hours) + " h" : Math.round(hours / 24) + " Tagen"}`]
    : ["fail", `seit ${Math.round(hours / 24)} Tagen offline`];

  if (!recommended || !row.agent_version) r.agent = ["unknown", row.agent_version || "–"];
  else r.agent = commandState.compareVersions(row.agent_version, recommended) >= 0
    ? ["ok", row.agent_version] : ["warn", `${row.agent_version} (empfohlen ${recommended})`];

  const crit = Number(row.patches_critical) || 0;
  const open = Number(row.patches_open) || 0;
  const old = Number(row.patches_old) || 0;
  if (!row.patches_scanned) r.patches = ["unknown", "noch nicht gesucht"];
  else if (old > 0 || crit > 0) r.patches = ["fail", `${open} offen${crit ? `, ${crit} kritisch` : ""}${old ? `, ${old} älter als 30 Tage` : ""}`];
  else if (open > 0) r.patches = ["warn", `${open} offen`];
  else r.patches = ["ok", "aktuell"];

  const bool = (v, yes, no) => (v === true ? ["ok", yes] : v === false ? ["fail", no] : ["unknown", "keine Daten"]);
  r.defender = bool(row.defender_ok, "aktiv", "nicht aktiv");
  r.firewall = bool(row.firewall_ok, "aktiv", "aus");
  const bl = String(row.bitlocker || "");
  r.bitlocker = !bl ? ["unknown", "keine Daten"] : bl === "Aktiviert" ? ["ok", bl] : ["warn", bl];

  const disks = Array.isArray(row.disks) ? row.disks : [];
  if (!disks.length) r.disk = ["unknown", "keine Daten"];
  else {
    const worst = disks.reduce((w, d) => {
      const pct = d.totalGb > 0 ? (d.freeGb / d.totalGb) * 100 : 100;
      return !w || pct < w.pct ? { pct, drive: d.drive, free: d.freeGb } : w;
    }, null);
    const text = `${worst.drive} ${Math.round(worst.pct)} % frei`;
    r.disk = worst.pct < 5 ? ["fail", text] : worst.pct < 15 ? ["warn", text] : ["ok", text];
  }

  const hwReported = row.hw_at !== null && row.hw_at !== undefined;
  const tpm = row.hw_tpm && typeof row.hw_tpm === "object" ? row.hw_tpm : null;
  const tw = hardwareInventory.tpmWord(tpm);
  if (!hwReported) r.tpm = ["unknown", "nicht gemeldet"];
  else if (!tw) r.tpm = ["unknown", "nicht lesbar"];
  else if (tw === "bereit") r.tpm = ["ok", `${tpm.version || ""} bereit`.trim()];
  else if (tw === "vorhanden") r.tpm = ["unknown", `${tpm.version || ""} vorhanden`.trim()];
  else r.tpm = ["warn", tw === "fehlt" ? "fehlt" : `${tpm.version || ""} nicht bereit`.trim()];
  const sb = row.hw_secure_boot;
  r.secureBoot = !hwReported ? ["unknown", "nicht gemeldet"] : sb === true ? ["ok", "an"] : sb === false ? ["warn", "aus"]
    : ["unknown", row.hw_firmware === "BIOS" ? "BIOS-Start" : "nicht ermittelbar"];

  r.reboot = row.pending_reboot === true ? ["warn", "ausstehend"] : row.pending_reboot === false ? ["ok", "nicht nötig"] : ["unknown", "keine Daten"];
  const alerts = Number(row.open_alerts) || 0;
  r.alerts = alerts ? [row.worst_alert === "critical" || row.worst_alert === "error" ? "fail" : "warn", `${alerts} offen`] : ["ok", "keine"];

  const compliant = !Object.values(r).some(([s]) => s === "fail");
  return { checks: r, compliant };
}

// Woran "Agent aktuell" misst: die gepflegte empfohlene bzw. aktuelle Version; ist keine gepflegt,
// die neueste nicht zurückgezogene stabile Veröffentlichung; sonst die neueste Version, die
// irgendein Agent meldet — besser als gar kein Maßstab.
async function recommendedVersion(db) {
  const v = (await db.query(`SELECT recommended_version, current_version FROM rmm_agent_versions WHERE id = 1`)).rows[0] || {};
  if (v.recommended_version || v.current_version) return v.recommended_version || v.current_version;
  const candidates = [
    ...(await db.query(`SELECT version FROM rmm_agent_releases WHERE channel = 'stable' AND withdrawn_at IS NULL`)).rows.map((r) => r.version),
  ];
  if (!candidates.length) {
    candidates.push(...(await db.query(`SELECT DISTINCT agent_version AS version FROM rmm_agents WHERE status <> 'revoked' AND agent_version <> ''`)).rows.map((r) => r.version));
  }
  return candidates.reduce((best, x) => (!best || commandState.compareVersions(x, best) > 0 ? x : best), "");
}

// Übersicht über alle Kunden mit Agenten: je Kunde Anteil konformer Geräte und die schlimmsten
// Kriterien. Baut je Kunde den vollen Bericht — bei der Größe eines Systemhauses (zweistellig
// viele Kunden) ist das billiger als eine zweite, abweichende Bewertungslogik in SQL.
// scope: Kundenkreis (Pflicht) — nur sichtbare Kunden.
async function buildOverview(db, scope) {
  if (!scope || typeof scope.sql !== "function") throw new TypeError("buildOverview(db, scope): Kundenkreis fehlt");
  const customers = (await db.query(
    `SELECT DISTINCT c.id FROM customers c JOIN rmm_agents a ON a.customer_id = c.id AND a.status <> 'revoked'
      WHERE c.deleted_at IS NULL AND ${scope.sql("c.id")} ORDER BY c.id`)).rows;
  const out = [];
  for (const { id } of customers) {
    const r = await buildReport(db, id);
    if (!r || !r.total) continue;
    const failing = r.criteria.filter((c) => r.summary[c.key].fail > 0).map((c) => ({ key: c.key, label: c.label, n: r.summary[c.key].fail }));
    out.push({ id: r.customer.id, name: r.customer.name, total: r.total, compliant: r.compliant, failing });
  }
  return out.sort((a, b) => a.compliant / a.total - b.compliant / b.total || a.name.localeCompare(b.name, "de"));
}

async function buildReport(db, customerId) {
  const customer = (await db.query(`SELECT id, name FROM customers WHERE id = $1`, [customerId])).rows[0];
  if (!customer) return null;
  const recommended = await recommendedVersion(db);
  const { rows } = await db.query(
    `SELECT a.id, a.hostname, a.os, a.agent_version, a.status, l.name AS location_name, ${LAST_CONTACT("a")} AS last_contact,
            m.defender_ok, m.firewall_ok, m.bitlocker, m.disks, m.pending_reboot, m.collected_at AS metrics_at,
            p.open AS patches_open, p.critical AS patches_critical, p.old AS patches_old, p.scanned AS patches_scanned,
            al.n AS open_alerts, al.worst AS worst_alert,
            h.data->'tpm' AS hw_tpm, h.data->'secureBoot' AS hw_secure_boot, h.data->'bios'->>'firmwareType' AS hw_firmware,
            h.data->'entra'->>'joined' AS hw_entra, COALESCE(h.collected_at, h.received_at) AS hw_at
       FROM rmm_agents a
       -- Standort wie in Geräteliste und Geräteseite: der des Doku-Geräts, nur ohne ihn der des Agenten (Installations-
       -- profil) — dieselbe Regel wie lib/rmm-overview-data.js (Hinweis a, Nachzug rp: der Bericht nannte sonst den
       -- Standort aus dem Installationsprofil, die Liste den gepflegten).
       LEFT JOIN general_devices gd ON gd.id = a.general_device_id AND gd.customer_id = a.customer_id
       LEFT JOIN locations l ON l.id = COALESCE(gd.location_id, a.location_id)
       LEFT JOIN rmm_device_hardware h ON h.agent_id = a.id
       LEFT JOIN LATERAL (
         SELECT * FROM rmm_device_metrics dm
          WHERE a.general_device_id IS NOT NULL AND dm.general_device_id = a.general_device_id
          ORDER BY dm.collected_at DESC LIMIT 1) m ON true
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE dp.status IN ('detected', 'failed', 'installing'))::int AS open,
                count(*) FILTER (WHERE dp.status IN ('detected', 'failed', 'installing') AND dp.severity = 'Critical')::int AS critical,
                count(*) FILTER (WHERE dp.status IN ('detected', 'failed', 'installing') AND dp.first_seen_at < now() - interval '30 days')::int AS old,
                count(*) > 0 OR EXISTS (SELECT 1 FROM rmm_commands c WHERE c.agent_id = a.id AND c.type = 'PATCH_SCAN' AND c.status = 'success') AS scanned
           FROM rmm_device_patches dp WHERE dp.agent_id = a.id) p ON true
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS n,
                (array_agg(x.severity ORDER BY CASE x.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END))[1] AS worst
           FROM rmm_alerts x
          WHERE a.general_device_id IS NOT NULL AND x.general_device_id = a.general_device_id AND x.status IN ('open', 'acknowledged')
            -- Review: interne Sonderalarme (lib/alert-kinds.js) sind nicht der Zustand beim Kunden.
            AND x.kind NOT IN ('incident', 'patch-gate', 'site')) al ON true
      WHERE a.customer_id = $1 AND a.status <> 'revoked'
      ORDER BY lower(a.hostname)`,
    [customerId]);
  const now = Date.now();
  const devices = rows.map((row) => {
    const { checks, compliant } = assess(row, { now, recommended });
    return {
      id: row.id, hostname: row.hostname, os: row.os, location: row.location_name || "", agentVersion: row.agent_version,
      lastContact: row.last_contact, metricsAt: row.metrics_at, checks, compliant,
      // Entra-ID-Beitritt (Agent 2.9) als Angabe, kein Kriterium: „kein Beitritt“ ist an einem Domänengerät richtig.
      entra: row.hw_entra ? hardwareInventory.ENTRA_LABELS[row.hw_entra] || "" : "",
    };
  });
  const summary = {};
  for (const c of CRITERIA) {
    summary[c.key] = { ok: 0, warn: 0, fail: 0, unknown: 0 };
    for (const d of devices) summary[c.key][d.checks[c.key][0]]++;
  }
  return {
    customer, generatedAt: new Date(now).toISOString(), recommended, criteria: CRITERIA, devices, summary,
    total: devices.length, compliant: devices.filter((d) => d.compliant).length,
  };
}

function csvCell(v) {
  const s = String(v ?? "");
  // Formel-Injektion in Tabellenprogrammen verhindern (=, +, -, @ am Anfang).
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function toCsv(report) {
  const head = ["Gerät", "Standort", "Betriebssystem", "Konform", ...report.criteria.map((c) => c.label), "Entra ID"];
  const lines = [head.map(csvCell).join(";")];
  for (const d of report.devices) {
    lines.push([d.hostname, d.location, d.os, d.compliant ? "ja" : "nein",
      ...report.criteria.map((c) => d.checks[c.key][1]), d.entra || ""].map(csvCell).join(";"));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  app.get("/api/rmm/compliance", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    res.json({ items: await buildOverview(pool, scopeOf(req)) });
  });

  app.get("/api/customers/:id/rmm-report", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Die CSV-Fassung ist ein Export (Review 2026-09-26): dasselbe Recht wie alle doku-Exporte.
    if (req.query.format === "csv" && !requirePermission(req, res, "doku.export")) return;
    // Kundenkreis: fremder Kunde wie ein unbekannter (der Riegel prüft :id schon; hier zur Sicherheit).
    const report = scopeOf(req).has(Number(req.params.id)) ? await buildReport(pool, Number(req.params.id)) : null;
    if (!report) return res.status(404).json({ error: "Kunde nicht gefunden." });
    if (req.query.format === "csv") {
      // Export ist ein Datenabfluss — ins Audit wie andere Exporte.
      await logAudit(pool, {
        customerId: report.customer.id, entityType: "rmm_report", entityName: report.customer.name, action: "export",
        detail: `Compliance-Bericht CSV (${report.total} Geräte)`, actor: currentUser(req),
      });
      const date = report.generatedAt.slice(0, 10);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="compliance-${report.customer.id}-${date}.csv"`);
      return res.send(toCsv(report));
    }
    res.json(report);
  });
}

module.exports = { register, assess, buildReport, toCsv, CRITERIA };
