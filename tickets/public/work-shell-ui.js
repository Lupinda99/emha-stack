// work-shell-ui.js — Arbeitsfläche des Service Desk (Tickets-Leiste, Paket R, 2026-09-30).
//
// Dünne Konfiguration des gemeinsamen Motors shared/work-shell.js; Logik steht in work-shell-map.js. Lädt nach
// app.js (nutzt dessen api, can, PAGES, appReady, contextCustomerId, lastListHash, todayIso):
//   1. Seitenleiste #work-side: Mir zugewiesen · Meine Gruppen · Alle Tickets · Nicht zugewiesen · SLA gerissen
//      (mit Zahlen), Projekte · Angebote · Serviceverträge · Auswertung (je Recht), Gruppen Ansichten (nur wenn
//      saved-views.js sidebarViewItems() liefert) · Favoriten (Tickets mit Stern) · Zuletzt besucht (zuletzt
//      geöffnete Tickets), unten Einstellungen. Einklappbar, Schublade unter 900 px (Motor).
//   2. Zahlen: EINE Anfrage /api/dashboard (mit demselben Kundenfilter wie die Liste: contextCustomerId), höchstens
//      einmal je 30 s, nach eigenen Änderungen (jede ändernde Anfrage an /api/…) und beim Wechsel des Kundenfilters.
//      Dieselben Zahlen füllen die Statuszeile „Heute geplant · Heute erfasst“ im Kopf (window.ticketsCounts,
//      Ereignis tickets:counts).
//   3. Breite: main#main trägt page-work auf Liste, Akte, Board und Planung, sonst page-full.
//   4. Stern button.fav-star[data-fav="ticket:<id>"] (Kopf der Akte), Verlauf beim Öffnen einer Akte.
// Ereignis tickets:views-changed (saved-views.js nach Speichern/Umbenennen/Löschen einer Ansicht) baut die Gruppe
// Ansichten neu. Fehlt die Serverseite (alter Stand), bleibt alles still.
(function () {
  "use strict";
  const M = window.ticketsWorkShell;
  const W = window.stackWorkShell;
  const main = document.getElementById("main");
  if (!M || !W || !main || typeof api !== "function") return;

  // Symbole im Strichstil des Stacks (Inhalt des <svg viewBox="0 0 24 24">).
  const ICONS = {
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    contract: '<path d="M12 3 4 6v6c0 4.5 3.2 8.2 8 9 4.8-.8 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    ticket: '<path d="M3 9a2 2 0 0 0 0 6v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3a2 2 0 0 0 0-6V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2z"/><path d="M13 4v2M13 10v2M13 16v2"/>',
  };

  // --- Zahlen (eine Anfrage, auch für die Statuszeile im Kopf) -------------------------------------------
  let latest = null;
  let contextKnown = false;
  window.ticketsCounts = { get: () => latest, refresh: () => (shell ? shell.refreshCounts(true) : undefined) };
  async function loadCounts() {
    const d = await api(`/api/dashboard?${new URLSearchParams({ today: todayIso(), customerId: contextCustomerId || "", counts: "1" })}`);
    latest = d;
    document.dispatchEvent(new Event("tickets:counts"));
    return { mineCount: d.mineCount, groupsCount: d.groupsCount, allActiveCount: d.allActiveCount != null ? d.allActiveCount : d.openTotal, unassignedCount: d.unassignedCount, slaViolatedCount: d.slaViolatedCount, slaSoonCount: d.slaSoonCount };
  }

  const shell = W.init({
    main,
    mainClass: { work: "page-work", other: "page-full" },
    request: (method, path, body) => api(path, { method, body }),
    ready: appReady,
    cacheKey: "tickets.workSide",
    labels: { bottom: "Verwaltung" },
    icons: ICONS,
    model: (hash, state) => M.navModel({ hash, lastListHash, counts: state.counts, allowed: pageAllowed }),
    groups: [
      { key: "views", title: "Ansichten", icon: "eye", source: "items", empty: "Keine Ansichten.", show: () => typeof sidebarViewItems === "function", items: (hash) => M.viewItems(safeViewItems(), hash) },
      { key: "fav", title: "Favoriten", icon: "star", source: "favorites", empty: "Stern an einem Ticket setzen." },
      { key: "rec", title: "Zuletzt besucht", icon: "clock", source: "recent", empty: "Noch nichts besucht." },
    ],
    entry: () => ({ icon: "ticket" }),
    isWorkRoute: M.isWorkRoute,
    parseFav: M.parseFav,
    historyTarget: M.historyTarget,
    // enabled: erst zählen, wenn der Kundenkontext feststeht (eine Abfrage statt drei, keine Zahl „9“ vor der „5“)
    counts: { load: loadCounts, everyMs: 30000, key: () => String(contextCustomerId || ""), enabled: () => contextKnown },
  });
  if (!shell) return;
  customerContextReady.then(() => { contextKnown = true; shell.refreshCounts(false); });

  function safeViewItems() {
    try { return sidebarViewItems(); } catch { return []; }
  }

  // Gespeicherte Ansichten (saved-views.js): die Leiste zeigt sie erst, wenn sie geladen sind.
  document.addEventListener("tickets:views-changed", () => shell.render());
  if (typeof sidebarViewItems === "function") {
    appReady.then(async () => {
      try { await Promise.all([typeof loadTeams === "function" ? loadTeams() : null, typeof loadSavedViews === "function" ? loadSavedViews() : null]); } catch { /* Ansichten sind Komfort */ }
      shell.render();
    });
  }

  // Nach eigenen Änderungen stimmen die Zahlen nicht mehr: jede erfolgreiche ändernde Anfrage an /api/… (außer
  // den persönlichen Einstellungen der Leiste und den Zwischenständen des Autosave, X-Autosave) stößt, entprellt, eine
  // neue Abfrage an. Läuft gerade eine, merkt der Motor den Anstoß und lädt danach noch einmal.
  // Nur was die Zahlen berühren (Tickets, Zeiten, Termine, Gruppen) — nicht jede ändernde Anfrage der Shell
  // (Verlauf, Glocke, Assistent …).
  const COUNT_PATHS = /^\/api\/(tickets|time-entries|timer|appointments|teams)(\/|\?|$)/;
  const hasHeader = (h, name) => !!h && (typeof h.get === "function" ? h.get(name) != null : Object.keys(h).some((k) => k.toLowerCase() === name.toLowerCase()));
  const nativeFetch = window.fetch.bind(window);
  let bumpTimer = 0;
  window.fetch = function (input, init) {
    const p = nativeFetch(input, init);
    try {
      const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      const url = String(typeof input === "string" ? input : (input && input.url) || "").replace(location.origin, "");
      if (method !== "GET" && method !== "HEAD" && COUNT_PATHS.test(url) && !hasHeader(init && init.headers, "X-Autosave")) {
        p.then((res) => {
          if (!res || !res.ok) return;
          clearTimeout(bumpTimer);
          bumpTimer = setTimeout(() => shell.refreshCounts(true), 1200);
        }, () => {});
      }
    } catch { /* nur Komfort */ }
    return p;
  };

  // Kundenfilter der Shell: die Liste zieht mit (app.js), die Zahlen gleich — der Motor prüft den Schlüssel
  // (contextCustomerId) nach jeder Änderung der Seite; nach dem Ereignis zusätzlich gezielt, weil app.js den
  // Kunden erst asynchron auflöst.
  document.addEventListener("stack:customer", () => {
    for (const ms of [600, 1800]) setTimeout(() => shell.recheckCounts(), ms);
  });
})();
