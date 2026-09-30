// work-shell-ui.js — Arbeitsfläche der Dokumentation (Ninja-Rahmen Welle 1, 2026-09-30).
//
// Lädt nach app.js (nutzt dessen api, can, escapeHtml) und nach work-shell-map.js (reine Logik).
//   1. Seitenleiste #work-side: Dashboard · Geräte · Alarme (Zahl offener Alarme, höchstens einmal je
//      60 s) · Kunden · Konfiguration · Favoriten · Zuletzt besucht · Datenpflege. RMM-Einträge nur mit
//      Recht rmm.view. Einklappbar (Zustand je Benutzer auf dem Server, work-side-collapsed), unter
//      900 px eine Schublade (Knopf #work-side-open in der Kopfleiste; Escape, Klick daneben, Navigation
//      schließen sie; Fokus bleibt darin).
//   2. Volle Breite: main#view trägt page-work auf #/rmm… und #/kunden/:id…, sonst page-wide.
//   3. --work-top: Abstand des ersten .work-body.is-fit zum Fensteroberrand (tokens.css rechnet damit
//      die feste Höhe ab 1181 px).
//   4. Stern: button.fav-star[data-fav="customer:<id>" | "device:<kunde>:<schlüssel>"] überall in der
//      App — Zustand, Titel, Symbol, Umschalten und die Seitenleiste.
//   5. Verlauf: beim Öffnen eines Kunden oder Geräts wird der Besuch entprellt an den Server gemeldet.
//   6. .health-bar > [data-w]: Anteil aus data-w (kein style="" im Markup).
// Fehlt die Serverseite (alter Stand), bleibt alles still: keine Favoriten, keine Meldung.
(function () {
  "use strict";
  const M = window.dokuWorkShell;
  const shell = document.getElementById("work-shell");
  const side = document.getElementById("work-side");
  const viewEl = document.getElementById("view");
  if (!M || !shell || !side || !viewEl) return;
  const backdrop = document.getElementById("work-side-backdrop");
  const opener = document.getElementById("work-side-open");
  const drawerQuery = window.matchMedia("(max-width: 899px)");
  // Bis 1319 px lässt die 220 px breite Leiste breiten Tabellen (Alarmliste …) zu wenig Platz: ohne eigene
  // Wahl der Person ist sie dort eingeklappt (Symbole). Wer selbst umschaltet, behält seine Wahl.
  const narrowQuery = window.matchMedia("(max-width: 1319px)");
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(String(s)) : String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const canRmm = () => typeof can === "function" && can("rmm.view");

  // --- Symbole (Inline-SVG im Strichstil des Stacks) -----------------------------------------
  const ICONS = {
    dash: '<rect x="3" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/>',
    devices: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    building: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    tool: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
  };
  const svg = (name, cls) => `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

  // --- Zustand -------------------------------------------------------------------------------
  const CACHE_KEY = "doku.workSide";
  // collapsed: null = keine eigene Wahl (bei schmalem Fenster eingeklappt), sonst die Wahl der Person.
  const state = { collapsed: null, groups: { fav: true, rec: true }, favorites: [], recent: [], alerts: null, drawer: false };
  const isCollapsed = () => (state.collapsed === null ? narrowQuery.matches : state.collapsed);
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (c && typeof c === "object") {
      if (typeof c.collapsed === "boolean") state.collapsed = c.collapsed;
      if (c.groups && typeof c.groups === "object") { state.groups.fav = c.groups.fav !== false; state.groups.rec = c.groups.rec !== false; }
    }
  } catch { /* nur Komfort */ }

  function applyPrefValue(v) {
    if (typeof v === "boolean") v = { collapsed: v };
    if (!v || typeof v !== "object") return;
    if (typeof v.collapsed === "boolean") state.collapsed = v.collapsed;
    if (v.groups && typeof v.groups === "object") {
      if (typeof v.groups.fav === "boolean") state.groups.fav = v.groups.fav;
      if (typeof v.groups.rec === "boolean") state.groups.rec = v.groups.rec;
    }
  }
  let saveTimer = 0;
  function persistPrefs() {
    const value = { groups: { fav: state.groups.fav, rec: state.groups.rec } };
    if (state.collapsed !== null) value.collapsed = state.collapsed;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(value)); } catch { /* nur Komfort */ }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { api("/api/me/prefs/work-side-collapsed", { method: "PUT", body: JSON.stringify({ value }) }).catch(() => {}); }, 400);
  }

  // --- Seitenleiste --------------------------------------------------------------------------
  const pathOf = (hash) => String(hash || "").split("?")[0];
  function navLinkHtml(it) {
    const count = it.count ? `<span class="work-nav-count"><span class="sr-only">Offen: </span>${M.countLabel(it.count)}</span>` : "";
    const title = it.count ? `${it.label} (${it.count} offen)` : it.label;
    return `<a class="work-nav-link" href="${esc(it.href)}" data-fid="n:${esc(it.key)}" title="${esc(title)}"${it.current ? ` aria-current="${it.current}"` : ""}>${svg(it.icon)}<span class="work-nav-label">${esc(it.label)}</span>${count}</a>`;
  }
  function itemHtml(item) {
    const here = pathOf(item.href) === pathOf(location.hash);
    const title = item.kind === "device" ? `${item.label} · ${item.customerName}` : (item.sub ? `${item.label} · ${item.sub}` : item.label);
    return `<li><a class="work-nav-link" href="${esc(item.href)}" data-fid="i:${esc(item.kind)}:${esc(item.ref)}" title="${esc(title)}"${here ? ' aria-current="page"' : ""}>${svg(item.kind === "device" ? "devices" : "building")}<span class="work-nav-label">${esc(item.label)}</span>${item.sub ? `<span class="work-nav-meta">${esc(item.sub)}</span>` : ""}</a></li>`;
  }
  function groupHtml(key, title, icon, items, emptyText) {
    const open = state.groups[key];
    return `<div class="work-nav-group"><button type="button" class="work-nav-group-head" data-fid="g:${key}" data-group="${key}" aria-expanded="${open}" aria-controls="work-list-${key}">${svg(icon)}<span class="work-nav-label">${title}</span>${svg("down", "work-nav-chevron")}</button>` +
      `<ul class="work-nav-sublist" id="work-list-${key}"${open ? "" : " hidden"}>${items.length ? items.map(itemHtml).join("") : `<li><p class="work-nav-empty">${emptyText}</p></li>`}</ul></div>`;
  }
  let lastHtml = "";
  function render() {
    const collapsed = isCollapsed();
    shell.classList.toggle("is-collapsed", collapsed);
    const model = M.navModel({ can: typeof can === "function" ? can : () => false, hash: location.hash, alerts: state.alerts });
    const toggleLabel = collapsed ? "Seitenleiste ausklappen" : "Seitenleiste einklappen";
    const html = `<div class="work-side-head"><span class="work-side-title">Navigation</span><button type="button" class="icon-btn work-side-close" data-fid="c" data-side-close aria-label="Navigation schließen" title="Navigation schließen">${svg("close")}</button></div>
    <div class="work-side-scroll">
      <nav class="work-nav" aria-label="Bereiche">${model.main.map(navLinkHtml).join("")}</nav>
      ${groupHtml("fav", "Favoriten", "star", state.favorites, "Stern an Kunde oder Gerät setzen.")}
      ${groupHtml("rec", "Zuletzt besucht", "clock", state.recent, "Noch nichts besucht.")}
      <nav class="work-nav is-bottom" aria-label="Pflege">${model.bottom.map(navLinkHtml).join("")}</nav>
    </div>
    <div class="work-side-foot"><button type="button" class="icon-btn work-side-toggle" data-fid="t" data-side-toggle aria-label="${toggleLabel}" title="${toggleLabel}" aria-expanded="${!collapsed}">${svg("left")}</button></div>`;
    if (html === lastHtml) return;
    lastHtml = html;
    const active = document.activeElement;
    const fid = active && side.contains(active) ? active.getAttribute("data-fid") : null;
    side.innerHTML = html;
    if (fid) { const again = side.querySelector(`[data-fid="${CSS.escape(fid)}"]`); if (again) again.focus({ preventScroll: true }); }
  }

  side.addEventListener("click", (ev) => {
    const g = ev.target.closest("[data-group]");
    if (g) { state.groups[g.dataset.group] = !state.groups[g.dataset.group]; persistPrefs(); render(); return; }
    if (ev.target.closest("[data-side-close]")) { closeDrawer(true); return; }
    if (ev.target.closest("[data-side-toggle]")) { state.collapsed = !isCollapsed(); persistPrefs(); render(); return; }
    if (ev.target.closest("a.work-nav-link") && state.drawer) closeDrawer(false);
  });

  // --- Schublade (unter 900 px) ---------------------------------------------------------------
  function setDrawer(open, focus) {
    state.drawer = open;
    shell.classList.toggle("is-drawer-open", open);
    if (backdrop) backdrop.hidden = !open;
    if (opener) { opener.setAttribute("aria-expanded", String(open)); opener.setAttribute("aria-label", open ? "Navigation schließen" : "Navigation öffnen"); }
    viewEl.inert = open;
    if (open) { const first = side.querySelector("a[href]"); if (first) first.focus({ preventScroll: true }); }
    else if (focus && opener) opener.focus({ preventScroll: true });
  }
  function closeDrawer(focusOpener) { if (state.drawer) setDrawer(false, focusOpener); }
  if (opener) opener.addEventListener("click", () => setDrawer(!state.drawer, true));
  if (backdrop) backdrop.addEventListener("click", () => closeDrawer(true));
  document.addEventListener("keydown", (ev) => {
    if (!state.drawer) return;
    if (ev.key === "Escape") { ev.preventDefault(); closeDrawer(true); return; }
    if (ev.key !== "Tab") return;
    const items = [...side.querySelectorAll("a[href], button:not([disabled])")].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (ev.shiftKey && (document.activeElement === first || !side.contains(document.activeElement))) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && (document.activeElement === last || !side.contains(document.activeElement))) { ev.preventDefault(); first.focus(); }
  });
  drawerQuery.addEventListener("change", () => { if (!drawerQuery.matches) closeDrawer(false); });
  narrowQuery.addEventListener("change", () => { if (state.collapsed === null) render(); });

  // --- Alarme: Zahl offener Alarme, höchstens einmal je 60 s -----------------------------------
  let alertsAt = 0, alertsBusy = false;
  async function refreshAlerts() {
    if (!canRmm() || alertsBusy || Date.now() - alertsAt < 60000) return;
    alertsBusy = true;
    alertsAt = Date.now();
    try {
      // Offen + bestätigt — dieselbe Zahl wie die Kachel „Alarme" im Lagebild (unterdrückte zählen nicht).
      const [open, ack] = await Promise.all([api("/api/rmm/alerts?limit=1&status=open"), api("/api/rmm/alerts?limit=1&status=acknowledged")]);
      const total = Number(open && open.total) + Number(ack && ack.total);
      if (Number.isFinite(total) && total !== state.alerts) { state.alerts = total; render(); }
    } catch { /* Zahl bleibt, wie sie war */ }
    alertsBusy = false;
  }
  setInterval(() => { if (!document.hidden) refreshAlerts(); }, 60000);

  // --- Favoriten und Verlauf -----------------------------------------------------------------
  const favKeys = () => new Set(state.favorites.map(M.favKey));
  function applyStar(btn, keys) {
    const f = M.parseFav(btn.dataset.fav);
    if (!f) return;
    const on = keys.has(f.key);
    if (!btn.querySelector("svg")) btn.insertAdjacentHTML("afterbegin", `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS.star}</svg>`);
    btn.setAttribute("aria-pressed", String(on));
    btn.setAttribute("aria-label", "Favorit");
    btn.title = on ? "Aus Favoriten entfernen" : "Zu Favoriten";
    btn.dataset.favReady = "1";
  }
  function refreshStars() {
    const keys = favKeys();
    document.querySelectorAll("button.fav-star[data-fav]").forEach((b) => applyStar(b, keys));
  }
  document.addEventListener("click", async (ev) => {
    const btn = ev.target.closest && ev.target.closest("button.fav-star[data-fav]");
    if (!btn) return;
    ev.preventDefault();
    const f = M.parseFav(btn.dataset.fav);
    if (!f || btn.getAttribute("aria-busy") === "true") return;
    btn.setAttribute("aria-busy", "true");
    const on = btn.getAttribute("aria-pressed") === "true";
    try {
      const r = on
        ? await api(`/api/me/favorites/${f.kind}/${encodeURIComponent(f.ref)}`, { method: "DELETE" })
        : await api("/api/me/favorites", { method: "POST", body: JSON.stringify({ kind: f.kind, ref: f.ref }) });
      if (r && Array.isArray(r.items)) state.favorites = r.items;
      refreshStars();
      render();
    } catch (err) {
      if (window.stackDialog) stackDialog.error((err && err.message) || "Favorit konnte nicht gespeichert werden.");
    } finally {
      btn.removeAttribute("aria-busy");
    }
  });

  let recentTimer = 0, lastRecentKey = "", lastRecentAt = 0;
  function scheduleRecent() {
    clearTimeout(recentTimer);
    const target = M.historyTarget(location.hash);
    if (!target) return;
    recentTimer = setTimeout(async () => {
      const key = `${target.kind}:${target.ref}`;
      if (key === lastRecentKey && Date.now() - lastRecentAt < 30000) return;
      const now = M.historyTarget(location.hash);
      if (!now || now.kind !== target.kind || now.ref !== target.ref) return;
      try {
        const r = await api("/api/me/recent", { method: "POST", body: JSON.stringify(target) });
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
    const body = viewEl.querySelector(".work-body.is-fit");
    if (!body) return;
    const top = Math.round(body.getBoundingClientRect().top + window.scrollY);
    if (top !== lastTop) { lastTop = top; document.documentElement.style.setProperty("--work-top", `${top}px`); }
  }
  function scheduleMeasure() {
    if (measureQueued) return;
    measureQueued = true;
    requestAnimationFrame(measure);
  }
  function wireDom() {
    document.querySelectorAll(".health-bar > [data-w]:not([data-w-ready])").forEach((el) => {
      const n = Number(el.dataset.w);
      el.style.setProperty("--w", String(Number.isFinite(n) && n > 0 ? n : 0));
      el.dataset.wReady = "1";
    });
    const keys = favKeys();
    document.querySelectorAll("button.fav-star[data-fav]:not([data-fav-ready])").forEach((b) => applyStar(b, keys));
  }

  let lastHash = null, booted = false;
  function onRoute() {
    const hash = location.hash;
    if (!booted || hash === lastHash) return;
    lastHash = hash;
    const work = M.isWorkRoute(hash);
    viewEl.classList.toggle("page-work", work);
    viewEl.classList.toggle("page-wide", !work);
    closeDrawer(false);
    render();
    scheduleRecent();
    refreshAlerts();
    scheduleMeasure();
  }
  window.addEventListener("hashchange", onRoute);
  window.addEventListener("resize", scheduleMeasure);
  if (typeof ResizeObserver === "function") new ResizeObserver(scheduleMeasure).observe(viewEl);
  // Die Ansichten bauen ihr Markup an vielen Stellen nach: Sterne, Balken und die Höhe werden nach
  // jeder Änderung nachgezogen (eine Adresse, die nur per replaceState wechselt, meldet kein
  // hashchange — hier fällt sie auf).
  let wireQueued = false;
  new MutationObserver(() => {
    if (wireQueued) return;
    wireQueued = true;
    requestAnimationFrame(() => { wireQueued = false; if (location.hash !== lastHash) onRoute(); wireDom(); scheduleMeasure(); });
  }).observe(document.body, { childList: true, subtree: true });

  // Erster Aufbau: Breite sofort (vor dem ersten Rendern der Ansicht), die Leiste nach /api/me
  // (RMM-Recht), dann Favoriten, Verlauf, Einstellung und Alarmzahl.
  (function boot() {
    const work = M.isWorkRoute(location.hash);
    viewEl.classList.toggle("page-work", work);
    viewEl.classList.toggle("page-wide", !work);
    shell.classList.toggle("is-collapsed", isCollapsed());
    Promise.resolve(typeof loadMe === "function" ? loadMe() : null).catch(() => {}).then(async () => {
      booted = true;
      onRoute();
      const [fav, rec, pref] = await Promise.all([
        api("/api/me/favorites").catch(() => null),
        api("/api/me/recent").catch(() => null),
        api("/api/me/prefs/work-side-collapsed").catch(() => null),
      ]);
      if (fav && Array.isArray(fav.items)) state.favorites = fav.items;
      if (rec && Array.isArray(rec.items)) state.recent = rec.items;
      if (pref && pref.value != null) applyPrefValue(pref.value);
      render();
      refreshStars();
      wireDom();
    });
  })();
})();
