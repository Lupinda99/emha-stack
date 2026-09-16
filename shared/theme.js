// Shared dark-mode toggle: default light, manual toggle only, persisted in a cookie scoped to
// .emha.app so the preference carries across every subdomain (dashboard, know, doku, auth) —
// localStorage alone can't do that, it's scoped per-origin and each subdomain is a separate one.
// Usage: <button id="theme-toggle" class="icon-btn" aria-label="Dark Mode umschalten"></button>
//        <script src="https://auth.emha.app/shared/theme.js"></script>
(function () {
  const COOKIE_NAME = "emha_theme";
  const SUN_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>';
  const MOON_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';

  function getCookie(name) {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function setCookie(name, value) {
    // A leading dot makes the cookie readable/writable from every *.emha.app subdomain, not just
    // the one that set it. Falls back to a host-only cookie if we're ever served from elsewhere.
    const domain = location.hostname.endsWith("emha.app") ? "; domain=.emha.app" : "";
    document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax${domain}`;
  }

  function init() {
    const root = document.documentElement;
    const btn = document.getElementById("theme-toggle");
    if (!btn) return;

    function applyTheme(theme) {
      if (theme === "dark") {
        root.dataset.theme = "dark";
        btn.innerHTML = SUN_ICON;
      } else {
        delete root.dataset.theme;
        btn.innerHTML = MOON_ICON;
      }
    }

    // One-time migration: a per-surface choice already sitting in this origin's localStorage
    // (from before this was cross-domain) still wins the first time, then moves to the cookie.
    let current = getCookie(COOKIE_NAME) || localStorage.getItem("theme") || "light";
    setCookie(COOKIE_NAME, current);
    applyTheme(current);

    btn.addEventListener("click", () => {
      current = current === "dark" ? "light" : "dark";
      setCookie(COOKIE_NAME, current);
      applyTheme(current);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
