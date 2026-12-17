const { escapeHtml, BRAND_NAME } = require("./util");
// `extraHead` (Ausbau 2026-09-24 Paket H): zusaetzliche <head>-Elemente wie og:*-Tags — nur der
// og-Vorschau-Seite eigen, alle anderen Seiten lassen das Argument weg.
const SHELL = (title, body, extraHead = "") => `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)} · ${escapeHtml(BRAND_NAME)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/shared/tokens.css">
<script src="/shared/icons.js"></script>
${extraHead}
<style>body{font-family:system-ui,sans-serif;background:#0b0b0c;color:#eee;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1rem}
.page{display:flex;flex-direction:column;align-items:center;gap:1rem}
.card{max-width:420px;text-align:center;background:#161618;border:1px solid #2a2a2d;border-radius:14px;padding:1.75rem}
h1{font-size:1.15rem;margin:0 0 .5rem}p{color:#aaa;font-size:.92rem;line-height:1.5}
button,.primary{display:block;width:100%;margin-top:.9rem;padding:.7rem 1rem;border-radius:8px;border:none;font-size:.95rem;font-weight:600;cursor:pointer;font-family:inherit;box-sizing:border-box}
.primary{background:#e07b39;color:#fff;text-decoration:none;text-align:center}.ghost{background:transparent;color:#999;border:1px solid #333}
input[type=password],input[type=text]{width:100%;box-sizing:border-box;padding:.65rem .8rem;margin-top:.6rem;border-radius:8px;border:1px solid #333;background:#0e0e10;color:#eee;font-size:.95rem;font-family:inherit}
.field-error{color:#e2745a;font-size:.85rem;margin:.5rem 0 0}
.og-image{max-width:100%;border-radius:10px;margin:.5rem 0 0;display:block}
.brand-footer{font-size:.75rem;color:#555}</style></head><body><div class="page">${body}<p class="brand-footer">${escapeHtml(BRAND_NAME)}</p></div></body></html>`;

// H1 steht ab hier vor der .card statt darin (Re-Audit R4/D4: kein <h1> in .card, Bauregel 5) —
// diese Seiten haben keine App-Shell und darum kein .view-header, aber die H1-in-Karte-Regel gilt
// unabhängig davon; die eigene (dunkle, zentrierte) Optik von SHELL() bleibt unverändert.
function notFoundPage() {
  return SHELL("Link nicht gefunden", `<h1>Link nicht gefunden</h1><div class="card"><p>Dieser Kurzlink existiert nicht (mehr) oder ist abgelaufen.</p></div>`);
}
// Öffentlicher Träger eines Kunden im zentralen Papierkorb (lib/customer-trash.js): 404 mit Hinweis.
function trashedPage() {
  return SHELL("Kunde im Papierkorb", `<h1>Nicht verfügbar</h1><div class="card"><p>Kunde im Papierkorb – dieser Inhalt ist derzeit deaktiviert.</p></div>`);
}
// Ablaufdatum erreicht ODER Klick-Limit erschöpft (Ausbau 2026-09-24 Paket H): eine freundliche
// Seite statt der Weiterleitung, eigens vom "existiert nicht"-Fall unterschieden.
function expiredPage() {
  return SHELL("Link abgelaufen", `<h1>Link abgelaufen</h1><div class="card"><p>Dieser Kurzlink ist nicht mehr gültig — entweder ist das Ablaufdatum erreicht oder die Höchstzahl an Klicks ist ausgeschöpft.</p></div>`);
}
// Passwortgeschützter Link (Paket H): `error` ist "wrong" (falsches Passwort) oder "limited" (zu
// viele Versuche); ohne Angabe die erste Anzeige. Kein Inline-Skript — ein reines <form method=post>.
function passwordPage(code, { error } = {}) {
  const msg =
    error === "wrong" ? `<p class="field-error">Falsches Passwort.</p>`
    : error === "limited" ? `<p class="field-error">Zu viele Versuche. Bitte in einigen Minuten erneut versuchen.</p>`
    : "";
  return SHELL(
    "Passwortgeschützter Link",
    `<h1>Passwortgeschützt</h1>
    <div class="card"><p>Dieser Link erfordert ein Passwort.</p>
    <form method="post" action="/${escapeHtml(code)}/unlock">
      <input type="password" name="password" autocomplete="off" required autofocus>
      ${msg}
      <button class="primary" type="submit">Weiter</button>
    </form></div>`
  );
}
// Vorschau für Crawler/Linkvorschauen (Slack, Teams, WhatsApp, Mail-Scanner …), erkannt über
// lib/ua.js#detectBot: og:*-Tags statt eines 302. Menschliche Besucher sehen diese Seite nie — sie
// bekommen weiterhin die direkte Weiterleitung (routes/public.js).
function ogPreviewPage({ target, title, description, image }) {
  const t = title || "Weiterleitung";
  const head =
    `<meta property="og:type" content="website"><meta property="og:title" content="${escapeHtml(t)}">` +
    (description ? `<meta property="og:description" content="${escapeHtml(description)}">` : "") +
    (image ? `<meta property="og:image" content="${escapeHtml(image)}">` : "") +
    `<meta property="og:url" content="${escapeHtml(target)}">` +
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`;
  const body =
    `<h1>${escapeHtml(t)}</h1><div class="card">` +
    (description ? `<p>${escapeHtml(description)}</p>` : "") +
    (image ? `<img class="og-image" src="${escapeHtml(image)}" alt="">` : "") +
    `<a class="primary" href="${escapeHtml(target)}" rel="noopener">Weiter zum Ziel</a></div>`;
  return SHELL(t, body, head);
}
function interstitialPage({ target, token, mode }) {
  const gpsButtons =
    mode === "gps"
      ? `<button class="primary" id="allow">Standort freigeben &amp; weiter</button><button class="ghost" id="skip">Ohne Standort fortfahren</button>`
      : ``;
  const script = mode === "gps" ? "/gps-redirect.js" : "/interstitial.js";
  return SHELL(
    "Weiterleitung …",
    `<h1>Weiterleitung …</h1>
    <div class="card" id="go-card" data-target="${escapeHtml(target)}" data-token="${escapeHtml(token)}" data-mode="${escapeHtml(mode || "beacon")}">
    <p>${mode === "gps" ? "Dieser Link möchte deinen ungefähren Standort abrufen, bevor du weitergeleitet wirst. Du kannst das ablehnen und trotzdem fortfahren." : "Du wirst gleich weitergeleitet …"}</p>
    ${gpsButtons}<noscript><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}"></noscript></div>
    <script src="${script}"></script>`
  );
}
function privacyPage(text) {
  const body = text && text.trim() ? escapeHtml(text).replace(/\n/g, "<br>") : "Datenschutzinformationen werden noch ergänzt.";
  return SHELL("Datenschutz", `<h1>Datenschutz</h1><div class="card" style="text-align:left;max-width:640px"><p>${body}</p></div>`);
}
module.exports = { notFoundPage, interstitialPage, privacyPage, trashedPage, expiredPage, passwordPage, ogPreviewPage };
