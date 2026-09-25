// Shared account menu (avatar button + dropdown: name, email, password change, admin link, logout).
// Expects this HTML structure to already be on the page:
//   <div class="account-menu">
//     <button class="icon-btn account-btn" id="account-btn" aria-label="Konto">?</button>
//     <div class="account-dropdown hidden" id="account-dropdown">
//       <div class="account-info">
//         <div class="account-name" id="account-name"></div>
//         <div class="account-email" id="account-email"></div>
//       </div>
//       <hr>
//       <a class="account-item" href="#" data-link="profile">Profil bearbeiten</a>
//       <a class="account-item" href="#" data-link="password">Passwort ändern</a>
//       <a class="account-item hidden" id="admin-link" href="#" data-link="admin" target="_blank" rel="noopener">Admin-Panel</a>
//       <a class="account-item" href="#" data-link="logout">Abmelden</a>
//     </div>
//   </div>
//
// The hrefs are resolved at runtime by shared/links.js from the stack's base domain (data-link),
// so no hostname lives in any app's markup. User info source: the hidden #user-data element
// (injected server-side via Caddy templates), otherwise /api/me from the current origin's backend.
(function () {
  function init() {
    const accountBtn = document.getElementById("account-btn");
    const accountDropdown = document.getElementById("account-dropdown");
    if (!accountBtn || !accountDropdown) return;

    const accountName = document.getElementById("account-name");
    const accountEmail = document.getElementById("account-email");
    const adminLink = document.getElementById("admin-link");

    // "Handbuch" steht in jedem Kontomenü, ohne dass jede App ihr Markup ändern muss: vor
    // "Abmelden" einhängen, falls die Seite den Eintrag nicht schon selbst hat. links.js hat
    // data-link hier schon aufgelöst (läuft vorher), deshalb die Adresse direkt setzen.
    const helpHref = window.stack && window.stack.links && window.stack.links.help;
    if (helpHref && !accountDropdown.querySelector('[data-link="help"]')) {
      const help = document.createElement("a");
      help.className = "account-item";
      help.dataset.link = "help";
      help.href = helpHref;
      help.textContent = "Handbuch";
      const logout = accountDropdown.querySelector('[data-link="logout"]');
      if (logout) logout.before(help);
      else accountDropdown.append(help);
    }

    function render(data) {
      const displayName = (data.name && data.name.trim()) || data.email || "Unbekannt";
      accountBtn.textContent = displayName.slice(0, 1).toUpperCase();
      if (accountName) accountName.textContent = displayName;
      if (accountEmail) accountEmail.textContent = data.email || "";
      if (data.isAdmin && adminLink) adminLink.classList.remove("hidden");
    }

    // Apps without a backend (dashboard, pass) hand the identity over in data-attributes on a
    // hidden element, filled server-side by Caddy's `templates` directive and HTML-escaped there.
    // Attributes rather than an inline <script> on purpose: a display name is user-controlled
    // data, and inside a script it would only need a `"` or a `</script>` to become executable
    // code. It also keeps those pages free of inline script, which is what lets the CSP stay
    // strict (no 'unsafe-inline' in script-src).
    const userData = document.getElementById("user-data");
    if (userData) {
      render({
        name: userData.dataset.name || "",
        email: userData.dataset.email || "",
        isAdmin: (userData.dataset.groups || "").split("|").includes("admins"),
      });
    } else {
      fetch("/api/me")
        .then((r) => r.json())
        .then(render)
        .catch(() => {});
    }

    accountBtn.setAttribute("aria-haspopup", "true");
    accountBtn.setAttribute("aria-expanded", "false");

    function openMenu() {
      accountDropdown.classList.remove("hidden");
      accountBtn.setAttribute("aria-expanded", "true");
    }
    function closeMenu() {
      accountDropdown.classList.add("hidden");
      accountBtn.setAttribute("aria-expanded", "false");
    }

    accountBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (accountDropdown.classList.contains("hidden")) openMenu();
      else closeMenu();
    });
    document.addEventListener("click", closeMenu);
    // Attached to the whole menu (not just the dropdown) so Escape works whether focus is still
    // on the trigger button or has moved into the dropdown's links.
    const menuRoot = accountBtn.closest(".account-menu") || accountDropdown;
    menuRoot.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !accountDropdown.classList.contains("hidden")) {
        ev.preventDefault();
        closeMenu();
        accountBtn.focus();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
