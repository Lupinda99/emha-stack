// Domain- und Markenauflösung zur Laufzeit — die eine Stelle, an der eine App-Seite erfährt,
// unter welcher Basisdomain sie läuft und wie das Produkt heißt.
//
// Warum zur Laufzeit: die App-Seiten sind statische Dateien (express.static), in die beim Bauen
// keine Domain hineingeschrieben wird — dasselbe Image läuft auf emha.app, auf
// staging.emha.app und bei einem Kunden auf dessen eigener Domain. Früher stand
// "https://emha.app" ~11-mal in jeder index.html.
//
// Quellen, in dieser Reihenfolge:
//   1. window.stackBrand (aus /shared/brand.js, vom shared-Container aus der Umgebung gerendert:
//      DOMAIN, BRAND_NAME, BRAND_WORDMARK, BRAND_TAGLINE).
//   2. Der eigene Hostname ohne sein erstes Label (know.kunde.de → kunde.de). Das Dashboard
//      liegt auf dem Apex selbst und markiert das mit <html data-apex>.
//
// Einbindung im <head>, NACH brand.js und theme.js:
//   <script src="/shared/brand.js"></script>
//   <script src="/shared/theme.js"></script>
//   <script src="/shared/links.js"></script>
//
// Markup, das beim DOMContentLoaded gefüllt wird (und per window.stack.apply(el) für dynamisch
// gerenderte Ausschnitte):
//   <a href="#" data-link="dashboard">            → https://<domain>
//   <a href="#" data-link="profile">              → https://profile.<domain>
//   <a href="#" data-link="password">             → https://auth.<domain>/if/flow/default-password-change/
//   <a href="#" data-link="admin">                → https://auth.<domain>/if/admin/
//   <a href="#" data-link="logout">               → https://auth.<domain>/logout
//   <a href="#" data-link="account-mfa">          → Authentik-Benutzeroberfläche, Seite MFA-Geräte
//   <a href="#" data-link="account-sessions">     → Authentik-Benutzeroberfläche, Seite Sitzungen
//   <a href="#" data-link="app:know">             → https://know.<domain>
//   <span data-brand="wordmark">emha</span>       → BRAND_WORDMARK
//   <span data-brand="wordmark-suffix">.app</span>→ Rest von BRAND_NAME hinter dem Wordmark
//   <span data-brand="name">emha.app</span>       → BRAND_NAME
//   <span data-brand="tagline">…</span>           → BRAND_TAGLINE
//   <span data-brand="app">know</span>            → Name der App aus APP_NAMES („Wissen“)
//   <html data-app="doku">                         → document.title = "Dokumentation · BRAND_NAME"
//
// APP_NAMES ist die EINE Liste der Namen, wie sie überall erscheinen: Kopfzeile, Navigation,
// Werkzeugmenü, Dashboard-Kacheln, Fenstertitel (Nutzerwunsch 2026-09-25: „überall gleich nennen“).
// Die Servertabelle customers/lib/console/modules.js und die Kacheln in dashboard/index.html
// müssen dieselben Namen tragen — scripts/test/app-names.test.js prüft das in jeder CI.
// Texte für Menschen nennen eine App mit stack.appName(slug) („in Service Desk“), nie mit dem Kürzel
// („in tickets“, Zähler app-kuerzel). Servertexte: appName() aus @emha/stack-core/app-names, ein Abbild
// dieser Liste (der Server liest shared/ nicht; die CI prüft, dass beide gleich sind).
(function () {
  const brandEnv = (window.stackBrand && typeof window.stackBrand === "object") ? window.stackBrand : {};
  const root = document.documentElement;
  const isApex = root.hasAttribute("data-apex");

  function derivedDomain() {
    const host = location.hostname;
    if (isApex) return host;
    const labels = host.split(".");
    // "auth.kunde.de" → "kunde.de"; ein einzelnes Label (localhost) bleibt, wie es ist.
    return labels.length > 1 ? labels.slice(1).join(".") : host;
  }

  const domain = (brandEnv.domain && String(brandEnv.domain).trim()) || derivedDomain();
  const name = (brandEnv.name && String(brandEnv.name).trim()) || domain;
  const wordmark = (brandEnv.wordmark && String(brandEnv.wordmark).trim()) || name.split(".")[0];
  const tagline = brandEnv.tagline ? String(brandEnv.tagline) : "";
  const wordmarkSuffix = name.startsWith(wordmark) ? name.slice(wordmark.length) : "";

  const APP_NAMES = Object.freeze({
    dashboard: "Übersicht",
    customers: "Kunden",
    tickets: "Service Desk",
    doku: "Dokumentation",
    runbooks: "Runbooks",
    know: "Wissen",
    emergency: "Notfallhandbuch",
    status: "Monitoring",
    lookup: "Netzwerkanalyse",
    pass: "Passwörter",
    share: "Dateiversand",
    speak: "Ansagen",
    convert: "Umwandeln",
    labels: "Etiketten",
    go: "Kampagnen",
    sites: "Websites",
    portal: "Kundenportal",
    profile: "Mein Profil",
    settings: "Einstellungen"
  });
  function appName(slug) {
    return Object.prototype.hasOwnProperty.call(APP_NAMES, slug) ? APP_NAMES[slug] : String(slug == null ? "" : slug);
  }

  function url(app) {
    return app ? `https://${app}.${domain}` : `https://${domain}`;
  }
  const auth = url("auth");

  const LINKS = {
    dashboard: url(),
    profile: url("profile"),
    password: `${auth}/if/flow/default-password-change/`,
    admin: `${auth}/if/admin/`,
    logout: `${auth}/logout`,
    // „Mein Profil" → Sicherheit (Re-Audit S4): Authentik-Benutzeroberfläche mit der jeweiligen Seite.
    "account-mfa": `${auth}/if/user/#/settings;${encodeURIComponent('{"page":"page-mfa"}')}`,
    "account-sessions": `${auth}/if/user/#/settings;${encodeURIComponent('{"page":"page-sessions"}')}`,
    // Handbuch in der Wissensdatenbank (know/handbuch/*.md); account-menu.js hängt es in jedes Kontomenü.
    help: `${url("know")}/handbuch`,
  };

  function resolveLink(key) {
    if (Object.prototype.hasOwnProperty.call(LINKS, key)) return LINKS[key];
    if (key.startsWith("app:")) {
      const app = key.slice(4).trim();
      // Nur ein Hostlabel, nichts anderes — data-link ist Markup, aber trotzdem kein Ort für Pfade.
      if (/^[a-z0-9-]+$/i.test(app)) return url(app);
    }
    return null;
  }

  function apply(scope) {
    const el = scope || document;
    el.querySelectorAll("[data-link]").forEach((a) => {
      const target = resolveLink(a.dataset.link || "");
      if (target) a.setAttribute("href", target);
    });
    el.querySelectorAll("[data-brand]").forEach((node) => {
      switch (node.dataset.brand) {
        case "wordmark": node.textContent = wordmark; break;
        case "wordmark-suffix": node.textContent = wordmarkSuffix; break;
        case "name": node.textContent = name; break;
        case "tagline": node.textContent = tagline; break;
        case "app": node.textContent = appName(root.dataset.app); break;
        default: break;
      }
    });
  }

  // Titel, den die Seite beim Laden von links.js mitbringt. Hat die App ihn bis DOMContentLoaded schon
  // selbst gesetzt (go: „Einstellungen · Kampagnen · …" beim ersten Zeichnen), bleibt ihrer stehen.
  const titleAtLoad = document.title;
  function applyTitle() {
    if (root.hasAttribute("data-no-title")) return;
    if (document.title !== titleAtLoad) return;
    const app = root.dataset.app;
    if (isApex) document.title = name;
    else if (app) document.title = `${appName(app)} · ${name}`;
  }

  // Titel öffentlicher Seiten (Playbook 7f): „<Seitentitel> · <Marke>“ — dieselbe Regel wie pageTitle() aus
  // @emha/stack-core/http für serverseitig gerenderte Seiten. Ohne Titel nur die Marke; steht die Marke schon
  // am Ende, wird sie nicht doppelt angehängt. Eine Seite, die ihren Titel selbst setzt, trägt data-no-title.
  function pageTitle(title) {
    const t = String(title == null ? "" : title).replace(/\s+/g, " ").trim();
    if (!t) return name;
    if (t === name || t.endsWith(" · " + name)) return t;
    return t + " · " + name;
  }
  function setPageTitle(title) {
    document.title = pageTitle(title);
    return document.title;
  }

  window.stack = Object.freeze({ domain, name, wordmark, tagline, url, auth, links: LINKS, apply, applyTitle, pageTitle, setPageTitle, appNames: APP_NAMES, appName });

  function init() {
    apply(document);
    applyTitle();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
