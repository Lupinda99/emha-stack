// Anleitungen (Tiefe-Runde portal-inhalte): freigegebene know-Einträge und Handbuch-Kundenkapitel.
// Welche das sind, entscheidet know selbst (Kunde aus dem signierten Kontext, Schalter je Eintrag);
// hier wird nur angezeigt. Jede Ausgabe über textContent.
"use strict";
(function () {
  const C = window.portalCommon;
  const form = document.getElementById("search-form");
  const input = document.getElementById("search");
  const loading = document.getElementById("loading");
  const entriesSection = document.getElementById("entries-section");
  const chaptersSection = document.getElementById("chapters-section");
  const entriesEl = document.getElementById("entries");
  const chaptersEl = document.getElementById("chapters");
  const empty = document.getElementById("empty");
  const emptyText = document.getElementById("empty-text");
  const partial = document.getElementById("partial");
  let timer = null;
  let seq = 0;

  function row(href, title, meta) {
    const a = C.el("a", { className: "list-row", href });
    const main = C.el("div");
    main.appendChild(C.el("div", { className: "name" }, title));
    if (meta) main.appendChild(C.el("div", { className: "meta" }, meta));
    a.appendChild(main);
    return a;
  }

  async function load() {
    const mine = ++seq;
    const q = input.value.trim();
    const r = await C.api("GET", `/api/anleitungen${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    if (mine !== seq) return;
    loading.hidden = true;
    if (!r.ok) {
      window.stackDialog.error(r.data.error || "Anleitungen sind gerade nicht erreichbar.");
      return;
    }
    const entries = r.data.entries || [];
    const chapters = r.data.chapters || [];
    entriesEl.textContent = "";
    chaptersEl.textContent = "";
    for (const e of entries) {
      const meta = [e.category, e.forYou ? "für Ihr Unternehmen" : "", e.updatedAt ? `Stand ${C.formatDate(e.updatedAt)}` : ""].filter(Boolean).join(" · ");
      entriesEl.appendChild(row(`/anleitung.html?id=${encodeURIComponent(e.id)}`, e.title, meta));
    }
    for (const c of chapters) chaptersEl.appendChild(row(`/anleitung.html?kapitel=${encodeURIComponent(c.slug)}`, c.title, c.summary));
    entriesSection.hidden = entries.length === 0;
    chaptersSection.hidden = chapters.length === 0;
    partial.hidden = !r.data.partial;
    empty.hidden = entries.length + chapters.length > 0;
    emptyText.textContent = q ? `Nichts gefunden für „${q}“.` : "Für Sie sind noch keine Anleitungen freigegeben.";
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    clearTimeout(timer);
    load();
  });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  });

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
