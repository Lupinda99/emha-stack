// Dashboard controller. Existing console endpoints, customer context and SSO are retained.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const cards = Array.from(document.querySelectorAll(".app-card[data-slug]"));
  const bySlug = new Map(cards.map(card => [card.dataset.slug, card]));
  const filters = Array.from(document.querySelectorAll("[data-filter]"));
  const titles = { all: "Alle Apps", favorites: "Favoriten", kunden: "Kunden & Dokumentation", service: "Service & Prozesse", infra: "Infrastruktur", tools: "Werkzeuge" };
  const dialog = $("attention-dialog");
  // Move the actual section, so keyboard order matches the mobile layout.
  const mobileLayout = window.matchMedia("(max-width: 640px)");
  function placeRecentCustomers() {
    const anchor = mobileLayout.matches ? document.querySelector(".app-catalog") : $("attention-section");
    anchor.after($("recent-customers-section"));
  }
  mobileLayout.addEventListener("change", placeRecentCustomers);
  placeRecentCustomers();
  const PAGE_SIZE = 6;
  const severityNames = { critical: "Kritisch", warning: "Warnung", info: "Hinweis" };
  const rank = { critical: 0, warning: 1, info: 2 };
  let category = "all", favorites = [], navAvailable = false, saving = false;
  let activeCustomer = window.stackShell?.customer || null;
  const initialCustomerId = new URLSearchParams(location.search).get("customer");
  if (!activeCustomer && initialCustomerId) activeCustomer = { id: initialCustomerId };
  let queue = { items: [], mine: [], degraded: [], available: false, mineAvailable: false, mineOn: false, page: 0, severity: "all", loaded: false };
  let requestNumber = 0, currentRequest = null;
  let dialogOpener = null;
  const nameOf = (card) => card.querySelector(".name").textContent.trim();
  const allowed = (card) => card.dataset.allowed !== "false";
  const customerUrl = (id) => (window.stack?.url("customers") || "https://customers." + location.hostname) + "/#/kunden/" + encodeURIComponent(id);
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
  function recentSlugs() {
    try { const value = JSON.parse(localStorage.getItem("emha_dashboard_recent") || "[]"); return Array.isArray(value) ? value.filter(s => typeof s === "string").slice(0, 5) : []; }
    catch { return []; }
  }
  function recordVisit(slug) {
    try { localStorage.setItem("emha_dashboard_recent", JSON.stringify([slug, ...recentSlugs().filter(s => s !== slug)].slice(0, 5))); } catch {}
  }
  function renderRecent() {
    const list = $("recent-modules-list");
    list.replaceChildren();
    recentSlugs().forEach(slug => {
      const card = bySlug.get(slug);
      if (!card || !allowed(card)) return;
      const link = node("a", "recent-customer", nameOf(card));
      link.href = card.querySelector(".app-link").href;
      link.addEventListener("click", () => recordVisit(slug));
      list.append(link);
    });
    $("recent-modules-section").classList.toggle("hidden", !list.children.length);
  }
  cards.forEach(card => card.querySelector(".app-link").addEventListener("click", () => recordVisit(card.dataset.slug)));

  function applyFilter() {
    const q = $("module-search").value.trim().toLocaleLowerCase("de");
    let visible = 0;
    cards.forEach(card => {
      const slug = card.dataset.slug;
      const inCategory = category === "all" || category === "favorites" && favorites.includes(slug) || card.dataset.group === category;
      const matches = (nameOf(card) + " " + slug + " " + card.querySelector(".desc").textContent).toLocaleLowerCase("de").includes(q);
      const show = allowed(card) && inCategory && matches;
      card.classList.toggle("hidden", !show);
      if (show) visible++;
    });
    $("catalog-heading").textContent = titles[category];
    $("module-count").textContent = visible;
    $("module-search-status").textContent = visible + (visible === 1 ? " App" : " Apps") + (q ? " gefunden für „" + q + "“." : " in " + titles[category] + ".");
    $("module-empty").classList.toggle("hidden", visible !== 0);
    const noFavorites = category === "favorites" && !favorites.some(slug => bySlug.has(slug) && allowed(bySlug.get(slug)));
    $("module-empty-heading").textContent = noFavorites ? "Deine wichtigsten Apps, direkt zur Hand." : "Keine Apps gefunden";
    $("module-empty-description").textContent = noFavorites ? "Markiere Apps mit dem Stern. Sie erscheinen dann hier." : "Versuche einen anderen Suchbegriff oder wähle einen anderen Bereich.";
    filters.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === category)));
    document.querySelectorAll("[data-count]").forEach(el => {
      const group = el.dataset.count;
      el.textContent = cards.filter(card => allowed(card) && (group === "all" || group === "favorites" && favorites.includes(card.dataset.slug) || group === card.dataset.group)).length;
    });
    $("module-count-footer").textContent = cards.filter(allowed).length + " Apps verfügbar";
  }
  filters.forEach(button => button.addEventListener("click", () => {
    category = button.dataset.filter;
    $("module-search").value = "";
    applyFilter();
  }));
  $("module-search").addEventListener("input", applyFilter);
  $("module-reset").addEventListener("click", () => { category = "all"; $("module-search").value = ""; applyFilter(); $("module-search").focus(); });
  document.querySelector(".global-search-trigger").addEventListener("click", () => window.stackShell?.openPalette());
  document.addEventListener("keydown", ev => {
    if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey || dialog.open || window.stackDialog?.isOpen()) return;
    if (document.activeElement?.matches("input, textarea, select, [contenteditable=true]")) return;
    ev.preventDefault();
    $("module-search").focus();
  });

  const STAR_ICON_OUTLINE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  const STAR_ICON_FILLED = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  function renderFavorites() {
    document.querySelectorAll("[data-favorite]").forEach(button => {
      const slug = button.dataset.favorite, isFavorite = favorites.includes(slug), name = nameOf(bySlug.get(slug));
      button.setAttribute("aria-pressed", String(isFavorite));
      button.setAttribute("aria-label", name + (isFavorite ? " aus Favoriten entfernen" : " als Favorit speichern"));
      button.title = isFavorite ? "Aus Favoriten entfernen" : "Als Favorit speichern";
      button.firstElementChild.innerHTML = isFavorite ? STAR_ICON_FILLED : STAR_ICON_OUTLINE;
      button.disabled = saving;
    });
  }
  document.querySelectorAll("[data-favorite]").forEach(button => button.addEventListener("click", async () => {
    if (saving) return;
    const message = $("favorite-status");
    if (!navAvailable) {
      message.textContent = "Favoriten sind gerade nicht verfügbar. Bitte versuche es später erneut.";
      message.classList.remove("hidden");
      return;
    }
    const slug = button.dataset.favorite;
    const next = favorites.includes(slug) ? favorites.filter(s => s !== slug) : [...favorites, slug];
    const nextFocus = category === "favorites" ? button.closest(".app-card").nextElementSibling?.querySelector(".favorite-button") : null;
    saving = true;
    renderFavorites();
    try {
      const result = await json("/api/console/prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ favorites: next }) });
      favorites = Array.isArray(result.prefs?.favorites) ? result.prefs.favorites : next;
      message.classList.add("hidden");
      applyFilter();
      if (button.closest(".app-card").classList.contains("hidden")) (nextFocus && !nextFocus.closest(".hidden") ? nextFocus : $("module-search")).focus();
      announce("Favoriten gespeichert.");
      window.stackShell?.refreshNav();
    } catch {
      message.textContent = "Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.";
      message.classList.remove("hidden");
    } finally { saving = false; renderFavorites(); }
  }));

  async function loadNav() {
    try {
      const data = await json("/api/console/nav");
      if (!Array.isArray(data.modules)) throw new Error("Invalid navigation");
      navAvailable = true;
      data.modules.forEach(mod => { const card = bySlug.get(mod.slug); if (card) card.dataset.allowed = String(mod.allowed !== false); });
      if (!saving) favorites = Array.isArray(data.prefs?.favorites) ? data.prefs.favorites : [];
      const list = $("recent-customers-list");
      list.replaceChildren();
      const recent = Array.isArray(data.prefs?.recentCustomers) ? data.prefs.recentCustomers : [];
      recent.slice(0, 3).forEach(customer => {
        if (!customer.id || bySlug.get("customers")?.dataset.allowed === "false") return;
        const link = node("a", "recent-customer");
        link.href = customerUrl(customer.id);
        link.title = [customer.name, customer.number].filter(Boolean).join(" · ");
        link.append(node("span", "", customer.name));
        link.addEventListener("click", () => window.stackShell?.followCustomer?.({ id: customer.id, name: customer.name, number: customer.number }));
        list.append(link);
      });
      $("recent-customers-section").classList.toggle("hidden", !list.children.length);
    } catch { navAvailable = false; }
    renderFavorites();
    applyFilter();
    renderRecent();
  }

  function formatAge(iso) {
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return "Zeitpunkt unbekannt";
    const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
    if (minutes < 60) return "Seit " + minutes + " Min.";
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return "Seit " + hours + " Std.";
    return "Seit " + Math.floor(hours / 24) + " Tagen";
  }
  function renderSummary() {
    const count = queue.items.length;
    $("attention-total").textContent = queue.available ? count : queue.loaded ? "?" : "…";
    $("attention-summary").textContent = !queue.loaded ? "Übersicht wird geladen."
      : !queue.available ? "Daten momentan nicht verfügbar."
      : queue.degraded.length ? queue.degraded.length + " Quellen nicht erreichbar."
      : count === 0 ? "Keine offenen Meldungen."
      : "Nach Dringlichkeit sortiert.";
    $("severity-counts").classList.toggle("hidden", !queue.available || count === 0);
    for (const severity of ["critical", "warning", "info"]) {
      $(severity + "-count").textContent = queue.items.filter(item => item.severity === severity).length;
    }
    const open = $("attention-open");
    open.firstChild.textContent = !queue.available && queue.loaded ? "Details & erneut laden " : "Probleme ansehen ";
    open.setAttribute("aria-label", queue.available ? count + " offene Probleme ansehen" : "Problemübersicht öffnen");
  }
  function buildRow(item) {
    const row = node("article", "problem-row is-" + (severityNames[item.severity] ? item.severity : "info"));
    const top = node("div", "problem-top");
    top.append(node("span", "problem-severity", severityNames[item.severity] || "Hinweis"));
    if (item.customer?.id) {
      const customer = node("a", "problem-customer", item.customer.name || "Kunde öffnen");
      customer.href = customerUrl(item.customer.id);
      top.append(customer);
    }
    row.append(top);
    const main = node("div", "problem-main"), content = node("div");
    content.append(node("h3", "", item.problem || "Offene Meldung"));
    if (item.object?.label) {
      const url = safeUrl(item.object.url);
      const object = node(url ? "a" : "span", "problem-object", item.object.label);
      if (url) object.href = url;
      content.append(object);
    }
    const meta = node("div", "problem-meta");
    meta.append(node("span", "", formatAge(item.since)));
    meta.append(node("span", "", "Zuständig: " + (item.ownerName || item.owner || "nicht zugewiesen")));
    if (item.impact) meta.append(node("span", "", "Auswirkung: " + item.impact));
    content.append(meta);
    main.append(content);
    if (item.action?.url) {
      const url = safeUrl(item.action.url);
      if (url) {
        const action = node("a", "overview-button", item.action.label || "Öffnen");
        action.href = url;
        main.append(action);
      }
    }
    row.append(main);
    return row;
  }
  function empty(title, description) {
    const el = node("div", "problem-empty");
    el.append(node("h3", "", title), node("p", "", description));
    return el;
  }
  function selectedItems() {
    return (queue.mineOn ? queue.mine : queue.items)
      .filter(item => queue.severity === "all" || item.severity === queue.severity)
      .slice().sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || new Date(a.since).getTime() - new Date(b.since).getTime());
  }
  function renderProblems() {
    const body = $("attention-body"), mine = $("mine-toggle");
    body.replaceChildren();
    mine.classList.toggle("hidden", !queue.available);
    mine.disabled = !queue.mineAvailable;
    mine.textContent = queue.mineAvailable ? "Meine Arbeit (" + queue.mine.length + ")" : "Meine Arbeit nicht verfügbar";
    mine.setAttribute("aria-pressed", String(queue.mineOn));
    $("attention-context").classList.toggle("hidden", !activeCustomer);
    $("attention-context-text").textContent = activeCustomer ? "Kunde: " + (activeCustomer.name || activeCustomer.id) : "";
    const degraded = $("attention-degraded");
    degraded.replaceChildren();
    if (queue.degraded.length) {
      const names = queue.degraded.map(d => bySlug.has(d.module) ? nameOf(bySlug.get(d.module)) : d.module).filter(Boolean);
      const note = node("details", "degraded-note");
      note.append(node("summary", "", queue.degraded.length + " Quellen nicht erreichbar. Ergebnisse sind unvollständig."));
      note.append(node("p", "", names.join(", ")));
      degraded.append(note);
    }
    const all = selectedItems(), pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    queue.page = Math.min(queue.page, pages - 1);
    if (!queue.loaded) {
      for (let i = 0; i < 3; i++) { const skeleton = node("div", "problem-loading"); skeleton.setAttribute("aria-hidden", "true"); body.append(skeleton); }
    } else if (!queue.available) {
      body.append(empty("Probleme konnten nicht geladen werden", "Bitte erneut aktualisieren. Deine Apps bleiben erreichbar."));
    } else if (!all.length) {
      const filtered = queue.mineOn || queue.severity !== "all";
      body.append(empty(filtered ? "Keine passenden Probleme" : queue.degraded.length ? "Keine Meldungen aus den erreichbaren Quellen" : "Alles erledigt.",
        filtered ? "Ändere die Dringlichkeit oder deaktiviere „Meine Arbeit“." : queue.degraded.length ? "Die Übersicht ist unvollständig. Aktualisiere sie später erneut." : "Aktuell liegen keine offenen Meldungen vor."));
    } else {
      all.slice(queue.page * PAGE_SIZE, (queue.page + 1) * PAGE_SIZE).forEach(item => body.append(buildRow(item)));
    }
    $("attention-page-status").textContent = !queue.loaded ? "Wird geladen …" : !queue.available ? "Nicht verfügbar" : all.length
      ? (queue.page * PAGE_SIZE + 1) + "–" + Math.min((queue.page + 1) * PAGE_SIZE, all.length) + " von " + all.length + " Problemen"
      : "0 Probleme";
    $("attention-prev").disabled = queue.page === 0 || !queue.available;
    $("attention-next").disabled = queue.page >= pages - 1 || !queue.available;
  }
  async function loadAttention() {
    const id = ++requestNumber;
    currentRequest?.abort();
    const controller = new AbortController();
    currentRequest = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    $("attention-section").setAttribute("aria-busy", "true");
    $("attention-body").setAttribute("aria-busy", "true");
    $("attention-refresh").disabled = true;
    if (!queue.loaded) { renderSummary(); renderProblems(); }
    const params = new URLSearchParams();
    if (activeCustomer?.id) params.set("customer", activeCustomer.id);
    // Ein Fan-out statt zwei (A7-Audit: "doppelter Fan-out pro Tab und Minute") — der Server
    // liefert "alles" und "meine Arbeit" aus demselben Durchlauf zurueck.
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
      renderSummary(); renderProblems();
      announce(queue.available ? queue.items.length + " offene Probleme, davon " + queue.items.filter(i => i.severity === "critical").length + " kritisch." : "Problemübersicht momentan nicht verfügbar.");
    } catch (err) {
      if (id !== requestNumber) return;
      queue.loaded = true;
      queue.available = false;
      queue.mineAvailable = false;
      queue.items = [];
      queue.mine = [];
      queue.degraded = [];
      queue.mineOn = false;
      renderSummary(); renderProblems();
      announce("Problemübersicht momentan nicht verfügbar.");
    } finally {
      clearTimeout(timer);
      if (id === requestNumber) {
        $("attention-section").setAttribute("aria-busy", "false");
        $("attention-body").setAttribute("aria-busy", "false");
        $("attention-refresh").disabled = false;
      }
    }
  }
  $("attention-open").addEventListener("click", () => {
    dialogOpener = document.activeElement;
    queue.page = 0;
    renderProblems();
    dialog.showModal();
    window.stackDialog?.trap(dialog, { onClose: () => dialog.close(), returnFocusTo: dialogOpener });
    $("attention-close").focus();
  });
  $("attention-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { window.stackDialog?.release(); dialogOpener?.focus(); });
  dialog.addEventListener("click", ev => {
    if (ev.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) dialog.close();
  });
  function changeProblemPage() { renderProblems(); $("attention-body").scrollTop = 0; }
  $("severity-filter").addEventListener("change", ev => { queue.severity = ev.target.value; queue.page = 0; changeProblemPage(); });
  $("mine-toggle").addEventListener("click", () => { queue.mineOn = !queue.mineOn; queue.page = 0; changeProblemPage(); });
  $("attention-prev").addEventListener("click", () => { queue.page = Math.max(0, queue.page - 1); changeProblemPage(); });
  $("attention-next").addEventListener("click", () => { queue.page++; changeProblemPage(); });
  $("attention-refresh").addEventListener("click", loadAttention);
  $("attention-context-clear").addEventListener("click", () => {
    if (window.stackShell) window.stackShell.setCustomer(null);
    else { activeCustomer = null; const url = new URL(location.href); url.searchParams.delete("customer"); history.replaceState(null, "", url); queue.page = 0; loadAttention(); }
  });
  document.addEventListener("stack:customer", ev => {
    const next = ev.detail || null;
    const changed = String(next?.id || "") !== String(activeCustomer?.id || "");
    activeCustomer = next;
    if (changed) { queue.page = 0; loadAttention(); }
    else if (dialog.open) renderProblems();
  });
  // Preserve dialog focus, page and scroll during reading. Refresh on demand there.
  // Nur bei sichtbarem Tab pollen (A7-Audit): der Timer laeuft komplett nicht mehr im
  // Hintergrund-Tab, statt jede Minute ungenutzt aufzuwachen und wieder einzuschlafen. Wird der
  // Tab wieder sichtbar, gibt es sofort eine frische Antwort statt bis zu 60 s auf den naechsten
  // Tick zu warten.
  let attentionTimer = null;
  function startAttentionPolling() {
    if (attentionTimer) return;
    attentionTimer = setInterval(() => { if (!dialog.open) loadAttention(); }, 60000);
  }
  function stopAttentionPolling() {
    if (!attentionTimer) return;
    clearInterval(attentionTimer);
    attentionTimer = null;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      startAttentionPolling();
      if (!dialog.open) loadAttention();
    } else {
      stopAttentionPolling();
    }
  });
  if (document.visibilityState === "visible") startAttentionPolling();
  window.addEventListener("focus", () => { if (!dialog.open && !saving) loadNav(); });
  applyFilter(); renderRecent(); loadNav(); loadAttention();
})();
