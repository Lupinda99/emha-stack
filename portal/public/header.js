// Kopf des Portals (Audit 2026-12-16 TK-02): zeigt das hochgeladene Logo des IT-Betriebs, sonst
// immer dessen Namen -- nie eine leere Leiste. Der Name kommt aus window.stackBrand (/shared/brand.js,
// aus BRAND_NAME der Umgebung), nie aus dem Code. /shared/links.js lässt das Portal-Caddyfile nicht
// durch, deshalb löst diese Datei data-brand="name" selbst auf. Der Name steht ohne Logo und bei
// einem Logo, das nicht lädt (204/Fehler), im Kopf; footer.js nutzt window.portalBrand ebenfalls.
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

  // Das Portal ist eine Endkundenseite: die Standardtexte von friendlyFetchError (shared/dialog.js) duzen,
  // hier gelten sie in der Sie-Fassung. Die Tabelle wird zur Laufzeit gelesen, das Überschreiben wirkt also
  // für jeden späteren Aufruf (common.js api()).
  const FORMAL = {
    network: "Keine Verbindung zum Server – oder Ihre Anmeldung ist abgelaufen. Bitte laden Sie die Seite neu und versuchen Sie es noch einmal.",
    session: "Ihre Anmeldung ist abgelaufen. Bitte laden Sie die Seite neu und melden Sie sich erneut an.",
    restart: "Der Dienst startet gerade neu oder ist kurz nicht erreichbar. Bitte versuchen Sie es in einigen Sekunden noch einmal.",
    forbidden: "Dafür fehlen Ihnen die Rechte.",
    tooMany: "Zu viele Anfragen in kurzer Zeit. Bitte warten Sie einen Moment und versuchen Sie es dann noch einmal.",
    server: (status) => `Der Server hat einen Fehler gemeldet (${status}). Bitte versuchen Sie es noch einmal; bleibt es dabei, melden Sie sich bei uns.`,
    unexpected: "Etwas ist schiefgelaufen. Bitte laden Sie die Seite neu; bleibt es dabei, melden Sie sich bei uns.",
  };
  if (window.friendlyFetchError && window.friendlyFetchError.TEXT) Object.assign(window.friendlyFetchError.TEXT, FORMAL);

  const name = brandName();
  window.portalBrand = Object.freeze({ name });

  document.querySelectorAll("[data-brand=\"name\"]").forEach((node) => { node.textContent = name; });

  const logo = document.getElementById("portal-it-logo");
  const nameEl = document.getElementById("portal-brand-name");
  if (!nameEl) return;
  function showLogo() {
    if (logo) { logo.alt = name; logo.hidden = false; }
    nameEl.hidden = true;
  }
  function showName() {
    if (logo) logo.hidden = true;
    nameEl.hidden = !name;
    // Ohne Namen auch den Trenner danach ausblenden, sonst steht „/ Kundenportal“ im Kopf.
    const sep = nameEl.nextElementSibling;
    if (sep && sep.classList && sep.classList.contains("sep")) sep.hidden = !name;
  }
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
