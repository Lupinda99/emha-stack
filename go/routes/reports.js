// Berichte je Kampagne und je Kunde (Tiefe-Paket lookup-go-tiefe, G-5), siehe lib/reports.js.
//   GET /api/reports?campaign_id=<id>|customer_central_id=<uuid>&range=…   → JSON
//   GET /api/reports.csv?…                                                 → CSV-Download
// Recht „go.statistiken“ (lib/permissions.js), wie die übrigen Auswertungen. Die Druckansicht mit
// Logos (PDF über den Druckdialog) baut die Oberfläche aus dem JSON (public/views-reports.js).
"use strict";

const { pool } = require("../lib/db");
const { parseRange } = require("../lib/stats");
const { buildReport, reportCsv, rangeLabel } = require("../lib/reports");
const { sharedCustomersProxy } = require("../lib/customers");
const { TRASH_MESSAGE } = require("../lib/customer-trash");
const { parseIntOrNull } = require("../lib/util");

// Bereich aus der Anfrage: Kampagne oder Kunde, mit Name für Kopf und Dateiname. Unbekannt → 404,
// Kunde im Papierkorb → 404 mit Hinweis. Liefert null, wenn die Antwort schon gesendet ist.
async function resolveScope(req, res) {
  const proxy = sharedCustomersProxy();
  const trashed = await proxy.trashedIds();
  const campaignId = parseIntOrNull(req.query.campaign_id);
  if (campaignId != null) {
    const { rows } = await pool.query("SELECT id, name, customer_central_id, customer_name FROM campaigns WHERE id = $1", [campaignId]);
    if (!rows.length) {
      res.status(404).json({ error: "Kampagne nicht gefunden" });
      return null;
    }
    const c = rows[0];
    if (c.customer_central_id && trashed.has(String(c.customer_central_id))) {
      res.status(404).json({ error: TRASH_MESSAGE });
      return null;
    }
    const dir = await proxy.directory();
    const cur = c.customer_central_id && dir.names.get(String(c.customer_central_id));
    const customer = c.customer_central_id ? { id: c.customer_central_id, name: cur ? cur.name : c.customer_name } : null;
    return { opts: { campaignId, trashed }, meta: { type: "campaign", id: campaignId, name: c.name, customer, title: `Kampagne „${c.name}“` } };
  }
  const centralId = String(req.query.customer_central_id || "").trim();
  if (!centralId || centralId.length > 100) {
    res.status(400).json({ error: "campaign_id oder customer_central_id angeben" });
    return null;
  }
  if (trashed.has(centralId)) {
    res.status(404).json({ error: TRASH_MESSAGE });
    return null;
  }
  if ((await proxy.exists(centralId)) === false) {
    res.status(404).json({ error: "Kunde nicht gefunden" });
    return null;
  }
  const dir = await proxy.directory();
  const cur = dir.names.get(centralId);
  const name = cur ? cur.name : centralId;
  return { opts: { customerCentralId: centralId, trashed }, meta: { type: "customer", id: centralId, name, customer: { id: centralId, name }, title: `Kunde „${name}“` } };
}

function mount(app) {
  app.get("/api/reports", async (req, res) => {
    const scope = await resolveScope(req, res);
    if (!scope) return;
    const range = parseRange(req.query);
    const report = await buildReport(pool, { ...scope.opts, range, bots: req.query.bots === "1" });
    res.json({ scope: scope.meta, range: { label: range.label, from: range.from, to: range.to, text: rangeLabel(range) }, report });
  });

  app.get("/api/reports.csv", async (req, res) => {
    const scope = await resolveScope(req, res);
    if (!scope) return;
    const range = parseRange(req.query);
    const report = await buildReport(pool, { ...scope.opts, range, bots: req.query.bots === "1" });
    const generatedAt = new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" });
    const slug = String(scope.meta.name).toLowerCase().replace(/[^a-z0-9äöüß]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "bericht";
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="bericht-${slug.replace(/[^\x20-\x7e]/g, "_")}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(reportCsv(report, { title: scope.meta.title, rangeLabel: rangeLabel(range), generatedAt }));
  });
}

module.exports = { mount, resolveScope };
