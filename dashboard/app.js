// Dashboard = Operations Console (Umbau 2026-09-22, Auftrag
// docs/superpowers/plans/2026-09-22-auftrag-umsetzung-dashboard.md, Vertrag
// docs/superpowers/specs/2026-09-22-ops-console-design.md Abschnitt 2.1/2.5).
//
// Zwei Datenquellen, beide optional (die Seite ist statisch, `/api/console/*` kommt erst mit dem
// Kundenstamm-Ausbau parallel dieser Runde — bis dahin läuft alles im "statischen Modus" weiter,
// genau wie die Seite heute schon ohne Backend auskommt):
//   GET /api/console/nav        -> Rechte je Modul, Favoriten, zuletzt geöffnete Kunden
//   GET /api/console/attention  -> Attention Queue (Fan-out über alle Module im Kundenstamm)
// Beides `same-origin`, kein Secret hier — die Console-API prüft `X-Console-Auth`/`X-Internal-Auth`
// serverseitig, dieser Client schickt nur `credentials: "same-origin"` (Standard) mit.
(function () {
  "use strict";

  const stack = window.stack || null; // aus /shared/links.js — liefert stack.url(app), stack.domain

  // ---------------------------------------------------------------------
  // Modul-Register: jede Kachel/jeder Toolbox-Chip trägt data-slug. Eine Stelle, die beide Formen
  // gleich behandelt, statt Kacheln und Chips getrennt zu verdrahten.
  // ---------------------------------------------------------------------
  const moduleEls = Array.from(document.querySelectorAll("[data-slug]"));
  const moduleBySlug = new Map(moduleEls.map((el) => [el.dataset.slug, el]));

  function moduleLabel(el) {
    const name = el.querySelector(".name");
    if (name) return name.textContent.trim();
    const span = el.querySelector("span");
    return span ? span.textContent.trim() : el.dataset.slug;
  }
  function moduleIcon(el) {
    const svg = el.querySelector("svg");
    return svg ? svg.cloneNode(true) : null;
  }

  function customersUrl() {
    return stack ? stack.url("customers") : `https://customers.${location.hostname.split(".").slice(1).join(".") || location.hostname}`;
  }
  function customerRecordUrl(id) {
    return `${customersUrl()}/#/kunden/${encodeURIComponent(id)}`;
  }

  // ---------------------------------------------------------------------
  // Live-Region — dasselbe Muster wie know/public/app.js (announce() an #live-status): leeren und
  // kurz warten erzwingt die Ansage auch bei zweimal derselben Meldung. Hier zusätzlich nur bei
  // tatsächlicher Änderung aufgerufen (Auftrag 2: "nur bei Änderung").
  // ---------------------------------------------------------------------
  const liveStatus = document.getElementById("live-status");
  let lastAnnounced = "";
  function announce(message) {
    if (!liveStatus || message === lastAnnounced) return;
    lastAnnounced = message;
    liveStatus.textContent = "";
    setTimeout(() => {
      liveStatus.textContent = message;
    }, 50);
  }

  // ---------------------------------------------------------------------
  // Zeitformat: "seit 4 Min." / "seit 26 h" / "seit 3 Tage" (Auftrag 1b, wörtliche Beispiele).
  // ---------------------------------------------------------------------
  function formatAge(iso) {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return "seit unbekannt";
    const minutes = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (minutes < 60) return `seit ${minutes} Min.`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `seit ${hours} h`;
    const days = Math.round(hours / 24);
    return days === 1 ? "seit 1 Tag" : `seit ${days} Tage`;
  }

  // ---------------------------------------------------------------------
  // "Zuletzt verwendet" (lokal, localStorage) — bestehende Funktion, unverändert im Prinzip,
  // jetzt slug-basiert statt href-basiert, damit sie Kacheln UND Toolbox-Chips gleich behandelt.
  // Bleibt aktiv als Fallback: ohne Console-API ist das die einzige Wiedereinstiegshilfe.
  // ---------------------------------------------------------------------
  const RECENT_KEY = "emha_dashboard_recent";
  const MAX_RECENT = 5;
  function getRecentSlugs() {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    } catch {
      return [];
    }
  }
  function recordVisit(slug) {
    try {
      const list = getRecentSlugs().filter((s) => s !== slug);
      list.unshift(slug);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
    } catch {
      // localStorage unavailable (private mode etc.) — reine Konvenienz, fine to skip.
    }
  }
  moduleEls.forEach((el) => {
    el.addEventListener("click", () => recordVisit(el.dataset.slug));
  });

  function renderChipList(containerId, sectionId, entries) {
    const section = document.getElementById(sectionId);
    const list = document.getElementById(containerId);
    if (!section || !list) return;
    if (entries.length === 0) {
      section.classList.add("hidden");
      list.innerHTML = "";
      return;
    }
    section.classList.remove("hidden");
    list.innerHTML = "";
    entries.forEach((entry) => list.appendChild(entry));
  }

  function moduleChip(slug, labelOverride) {
    const source = moduleBySlug.get(slug);
    if (!source) return null;
    const link = document.createElement("a");
    link.className = "chip";
    link.href = source.getAttribute("href");
    const icon = moduleIcon(source);
    if (icon) link.appendChild(icon);
    const label = document.createElement("span");
    label.textContent = labelOverride || moduleLabel(source);
    link.appendChild(label);
    link.addEventListener("click", () => recordVisit(slug));
    return link;
  }

  function renderRecentModulesLocal() {
    const entries = getRecentSlugs()
      .map((slug) => moduleChip(slug))
      .filter(Boolean);
    renderChipList("recent-modules-list", "recent-modules-section", entries);
  }

  // ---------------------------------------------------------------------
  // Modulsuche (bestehend, jetzt sekundär unter der Queue) — durchsucht Kacheln (Name+Beschreibung)
  // und Toolbox-Chips (Name), unabhängig von der Rechtefilterung der Console-API.
  // ---------------------------------------------------------------------
  const searchInput = document.getElementById("module-search");
  const searchStatus = document.getElementById("module-search-status");
  function applyFilter() {
    const q = searchInput.value.trim().toLowerCase();
    let visible = 0;
    let total = 0;
    moduleEls.forEach((el) => {
      if (el.dataset.allowed === "false") return; // nicht berechtigt: zählt nicht mit, bleibt versteckt
      total++;
      const name = moduleLabel(el).toLowerCase();
      const descEl = el.querySelector(".desc");
      const desc = descEl ? descEl.textContent.toLowerCase() : "";
      const match = !q || name.includes(q) || desc.includes(q);
      // .hidden (tokens.css, !important) — nicht das native `hidden`-Attribut, das mit der
      // eigenen `.module { display: flex }`/`.chip { display: inline-flex }`-Regel (gleiche
      // Spezifität, eigenes Stylesheet) je nach Quellreihenfolge überschrieben werden kann.
      el.classList.toggle("hidden", !match);
      if (match) visible++;
    });
    searchStatus.textContent = q ? `${visible} von ${total} Modulen passend zu „${q}“` : "";
  }
  searchInput.addEventListener("input", applyFilter);

  // "/" fokussiert die Suche von überall, außer man tippt schon woanders (Command Palette bekommt
  // Ctrl+K von der Shell — dieses Kürzel bleibt für die sekundäre Modulsuche, Auftrag 1e).
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "/") return;
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) return;
    ev.preventDefault();
    searchInput.focus();
  });

  function updateFooterCount() {
    const count = moduleEls.filter((el) => el.dataset.allowed !== "false").length;
    const el = document.getElementById("module-count-footer");
    if (el) el.textContent = `${count} Module aktiv`;
  }

  // ---------------------------------------------------------------------
  // GET /api/console/nav — Rechte, Favoriten, zuletzt geöffnete Kunden. 404/Netzwerkfehler heißt:
  // Console noch nicht aktiv, statischer Modus — alle Module zeigen, lokale "Zuletzt verwendet"
  // als Fallback.
  // ---------------------------------------------------------------------
  async function loadNav() {
    let res;
    try {
      res = await fetch("/api/console/nav", { headers: { Accept: "application/json" } });
    } catch {
      res = null;
    }
    if (!res || !res.ok) {
      updateFooterCount();
      renderRecentModulesLocal();
      return null;
    }
    let data;
    try {
      data = await res.json();
    } catch {
      updateFooterCount();
      renderRecentModulesLocal();
      return null;
    }

    (data.modules || []).forEach((mod) => {
      const el = moduleBySlug.get(mod.slug);
      if (!el) return;
      const allowed = mod.allowed !== false;
      el.dataset.allowed = allowed ? "true" : "false";
      el.classList.toggle("hidden", !allowed);
    });
    updateFooterCount();
    applyFilter(); // Suchstatus/Sichtbarkeit neu bewerten, falls schon getippt wurde

    const prefs = data.prefs || {};
    const recentCustomers = Array.isArray(prefs.recentCustomers) ? prefs.recentCustomers : [];
    renderChipList(
      "recent-customers-list",
      "recent-customers-section",
      recentCustomers.map((c) => {
        const link = document.createElement("a");
        link.className = "chip";
        link.href = customerRecordUrl(c.id);
        const label = document.createElement("span");
        label.textContent = c.number ? `${c.name} · ${c.number}` : c.name;
        link.appendChild(label);
        link.addEventListener("click", () => setCustomerContext({ id: c.id, name: c.name, number: c.number }));
        return link;
      })
    );

    const favorites = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    renderChipList(
      "favorites-list",
      "favorites-section",
      favorites.map((slug) => moduleChip(slug)).filter(Boolean)
    );

    return data;
  }

  // ---------------------------------------------------------------------
  // Kundenkontext: window.stackShell (shared/app-shell.js) ist die verbindliche Adresse — window.stack
  // ist von links.js eingefroren (Object.freeze), app-shell.js kann .customer/.setCustomer deshalb
  // nicht dort anhängen und veröffentlicht sie stattdessen unter window.stackShell (siehe dessen
  // Kopfkommentar: "window.stack ist von links.js eingefroren, also ist window.stackShell die
  // verbindliche Adresse"). Ereignis "stack:customer" auf document bleibt wie im Vertrag 2.1.
  // Defensiv gelesen, falls app-shell.js (noch) nicht geladen ist — dann trägt ?customer= in der
  // Adresse die Vorbelegung, ganz ohne Shell.
  // ---------------------------------------------------------------------
  let activeCustomer = null;
  (function initCustomerFromUrl() {
    const shell = window.stackShell;
    if (shell && shell.customer) activeCustomer = shell.customer;
    else {
      const fromUrl = new URLSearchParams(location.search).get("customer");
      if (fromUrl) activeCustomer = { id: fromUrl, name: null, number: null };
    }
  })();

  function setCustomerContext(customer) {
    activeCustomer = customer;
    try {
      if (window.stackShell && typeof window.stackShell.setCustomer === "function") {
        window.stackShell.setCustomer(customer);
      }
    } catch {
      // Shell (noch) nicht geladen — Klick navigiert trotzdem zur Kundenakte.
    }
  }

  document.addEventListener("stack:customer", (ev) => {
    activeCustomer = (ev && ev.detail) || null;
    loadAttention();
  });

  function renderCustomerContextRow() {
    const row = document.getElementById("attention-context");
    const text = document.getElementById("attention-context-text");
    const clear = document.getElementById("attention-context-clear");
    if (!row || !text || !clear) return;
    if (!activeCustomer) {
      row.classList.add("hidden");
      return;
    }
    row.classList.remove("hidden");
    text.textContent = `Nur ${activeCustomer.name || "diesen Kunden"}`;
    clear.onclick = () => {
      activeCustomer = null;
      const url = new URL(location.href);
      url.searchParams.delete("customer");
      history.replaceState(null, "", url.toString());
      loadAttention();
    };
  }

  // Review-Korrektur B11 (docs/plans/2026-09-22-review1-frontend.md): URLs aus dem Fan-out über die
  // 15 Module (Attention Queue) ungeprüft in href/location.assign zu übernehmen, erlaubt einer
  // kompromittierten oder fehlerhaften Quelle ein `javascript:`-Ziel — die CSP (script-src 'self')
  // hält das nicht auf, weil kein externes Skript geladen wird. Nur http(s) durchlassen.
  function safeUrl(raw) {
    try {
      const u = new URL(raw, location.origin);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return u.href;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // Attention Queue
  // ---------------------------------------------------------------------
  const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 };
  // Wortlaut aus shared/tokens.css (Kommentar bei .attention-row: "● kritisch, ! Warnung, i Info" —
  // das Zeichen ist aria-hidden, das Wort trägt die Aussage für alle, die die Farbe nicht sehen).
  const SEVERITY_SIGN = { critical: "●", warning: "!", info: "i" };
  const SEVERITY_WORD = { critical: "kritisch", warning: "Warnung", info: "Info" };

  let queueState = { items: [], mineItems: [], degraded: [], healthy: null, mineOn: false, available: false };

  function metaField(labelText, valueText) {
    const span = document.createElement("span");
    span.textContent = `${labelText}: ${valueText}`;
    return span;
  }

  // Markup laut Review-Korrektur B7 (docs/plans/2026-09-22-review1-frontend.md): geteilte Klassen
  // aus shared/tokens.css (.attention-row/-severity/-sign/-main/-object/-problem/-meta/-action),
  // Schwere über row.classList.add("is-" + item.severity) statt eines lokalen data-Attributs —
  // die vorherige dashboard-eigene .attention-row-Kopie kollidierte mit der geteilten Regel
  // (align-items/flex-wrap gingen verloren, rechtsbündige Elemente rutschten nach links).
  function buildAttentionRow(item) {
    const row = document.createElement("div");
    row.className = `attention-row is-${item.severity}`;

    const severity = document.createElement("span");
    severity.className = "attention-severity";
    const sign = document.createElement("span");
    sign.className = "attention-sign";
    sign.setAttribute("aria-hidden", "true");
    sign.textContent = SEVERITY_SIGN[item.severity] || "";
    severity.appendChild(sign);
    severity.appendChild(document.createTextNode(SEVERITY_WORD[item.severity] || item.severity));
    row.appendChild(severity);

    const main = document.createElement("div");
    main.className = "attention-main";

    if (item.customer && item.customer.id) {
      const custLink = document.createElement("a");
      custLink.href = customerRecordUrl(item.customer.id);
      custLink.textContent = item.customer.name;
      main.appendChild(custLink);
      main.appendChild(document.createTextNode(" "));
    }

    if (item.object) {
      const safeObjUrl = item.object.url ? safeUrl(item.object.url) : null;
      const objEl = document.createElement(safeObjUrl ? "a" : "span");
      objEl.className = "attention-object";
      if (safeObjUrl) objEl.href = safeObjUrl;
      objEl.textContent = item.object.label;
      main.appendChild(objEl);
    }

    const problem = document.createElement("p");
    problem.className = "attention-problem";
    problem.textContent = item.problem || "";
    main.appendChild(problem);

    const meta = document.createElement("div");
    meta.className = "attention-meta";
    meta.appendChild(metaField("Alter", formatAge(item.since)));
    meta.appendChild(metaField("Auswirkung", item.impact || "—"));
    // Vertrag (Korrekturrunde): owner = Username (nur für mine=1-Filterung), ownerName = Anzeige.
    // Die Queue zeigt immer den Anzeigenamen, nie den rohen Username.
    meta.appendChild(metaField("Zuständig", item.ownerName || item.owner || "nicht zugewiesen"));
    main.appendChild(meta);

    row.appendChild(main);

    if (item.action && item.action.url) {
      const safeActionUrl = safeUrl(item.action.url);
      if (safeActionUrl) {
        const actionWrap = document.createElement("div");
        actionWrap.className = "attention-action";
        const btn = document.createElement("a");
        btn.className = "btn btn-primary btn-sm";
        btn.href = safeActionUrl;
        btn.textContent = item.action.label;
        actionWrap.appendChild(btn);
        row.appendChild(actionWrap);
      }
    }

    return row;
  }

  function sortItems(items) {
    return items.slice().sort((a, b) => {
      const rank = (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3);
      if (rank !== 0) return rank;
      return new Date(a.since).getTime() - new Date(b.since).getTime();
    });
  }

  function renderDegraded() {
    const container = document.getElementById("attention-degraded");
    container.innerHTML = "";
    queueState.degraded.forEach((d) => {
      const source = moduleBySlug.get(d.module);
      const label = source ? moduleLabel(source) : d.module;
      const banner = document.createElement("div");
      banner.className = "degraded-banner";
      banner.setAttribute("role", "status");
      const icon = document.createElement("span");
      icon.className = "degraded-banner-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "!";
      banner.appendChild(icon);
      const text = document.createElement("span");
      text.textContent = `${label} nicht erreichbar — Ergebnisse können unvollständig sein`;
      banner.appendChild(text);
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn btn-ghost btn-sm";
      retry.textContent = "erneut versuchen";
      retry.addEventListener("click", () => loadAttention());
      banner.appendChild(retry);
      container.appendChild(banner);
    });
  }

  function renderSummary() {
    const summaryEl = document.getElementById("attention-summary");
    if (!queueState.available) {
      summaryEl.textContent = "";
      return;
    }
    const n = queueState.items.length;
    const m = queueState.healthy ? queueState.healthy.modules : null;
    summaryEl.textContent = m === null ? `${n} brauchen Aufmerksamkeit` : `${n} brauchen Aufmerksamkeit · ${m} Module ohne Befund`;
    announce(`${n} Einträge, davon ${queueState.items.filter((i) => i.severity === "critical").length} kritisch`);
  }

  function renderBody() {
    const body = document.getElementById("attention-body");
    const mineToggle = document.getElementById("mine-toggle");
    body.innerHTML = "";

    if (!queueState.available) {
      const p = document.createElement("p");
      p.id = "attention-unavailable";
      p.textContent = "Übersicht nicht verfügbar.";
      body.appendChild(p);
      mineToggle.classList.add("hidden");
      return;
    }

    mineToggle.classList.remove("hidden");
    mineToggle.textContent = `Meine Arbeit (${queueState.mineItems.length})`;
    mineToggle.setAttribute("aria-pressed", String(queueState.mineOn));

    const shown = queueState.mineOn ? queueState.mineItems : queueState.items;

    if (shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      const h = document.createElement("h2");
      h.textContent = queueState.mineOn ? "Keine Einträge für „Meine Arbeit“" : "Nichts wartet.";
      empty.appendChild(h);
      const p = document.createElement("p");
      p.textContent = queueState.mineOn
        ? "Filter anpassen oder zurücksetzen."
        : "Alle Module melden sich ohne Befund.";
      empty.appendChild(p);
      body.appendChild(empty);
      return;
    }

    sortItems(shown).forEach((item) => body.appendChild(buildAttentionRow(item)));
  }

  function renderSkeleton() {
    const body = document.getElementById("attention-body");
    body.innerHTML = "";
    const loading = document.createElement("div");
    loading.className = "loading-state";
    loading.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) {
      const line = document.createElement("div");
      line.className = "skeleton-line";
      loading.appendChild(line);
    }
    body.appendChild(loading);
    document.getElementById("mine-toggle").classList.add("hidden");
  }

  async function fetchAttention(params) {
    const qs = params.toString();
    let res;
    try {
      res = await fetch(`/api/console/attention${qs ? "?" + qs : ""}`, { headers: { Accept: "application/json" } });
    } catch {
      return null;
    }
    if (!res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
  }

  async function loadAttention() {
    renderCustomerContextRow();
    renderSkeleton();

    const baseParams = new URLSearchParams();
    if (activeCustomer && activeCustomer.id) baseParams.set("customer", activeCustomer.id);
    const mineParams = new URLSearchParams(baseParams);
    mineParams.set("mine", "1");

    const [base, mine] = await Promise.all([fetchAttention(baseParams), fetchAttention(mineParams)]);

    if (!base) {
      queueState.available = false;
      renderSummary();
      renderBody();
      document.getElementById("attention-degraded").innerHTML = "";
      return;
    }

    queueState.available = true;
    queueState.items = Array.isArray(base.items) ? base.items : [];
    queueState.degraded = Array.isArray(base.degraded) ? base.degraded : [];
    queueState.healthy = base.healthy || null;
    queueState.mineItems = mine && Array.isArray(mine.items) ? mine.items : [];

    renderDegraded();
    renderSummary();
    renderBody();
  }

  document.getElementById("mine-toggle").addEventListener("click", () => {
    queueState.mineOn = !queueState.mineOn;
    renderBody();
  });

  // Auto-Refresh alle 60 s, nur wenn der Tab sichtbar ist (Auftrag 2) — kein Intervall-Reset bei
  // Sichtbarkeitswechsel nötig: der Tick prüft `visibilityState` bei jedem Durchlauf selbst.
  setInterval(() => {
    if (document.visibilityState === "visible") loadAttention();
  }, 60000);

  // ---------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------
  applyFilter(); // initialer Suchstatus (leer)
  loadNav();
  loadAttention();
})();
