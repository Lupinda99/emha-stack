// Datenschutz-Link im Fuss (Bugfix 2026-09-24): liest die im Reiter "Unternehmen" hinterlegte
// URL ueber das Portal selbst (/api/public-config, das seinerseits settings ueber einen engen,
// PORTAL_API_SECRET-gesicherten Pfad fragt) -- keine Anmeldung noetig, erscheint also auch auf
// den Seiten vor der Anmeldung. Ohne URL oder bei jeder Stoerung bleibt der Fuss einfach leer.
"use strict";
(function () {
  const footer = document.getElementById("app-footer");
  const link = document.getElementById("app-footer-privacy");
  if (!footer || !link) return;
  fetch("/api/public-config", { headers: { Accept: "application/json" } })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const url = data && typeof data.privacyUrl === "string" ? data.privacyUrl : "";
      if (!url) return;
      link.href = url;
      footer.hidden = false;
    })
    .catch(() => {
      // settings/Portal nicht erreichbar -- der Fuss bleibt einfach leer.
    });
})();
