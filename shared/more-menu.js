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

  // Wohin mit der Liste? Fest am Fenster ausgerichtet (position: fixed) — so schneidet weder das
  // Seitenende noch ein Behälter mit overflow (Tabellen mit .table-scroll) sie ab. Standard: unter
  // dem Knopf, rechtsbündig. Reicht der Platz darunter nicht und oben ist mehr, geht sie nach oben
  // auf; passt sie nirgends ganz hinein, wird sie auf den größeren Platz begrenzt und scrollt.
  // Auch für eigene Aufklapper anderer Apps (z. B. das Zeilen-„⋯" in doku): stackMoreMenu.placeAt().
  const GAP = 4, EDGE = 8;
  function place() {
    if (open) placeAt(open.btn, open.list);
  }
  function placeAt(btn, list) {
    const b = btn.getBoundingClientRect();
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const s = list.style;
    s.position = "fixed";
    s.right = "auto";
    s.bottom = "auto";
    s.maxHeight = "";
    s.overflowY = "";
    s.top = "0px";
    s.left = "0px";
    // Hat ein Vorfahre transform/filter/contain (z. B. eine mit translateX zentrierte Leiste), ist er
    // der Bezug von position: fixed, nicht das Fenster. Der Versatz der Ecke (0,0) zeigt das; er wird
    // unten von den Zielkoordinaten abgezogen, so landet die Liste überall im Fenster.
    const origin = list.getBoundingClientRect();
    const offX = origin.left, offY = origin.top;
    const w = list.offsetWidth, h = list.scrollHeight;
    const below = vh - b.bottom - GAP - EDGE, above = b.top - GAP - EDGE;
    const up = h > below && above > below;
    const room = up ? above : below;
    if (h > room) {
      s.maxHeight = `${Math.max(120, room)}px`;
      s.overflowY = "auto";
    }
    const height = Math.min(h, Math.max(120, room));
    s.top = `${(up ? b.top - GAP - height : b.bottom + GAP) - offY}px`;
    // Rechtsbündig am Knopf; ragt sie links hinaus, linksbündig; nie über den Fensterrand.
    // Menüs mit class="is-left" (z. B. Ansichtenwahl in tickets) gehen bewusst linksbündig auf.
    let left = list.classList.contains("is-left") ? b.left : b.right - w;
    if (left < EDGE) left = b.left;
    left = Math.max(EDGE, Math.min(left, vw - w - EDGE));
    s.left = `${left - offX}px`;
    list.classList.toggle("is-up", up);
  }

  function close(returnFocus) {
    if (!open) return;
    const { btn, list } = open;
    open = null;
    list.hidden = true;
    for (const p of ["position", "top", "left", "right", "bottom", "maxHeight", "overflowY"]) list.style[p] = "";
    list.classList.remove("is-up");
    btn.setAttribute("aria-expanded", "false");
    if (returnFocus && document.contains(btn)) btn.focus();
  }

  function show(btn, focusFirst) {
    const list = listOf(btn);
    if (!list) return;
    if (open && open.btn !== btn) close(false);
    list.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    open = { btn, list };
    place();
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
      if (ev.target.closest('[role="menuitem"], .menu-item')) {
        // Der Eintrag wird gleich versteckt; ohne neues Ziel fiele der Fokus auf <body> (und ein später
        // geöffneter Dialog gäbe ihn dorthin zurück). Hat der Eintrag den Fokus schon woandershin gesetzt
        // (Dialog offen), bleibt er dort.
        const { btn, list } = open;
        const stay = list.contains(document.activeElement) || document.activeElement === document.body;
        close(false);
        if (stay && document.contains(btn)) btn.focus({ preventScroll: true });
      }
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
  // Fest positioniert: beim Scrollen (auch in einem inneren Behälter) und bei Größenänderung mitgehen.
  // Scrollt die Liste selbst, bleibt sie, wo sie ist.
  window.addEventListener("scroll", (ev) => {
    if (!open) return;
    if (ev.target instanceof Node && open.list.contains(ev.target)) return;
    if (!document.contains(open.btn)) return close(false);
    place();
  }, true);
  window.addEventListener("resize", () => place());

  // escape(): schließt das offene Menü und gibt den Fokus an den Knopf zurück; true, wenn eins offen war. Ein
  // Dialog fragt das zuerst ab (shared/dialog.js): Esc schließt das Menü, nicht den Dialog darunter.
  window.stackMoreMenu = { close: () => close(false), placeAt, isOpen: () => !!open, escape: () => { if (!open) return false; close(true); return true; } };
})();
