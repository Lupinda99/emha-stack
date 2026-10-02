// Kundenbericht (P10 monatsbericht): die RMM-Kennzahlen eines Kunden für einen Monat in der schmalen
// Form, die der Service Desk (tickets) für den einen Monatsbericht abruft — Geräte, Patch-Stand,
// Datensicherung, Virenschutz, Alarme am Monatsende. Nichts davon wird hier neu gerechnet: die
// Zahlen stammen aus dem vorhandenen RMM-Monatsbericht (rmm-monthly-report-routes.js
// buildMonthlyReport, derselbe wie das RMM-PDF) und der Geräte-Abdeckung (lib/rmm-reconcile.js);
// neu ist nur die Verdichtung (summarize) und die Zahl der am Monatsende offenen Alarme.
//
// Die Route (monthlyReportRouter) ist wie die übrigen Fan-out-Routen eine schlichte Middleware
// statt eines express.Router (die Unit-Tests laufen im nackten node-Image ohne node_modules) und
// wird in server.js VOR der App-Sperre unter /api/internal/report eingehängt: geprüft wird
// ausschließlich CUSTOMERS_INTERNAL_SECRET, jeder Fehlschlag (falsches Geheimnis, unbekannter Kunde)
// ist 404, nie 403.
"use strict";
const R = require("./rmm-monthly-report");
const alertKinds = require("./alert-kinds");

const rate1 = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

// Offene Alarme zum Monatsende (nicht „jetzt“): geöffnet vor dem Ende, noch nicht gelöst zu diesem
// Zeitpunkt, nicht zurückgestellt; interne Sonderalarme (Vorfall, Gesundheits-Tor, Standort offline)
// sind unsere Werkzeuge, nicht der Zustand beim Kunden — wie im RMM-Monatsbericht (alertStats). Für
// den laufenden Monat liegt das Ende in der Zukunft und die Zahl ist der heutige Stand.
async function loadAlertsOpenAtMonthEnd(db, customerId, bounds) {
  const { rows } = await db.query(
    `SELECT severity, count(*)::int AS n FROM rmm_alerts
      WHERE customer_id = $1 AND opened_at < $2 AND (resolved_at IS NULL OR resolved_at >= $2)
        AND status <> 'suppressed' AND NOT (kind = ANY($3::text[]))
      GROUP BY severity`,
    [customerId, bounds.end, alertKinds.INTERNAL_KINDS]
  );
  const bySeverity = {};
  let total = 0;
  for (const r of rows) {
    bySeverity[r.severity] = r.n;
    total += r.n;
  }
  return { total, bySeverity };
}

// Verdichtung des RMM-Monatsberichts auf die Kennzahlen des Kundenberichts. `coverage` ist
// { withAgent, total, exempt, orphaned } der Geräte-Abdeckung oder null, `alertsOpenAtEnd` das
// Ergebnis von loadAlertsOpenAtMonthEnd oder null — eine ausgefallene Nebenquelle wird null, nie
// geraten. Patch-Compliance = Anteil der Agenten-Geräte ohne ausstehendes Update (Stand der
// Berichtserstellung, wie die Ansicht); ohne Agenten keine Zahl statt 0 % oder 100 %.
function summarize(report, { coverage = null, alertsOpenAtEnd = null, bounds = null } = {}) {
  const list = (report.devices && report.devices.list) || [];
  const compliant = list.filter((d) => !d.patches.open).length;
  const b = report.backups;
  const av = report.antivirus;
  const out = {
    customer: { name: report.customer.name },
    month: report.month,
    monthLabel: report.monthLabel,
    devices: {
      total: coverage ? coverage.total : null,
      withAgent: coverage ? coverage.withAgent : null,
      exempt: coverage ? coverage.exempt : null,
      orphaned: coverage ? coverage.orphaned : null,
      agents: report.devices.total,
      online: report.devices.online,
      offline: report.devices.offline,
      unknown: report.devices.unknown,
    },
    patching: {
      devicesTotal: list.length,
      devicesCompliant: compliant,
      complianceRate: rate1(compliant, list.length),
      installedMonth: report.patching.installedTotal,
      open: report.patching.openTotal,
      critical: report.patching.criticalTotal,
      failed: report.patching.failedTotal,
    },
    backups: b ? { jobs: b.jobs.length, runs: b.total, ok: b.success, warning: b.warning, failed: b.failed, rate: b.rate, problems: b.problems } : null,
    antivirus: av && av.counts
      ? {
        devices: av.counts.devices, protected: av.counts.protected, noEffective: av.counts.noEffective,
        outdated: av.counts.outdated, unknown: av.counts.unknown,
        threatsMonth: av.threats.length, threatsOpen: av.threats.filter((t) => t.open).length,
      }
      : null,
    alerts: {
      openAtMonthEnd: alertsOpenAtEnd ? alertsOpenAtEnd.total : null,
      openedInMonth: report.alerts.monthTotal,
      bySeverityOpen: alertsOpenAtEnd ? alertsOpenAtEnd.bySeverity : {},
    },
    // Sicherheits-Grundschutz (Paket G2): Stand des letzten Abgleichs, nicht des Monats; null ohne Vorgaben.
    grundschutz: report.grundschutz
      ? {
        percent: report.grundschutz.percent, ok: report.grundschutz.ok, deviation: report.grundschutz.deviation,
        unknown: report.grundschutz.unknown, high: report.grundschutz.high, devices: report.grundschutz.devices,
        checkedDay: report.grundschutz.checkedDay || null,
        rules: (report.grundschutz.rules || []).map((r) => ({ kind: r.kind, label: r.label, ok: r.ok, deviation: r.deviation, unknown: r.unknown })),
      }
      : null,
  };
  if (bounds) {
    out.from = bounds.start.toISOString();
    out.to = bounds.end.toISOString();
  }
  return out;
}

