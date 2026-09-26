// Small admin endpoints: identity, the central customer-registry proxy (for the customer picker),
// and settings.
const { pool, getSetting, setSetting } = require("../lib/db");
const { headerUtf8, currentUser } = require("../lib/util");
const { sharedCustomersProxy } = require("../lib/customers");
const { ALLOWED_DAYS } = require("../lib/retention");
const { guard: perms } = require("../lib/permissions");

function isAdmin(req) {
  return headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins");
}

// Gemeinsame Instanz (ein Cache für Auswahlfeld, Papierkorb-Filter und Cockpit-Existenzprüfung).
const customersProxy = sharedCustomersProxy();

function mount(app) {
  app.get("/api/me", async (req, res) => {
    // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
    res.json({ user: currentUser(req), name: headerUtf8(req, "X-Authentik-Name"), isAdmin: isAdmin(req), ...(await perms.summary(req)) });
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
      can_edit: await perms.has(req, "go.einstellungen"),
    });
  });

  // Aufbewahrung und öffentlicher Datenschutztext gelten für alle Links — ändern darf sie nur, wer
  // das Recht „go.einstellungen“ hat (Admins immer; prüft die Regeltabelle in lib/permissions.js,
  // Rechte-Katalog 2026-09-26 — vorher fest Gruppe admins). Erst prüfen, dann schreiben (Bauregel 16).
  app.put("/api/settings", async (req, res) => {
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
