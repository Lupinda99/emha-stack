// CSRF-Sperre fuer die angemeldete Oberflaeche (Audit 2026-09-23). Das Authentik-Cookie ist
// SameSite=Lax und gilt fuer die ganze Basisdomain: eine Seite unter einer anderen Subdomain
// (same-site, z. B. eine Kundensite unter *.sites.<domain>) koennte sonst ein Formular an
// /api/... schicken, das mit dem Cookie des Nutzers ankommt — etwa Archivieren/Wiederherstellen
// oder einen Datei-Upload (express.raw nimmt jeden Content-Type).
//
// Gleiche Idee wie settings/server.js sameOrigin(), aber nachsichtig bei fehlenden Kopfzeilen:
// Sec-Fetch-Site kann eine Webseite nicht faelschen; fehlt es, entscheidet Origin gegen den Host;
// fehlt auch Origin, kommt die Anfrage nicht aus einem Browser-Formular einer fremden Seite
// (moderne Browser senden bei POST immer eins von beiden) und wird durchgelassen.
function isCrossSite(req) {
  const site = String(req.get("sec-fetch-site") || "").toLowerCase();
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return !host || new URL(origin).host.toLowerCase() !== host;
  } catch {
    return true;
  }
}

function sameOriginGuard(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (isCrossSite(req)) return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt." });
  next();
}

module.exports = { isCrossSite, sameOriginGuard };
