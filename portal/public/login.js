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
      // Wer die Mail am Handy öffnet, meldet sich hier mit dem Code an (Nahtstellen R3).
      showCodeForm(false);
    } catch {
      window.stackDialog.error("Die Anfrage ist fehlgeschlagen. Bitte die Internetverbindung prüfen und erneut versuchen.");
    } finally {
      submitBtn.removeAttribute("aria-busy");
      submitBtn.disabled = false;
    }
  });

  // Code statt Link (Nahtstellen R3): der Link gilt nur in diesem Browser. Wer ihn auf einem
  // anderen Gerät geöffnet hat, gibt hier den 6-stelligen Code aus derselben Mail ein.
  const codeToggle = document.getElementById("code-toggle");
  const codeToggleLine = document.getElementById("code-toggle-line");
  const codeForm = document.getElementById("code-form");
  const codeInput = document.getElementById("login-code");
  const codeError = document.getElementById("code-error");
  const codeBtn = document.getElementById("code-submit");

  function showCodeForm(focus) {
    codeForm.hidden = false;
    codeToggleLine.hidden = true;
    codeToggle.setAttribute("aria-expanded", "true");
    if (focus) codeInput.focus();
  }
  codeToggle.addEventListener("click", () => showCodeForm(true));

  codeForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    codeError.textContent = "";
    const code = codeInput.value.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) {
      codeError.textContent = "Bitte die 6 Ziffern aus der E-Mail eingeben.";
      codeInput.setAttribute("aria-invalid", "true");
      codeInput.focus();
      return;
    }
    codeInput.removeAttribute("aria-invalid");
    codeBtn.setAttribute("aria-busy", "true");
    codeBtn.disabled = true;
    try {
      const res = await fetch("/api/session/code", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        location.href = "/tickets.html";
        return;
      }
      codeError.textContent = data.error || "Der Code stimmt nicht oder ist abgelaufen.";
      codeInput.setAttribute("aria-invalid", "true");
      codeInput.focus();
    } catch {
      window.stackDialog.error("Die Anfrage ist fehlgeschlagen. Bitte die Internetverbindung prüfen und erneut versuchen.");
    } finally {
      codeBtn.removeAttribute("aria-busy");
      codeBtn.disabled = false;
    }
  });
})();
