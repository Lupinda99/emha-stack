// Kopf des Portals (Audit 2026-12-16 TK-02): zeigt das hochgeladene Logo des IT-Betriebs, sonst
// immer dessen Namen -- nie eine leere Leiste. Der Name kommt aus window.stackBrand (/shared/brand.js,
// aus BRAND_NAME der Umgebung), nie aus dem Code. /shared/links.js lässt das Portal-Caddyfile nicht
// durch, deshalb löst diese Datei data-brand="name" selbst auf. Der Name steht ohne Logo und bei
// einem Logo, das nicht lädt (204/Fehler), im Kopf; footer.js nutzt window.portalBrand ebenfalls.
// Seit Welle 5 (Portal-Kopf): Steht in den Firmendaten (settings › Unternehmen, über /api/public-config) ein Firmenname,
// zeigt der Kopf DEN (und er ist der Name zum Logo); BRAND_NAME bleibt der Rückfall, bis die Antwort da ist und wenn
// settings nicht antwortet. Die Antwort wird einmal geholt und an footer.js weitergereicht (window.portalBrand.config).
"use strict";
(function () {
  function brandName() {
    const env = window.stackBrand && typeof window.stackBrand === "object" ? window.stackBrand : {};
    const named = (env.name && String(env.name).trim()) || (env.domain && String(env.domain).trim());
    if (named) return named;
    // Wie links.js: ohne Umgebungswert die Basisdomain aus dem Hostnamen (portal.kunde.de -> kunde.de).
    const labels = String(location.hostname || "").split(".");
    return labels.length > 1 ? labels.slice(1).join(".") : "";
  }

  // Sie-Fassung der Fehlertexte (friendlyFetchError): <html data-formal> auf jeder Portalseite, shared/dialog.js wählt sie.

  const name = brandName();

  // Titelschema „<Seitentitel> · <Marke>“ (Playbook 7f): /shared/links.js (stack.pageTitle) steht dem Portal nicht zur Verfügung,
  // deshalb dieselbe Regel hier. Die Seiten setzen ihren Titel wie bisher (statisch im Markup oder per document.title = …);
  // header.js hängt die Marke an, auch bei später gesetzten Titeln – nie doppelt, ohne Marke bleibt der Titel unverändert.
  function pageTitle(title) {
    const t = String(title == null ? "" : title).replace(/\s+/g, " ").trim();
    if (!name) return t;
    if (!t) return name;
    if (t === name || t.endsWith(" · " + name)) return t;
    return t + " · " + name;
  }
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  let configPromise = null;
  // Einmal je Seite; nie ein Fehler: ohne Antwort (settings fehlt, Netz, 429) ist es null.
  function config() {
    if (!configPromise) {
      configPromise =
        typeof fetch === "function"
          ? Promise.resolve()
              .then(() => fetch("/api/public-config", { headers: { Accept: "application/json" } }))
              .then((res) => (res && res.ok ? res.json() : null))
              .catch(() => null)
          : Promise.resolve(null);
    }
    return configPromise;
  }
  window.portalBrand = Object.freeze({ name, pageTitle, config });
  if (typeof document.querySelector === "function" && typeof MutationObserver === "function") {
    const titleEl = document.querySelector("title");
    const apply = () => {
      const next = pageTitle(document.title);
      if (next && next !== document.title) document.title = next;
    };
    if (titleEl) {
      apply();
      new MutationObserver(apply).observe(titleEl, { childList: true, characterData: true, subtree: true });
    }
  }

  document.querySelectorAll("[data-brand=\"name\"]").forEach((node) => { node.textContent = name; });

  const logo = document.getElementById("portal-it-logo");
  const nameEl = document.getElementById("portal-brand-name");
  if (!nameEl) return;
  // Angezeigter Name: BRAND_NAME bzw. Basisdomain, ersetzt durch den Firmennamen aus den Firmendaten, sobald der da ist.
  let shown = name;
  // "logo" (Bild steht), "name" (Name statt Bild) oder noch offen: der Firmenname kommt manchmal vor dem Bild an.
  let mode = "";
  function showLogo() {
    mode = "logo";
    if (logo) { logo.alt = shown; logo.hidden = false; }
    nameEl.hidden = true;
  }
  function showName() {
    mode = "name";
    if (logo) logo.hidden = true;
    nameEl.hidden = !shown;
    // Ohne Namen auch den Trenner danach ausblenden, sonst steht „/ Kundenportal“ im Kopf.
    const sep = nameEl.nextElementSibling;
    if (sep && sep.classList && sep.classList.contains("sep")) sep.hidden = !shown;
  }
  // Firmenname aus den Firmendaten ersetzt den Namen der Umgebung im Kopf (Name, Logo-Alt, Trenner), sobald er da ist.
  config().then((d) => {
    const company = text(d && d.name);
    if (!company) return;
    shown = company;
    nameEl.textContent = company;
    if (logo) logo.alt = company;
    if (mode === "name") showName();
  });

  if (!logo) {
    showName();
  } else if (logo.complete) {
    // Das Bild kann schon fertig (oder gescheitert) sein, bevor dieses Skript läuft.
    if (logo.naturalWidth > 0) showLogo(); else showName();
  } else {
    logo.addEventListener("load", showLogo);
    logo.addEventListener("error", showName);
  }
})();
