// Einklappbare Karten für alle Apps (Nutzerwunsch 2026-09-23: „alles aus- und einklappen können
// ist mir global wichtig"). Vorher lebte das nur in der tickets-Akte; jetzt ist es ein Baustein.
//
// Markup: <section class="card" data-fold="schlüssel" [data-fold-default="closed"]>
//           <div class="card-head"><h2>Titel</h2> … </div>   (oder direkt <h2> als erstes Kind)
//           … Inhalt …
//         </section>
// Aufruf nach jedem Rendern:  window.stackFold.wire(scopeEl, { storageKey: "<app>.folds" })
// Der Kopf bleibt stehen, der Rest wandert in einen Körper, den ein Knopf mit aria-expanded zeigt
// oder verbirgt. Der Zustand gilt je Browser (localStorage = Komfort pro Betrachter, darf fehlen).
// Mehrfaches Aufrufen auf demselben Bereich ist harmlos: schon verdrahtete Karten werden übersprungen.
(function () {
  // Zeichen aus dem gemeinsamen Satz shared/icons.js (SY-09/ID-08), erst beim Zeichnen geholt.
  const icon = (name, size) => {
    const set = (typeof window !== "undefined" && window.stackIcon) || (typeof require === "function" ? require("./icons.js") : null);
    return set ? set(name, size) : "";
  };

  function defaultKey() {
    const app = document.documentElement.getAttribute("data-app") || "app";
    return app + ".folds";
  }
  function readPrefs(storageKey) {
    try { return JSON.parse(localStorage.getItem(storageKey) || "{}") || {}; } catch (e) { return {}; }
  }
  function isOpen(storageKey, key, fallback) {
    const prefs = readPrefs(storageKey);
    return Object.prototype.hasOwnProperty.call(prefs, key) ? !!prefs[key] : fallback;
  }
  function save(storageKey, key, open) {
    const prefs = readPrefs(storageKey);
    prefs[key] = open;
    try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch (e) { /* nur diese Sitzung */ }
  }

  function wire(scope, opts) {
    const root = scope || document;
    const storageKey = (opts && opts.storageKey) || defaultKey();
    root.querySelectorAll("section[data-fold]").forEach((section) => {
      if (section.dataset.foldWired === "1") return;
      const key = section.dataset.fold;
      let head = section.querySelector(":scope > .card-head");
      if (!head) {
        const h = section.querySelector(":scope > h2, :scope > h3");
        if (!h) return;
        head = document.createElement("div");
        head.className = "card-head";
        h.replaceWith(head);
        head.appendChild(h);
      }
      section.dataset.foldWired = "1";
      head.classList.add("fold-head");
      const body = document.createElement("div");
      body.className = "fold-card-body";
      body.id = "fold-body-" + key;
      while (head.nextSibling) body.appendChild(head.nextSibling);
      section.appendChild(body);
      const heading = head.querySelector("h2, h3") || head;
      const title = heading.textContent.trim().replace(/\s*\(\d+\)$/, "");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "icon-btn fold-toggle no-print";
      btn.setAttribute("aria-controls", body.id);
      btn.setAttribute("aria-label", title + " ein- oder ausklappen");
      btn.innerHTML = icon("chevron-down", 16);
      head.appendChild(btn);
      const apply = (open) => {
        body.hidden = !open;
        btn.setAttribute("aria-expanded", String(open));
        section.classList.toggle("is-folded", !open);
      };
      apply(isOpen(storageKey, key, section.dataset.foldDefault !== "closed"));
      const toggle = () => {
        const open = body.hidden;
        apply(open);
        save(storageKey, key, open);
      };
      btn.addEventListener("click", toggle);
      // Die Überschrift selbst klappt ebenfalls — die größere Fläche trifft man leichter.
      // Knöpfe und Links im Kopf behalten ihre eigene Wirkung.
      if (heading !== head) {
        heading.classList.add("fold-title");
        heading.addEventListener("click", toggle);
      }
    });
  }

  function open(key, scope) {
    const section = (scope || document).querySelector('section[data-fold="' + key + '"]');
    const btn = section && section.querySelector(":scope > .fold-head > .fold-toggle");
    if (btn && btn.getAttribute("aria-expanded") === "false") btn.click();
  }

  window.stackFold = { wire: wire, open: open, isOpen: isOpen, save: save };
})();
