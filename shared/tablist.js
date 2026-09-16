// Generic WAI-ARIA tablist keyboard behavior (arrow keys, Home/End, roving tabindex) for any
// `[role="tablist"]` container whose children are `[role="tab"]` buttons — used wherever a
// row of buttons immediately switches which panel/form is shown (lookup's Diagnoseart, pass's
// Zufälliges-Passwort/Passphrase, speak's ElevenLabs/Piper, labels' Labelart). Each app still
// builds its own tab markup (role="tab", aria-selected, id, aria-controls — data-driven per app);
// this only adds the shared keyboard/focus behavior on top, so it can be re-run after every
// re-render without needing to know anything about what a given tab actually does.
//
// Usage: <script src="https://auth.emha.app/shared/tablist.js"></script>, then after rendering a
// `[role="tablist"]` element with its `[role="tab"]` children already carrying the right
// aria-selected state and a STABLE, deterministic `id` (e.g. `tab-${mode}`, same id scheme every
// render):
//   wireTablist(tablistEl, (tab) => {
//     mode = tab.dataset.mode;
//     render();                              // every caller here fully rebuilds its view's HTML
//     document.getElementById(tab.id)?.focus(); // so re-focus the new element by that same id
//   });
// This module deliberately does NOT call .focus() itself: every app using this switches tabs by
// wholesale re-rendering (`view.innerHTML = ...`), which destroys the very element a `.focus()`
// call here would have just focused — the focus would silently fall back to <body> a moment later.
// Re-focusing by id, after the caller's own render, is the caller's job because only it knows when
// its rebuild is actually finished.
(function () {
  window.wireTablist = function wireTablist(container, onActivate) {
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    tabs.forEach((tab, i) => {
      // Roving tabindex: only the selected tab is a normal Tab stop; arrow keys move among the
      // rest without adding every tab to the page's Tab order (the APG "tablist" pattern).
      tab.tabIndex = tab.getAttribute("aria-selected") === "true" ? 0 : -1;
      tab.addEventListener("click", () => onActivate(tab));
      tab.addEventListener("keydown", (ev) => {
        let target = null;
        if (ev.key === "ArrowRight" || ev.key === "ArrowDown") target = tabs[(i + 1) % tabs.length];
        else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") target = tabs[(i - 1 + tabs.length) % tabs.length];
        else if (ev.key === "Home") target = tabs[0];
        else if (ev.key === "End") target = tabs[tabs.length - 1];
        if (target) {
          ev.preventDefault();
          onActivate(target);
        }
      });
    });
  };
})();
