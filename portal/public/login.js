// Anmeldeseite: nur die E-Mail-Adresse, keine weitere Auskunft. Die Antwort ist absichtlich immer
// gleich (Spec §2.1) -- diese Seite unterscheidet nie "kennen wir" von "kennen wir nicht".
"use strict";
(function () {
  const logo = document.getElementById("portal-it-logo");
  if (logo) {
    logo.addEventListener("load", () => { logo.hidden = false; });
    logo.addEventListener("error", () => { logo.hidden = true; });
  }

  const form = document.getElementById("login-form");
  const emailInput = document.getElementById("email");
  const emailError = document.getElementById("email-error");
  const submitBtn = document.getElementById("login-submit");
  const result = document.getElementById("login-result");

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    emailError.textContent = "";
    const email = emailInput.value.trim();
    if (!email || !email.includes("@")) {
      emailError.textContent = "Bitte eine gültige E-Mail-Adresse eingeben.";
      emailInput.setAttribute("aria-invalid", "true");
      emailInput.focus();
      return;
    }
    emailInput.removeAttribute("aria-invalid");
    submitBtn.setAttribute("aria-busy", "true");
    submitBtn.disabled = true;
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));
      result.textContent = data.message || "Wenn die Adresse bei uns hinterlegt ist, kommt in wenigen Minuten eine E-Mail mit einem Anmeldelink.";
      result.hidden = false;
      form.hidden = true;
    } catch {
      window.stackDialog.error("Die Anfrage ist fehlgeschlagen. Bitte die Internetverbindung prüfen und erneut versuchen.");
    } finally {
      submitBtn.removeAttribute("aria-busy");
      submitBtn.disabled = false;
    }
  });
})();
