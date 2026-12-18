// Gemeinsame Hilfen für die angemeldeten Seiten (tickets.html, ticket.html). Kein Framework, keine
// Vorlagen-Engine -- jeder Text geht über textContent, nie über innerHTML mit Nutzerdaten (Spec §5,
// "Rendering von Ticketinhalten nur als Text").
"use strict";
window.portalCommon = (function () {
  let me = null;

  // Antwort immer als { status, ok, data, error }: error ist bei !ok ein verständlicher Satz (Netzfehler, abgelaufene
  // Anmeldung, Neustart des Dienstes, Text des Servers) aus friendlyFetchError (shared/dialog.js, Sie-Fassung in header.js),
  // sonst leer. Ein Netzfehler wirft nicht mehr, sondern kommt als status 0 zurück.
  async function request(url, init) {
    let res;
    try {
      res = await fetch(url, init);
    } catch (err) {
      return { status: 0, ok: false, data: {}, error: window.friendlyFetchError(err) };
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    return { status: res.status, ok: res.ok, data, error: res.ok ? "" : window.friendlyFetchError(null, res, data) };
  }

  async function api(method, url, body) {
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && me && me.csrfToken) headers["X-Portal-CSRF"] = me.csrfToken;
    return request(url, { method, headers, credentials: "same-origin", body: body !== undefined ? JSON.stringify(body) : undefined });
  }

  // Wie api(), aber als multipart/form-data (Schritt 3: neues Ticket/Antwort mit Anhängen) -- kein
  // JSON-Header, kein JSON.stringify, sonst dieselbe CSRF-Handhabung.
  async function apiUpload(method, url, fields, files) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields || {})) if (value != null) form.append(key, value);
    for (const f of files || []) form.append("files", f, f.name);
    const headers = { Accept: "application/json" };
    if (me && me.csrfToken) headers["X-Portal-CSRF"] = me.csrfToken;
    return request(url, { method, headers, credentials: "same-origin", body: form });
  }

  // Lädt die eigene Sitzung; bei 401 zurück zur Anmeldung (nicht angemeldet oder Zugang entzogen).
  async function requireMe() {
    const r = await api("GET", "/api/me");
    if (r.status === 401) {
      location.href = "/";
      return null;
    }
    if (!r.ok) {
      window.stackDialog.error(r.status === 0 || r.status >= 500 ? r.error : "Der Kundenstamm ist gerade nicht erreichbar. Bitte versuchen Sie es gleich noch einmal.");
      return null;
    }
    me = r.data;
    renderHeader();
    // P9 portal-eins: andere Skripte der Seite (z. B. tiles.js) brauchen dieselbe Sitzung, ohne
    // /api/me (und damit den Live-Check) ein zweites Mal aufzurufen.
    document.dispatchEvent(new CustomEvent("portal:me", { detail: me }));
    return me;
  }

  function renderHeader() {
    const nameEl = document.getElementById("portal-user-name");
    const customerEl = document.getElementById("portal-customer-name");
    if (nameEl) nameEl.textContent = me.name || "";
    if (customerEl) customerEl.textContent = me.customerName || "";
    const customerWrap = document.getElementById("portal-customer");
    if (customerWrap) customerWrap.hidden = !me.customerName;
    const logo = document.getElementById("portal-customer-logo");
    if (logo) {
      logo.src = "/logo/kunde";
      logo.onerror = () => { logo.hidden = true; };
      logo.onload = () => { logo.hidden = false; };
    }
    renderNav();
    const logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", () => logout(false));
    const logoutAllBtn = document.getElementById("logout-all-btn");
    if (logoutAllBtn) logoutAllBtn.addEventListener("click", () => logout(true));
  }

  // Bereichsnavigation (Tiefe-Runde portal-inhalte) oben in <main>. „Berichte & Nachweise“ und
  // „IT-Notfall“ nur für Kontakte mit Zugang „alle Tickets“ -- die Inhalte prüfen die Ziel-Apps
  // ohnehin selbst, die Navigation soll nur keine leeren Bereiche anbieten.
  // P9 portal-eins: „Status“, „Dateien“ und „Geräte“ nur, wenn der Bereich für den Kunden freigeschaltet
  // ist (me.sections aus dem Live-Check; Vorgabe aus).
  const NAV = [
    { href: "/tickets.html", label: "Vorgänge", match: ["/tickets.html", "/ticket.html", "/neues-ticket.html"] },
    { href: "/status.html", label: "Status", match: ["/status.html"], section: "status" },
    { href: "/dateien.html", label: "Dateien", match: ["/dateien.html"], section: "files" },
    { href: "/geraete.html", label: "Geräte", match: ["/geraete.html"], section: "devices" },
    { href: "/anleitungen.html", label: "Anleitungen", match: ["/anleitungen.html", "/anleitung.html"] },
    { href: "/angebote.html", label: "Angebote", match: ["/angebote.html"] },
    { href: "/berichte.html", label: "Berichte & Nachweise", match: ["/berichte.html", "/nachweis.html"], all: true },
    { href: "/notfall.html", label: "IT-Notfall", match: ["/notfall.html"], all: true },
    { href: "/profil.html", label: "Mein Profil", match: ["/profil.html"] },
  ];
  function renderNav() {
    const main = document.getElementById("main");
    if (!main || document.getElementById("portal-nav")) return;
    const nav = document.createElement("nav");
    nav.id = "portal-nav";
    nav.className = "tabs portal-nav";
    nav.setAttribute("aria-label", "Bereiche");
    for (const item of NAV) {
      if (item.all && me.access !== "all") continue;
      if (item.section && !(me.sections || []).includes(item.section)) continue;
      const a = document.createElement("a");
      a.className = "tab-btn";
      a.href = item.href;
      a.textContent = item.label;
      if (item.match.includes(location.pathname)) a.setAttribute("aria-current", "page");
      nav.appendChild(a);
    }
    main.insertBefore(nav, main.firstChild);
  }

  // Handy-Karten für Tabellen (shared/mobile.js lädt das Portal nicht): setzt data-label aus dem Tabellenkopf und die
  // Kartenrollen aus tokens.css 7c (data-card). roles = { title: "Datei", status: "Zustand" } nennt die Spaltenköpfe; ohne
  // Angabe ist die erste Spalte der Titel. Die Tabelle trägt dazu .is-cards im Markup; oberhalb 640 px ändert sich nichts.
  function cardTable(table, roles = {}) {
    const head = table && table.tHead && table.tHead.rows[0];
    if (!head) return;
    const labels = Array.from(head.cells).map((th) => {
      const only = th.children.length === 1 && th.firstElementChild.classList.contains("sr-only");
      return only ? "" : th.textContent.replace(/\s+/g, " ").trim();
    });
    const titleAt = roles.title ? labels.indexOf(roles.title) : 0;
    const statusAt = roles.status ? labels.indexOf(roles.status) : -1;
    for (const body of table.tBodies) {
      for (const row of body.rows) {
        Array.from(row.cells).forEach((cell, i) => {
          if (labels[i] && !cell.hasAttribute("data-label")) cell.setAttribute("data-label", labels[i]);
          if (i === titleAt) cell.setAttribute("data-card", "title");
          else if (i === statusAt) cell.setAttribute("data-card", "status");
        });
      }
    }
  }

  function formatDate(ms, withTime = false) {
    if (!ms) return "";
    try {
      return new Date(ms).toLocaleString("de-DE", withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" });
    } catch {
      return "";
    }
  }

  function el(tag, attrs = {}, text) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "className") node.className = v;
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    if (text != null) node.textContent = text;
    return node;
  }

  async function logout(everywhere) {
    if (everywhere) {
      const ok = await window.stackDialog.confirm("Alle Anmeldungen werden beendet, auch an anderen Geräten. Dort muss dann neu ein Anmeldelink angefordert werden.", { title: "Auf allen Geräten abmelden", confirmLabel: "Auf allen Geräten abmelden" });
      if (!ok) return;
    }
    await api("POST", everywhere ? "/api/logout-all" : "/api/logout");
    location.href = "/";
  }

  return { api, apiUpload, requireMe, logout, formatDate, el, cardTable, me: () => me };
})();
