// Small admin endpoints: identity, the central customer-registry proxy (for the customer picker),
// and settings.
const { pool, getSetting, setSetting } = require("../lib/db");
const { headerUtf8, currentUser } = require("../lib/util");
const { sharedCustomersProxy } = require("../lib/customers");
const { ALLOWED_DAYS } = require("../lib/retention");

function isAdmin(req) {
  return headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins");
}

// Gemeinsame Instanz (ein Cache für Auswahlfeld, Papierkorb-Filter und Cockpit-Existenzprüfung).
const customersProxy = sharedCustomersProxy();

function mount(app) {
  app.get("/api/me", (req, res) => {
    res.json({ user: currentUser(req), name: headerUtf8(req, "X-Authentik-Name"), isAdmin: isAdmin(req) });
  });

  // Customer picker — proxies the central customer registry's internal API (docs/module/
  // customers.md), 60s cached. Never throws: without CUSTOMERS_INTERNAL_SECRET or on any failure
  // the UI falls back to a free-text customer field.
  app.get("/api/customers", async (req, res) => {
    res.json(await customersProxy.list());
  });

  app.get("/api/settings", async (req, res) => {
    res.json({
      ip_retention_days: await getSetting("ip_retention_days", "0"),
      privacy_text: await getSetting("privacy_text", ""),
      can_edit: isAdmin(req),
    });
  });

  // Aufbewahrung und öffentlicher Datenschutztext gelten für alle Links — ändern dürfen sie nur
  // Administratoren (Audit A6: vorher jedes Mitglied von tool-go). Die feinere Abstufung über den
  // Rechte-Katalog ist ein eigenes Paket. Erst prüfen, dann schreiben (Bauregel 16).
  app.put("/api/settings", async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "Nur Administratoren dürfen die Einstellungen ändern." });
    const b = req.body || {};
    if (b.ip_retention_days !== undefined && !ALLOWED_DAYS.includes(String(b.ip_retention_days))) {
      return res.status(400).json({ error: "Ungültiger Aufbewahrungswert" });
    }
    if (b.ip_retention_days !== undefined) await setSetting("ip_retention_days", String(b.ip_retention_days));
    if (b.privacy_text !== undefined) await setSetting("privacy_text", String(b.privacy_text).slice(0, 20000));
    res.json({
      ip_retention_days: await getSetting("ip_retention_days", "0"),
      privacy_text: await getSetting("privacy_text", ""),
    });
  });
}

module.exports = { mount };
