// Small admin endpoints: identity, the doku-customer proxy (for the customer picker), and settings.
const { pool, getSetting, setSetting } = require("../lib/db");
const { headerUtf8, currentUser } = require("../lib/util");

const DOKU_URL = process.env.DOKU_URL || "http://doku:3000";
const DOKU_SECRET = process.env.DOKU_INTERNAL_SECRET || "";

function mount(app) {
  app.get("/api/me", (req, res) => {
    const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
    res.json({ user: currentUser(req), name: headerUtf8(req, "X-Authentik-Name"), isAdmin: groups.includes("admins") });
  });

  // Customer picker — proxies doku's own /api/customers. Never throws: on any failure the UI falls
  // back to a free-text customer field.
  app.get("/api/customers", async (req, res) => {
    if (!DOKU_SECRET) return res.json({ customers: [], error: "doku nicht konfiguriert" });
    try {
      const r = await fetch(`${DOKU_URL}/api/customers`, {
        headers: { "X-Internal-Auth": DOKU_SECRET },
        signal: AbortSignal.timeout(2000),
      });
      if (!r.ok) return res.json({ customers: [], error: "doku nicht erreichbar" });
      const data = await r.json();
      const customers = (data.customers || []).map((c) => ({ id: c.id, name: c.name }));
      res.json({ customers });
    } catch {
      res.json({ customers: [], error: "doku nicht erreichbar" });
    }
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
