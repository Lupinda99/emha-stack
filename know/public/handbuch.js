// Handbuch-Ansicht (know/handbuch.html). Inhaltsverzeichnis, Kapitel und Suche kommen von
// /api/handbuch*; das HTML der Kapitel rendert der Server aus den Markdown-Dateien im Repo
// (lib/handbook.js) — es ist Inhalt aus dem Image, keine Nutzereingabe.
(function () {
  "use strict";

  const toc = document.getElementById("hb-toc");
  const tocFold = document.getElementById("hb-toc-fold");
  const article = document.getElementById("hb-article");
  const searchInput = document.getElementById("hb-search");
  const searchForm = document.getElementById("hb-search-form");
  const narrow = window.matchMedia("(max-width: 899px)");

  let parts = [];
  // Kundenportal (Tiefe-Runde portal-inhalte): Kundenkapitel, die dort freigeschaltet sind.
  let portalSlugs = new Set();
  let currentSlug = null;
  let searchTimer = null;
  let showSeq = 0; // nur die jüngste Navigation füllt das Kapitel
  stackText.loading(article); // Ladewort aus shared/dialog.js, bis das erste Kapitel steht

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function brandName() {
    return (window.stack && window.stack.name) || "";
  }

  function setTitle(text) {
    const brand = brandName();
    document.title = [text, "Handbuch", brand].filter(Boolean).join(" · ");
  }

  function slugFromPath() {
    const m = /^\/handbuch\/([a-z0-9-]+)\/?$/.exec(location.pathname);
    return m ? m[1] : null;
  }

  async function getJson(url) {
    let res;
    try {
      res = await fetch(url, { headers: { Accept: "application/json" } });
    } catch (e) {
      throw new Error(friendlyFetchError(e));
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw friendlyFetchError.httpError(res, data);
    return data;
  }

  const AUDIENCE_BADGE = {
    admin: "Für Administratoren",
    kunde: "Für Kunden",
  };

  function renderToc() {
    toc.innerHTML = parts.map((p) => `
      <div class="hb-toc-part">
        <h2 class="hb-toc-title">${esc(p.title)}</h2>
        <ul>
          ${p.chapters.map((c) => `
            <li><a href="/handbuch/${esc(c.slug)}" data-slug="${esc(c.slug)}"${c.slug === currentSlug ? ' aria-current="page"' : ""}>${esc(c.title)}</a></li>`).join("")}
        </ul>
      </div>`).join("");
    const startLink = `<a class="hb-toc-start" href="/handbuch" data-slug=""${currentSlug ? "" : ' aria-current="page"'}>Übersicht</a>`;
    toc.insertAdjacentHTML("afterbegin", startLink);
  }

  function markCurrent() {
    toc.querySelectorAll("a[data-slug]").forEach((a) => {
      if ((a.dataset.slug || null) === currentSlug) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  function renderOverview() {
    setTitle("");
    article.innerHTML = `
      <h2 class="hb-chapter-title">Übersicht</h2>
      <p class="hb-lead">Das Handbuch hat fünf Teile. Wer neu ist, fängt oben an; wer etwas Bestimmtes sucht, nimmt die Suche links.</p>
      ${parts.map((p) => `
        <section class="hb-overview-part" aria-labelledby="ov-${esc(p.key)}">
          <h3 id="ov-${esc(p.key)}">${esc(p.title)}</h3>
          <ul class="hb-overview-list">
            ${p.chapters.map((c) => `
              <li>
                <a href="/handbuch/${esc(c.slug)}">${esc(c.title)}</a>
                ${AUDIENCE_BADGE[c.audience] ? `<span class="badge">${esc(AUDIENCE_BADGE[c.audience])}</span>` : ""}
                <p class="muted">${esc(c.summary)}</p>
              </li>`).join("")}
          </ul>
        </section>`).join("")}`;
  }

  function renderChapter(c) {
    setTitle(c.title);
    // Im Teil „Für Kunden“ sagt die Teilzeile schon dasselbe wie das Abzeichen.
    const badgeText = AUDIENCE_BADGE[c.audience];
    const badge = badgeText && badgeText !== c.part ? `<span class="badge">${esc(badgeText)}</span>` : "";
    const mayRelease = !window.stackPerms || typeof window.stackPerms.can !== "function" || window.stackPerms.can("know.portal");
    const customerNote = c.audience === "kunde"
      ? `<div class="callout hb-kunde-note">Dieses Kapitel ist für Kunden geschrieben und siezt. Zum Weitergeben „Drucken“ wählen und als PDF speichern.
          <label class="switch-line"><input type="checkbox" role="switch" id="hb-portal"${portalSlugs.has(c.slug) ? " checked" : ""}${mayRelease ? "" : " disabled"}> Im Kundenportal zeigen</label>
          <span class="muted" id="hb-portal-state" role="status">${portalSlugs.has(c.slug) ? "Alle Kontakte mit Portalzugang sehen dieses Kapitel unter „Anleitungen“." : "Im Kundenportal nicht sichtbar."}</span>
        </div>`
      : "";
    const onThisPage = c.headings.length >= 3
      ? `<nav class="hb-onpage" aria-label="Auf dieser Seite"><span class="hb-onpage-label">Auf dieser Seite</span>
           <ul>${c.headings.map((h) => `<li><a href="#${esc(h.id)}">${esc(h.title)}</a></li>`).join("")}</ul></nav>`
      : "";
    const pager = `
      <nav class="hb-pager" aria-label="Weiterblättern">
        ${c.prev ? `<a class="hb-pager-prev" href="/handbuch/${esc(c.prev.slug)}"><span class="muted">Zurück</span>${esc(c.prev.title)}</a>` : "<span></span>"}
        ${c.next ? `<a class="hb-pager-next" href="/handbuch/${esc(c.next.slug)}"><span class="muted">Weiter</span>${esc(c.next.title)}</a>` : "<span></span>"}
      </nav>`;
    article.innerHTML = `
      <header class="hb-chapter-head">
        <div class="hb-chapter-meta"><span class="muted">${esc(c.part)}</span>${badge}</div>
        <h2 class="hb-chapter-title">${esc(c.title)}</h2>
        <p class="hb-lead">${esc(c.summary)}</p>
        <div class="hb-chapter-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="hb-print">Drucken</button>
        </div>
      </header>
      ${customerNote}
      ${onThisPage}
      <div class="hb-body">${c.html}</div>
      ${pager}`;
    document.getElementById("hb-print").addEventListener("click", () => window.print());
    const portalBox = document.getElementById("hb-portal");
    if (portalBox) portalBox.addEventListener("change", () => togglePortal(c.slug, portalBox));
  }

  async function togglePortal(slug, box) {
    const want = box.checked;
    box.disabled = true;
    try {
      const res = await fetch(`/api/handbuch/kapitel/${encodeURIComponent(slug)}/portal`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ visible: want }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Speichern fehlgeschlagen");
      if (data.portalVisible) portalSlugs.add(slug);
      else portalSlugs.delete(slug);
      const state = document.getElementById("hb-portal-state");
      if (state) state.textContent = data.portalVisible ? "Alle Kontakte mit Portalzugang sehen dieses Kapitel unter „Anleitungen“." : "Im Kundenportal nicht sichtbar.";
    } catch (err) {
      box.checked = !want;
      if (window.stackDialog) window.stackDialog.error(err.message);
    } finally {
      box.disabled = false;
    }
  }

  function renderError(message) {
    article.innerHTML = `<div class="empty-state"><p>${esc(message)}</p><p><a href="/handbuch">Zur Übersicht</a></p></div>`;
  }

  function scrollToHash() {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id && document.getElementById(id);
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }

  async function show(slug, { focus = false } = {}) {
    const seq = ++showSeq;
    currentSlug = slug;
    markCurrent();
    article.setAttribute("aria-busy", "true");
    try {
      const chapter = slug ? await getJson(`/api/handbuch/kapitel/${encodeURIComponent(slug)}`) : null;
      if (seq !== showSeq) return; // inzwischen weiternavigiert: nicht mit altem Kapitel überschreiben
      if (chapter) renderChapter(chapter);
      else renderOverview();
    } catch (err) {
      if (seq !== showSeq) return;
      setTitle("");
      renderError(err.message);
    } finally {
      if (seq === showSeq) article.setAttribute("aria-busy", "false");
    }
    if (seq !== showSeq) return;
    if (window.stack && window.stack.apply) window.stack.apply(article);
    scrollToHash();
    if (focus) article.focus({ preventScroll: true });
    if (narrow.matches) tocFold.open = false;
  }

  function navigate(href) {
    const url = new URL(href, location.href);
    if (url.pathname === location.pathname && url.hash && !searchInput.value.trim()) {
      history.pushState(null, "", url.pathname + url.hash);
      scrollToHash();
      return;
    }
    history.pushState(null, "", url.pathname + url.hash);
    searchInput.value = "";
    show(slugFromPath(), { focus: true });
  }

  // Interne Handbuch-Links ohne Neuladen; alles andere (Apps, extern, Strg-/Mittelklick) normal.
  document.addEventListener("click", (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const a = ev.target.closest("a[href]");
    if (!a || a.target === "_blank") return;
    const href = a.getAttribute("href");
    if (!/^\/handbuch(\/|$|#)/.test(href)) return;
    ev.preventDefault();
    navigate(href);
  });

  window.addEventListener("popstate", () => {
    searchInput.value = "";
    show(slugFromPath());
  });

  async function runSearch(query) {
    if (query.length < 2) {
      show(currentSlug);
      return;
    }
    article.setAttribute("aria-busy", "true");
    try {
      const { hits } = await getJson(`/api/handbuch/suche?q=${encodeURIComponent(query)}`);
      if (searchInput.value.trim() !== query) return; // inzwischen weitergetippt
      article.innerHTML = `
        <h2 class="hb-chapter-title">Suche</h2>
        <p class="hb-lead" role="status">${hits.length ? `${hits.length} Treffer für „${esc(query)}“` : `Nichts gefunden für „${esc(query)}“. Andere Wörter probieren oder im Inhalt links nachsehen.`}</p>
        <ul class="hb-hits">
          ${hits.map((h) => `
            <li>
              <a href="/handbuch/${esc(h.slug)}${h.anchor ? "#" + esc(h.anchor) : ""}">${esc(h.chapter)}${h.section ? ` <span class="muted">› ${esc(h.section)}</span>` : ""}</a>
              ${AUDIENCE_BADGE[h.audience] ? `<span class="badge">${esc(AUDIENCE_BADGE[h.audience])}</span>` : ""}
              <p class="muted">${esc(h.snippet)}</p>
            </li>`).join("")}
        </ul>`;
      setTitle("Suche");
    } catch (err) {
      renderError(err.message);
    } finally {
      article.setAttribute("aria-busy", "false");
    }
  }

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(searchInput.value.trim()), 200);
  });
  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && searchInput.value) {
      searchInput.value = "";
      show(currentSlug);
    }
  });
  searchForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    clearTimeout(searchTimer);
    runSearch(searchInput.value.trim());
  });

  (async function init() {
    if (narrow.matches) tocFold.open = false;
    try {
      const data = await getJson("/api/handbuch");
      parts = data.parts;
      portalSlugs = new Set(data.portalSlugs || []);
    } catch (err) {
      renderError(err.message);
      return;
    }
    currentSlug = slugFromPath();
    renderToc();
    show(currentSlug);
  })();
})();
