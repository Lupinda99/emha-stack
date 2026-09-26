// Small admin endpoints: identity, the central customer-registry proxy (for the customer picker),
// and settings.
const { pool, getSetting, setSetting } = require("../lib/db");
const { headerUtf8, currentUser } = require("../lib/util");
const { sharedCustomersProxy } = require("../lib/customers");
const { ALLOWED_DAYS, DEFAULT_DAYS, ALLOWED_DELETE_DAYS } = require("../lib/retention");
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

  // Re-Audit R3 G-R1: `retention_hint` — Aufbewahrung ist aus, und niemand hat das bewusst
  // gespeichert (Bestand von vor der 90-Tage-Vorgabe). Die Oberfläche empfiehlt dann 90 Tage.
  async function settingsOut() {
    const days = await getSetting("ip_retention_days", DEFAULT_DAYS);
    return {
      ip_retention_days: days,
      hit_delete_days: await getSetting("hit_delete_days", "0"),
      retention_default: DEFAULT_DAYS,
      retention_hint: days === "0" && (await getSetting("ip_retention_confirmed", "")) !== "1",
      privacy_text: await getSetting("privacy_text", ""),
    };
  }

  app.get("/api/settings", async (req, res) => {
    res.json({ ...(await settingsOut()), can_edit: await perms.has(req, "go.einstellungen") });
  });

  // Aufbewahrung und öffentlicher Datenschutztext gelten für alle Links — ändern darf sie nur, wer
  // das Recht „go.einstellungen“ hat (Admins immer; prüft die Regeltabelle in lib/permissions.js,
  // Rechte-Katalog 2026-09-26 — vorher fest Gruppe admins). Erst prüfen, dann schreiben (Bauregel 16).
  app.put("/api/settings", async (req, res) => {
    const b = req.body || {};
    if (b.ip_retention_days !== undefined && !ALLOWED_DAYS.includes(String(b.ip_retention_days))) {
      return res.status(400).json({ error: "Ungültiger Aufbewahrungswert" });
    }
    if (b.hit_delete_days !== undefined && !ALLOWED_DELETE_DAYS.includes(String(b.hit_delete_days))) {
      return res.status(400).json({ error: "Ungültiger Wert für „Treffer ganz löschen“" });
    }
    if (b.ip_retention_days !== undefined) {
      await setSetting("ip_retention_days", String(b.ip_retention_days));
      // Bewusst gespeichert — auch „unbegrenzt“ ist dann eine Entscheidung, kein Altbestand.
      await setSetting("ip_retention_confirmed", "1");
    }
    if (b.hit_delete_days !== undefined) await setSetting("hit_delete_days", String(b.hit_delete_days));
    if (b.privacy_text !== undefined) await setSetting("privacy_text", String(b.privacy_text).slice(0, 20000));
    res.json(await settingsOut());
  });
}

module.exports = { mount };
