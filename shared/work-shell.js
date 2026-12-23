// work-shell.js — gemeinsamer Motor der Arbeitsfläche (Seitenleiste links, Schublade, Stern, Verlauf).
// Herausgelöst aus doku/public/work-shell-ui.js (Ninja-Rahmen Welle 1, 2026-09-30), damit doku und tickets
// dasselbe Verhalten haben und nur ihr Modell (Einträge, Gruppen, Verlaufsziel) und ihre Endpunkte liefern.
//
// Der Motor macht:
//   1. Seitenleiste #work-side rendern: Haupteinträge mit Zahl, auf-/zuklappbare Gruppen (Ansichten, Favoriten,
//      Zuletzt besucht …), Einträge unten. Fokus bleibt beim Neuaufbau erhalten (data-fid).
//   2. Einklappen (Symbolleiste; bis 1319 px ohne eigene Wahl eingeklappt) und Speichern je Benutzer auf dem Server
//      (Einstellung work-side-collapsed) mit localStorage-Cache gegen das Aufblitzen.
//   3. Schublade unter 900 px: Knopf #work-side-open (Zeichen „Leiste links“ + Wort „Bereiche“), Escape, Klick daneben und Navigation schließen sie, Fokusfalle,
//      der Hauptbereich ist dabei inert.
//   4. Stern: button.fav-star[data-fav] überall in der App — Zustand, Titel, Symbol, Umschalten und die Leiste.
//   5. Verlauf: beim Öffnen eines Ziels (historyTarget) wird der Besuch entprellt an den Server gemeldet.
//   6. --work-top (Abstand des ersten .work-body.is-fit zum Fensteroberrand; tokens.css rechnet damit die feste Höhe)
//      und .health-bar > [data-w] (Anteil aus data-w, kein style="" im Markup).
//   7. Zahlen an den Einträgen (counts): der Motor fragt nur, wenn die App es will, höchstens einmal je everyMs, und
//      beim Wechsel eines Schlüssels (z. B. Kundenfilter) sofort.
// Fehlt die Serverseite (alter Stand), bleibt alles still: keine Favoriten, keine Meldung.
//
// Benutzung (Skript nach dem app-eigenen Skript, das request/can/… liefert):
//   const shell = window.stackWorkShell.init({
//     main: document.getElementById("main"),                 // Hauptbereich: page-work/page-wide, inert in der Schublade
//     mainClass: { work: "page-work", other: "page-wide" },  // Klassen je nach isWorkRoute()
//     request: (method, path, body) => Promise<json>,        // JSON-Aufruf der App (Fehler = Ablehnung)
//     ready: Promise,                                        // z. B. Rechte geladen; davor rendert die Leiste nicht
//     model: (hash, state) => ({ main: [item], bottom: [item] }),   // item: siehe unten
//     groups: [{ key, title, icon, empty, source: "favorites" | "recent" | "items", items?: (hash, state) => [item], show?: () => bool }],
//     entry: (favOrRecentEntry) => ({ icon, title? }),       // Symbol (und Titel) eines Favoriten/Verlaufseintrags
//     isWorkRoute: (hash) => bool, parseFav: (attr) => ({ kind, ref, key }) | null, historyTarget: (hash) => ({ kind, ref }) | null,
//     counts: { load: () => Promise<any>, everyMs, key?: () => string, enabled?: () => bool },   // Ergebnis landet in state.counts
//     cacheKey: "app.workSide", icons: { name: "<svg-Inhalt>" }, labels: { … }, endpoints: { favorites, recent, prefs },
//   });  // → { render, refreshCounts, recheckCounts, refreshStars, state }
// item (Haupteintrag/Gruppeneintrag): { key, label, href, icon, current: "page"|"true"|null, count, showZero, tone: "danger"|"",
//   glyph, srPrefix, title, sub }. Zahl 0 zeigt der Motor nur mit showZero.
(function (globalRoot) {
  "use strict";

  // --- Symbole: aus dem gemeinsamen Satz shared/icons.js (SY-09/ID-08) -----------------------------
  // Die Schlüssel bleiben die bisherigen (die Apps nennen sie im Modell: icon: "dash", "alert" …), die Formen
  // kommen aus dem Satz. Eigene Zeichen einer App (cfg.icons: Name → SVG-Inhalt) laufen durch denselben Rahmen.
  // Jeder andere Name des Satzes (stackIcon.names/Aliasse, z. B. "user", "folder", "ticket") geht direkt.
  const iconSet = globalRoot.stackIcon || (typeof module !== "undefined" && module.exports ? require("./icons.js") : null);
  const P = (iconSet && iconSet.paths) || {};
  const ICONS = {
    dash: P.dashboard, devices: P.devices, alert: P.warn, building: P.building, gear: P.gear, tool: P.tool,
    star: P.star, clock: P.clock, down: P["chevron-down"], left: P["chevron-left"], menu: P.menu, close: P.close,
    panel: P["panel-left"],
  };

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // Zahl für die Anzeige: 1–99 wörtlich, darüber „99+".
  const countLabel = (n) => (n > 99 ? "99+" : String(n));
  const pathOf = (hash) => String(hash || "").split("?")[0];

  // --- Markup (rein: Daten → HTML, ohne DOM; geprüft in shared/work-shell.test.js) ------------------
  // Größe setzt tokens.css (16 px in der Leiste); die Angabe hier ist nur der Rückfall ohne Stile.
  function svgHtml(icons, name, cls) {
    if (!iconSet) return "";
    const opts = cls ? { cls } : undefined;
    if (icons[name]) return iconSet.svg(icons[name], 16, opts);
    return iconSet.has(name) ? iconSet(name, 16, opts) : iconSet.svg("", 16, opts);
  }
  // Zahl am Eintrag: neutral, mit tone "danger" rot — dann steht ein Zeichen (glyph) davor, nie nur die Farbe. Eine Zahl 0
  // zeigt nur, wer showZero setzt. Der sr-only-Text sagt Vorlesehilfen, was die Zahl ist.
  function countHtml(it) {
    const n = Number(it.count);
    if (it.count == null || !Number.isFinite(n) || (n <= 0 && !it.showZero)) return "";
    return `<span class="work-nav-count${it.tone ? ` is-${esc(it.tone)}` : ""}">${it.glyph ? `<span aria-hidden="true">${esc(it.glyph)} </span>` : ""}<span class="sr-only">${esc(it.srPrefix || "Anzahl: ")}</span>${countLabel(n)}</span>`;
  }
  function navLinkHtml(it, icons) {
    const title = it.title || it.label;
    return `<a class="work-nav-link" href="${esc(it.href)}" data-fid="n:${esc(it.key)}" title="${esc(title)}"${it.current ? ` aria-current="${esc(it.current)}"` : ""}>${svgHtml(icons, it.icon)}<span class="work-nav-label">${esc(it.label)}</span>${countHtml(it)}</a>`;
  }
  // Eintrag in einer Gruppe: Favorit, Verlauf (kind/ref) oder ein Link des Modells (Ansichten …). view: { icon, title } aus
  // cfg.entry. Ohne current (undefined) gilt die Seite als aktiv, wenn der Pfad der Adresse gleich ist.
  function itemHtml(item, group, hash, view, icons) {
    view = view || {};
    const isEntry = item.kind != null && item.ref != null;
    const fid = isEntry ? `i:${esc(item.kind)}:${esc(item.ref)}` : `${esc(group.key)}:${esc(item.key)}`;
    const sub = item.sub || "";
    const title = item.title || view.title || (sub ? `${item.label} · ${sub}` : item.label);
    const current = item.current !== undefined ? item.current : (pathOf(item.href) === pathOf(hash) ? "page" : null);
    return `<li><a class="work-nav-link" href="${esc(item.href)}" data-fid="${fid}" title="${esc(title)}"${current ? ` aria-current="${esc(current)}"` : ""}>${svgHtml(icons, item.icon || view.icon)}<span class="work-nav-label">${esc(item.label)}</span>${sub ? `<span class="work-nav-meta">${esc(sub)}</span>` : ""}${countHtml(item)}</a></li>`;
  }
  // collapsed: die Leiste ist eingeklappt — der Kopf ist dann ein Symbolknopf und nennt die Gruppe im Hinweistext.
  function groupHtml(group, itemsHtml, open, icons, collapsed) {
    const key = group.key;
    return `<div class="work-nav-group"><button type="button" class="work-nav-group-head" data-fid="g:${esc(key)}" data-group="${esc(key)}" aria-expanded="${!!open}" aria-controls="work-list-${esc(key)}"${collapsed ? ` title="${esc(group.title)}"` : ""}>${svgHtml(icons, group.icon)}<span class="work-nav-label">${esc(group.title)}</span>${svgHtml(icons, "down", "work-nav-chevron")}</button>` +
      `<ul class="work-nav-sublist" id="work-list-${esc(key)}"${open ? "" : " hidden"}>${itemsHtml.length ? itemsHtml.join("") : `<li><p class="work-nav-empty">${esc(group.empty || "")}</p></li>`}</ul></div>`;
  }

  const DEFAULT_LABELS = {
    // Die Schublade heißt sichtbar „Bereiche“ (Knopf in der Kopfleiste unter 900 px, Kopf der Schublade) — so
    // unterscheidet sie sich vom App-Menü der Shell (Zeichen „menu“), DK-11/TK-09/ID-07.
    title: "Bereiche",
    drawerButton: "Bereiche",
    closeDrawer: "Bereiche schließen",
    openDrawer: "Bereiche öffnen",
    main: "Bereiche",
    bottom: "Pflege",
    collapse: "Seitenleiste einklappen",
    expand: "Seitenleiste ausklappen",
    favoriteOn: "Aus Favoriten entfernen",
    favoriteOff: "Zu Favoriten",
    favoriteError: "Favorit konnte nicht gespeichert werden.",
  };

  function init(cfg) {
    cfg = cfg || {};
    // root: das Fenster (im Test eine Attrappe, cfg.root).
    const root = cfg.root || globalRoot;
    const doc = root.document;
    if (!doc) return null;
    const byId = (v) => (typeof v === "string" ? doc.getElementById(v) : v || null);
    const shell = byId(cfg.shell || "work-shell");
    const side = byId(cfg.side || "work-side");
    const main = byId(cfg.main);
    if (!shell || !side || !main || typeof cfg.request !== "function" || typeof cfg.model !== "function") return null;
    const backdrop = byId(cfg.backdrop || "work-side-backdrop");
    const opener = byId(cfg.opener || "work-side-open");
    const request = cfg.request;
    const icons = { ...ICONS, ...(cfg.icons || {}) };
    const labels = { ...DEFAULT_LABELS, ...(cfg.labels || {}) };
    const endpoints = { favorites: "/api/me/favorites", recent: "/api/me/recent", prefs: "/api/me/prefs/work-side-collapsed", ...(cfg.endpoints || {}) };
    const mainClass = { work: "page-work", other: "page-wide", ...(cfg.mainClass || {}) };
    const groups = Array.isArray(cfg.groups) && cfg.groups.length
      ? cfg.groups
      : [
        { key: "fav", title: "Favoriten", icon: "star", source: "favorites", empty: "Kein Favorit." },
        { key: "rec", title: "Zuletzt besucht", icon: "clock", source: "recent", empty: "Noch nichts besucht." },
      ];
    const drawerQuery = root.matchMedia("(max-width: 899px)");
    // Bis 1319 px lässt die 220 px breite Leiste breiten Tabellen zu wenig Platz: ohne eigene Wahl der Person ist
    // sie dort eingeklappt (Symbole). Wer selbst umschaltet, behält seine Wahl.
    const narrowQuery = root.matchMedia("(max-width: 1319px)");
    const svg = (name, cls) => svgHtml(icons, name, cls);
    const favKey = cfg.favKey || ((item) => `${item.kind}:${item.ref}`);

    // --- Zustand -----------------------------------------------------------------------------
    // collapsed: null = keine eigene Wahl (bei schmalem Fenster eingeklappt), sonst die Wahl der Person.
    const state = { collapsed: null, groups: {}, favorites: [], recent: [], counts: null, drawer: false };
    for (const g of groups) state.groups[g.key] = true;
    const isCollapsed = () => (state.collapsed === null ? narrowQuery.matches : state.collapsed);
    const visuallyCollapsed = () => isCollapsed() && !drawerQuery.matches;
    const cacheKey = cfg.cacheKey || "workSide";
    try {
      const c = JSON.parse(root.localStorage.getItem(cacheKey) || "null");
      if (c && typeof c === "object") {
        if (typeof c.collapsed === "boolean") state.collapsed = c.collapsed;
        if (c.groups && typeof c.groups === "object") for (const g of groups) state.groups[g.key] = c.groups[g.key] !== false;
      }
    } catch { /* nur Komfort */ }

    function applyPrefValue(v) {
      if (typeof v === "boolean") v = { collapsed: v };
      if (!v || typeof v !== "object") return;
      if (typeof v.collapsed === "boolean") state.collapsed = v.collapsed;
      if (v.groups && typeof v.groups === "object") for (const g of groups) if (typeof v.groups[g.key] === "boolean") state.groups[g.key] = v.groups[g.key];
    }
    let saveTimer = 0;
    function persistPrefs() {
      const value = { groups: {} };
      for (const g of groups) value.groups[g.key] = state.groups[g.key];
      if (state.collapsed !== null) value.collapsed = state.collapsed;
      try { root.localStorage.setItem(cacheKey, JSON.stringify(value)); } catch { /* nur Komfort */ }
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { request("PUT", endpoints.prefs, { value }).catch(() => {}); }, 400);
    }

    // --- Seitenleiste ------------------------------------------------------------------------
    // Die reinen Renderer (Daten → Markup) stehen oben im Modul und sind in shared/work-shell.test.js geprüft.
    function groupItems(group, hash) {
      if (group.source === "favorites") return state.favorites;
      if (group.source === "recent") return state.recent;
      return typeof group.items === "function" ? group.items(hash, state) || [] : [];
    }
    const entryOf = (item) => (item.kind != null && item.ref != null && cfg.entry ? cfg.entry(item) || {} : {});
    let lastHtml = "";
    function render() {
      const collapsed = isCollapsed();
      shell.classList.toggle("is-collapsed", collapsed);
      const hash = root.location.hash;
      const model = cfg.model(hash, state) || { main: [], bottom: [] };
      const toggleLabel = collapsed ? labels.expand : labels.collapse;
      const groupsHtml = groups.filter((g) => typeof g.show !== "function" || g.show(state)).map((g) => groupHtml(g, groupItems(g, hash).map((it) => itemHtml(it, g, hash, entryOf(it), icons)), state.groups[g.key], icons, visuallyCollapsed())).join("\n      ");
      const html = `<div class="work-side-head"><span class="work-side-title">${esc(labels.title)}</span><button type="button" class="icon-btn work-side-close" data-fid="c" data-side-close aria-label="${esc(labels.closeDrawer)}" title="${esc(labels.closeDrawer)}">${svg("close")}</button></div>
    <div class="work-side-scroll">
      <nav class="work-nav" aria-label="${esc(labels.main)}">${(model.main || []).map((it) => navLinkHtml(it, icons)).join("")}</nav>
      ${groupsHtml}
    </div>
    <nav class="work-nav is-bottom" aria-label="${esc(labels.bottom)}">${(model.bottom || []).map((it) => navLinkHtml(it, icons)).join("")}</nav>
    <div class="work-side-foot"><button type="button" class="icon-btn work-side-toggle" data-fid="t" data-side-toggle aria-label="${toggleLabel}" title="${toggleLabel}" aria-expanded="${!collapsed}">${svg("left")}</button></div>`;
      if (html === lastHtml) return;
      lastHtml = html;
      const active = doc.activeElement;
      const fid = active && side.contains(active) ? active.getAttribute("data-fid") : null;
      side.innerHTML = html;
      // Ein langer Name lässt dem Zusatz (Kundennummer) manchmal nur ein paar Pixel: dann lieber keiner als ein angeschnittener Strich. Der volle
      // Text steht im title. Eingeklappt ist die Breite 0 und sagt nichts.
      if (typeof side.querySelectorAll === "function") side.querySelectorAll(".work-nav-meta").forEach((m) => { if (m.offsetWidth > 0 && m.offsetWidth < 24 && m.scrollWidth > m.offsetWidth) m.hidden = true; });
      if (fid) { const again = side.querySelector(`[data-fid="${root.CSS.escape(fid)}"]`); if (again) again.focus({ preventScroll: true }); }
    }

    side.addEventListener("click", (ev) => {
      const g = ev.target.closest("[data-group]");
      if (g) {
        // Eingeklappt (Symbolknopf): ein Klick klappt die Leiste aus und öffnet die Gruppe — die Einträge gibt es nur ausgeklappt.
        if (visuallyCollapsed()) state.collapsed = false, state.groups[g.dataset.group] = true;
        else state.groups[g.dataset.group] = !state.groups[g.dataset.group];
        persistPrefs(); render(); return;
      }
      if (ev.target.closest("[data-side-close]")) { closeDrawer(true); return; }
      if (ev.target.closest("[data-side-toggle]")) { state.collapsed = !isCollapsed(); persistPrefs(); render(); return; }
      if (ev.target.closest("a.work-nav-link") && state.drawer) closeDrawer(false);
    });

    // --- Schublade (unter 900 px) ------------------------------------------------------------
    function setDrawer(open, focus) {
      state.drawer = open;
      shell.classList.toggle("is-drawer-open", open);
      if (backdrop) backdrop.hidden = !open;
      if (opener) { opener.setAttribute("aria-expanded", String(open)); opener.setAttribute("aria-label", open ? labels.closeDrawer : labels.openDrawer); }
      main.inert = open;
      if (open) { const first = side.querySelector("a[href]"); if (first) first.focus({ preventScroll: true }); }
      else if (focus && opener) opener.focus({ preventScroll: true });
    }
    function closeDrawer(focusOpener) { if (state.drawer) setDrawer(false, focusOpener); }
    // Der Knopf bekommt ein eigenes Zeichen (Leiste links) und ein sichtbares Wort — vorher dasselbe ☰ wie das
    // App-Menü daneben, nur das aria-label unterschied die beiden. Das Markup der App (id, aria-controls,
    // aria-expanded) bleibt, nur der Inhalt wird ersetzt.
    if (opener && typeof opener.querySelector === "function" && !opener.hasAttribute("data-ws-label")) {
      opener.innerHTML = `${svg("panel")}<span class="work-drawer-label">${esc(labels.drawerButton)}</span>`;
      opener.setAttribute("data-ws-label", "");
      opener.setAttribute("aria-label", labels.openDrawer);
      opener.title = labels.openDrawer;
    }
    if (opener) opener.addEventListener("click", () => setDrawer(!state.drawer, true));
    if (backdrop) backdrop.addEventListener("click", () => closeDrawer(true));
    doc.addEventListener("keydown", (ev) => {
      if (!state.drawer) return;
      if (ev.key === "Escape") { ev.preventDefault(); closeDrawer(true); return; }
      if (ev.key !== "Tab") return;
      const items = [...side.querySelectorAll("a[href], button:not([disabled])")].filter((el) => el.offsetParent !== null || el === doc.activeElement);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (ev.shiftKey && (doc.activeElement === first || !side.contains(doc.activeElement))) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && (doc.activeElement === last || !side.contains(doc.activeElement))) { ev.preventDefault(); first.focus(); }
    });
    drawerQuery.addEventListener("change", () => { if (!drawerQuery.matches) closeDrawer(false); });
    narrowQuery.addEventListener("change", () => { if (state.collapsed === null) render(); });

    // --- Zahlen an den Einträgen ---------------------------------------------------------------
    const counts = cfg.counts && typeof cfg.counts.load === "function" ? cfg.counts : null;
    const countsEvery = (counts && counts.everyMs) || 60000;
    let countsAt = 0, countsBusy = false, countsAgain = false, countsKey = null;
    // force = die Zahlen stimmen nicht mehr (eigene Änderung, anderer Schlüssel): läuft gerade eine Abfrage, deren
    // Antwort vor der Änderung berechnet wurde, wird das gemerkt und danach noch einmal geladen (Nachlauf) — sonst bliebe
    // die alte Zahl bis zum nächsten Takt stehen.
    async function refreshCounts(force) {
      if (!counts || (typeof counts.enabled === "function" && !counts.enabled())) return;
      if (countsBusy) { if (force) countsAgain = true; return; }
      if (!force && Date.now() - countsAt < countsEvery) return;
      countsBusy = true;
      countsAgain = false;
      countsAt = Date.now();
      if (typeof counts.key === "function") countsKey = counts.key();
      try {
        const result = await counts.load();
        if (result !== undefined && JSON.stringify(result) !== JSON.stringify(state.counts)) { state.counts = result; render(); }
      } catch { /* Zahl bleibt, wie sie war */ }
      countsBusy = false;
      if (countsAgain) { countsAgain = false; refreshCounts(true); }
    }
    // Schlüssel geändert (z. B. Kundenfilter): sofort neu laden; läuft gerade eine Abfrage, danach noch einmal.
    function checkCountsKey() {
      if (!counts || typeof counts.key !== "function" || countsKey === null || counts.key() === countsKey) return;
      if (countsBusy) { setTimeout(checkCountsKey, 300); return; }
      refreshCounts(true);
    }
    if (counts) setInterval(() => { if (!doc.hidden) refreshCounts(false); }, countsEvery);

    // --- Favoriten und Verlauf ---------------------------------------------------------------
    const favKeys = () => new Set(state.favorites.map(favKey));
    function applyStar(btn, keys) {
      const f = cfg.parseFav && cfg.parseFav(btn.dataset.fav);
      if (!f) return;
      const on = keys.has(f.key);
      if (!btn.querySelector("svg")) btn.insertAdjacentHTML("afterbegin", svg("star"));
      btn.setAttribute("aria-pressed", String(on));
      btn.setAttribute("aria-label", "Favorit");
      btn.title = on ? labels.favoriteOn : labels.favoriteOff;
      btn.dataset.favReady = "1";
    }
    function refreshStars() {
      const keys = favKeys();
      doc.querySelectorAll("button.fav-star[data-fav]").forEach((b) => applyStar(b, keys));
    }
    doc.addEventListener("click", async (ev) => {
      const btn = ev.target.closest && ev.target.closest("button.fav-star[data-fav]");
      if (!btn) return;
      ev.preventDefault();
      const f = cfg.parseFav && cfg.parseFav(btn.dataset.fav);
      if (!f || btn.getAttribute("aria-busy") === "true") return;
      btn.setAttribute("aria-busy", "true");
      const on = btn.getAttribute("aria-pressed") === "true";
      try {
        const r = on
          ? await request("DELETE", `${endpoints.favorites}/${f.kind}/${encodeURIComponent(f.ref)}`)
          : await request("POST", endpoints.favorites, { kind: f.kind, ref: f.ref });
        if (r && Array.isArray(r.items)) state.favorites = r.items;
        refreshStars();
        render();
      } catch (err) {
        if (root.stackDialog) root.stackDialog.error((err && err.message) || labels.favoriteError);
      } finally {
        btn.removeAttribute("aria-busy");
      }
    });

    let recentTimer = 0, lastRecentKey = "", lastRecentAt = 0;
    function scheduleRecent() {
      clearTimeout(recentTimer);
      const target = cfg.historyTarget && cfg.historyTarget(root.location.hash);
      if (!target) return;
      recentTimer = setTimeout(async () => {
        const key = `${target.kind}:${target.ref}`;
        if (key === lastRecentKey && Date.now() - lastRecentAt < 30000) return;
        const now = cfg.historyTarget(root.location.hash);
        if (!now || now.kind !== target.kind || now.ref !== target.ref) return;
        try {
          const r = await request("POST", endpoints.recent, target);
          lastRecentKey = key;
          lastRecentAt = Date.now();
          if (r && Array.isArray(r.items)) { state.recent = r.items; render(); }
        } catch { /* Verlauf ist Komfort */ }
      }, 1000);
    }

    // --- Breite, Höhe, Anteile -----------------------------------------------------------------
    let lastTop = null, measureQueued = false;
    function measure() {
      measureQueued = false;
      const body = main.querySelector(".work-body.is-fit");
      if (!body) return;
      const top = Math.round(body.getBoundingClientRect().top + root.scrollY);
      if (top !== lastTop) { lastTop = top; doc.documentElement.style.setProperty("--work-top", `${top}px`); }
    }
    function scheduleMeasure() {
      if (measureQueued) return;
      measureQueued = true;
      root.requestAnimationFrame(measure);
    }
    function wireDom() {
      doc.querySelectorAll(".health-bar > [data-w]:not([data-w-ready])").forEach((el) => {
        const n = Number(el.dataset.w);
        el.style.setProperty("--w", String(Number.isFinite(n) && n > 0 ? n : 0));
        el.dataset.wReady = "1";
      });
      const keys = favKeys();
      doc.querySelectorAll("button.fav-star[data-fav]:not([data-fav-ready])").forEach((b) => applyStar(b, keys));
    }
    function setWidth(hash) {
      const work = !!(cfg.isWorkRoute && cfg.isWorkRoute(hash));
      main.classList.toggle(mainClass.work, work);
      main.classList.toggle(mainClass.other, !work);
    }

    let lastHash = null, booted = false;
    function onRoute() {
      const hash = root.location.hash;
      if (!booted || hash === lastHash) return;
      lastHash = hash;
      setWidth(hash);
      closeDrawer(false);
      render();
      scheduleRecent();
      refreshCounts(false);
      scheduleMeasure();
      if (typeof cfg.onRoute === "function") cfg.onRoute(hash);
    }
    root.addEventListener("hashchange", onRoute);
    root.addEventListener("resize", scheduleMeasure);
    if (typeof root.ResizeObserver === "function") new root.ResizeObserver(scheduleMeasure).observe(main);
    // Die Ansichten bauen ihr Markup an vielen Stellen nach: Sterne, Balken und die Höhe werden nach jeder
    // Änderung nachgezogen (eine Adresse, die nur per replaceState wechselt, meldet kein hashchange — hier fällt
    // sie auf).
    let wireQueued = false;
    new root.MutationObserver(() => {
      if (wireQueued) return;
      wireQueued = true;
      root.requestAnimationFrame(() => { wireQueued = false; if (root.location.hash !== lastHash) onRoute(); wireDom(); scheduleMeasure(); checkCountsKey(); });
    }).observe(doc.body, { childList: true, subtree: true });

    // Erster Aufbau: Breite sofort (vor dem ersten Rendern der Ansicht), die Leiste nach ready (Rechte), dann
    // Favoriten, Verlauf, Einstellung und Zahlen.
    (function boot() {
      setWidth(root.location.hash);
      shell.classList.toggle("is-collapsed", isCollapsed());
      Promise.resolve(typeof cfg.ready === "function" ? cfg.ready() : cfg.ready).catch(() => {}).then(async () => {
        booted = true;
        onRoute();
        const [fav, rec, pref] = await Promise.all([
          request("GET", endpoints.favorites).catch(() => null),
          request("GET", endpoints.recent).catch(() => null),
          request("GET", endpoints.prefs).catch(() => null),
        ]);
        if (fav && Array.isArray(fav.items)) state.favorites = fav.items;
        if (rec && Array.isArray(rec.items)) state.recent = rec.items;
        if (pref && pref.value != null) applyPrefValue(pref.value);
        render();
        refreshStars();
        wireDom();
      });
    })();

    // Favoriten und „Zuletzt besucht“ neu vom Server holen (der löst nur auf, was es noch gibt): nach dem Löschen eines
    // Eintrags soll die Leiste ihn nicht bis zum nächsten Laden der Seite weiter zeigen.
    async function reloadLists() {
      const [fav, rec] = await Promise.all([
        request("GET", endpoints.favorites).catch(() => null),
        request("GET", endpoints.recent).catch(() => null),
      ]);
      if (fav && Array.isArray(fav.items)) state.favorites = fav.items;
      if (rec && Array.isArray(rec.items)) state.recent = rec.items;
      render();
      refreshStars();
    }

    return { render, refreshCounts, recheckCounts: checkCountsKey, refreshStars, reloadLists, state };
  }

  const api = { init, ICONS, countLabel, markup: { countHtml, navLinkHtml, itemHtml, groupHtml, svgHtml } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalRoot.stackWorkShell = api;
})(typeof window !== "undefined" ? window : globalThis);
