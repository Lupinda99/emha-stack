// Wird vom shared-Container per Caddy-`templates` aus der Umgebung gerendert (shared/Caddyfile):
// die Werte stammen aus .env (DOMAIN, BRAND_NAME, BRAND_WORDMARK, BRAND_TAGLINE) — eine Quelle,
// keine Kopie im Code. links.js liest window.stackBrand und fällt ohne Werte auf den Hostnamen
// zurück. `toJson` sorgt für korrektes Escaping; ohne Umgebung stehen hier leere Strings.
window.stackBrand = Object.freeze({
  domain: {{env "DOMAIN" | toJson}},
  name: {{env "BRAND_NAME" | toJson}},
  wordmark: {{env "BRAND_WORDMARK" | toJson}},
  tagline: {{env "BRAND_TAGLINE" | toJson}}
});
