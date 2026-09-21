// Small admin endpoints: identity, the central customer-registry proxy (for the customer picker),
// and settings.
const { pool, getSetting, setSetting } = require("../lib/db");
const { headerUtf8, currentUser } = require("../lib/util");
const { createCustomersProxy } = require("../lib/customers");

const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
const CUSTOMERS_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";
const customersProxy = createCustomersProxy({ baseUrl: CUSTOMERS_URL, secret: CUSTOMERS_SECRET, app: "go" });

function mount(app) {
  app.get("/api/me", (req, res) => {
    const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
    res.json({ user: currentUser(req), name: headerUtf8(req, "X-Authentik-Name"), isAdmin: groups.includes("admins") });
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
    });
  });

  app.put("/api/settings", async (req, res) => {
    const b = req.body || {};
    if (b.ip_retention_days !== undefined) {
      const allowed = ["0", "30", "90", "365"];
      const v = String(b.ip_retention_days);
      if (!allowed.includes(v)) return res.status(400).json({ error: "Ungültiger Aufbewahrungswert" });
      await setSetting("ip_retention_days", v);
    }
    if (b.privacy_text !== undefined) await setSetting("privacy_text", String(b.privacy_text).slice(0, 20000));
    res.json({
      ip_retention_days: await getSetting("ip_retention_days", "0"),
      privacy_text: await getSetting("privacy_text", ""),
    });
  });
}

module.exports = { mount };
