// Wissensportal (Server: lib/portal.js). Bereiche mit Einträgen, Links, Notizen und gespeicherten
// Suchen — „nur ich“ oder „mit allen Kollegen geteilt“ (API-Umfang personal/global), gewählt schon
// beim Anlegen. Geteilte pflegt, wer sie angelegt hat, und wer das Recht „Geteilte Portal-Bereiche
// verwalten“ hat. Reiter „Portal“ neben „Suche“ im Kopf von know.
//
// Stellt window.knowPortal bereit: { load(), addEntry(entry), selectTab(name) }. Braucht escapeHtml, renderMarkdown
// und openDetail aus app.js/markdown.js (globale Funktionen, beim Aufruf schon geladen).
(function () {
  "use strict";

  const section = document.getElementById("portal-section");
  const grid = document.getElementById("portal-grid");
  const hiddenBar = document.getElementById("portal-hidden");
  const addBtn = document.getElementById("portal-add-section");
  if (!section || !grid) return;

  const state = { data: null, loading: null };
  const esc = (s) => window.escapeHtml(s);
  const ICON_EXT = stackIcon("external", 12);
  const KIND_LABEL = { entry: "Eintrag", link: "Link", note: "Notiz", search: "Gespeicherte Suche" };

  async function api(path, opts) {
    const o = opts || {};
    let res;
    try {
      res = await fetch(path, {
        method: o.method || "GET",
        headers: o.body !== undefined ? { "content-type": "application/json" } : undefined,
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      });
    } catch (e) {
      throw new Error(friendlyFetchError(e));
    }
    if (res.status === 204) return {};
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw friendlyFetchError.httpError(res, data);
    return data;
  }

  async function load() {
    state.data = await api("/api/portal");
    render();
    return state.data;
  }

  function visibleSections() {
    return (state.data ? state.data.sections : []).filter((s) => !s.hidden);
  }

  // --- Darstellung --------------------------------------------------------------------------------
  function itemHtml(s, it) {
    const actions = s.editable
      ? `<span data-row-actions hidden>
          ${it.kind !== "entry" ? `<button type="button" data-item-action="edit" data-id="${it.id}">Bearbeiten</button>` : ""}
          <button type="button" data-item-action="up" data-id="${it.id}">Nach oben</button>
          <button type="button" data-item-action="down" data-id="${it.id}">Nach unten</button>
          <button type="button" class="btn-danger" data-item-action="delete" data-id="${it.id}">Entfernen</button>
        </span>`
      : "";
    const menuBtn = s.editable && window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${it.label || it.entryTitle || KIND_LABEL[it.kind]}`) : "";
    let main = "";
    if (it.kind === "entry") {
      main = it.entryTitle
        ? `<button type="button" class="row-link portal-entry" data-entry="${it.entryId}">${esc(it.label || it.entryTitle)}</button>
           <span class="muted small">${esc(it.entryCategory || "")}</span>`
        : `<span class="muted">– Eintrag gelöscht</span>`;
    } else if (it.kind === "link") {
      // Echter Origin-Vergleich — ein Präfix-Test ließe „https://<host>@fremd.example/“ als intern durch.
      let external = true;
      try { external = new URL(it.url).origin !== location.origin; } catch { /* ungültig = extern behandeln */ }
      main = `<a class="row-link" href="${esc(it.url)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ""}>${esc(it.label)}${external ? ` ${ICON_EXT}` : ""}</a>
        <span class="muted small portal-url">${esc(it.url.replace(/^https?:\/\//, "").slice(0, 60))}</span>`;
    } else if (it.kind === "note") {
      main = `<div class="portal-note md-body">${window.renderMarkdown ? window.renderMarkdown(it.body) : esc(it.body)}</div>`;
    } else if (it.kind === "search") {
      main = `<div class="portal-search"><strong>${esc(it.label)}</strong> <span class="muted small">Suche: ${esc(it.body)}</span>
        <ul class="plain-list portal-search-results" data-query="${esc(it.body)}"><li class="muted small">${stackText.LOADING}</li></ul></div>`;
    }
    return `<li class="portal-item portal-item-${it.kind}" data-row-menu="" data-id="${it.id}"><div class="portal-item-main">${main}</div>${menuBtn}${actions}</li>`;
  }

  function sectionMenuHtml(s) {
    const items = [];
    if (s.editable) {
      items.push(["add-entry", "Eintrag hinzufügen …"], ["add-link", "Link hinzufügen …"], ["add-note", "Notiz hinzufügen …"], ["add-search", "Gespeicherte Suche hinzufügen …"]);
      items.push(["sep"], ["rename", "Umbenennen …"]);
      if (s.reorderable) items.push(["up", "Nach oben"], ["down", "Nach unten"]);
      if (s.scope === "personal") items.push(["share", "Mit allen Kollegen teilen"]);
      else if (s.createdBy === state.data.user) items.push(["unshare", "Nicht mehr teilen (nur ich)"]);
    }
    if (s.scope === "global") items.push(["sep"], ["copy", "Als persönliche Kopie"], ["hide", "Für mich ausblenden"]);
    if (s.editable) items.push(["sep"], ["delete", "Bereich löschen", true]);
    const id = `portal-menu-${s.id}`;
    return `<div class="more-menu">
      <button type="button" class="btn-icon" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}" aria-label="Aktionen für Bereich ${esc(s.title)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg></button>
      <div class="menu more-menu-list" id="${id}" role="menu" hidden>
        ${items
          .map((x) => (x[0] === "sep" ? '<div class="menu-sep" role="separator"></div>' : `<button type="button" class="menu-item${x[2] ? " is-danger" : ""}" role="menuitem" data-section-action="${x[0]}" data-id="${s.id}">${esc(x[1])}</button>`))
          .join("")
          .replace(/^<div class="menu-sep" role="separator"><\/div>/, "")}
      </div>
    </div>`;
  }

  // Status nie nur per Farbe: das Wort sagt es, das Symbol (Personen/Schloss) hilft beim Überfliegen.
  const ICON_SHARED = stackIcon("users", 12);
  const ICON_PRIVATE = stackIcon("lock", 12);
  function scopeBadge(s) {
    return s.scope === "global"
      ? `<span class="badge badge-info" title="Alle Kollegen sehen diesen Bereich">${ICON_SHARED} Geteilt</span>`
      : `<span class="badge" title="Nur du siehst diesen Bereich">${ICON_PRIVATE} Nur ich</span>`;
  }

  // Auswahl „Für wen?“ — im Formular „Bereich anlegen“ und beim neuen Bereich aus „Zum Wissensportal“.
  function scopeFieldHtml() {
    return `<fieldset class="field"><legend>Für wen?</legend>
        <label class="check"><input type="radio" name="pf-scope" value="personal" checked> <span>Nur für mich <span class="muted small">— privat, sieht niemand sonst</span></span></label>
        <label class="check"><input type="radio" name="pf-scope" value="global"> <span>Mit allen Kollegen teilen <span class="muted small">— alle sehen ihn, ändern kannst du</span></span></label>
      </fieldset>`;
  }
  const chosenScope = (form) => (form.querySelector('input[name="pf-scope"]:checked') || { value: "personal" }).value;

  function render() {
    const d = state.data;
    const list = visibleSections();
    addBtn.hidden = false;
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state portal-empty">
        <h2>Dein Wissensportal ist noch leer</h2>
        <p>Leg Bereiche an und sammle darin, was du oft brauchst: Einträge, Links, Notizen und gespeicherte Suchen. Beim Anlegen wählst du, ob ein Bereich nur für dich ist oder mit allen Kollegen geteilt wird. „Bereich anlegen“ steht oben über der Liste.</p>
      </div>`;
    } else {
      grid.innerHTML = list
        .map(
          (s) => `<section class="card portal-card" data-id="${s.id}" aria-labelledby="portal-h-${s.id}">
            <div class="card-head">
              <h2 id="portal-h-${s.id}">${esc(s.title)}</h2>
              ${scopeBadge(s)}
              ${sectionMenuHtml(s)}
            </div>
            ${s.items.length ? `<ul class="portal-items">${s.items.map((it) => itemHtml(s, it)).join("")}</ul>` : `<p class="muted small">${s.editable ? "Noch leer — über „⋯“ Inhalte hinzufügen." : "Noch leer."}</p>`}
          </section>`
        )
        .join("");
    }
    const hidden = d ? d.sections.filter((s) => s.hidden) : [];
    hiddenBar.innerHTML = hidden.length
      ? `Ausgeblendet: ${hidden.map((s) => `<button type="button" class="btn btn-ghost btn-sm" data-unhide="${s.id}">${esc(s.title)} wieder einblenden</button>`).join(" · ")}`
      : "";
    wire();
    loadSearches();
  }

  function wire() {
    grid.querySelectorAll(".portal-entry").forEach((b) => b.addEventListener("click", () => window.openDetail(Number(b.dataset.entry))));
    grid.querySelectorAll("[data-section-action]").forEach((b) => b.addEventListener("click", () => sectionAction(b.dataset.sectionAction, Number(b.dataset.id))));
    grid.querySelectorAll("[data-item-action]").forEach((b) => b.addEventListener("click", () => itemAction(b.dataset.itemAction, Number(b.dataset.id))));
    hiddenBar.querySelectorAll("[data-unhide]").forEach((b) =>
      b.addEventListener("click", () => run(() => api(`/api/portal/sections/${b.dataset.unhide}/hide`, { method: "POST", body: { hidden: false } })))
    );
  }

  // Gespeicherte Suchen: die ersten fünf Treffer live aus derselben Suche wie oben im Reiter „Suche“.
  async function loadSearches() {
    for (const ul of grid.querySelectorAll(".portal-search-results")) {
      try {
        const data = await api(`/api/entries?q=${encodeURIComponent(ul.dataset.query)}`);
        const hits = (data.entries || []).slice(0, 5);
        ul.innerHTML = hits.length
          ? hits.map((e) => `<li><button type="button" class="btn btn-ghost btn-sm know-title-btn portal-hit" data-entry="${e.id}">${esc(e.title)}</button></li>`).join("")
          : '<li class="muted small">– keine Treffer</li>';
        ul.querySelectorAll(".portal-hit").forEach((b) => b.addEventListener("click", () => window.openDetail(Number(b.dataset.entry))));
      } catch {
        ul.innerHTML = '<li class="muted small">! Suche nicht möglich</li>';
      }
    }
  }

  async function run(fn, message) {
    try {
      await fn();
      if (message) window.stackDialog.notice(message);
      await load();
    } catch (err) {
      window.stackDialog.error(err.message);
    }
  }

  // --- Dialog für Inhalte -------------------------------------------------------------------------
  function openForm({ title, fieldsHtml, submitLabel, onOpen, onSubmit }) {
    const dlg = stackDialog.open(
      `<h2>${esc(title)}</h2>
      <form class="stack" novalidate>
        ${fieldsHtml}
        <div class="actions"><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button><button type="submit" class="btn btn-primary">${esc(submitLabel)}</button></div>
      </form>`,
      { initialFocus: "form input, form textarea, form select" }
    );
    const form = dlg.card.querySelector("form");
    dlg.card.querySelector("[data-cancel]").addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      stackDialog.clearFieldError(form);
      try {
        await onSubmit(form);
        dlg.close();
        await load();
      } catch (ex) {
        stackDialog.fieldError(form, ex.message);
      }
    });
    if (onOpen) onOpen(form);
  }

  const field = (id, label, input) => `<div class="field"><label for="${id}">${label}</label>${input}</div>`;

  function itemForm(kind, sectionId, existing) {
    const e = existing || {};
    const titles = { entry: "Eintrag hinzufügen", link: existing ? "Link bearbeiten" : "Link hinzufügen", note: existing ? "Notiz bearbeiten" : "Notiz hinzufügen", search: existing ? "Suche bearbeiten" : "Gespeicherte Suche hinzufügen" };
    let fieldsHtml = "";
    if (kind === "entry") {
      fieldsHtml =
        field("pf-q", "Eintrag suchen", '<input id="pf-q" type="search" autocomplete="off" placeholder="Titel eingeben …">') +
        '<ul class="plain-list portal-pick" id="pf-results" aria-live="polite"></ul><input type="hidden" id="pf-entry">';
    } else if (kind === "link") {
      fieldsHtml =
        field("pf-label", "Beschriftung", `<input id="pf-label" maxlength="120" required value="${esc(e.label || "")}">`) +
        field("pf-url", "Adresse", `<input id="pf-url" type="url" required placeholder="https://…" value="${esc(e.url || "")}">`);
    } else if (kind === "note") {
      fieldsHtml = field("pf-body", "Notiz (**fett**, `Code`, Listen wie in Einträgen)", `<textarea id="pf-body" rows="6" maxlength="4000">${esc(e.body || "")}</textarea>`);
    } else if (kind === "search") {
      fieldsHtml =
        field("pf-label", "Beschriftung", `<input id="pf-label" maxlength="120" required value="${esc(e.label || "")}" placeholder="z. B. Offene Drucker-Themen">`) +
        field("pf-body", "Suchbegriff", `<input id="pf-body" maxlength="400" required value="${esc(e.body || "")}" placeholder='z. B. kategorie:"Drucker & MFP" tag:konica'>`);
    }
    openForm({
      title: titles[kind],
      fieldsHtml,
      submitLabel: existing ? "Speichern" : "Hinzufügen",
      onOpen: (form) => {
        if (kind !== "entry") return;
        const q = form.querySelector("#pf-q");
        const results = form.querySelector("#pf-results");
        const hidden = form.querySelector("#pf-entry");
        let t;
        q.addEventListener("input", () => {
          clearTimeout(t);
          t = setTimeout(async () => {
            if (!q.value.trim()) { results.innerHTML = ""; return; }
            const data = await api(`/api/entries/lookup?q=${encodeURIComponent(q.value.trim())}`).catch(() => ({ entries: [] }));
            results.innerHTML = (data.entries || []).length
              ? data.entries.map((x) => `<li><label class="check"><input type="radio" name="pf-pick" value="${x.id}"> <span>${esc(x.title)}</span></label></li>`).join("")
              : '<li class="muted small">– nichts gefunden</li>';
            results.querySelectorAll('input[name="pf-pick"]').forEach((r) => r.addEventListener("change", () => { hidden.value = r.value; }));
          }, 250);
        });
      },
      onSubmit: async (form) => {
        const val = (id) => (form.querySelector(id) ? form.querySelector(id).value : undefined);
        const body = kind === "entry" ? { kind, entryId: Number(val("#pf-entry")) } : { kind, label: val("#pf-label"), url: val("#pf-url"), body: val("#pf-body") };
        if (kind === "entry" && !body.entryId) throw new Error("Bitte einen Eintrag auswählen.");
        if (existing) await api(`/api/portal/items/${existing.id}`, { method: "PATCH", body });
        else await api(`/api/portal/sections/${sectionId}/items`, { method: "POST", body });
      },
    });
  }

  // --- Aktionen -----------------------------------------------------------------------------------
  function findSection(id) {
    return state.data.sections.find((s) => s.id === id);
  }
  function findItem(id) {
    for (const s of state.data.sections) for (const it of s.items) if (it.id === id) return it;
    return null;
  }

  async function addSection() {
    openForm({
      title: "Bereich anlegen",
      fieldsHtml:
        field("pf-title", "Name", '<input id="pf-title" maxlength="80" required placeholder="z. B. Meine Kunden, Telefonie, Checklisten">') + scopeFieldHtml(),
      submitLabel: "Anlegen",
      onSubmit: async (form) => {
        await api("/api/portal/sections", { method: "POST", body: { title: form.querySelector("#pf-title").value, scope: chosenScope(form) } });
      },
    });
  }

  async function sectionAction(action, id) {
    const s = findSection(id);
    if (!s) return;
    if (action.startsWith("add-")) return itemForm(action.slice(4), id, null);
    if (action === "rename") {
      const title = await window.stackDialog.prompt("Neuer Name des Bereichs:", { title: "Umbenennen", value: s.title, confirmLabel: "Speichern" });
      if (title == null) return;
      return run(() => api(`/api/portal/sections/${id}`, { method: "PATCH", body: { title } }));
    }
    if (action === "up" || action === "down") return run(() => api(`/api/portal/sections/${id}`, { method: "PATCH", body: { move: action } }));
    if (action === "share") {
      if (!(await window.stackDialog.confirm(`„${s.title}“ mit allen Kollegen teilen? Alle sehen den Bereich, ändern kannst weiterhin du.`, { title: "Bereich teilen", confirmLabel: "Teilen" }))) return;
      return run(() => api(`/api/portal/sections/${id}/share`, { method: "POST" }), "Bereich ist jetzt mit allen geteilt.");
    }
    if (action === "unshare") {
      if (!(await window.stackDialog.confirm(`„${s.title}“ nicht mehr teilen? Der Bereich verschwindet bei allen Kollegen und ist wieder nur für dich.`, { title: "Teilen beenden", confirmLabel: "Nicht mehr teilen" }))) return;
      return run(() => api(`/api/portal/sections/${id}/unshare`, { method: "POST" }), "Bereich ist wieder nur für dich.");
    }
    if (action === "copy") return run(() => api(`/api/portal/sections/${id}/copy`, { method: "POST" }), "Persönliche Kopie angelegt.");
    if (action === "hide") return run(() => api(`/api/portal/sections/${id}/hide`, { method: "POST", body: { hidden: true } }), "Ausgeblendet — unten wieder einblendbar.");
    if (action === "delete") {
      const who = s.scope === "global" ? " Er verschwindet bei allen Kollegen." : "";
      if (!(await window.stackDialog.confirm(`Bereich „${s.title}“ mit allen Inhalten löschen?${who}`))) return;
      return run(() => api(`/api/portal/sections/${id}`, { method: "DELETE" }), "Bereich gelöscht.");
    }
  }

  async function itemAction(action, id) {
    const it = findItem(id);
    if (!it) return;
    if (action === "edit") return itemForm(it.kind, it.sectionId, it);
    if (action === "up" || action === "down") return run(() => api(`/api/portal/items/${id}`, { method: "PATCH", body: { move: action } }));
    if (action === "delete") {
      if (!(await window.stackDialog.confirm(`${KIND_LABEL[it.kind]} aus dem Bereich entfernen?`, { confirmLabel: "Entfernen" }))) return;
      return run(() => api(`/api/portal/items/${id}`, { method: "DELETE" }));
    }
  }

  // Aus der Eintragsansicht: „Zum Wissensportal“ — Bereich wählen (oder neuen anlegen, privat oder geteilt).
  async function addEntry(entry) {
    if (!state.data) await load();
    const targets = state.data.sections.filter((s) => s.editable);
    openForm({
      title: "Zum Wissensportal hinzufügen",
      fieldsHtml:
        `<p>„${esc(entry.title)}“</p>` +
        field(
          "pf-target",
          "In welchen Bereich?",
          `<select id="pf-target">${targets.map((s) => `<option value="${s.id}">${esc(s.title)}${s.scope === "global" ? " (geteilt)" : ""}</option>`).join("")}<option value="__new">+ Neuer Bereich …</option></select>`
        ) +
        `<div id="pf-new-row"${targets.length ? " hidden" : ""}><div class="field"><label for="pf-new">Name des neuen Bereichs</label><input id="pf-new" maxlength="80" placeholder="z. B. Favoriten"></div>${scopeFieldHtml()}</div>`,
      submitLabel: "Hinzufügen",
      onOpen: (form) => {
        const sel = form.querySelector("#pf-target");
        const row = form.querySelector("#pf-new-row");
        if (!targets.length) sel.value = "__new";
        sel.addEventListener("change", () => { row.hidden = sel.value !== "__new"; });
      },
      onSubmit: async (form) => {
        let sectionId = form.querySelector("#pf-target").value;
        if (sectionId === "__new") {
          const title = form.querySelector("#pf-new").value.trim() || "Favoriten";
          sectionId = (await api("/api/portal/sections", { method: "POST", body: { title, scope: chosenScope(form) } })).section.id;
        }
        await api(`/api/portal/sections/${sectionId}/items`, { method: "POST", body: { kind: "entry", entryId: entry.id } });
        window.stackDialog.notice("Zum Wissensportal hinzugefügt.");
      },
    });
  }

  addBtn.addEventListener("click", addSection);

  // --- Reiter „Portal“ / „Suche“ ------------------------------------------------------------------
  // Welcher Reiter zuletzt offen war, merkt sich der Browser (reine Bequemlichkeit). Beim ersten
  // Besuch öffnet das Portal, sobald es darin etwas zu sehen gibt, sonst die Suche.
  const TAB_KEY = "know.tab";
  const tablist = document.getElementById("know-tabs");
  const searchSection = document.getElementById("search-section");
  let tabsReady = false;
  function selectTab(name) {
    const portalOn = name === "portal";
    section.hidden = !portalOn;
    if (searchSection) searchSection.hidden = portalOn;
    tablist.querySelectorAll('[role="tab"]').forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
    });
    try { localStorage.setItem(TAB_KEY, name); } catch { /* privates Fenster o. Ä. */ }
    // Titel des Browser-Tabs folgt dem Reiter (H1 „Wissen“ nennt die Ansicht allein nicht).
    const h1 = document.querySelector(".view-header h1");
    if (h1) {
      h1.setAttribute("data-view-title", portalOn ? "Wissensportal" : "Suche");
      // Beim ersten Aufruf zieht die Kopfzeile den Titel von selbst nach (links.js setzt vorher den Grundtitel).
      if (tabsReady && window.stackShell && window.stackShell.updateViewTitle) window.stackShell.updateViewTitle();
    }
    if (portalOn && !state.data) load().catch((err) => { grid.innerHTML = `<p class="field-error">Portal konnte nicht geladen werden: ${esc(err.message)}</p>`; });
  }
  if (tablist) {
    if (window.wireTablist) window.wireTablist(tablist, (tab) => { selectTab(tab.dataset.tab); tab.focus(); });
    else tablist.querySelectorAll('[role="tab"]').forEach((t) => t.addEventListener("click", () => selectTab(t.dataset.tab)));
    let saved = null;
    try { saved = localStorage.getItem(TAB_KEY); } catch { saved = null; }
    if (saved === "portal" || saved === "suche") selectTab(saved);
    else {
      selectTab("suche");
      load().then(() => { if (visibleSections().length) selectTab("portal"); }).catch(() => {});
    }
    tabsReady = true;
    // „Eintrag erfassen“ gehört zur Suche/Liste — der Reiter wechselt mit.
    const composerBtn = document.getElementById("composer-toggle-btn");
    if (composerBtn) composerBtn.addEventListener("click", () => { if (!section.hidden) selectTab("suche"); });
  }

  window.knowPortal = { load, addEntry, selectTab };
})();
