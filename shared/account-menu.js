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
// Selbst eingehängt (kein Markup nötig): „Handbuch" und die Schalter „Dunkles Design" und „Kompakte Tabellen".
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

    // Schalter im Kontomenü (Zustand bleibt sichtbar, der Klick schließt das Menü nicht): vor „Handbuch“ bzw.
    // „Abmelden“, in der Reihenfolge, in der sie hier angelegt werden.
    function addSwitch(cls, label, checked, onChange) {
      if (accountDropdown.querySelector("." + cls)) return null;
      const line = document.createElement("label");
      line.className = "switch-line account-switch " + cls;
      const box = document.createElement("input");
      box.type = "checkbox";
      box.setAttribute("role", "switch");
      box.checked = checked;
      box.addEventListener("change", () => onChange(box.checked));
      line.append(box, document.createTextNode(label));
      line.addEventListener("click", (ev) => ev.stopPropagation());
      const before = accountDropdown.querySelector('[data-link="help"]') || accountDropdown.querySelector('[data-link="logout"]');
      if (before) before.before(line);
      else accountDropdown.append(line);
      return box;
    }

    // „Dunkles Design“ (RA-14, Welle 5): der Hell/Dunkel-Schalter wohnt hier statt als eigener Knopf in der
    // Kopfleiste. Wert und Cookie verwaltet theme.js (window.stackTheme); wechselt das Thema von anderer Stelle,
    // folgt der Schalter („stack:theme“). Ein noch vorhandener Kopfleisten-Knopf wird entfernt — es gibt genau
    // einen Ort.
    const themeApi = window.stackTheme;
    if (themeApi) {
      const old = document.getElementById("theme-toggle");
      if (old) old.remove();
      const box = addSwitch("account-theme", "Dunkles Design", themeApi.get() === "dark", (on) => themeApi.set(on ? "dark" : "light"));
      if (box) {
        box.id = "theme-switch";
        document.addEventListener("stack:theme", () => {
          box.checked = themeApi.get() === "dark";
        });
      }
    }

    // „Kompakte Tabellen" (Design-Runde 2): ein Schalter für die Dichte aller Tabellen in allen
    // Apps. Wert und Cookie verwaltet theme.js (window.stackDensity) — der Schalter erscheint nur,
    // wenn es geladen ist.
    const density = window.stackDensity;
    if (density) addSwitch("account-density", "Kompakte Tabellen", density.get() === "compact", (on) => density.set(on ? "compact" : "comfortable"));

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
      // cache "no-store": die Antwort trägt das Kennzeichen der Kundenkreis-Sperre im Kopf. Aus dem
      // HTTP-Cache käme nach einem 304 der ALTE Kopf zurück (der Server schickt im 304 keinen mehr), und
      // ein inzwischen entsperrtes Konto sähe weiter die Sperrseite.
      fetch("/api/me", { cache: "no-store" })
        .then((r) => {
          // Kundenkreis: Diese App ist für das Konto gesperrt (stack-core, scopeLock kennzeichnet seine
          // Antworten: "1" = Konto auf Kunden beschränkt, sonst = Rechte gerade nicht prüfbar). Die
          // Sperrseite baut app-shell.js; hier wird nur gemeldet, weil /api/me ohnehin abgefragt wird.
          // Der 403 nennt Name und Adresse, das Menü zeigt sie wie sonst.
          const lock = r.headers && r.headers.get("X-Scope-Locked");
          if (lock) {
            document.documentElement.setAttribute("data-scope-locked", lock === "1" ? "" : "unknown");
            document.dispatchEvent(new CustomEvent("stack:scope-locked"));
          }
          return r.json();
        })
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
