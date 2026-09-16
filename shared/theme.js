// Gemeinsamer Hell/Dunkel-Schalter.
//
// Standard ist hell, umgeschaltet wird ausschließlich von Hand, und die Wahl
// liegt in einem Cookie auf .emha.app — damit sie über jede Unterdomäne hinweg
// gilt (Startseite, know, doku, auth). localStorage allein kann das nicht: es
// ist pro Herkunft getrennt, und jede Unterdomäne ist eine eigene.
//
// WICHTIG — diese Datei gehört in den <head> und NICHT ans Ende des <body>:
//
//   <script src="https://auth.emha.app/shared/theme.js"></script>
//
// Vorher stand sie unten und hat das Thema erst beim DOMContentLoaded gesetzt.
// Folge: wer dunkel eingestellt hat, bekam bei JEDEM Seitenaufruf für ein paar
// hundert Millisekunden die helle Fassung zu sehen und dann einen Umschlag ins
// Dunkle — nachts im Serverraum ein Schlag ins Gesicht. Die übliche Abhilfe ist
// ein kurzes Inline-Skript im <head>; das geht hier nicht, weil die CSP auf
// allen Unterdomänen scharf ist und kein 'unsafe-inline' in script-src erlaubt.
// Die Datei im <head> ohne defer erledigt dasselbe: sie läuft, bevor der Körper
// überhaupt gebaut wird, also bevor irgendetwas gezeichnet werden kann.
//
// Das Ausrichten des Knopfes bleibt beim DOMContentLoaded, denn den gibt es zu
// diesem Zeitpunkt naturgemäß noch nicht.
//
// Markup unverändert:
//   <button id="theme-toggle" class="icon-btn" aria-label="Dark Mode umschalten"></button>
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
    // Der führende Punkt macht das Cookie von jeder *.emha.app-Unterdomäne les-
    // und schreibbar, nicht nur von der, die es gesetzt hat.
    const domain = location.hostname.endsWith("emha.app") ? "; domain=.emha.app" : "";
    document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax${domain}`;
  }

  function readStoredTheme() {
    // Einmalige Übernahme: eine ältere, pro Herkunft gespeicherte Wahl aus der
    // Zeit vor dem übergreifenden Cookie gewinnt beim ersten Mal noch und wandert
    // dann ins Cookie.
    let ls = null;
    try {
      ls = localStorage.getItem("theme");
    } catch {
      // Privater Modus oder blockierte Website-Daten — dann eben nur das Cookie.
    }
    return getCookie(COOKIE_NAME) || ls || "light";
  }

  function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === "dark") root.dataset.theme = "dark";
    else delete root.dataset.theme;
  }

  // Sofort, noch während der <head> geparst wird. Ab hier steht das Thema fest,
  // bevor der Browser das erste Pixel zeichnen kann.
  let current = readStoredTheme();
  applyTheme(current);
  setCookie(COOKIE_NAME, current);

  function wireButton() {
    const btn = document.getElementById("theme-toggle");
    if (!btn) return;
    btn.innerHTML = current === "dark" ? SUN_ICON : MOON_ICON;
    btn.setAttribute("aria-pressed", current === "dark" ? "true" : "false");
    btn.addEventListener("click", () => {
      current = current === "dark" ? "light" : "dark";
      setCookie(COOKIE_NAME, current);
      applyTheme(current);
      btn.innerHTML = current === "dark" ? SUN_ICON : MOON_ICON;
      btn.setAttribute("aria-pressed", current === "dark" ? "true" : "false");
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wireButton);
  } else {
    wireButton();
  }
})();
