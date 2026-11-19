// /metrics (Warteschlangentiefe für die Statusseite): status liest per Dienst-Token (iss status,
// Paket service-auth 2026-10-01), im Übergang mit CUSTOMERS_INTERNAL_SECRET. DOKU_INTERNAL_SECRET
// (die ganze App-Sperre) liegt seitdem nicht mehr im status-Container. Nur GET, nur dieser Pfad;
// alles andere bleibt an der App-Sperre (Caddy-Geheimnis) in server.js.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

function metricsByService(req, { customersSecret = process.env.CUSTOMERS_INTERNAL_SECRET || "", env = process.env } = {}) {
  if (req.method !== "GET" || req.path !== "/metrics") return false;
  return serviceAuth.authenticateService(req, { app: "doku", allow: ["status"], legacy: customersSecret, env }).ok;
}

module.exports = { metricsByService };
