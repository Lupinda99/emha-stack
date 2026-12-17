// Vorschlagsliste für Eingabefelder mit <datalist> (2026-09-23).
//
// Neun Apps benutzen `<input list="…">` + `<datalist>` als Eingabe mit Vorschlägen (Branche,
// Kategorie, Rolle, Kunde, VLAN …). Die Vorschläge zeigte bisher der Browser selbst: ein grauer
// Kasten ohne Rand, im Dunklen hell, in keiner Weise wie die übrigen Auswahllisten. Dieses Skript
// ersetzt nur diese Anzeige — das Feld bleibt ein freies Textfeld, die App merkt keinen
// Unterschied: sie liest weiter input.value und hört auf input/change.
//
// Kein Verdrahten je Feld: die Felder entstehen in allen Apps per innerHTML immer wieder neu.
// Deshalb hängt alles an Ereignissen auf document. Beim ersten Fokus wandert das list-Attribut
// nach data-combo-list (sonst öffnet der Browser zusätzlich seine eigene Liste); gelesen wird die
// <datalist> bei jedem Öffnen frisch, weil Apps sie nachträglich füllen.
//
// Die Liste liegt als popover im Top-Layer: so erscheint sie auch über einem offenen <dialog>.
// Geladen wird die Datei von app-shell.js, jede Seite hat sie damit ohne eigenen <script>-Eintrag.
(function () {
  if (window.stackCombobox) return;
  const MAX = 50;
  // Nur Textfelder. Ein Zahlenfeld mit Vorschlägen (VLAN in doku) behält seine Pfeiltasten.
  const TEXTISH = new Set(["text", "search", "email", "url", "tel"]);
  let pop = null;
  let input = null;
  let items = [];
  let active = -1;
  let seq = 0;
  let status = null;

  // Anzahl der Vorschläge für Vorlesehilfen (Design-Audit AX-09): die Liste ist ein Popover, ihr
  // Erscheinen wird sonst nicht angesagt. Eine Region für alle Felder, sr-only.
  function announce(text) {
    if (!status) {
      status = document.createElement("div");
      status.className = "sr-only";
      status.id = "combo-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      document.body.appendChild(status);
    }
    if (status.textContent !== text) status.textContent = text;
  }

  function listOf(el) {
    const id = el.getAttribute("data-combo-list");
    const dl = id && document.getElementById(id);
    if (!dl) return [];
    return Array.from(dl.querySelectorAll("option"))
      .map((o) => ({ value: o.value || o.textContent || "", label: o.label && o.label !== o.value ? o.label : "" }))
      .filter((o) => o.value)
      .filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i); // jeder Vorschlag nur einmal
  }

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement("div");
    pop.className = "combo-pop";
    pop.id = "combo-pop";
    pop.setAttribute("role", "listbox");
    pop.setAttribute("popover", "manual");
    pop.addEventListener("mousedown", (ev) => ev.preventDefault()); // Fokus bleibt im Feld
    pop.addEventListener("click", (ev) => {
      const opt = ev.target.closest("[data-i]");
      if (opt) choose(Number(opt.dataset.i));
    });
    document.body.appendChild(pop);
    return pop;
  }

  function place() {
    if (!pop || !input) return;
    if (!input.isConnected) return close(); // Feld samt Ansicht neu gerendert: kein focusout
    const r = input.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const h = Math.min(pop.scrollHeight, 320);
    pop.style.left = Math.max(8, r.left) + "px";
    pop.style.minWidth = r.width + "px";
    pop.style.maxWidth = Math.max(r.width, Math.min(480, window.innerWidth - 16)) + "px";
    if (below < h + 12 && r.top > below) pop.style.top = Math.max(8, r.top - h - 4) + "px";
    else pop.style.top = r.bottom + 4 + "px";
  }

  function render() {
    if (!input || !input.isConnected) return close();
    const q = input.value.trim().toLowerCase();
    const all = listOf(input);
    items = (q ? all.filter((o) => (o.value + " " + o.label).toLowerCase().includes(q)) : all).slice(0, MAX);
    // Nur der exakt schon eingetragene Wert: dann gibt es nichts vorzuschlagen.
    if (!items.length || (items.length === 1 && items[0].value === input.value)) {
      announce(q && !items.length ? "Keine Vorschläge" : "");
      return close();
    }
    announce(items.length === 1 ? "1 Vorschlag" : items.length + " Vorschläge");
    ensurePop();
    pop.textContent = "";
    items.forEach((o, i) => {
      const d = document.createElement("div");
      d.className = "combo-opt";
      d.id = "combo-opt-" + i;
      d.dataset.i = String(i);
      d.setAttribute("role", "option");
      d.textContent = o.value;
      if (o.label) {
        const s = document.createElement("span");
        s.className = "combo-hint";
        s.textContent = o.label;
        d.appendChild(s);
      }
      pop.appendChild(d);
    });
    active = -1;
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", "combo-pop");
    input.removeAttribute("aria-activedescendant");
    if (!pop.matches(":popover-open")) {
      try { pop.showPopover(); } catch (e) { /* ältere Browser: popover fehlt, Liste bleibt im Fluss */ }
    }
    place();
  }

  function close() {
    if (pop && pop.matches(":popover-open")) {
      try { pop.hidePopover(); } catch (e) { /* schon zu */ }
    }
    if (input) {
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
    items = [];
    active = -1;
  }

  function highlight(i) {
    if (!pop) return;
    active = i;
    pop.querySelectorAll(".combo-opt").forEach((el, n) => el.classList.toggle("is-active", n === i));
    const el = pop.querySelector("#combo-opt-" + i);
    if (el) {
      input.setAttribute("aria-activedescendant", el.id);
      el.scrollIntoView({ block: "nearest" });
    }
  }

  function choose(i) {
    const o = items[i];
    if (!o || !input) return;
    input.value = o.value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    close();
  }

  function adopt(el) {
    if (!TEXTISH.has(el.type)) return false;
    if (!el.hasAttribute("list")) return !!el.getAttribute("data-combo-list");
    el.setAttribute("data-combo-list", el.getAttribute("list"));
    el.removeAttribute("list");
    el.setAttribute("role", "combobox");
    el.setAttribute("aria-autocomplete", "list");
    el.setAttribute("aria-expanded", "false");
    el.setAttribute("autocomplete", "off");
    return true;
  }

  // Beim Fokus geht die Liste nur nach einem Klick/Tippen ins Feld auf (wie die Browserliste). Setzt ein
  // Dialog den Fokus selbst ins erste Feld oder kommt man per Tab hinein, bleibt sie zu — sonst deckte sie
  // gleich beim Öffnen die Felder darunter ab (emergency „Kontakt anlegen", Vorschau W2). Tippen oder
  // Pfeil runter öffnen sie wie bisher.
  // Zählt auch der Klick in den Kasten einer Tag-Eingabe (shared/tag-input.js): sie fängt mousedown auf
  // Kasten und Chip-Zeile ab und setzt den Fokus selbst ins Eingabefeld (Schlussreview W2).
  function pointerAimed(target, el) {
    if (!target || !el) return false;
    if (target === el) return true;
    if (!target.closest || target.closest("button")) return false; // „Tag entfernen“ öffnet die Liste nicht
    const box = target.closest(".taginput");
    return !!box && box.contains(el);
  }
  let pointerOn = null;
  document.addEventListener("pointerdown", (ev) => { pointerOn = ev.target; }, true);
  document.addEventListener("focusin", (ev) => {
    const el = ev.target;
    if (!(el instanceof HTMLInputElement)) return;
    if (!adopt(el)) return;
    input = el;
    const byPointer = pointerAimed(pointerOn, el);
    pointerOn = null;
    if (!byPointer) return;
    const mine = ++seq;
    // Einen Takt warten: manche Apps füllen die <datalist> erst beim Fokus.
    setTimeout(() => { if (mine === seq && document.activeElement === el) render(); }, 0);
  });
  document.addEventListener("focusout", (ev) => {
    if (ev.target === input) close();
  });
  // Klick in ein Feld, das den Fokus schon hat (vom Dialog gesetzt, Liste per Esc geschlossen): öffnen.
  document.addEventListener("click", (ev) => {
    if (ev.target !== input || document.activeElement !== input) return;
    if (!(pop && pop.matches(":popover-open"))) render();
  });
  document.addEventListener("input", (ev) => {
    if (ev.target === input && ev.isTrusted) render();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.target !== input) return;
    const open = pop && pop.matches(":popover-open");
    if (ev.key === "ArrowDown") {
      if (!open) {
        render();
        if (pop && pop.matches(":popover-open")) ev.preventDefault();
        return;
      }
      ev.preventDefault();
      highlight(Math.min(items.length - 1, active + 1));
    } else if (ev.key === "ArrowUp") {
      if (!open) return;
      ev.preventDefault();
      highlight(Math.max(0, active - 1));
    } else if (ev.key === "Enter" && open && active >= 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      choose(active);
    } else if (ev.key === "Escape" && open) {
      // Nur die Liste schließen, nicht den Dialog darum herum. stopImmediatePropagation, weil
      // dialog.js ebenfalls in der Capture-Phase an document lauscht.
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
    } else if (ev.key === "Tab" && open) {
      close();
    }
  }, true);
  document.addEventListener("submit", () => close(), true);
  window.addEventListener("resize", () => place());
  document.addEventListener("scroll", () => place(), true);

  window.stackCombobox = { close: close };
})();
