// Gemeinsame Hilfen für die angemeldeten Seiten (tickets.html, ticket.html). Kein Framework, keine
// Vorlagen-Engine -- jeder Text geht über textContent, nie über innerHTML mit Nutzerdaten (Spec §5,
// "Rendering von Ticketinhalten nur als Text").
"use strict";
window.portalCommon = (function () {
  let me = null;

  async function api(method, url, body) {
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && me && me.csrfToken) headers["X-Portal-CSRF"] = me.csrfToken;
    const res = await fetch(url, { method, headers, credentials: "same-origin", body: body !== undefined ? JSON.stringify(body) : undefined });
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    return { status: res.status, ok: res.ok, data };
  }

  // Wie api(), aber als multipart/form-data (Schritt 3: neues Ticket/Antwort mit Anhängen) -- kein
  // JSON-Header, kein JSON.stringify, sonst dieselbe CSRF-Handhabung.
  async function apiUpload(method, url, fields, files) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields || {})) if (value != null) form.append(key, value);
    for (const f of files || []) form.append("files", f, f.name);
    const headers = { Accept: "application/json" };
    if (me && me.csrfToken) headers["X-Portal-CSRF"] = me.csrfToken;
    const res = await fetch(url, { method, headers, credentials: "same-origin", body: form });
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    return { status: res.status, ok: res.ok, data };
  }

  // Lädt die eigene Sitzung; bei 401 zurück zur Anmeldung (nicht angemeldet oder Zugang entzogen).
  async function requireMe() {
    const r = await api("GET", "/api/me");
    if (r.status === 401) {
      location.href = "/";
      return null;
    }
    if (!r.ok) {
      window.stackDialog.error("Der Kundenstamm ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.");
      return null;
    }
    me = r.data;
    renderHeader();
    return me;
  }

  function renderHeader() {
    const nameEl = document.getElementById("portal-user-name");
    const customerEl = document.getElementById("portal-customer-name");
    if (nameEl) nameEl.textContent = me.name || "";
    if (customerEl) customerEl.textContent = me.customerName || "";
    const logo = document.getElementById("portal-customer-logo");
    if (logo) {
      logo.src = "/logo/kunde";
      logo.onerror = () => { logo.hidden = true; };
      logo.onload = () => { logo.hidden = false; };
    }
    const logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", () => logout(false));
    const logoutAllBtn = document.getElementById("logout-all-btn");
    if (logoutAllBtn) logoutAllBtn.addEventListener("click", () => logout(true));
  }

  async function logout(everywhere) {
    if (everywhere) {
      const ok = await window.stackDialog.confirm("Auf allen Geräten abmelden? Dort muss dann neu ein Anmeldelink angefordert werden.", { title: "Überall abmelden" });
      if (!ok) return;
    }
    await api("POST", everywhere ? "/api/logout-all" : "/api/logout");
    location.href = "/";
  }

  return { api, apiUpload, requireMe, logout };
})();
