// Dashboard „Dein Arbeitsplatz" (Design-Runde 3, 2026-09-28): Arbeitsliste oben, darunter die
// zuletzt geöffneten Kunden und der kompakte App-Katalog. Datenquellen sind NUR die Console-Routen
// (same-origin, CSP connect-src 'self'): /api/console/attention (ein Fan-out liefert „alles" und
// „meine Arbeit") und /api/console/nav (Rechte, Favoriten, zuletzt geöffnete Kunden). Jeder Block
// lädt und scheitert für sich — fällt die Attention Queue aus, bleibt der Katalog bedienbar.
(function () {
  "use strict";
  // Altlast der früheren Startseite (Zuletzt-Liste im Browser): einmal aufräumen. Die Liste kommt
  // heute aus /api/console/nav. try/catch: gesperrter Speicher (privates Fenster) darf nichts stören.
  try { localStorage.removeItem("emha_dashboard_recent"); } catch { /* egal */ }
  const $ = (id) => document.getElementById(id);
  const cards = Array.from(document.querySelectorAll(".app-card[data-slug]")); // Katalog-Reihenfolge, fest
  const bySlug = new Map(cards.map((card) => [card.dataset.slug, card]));
  const filters = Array.from(document.querySelectorAll(".seg-btn[data-filter]"));
  const titles = { all: "Alle Apps", kunden: "Kunden & Doku", service: "Service & Prozesse", infra: "Infrastruktur", tools: "Werkzeuge" };
  const dialog = $("attention-dialog");
  const PAGE_SIZE = 6;
  const PANEL_ROWS = 5;
  const SEVERITY = {
    critical: { word: "Kritisch", sign: "●" },
    warning: { word: "Warnung", sign: "!" },
    info: { word: "Hinweis", sign: "i" },
  };
  const rank = { critical: 0, warning: 1, info: 2 };
  let category = "all", favorites = [], navAvailable = false, saving = false;
  let username = "", allowedModules = null; // null = noch unbekannt, alles anbieten
  let activeCustomer = window.stackShell?.customer || null;
  const initialCustomerId = new URLSearchParams(location.search).get("customer");
  if (!activeCustomer && initialCustomerId) activeCustomer = { id: initialCustomerId };
  const queue = { items: [], mine: [], degraded: [], available: false, mineAvailable: false, mineOn: false, page: 0, severity: "all", preset: "all", loaded: false };
  let requestNumber = 0, currentRequest = null, dialogOpener = null;

  const nameOf = (card) => card.querySelector(".name").textContent.trim();
  const allowed = (card) => card.dataset.allowed !== "false";
  const moduleAllowed = (slug) => !slug || !allowedModules || allowedModules.has(slug);
  const appUrl = (slug) => window.stack?.url(slug) || "https://" + slug + "." + location.hostname;
  const customerUrl = (id) => appUrl("customers") + "/#/kunden/" + encodeURIComponent(id);

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function safeUrl(raw) {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try { const url = new URL(raw, location.origin); return ["http:", "https:"].includes(url.protocol) ? url.href : null; }
    catch { return null; }
  }
  async function json(url, options = {}) {
    const response = await fetch(url, { ...options, headers: { Accept: "application/json", ...options.headers } });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }
  function announce(text) { $("live-status").textContent = text; }
  const severityOf = (item) => (item.severity === "error" ? "critical" : SEVERITY[item.severity] ? item.severity : "info");

  // --- Kennzahlen -------------------------------------------------------------------------------
  // Jede Kachel ist ein Ausschnitt derselben Queue und öffnet genau diesen Ausschnitt (#probleme=<key>),
  // damit Zahl und Liste immer übereinstimmen. Wo die Ziel-App denselben Filter per Adresse kennt,
  // führt „In der App öffnen" im Dialog weiter (presetAppLink).
  const isOffline = (i) => i.module === "doku" && i.object?.type === "Agent";
  const PRESETS = {
    mine: { label: "Meine Tickets", source: "mine", pick: (i) => i.module === "tickets" },
    sla: { label: "SLA gefährdet", pick: (i) => i.module === "tickets" && i.kind === "sla" },
    alarms: { label: "Offene Alarme", pick: (i) => i.kind === "alarm" && !isOffline(i) },
    runbooks: { label: "Runbooks fällig", pick: (i) => i.module === "runbooks" },
    offline: { label: "Geräte offline", pick: isOffline },
  };
  function presetItems(key) {
    const preset = PRESETS[key];
    if (!preset) return queue.items;
    return (preset.source === "mine" ? queue.mine : queue.items).filter(preset.pick);
  }
  function countBy(list) {
    const c = { critical: 0, warning: 0, info: 0 };
    list.forEach((i) => { c[severityOf(i)]++; });
    return c;
  }
  function kpiMeta(key, list, c) {
    if (!list.length) return key === "mine" ? "Nichts, das drängt" : "Nichts offen";
    if (key === "sla") return c.critical + " gerissen · " + c.warning + " gefährdet";
    if (key === "runbooks") {
      const now = Date.now();
      const overdue = list.filter((i) => i.dueAt && Date.parse(i.dueAt) < now).length;
      return overdue ? overdue + " überfällig" : "in den nächsten Tagen";
    }
    if (key === "offline") return "Agenten ohne Meldung";
    if (c.critical) return c.critical + " kritisch";
    return key === "mine" ? "mit Frist oder SLA" : c.warning + " Warnungen";
  }
  function renderKpis() {
    document.querySelectorAll("#kpi-grid > li[data-kpi]").forEach((li) => {
      const key = li.dataset.kpi;
      li.hidden = !moduleAllowed(li.dataset.module);
      if (!queue.loaded) return; // Ladezustand steht im Markup
      const tile = li.querySelector(".kpi");
      const value = tile.querySelector(".kpi-value"), meta = tile.querySelector(".kpi-meta");
      tile.classList.remove("is-danger", "is-warn", "is-ok", "is-muted");
      const unavailable = !queue.available || (PRESETS[key].source === "mine" && !queue.mineAvailable);
      if (unavailable) {
        value.textContent = "–";
        meta.textContent = "Nicht verfügbar";
        tile.classList.add("is-muted");
        return;
      }
      const list = presetItems(key), c = countBy(list);
      value.textContent = list.length;
      meta.textContent = kpiMeta(key, list, c);
      tile.classList.add(c.critical ? "is-danger" : list.length ? "is-warn" : "is-ok");
    });
  }

  // --- Zeilen (zentrale .attention-row aus tokens.css) -------------------------------------------
  function formatAge(iso) {
    const time = iso ? new Date(iso).getTime() : NaN;
    if (!Number.isFinite(time)) return "Zeitpunkt unbekannt";
    const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
    if (minutes < 60) return "seit " + minutes + " Min.";
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return "seit " + hours + " Std.";
    return "seit " + Math.floor(hours / 24) + " Tagen";
  }
  function buildRow(item, { compact = false } = {}) {
    const sev = severityOf(item);
    const row = node("article", "attention-row is-" + sev);
    const badge = node("span", "attention-severity");
    const sign = node("span", "attention-sign", SEVERITY[sev].sign);
    sign.setAttribute("aria-hidden", "true");
    badge.append(sign, SEVERITY[sev].word);
    const main = node("div", "attention-main");
    const objectUrl = safeUrl(item.object?.url) || safeUrl(item.action?.url);
    const title = node(objectUrl ? "a" : "div", "attention-object", item.object?.label || item.problem || "Offene Meldung");
    if (objectUrl) title.href = objectUrl;
    main.append(title);
    if (item.problem && item.problem !== item.object?.label) main.append(node("p", "attention-problem", item.problem));
    const meta = node("p", "attention-meta");
    if (item.customer?.id) {
      const customer = node("a", "", item.customer.name || "Kunde öffnen");
      customer.href = customerUrl(item.customer.id);
      meta.append(customer);
    }
    if (item.since) meta.append(node("span", "", formatAge(item.since)));
    if (!compact) {
      meta.append(node("span", "", "Zuständig: " + (item.ownerName || item.owner || "nicht zugewiesen")));
      if (item.impact) meta.append(node("span", "", "Auswirkung: " + item.impact));
    }
    main.append(meta);
    row.append(badge, main);
    const actionUrl = !compact && safeUrl(item.action?.url);
    if (actionUrl) {
      const wrap = node("div", "attention-action");
      const action = node("a", "btn btn-ghost btn-sm", item.action.label || "Öffnen");
      action.href = actionUrl;
      wrap.append(action);
      row.append(wrap);
    }
    return row;
  }
  function note(className, text) { return node("p", className, text); }
  function skeletons(target, count) {
    for (let i = 0; i < count; i++) {
      const s = node("div", "skeleton-block");
      s.setAttribute("aria-hidden", "true");
      target.append(s);
    }
  }
  function failedBlock(target) {
    const box = node("div", "dash-empty");
    box.append(node("p", "", "Konnte nicht geladen werden. Deine Apps bleiben erreichbar."));
    const retry = node("button", "btn btn-ghost btn-sm", "Erneut laden");
    retry.type = "button";
    retry.addEventListener("click", loadAttention);
    box.append(retry);
    target.append(box);
  }
  const sortQueue = (list) => list.slice().sort((a, b) => (rank[severityOf(a)] - rank[severityOf(b)]) || new Date(a.since).getTime() - new Date(b.since).getTime());

  function renderPanels() {
    const mineList = $("mine-list"), problemsList = $("problems-list");
    mineList.replaceChildren();
    problemsList.replaceChildren();
    $("mine-panel").hidden = !moduleAllowed("tickets");
    if (!queue.loaded) { skeletons(mineList, 3); skeletons(problemsList, 3); return; }
    if (!queue.available) {
      failedBlock(mineList);
      failedBlock(problemsList);
    } else {
      const mine = queue.mineAvailable ? sortQueue(presetItems("mine")) : null;
      if (!mine) mineList.append(note("dash-empty", "Deine Zuständigkeiten sind gerade nicht abrufbar."));
      else if (!mine.length) mineList.append(note("dash-empty", "✓ Keines deiner Tickets hat eine drängende Frist oder SLA."));
      else mine.slice(0, PANEL_ROWS).forEach((item) => mineList.append(buildRow(item, { compact: true })));
      const all = sortQueue(queue.items);
      if (!all.length) problemsList.append(note("dash-empty", queue.degraded.length ? "Keine Meldungen aus den erreichbaren Quellen." : "✓ Alles erledigt — keine offenen Meldungen."));
      else all.slice(0, PANEL_ROWS).forEach((item) => problemsList.append(buildRow(item, { compact: true })));
    }
    const c = countBy(queue.items);
    $("attention-total").textContent = queue.available ? "(" + queue.items.length + ")" : "";
    $("attention-summary").hidden = queue.loaded && !queue.available;
    $("attention-summary").textContent = !queue.available ? ""
      : (queue.items.length ? c.critical + " kritisch · " + c.warning + " Warnungen · " + c.info + " Hinweise" : "Nach Dringlichkeit sortiert.")
        + (activeCustomer ? " · Kunde: " + (activeCustomer.name || activeCustomer.id) : "");
    const degraded = $("worklist-degraded");
    degraded.replaceChildren();
    if (queue.available && queue.degraded.length) {
      const banner = node("div", "degraded-banner");
      const names = queue.degraded.map((d) => (bySlug.has(d.module) ? nameOf(bySlug.get(d.module)) : d.module)).filter(Boolean);
      banner.append(node("span", "", "! " + queue.degraded.length + (queue.degraded.length === 1 ? " Quelle" : " Quellen") + " nicht erreichbar (" + names.join(", ") + ") — die Zahlen sind unvollständig."));
      const retry = node("button", "btn btn-ghost btn-sm", "Erneut versuchen");
      retry.type = "button";
      retry.addEventListener("click", loadAttention);
      banner.append(retry);
      degraded.append(banner);
    }
  }
  function renderWorklist() { renderKpis(); renderPanels(); }

  // --- Dialog „Offene Probleme" ------------------------------------------------------------------
  function selectedItems() {
    let list = queue.mineOn ? queue.mine : queue.items;
    const preset = PRESETS[queue.preset];
    if (preset) list = (preset.source === "mine" ? queue.mine : list).filter(preset.pick);
    return sortQueue(list.filter((item) => queue.severity === "all" || severityOf(item) === queue.severity));
  }
  function presetAppLink() {
    if (queue.preset === "mine" && username && moduleAllowed("tickets")) {
      return { href: appUrl("tickets") + "/#/tickets?assignee=" + encodeURIComponent(username), label: "Alle meine Tickets im Service Desk" };
    }
    if (queue.preset === "sla" && moduleAllowed("tickets")) {
      return { href: appUrl("tickets") + "/#/tickets?sla=gefaehrdet", label: "SLA-gefährdete Tickets im Service Desk" };
    }
    if (queue.preset === "runbooks" && moduleAllowed("runbooks")) {
      return { href: appUrl("runbooks") + "/#/runs?overdue=true", label: "Überfällige Durchläufe in Runbooks" };
    }
    return null;
  }
  function renderProblems() {
    const body = $("attention-body"), mine = $("mine-toggle");
    body.replaceChildren();
    mine.classList.toggle("hidden", !queue.available);
    mine.disabled = !queue.mineAvailable;
    mine.textContent = queue.mineAvailable ? "Meine Arbeit (" + queue.mine.length + ")" : "Meine Arbeit nicht verfügbar";
    mine.setAttribute("aria-pressed", String(queue.mineOn));
    $("severity-filter").value = queue.severity;
    $("preset-filter").value = queue.preset;
    const link = presetAppLink(), linkEl = $("preset-app-link");
    linkEl.classList.toggle("hidden", !link);
    if (link) { linkEl.href = link.href; linkEl.textContent = link.label; }
    $("problems-title").textContent = PRESETS[queue.preset] ? PRESETS[queue.preset].label : "Offene Probleme";
    $("attention-context").classList.toggle("hidden", !activeCustomer);
    $("attention-context-text").textContent = activeCustomer ? "Kunde: " + (activeCustomer.name || activeCustomer.id) : "";
    const degraded = $("attention-degraded");
    degraded.replaceChildren();
    if (queue.degraded.length) {
      const names = queue.degraded.map((d) => (bySlug.has(d.module) ? nameOf(bySlug.get(d.module)) : d.module)).filter(Boolean);
      const details = node("details", "degraded-note");
      details.append(node("summary", "", queue.degraded.length + " Quellen nicht erreichbar. Ergebnisse sind unvollständig."));
      details.append(node("p", "", names.join(", ")));
      degraded.append(details);
    }
    const all = selectedItems(), pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    queue.page = Math.min(queue.page, pages - 1);
    if (!queue.loaded) skeletons(body, 3);
    else if (!queue.available) body.append(emptyState("Probleme konnten nicht geladen werden", "Bitte erneut aktualisieren. Deine Apps bleiben erreichbar."));
    else if (!all.length) {
      const filtered = queue.mineOn || queue.severity !== "all" || queue.preset !== "all";
      body.append(emptyState(filtered ? "Keine passenden Probleme" : queue.degraded.length ? "Keine Meldungen aus den erreichbaren Quellen" : "Alles erledigt.",
        filtered ? "Ändere Dringlichkeit oder Art, oder deaktiviere „Meine Arbeit“." : queue.degraded.length ? "Die Übersicht ist unvollständig. Aktualisiere sie später erneut." : "Aktuell liegen keine offenen Meldungen vor."));
    } else {
      const list = node("div", "problems-list");
      all.slice(queue.page * PAGE_SIZE, (queue.page + 1) * PAGE_SIZE).forEach((item) => list.append(buildRow(item)));
      body.append(list);
    }
    $("attention-page-status").textContent = !queue.loaded ? "Wird geladen …" : !queue.available ? "Nicht verfügbar" : all.length
      ? (queue.page * PAGE_SIZE + 1) + "–" + Math.min((queue.page + 1) * PAGE_SIZE, all.length) + " von " + all.length + " Problemen"
      : "0 Probleme";
    $("attention-prev").disabled = queue.page === 0 || !queue.available;
    $("attention-next").disabled = queue.page >= pages - 1 || !queue.available;
  }
  function emptyState(title, description) {
    const el = node("div", "problem-empty");
    el.append(node("h3", "", title), node("p", "", description));
    return el;
  }
  function openDialog(preset) {
    queue.preset = PRESETS[preset] ? preset : "all";
    queue.severity = "all";
    queue.mineOn = false;
    queue.page = 0;
    renderProblems();
    if (!dialog.open) {
      dialogOpener = document.activeElement;
      dialog.showModal();
      window.stackDialog?.trap(dialog, { onClose: () => dialog.close(), returnFocusTo: dialogOpener });
    }
    $("attention-close").focus();
  }
  // #probleme bzw. #probleme=<key> ist die Adresse des Dialogs — die Kacheln sind echte Links
  // und lassen sich teilen oder in einem neuen Tab öffnen.
  function routeFromHash() {
    const m = /^#probleme(?:=([a-z]+))?$/.exec(location.hash);
    if (m) openDialog(m[1] || "all");
  }
  function clearHash() {
    if (location.hash.startsWith("#probleme")) history.replaceState(null, "", location.pathname + location.search);
  }
  window.addEventListener("hashchange", routeFromHash);
  $("attention-open").addEventListener("click", () => openDialog("all"));
  $("attention-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { window.stackDialog?.release(); clearHash(); dialogOpener?.focus(); });
  dialog.addEventListener("click", (ev) => {
    if (ev.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) dialog.close();
  });
  function changeProblemPage() { renderProblems(); $("attention-body").scrollTop = 0; }
  $("severity-filter").addEventListener("change", (ev) => { queue.severity = ev.target.value; queue.page = 0; changeProblemPage(); });
  $("preset-filter").addEventListener("change", (ev) => { queue.preset = ev.target.value; queue.page = 0; changeProblemPage(); });
  $("mine-toggle").addEventListener("click", () => { queue.mineOn = !queue.mineOn; queue.page = 0; changeProblemPage(); });
  $("attention-prev").addEventListener("click", () => { queue.page = Math.max(0, queue.page - 1); changeProblemPage(); });
  $("attention-next").addEventListener("click", () => { queue.page++; changeProblemPage(); });
  $("attention-refresh").addEventListener("click", loadAttention);
  $("attention-context-clear").addEventListener("click", () => {
    if (window.stackShell) window.stackShell.setCustomer(null);
    else { activeCustomer = null; const url = new URL(location.href); url.searchParams.delete("customer"); history.replaceState(null, "", url); queue.page = 0; loadAttention(); }
  });

  async function loadAttention() {
    const id = ++requestNumber;
    currentRequest?.abort();
    const controller = new AbortController();
    currentRequest = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    const busy = (on) => ["worklist", "mine-panel", "problems-panel", "attention-body"].forEach((el) => $(el).setAttribute("aria-busy", String(on)));
    busy(true);
    $("attention-refresh").disabled = true;
    if (!queue.loaded) { renderWorklist(); if (dialog.open) renderProblems(); }
    const params = new URLSearchParams();
    if (activeCustomer?.id) params.set("customer", activeCustomer.id);
    // Ein Fan-out statt zwei (A7-Audit): der Server liefert „alles" und „meine Arbeit" zusammen.
    params.set("includeMine", "1");
    try {
      const data = await json("/api/console/attention?" + params, { signal: controller.signal });
      if (id !== requestNumber) return;
      queue.loaded = true;
      queue.available = Array.isArray(data.items);
      queue.mineAvailable = Array.isArray(data.mine);
      queue.items = queue.available ? data.items : [];
      queue.mine = queue.mineAvailable ? data.mine : [];
      queue.degraded = queue.available && Array.isArray(data.degraded) ? data.degraded : [];
      if (!queue.mineAvailable) queue.mineOn = false;
      announce(queue.available ? queue.items.length + " offene Probleme, davon " + countBy(queue.items).critical + " kritisch." : "Problemübersicht momentan nicht verfügbar.");
    } catch {
      if (id !== requestNumber) return;
      Object.assign(queue, { loaded: true, available: false, mineAvailable: false, items: [], mine: [], degraded: [], mineOn: false });
      announce("Problemübersicht momentan nicht verfügbar.");
    } finally {
      clearTimeout(timer);
      if (id === requestNumber) { busy(false); $("attention-refresh").disabled = false; }
    }
    renderWorklist();
    if (dialog.open) renderProblems();
  }

  // --- Katalog ----------------------------------------------------------------------------------
  // Favoriten stehen als eigene Gruppe oben, beide Gruppen in der festen Katalog-Reihenfolge
  // (Nutzerentscheidung: nie nach Nutzung umsortieren). Eine Karte steht nur in einer Gruppe.
  function placeCards() {
    const favGrid = $("favorites-grid"), mainGrid = $("module-grid");
    const focused = document.activeElement;
    cards.forEach((card) => {
      const target = favorites.includes(card.dataset.slug) && allowed(card) ? favGrid : mainGrid;
      if (card.parentNode !== target) target.append(card);
    });
    if (focused && focused !== document.activeElement && document.contains(focused)) focused.focus();
  }
  function applyFilter() {
    const q = $("module-search").value.trim().toLocaleLowerCase("de");
    let visible = 0, visibleFav = 0;
    cards.forEach((card) => {
      const inCategory = category === "all" || card.dataset.group === category;
      const matches = (nameOf(card) + " " + card.querySelector(".desc").textContent).toLocaleLowerCase("de").includes(q);
      const show = allowed(card) && inCategory && matches;
      card.classList.toggle("hidden", !show);
      if (show) { visible++; if (card.parentNode === $("favorites-grid")) visibleFav++; }
    });
    $("favorites-group").classList.toggle("hidden", visibleFav === 0);
    $("all-apps-title").textContent = visibleFav ? (category === "all" ? "Weitere Apps" : "Weitere Apps: " + titles[category]) : titles[category];
    $("all-apps-title").parentNode.classList.toggle("hidden", visible - visibleFav === 0);
    $("module-search-status").textContent = visible + (visible === 1 ? " App" : " Apps") + (q ? " gefunden für „" + q + "“." : " in " + titles[category] + ".");
    $("module-empty").classList.toggle("hidden", visible !== 0);
    filters.forEach((button) => {
      const on = button.dataset.filter === category;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll("[data-count]").forEach((el) => {
      const group = el.dataset.count;
      el.textContent = cards.filter((card) => allowed(card) && (group === "all" || group === card.dataset.group)).length;
    });
  }
  filters.forEach((button) => button.addEventListener("click", () => { category = button.dataset.filter; applyFilter(); }));
  $("module-search").addEventListener("input", applyFilter);
  $("module-reset").addEventListener("click", () => { category = "all"; $("module-search").value = ""; applyFilter(); $("module-search").focus(); });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey || ev.defaultPrevented || dialog.open || window.stackDialog?.isOpen()) return;
    if (document.activeElement?.matches("input, textarea, select, [contenteditable=true]")) return;
    ev.preventDefault();
    $("module-search").focus();
  });

  const STAR = (fill) => '<svg viewBox="0 0 24 24" width="18" height="18" fill="' + fill + '" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  function renderFavorites() {
    document.querySelectorAll("[data-favorite]").forEach((button) => {
      const slug = button.dataset.favorite, isFavorite = favorites.includes(slug), name = nameOf(bySlug.get(slug));
      button.setAttribute("aria-pressed", String(isFavorite));
      button.setAttribute("aria-label", name + (isFavorite ? " aus Favoriten entfernen" : " als Favorit speichern"));
      button.title = isFavorite ? "Aus Favoriten entfernen" : "Als Favorit speichern";
      button.firstElementChild.innerHTML = STAR(isFavorite ? "currentColor" : "none");
      button.disabled = saving;
    });
  }
  document.querySelectorAll("[data-favorite]").forEach((button) => button.addEventListener("click", async () => {
    if (saving) return;
    const message = $("favorite-status");
    if (!navAvailable) {
      message.textContent = "Favoriten sind gerade nicht verfügbar. Bitte versuche es später erneut.";
      message.classList.remove("hidden");
      return;
    }
    const slug = button.dataset.favorite;
    const next = favorites.includes(slug) ? favorites.filter((s) => s !== slug) : [...favorites, slug];
    saving = true;
    renderFavorites();
    try {
      const result = await json("/api/console/prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ favorites: next }) });
      favorites = Array.isArray(result.prefs?.favorites) ? result.prefs.favorites : next;
      message.classList.add("hidden");
      placeCards();
      applyFilter();
      announce(favorites.includes(slug) ? nameOf(bySlug.get(slug)) + " steht jetzt bei den Favoriten." : nameOf(bySlug.get(slug)) + " aus den Favoriten entfernt.");
      window.stackShell?.refreshNav();
    } catch {
      message.textContent = "Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.";
      message.classList.remove("hidden");
    } finally {
      saving = false;
      renderFavorites();
      // Die Karte ist in die andere Gruppe gewandert — der Fokus bleibt auf ihrem Stern.
      if (!button.closest(".hidden")) button.focus();
    }
  }));

  async function loadNav() {
    try {
      const data = await json("/api/console/nav");
      if (!Array.isArray(data.modules)) throw new Error("Invalid navigation");
      navAvailable = true;
      username = typeof data.user?.username === "string" ? data.user.username : "";
      allowedModules = new Set(data.modules.filter((m) => m && m.allowed !== false).map((m) => m.slug));
      data.modules.forEach((mod) => { const card = bySlug.get(mod.slug); if (card) card.dataset.allowed = String(mod.allowed !== false); });
      if (!saving) favorites = Array.isArray(data.prefs?.favorites) ? data.prefs.favorites : [];
      const mineAll = $("mine-all");
      if (username) {
        mineAll.removeAttribute("data-link");
        mineAll.href = appUrl("tickets") + "/#/tickets?assignee=" + encodeURIComponent(username);
        mineAll.textContent = "Alle meine Tickets";
      }
      const list = $("recent-customers-list");
      list.replaceChildren();
      const recent = Array.isArray(data.prefs?.recentCustomers) ? data.prefs.recentCustomers : [];
      recent.slice(0, 5).forEach((customer) => {
        if (!customer.id || bySlug.get("customers")?.dataset.allowed === "false") return;
        const link = node("a", "recent-customer");
        link.href = customerUrl(customer.id);
        link.title = [customer.name, customer.number].filter(Boolean).join(" · ");
        link.append(node("span", "", customer.name || customer.number || "Kunde"));
        link.addEventListener("click", () => window.stackShell?.followCustomer?.({ id: customer.id, name: customer.name, number: customer.number }));
        list.append(link);
      });
      $("recent-customers-section").classList.toggle("hidden", !list.children.length);
    } catch { navAvailable = false; }
    placeCards();
    renderFavorites();
    applyFilter();
    renderWorklist();
    if (dialog.open) renderProblems();
  }

  document.addEventListener("stack:customer", (ev) => {
    const next = ev.detail || null;
    const changed = String(next?.id || "") !== String(activeCustomer?.id || "");
    activeCustomer = next;
    if (changed) { queue.page = 0; loadAttention(); }
    else if (dialog.open) renderProblems();
  });

  // Nur bei sichtbarem Tab pollen (A7-Audit); beim Zurückkommen sofort frisch laden. Bei offenem
  // Dialog bleibt die Liste stehen (Fokus, Seite und Lesestelle) — dort lädt „Aktualisieren".
  let attentionTimer = null;
  function startAttentionPolling() {
    if (!attentionTimer) attentionTimer = setInterval(() => { if (!dialog.open) loadAttention(); }, 60000);
  }
  function stopAttentionPolling() {
    clearInterval(attentionTimer);
    attentionTimer = null;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { startAttentionPolling(); if (!dialog.open) loadAttention(); }
    else stopAttentionPolling();
  });
  if (document.visibilityState === "visible") startAttentionPolling();
  window.addEventListener("focus", () => { if (!dialog.open && !saving) loadNav(); });
  applyFilter();
  renderWorklist();
  routeFromHash();
  loadNav();
  loadAttention();
})();