// Alles zu einem Kunden und Monat. `buildReport(db, customerId, monthKey, { now, bounds })` ist
// buildMonthlyReport aus rmm-monthly-report-routes.js (hier injiziert, damit dieses Modul ohne die
// PDF-/Postgres-Abhängigkeiten ladbar und testbar bleibt), `coverageFor(customerId)` die
// Geräte-Abdeckung. Der Bericht selbst darf nicht an einer Nebenquelle scheitern.
async function buildCustomerSummary(db, customerId, monthKey, { now = Date.now(), buildReport, coverageFor, alertsOpenAtEnd = loadAlertsOpenAtMonthEnd } = {}) {
  const bounds = R.berlinMonthBounds(monthKey);
  if (!bounds) return null;
  const report = await buildReport(db, customerId, monthKey, { now, bounds });
  if (!report) return null;
  const soft = (fn) => Promise.resolve().then(fn).catch((err) => {
    console.error("Kundenbericht, Nebenquelle:", err && err.message);
    return null;
  });
  const [coverage, openAtEnd] = await Promise.all([
    soft(() => coverageFor(customerId)),
    soft(() => alertsOpenAtEnd(db, customerId, bounds)),
  ]);
  return summarize(report, { coverage, alertsOpenAtEnd: openAtEnd, bounds });
}

function monthlyReportRouter({ getPool, secret, secretMatches, findLocalId, buildReport, coverageFor, alertsOpenAtEnd, now = () => Date.now() }) {
  return function monthlyReportMiddleware(req, res, next) {
    if (req.method !== "GET" || req.path !== "/monthly") return next();
    if (!secretMatches(req, secret)) return res.status(404).end();
    const centralId = String(req.query.customer || "").trim();
    const month = String(req.query.month || "");
    const pool = getPool();
    return Promise.resolve()
      .then(async () => {
        const localId = await findLocalId(pool, centralId, { activeOnly: true });
        if (!localId) return res.status(404).end();
        if (!R.parseMonthKey(month)) return res.status(400).json({ error: "Monat muss im Format JJJJ-MM sein." });
        if (R.isFutureMonth(month, now())) return res.status(400).json({ error: "Monat liegt in der Zukunft." });
        const summary = await buildCustomerSummary(pool, localId, month, { now: now(), buildReport, coverageFor, ...(alertsOpenAtEnd ? { alertsOpenAtEnd } : {}) });
        if (!summary) return res.status(404).end();
        summary.customer.centralId = centralId;
        return res.json(summary);
      })
      .catch(next);
  };
}

module.exports = { loadAlertsOpenAtMonthEnd, summarize, buildCustomerSummary, monthlyReportRouter };
