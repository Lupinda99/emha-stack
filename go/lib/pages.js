const { escapeHtml, BRAND_NAME } = require("./util");
const SHELL = (title, body) => `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)} · ${escapeHtml(BRAND_NAME)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/shared/tokens.css">
<style>body{font-family:system-ui,sans-serif;background:#0b0b0c;color:#eee;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1rem}
.page{display:flex;flex-direction:column;align-items:center;gap:1rem}
.card{max-width:420px;text-align:center;background:#161618;border:1px solid #2a2a2d;border-radius:14px;padding:1.75rem}
h1{font-size:1.15rem;margin:0 0 .5rem}p{color:#aaa;font-size:.92rem;line-height:1.5}
button{display:block;width:100%;margin-top:.9rem;padding:.7rem 1rem;border-radius:8px;border:none;font-size:.95rem;font-weight:600;cursor:pointer;font-family:inherit}
.primary{background:#e07b39;color:#fff}.ghost{background:transparent;color:#999;border:1px solid #333}
.brand-footer{font-size:.75rem;color:#555}</style></head><body><div class="page">${body}<p class="brand-footer">${escapeHtml(BRAND_NAME)}</p></div></body></html>`;

function notFoundPage() {
  return SHELL("Link nicht gefunden", `<div class="card"><h1>Link nicht gefunden</h1><p>Dieser Kurzlink existiert nicht (mehr) oder ist abgelaufen.</p></div>`);
}
// Öffentlicher Träger eines Kunden im zentralen Papierkorb (lib/customer-trash.js): 404 mit Hinweis.
function trashedPage() {
  return SHELL("Kunde im Papierkorb", `<div class="card"><h1>Nicht verfügbar</h1><p>Kunde im Papierkorb – dieser Inhalt ist derzeit deaktiviert.</p></div>`);
}
function interstitialPage({ target, token, mode }) {
  const gpsButtons =
    mode === "gps"
      ? `<button class="primary" id="allow">Standort freigeben &amp; weiter</button><button class="ghost" id="skip">Ohne Standort fortfahren</button>`
      : ``;
  const script = mode === "gps" ? "/gps-redirect.js" : "/interstitial.js";
  return SHELL(
    "Weiterleitung …",
    `<div class="card" id="go-card" data-target="${escapeHtml(target)}" data-token="${escapeHtml(token)}" data-mode="${escapeHtml(mode || "beacon")}">
    <h1>Weiterleitung …</h1><p>${mode === "gps" ? "Dieser Link möchte deinen ungefähren Standort abrufen, bevor du weitergeleitet wirst. Du kannst das ablehnen und trotzdem fortfahren." : "Du wirst gleich weitergeleitet …"}</p>
    ${gpsButtons}<noscript><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}"></noscript></div>
    <script src="${script}"></script>`
  );
}
function privacyPage(text) {
  const body = text && text.trim() ? escapeHtml(text).replace(/\n/g, "<br>") : "Datenschutzinformationen werden noch ergänzt.";
  return SHELL("Datenschutz", `<div class="card" style="text-align:left;max-width:640px"><h1>Datenschutz</h1><p>${body}</p></div>`);
}
module.exports = { notFoundPage, interstitialPage, privacyPage, trashedPage };
