// ============================================================================
// Handy-Hilfen — nur unter 640px (Mobile-Runde 2026-09-25)
// ============================================================================
//
// Gegenstück zu Abschnitt 7c in tokens.css. Geladen von app-shell.js (loadCommon), also auf
// jeder App-Seite, ohne eigenes <script>-Tag. Oberhalb der Handy-Grenze tut die Datei nichts:
// kein Beobachter, keine Klasse, kein Attribut — die Desktop-Ansicht bleibt unberührt.
//
// 1. Tabellen als Karten. Eine .data-table, die auf dem Telefon nicht passt (breiter als ihr
//    Behälter oder mit abgeschnittenen Zellen), bekommt .is-cards — dieselbe Kartenansicht, die
//    Apps von Hand setzen können. Die Beschriftung jeder Zelle kommt aus dem Tabellenkopf
//    (data-label), wenn die App keine eigene gesetzt hat. Tabellen, die als Tabelle bleiben
//    sollen (Matrix, Kalender), tragen .no-cards; sie scrollen dann in ihrem .table-wrap.
//    Tragen Zellen Kartenrollen (data-card="title|status|meta", seit Design-Runde 2), wird die
//    Tabelle immer zur Karte: Überschrift, Etikett rechts, eine Metazeile — Gestaltung in
//    tokens.css 7c. Ohne data-card bleibt alles wie oben.
// 2. Reiterleisten und .scroll-row-Reihen wischt man waagerecht (tokens.css); der aktive
//    Eintrag wird ins Bild geholt, sobald er wechselt. Liegt links oder rechts noch etwas außerhalb,
//    zeigt ein Rand-Verlauf das an (data-scroll-more, seit Welle 3) – auch an scrollenden .segmented.
// 3. Filter einer Listen-Werkzeugleiste (.list-toolbar[data-filter-fold]) stehen hinter einem Knopf neben der Suche: Auswahl-
//    felder, Kästchen und Chips füllten sonst den ersten Bildschirm, bevor die erste Zeile kam. Umschalter (.segmented) und Suche
//    bleiben stehen, der Knopf nennt die Zahl der gesetzten Filter.
// ============================================================================
(function () {
  "use strict";
  if (window.stackMobile || !window.matchMedia) return;
  const mq = window.matchMedia("(max-width: 640px)");
  const AUTO = "data-auto-cards";

  // Spaltenname aus dem Kopf: sichtbarer Text ohne Zierzeichen (Sortierpfeil mit aria-hidden).
  // Ein Kopf mit Eingabefeld („Alle auswählen") ist keine Spaltenbeschriftung.
  function headText(th) {
    if (th.querySelector("input, select")) return "";
    const copy = th.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return copy.textContent.replace(/\s+/g, " ").trim();
  }

  function labelCells(table) {
    const head = table.tHead && table.tHead.rows[0];
    if (!head) return;
    const labels = [];
    for (const th of head.cells) {
      const text = headText(th);
      for (let i = 0; i < (th.colSpan || 1); i++) labels.push(text);
    }
    for (const body of table.tBodies) {
      for (const row of body.rows) {
        let col = 0;
        for (const cell of row.cells) {
          const span = cell.colSpan || 1;
          if (span === 1 && !cell.hasAttribute("data-label") && labels[col]) cell.setAttribute("data-label", labels[col]);
          col += span;
        }
      }
    }
  }

  // Passt die Tabelle nicht? Breiter als der Behälter oder eine Zelle, die ihren Text mit „…"
  // abschneidet (runbooks: „Zahnarztpr…"). Nur die ersten Zeilen prüfen — sie haben dieselben
  // Spalten wie der Rest.
  function tooWide(table) {
    const box = table.parentElement;
    if (!box || table.offsetWidth === 0) return false;
    if (table.scrollWidth > box.clientWidth + 1) return true;
    const rows = table.tBodies[0] ? [...table.tBodies[0].rows].slice(0, 15) : [];
    for (const row of rows) {
      for (const cell of row.cells) {
        if (cell.scrollWidth > cell.clientWidth + 1 && getComputedStyle(cell).textOverflow === "ellipsis") return true;
      }
    }
    return false;
  }

  // Messen erzwingt ein Layout. Deshalb je Tabelle nur, wenn sich etwas Grobes geändert hat
  // (Zeilenzahl, Breite, neu gezeichnete Zeilen) — nicht bei jedem Klassenwechsel irgendwo.
  const seen = new WeakMap();
  function signature(table) {
    let rows = 0;
    for (const body of table.tBodies) rows += body.rows.length;
    const box = table.parentElement;
    return rows + "|" + (box ? box.clientWidth : 0) + "|" + table.offsetWidth;
  }
  function unchanged(table) {
    const sig = signature(table);
    const first = table.tBodies[0] && table.tBodies[0].rows[0];
    const prev = seen.get(table);
    seen.set(table, { sig, first });
    return !!prev && prev.sig === sig && prev.first === first;
  }
  // Eine Tabelle, deren Zellen Kartenrollen tragen (data-card="title|status|meta", tokens.css 7c),
  // ist für die Kartenansicht gebaut — sie wird auf dem Handy immer zur Karte, auch wenn sie passt.
  function hasCardRoles(table) {
    return !!(table.tBodies[0] && table.tBodies[0].querySelector(":scope > tr > [data-card]"));
  }
  function fitTables() {
    for (const table of document.querySelectorAll(".data-table:not(.no-cards)")) {
      if (unchanged(table)) continue;
      if (table.classList.contains("is-cards")) {
        labelCells(table);
      } else if (hasCardRoles(table) || tooWide(table)) {
        labelCells(table);
        table.classList.add("is-cards");
        table.setAttribute(AUTO, "");
      }
    }
  }

  function unfitTables() {
    for (const table of document.querySelectorAll(".data-table[" + AUTO + "]")) {
      table.classList.remove("is-cards");
      table.removeAttribute(AUTO);
      seen.delete(table);
    }
  }

  // Reiter und Chip-Reihen. Der Behälter, der scrollt, ist die Leiste selbst oder ein reiner
  // Wrapper um sie (status: .tabs-scroller). Der aktive Reiter kommt ins Bild, sobald er wechselt
  // (nicht bei jedem Durchlauf — sonst spränge die Leiste zurück, während man sie wischt).
  // Mehrfachauswahl-Reihen (aria-pressed) haben keinen „aktiven" Eintrag; wird so eine Reihe neu
  // gezeichnet (tickets baut die Filter nach jedem Klick neu), behält sie ihre Scrollposition.
  function scroller(row) {
    const parent = row.parentElement;
    // Nur ein Wrapper, der wirklich scrollt (auto/scroll): ein Elternteil mit overflow: hidden (Karte mit runden
    // Ecken) ist kein Wrapper – die Reihe muss dann selbst scrollen.
    const ox = parent ? getComputedStyle(parent).overflowX : "";
    if (parent && parent.children.length === 1 && (ox === "auto" || ox === "scroll")) return parent;
    return row;
  }
  function rowKey(row) {
    return row.getAttribute("aria-label") || row.id || row.className;
  }
  const shown = new WeakMap();
  const lastScroll = new Map();
  const wired = new WeakSet();
  // Rand-Verlauf (W3 Punkt 11, RA-12): eine Reihe, die waagerecht weitergeht, lief „stumm“ aus dem Bild – nur der
  // angeschnittene letzte Eintrag verriet es (pass: „Übergabe-Zett“). Die Reihe bekommt data-scroll-more="start end"
  // (je nachdem, auf welcher Seite noch etwas liegt); tokens.css 7c legt dort einen Verlauf über den Rand. Ohne
  // Überlauf fehlt das Attribut. 1 px Spiel gegen Rundung.
  function scrollEdges(left, client, width) {
    if (!(width > client + 1)) return "";
    const more = [];
    if (left > 1) more.push("start");
    if (left + client < width - 1) more.push("end");
    return more.join(" ");
  }
  function markEdges(row, el) {
    const v = scrollEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
    if (v) {
      if (row.getAttribute("data-scroll-more") !== v) row.setAttribute("data-scroll-more", v);
      // Der Verlauf ist ein Flex-Kind: die Lücke der Reihe (gap) käme sonst zur Scrollbreite dazu.
      const gap = getComputedStyle(row).columnGap;
      if (gap && gap !== "normal" && row.style.getPropertyValue("--scroll-gap") !== gap) row.style.setProperty("--scroll-gap", gap);
    }
    else if (row.hasAttribute("data-scroll-more")) row.removeAttribute("data-scroll-more");
  }
  function clearEdges() {
    for (const row of document.querySelectorAll("[data-scroll-more]")) row.removeAttribute("data-scroll-more");
    for (const row of document.querySelectorAll("[data-scroll-wrapped]")) row.removeAttribute("data-scroll-wrapped");
  }
  // Segmentleisten, die eine App scrollen lässt (dashboard Apps-Filter): nur der Rand-Verlauf, kein Zentrieren
  // (eine Mehrfach-/Filterauswahl hat keinen „aktiven Reiter“).
  function fitSegments() {
    for (const row of document.querySelectorAll(".segmented")) {
      const ox = getComputedStyle(row).overflowX;
      if (ox !== "auto" && ox !== "scroll") { if (row.hasAttribute("data-scroll-more")) row.removeAttribute("data-scroll-more"); continue; }
      if (!wired.has(row)) {
        wired.add(row);
        row.addEventListener("scroll", () => markEdges(row, row), { passive: true });
      }
      markEdges(row, row);
    }
  }
  // Wischbare Reihen (tokens.css 7c): Reiterleisten ohne Pillen, die leise Unterebene (.is-sub) und .scroll-row.
  const TAB_ROWS = ".tabs:not(.is-pills), .tabs.is-pills.is-sub, .scroll-row";
  function fitTabs() {
    for (const row of document.querySelectorAll(TAB_ROWS)) {
      const el = scroller(row);
      // Scrollt ein Wrapper (status: .tabs-scroller), darf die Reihe selbst kein eigener Scrollbereich sein:
      // sonst klebt ihr Rand-Verlauf an ihrem eigenen, unsichtbaren Rand statt am Rand des Wrappers
      // (tokens.css 7c: [data-scroll-wrapped] → overflow: visible). Ein data-Attribut, keine Klasse: der
      // Beobachter unten hört auf class.
      if (el !== row) { if (!row.hasAttribute("data-scroll-wrapped")) row.setAttribute("data-scroll-wrapped", ""); }
      else if (row.hasAttribute("data-scroll-wrapped")) row.removeAttribute("data-scroll-wrapped");
      const key = rowKey(row);
      if (!wired.has(el)) {
        wired.add(el);
        if (lastScroll.has(key)) el.scrollLeft = lastScroll.get(key);
        el.addEventListener("scroll", () => { lastScroll.set(key, el.scrollLeft); markEdges(row, el); }, { passive: true });
      }
      markEdges(row, el);
      const active = row.querySelector('.tab-btn.active, .tab-btn[aria-selected="true"], [aria-current="page"]');
      // Neu zentrieren, wenn der aktive Reiter wechselt ODER die Reihe breiter wird (Zähler an den Reitern kommen
      // oft erst nach dem Laden dazu und schieben den aktiven Reiter aus dem Bild: doku-RMM-Einstellungen, 390 px).
      const sig = active ? active.textContent + "|" + el.scrollWidth : "";
      const before = shown.get(row);
      if (!active || (before && before.el === active && before.sig === sig)) continue;
      shown.set(row, { el: active, sig });
      const a = active.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      if (a.width && (a.right > b.right || a.left < b.left)) el.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
      markEdges(row, el);
    }
  }

  // --- Filter hinter einem Knopf (data-filter-fold) ---
  // Was eingeklappt wird: alles mit einem Feld oder Chip in .list-toolbar-filters außer dem Umschalter.
  const FOLD_CONTROL = "select, input, .chip";
  function foldItems(box) {
    return [...box.children].filter((el) => !el.matches(".segmented") && !el.querySelector(".segmented") && (el.matches(FOLD_CONTROL) || el.querySelector(FOLD_CONTROL)));
  }
  // Gesetzt: ein Auswahlfeld abseits seiner Vorgabe (data-default, sonst der erste Eintrag), ein Kästchen mit Haken, ein gedrückter Chip.
  function activeFilters(box) {
    let n = 0;
    for (const s of box.querySelectorAll("select")) {
      const first = s.options.length ? s.options[0].value : "";
      const base = s.dataset.default !== undefined ? s.dataset.default : first;
      if (s.value !== base) n++;
    }
    return n + box.querySelectorAll('input[type="checkbox"]:checked').length + box.querySelectorAll('.chip[aria-pressed="true"]').length;
  }
  // Offen bleibt, was offen war, auch wenn die Ansicht sich nach einer Auswahl neu zeichnet; auf einer anderen Seite ist wieder zu.
  let foldOpenAt = null;
  let foldCount = 0;
  const herePath = () => location.pathname + location.hash.split("?")[0];
  function drawFold(bar, btn, box) {
    const open = foldOpenAt === herePath();
    const n = activeFilters(box);
    const label = btn.lastElementChild;
    const text = n ? `Filter ${n}` : "Filter";
    bar.toggleAttribute("data-filter-open", open);
    // Knopf nur bei Änderung anfassen: neuer Text löst über den Beobachter unten den nächsten Durchlauf aus.
    if (btn.getAttribute("aria-expanded") !== String(open)) btn.setAttribute("aria-expanded", String(open));
    if (label.textContent !== text) label.textContent = text;
  }
  function fitFilters() {
    for (const bar of document.querySelectorAll(".list-toolbar[data-filter-fold]")) {
      const box = bar.querySelector(".list-toolbar-filters");
      let btn = bar.querySelector(":scope > .list-filter-btn");
      // Ein einzelnes Feld braucht keinen Knopf davor.
      if (!box || foldItems(box).length < 2) { if (btn) btn.remove(); continue; }
      if (!btn) {
        if (!box.id) box.id = `list-filter-${++foldCount}`;
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-secondary list-filter-btn";
        btn.setAttribute("aria-controls", box.id);
        btn.innerHTML = `${window.stackIcon ? window.stackIcon("filter", 16) : ""}<span></span>`;
        const draw = () => drawFold(bar, btn, box);
        btn.addEventListener("click", () => { foldOpenAt = foldOpenAt === herePath() ? null : herePath(); draw(); });
        // Nach der App: sie setzt aria-pressed und value in ihren eigenen Zuhörern.
        for (const type of ["change", "click"]) box.addEventListener(type, () => requestAnimationFrame(draw));
        bar.prepend(btn);
      }
      drawFold(bar, btn, box);
    }
  }
  function unfoldFilters() {
    for (const btn of document.querySelectorAll(".list-filter-btn")) btn.remove();
    for (const bar of document.querySelectorAll("[data-filter-open]")) bar.removeAttribute("data-filter-open");
  }

  // Apps bauen ihre Ansichten laufend neu (Hash-Routen, Filter, Nachladen). Ein Beobachter auf
  // dem ganzen Dokument, gebündelt auf einen Durchlauf je Bild — und nur solange die Handy-Grenze
  // gilt.
  let pending = 0;
  function schedule() {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (!mq.matches) return;   // inzwischen über der Handy-Grenze (Drehen): apply() hat schon aufgeräumt
      fitTables();
      fitTabs();
      fitSegments();
      fitFilters();
    });
  }
  const observer = new MutationObserver(schedule);
  function apply() {
    if (mq.matches) {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
      schedule();
    } else {
      observer.disconnect();
      unfitTables();
      clearEdges();
      unfoldFilters();
    }
  }

  function start() {
    apply();
    if (mq.addEventListener) mq.addEventListener("change", apply);
    else if (mq.addListener) mq.addListener(apply);
    window.addEventListener("resize", () => mq.matches && schedule());
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  // _test: reine Hilfsfunktionen für shared/mobile.test.js (kein Teil der Schnittstelle).
  window.stackMobile = { refresh: schedule, _test: { headText, hasCardRoles, scrollEdges, foldItems, activeFilters } };
})();
