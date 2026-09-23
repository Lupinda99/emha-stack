// CSRF-Schutz für ändernde Anfragen (Audit 2026-09-23). Der Browser hängt das Authentik-Cookie
// auch an Anfragen, die eine fremde Seite auslöst — bei Geschwister-Subdomains derselben Domain
// schützt SameSite=Lax nicht. Sec-Fetch-Site kann eine Webseite nicht fälschen (Forbidden Header);
// fehlt es (ältere Browser), entscheidet Origin gegen den Host, den Caddy unverändert weiterreicht.
//
// Bewusst milder als settings: eine Anfrage OHNE beide Header kommt durch. Das sind keine Browser
// (die senden bei POST/PUT/PATCH/DELETE immer mindestens Origin), sondern Container-Aufrufe hinter
// der Internal-Auth-Sperre, z. B. doku → know /api/assistant.
function isCrossSite(req) {
  const site = String(req.get("sec-fetch-site") || "").toLowerCase();
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== String(req.get("host") || "");
  } catch {
    return true;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function sameOriginGuard() {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method) || !isCrossSite(req)) return next();
    return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt" });
  };
}

module.exports = { isCrossSite, sameOriginGuard };
