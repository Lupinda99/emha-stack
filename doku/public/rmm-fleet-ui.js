// rmm-fleet-ui.js — RMM-Reiter und Zustands-Zeichen des Geräte-Lagebilds (Auftrag 2026-09-28).
//
// Die Reiterleiste über allen RMM-Seiten (Navigations-Umbau Welle 2): Lagebild | Alarme |
// Globale Einstellungen (bis 2026-09-29 „Konfiguration", Adresse #/rmm/konfiguration unverändert). RMM oben ist nur noch kundenübergreifend; alles je Kunde liegt beim Kunden.
//
// Seit der Abschluss-Fixrunde (D1) gibt es im Lagebild EINE Geräteliste (device-file-ui.js,
// renderAllDevicesList) mit Spalte „Zustand" aus lib/rmm-fleet.js; die frühere Flottentabelle
// „Zustand (mit Agent)" ist darin aufgegangen. Hier bleibt das Zustands-Zeichen (Wort + Zeichen).

function rmmTabsHtml(active) {
  const tabs = [
    { key: "lagebild", label: "Lagebild", href: "#/rmm" },
    { key: "alarme", label: "Alarme", href: "#/rmm/alarme" },
    // Alles Einstellbare (rmm-admin-ui.js, Seitenleiste).
    can("rmm.view") && { key: "konfiguration", label: "Globale RMM-Einstellungen", href: "#/rmm/konfiguration" },
  ].filter(Boolean);
  return `<nav class="tabs rmm-tabs" aria-label="RMM-Bereiche">${tabs
    .map((t) => `<a class="tab-btn${t.key === active ? " active" : ""}" href="${t.href}"${t.key === active ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}</a>`)
    .join("")}</nav>`;
}

// Setzt die Reiterleiste unter den Kopf jeder RMM-Seite. route() meldet den aktiven Reiter; ein
// Beobachter setzt die Leiste auch nach einem Neuzeichnen der Seite (Alarm bestätigt, Filter
// geändert) wieder ein — so braucht keine der rund fünfzehn Ansichten eine eigene Änderung.
let rmmTabsActive = null;
let rmmTabsObserver = null;
function ensureRmmTabs() {
  if (rmmTabsActive === null || !window.location.hash.startsWith("#/rmm")) return;
  const head = view.querySelector(":scope > .view-header");
  if (head && !view.querySelector(".rmm-tabs")) head.insertAdjacentHTML("afterend", rmmTabsHtml(rmmTabsActive));
}
function withRmmTabs(active, rendering) {
  rmmTabsActive = active;
  // Seitenleiste der Globalen RMM-Einstellungen (rmm-admin-ui.js) nur, wenn withRmmAdmin sie gleich wieder setzt.
  if (typeof rmmAdminActive !== "undefined") rmmAdminActive = null;
  if (!rmmTabsObserver) {
    rmmTabsObserver = new MutationObserver(ensureRmmTabs);
    rmmTabsObserver.observe(view, { childList: true });
  }
  return Promise.resolve(rendering).then((result) => { ensureRmmTabs(); return result; });
}

const FLEET_STATE = {
  offline: { word: "Offline", sign: "✕", badge: "badge-danger" },
  critical: { word: "Kritisch", sign: "!", badge: "badge-danger" },
  warning: { word: "Warnung", sign: "!", badge: "badge-warn" },
  ok: { word: "In Ordnung", sign: "✓", badge: "badge-ok" },
};

function fleetStateHtml(i) {
  const s = FLEET_STATE[i.state] || FLEET_STATE.ok;
  return `<span class="badge ${s.badge}">${s.sign} ${s.word}</span>${i.inMaintenance ? ` <span class="badge badge-info">‖ Wartung</span>` : ""}`;
}

