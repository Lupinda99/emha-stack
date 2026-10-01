// Reiter „System“ (Paket secret-hygiene, 2026-10-01): Rotationsstand der Geheimnisse aus dem
// Rotationsprotokoll (lib/secret-rotation.js) und der passende Eintrag in der Aufmerksamkeit.
//
// Einbindung durch server.js (hinter der Internal-Auth-Middleware, vor dem Fallback "*"):
//   require("./routes/system").register(app, { requireAdmin, directory, logFileOf, publicBase, isCustomersCaller });
//
//   GET /api/system/secret-rotation  (nur Administratoren)  → { enabled:false } | { enabled:true, rows, summary, missing, error }
//   GET /api/internal/attention      (nur customers, Console-Fan-out) → { items } — Fällige nur für Superuser
"use strict";
const R = require("../lib/secret-rotation");

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

function register(app, { requireAdmin, directory, logFileOf, publicBase = "", isCustomersCaller }) {
  app.get("/api/system/secret-rotation", requireAdmin, (req, res) => {
    const data = R.load({ file: logFileOf() });
    if (!data) return res.json({ enabled: false });
    res.json({ enabled: true, rows: data.rows, summary: data.summary, missing: data.missing, error: data.error });
  });

  // Fan-out der Console (customers/lib/console/attention.js). Wer fällige Schlüssel sieht, entscheidet
  // die frische Authentik-Auskunft über den Aufrufer (X-Console-Actor), nicht X-Console-Groups.
  app.get("/api/internal/attention", async (req, res) => {
    if (!isCustomersCaller(req)) return res.status(403).type("text/plain").send("Forbidden");
    const actor = headerUtf8(req, "X-Console-Actor").trim();
    const data = R.load({ file: logFileOf() });
    if (!data || !actor) return res.json({ items: [] });
    let admin = false;
    try {
      admin = await directory.isSuperuser(actor);
    } catch {
      admin = false;
    }
    if (!admin) return res.json({ items: [] });
    res.json({ items: R.attentionItems(data, { base: publicBase }) });
  });
}

module.exports = { register };
