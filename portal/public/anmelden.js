// Bestätigungsseite des Magic-Links (Spec §2.1 Punkt 5). Der Token steht NUR im Fragment
// (location.hash) -- er erreicht so nie den Server per GET, keinen Accesslog, keinen Referer.
// Ein GET auf diese Seite verbraucht nichts; erst der Klick auf "Anmelden" löst POST /api/session
// aus. Vorher zeigt POST /api/session/preview Name und Firma, ohne den Token zu verbrauchen.
"use strict";
(function () {
  const logo = document.getElementById("portal-it-logo");
  if (logo) {
    logo.addEventListener("load", () => { logo.hidden = false; });
    logo.addEventListener("error", () => { logo.hidden = true; });
  }

  const loading = document.getElementById("state-loading");
  const previewState = document.getElementById("state-preview");
  const errorState = document.getElementById("state-error");
  const errorText = document.getElementById("error-text");

  function showError(message) {
    loading.hidden = true;
    previewState.hidden = true;
    errorState.hidden = false;
    if (message) errorText.textContent = message;
  }

  const match = location.hash.match(/(?:^|[#&])t=([^&]+)/);
  const token = match ? decodeURIComponent(match[1]) : "";
  // Der Token soll auch nicht in der Browser-Chronik/Adresszeile herumliegen, sobald wir ihn
  // gelesen haben -- die Seite braucht ihn ab jetzt nur noch im Speicher (Variable oben).
  if (token) history.replaceState(null, "", location.pathname);

  if (!token) {
    showError();
  } else {
    fetch("/api/session/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return showError(data.error);
        loading.hidden = true;
        previewState.hidden = false;
        document.getElementById("preview-name").textContent = data.name || "";
        document.getElementById("preview-customer").textContent = data.customerName || "";
        document.getElementById("confirm-btn").addEventListener("click", async () => {
          const btn = document.getElementById("confirm-btn");
          btn.disabled = true;
          btn.setAttribute("aria-busy", "true");
          try {
            const r = await fetch("/api/session", {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({ token }),
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) return showError(d.error);
            location.href = "/tickets.html";
          } catch {
            showError("Die Anfrage ist fehlgeschlagen. Bitte erneut versuchen.");
            btn.disabled = false;
            btn.removeAttribute("aria-busy");
          }
        });
      })
      .catch(() => showError("Die Anfrage ist fehlgeschlagen. Bitte erneut versuchen."));
  }
})();
