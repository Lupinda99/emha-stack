// Export-Paket der Kundenakte (Paket P13 on-offboarding): GET /api/internal/export?customer=<central>.
//
// Wiederverwendet die Bausteine von „Alles exportieren" (GET /api/customers/:id/export-all in
// server.js): IT-Dokumentation als PDF + je Schrank ein PDF — als einzelne Dateien im Umschlag
// (lib/customer-export-kit.js), der Kundenstamm packt sie in den Ordner doku/ des Pakets.
//
// IMMER OHNE PASSWÖRTER: Die Route hängt am breiten Fan-out-Geheimnis (CUSTOMERS_INTERNAL_SECRET),
// das rund 16 Dienste kennen. Klartext-Zugangsdaten dürfen darüber nie herauskommen — die
// PDF-Erzeugung bekommt deshalb eine synthetische Anfrage ohne Gruppen mit der Rechtequelle
// „gesperrt" (getPermissions() in server.js schränkt dann auf null Grundrechte ein, also auch
// ohne doku.secrets). Wer die Passwörter übergeben muss, nutzt in doku „Alles exportieren" mit
// dem eigenen Recht doku.secrets (Hinweis im Umschlag/manifest).
//
// Läuft VOR der App-Sperre (eigenes Geheimnis wie die Cockpit-Routen, 404 bei falschem), danach
// nur der Kundenstamm als Aufrufer, 3 Exporte je Kunde und Stunde. Ohne node_modules ladbar.
"use strict";
const KIT = require("@emha/stack-core/customer-export-kit");
const serviceAuth = require("@emha/stack-core/service-auth");

// Dienst-Token (Paket service-auth) nur vom Kundenstamm; im Übergang das Fan-out-Geheimnis.
function secretMatches(req, secret) {
  return serviceAuth.authenticateService(req, { app: "doku", allow: ["customers"], legacy: secret }).ok;
}

// Anfrage-Ersatz für die PDF-Bausteine: keine Authentik-Kopfzeilen, Rechtequelle „gesperrt".
function noSecretsRequest() {
  return {
    headers: {},
    query: {},
    ip: "",
    header: () => "",
    get: () => "",
    rolePerms: { source: "gesperrt", permissions: [] },
  };
}

function customerExportHandler({ getPool, secret, version = "", buildItDokuPdf, getRackFullData, buildRackPdf, logAudit, limiter } = {}) {
  const handle = KIT.exportHandler({
    app: "doku",
    version,
    limiter: limiter || KIT.createExportLimiter(),
    build: async (centralId, envelope) => {
      const pool = getPool();
      const found = await pool.query(`SELECT id, name FROM customers WHERE central_id = $1 AND deleted_at IS NULL`, [centralId]);
      if (!found.rows.length) return envelope.notFound();
      const customer = found.rows[0];
      const req = noSecretsRequest();
      try {
        envelope.addBinary("IT-Dokumentation.pdf", await buildItDokuPdf(req, customer.id, customer.name), "application/pdf");
      } catch (err) {
        envelope.skip("IT-Dokumentation.pdf", `PDF konnte nicht erzeugt werden (${String(err && err.message).slice(0, 80)})`);
      }
      const racks = (await pool.query(`SELECT id, name FROM racks WHERE customer_id = $1 ORDER BY name`, [customer.id])).rows;
      let rackCount = 0;
      for (const r of racks) {
        const name = `Schrank - ${KIT.safeSegment(r.name)}.pdf`;
        try {
          const data = await getRackFullData(r.id);
          if (!data) continue;
          if (envelope.addBinary(name, await buildRackPdf(data, customer.name), "application/pdf")) rackCount += 1;
        } catch (err) {
          envelope.skip(name, `PDF konnte nicht erzeugt werden (${String(err && err.message).slice(0, 80)})`);
        }
      }
      envelope.note("IT-Dokumentation ohne Passwörter. Zugangsdaten übergibt doku „Alles exportieren“ (Recht doku.secrets) oder das Übergabeprotokoll.");
      if (logAudit) {
        await logAudit(pool, {
          customerId: customer.id,
          customerName: customer.name,
          entityType: "customer",
          entityName: customer.name,
          action: "exported",
          detail: `Export ohne Passwörter: Export-Paket des Kundenstamms (IT-Dokumentation + ${rackCount} Schrank-PDF${rackCount === 1 ? "" : "s"})`,
          actor: "Kundenstamm",
        }).catch(() => {});
      }
    },
  });
  return function customerExportRoute(req, res) {
    if (!secretMatches(req, secret)) return res.status(404).end();
    return handle(req, res);
  };
}

module.exports = { customerExportHandler, noSecretsRequest };
