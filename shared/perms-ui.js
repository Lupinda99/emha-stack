// Rechte in der Oberfläche (Rechte-Katalog 2026-09-26). Der Server prüft jede Aktion selbst
// (lib/stack-perms.js in der App); dieses Skript sorgt nur dafür, dass niemand auf Knöpfe drückt,
// die ohnehin abgelehnt würden. Regeln: docs/ui-playbook.md, Abschnitt „Rechte in der Oberfläche".
//
// Verwendung (nach /shared/dialog.js laden, vor app-shell.js):
//   <button data-perm="status.monitore">Monitor anlegen</button>
//   <a data-perm="know.exportieren" href="/api/export.csv">Exportieren</a>
//   <button data-perm="share.loeschen share.fremde-verwalten">…</button>   (alle nötig)
//   stackPerms.init(me)            // me = Antwort von /api/me: { isAdmin, permissions, permsLocked }
//   if (stackPerms.can("go.einstellungen")) …
//
// Ohne Recht wird ein Knopf/Feld DEAKTIVIERT und bekommt den Grund als Hinweis (title + für
// Screenreader aria-description); Links und Elemente mit data-perm-mode="hide" werden
// ausgeblendet. Auch später gerenderte Elemente werden erfasst (MutationObserver). Ist die
// Rechteverwaltung nicht erreichbar (permsLocked), steht unter dem Seitenkopf ein Hinweis.
(function () {
  "use strict";
  const state = { me: null, observer: null };

  function can(key) {
    const me = state.me;
    if (!me) return false;
    return !!me.isAdmin || (Array.isArray(me.permissions) && me.permissions.includes(key));
  }

  function hint() {
    return state.me && state.me.permsLocked
      ? "Die Rechteverwaltung ist gerade nicht erreichbar — vorübergehend gesperrt."
      : "Dafür fehlt dir das Recht (Einstellungen → Rollen).";
  }

  function handle(el) {
    const keys = String(el.getAttribute("data-perm") || "").split(/\s+/).filter(Boolean);
    if (keys.length === 0 || keys.every(can)) return;
    if (el.tagName === "A" || el.getAttribute("data-perm-mode") === "hide") {
      el.hidden = true;
      return;
    }
    el.disabled = true;
    el.setAttribute("aria-disabled", "true");
    el.setAttribute("title", hint());
    el.setAttribute("aria-description", hint());
  }

  function apply(root) {
    if (!state.me || !root || root.nodeType !== 1) return;
    if (root.hasAttribute("data-perm")) handle(root);
    root.querySelectorAll("[data-perm]").forEach(handle);
  }

  function lockedNotice() {
    if (!state.me || !state.me.permsLocked || document.getElementById("perms-locked-notice")) return;
    const header = document.querySelector(".view-header");
    if (!header) return;
    const p = document.createElement("p");
    p.id = "perms-locked-notice";
    p.className = "callout callout-warn";
    p.setAttribute("role", "status");
    p.textContent = "! Die Rechteverwaltung ist gerade nicht erreichbar. Ändern ist vorübergehend gesperrt, bitte später neu laden.";
    header.after(p);
  }

  function init(me) {
    state.me = me || {};
    apply(document.body);
    lockedNotice();
    if (!state.observer && typeof MutationObserver === "function") {
      state.observer = new MutationObserver((mutations) => {
        for (const m of mutations) m.addedNodes.forEach(apply);
      });
      state.observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.stackPerms = { init, can, hint };
})();
