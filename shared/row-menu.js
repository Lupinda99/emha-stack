// Gemeinsames Zeilenmenü: Rechtsklick auf eine Listenzeile und der „⋯"-Knopf am Zeilenende öffnen
// in jeder App dasselbe Menü mit derselben Reihenfolge (Nutzerwunsch 2026-09-25: „alles
// einheitlich"). Regeln und Begründung: docs/ui-playbook.md, Abschnitt „Listenzeilen".
//
// Was eine Zeile ist, erkennt das Skript selbst — ohne dass eine App etwas verdrahten muss:
//   - eine Tabellenzeile (.data-table tbody tr) mit einem Zeilen-Link (.row-link),
//   - eine Link-Zeile (a.list-row),
//   - jedes Element mit data-row-menu="<art>".
// Für solche Zeilen gibt es immer die Grundeinträge „Öffnen", „In neuem Tab öffnen" und
// „Link kopieren" (die letzten beiden nur, wenn der Zeilen-Link eine echte Adresse hat). Eine App
// ergänzt eigene Einträge je Art:
//
//   stackRowMenu.define("ticket", (row) => [
//     { label: "Tätigkeit erfassen", run: () => … },
//     { label: "Kundenakte öffnen", href: "https://…" },
//     { label: "In den Papierkorb", danger: true, run: () => … },
//   ]);
//   // oder mit Detailblock im Menü (doku: Felder, die in der Tabelle keinen Platz haben):
//   stackRowMenu.define("record", (row) => ({ details: "<div class=…>…</div>", afterRender(menu) {…}, items: […] }));
//   (Die Detailfelder stehen unter den Einträgen.)
//
// Reihenfolge ist fest und nicht Sache der App: Öffnen-Gruppe · App-Einträge · gefährliche
// Einträge (danger: true) zuletzt, jeweils durch eine Trennlinie getrennt.
//
// Den „⋯"-Knopf baut stackRowMenu.buttonHtml("Aktionen für X") — in einer Tabelle als letzte
// Zelle. Er öffnet das Menü am Knopf; Rechtsklick öffnet es am Mauszeiger; die Kontextmenü-Taste
// oder Umschalt+F10 auf einer fokussierten Zeile öffnet es am Element und setzt den Fokus hinein.
//
// Das Browsermenü bleibt erreichbar: Umschalt+Rechtsklick, Rechtsklick in ein Eingabefeld, auf
// einen anderen Link in der Zeile oder auf markierten Text.
(function () {
  if (window.stackRowMenu) return;

  const ROW_SEL = "[data-row-menu], .data-table tbody tr, a.list-row";
  const kinds = new Map();
  // Zeichen aus dem gemeinsamen Satz shared/icons.js (SY-09/ID-08), erst beim Zeichnen geholt.
  const icon = (name, size) => {
    const set = (typeof window !== "undefined" && window.stackIcon) || (typeof require === "function" ? require("./icons.js") : null);
    return set ? set(name, size) : "";
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function primaryOf(row) {
    if (row.matches("a[href]")) return row;
    return row.querySelector(".row-link");
  }
  // Nur eine echte Adresse taugt für „neuer Tab" und „Link kopieren" — ein href="#" oder ein
  // Knopf (Objekt ohne eigene Seite, öffnet im Dialog) nicht.
  function realHref(el) {
    if (!el || el.tagName !== "A") return null;
    const h = el.getAttribute("href");
    return h && h !== "#" ? el.href : null;
  }

  // Einfachster Weg für Verwaltungslisten: die bisherigen Zeilenknöpfe bleiben im Markup, nur
  // unsichtbar in einem `<div data-row-actions hidden>` — ihre Klick-Handler bleiben, wie sie sind,
  // und das Menü macht aus jedem Knopf einen Eintrag (Beschriftung = Knopftext, .btn-danger =
  // gefährlich, ein deaktivierter Knopf bleibt deaktiviert und nennt seinen title als Grund).
  function declaredActions(row) {
    const box = row.querySelector("[data-row-actions]");
    if (!box) return [];
    return Array.from(box.querySelectorAll("button, a[href]"))
      .map((el) => ({
        label: el.textContent.trim(),
        danger: el.classList.contains("btn-danger") || el.classList.contains("is-danger"),
        disabled: !!el.disabled,
        hint: el.disabled ? el.title || "" : "",
        ...(el.tagName === "A" ? { href: el.getAttribute("href") } : { run: () => el.click() }),
      }));
  }

  function entriesFor(row) {
    const primary = primaryOf(row);
    const href = realHref(primary);
    const open = [];
    if (primary) open.push({ label: "Öffnen", run: () => primary.click() });
    if (href) {
      open.push({ label: "In neuem Tab öffnen", run: () => window.open(href, "_blank", "noopener") });
      open.push({ label: "Link kopieren", run: () => copyLink(href) });
    }
    const builder = row.dataset.rowMenu ? kinds.get(row.dataset.rowMenu) : null;
    let extra = null;
    if (builder) {
      try {
        extra = builder(row);
      } catch (err) {
        console.error("row-menu:", err);
      }
    }
    const items = [
      ...(Array.isArray(extra) ? extra : (extra && extra.items) || []),
      ...declaredActions(row),
    ].filter((i) => i && (i.href || i.run));
    const groups = [open, items.filter((i) => !i.danger), items.filter((i) => i.danger)].filter((g) => g.length);
    return {
      groups,
      details: extra && !Array.isArray(extra) ? extra.details || "" : "",
      afterRender: extra && !Array.isArray(extra) ? extra.afterRender : null,
    };
  }

  async function copyLink(href) {
    try {
      await navigator.clipboard.writeText(href);
      if (window.stackDialog) window.stackDialog.notice("Link kopiert.");
    } catch {
      if (window.stackDialog) window.stackDialog.warn("Kopieren nicht möglich — der Browser hat den Zugriff auf die Zwischenablage verweigert.");
    }
  }

  let menu = null;
  let state = null; // { row, opener, items }

  function ensureMenu() {
    if (menu) return menu;
    menu = document.createElement("div");
    menu.className = "menu row-menu";
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    document.body.appendChild(menu);
    menu.addEventListener("click", (ev) => {
      const el = ev.target.closest("[data-row-menu-item]");
      if (!el || !state) return;
      const item = state.items[Number(el.dataset.rowMenuItem)];
      const row = state.row;
      close(false);
      // Link-Einträge navigieren selbst (Strg-Klick darauf geht dann auch); nur run() braucht Hilfe.
      if (item && item.run) {
        ev.preventDefault();
        item.run(row);
      }
    });
    menu.addEventListener("keydown", onMenuKey);
    return menu;
  }

  function itemEls() {
    return menu ? Array.from(menu.querySelectorAll("[data-row-menu-item]:not(:disabled)")) : [];
  }

  function render(entry) {
    const items = [];
    const html = entry.groups
      .map((g) =>
        g
          .map((it) => {
            const i = items.push(it) - 1;
            const cls = `menu-item${it.danger ? " is-danger" : ""}`;
            const hint = it.hint ? `<span class="menu-hint">${esc(it.hint)}</span>` : "";
            return it.href && !it.run
              ? `<a class="${cls}" role="menuitem" href="${esc(it.href)}" data-row-menu-item="${i}">${esc(it.label)}${hint}</a>`
              : `<button type="button" class="${cls}" role="menuitem" data-row-menu-item="${i}"${it.disabled ? " disabled aria-disabled=\"true\"" : ""}>${esc(it.label)}${hint}</button>`;
          })
          .join("")
      )
      .join('<div class="menu-sep" role="separator"></div>');
    // Einträge oben, Detailfelder darunter: so stehen Öffnen … Papierkorb immer an derselben Stelle,
    // auch wenn eine Zeile viele Detailfelder hat und das Menü scrollen muss.
    menu.innerHTML = html + (entry.details ? `<div class="row-menu-details">${entry.details}</div>` : "");
    return items;
  }

  // Fest am Fenster (wie shared/more-menu.js): unter/rechts vom Anker, nach oben, wenn unten kein
  // Platz ist; nie über den Fensterrand; passt es nirgends, begrenzt und scrollbar.
  function place(rect, alignRight) {
    const GAP = 4, EDGE = 8;
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const s = menu.style;
    s.maxHeight = "";
    s.overflowY = "";
    s.top = "0px";
    s.left = "0px";
    const w = menu.offsetWidth, h = menu.scrollHeight;
    const below = vh - rect.bottom - GAP - EDGE, above = rect.top - GAP - EDGE;
    const up = h > below && above > below;
    const room = up ? above : below;
    if (h > room) {
      s.maxHeight = `${Math.max(120, room)}px`;
      s.overflowY = "auto";
    }
    const height = Math.min(h, Math.max(120, room));
    s.top = `${up ? rect.top - GAP - height : rect.bottom + GAP}px`;
    let left = alignRight ? rect.right - w : rect.left;
    left = Math.max(EDGE, Math.min(left, vw - w - EDGE));
    s.left = `${left}px`;
  }

  function open(row, { rect, alignRight = false, opener = null, focusFirst = false } = {}) {
    const entry = entriesFor(row);
    if (!entry.groups.length && !entry.details) return false;
    ensureMenu();
    close(false);
    const items = render(entry);
    state = { row, opener, items };
    row.classList.add("is-menu-open");
    if (opener) opener.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    if (entry.afterRender) {
      try {
        entry.afterRender(menu, row);
      } catch (err) {
        console.error("row-menu:", err);
      }
    }
    place(rect || row.getBoundingClientRect(), alignRight);
    if (focusFirst) {
      const first = itemEls()[0];
      if (first) first.focus();
    }
    return true;
  }

  function close(returnFocus) {
    if (!state) return;
    const { row, opener } = state;
    state = null;
    menu.hidden = true;
    menu.innerHTML = "";
    row.classList.remove("is-menu-open");
    if (opener) opener.setAttribute("aria-expanded", "false");
    if (returnFocus) {
      const target = opener && document.contains(opener) ? opener : primaryOf(row) || row;
      if (target && document.contains(target) && typeof target.focus === "function") target.focus();
    }
  }

  function onMenuKey(ev) {
    const els = itemEls();
    const i = els.indexOf(document.activeElement);
    if (ev.key === "Escape") {
      ev.preventDefault();
      close(true);
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!els.length) return;
      const next = ev.key === "ArrowDown" ? (i + 1) % els.length : (i - 1 + els.length) % els.length;
      els[next].focus();
    } else if (ev.key === "Home" || ev.key === "End") {
      ev.preventDefault();
      if (els.length) els[ev.key === "Home" ? 0 : els.length - 1].focus();
    } else if (ev.key === "Tab") {
      close(false);
    }
  }

  function isEditable(el) {
    return !!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");
  }
  function hasSelectionIn(row) {
    const sel = window.getSelection && window.getSelection();
    return !!(sel && !sel.isCollapsed && sel.rangeCount && row.contains(sel.getRangeAt(0).commonAncestorContainer));
  }

  document.addEventListener("contextmenu", (ev) => {
    if (menu && menu.contains(ev.target)) {
      ev.preventDefault();
      return;
    }
    const row = ev.target.closest(ROW_SEL);
    if (!row || ev.shiftKey || isEditable(ev.target) || hasSelectionIn(row)) return;
    // Ein anderer Link in der Zeile (Kunde, Monitor …) behält das Browsermenü für genau diesen Link.
    const link = ev.target.closest("a[href]");
    if (link && link !== row && !link.classList.contains("row-link")) return;
    // Taste (Kontextmenü, Umschalt+F10) meldet button 0 und oft keine Mausposition.
    const keyboard = ev.button !== 2;
    const rect = keyboard
      ? ev.target.getBoundingClientRect()
      : { left: ev.clientX, right: ev.clientX, top: ev.clientY, bottom: ev.clientY };
    if (open(row, { rect, focusFirst: keyboard })) ev.preventDefault();
  });

  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-row-menu-btn]");
    if (btn) {
      ev.preventDefault();
      ev.stopPropagation();
      const row = btn.closest(ROW_SEL);
      if (!row) return;
      if (state && state.opener === btn) return close(false);
      open(row, { rect: btn.getBoundingClientRect(), alignRight: true, opener: btn, focusFirst: ev.detail === 0 });
      return;
    }
    if (state && !menu.contains(ev.target)) close(false);
  }, true);

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state) close(true);
  });
  // Ein am Mauszeiger geöffnetes Menü hätte nach dem Scrollen keinen Bezug mehr — schließen.
  window.addEventListener("scroll", (ev) => {
    if (state && !(ev.target instanceof Node && menu.contains(ev.target))) close(false);
  }, true);
  window.addEventListener("resize", () => close(false));
  window.addEventListener("hashchange", () => close(false));
  window.addEventListener("blur", () => close(false));

  function buttonHtml(label) {
    return `<button type="button" class="btn-icon row-menu-btn" data-row-menu-btn aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label || "Aktionen")}" title="Aktionen">${icon("more", 16)}</button>`;
  }

  window.stackRowMenu = Object.freeze({
    define: (kind, builder) => kinds.set(kind, builder),
    open,
    close: () => close(false),
    isOpen: () => !!state,
    // Esc: Menü schließen, Fokus zurück; true, wenn eins offen war (shared/dialog.js fragt das vor dem Dialog ab).
    escape: () => { if (!state) return false; close(true); return true; },
    buttonHtml,
  });
})();
