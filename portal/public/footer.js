// Fuss des Portals: Absender (Name des IT-Betriebs aus header.js/BRAND_NAME) und Datenschutz-Link.
// Der Link kommt aus der im Reiter "Unternehmen" hinterlegten URL, die das Portal selbst
// ueber /api/public-config liefert (das seinerseits settings ueber einen engen, per Dienst-Token
// gesicherten Pfad fragt) -- keine Anmeldung noetig, erscheint also auch vor der Anmeldung.
// Jeder Teil erscheint nur, wenn es ihn wirklich gibt: ohne Name und ohne URL (oder bei jeder
// Stoerung) bleibt der Fuss leer, nie ein toter Link und nie ein Platzhalter.
"use strict";
(function () {
  const footer = document.getElementById("app-footer");
  const sender = document.getElementById("app-footer-sender");
  const link = document.getElementById("app-footer-privacy");
  if (!footer || !link) return;

  const name = window.portalBrand && window.portalBrand.name;
  if (sender && name) {
    sender.hidden = false;
    footer.hidden = false;
  }

  fetch("/api/public-config", { headers: { Accept: "application/json" } })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const url = data && typeof data.privacyUrl === "string" ? data.privacyUrl : "";
      if (!url) return;
      link.href = url;
      link.hidden = false;
      footer.hidden = false;
    })
    .catch(() => {
      // settings/Portal nicht erreichbar -- der Datenschutz-Link bleibt einfach weg.
    });
})();
