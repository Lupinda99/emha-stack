// Fuss des Portals (Audit TK-02): Absender, Telefon, Impressum und Datenschutz -- die Angaben des IT-Betriebs
// aus den Firmendaten (Reiter "Unternehmen" in settings), die das Portal selbst ueber /api/public-config
// liefert (das seinerseits settings ueber einen engen, per Dienst-Token gesicherten Pfad fragt) --
// keine Anmeldung noetig, erscheint also auch vor der Anmeldung. Absender ist bevorzugt der Firmenname
// aus den Firmendaten, nur ersatzweise der Name aus header.js (BRAND_NAME der Umgebung).
// Jeder Teil erscheint nur, wenn es ihn wirklich gibt: ohne Angabe (oder bei jeder Stoerung) bleibt er
// weg, nie ein toter Link und nie ein Platzhalter.
"use strict";
(function () {
  const footer = document.getElementById("app-footer");
  const sender = document.getElementById("app-footer-sender");
  const senderName = document.getElementById("app-footer-name");
  const phone = document.getElementById("app-footer-phone");
  const imprint = document.getElementById("app-footer-imprint");
  const privacy = document.getElementById("app-footer-privacy");
  if (!footer || !privacy) return;

  const text = (v) => (typeof v === "string" ? v.trim() : "");

  function render(data) {
    const d = data && typeof data === "object" ? data : {};
    const brand = window.portalBrand && window.portalBrand.name;
    const name = text(d.name) || text(brand);
    if (senderName) senderName.textContent = name;
    if (sender) sender.hidden = !name;
    let any = !!name;

    const phoneText = text(d.phone);
    // tel:-Ziel nur aus Ziffern und fuehrendem Plus; angezeigt wird die Schreibweise der Firmendaten.
    const dial = phoneText.replace(/[^0-9+]/g, "").replace(/(?!^)\+/g, "");
    if (phone && phoneText && /[0-9]/.test(dial)) {
      phone.href = `tel:${dial}`;
      phone.textContent = phoneText;
      phone.hidden = false;
      any = true;
    }

    const imprintUrl = text(d.imprintUrl);
    if (imprint && /^https?:\/\//i.test(imprintUrl)) {
      imprint.href = imprintUrl;
      imprint.hidden = false;
      any = true;
    }

    const privacyUrl = text(d.privacyUrl);
    if (/^https?:\/\//i.test(privacyUrl)) {
      privacy.href = privacyUrl;
      privacy.hidden = false;
      any = true;
    }

    footer.hidden = !any;
  }

  // Die Antwort holt header.js einmal je Seite (window.portalBrand.config); ohne header.js eine eigene Anfrage.
  const shared = window.portalBrand && typeof window.portalBrand.config === "function" ? window.portalBrand.config() : null;
  (shared ||
    fetch("/api/public-config", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)) // settings/Portal nicht erreichbar -- nur der Absender aus der Umgebung bleibt.
    .then(render);
})();
