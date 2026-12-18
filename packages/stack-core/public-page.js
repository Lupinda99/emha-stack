// Gerüst für serverseitig gerenderte Endkunden-Seiten (Abrufseiten von share/pass, später weitere): Wortmarke über der Karte,
// eine gemeinsame Karte (.public-card aus shared/tokens.css), Hell/Dunkel nach Systemeinstellung. Design-Welle 5, WZ-14.
//
// Vorher baute jede Seite ihr eigenes Gerüst mit Inline-<style> (eigener Radius, eigene Knöpfe), war immer hell und
// zeigte die Marke nur als kleinen Fußtext. Jetzt:
//
//   const { publicPageHtml } = require("@emha/stack-core/public-page");
//   res.send(publicPageHtml({ title: "Link nicht mehr gültig", body: "<h1>…</h1>…", scripts: ["/app.js"], wide: false }));
//
// Gelieferte Seite: <html lang="de" data-formal data-no-title data-theme-auto>; Kopf mit tokens.css, brand.css, Favicon,
// brand.js, theme.js (folgt prefers-color-scheme, solange niemand gewählt hat); Körper `.public-page` > `.public-brand`
// (Wortmarke, ausgeschrieben) + `.public-card` + `.public-foot`. Keine Inline-Skripte, kein Inline-Style (CSP).
//   opts.title     reiner Text, wird zu „<Titel> · <Marke>“ (pageTitle) und entschärft
//   opts.body      fertiges, schon entschärftes Markup (kommt in die Karte)
//   opts.brandName Marke, sonst BRAND_NAME/DOMAIN der Umgebung
//   opts.wide      Karte 480 statt 380 px
//   opts.scripts   Pfade (relativ, werden entschärft), nach dem Inhalt eingebunden (script src='self')
//   opts.lang      Standard „de“
// Wirft nie wegen der Marke; alle Texte sind entschärft.
"use strict";
const { brandNameOf, pageTitle, escapeHtml } = require("./http");

function publicPageHtml({ title = "", body = "", brandName, wide = false, scripts = [], lang = "de" } = {}) {
  const brand = brandName == null ? brandNameOf() : String(brandName);
  const safeLang = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(String(lang)) ? lang : "de";
  const scriptTags = (Array.isArray(scripts) ? scripts : [])
    .filter((s) => typeof s === "string" && /^\/[\w./?=&%-]*$/.test(s) && !s.includes("..") && !s.startsWith("//"))
    .map((s) => `<script src="${escapeHtml(s)}"></script>`)
    .join("\n  ");
  return `<!doctype html>
<html lang="${safeLang}" data-formal data-no-title data-theme-auto>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(pageTitle(title, brand))}</title>
<link rel="stylesheet" href="/shared/tokens.css">
<link rel="stylesheet" href="/shared/branding/brand.css">
<link rel="icon" type="image/svg+xml" href="/shared/branding/favicon.svg">
<script src="/shared/brand.js"></script>
<script src="/shared/theme.js"></script>
</head>
<body>
  <div class="public-page">
    ${brand ? `<div class="public-brand">${escapeHtml(brand)}</div>` : ""}
    <main class="public-card${wide ? " is-wide" : ""}" id="main">
      ${body}
    </main>
    ${brand ? `<footer class="public-foot">${escapeHtml(brand)}</footer>` : ""}
  </div>
  ${scriptTags}
</body>
</html>`;
}

module.exports = { publicPageHtml };
