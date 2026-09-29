// Tag-Eingabe mit Chips (2026-09-29, Nutzerwunsch: „überall, wo man Tags auswählen kann, muss man
// sie auch wieder abwählen können").
//
// Vorher hatte jede App ihre eigene Lösung: know hängte angeklickte Vorschläge nur an ein
// Komma-Textfeld an (abwählen ging nur durch Löschen im Text), doku hatte eine eigene Chip-Eingabe,
// customers/speak/doku-Dokumente reine Komma-Felder. Jetzt EIN Baustein für alle:
//
//   <label for="x-tags">Tags</label>
//   <input id="x-tags" type="text" data-tag-input
//          [list="x-tag-options"]            Vorschläge beim Tippen (shared/combobox.js)
//          [data-tag-suggestions="x-tag-options"]  dieselben Vorschläge zusätzlich als An/Aus-Chips
//          [data-tag-max="5"] [placeholder="…"]>
//
// Das Skript wertet das Feld auf: gewählte Tags stehen als Chips mit „×" davor, getippt wird in
// ein neues Feld dahinter (Enter oder Komma übernimmt, Rücktaste im leeren Feld entfernt den
// letzten). Vorschlags-Chips sind Schalter (aria-pressed, „✓"/„+" als Zeichen): ein zweiter Klick
// wählt wieder ab. Das ursprüngliche Feld bleibt als verstecktes Feld mit derselben id stehen und
// trägt weiter „a, b, c" — die App liest wie bisher input.value.split(",") und hört auf
// input/change. Setzt die App input.value per Skript, zeichnen sich die Chips von selbst neu.
//
// Kein Verdrahten je Feld: Felder entstehen per innerHTML immer wieder neu, deshalb ein
// MutationObserver. Geladen von app-shell.js (loadCommon) wie combobox.js.
(function (root) {
  "use strict";

  // --- reine Hilfen (auch für Node-Tests) ---------------------------------------------------------
  function clean(raw) {
    return String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  }
  function has(list, tag) {
    const t = clean(tag).toLowerCase();
    return list.some((x) => x.toLowerCase() === t);
  }
  // „a, b ,, A" → ["a", "b"]: getrimmt, leere weg, Doppelte ohne Groß/Klein weg (wie die Server).
  function parse(value) {
    const out = [];
    for (const part of String(value == null ? "" : value).split(",")) {
      const t = clean(part);
      if (t && !has(out, t)) out.push(t);
    }
    return out;
  }
  function add(list, tag, max) {
    const t = clean(tag);
    if (!t || has(list, t) || (max && list.length >= max)) return list;
    return list.concat(t);
  }
  function remove(list, tag) {
    const t = clean(tag).toLowerCase();
    return list.filter((x) => x.toLowerCase() !== t);
  }
  function toggle(list, tag, max) {
    return has(list, tag) ? remove(list, tag) : add(list, tag, max);
  }
  const pure = { parse, add, remove, toggle, has };

  if (typeof module === "object" && module.exports) module.exports = pure;
  if (typeof document === "undefined" || !root.HTMLInputElement) return;
  if (root.stackTagInput) return;

  const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  const SUGGEST_MAX = 20;
  let seq = 0;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function enhance(input) {
    if (input.dataset.tagInputReady) return;
    input.dataset.tagInputReady = "1";
    const id = input.id || "taginput-" + ++seq;
    input.id = id;
    const max = Number(input.dataset.tagMax) || 0;
    const listId = input.getAttribute("list") || input.getAttribute("data-combo-list") || "";
    const suggestId = input.dataset.tagSuggestions || "";
    let tags = parse(input.value);
    if (max) tags = tags.slice(0, max);

    const wrap = el("div", "taginput");
    const chips = el("ul", "taginput-chips");
    chips.setAttribute("aria-label", "Gewählte Tags");
    const entry = el("input", "taginput-entry");
    entry.type = "text";
    entry.id = id + "-entry";
    entry.autocomplete = "off";
    entry.maxLength = 60;
    entry.placeholder = input.placeholder || "Tag eingeben, Enter übernimmt";
    if (listId) entry.setAttribute("list", listId);
    wrap.append(chips, entry);
    const note = el("p", "hint taginput-note");
    note.hidden = true;
    note.setAttribute("role", "status");
    const suggest = suggestId ? el("div", "taginput-suggest") : null;
    if (suggest) suggest.setAttribute("aria-label", "Vorschläge — Klick wählt an oder ab");

    // Das Originalfeld wird zum Werteträger: gleiche id, nicht mehr sichtbar oder fokussierbar.
    input.removeAttribute("list");
    input.removeAttribute("data-combo-list");
    input.type = "hidden";
    input.after(wrap);
    if (suggest) wrap.after(suggest);
    (suggest || wrap).after(note);
    document.querySelectorAll(`label[for="${CSS.escape(id)}"]`).forEach((l) => l.setAttribute("for", entry.id));
    for (const attr of ["aria-describedby", "aria-labelledby"]) {
      if (input.hasAttribute(attr)) entry.setAttribute(attr, input.getAttribute(attr));
    }

    function write() {
      VALUE.set.call(input, tags.join(", "));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function full() {
      return !!max && tags.length >= max;
    }
    function renderChips() {
      chips.textContent = "";
      for (const t of tags) {
        const li = el("li", "taginput-chip");
        li.append(el("span", "taginput-chip-text", t));
        const x = el("button", "taginput-remove", "×");
        x.type = "button";
        x.dataset.tag = t;
        x.setAttribute("aria-label", `Tag ${t} entfernen`);
        x.title = "Entfernen";
        li.append(x);
        chips.append(li);
      }
      note.hidden = !full();
      note.textContent = full() ? `Höchstens ${max} Tags — zum Tauschen erst einen entfernen.` : "";
      renderSuggest();
    }
    function renderSuggest() {
      if (!suggest) return;
      const dl = document.getElementById(suggestId);
      const names = dl ? Array.from(dl.querySelectorAll("option")).map((o) => clean(o.value || o.textContent)).filter(Boolean) : [];
      suggest.textContent = "";
      for (const name of names.slice(0, Number(input.dataset.tagSuggestMax) || SUGGEST_MAX)) {
        const on = has(tags, name);
        const b = el("button", "chip taginput-suggest-chip", (on ? "✓ " : "+ ") + name);
        b.type = "button";
        b.dataset.tag = name;
        b.setAttribute("aria-pressed", on ? "true" : "false");
        b.title = on ? "Klick wählt ab" : "Klick wählt an";
        if (!on && full()) b.disabled = true;
        suggest.append(b);
      }
    }
    function set(next) {
      if (next === tags) return;
      tags = next;
      renderChips();
      write();
    }
    function commit() {
      const text = entry.value;
      if (!clean(text)) {
        entry.value = "";
        return false;
      }
      let next = tags;
      for (const part of text.split(",")) next = add(next, part, max);
      entry.value = "";
      set(next);
      return true;
    }

    // Die App setzt input.value weiter direkt (Vorbelegung, KI-Vorschlag, Verwerfen) — die Chips
    // folgen ohne eigenes Ereignis.
    Object.defineProperty(input, "value", {
      configurable: true,
      get() {
        return VALUE.get.call(input);
      },
      set(v) {
        tags = parse(v);
        if (max) tags = tags.slice(0, max);
        VALUE.set.call(input, tags.join(", "));
        renderChips();
      },
    });

    chips.addEventListener("click", (ev) => {
      const b = ev.target.closest(".taginput-remove");
      if (!b) return;
      set(remove(tags, b.dataset.tag));
      entry.focus();
    });
    if (suggest) {
      suggest.addEventListener("click", (ev) => {
        const b = ev.target.closest(".taginput-suggest-chip");
        if (!b || b.disabled) return;
        const tag = b.dataset.tag;
        set(toggle(tags, tag, max));
        suggest.querySelector(`[data-tag="${CSS.escape(tag)}"]`)?.focus();
      });
      const dl = document.getElementById(suggestId);
      if (dl) new MutationObserver(renderSuggest).observe(dl, { childList: true, subtree: true });
    }
    wrap.addEventListener("mousedown", (ev) => {
      if (ev.target === wrap || ev.target === chips) {
        ev.preventDefault();
        entry.focus();
      }
    });
    entry.addEventListener("keydown", (ev) => {
      if ((ev.key === "Enter" || ev.key === ",") && clean(entry.value)) {
        // Enter in einem Formular würde es absenden — hier heißt die Taste „Tag übernehmen".
        ev.preventDefault();
        commit();
      } else if (ev.key === ",") {
        ev.preventDefault();
      } else if (ev.key === "Backspace" && !entry.value && tags.length) {
        ev.preventDefault();
        set(tags.slice(0, -1));
      }
    });
    // Auswahl aus der Vorschlagsliste (combobox.js) und Einfügen von „a, b" per Zwischenablage.
    entry.addEventListener("change", () => commit());
    entry.addEventListener("input", () => {
      if (entry.value.includes(",")) {
        const parts = entry.value.split(",");
        const rest = parts.pop();
        let next = tags;
        for (const p of parts) next = add(next, p, max);
        entry.value = rest.trimStart();
        set(next);
      }
    });
    // Getipptes, aber nicht bestätigtes zählt trotzdem — sonst ginge es beim Speichern verloren.
    entry.addEventListener("blur", () => commit());
    const form = input.form || wrap.closest("form");
    if (form) form.addEventListener("submit", () => commit(), true);

    VALUE.set.call(input, tags.join(", "));
    renderChips();
  }

  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches("input[data-tag-input]")) enhance(node);
    node.querySelectorAll("input[data-tag-input]").forEach(enhance);
  }

  // Getipptes, das beim Klick auf „Speichern" (ohne <form>) noch im Feld steht, übernehmen, bevor
  // die App den Wert liest: pointerdown kommt vor dem click.
  document.addEventListener("pointerdown", (ev) => {
    const active = document.activeElement;
    if (active && active.classList && active.classList.contains("taginput-entry") && !active.contains(ev.target)) {
      active.dispatchEvent(new Event("change"));
    }
  }, true);

  scan(document.body);
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(scan);
  }).observe(document.body, { childList: true, subtree: true });

  root.stackTagInput = Object.assign({ enhance, scan }, pure);
})(typeof window !== "undefined" ? window : globalThis);
