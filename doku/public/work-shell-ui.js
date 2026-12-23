// work-shell-ui.js — Arbeitsfläche der Dokumentation (Ninja-Rahmen Welle 1, 2026-09-30; seit der Tickets-Leiste
// nur noch die Konfiguration des gemeinsamen Motors shared/work-shell.js).
//
// Lädt nach app.js (nutzt dessen api, can, loadMe) und nach work-shell-map.js (reine Logik, window.dokuWorkShell).
// Das Verhalten steht im Motor: Seitenleiste #work-side (Einklappen, Schublade unter 900 px), Stern
// button.fav-star[data-fav], Verlauf, --work-top, .health-bar > [data-w]. Hier stehen nur doku-eigene Dinge:
//   1. Einträge der Leiste: Dashboard · Geräte · Alarme (Zahl offener Alarme, höchstens einmal je 60 s) · Kunden ·
//      Konfiguration · Favoriten (Kunden, Geräte, Schränke, Räume) · Zuletzt besucht · Fristen · Änderungsverlauf · Doku-Einstellungen. RMM-Einträge nur mit Recht
//      rmm.view (work-shell-map.js navModel).
//   2. Volle Breite: main#view trägt page-work auf #/rmm… und #/kunden/:id…, sonst page-wide.
//   3. Endpunkte: /api/me/favorites, /api/me/recent, /api/me/prefs/work-side-collapsed (user-nav-routes.js).
// Fehlt die Serverseite (alter Stand), bleibt alles still: keine Favoriten, keine Meldung.
(function () {
  "use strict";
  const M = window.dokuWorkShell;
  const W = window.stackWorkShell;
  const viewEl = document.getElementById("view");
  if (!M || !W || !viewEl || typeof api !== "function") return;
  const canRmm = () => typeof can === "function" && can("rmm.view");

  // Offen + bestätigt — dieselbe Zahl wie die Kachel „Alarme“ im Lagebild (unterdrückte zählen nicht).
  async function loadAlerts() {
    const [open, ack] = await Promise.all([api("/api/rmm/alerts?limit=1&status=open"), api("/api/rmm/alerts?limit=1&status=acknowledged")]);
    const total = Number(open && open.total) + Number(ack && ack.total);
    return Number.isFinite(total) ? total : undefined;
  }

  W.init({
    main: viewEl,
    mainClass: { work: "page-work", other: "page-wide" },
    request: (method, path, body) => api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    ready: () => (typeof loadMe === "function" ? loadMe() : null),
    cacheKey: "doku.workSide",
    // Kettenglied für „Abgleich" (Agent ↔ Gerät); die übrigen Symbole liefert shared/work-shell.js.
    icons: { log: '<path d="M6 3h12v18H6z"/><path d="M9 8h6M9 12h6M9 16h4"/>', match: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
      // Schrank und Raum in Favoriten und „Zuletzt besucht“.
      rack: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M8 7h8M8 11h8M8 15h8"/>', room: '<path d="M4 20V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v15"/><path d="M3 20h18"/><path d="M8 20v-9h3v9M13 20v-9h3v9"/>' },
    // Die Alarmzahl ist rot (is-danger) und sagt „offen“; die Leiste selbst kennt nur Zahlen mit Bezeichnung.
    model: (hash, state) => {
      const m = M.navModel({ can: typeof can === "function" ? can : () => false, hash, alerts: state.counts });
      for (const it of [...m.main, ...m.bottom]) {
        if (it.count) { it.tone = "danger"; it.srPrefix = "Offen: "; it.title = `${it.label} (${it.count} offen)`; }
      }
      return m;
    },
    groups: [
      { key: "fav", title: "Favoriten", icon: "star", source: "favorites", empty: "Stern an Kunde, Gerät oder Schrank setzen." },
      { key: "rec", title: "Zuletzt besucht", icon: "clock", source: "recent", empty: "Noch nichts besucht." },
    ],
    entry: (item) => ({ icon: { device: "devices", rack: "rack", room: "room" }[item.kind] || "building" }),
    isWorkRoute: M.isWorkRoute,
    parseFav: M.parseFav,
    historyTarget: M.historyTarget,
    counts: { load: loadAlerts, everyMs: 60000, enabled: canRmm },
  });
})();
