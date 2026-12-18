// Gemeinsamer Hell/Dunkel-Schalter.
//
// Standard ist hell, umgeschaltet wird ausschließlich von Hand, und die Wahl
// liegt in einem Cookie auf der Basisdomain (.emha.app bzw. beim Kunden dessen
// Domain) — damit sie über jede Unterdomäne hinweg gilt (Startseite, know, doku,
// auth). localStorage allein kann das nicht: es ist pro Herkunft getrennt, und
// jede Unterdomäne ist eine eigene.
//
// WICHTIG — diese Datei gehört in den <head> und NICHT ans Ende des <body>:
//
//   <script src="/shared/theme.js"></script>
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
//   <button id="theme-toggle" class="icon-btn" aria-label="Dunkles Design umschalten"></button>   (theme.js setzt Name und aria-pressed selbst)
(function () {
  const COOKIE_NAME = "emha_theme";
  // Sonne/Mond aus dem gemeinsamen Satz shared/icons.js (SY-09). theme.js steht im Kopf vor dialog.js; auf
  // Seiten ohne dialog.js (öffentliche Statusseite, Formulare) holt es den Satz selbst nach.
  const glyph = () => (window.stackIcon ? window.stackIcon(current === "dark" ? "sun" : "moon", 18) : "");
  function withIcons(cb) {
    if (window.stackIcon) return cb();
    let s = document.querySelector("script[data-stack-icons]");
    if (!s) {
      s = document.createElement("script");
      s.src = "/shared/icons.js";
      s.setAttribute("data-stack-icons", "");
      document.head.appendChild(s);
    }
    s.addEventListener("load", cb, { once: true });
  }

  function getCookie(name) {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : null;
  }

  // Die Basisdomain, auf der das Cookie gilt: aus der Umgebung (brand.js, falls davor geladen),
  // sonst der eigene Hostname ohne sein erstes Label (know.kunde.de → kunde.de). Das Dashboard
  // liegt auf dem Apex selbst und sagt das per <html data-apex>. Keine feste Domain mehr —
  // dieselbe Datei läuft auf emha.app, staging.emha.app und bei Kunden auf deren Domain.
  function cookieDomain() {
    const env = window.stackBrand && window.stackBrand.domain;
    if (env && String(env).trim()) return String(env).trim();
    const host = location.hostname;
    if (document.documentElement.hasAttribute("data-apex")) return host;
    const labels = host.split(".");
    return labels.length > 1 ? labels.slice(1).join(".") : "";
  }

  function setCookie(name, value) {
    // Der führende Punkt macht das Cookie von jeder Unterdomäne les- und schreibbar, nicht nur
    // von der, die es gesetzt hat. Ohne Punkt im Host (localhost) gibt es kein domain-Attribut.
    const base = cookieDomain();
    const domain = base.includes(".") ? `; domain=.${base}` : "";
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
    // Nur "dark" oder "light": das Cookie gilt für die ganze Basisdomain und kann damit auch von
    // einer Kundenseite unter sites.<domain> gesetzt werden. Ein kaputter Wert (z. B. "%") ließ
    // decodeURIComponent werfen und theme.js im <head> abbrechen; ein beliebiger Wert wanderte
    // unverändert zurück ins Cookie.
    let cookie = null;
    try {
      cookie = getCookie(COOKIE_NAME);
    } catch {
      cookie = null;
    }
    const stored = cookie || ls;
    return stored === "dark" ? "dark" : stored === "light" ? "light" : null;
  }

  // Endkunden-Seiten (WZ-14, Welle 5): <html data-theme-auto> — ohne gespeicherte Wahl folgt das Thema der Systemeinstellung
  // (prefers-color-scheme), auch wenn sie sich später ändert. Eine Wahl (Cookie, oder ein Klick auf den Schalter) gilt
  // dann dauerhaft; die Systemvorgabe selbst wird NIE als Wahl ins Cookie geschrieben. Alle anderen Seiten bleiben hell,
  // bis jemand von Hand umschaltet.
  const auto = document.documentElement.hasAttribute("data-theme-auto");
  const systemDark = () => {
    try {
      return !!(typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);
    } catch {
      return false;
    }
  };

  function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === "dark") root.dataset.theme = "dark";
    else delete root.dataset.theme;
  }

  // Sofort, noch während der <head> geparst wird. Ab hier steht das Thema fest,
  // bevor der Browser das erste Pixel zeichnen kann.
  const storedTheme = readStoredTheme();
  let followsSystem = auto && storedTheme === null;
  let current = storedTheme || (followsSystem && systemDark() ? "dark" : "light");
  applyTheme(current);
  if (!followsSystem) setCookie(COOKIE_NAME, current);

  // Tabellendichte (Design-Runde 2, 2026-09-28): dieselbe Mechanik wie das Thema — Cookie auf der
  // Basisdomain, Attribut am <html> noch im <head>, damit eine kompakte Liste nicht erst luftig
  // gezeichnet wird und dann springt. Gestaltung: tokens.css (html[data-density="compact"]),
  // Schalter: Kontomenü „Kompakte Tabellen" (account-menu.js).
  const DENSITY_COOKIE = "stack_density";
  function readDensity() {
    try {
      return getCookie(DENSITY_COOKIE) === "compact" ? "compact" : "comfortable";
    } catch {
      return "comfortable";
    }
  }
  function applyDensity(density) {
    const root = document.documentElement;
    if (density === "compact") root.dataset.density = "compact";
    else delete root.dataset.density;
  }
  applyDensity(readDensity());
  window.stackDensity = {
    get: readDensity,
    set(density) {
      const value = density === "compact" ? "compact" : "comfortable";
      setCookie(DENSITY_COOKIE, value);
      applyDensity(value);
      document.dispatchEvent(new CustomEvent("stack:density", { detail: { density: value } }));
    },
  };

  // Schnittstelle fürs Kontomenü (RA-14, Welle 5): der Hell/Dunkel-Schalter steht in jeder App mit Konto-
  // menü dort (account-menu.js, „Dunkles Design“), nicht mehr als eigener Knopf in der Kopfleiste. Der Knopf
  // #theme-toggle bleibt nur auf Seiten ohne Kontomenü (öffentliche Status-, Formular- und Portalseiten).
  // Alles Setzen läuft über diese eine Stelle; wer den Zustand zeigt, hört auf „stack:theme“.
  function setTheme(next) {
    const value = next === "dark" ? "dark" : "light";
    if (value === current) return current;
    current = value;
    followsSystem = false; // ab jetzt eine echte Wahl
    setCookie(COOKIE_NAME, current);
    applyTheme(current);
    document.dispatchEvent(new CustomEvent("stack:theme", { detail: { theme: current } }));
    return current;
  }
  window.stackTheme = {
    get: () => current,
    set: setTheme,
    toggle: () => setTheme(current === "dark" ? "light" : "dark"),
  };
  // Folgt die Seite dem System, folgt sie auch dessen Wechsel (Abend, Einstellung) — bis jemand selbst wählt.
  if (followsSystem && typeof matchMedia === "function") {
    try {
      const mq = matchMedia("(prefers-color-scheme: dark)");
      const onSystem = () => {
        if (!followsSystem) return;
        const next = mq.matches ? "dark" : "light";
        if (next === current) return;
        current = next;
        applyTheme(current);
        document.dispatchEvent(new CustomEvent("stack:theme", { detail: { theme: current } }));
      };
      if (typeof mq.addEventListener === "function") mq.addEventListener("change", onSystem);
      else if (typeof mq.addListener === "function") mq.addListener(onSystem);
    } catch {
      // Ohne matchMedia bleibt es beim Stand beim Laden.
    }
  }

  // Vorschau „kabelblaue Kopfleiste“ (ID-R3, Welle 5): KEINE Vorgabe. ?chrome=cable an der Adresse legt das Cookie
  // stack_chrome an (?chrome=off löscht es), <html data-chrome="cable"> schaltet die Gestaltung in app-shell.css
  // frei. Ohne Cookie bleibt alles wie es ist. Nur so wird die Richtung angesehen, bevor entschieden wird.
  const CHROME_COOKIE = "stack_chrome";
  function applyChrome(value) {
    const root = document.documentElement;
    if (value === "cable") root.dataset.chrome = "cable";
    else delete root.dataset.chrome;
  }
  function readChrome() {
    try {
      const q = /[?&]chrome=(cable|off)(?:&|$)/.exec(location.search || "");
      if (q) {
        if (q[1] === "cable") setCookie(CHROME_COOKIE, "cable");
        else document.cookie = `${CHROME_COOKIE}=; path=/; max-age=0; samesite=lax${cookieDomain().includes(".") ? "; domain=." + cookieDomain() : ""}`;
        return q[1] === "cable" ? "cable" : "";
      }
      return getCookie(CHROME_COOKIE) === "cable" ? "cable" : "";
    } catch {
      return "";
    }
  }
  applyChrome(readChrome());

  function wireButton() {
    const btn = document.getElementById("theme-toggle");
    if (!btn) return;
    // Nur ersetzen, wenn ein Zeichen da ist: vor dem Nachladen von icons.js (oder wenn es nie ankommt)
    // bleibt das statische SVG im Knopf stehen, statt dass der Knopf leer wird. Kommt der Satz später,
    // zeichnet der load-Rückruf das Zeichen zum dann aktuellen Thema.
    const paint = () => {
      const g = glyph();
      if (g) btn.innerHTML = g;
    };
    withIcons(paint);
    // Fester deutscher Name, der Zustand steht in aria-pressed („Dunkles Design umschalten, gedrückt“). Das Markup der Apps trägt
    // denselben Namen (seit dem Nachzug Welle 4 überall); gesetzt wird er hier trotzdem, damit eine Seite ohne ihn nicht stumm bleibt.
    btn.setAttribute("aria-label", "Dunkles Design umschalten");
    btn.setAttribute("aria-pressed", current === "dark" ? "true" : "false");
    const sync = () => {
      paint();
      btn.setAttribute("aria-pressed", current === "dark" ? "true" : "false");
    };
    btn.addEventListener("click", () => {
      window.stackTheme.toggle();
      sync();
    });
    // Das Thema kann auch von anderer Stelle wechseln (Kontomenü): Zeichen und Zustand folgen.
    document.addEventListener("stack:theme", sync);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wireButton);
  } else {
    wireButton();
  }
})();
