// Auswahlliste mit Suchfeld für <select> (2026-09-29).
//
// Lange Auswahllisten (Kunde, Zuständig, Gerät …) lassen sich im nativen <select> nur scrollen.
// Dieses Skript öffnet statt der Browserliste eine eigene Liste mit einem Suchfeld ganz oben.
// Das <select> bleibt, was es ist: die App liest weiter select.value, hört auf change, füllt die
// Optionen per innerHTML nach und schaltet disabled — gelesen wird bei jedem Öffnen frisch.
//
// Einschalten je Feld mit <select data-search> oder für alle Auswahllisten eines Bereichs mit
// data-search-selects am Container (Felder, die per outerHTML neu entstehen, bleiben so erfasst).
// Kein Verdrahten je Feld: alles hängt an Ereignissen auf document.
//
// Auf Touch-Geräten bleibt die native Auswahl (die Systemliste ist dort die bessere Bedienung).
// Die Liste liegt als popover im Top-Layer, direkt hinter dem <select> im DOM: so bleibt sie in der
// Fokusfalle eines Dialogs, und ein Klick in die Liste zählt nicht als Klick auf den Hintergrund.
// Geladen wird die Datei von app-shell.js.
(function () {
  if (window.stackSelectSearch) return;
  if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
    window.stackSelectSearch = { close: function () {} };
    return;
  }
  let pop = null;
  let search = null;
  let list = null;
  let status = null;
  let select = null;
  let items = [];
  let active = -1;

  function enabled(el) {
    return el instanceof HTMLSelectElement && !el.multiple && !el.disabled &&
      (el.hasAttribute("data-search") || !!el.closest("[data-search-selects]"));
  }

  // Groß/klein und Umlaute egal: „haberle" findet „Häberle".
  function fold(text) {
    return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  }

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement("div");
    pop.className = "select-pop";
    pop.setAttribute("popover", "manual");
    search = document.createElement("input");
    search.type = "search";
    search.className = "select-pop-search";
    search.placeholder = "Suchen …";
    search.setAttribute("autocomplete", "off");
    search.setAttribute("role", "combobox");
    search.setAttribute("aria-autocomplete", "list");
    search.setAttribute("aria-expanded", "true");
    search.setAttribute("aria-controls", "select-pop-list");
    list = document.createElement("div");
    list.className = "select-pop-list";
    list.id = "select-pop-list";
    list.setAttribute("role", "listbox");
    // Trefferzahl beim Tippen für Vorlesehilfen (Design-Audit AX-09); „Keine Treffer“ stand sonst nur in der Liste.
    status = document.createElement("div");
    status.className = "sr-only";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    pop.append(search, list, status);
    list.addEventListener("mousedown", (ev) => ev.preventDefault()); // Fokus bleibt im Suchfeld
    list.addEventListener("click", (ev) => {
      const opt = ev.target.closest("[data-i]");
      if (opt) choose(Number(opt.dataset.i));
    });
    search.addEventListener("input", render);
    search.addEventListener("keydown", onSearchKey);
    pop.addEventListener("focusout", (ev) => {
      const next = ev.relatedTarget;
      if (next && (pop.contains(next) || next === select)) return;
      close(false);
    });
    return pop;
  }

  function isOpen() {
    return !!(pop && select && pop.isConnected && pop.classList.contains("is-open"));
  }

  function place() {
    if (!isOpen()) return;
    if (!select.isConnected) return close(false); // Feld samt Ansicht neu gerendert
    const r = select.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 260), window.innerWidth - 16);
    pop.style.width = width + "px";
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) + "px";
    const h = pop.offsetHeight;
    const below = window.innerHeight - r.bottom;
    if (below < h + 12 && r.top > below) pop.style.top = Math.max(8, r.top - h - 4) + "px";
    else pop.style.top = r.bottom + 4 + "px";
  }

  function render() {
    const words = fold(search.value).split(/\s+/).filter(Boolean);
    const all = Array.from(select.options).map((o) => ({ value: o.value, label: o.label || o.text, disabled: o.disabled }));
    items = all.filter((o) => {
      const hay = fold(o.label);
      return words.every((w) => hay.includes(w));
    });
    list.textContent = "";
    if (!items.length) {
      const none = document.createElement("div");
      none.className = "select-pop-empty";
      none.textContent = "Keine Treffer";
      list.appendChild(none);
    }
    items.forEach((o, i) => {
      const d = document.createElement("div");
      d.className = "combo-opt";
      d.id = "select-pop-opt-" + i;
      d.dataset.i = String(i);
      d.setAttribute("role", "option");
      d.setAttribute("aria-selected", o.value === select.value ? "true" : "false");
      if (o.disabled) d.setAttribute("aria-disabled", "true");
      d.textContent = o.label;
      list.appendChild(d);
    });
    // Markiert ist der aktuelle Wert, beim Tippen der erste Treffer — Enter nimmt ihn.
    const current = items.findIndex((o) => o.value === select.value);
    highlight(words.length || current < 0 ? items.findIndex((o) => !o.disabled) : current);
    const said = !words.length ? "" : !items.length ? "Keine Treffer" : items.length === 1 ? "1 Treffer" : items.length + " Treffer";
    if (status.textContent !== said) status.textContent = said;
    place();
  }

  function highlight(i) {
    active = i;
    list.querySelectorAll(".combo-opt").forEach((el, n) => el.classList.toggle("is-active", n === i));
    const el = i >= 0 ? list.querySelector("#select-pop-opt-" + i) : null;
    if (el) {
      search.setAttribute("aria-activedescendant", el.id);
      el.scrollIntoView({ block: "nearest" });
    } else {
      search.removeAttribute("aria-activedescendant");
    }
  }

  function step(dir) {
    let i = active;
    for (let n = 0; n < items.length; n++) {
      i = Math.max(0, Math.min(items.length - 1, i + dir));
      if (!items[i].disabled) return highlight(i);
    }
  }

  function open(el, initial) {
    if (isOpen() && select === el) return;
    close(false);
    select = el;
    ensurePop();
    el.after(pop);
    const label = el.id && document.querySelector('label[for="' + el.id + '"]');
    search.setAttribute("aria-label", label ? "Suche in " + label.textContent.replace(/\*/g, "").trim() : "Suchen");
    search.value = initial || "";
    el.setAttribute("aria-expanded", "true");
    pop.classList.add("is-open");
    try { pop.showPopover(); } catch (e) { /* ohne popover: position:fixed reicht */ }
    render();
    search.focus();
  }

  function close(refocus) {
    if (!pop || !select) return;
    const el = select;
    pop.classList.remove("is-open");
    if (pop.matches(":popover-open")) {
      try { pop.hidePopover(); } catch (e) { /* schon zu */ }
    }
    el.setAttribute("aria-expanded", "false");
    items = [];
    active = -1;
    select = null;
    if (refocus && el.isConnected) el.focus();
  }

  function choose(i) {
    const o = items[i];
    if (!o || o.disabled || !select) return;
    const el = select;
    const changed = el.value !== o.value;
    el.value = o.value;
    close(true);
    if (changed) {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function onSearchKey(ev) {
    if (ev.key === "ArrowDown") { ev.preventDefault(); step(1); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); step(-1); }
    else if (ev.key === "Enter") {
      // Enter wählt und schickt nie das Formular ab.
      ev.preventDefault();
      if (active >= 0) choose(active);
    } else if (ev.key === "Tab") {
      close(true); // der Tabulator geht vom <select> aus weiter
    }
  }

  // Escape auf window in der Capture-Phase: schließt nur die Liste, nicht den Dialog darum
  // (dialog.js lauscht in der Capture-Phase an document, window kommt davor).
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && isOpen() && pop.contains(ev.target)) {
      ev.preventDefault();
      ev.stopPropagation();
      close(true);
    }
  }, true);

  document.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    const el = ev.target instanceof Element ? ev.target.closest("select") : null;
    if (el && enabled(el)) {
      ev.preventDefault(); // keine Browserliste
      el.focus();
      if (isOpen() && select === el) close(true);
      else open(el, "");
      return;
    }
    if (isOpen() && !pop.contains(ev.target)) close(false);
  }, true);

  document.addEventListener("keydown", (ev) => {
    const el = ev.target;
    if (!enabled(el) || ev.ctrlKey || ev.metaKey) return;
    const printable = ev.key.length === 1 && ev.key !== " " && !ev.altKey;
    if (ev.key === "Enter" || ev.key === " " || ev.key === "F4" || (ev.altKey && (ev.key === "ArrowDown" || ev.key === "ArrowUp"))) {
      ev.preventDefault();
      open(el, "");
    } else if (printable) {
      // Tippen auf dem Feld beginnt gleich die Suche.
      ev.preventDefault();
      open(el, ev.key);
    }
  });

  window.addEventListener("resize", place);
  document.addEventListener("scroll", (ev) => { if (ev.target !== list) place(); }, true);

  window.stackSelectSearch = { close: () => close(false) };
})();
