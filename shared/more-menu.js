// Gemeinsames „⋯ Mehr"-Menü für Funktionen, die nicht jeden Tag gebraucht werden (Import/Export,
// Einstellungen, Papierkorb, Abgleich, Berichte …). Standardaufbau jeder Ansicht, siehe
// docs/superpowers/specs/2026-09-22-uebersicht-design.md: Kopf mit Titel links, höchstens zwei
// Hauptaktionen und genau EIN Mehr-Menü rechts.
//
// Rein deklarativ und über Ereignisdelegation am document — funktioniert also auch für Markup,
// das eine App per innerHTML neu rendert, ohne dass sie irgendetwas verdrahten muss:
//
//   <div class="more-menu">
//     <button type="button" class="btn btn-secondary" data-more-menu
//             aria-haspopup="true" aria-expanded="false" aria-controls="m1">
//       <svg …>…</svg> Mehr
//     </button>
//     <div class="menu more-menu-list" id="m1" role="menu" hidden>
//       <a class="menu-item" role="menuitem" href="#/import">Importieren</a>
//       <button type="button" class="menu-item" role="menuitem" data-action="export">Exportieren</button>
//       <div class="menu-sep" role="separator"></div>
//       <div class="menu-label">Verwaltung</div> …
//     </div>
//   </div>
//
// Ein Klick auf einen Eintrag schließt das Menü; was der Eintrag tut, bleibt Sache der App
// (Link-Navigation oder eigener Klick-Handler per Delegation). Esc schließt und gibt den Fokus an
// den Knopf zurück, Pfeiltasten wandern durch die Einträge, Klick außerhalb schließt.
(function () {
  if (window.stackMoreMenu) return;

  function listOf(btn) {
    const id = btn.getAttribute("aria-controls");
    if (id) {
      const el = document.getElementById(id);
      if (el) return el;
    }
    return btn.parentElement ? btn.parentElement.querySelector(".more-menu-list") : null;
  }

  function items(list) {
    return Array.from(list.querySelectorAll('[role="menuitem"], .menu-item')).filter(
      (el) => !el.hidden && !el.disabled && el.offsetParent !== null
    );
  }

  let open = null; // { btn, list }

  function close(returnFocus) {
    if (!open) return;
    const { btn, list } = open;
    open = null;
    list.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (returnFocus && document.contains(btn)) btn.focus();
  }

  function show(btn, focusFirst) {
    const list = listOf(btn);
    if (!list) return;
    if (open && open.btn !== btn) close(false);
    list.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    // Rechtsbündig am Knopf; wenn rechts kein Platz ist, linksbündig.
    list.classList.remove("is-left");
    const r = list.getBoundingClientRect();
    if (r.left < 8) list.classList.add("is-left");
    open = { btn, list };
    if (focusFirst) {
      const first = items(list)[0];
      if (first) first.focus();
    }
  }

  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-more-menu]");
    if (btn) {
      ev.preventDefault();
      if (open && open.btn === btn) close(false);
      else show(btn, ev.detail === 0); // Tastatur-„Klick" (Enter/Leertaste) setzt den Fokus hinein
      return;
    }
    if (!open) return;
    if (open.list.contains(ev.target)) {
      if (ev.target.closest('[role="menuitem"], .menu-item')) close(false);
      return;
    }
    close(false);
  });

  document.addEventListener("keydown", (ev) => {
    if (!open) {
      const btn = ev.target.closest && ev.target.closest("[data-more-menu]");
      if (btn && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
        ev.preventDefault();
        show(btn, true);
      }
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      close(true);
      return;
    }
    if (ev.key === "Tab") {
      close(false);
      return;
    }
    if (!open.list.contains(document.activeElement)) return;
    const list = items(open.list);
    const i = list.indexOf(document.activeElement);
    let next = null;
    if (ev.key === "ArrowDown") next = list[(i + 1) % list.length];
    else if (ev.key === "ArrowUp") next = list[(i - 1 + list.length) % list.length];
    else if (ev.key === "Home") next = list[0];
    else if (ev.key === "End") next = list[list.length - 1];
    if (next) {
      ev.preventDefault();
      next.focus();
    }
  });

  // Nach einem Neu-Rendern (Knopf verschwunden) nicht an einer toten Liste hängen bleiben.
  window.addEventListener("hashchange", () => close(false));

  window.stackMoreMenu = { close: () => close(false) };
})();
