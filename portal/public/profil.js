// Mein Profil (Tiefe-Runde portal-inhalte): Name, Telefon, Mobil und Mail-Benachrichtigungen
// ändern. E-Mail-Adresse und Zugangsumfang sind hier nur zu sehen -- geändert werden sie von uns
// (die Adresse ist der Anmeldeweg). customers prüft jede Änderung selbst.
"use strict";
(function () {
  const C = window.portalCommon;
  const ACCESS = { all: "Alle Vorgänge Ihres Unternehmens", own: "Ihre eigenen Vorgänge" };
  const form = document.getElementById("profile-form");
  const submit = document.getElementById("profile-submit");

  function setError(id, message) {
    const el = document.getElementById(id);
    el.textContent = message || "";
    el.hidden = !message;
  }

  function fill(p) {
    document.getElementById("pf-company").textContent = p.customerName || "—";
    document.getElementById("pf-email").textContent = p.email || "—";
    document.getElementById("pf-access").textContent = ACCESS[p.access] || "—";
    document.getElementById("pf-name").value = p.name || "";
    document.getElementById("pf-phone").value = p.phone || "";
    document.getElementById("pf-mobile").value = p.mobile || "";
    document.getElementById("pf-notify").checked = p.notify !== false;
  }

  async function load() {
    const r = await C.api("GET", "/api/profil");
    document.getElementById("loading").hidden = true;
    if (!r.ok) {
      window.stackDialog.error(r.data.error || "Ihr Profil ist gerade nicht erreichbar.");
      return;
    }
    fill(r.data);
    document.getElementById("profile").hidden = false;
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    setError("profile-error", "");
    setError("pf-name-error", "");
    const name = document.getElementById("pf-name").value.trim();
    if (!name) {
      setError("pf-name-error", "Bitte geben Sie Ihren Namen an.");
      document.getElementById("pf-name").focus();
      return;
    }
    submit.disabled = true;
    submit.classList.add("is-busy");
    try {
      const r = await C.api("PATCH", "/api/profil", {
        name,
        phone: document.getElementById("pf-phone").value.trim(),
        mobile: document.getElementById("pf-mobile").value.trim(),
        notify: document.getElementById("pf-notify").checked,
      });
      if (!r.ok) throw new Error(r.data.error || `Fehler (${r.status})`);
      const nameEl = document.getElementById("portal-user-name");
      if (nameEl && r.data.name) nameEl.textContent = r.data.name;
      window.stackDialog.notice(r.data.changed && r.data.changed.length ? "Ihre Angaben sind gespeichert." : "Es gab nichts zu ändern.");
    } catch (err) {
      setError("profile-error", err.message);
    } finally {
      submit.disabled = false;
      submit.classList.remove("is-busy");
    }
  });

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
