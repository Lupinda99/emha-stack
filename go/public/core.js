// Loaded FIRST: defines window.go (state + helpers) so every charts/widgets/view module can read it
// at its own load time. The router bootstrap lives in app.js, loaded LAST once the render* functions
// have all been assigned.
(function () {
  function escapeHtml(str) {
    const d = document.createElement("div");
    d.textContent = str ?? "";
    return d.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  }
  function fmtNum(n) {
    return (n ?? 0).toLocaleString("de-DE");
  }
  // Ort und Technik eines Treffers für die Live-Einträge: „DE · Berlin · Windows Chrome[ · Outlook]“. Leere Teile fallen
  // weg, statt ein hängendes „·“ zu hinterlassen (Schlussreview W3).
  function hitPlace(h, withClient) {
    const tech = [h.os, h.browser].filter(Boolean).join(" ");
    return [h.country || "—", h.city, tech, withClient ? h.email_client : ""].filter(Boolean).join(" · ");
  }
  function formatDate(iso) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  // Meldet einen Text über die eine Live-Region in index.html (#live-region, aria-live="polite").
  // Erst leeren, dann verzögert setzen: dieselbe Meldung zweimal hintereinander würde sonst kein
  // zweites Mal vorgelesen.
  function announce(text) {
    const region = document.getElementById("live-region");
    if (!region) return;
    region.textContent = "";
    setTimeout(() => (region.textContent = text), 50);
  }
  async function api(method, path, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (err) {
      const message = friendlyFetchError(err);
      announce(message);
      throw new Error(message);
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    if (!res.ok) {
      // Jede Ansicht zeigt e.message in ihrer Karte; hier einmal zentral für Screenreader ansagen (TX-03).
      const error = friendlyFetchError.httpError(res, json);
      announce(error.message);
      throw error;
    }
    return json;
  }
  // Kopf jeder Ansicht (docs/ui-playbook.md, Abschnitt 1): H1, höchstens zwei Knöpfe, genau EIN
  // Mehr-Menü, darunter höchstens fünf Reiter für Tägliches. Pixel, Bilder, Dateien, Websites und
  // die Einstellungen stehen im Mehr-Menü (vorher zehn Reiter in einer Leiste über jeder Seite).
  //
  // "Kampagnen" (Gruppierung ueber alle Traeger) stand bis Design-Runde 2 selbst als Reiter in
  // dieser Leiste -- direkt unter der H1, die auf jedem Hauptreiter den App-Namen "Kampagnen"
  // zeigt (siehe pageHead unten). Aktiv auf genau diesem Reiter stand das Wort dadurch doppelt auf
  // dem Bildschirm ("Kampagnen" / "Kampagnen"). Die App bleibt "Kampagnen" (Namensaenderung nur mit
  // Nutzer), der Reiter zieht stattdessen ins Mehr-Menü -- "Links" bleibt der sichtbare Hauptreiter
  // fuer die Linkliste, ohne die Dopplung.
  const TABS = [["", "Übersicht"], ["links", "Links"], ["mailings", "Mailings"], ["live", "Live"]];
  const MORE_CARRIERS = [["pixels", "Pixel"], ["images", "Bilder"], ["files", "Dateien"], ["sites", "Websites"]];
  const moreIcon = () => (window.stackIcon ? window.stackIcon("more") : "");
  // Einleitung unter der H1 auf den Hauptreitern (der Reiter darunter nennt den Bereich).
  const TAB_LEADS = {
    "": "Kurzlinks, Mailings und Live-Auswertung für deine Kampagnen auf einen Blick.",
    links: "Kurzlinks anlegen, teilen und ihre Aufrufe auswerten.",
    mailings: "Mailings mit Empfängerlisten anlegen und die Aufrufe je Empfänger verfolgen.",
    live: "Aktuelle Aufrufe deiner Links und Mailings in Echtzeit.",
  };
  // Tab-Titel: „<Ansicht> · <App> · <Marke>“. links.js setzt nur „<App> · <Marke>“ und kennt die
  // Unterseiten nicht; ohne diese Zeile stand auf jedem Detail „Kampagnen · emha.app“. Gleicher
  // Name wie die App (Übersicht „Kampagnen“): der Grundtitel bleibt. Leerer Name ändert nichts.
  function setDocTitle(label) {
    if (!label) return;
    const stack = window.stack;
    const app = stack && typeof stack.appName === "function" ? stack.appName("go") : "";
    const base = app ? `${app} · ${stack.name}` : document.title;
    document.title = label === app ? base : `${label} · ${base}`;
  }
  function pageHead(title, { actions = "", active = "", crumb = "" } = {}) {
    setDocTitle(title);
    const current = (nav) => (nav === active ? ' aria-current="page"' : "");
    // Auf den Hauptreitern steht der App-Name als Überschrift, der Reiter darunter zeigt den Bereich;
    // Detail- und Mehr-Seiten (ohne aktiven Reiter) behalten ihren eigenen Titel.
    const onTab = !crumb && TABS.some(([nav]) => nav === active);
    const heading = onTab && window.stack && typeof window.stack.appName === "function" ? window.stack.appName("go") : title;
    const tabs = TABS.map(([nav, label]) => `<a class="tab-btn" href="#/${nav}"${current(nav)}>${label}</a>`).join("");
    const more =
      `<div class="more-menu"><button type="button" class="btn btn-secondary" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="go-more">${moreIcon()} Mehr</button>` +
      `<div class="menu more-menu-list" id="go-more" role="menu" aria-label="Weitere Bereiche" hidden>` +
      `<a class="menu-item" role="menuitem" href="#/campaigns"${current("campaigns")}>Kampagnen</a>` +
      `<div class="menu-sep" role="separator"></div>` +
      `<div class="menu-label">Weitere Träger</div>` +
      MORE_CARRIERS.map(([nav, label]) => `<a class="menu-item" role="menuitem" href="#/${nav}"${current(nav)}>${label}</a>`).join("") +
      `<div class="menu-sep" role="separator"></div><a class="menu-item" role="menuitem" href="#/settings"${current("settings")}>Einstellungen</a>` +
      `</div></div>`;
    return (
      `<div class="view-header"><div>${crumb ? `<div class="crumb">${crumb}</div>` : ""}<h1>${escapeHtml(heading)}</h1>${onTab && TAB_LEADS[active] ? `<p>${TAB_LEADS[active]}</p>` : ""}</div>` +
      `<div class="cluster">${actions}${more}</div></div>` +
      `<nav class="tabs" aria-label="Bereiche">${tabs}</nav>`
    );
  }
  function badge(text, kind) {
    return `<span class="badge badge-${kind}">${escapeHtml(text)}</span>`;
  }

  window.go = {
    view: document.getElementById("view"),
    api, announce, escapeHtml, formatDate, fmtNum, hitPlace, badge, pageHead, setDocTitle,
    _range: "30d", _from: null, _to: null, _bots: false,
    _timers: [],
    clearTimers() {
      this._timers.forEach((id) => clearInterval(id));
      this._timers = [];
    },
    rangeQuery() {
      let q = `range=${this._range}`;
      if (this._range === "custom") q += `&from=${encodeURIComponent(this._from || "")}&to=${encodeURIComponent(this._to || "")}`;
      if (this._bots) q += `&bots=1`;
      return q;
    },
  };
})();
