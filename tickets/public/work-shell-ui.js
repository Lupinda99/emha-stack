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
    // Symbole: Namen aus dem gemeinsamen Satz (shared/icons.js), die Leiste zeichnet sie selbst.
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
        // Ticket in den Papierkorb gelegt oder endgültig gelöscht: Favoriten und „Zuletzt besucht“ zeigen es nicht weiter.
        const gone = (method === "DELETE" && /^\/api\/tickets\/\d+(\?|$)/.test(url)) || (method === "POST" && /^\/api\/tickets\/\d+\/purge(\?|$)/.test(url));
        p.then((res) => {
          if (!res || !res.ok) return;
          if (gone && typeof shell.reloadLists === "function") shell.reloadLists();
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
