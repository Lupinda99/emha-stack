// compliance-routes.js — Grundschutz lesen und nachweisen (Paket G2, 2026-10-02). Alles braucht rmm.view
// (wie Gesundheitsscore und RMM-Geräteliste); die Soll-Vorgaben selbst schreibt PUT /api/rmm/policies mit
// dem Richtlinien-Schreibrecht (policy-routes.js) — keine zweite Schreibstelle.
//
//   GET /api/rmm/grundschutz/overview                          Lagebild: Abweichungen hoch, Prozentwert
//   GET /api/rmm/customers/:id/grundschutz                     Kundenakte: Prozentwert, Vorgaben, Abweichungen
//   GET /api/rmm/customers/:id/grundschutz/agents/:agentId     Geräteseite: Regeln mit Zustand
//   GET /api/rmm/customers/:id/grundschutz.pdf                 Nachweis als PDF
//
// Kundenbindung in SQL: der Agent muss zum Kunden der Adresse gehören, sonst 404 (nie die Daten eines
// fremden Kunden). Kennungen werden geprüft, bevor eine Abfrage läuft (Bauregel 16).
"use strict";

const rateLimit = require("../rate-limit");
const { attachmentHeader } = require("./content-disposition");
const grundschutzPdf = require("./grundschutz-pdf");
const { scopeOf } = require("./rmm-scope");

const ID_RE = /^\d{1,9}$/;
const idOf = (raw) => (ID_RE.test(String(raw)) && Number(raw) >= 1 ? Number(raw) : null);

function register(app, { pool, requirePermission, logAudit, currentUser, pdf = null, store = require("./compliance-store") }) {
  async function customerOf(id) {
    const { rows } = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return rows[0] || null;
  }

  app.get("/api/rmm/grundschutz/overview", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    res.set("Cache-Control", "no-store");
    res.json(await store.overview(pool, { scope: scopeOf(req) }));
  });

  app.get("/api/rmm/customers/:id/grundschutz", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const id = idOf(req.params.id);
    if (id === null) return res.status(400).json({ error: "Ungültiger Kunde." });
    const customer = await customerOf(id);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden." });
    res.set("Cache-Control", "no-store");
    res.json({ customer: { id: customer.id, name: customer.name }, ...(await store.customerCompliance(pool, id)) });
  });

  app.get("/api/rmm/customers/:id/grundschutz/agents/:agentId", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const customerId = idOf(req.params.id);
    const agentId = idOf(req.params.agentId);
    if (customerId === null || agentId === null) return res.status(400).json({ error: "Ungültige Kennung." });
    const data = await store.deviceCompliance(pool, { agentId, customerId });
    if (!data) return res.status(404).json({ error: "Agent nicht gefunden." });
    res.set("Cache-Control", "no-store");
    res.json(data);
  });

  app.get(
    "/api/rmm/customers/:id/grundschutz.pdf",
    rateLimit.perUser(10, "grundschutz-pdf", currentUser),
    async (req, res) => {
      if (!requirePermission(req, res, "rmm.view")) return;
      const id = idOf(req.params.id);
      if (id === null) return res.status(400).json({ error: "Ungültiger Kunde." });
      const customer = await customerOf(id);
      if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden." });
      if (!pdf) return res.status(503).json({ error: "PDF-Ausgabe nicht verfügbar." });
      const compliance = await store.customerCompliance(pool, id);
      if (!compliance.available) return res.status(409).json({ error: "Für die Geräte dieses Kunden gilt noch keine Soll-Vorgabe — es gibt nichts nachzuweisen." });
      const generatedAt = new Date().toISOString();
      try {
        const buffer = await grundschutzPdf.buildGrundschutzPdf(pdf, { customer, generatedAt, compliance });
        await logAudit(pool, {
          customerId: customer.id, customerName: customer.name, entityType: "rmm_report", entityName: customer.name, action: "export",
          detail: `Grundschutz-Nachweis PDF (${compliance.percent === null ? "noch kein Befund" : `${compliance.percent} %`}, ${compliance.devices} Geräte, ${compliance.deviation} Abweichungen)`,
          actor: currentUser(req),
        });
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", attachmentHeader(grundschutzPdf.fileName(customer.name, generatedAt)));
        res.setHeader("Cache-Control", "no-store");
        res.send(buffer);
      } catch (err) {
        console.error("grundschutz-pdf error", err);
        if (!res.headersSent) res.status(500).json({ error: "Nachweis konnte nicht erstellt werden." });
      }
    }
  );
}

module.exports = { register };
