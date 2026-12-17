// ============================================================================
// App-Shell — eine Oberfläche aus fünfzehn Werkzeugen (Ops-Console 2026-09-22)
// ============================================================================
//
// Was diese Datei löst: bis hierher war jede App eine Insel mit einem
// "← Dashboard"-Knopf. Wer von einem Ticket zur Netzdokumentation desselben
// Kunden wollte, ging über die Startseite und suchte den Kunden dort noch
// einmal. Die Shell ersetzt das durch drei Dinge, die auf jeder Seite gleich
// aussehen und gleich funktionieren: eine Navigation über die sieben
// Kernbereiche, einen sichtbaren Kundenkontext, und eine Suche über alles
// (Strg/Cmd+K).
//
// EINBINDUNG (Vertrag, Abschnitt 2.5 der Design-Spezifikation) — zwei Zeilen je App:
//   <link rel="stylesheet" href="/shared/app-shell.css">   im <head>, nach links.js
//   <script src="/shared/app-shell.js"></script>           vor assistant-widget.js
// shared/dialog.js wird NICHT eingebunden: die Shell lädt es bei Bedarf selbst nach
// (siehe ensureDialog). Ein drittes Tag in sechzehn index.html wäre eine dritte
// Stelle, an der es fehlen kann. Wer dialog.js für eigene Dialoge ohnehin lädt,
// darf es weiterhin per Tag einbinden — dann findet die Shell es einfach vor.
// Die Seite braucht dafür: <html data-app="<slug>">, eine <header class="app-header">
// mit .brand, und ein <main> mit einer id. Fehlt die id, setzt die Shell "main".
// <html data-shell-customer="off"> markiert Werkzeuge ohne Kundenbezug.
//
// ZWEI BETRIEBSARTEN, und das ist der wichtigste Entwurfsentscheid hier:
//
//   Statisch   Ohne jede Netzantwort. Navigation und Werkzeugmenü entstehen aus
//              window.stack.url(); die Palette zeigt Module und Aktionen. Es gibt
//              keinen Kundenkontext außer einem ?customer= in der Adresse.
//   Angereichert  GET /api/console/nav (same-origin, von Caddy an customers
//              weitergereicht) liefert Rechte, Favoriten, Zuletzt und den aktiven
//              Kunden. Was der Server nicht liefert, wird nicht gezeigt.
//
// Jede API-Antwort außer 200 (401, 403, 404, Zeitüberschreitung, kein Netz) führt
// zurück in den statischen Modus — ohne sichtbare Fehlermeldung. Begründung: die
// Shell ist Rahmen, nicht Inhalt. Ein Rahmen, der eine Fehlerleiste über eine
// funktionierende App legt, weil ein Zusatzdienst schweigt, macht die Seite
// kaputt statt sie zu retten. Fehlende Anreicherung sieht man daran, dass
// Favoriten und Kundenchip fehlen — nicht an einem roten Kasten.
//
// RECHTE: gezeigt wird nur, was der Server in `modules` mit allowed:true nennt.
// Im statischen Modus stehen alle Kernbereiche da — das ist kein Rechteleck,
// weil jeder Link ohnehin an derselben SSO-Prüfung hängt wie die Zielseite; ein
// nicht berechtigter Nutzer sieht dort die Authentik-Meldung, keine Daten.
//
// SICHERHEIT: alle Ergebnistexte aus der Suche werden mit textContent gesetzt,
// nie als HTML. Aktionen der Palette sind ausschließlich Navigation (location =
// url) — die Palette führt nichts aus. Der aktive Kunde ist reine Anzeige- und
// Verlinkungshilfe und niemals eine Autorisierungsquelle; jede Serverprüfung
// leitet den Kunden aus ihrem eigenen Pfad-/Query-Parameter ab.
// ============================================================================
(function () {
  "use strict";

  // Gemeinsame Bausteine, die jede Seite braucht, ohne dass jede index.html sie einzeln einbinden
  // muss: die gestaltete Vorschlagsliste für <input list> (shared/combobox.js), die Suche in
  // Auswahllisten mit data-search (shared/select-search.js), die Tag-Eingabe mit Chips für
  // <input data-tag-input> (shared/tag-input.js), die Scrollposition beim Neuaufbau und bei
  // Zurück (shared/scroll-memory.js), das Formular-Raster auch für ältere Dialoge
  // (shared/form-layout.js), die Handy-Hilfen (shared/mobile.js;
  // tut oberhalb von 640px nichts) und die Glocke mit „Heute" und Posteingang (shared/bell.js;
  // erscheint erst, wenn die Console-API antwortet).
  (function loadCommon() {
    ["/shared/combobox.js", "/shared/select-search.js", "/shared/tag-input.js", "/shared/scroll-memory.js", "/shared/form-layout.js", "/shared/mobile.js", "/shared/bell.js"].forEach((src) => {
      if (document.querySelector('script[src^="' + src + '"]')) return;
      const s = document.createElement("script");
      s.src = src;
      s.defer = true;
      document.head.appendChild(s);
    });
  })();

  // --- Bereiche ------------------------------------------------------------
  // Namen kommen aus der einen Liste in shared/links.js (window.stack.appNames) — dieselben wie
  // auf den Dashboard-Kacheln und in der Kopfzeile jeder App. Zeichen: stackIcon("app-<slug>") aus shared/icons.js,
  // gleich den Kachel-Zeichen im Dashboard (scripts/test/app-names.test.js hält beides gleich).
  function appLabel(slug) {
    return window.stack && typeof window.stack.appName === "function" ? window.stack.appName(slug) : slug;
  }
  // Die Reihenfolge ist der Arbeitstag: erst was anliegt (Übersicht), dann für
  // wen (Kunden), dann die Arbeit selbst. "Dokumentation" und nicht "doku/RMM":
  // in der Leiste steht der Fachbegriff, nicht der Name des Dienstes.
  const CORE = [
    { slug: "dashboard", label: appLabel("dashboard"), customerAware: false, icon: "grid" },
    { slug: "customers", label: appLabel("customers"), customerAware: true, icon: "app-customers" },
    { slug: "tickets", label: appLabel("tickets"), customerAware: true, icon: "app-tickets" },
    { slug: "doku", label: appLabel("doku"), customerAware: true, icon: "app-doku" },
    { slug: "status", label: appLabel("status"), customerAware: true, icon: "app-status" },
    { slug: "runbooks", label: appLabel("runbooks"), customerAware: true, icon: "app-runbooks" },
    { slug: "know", label: appLabel("know"), customerAware: true, icon: "app-know" },
  ];

  // Diese Liste ist ein NOTVORRAT für den statischen Modus, keine Wahrheit.
  // Sobald /api/console/nav antwortet, gelten Adresse und customerAware von
  // dort (`customers/lib/console/modules.js`); die Namen kommen immer aus
  // shared/links.js (gleiche Werte, per Test gebunden). Module, die der Server kennt und diese Liste nicht, kommen
  // über extraServerModules() trotzdem ins Werkzeugmenü. Sonst verschwindet
  // beim nächsten neuen Modul wieder eine ganze App aus der Oberfläche — so
  // geschehen mit `emergency`, der Notfallkarte, die ausgerechnet im Notfall
  // in Sekunden erreichbar sein muss.
  // Die customerAware-Werte sind an der Servertabelle ausgerichtet. `sites`
  // wertet ?customer= in der Oberfläche nicht aus und trägt im Markup
  // data-shell-customer="off". `lookup` nimmt ?customer= seit dem Tiefe-Paket
  // lookup-go-tiefe (L-3) als Prüfkontext und steht deshalb auf true.
  const TOOLBOX = [
    { slug: "emergency", label: appLabel("emergency"), customerAware: true },
    { slug: "lookup", label: appLabel("lookup"), customerAware: true },
    { slug: "pass", label: appLabel("pass"), customerAware: false },
    { slug: "share", label: appLabel("share"), customerAware: false },
    { slug: "speak", label: appLabel("speak"), customerAware: true },
    { slug: "convert", label: appLabel("convert"), customerAware: false },
    { slug: "labels", label: appLabel("labels"), customerAware: true },
    { slug: "go", label: appLabel("go"), customerAware: true },
    { slug: "sites", label: appLabel("sites"), customerAware: false },
    { slug: "profile", label: appLabel("profile"), customerAware: false },
    { slug: "settings", label: appLabel("settings"), customerAware: false },
  ];

  const GROUP_LABELS = {
    customers: "Kunden",
    tickets: "Tickets",
    devices: "Geräte",
    docs: "Dokumentation",
    runbooks: "Runbooks",
    settings: "Einstellungen",
    knowledge: "Wissen",
    monitors: "Monitore",
    actions: "Aktionen",
    modules: "Apps",
  };
  const GROUP_ORDER = Object.keys(GROUP_LABELS);

  // Kategorie eines Moduls — dieselben vier Gruppen wie im App-Katalog des Dashboards
  // (dashboard/index.html, data-group). Die Palette zeigt sie rechts neben dem Modulnamen statt
  // des technischen Kurznamens („tickets", „doku"), den niemand sucht.
  const MODULE_CATEGORY = {
    dashboard: "Start",
    customers: "Kunden & Doku", doku: "Kunden & Doku",
    tickets: "Service & Prozesse", know: "Service & Prozesse", runbooks: "Service & Prozesse", emergency: "Service & Prozesse",
    status: "Infrastruktur", pass: "Infrastruktur", lookup: "Infrastruktur",
  };
  function moduleCategory(slug) {
    return MODULE_CATEGORY[slug] || "Werkzeuge";
  }

  // --- Aktionsregister (Design-Runde 3) ---------------------------------------
  // Die „Aktionen" der Palette an EINER Stelle: je Eintrag die App, die Beschriftung, Suchwörter
  // und der Deep-Link. Jeder Link zeigt auf eine Route, die die Ziel-App heute versteht (je App
  // geprüft); `neu=1` wertet diese Datei selbst aus (openPrimaryFromUrl: löst nach dem Laden den
  // Anlegen-Knopf (data-shortcut="new") im Seitenkopf aus — dasselbe wie das Kürzel „n"). `customerInHash`: die App liest
  // den Kunden aus der Hash-Abfrage (tickets #/new, runbooks #/runs/new); sonst hängt withCustomer()
  // ihn wie bei jedem Modullink vor das #. Gefiltert wird wie die Modulliste über moduleAllowed() —
  // was die Ziel-App an Einzelrechten verlangt, prüft sie selbst. Auch hier gilt: die Palette
  // navigiert nur, sie führt nichts aus.
  // Seit Design-Runde 4 (Paket d4-rest) auch: „Zeit erfassen" (tickets liest jetzt #/zeit — mit
  // eigenem Ticket-Bezug via ?ticket= sonst die Ticketliste) und „Domain prüfen: <Eingabe>" für
  // lookup — letztere steht NICHT in dieser Liste, weil ihr Ziel (der eingegebene Host) erst aus
  // dem Palettentext entsteht. Sie wird dynamisch angehängt, siehe dynamicHostAction() unten.
  const ACTIONS = [
    { slug: "tickets", label: "Ticket anlegen", hash: "#/new", customerInHash: true, words: "neues ticket störung auftrag anlegen" },
    { slug: "tickets", label: "Zeit erfassen", hash: "#/zeit", words: "zeit tätigkeit stunden buchen timer erfassen" },
    { slug: "customers", label: "Kunde anlegen", hash: "#/kunden?neu=1", words: "neuer kunde kundenstamm anlegen" },
    { slug: "runbooks", label: "Runbook starten", hash: "#/runs/new", customerInHash: true, words: "durchlauf checkliste starten" },
    { slug: "status", label: "Monitor anlegen", hash: "#/monitors?neu=1", words: "überwachung monitoring neuer monitor" },
    { slug: "lookup", label: "Domain prüfen", hash: "", words: "dns mx spf dkim whois host domain prüfen" },
    { slug: "pass", label: "Passwort erzeugen", hash: "", words: "kennwort generator passwort" },
    { slug: "go", label: "Kurzlink anlegen", hash: "#/links?neu=1", words: "link url kurzlink" },
    { slug: "share", label: "Datei freigeben", hash: "", words: "teilen upload freigabe datei" },
    { slug: "labels", label: "Etikett drucken", hash: "", words: "label aufkleber etikett drucken" },
    { slug: "emergency", label: "Notfallkarte öffnen", hash: "", words: "notfall notfallkarte" },
  ];

  // --- Zeichen -------------------------------------------------------------
  // Aus dem gemeinsamen Satz shared/icons.js (SY-09/ID-08): eine Strichstärke, 24er Raster,
  // currentColor. icons.js steht als eigenes Tag vor dialog.js (Pflicht, ui-conventions.test.js prüft
  // es); fehlt dialog.js, lädt ensureDialog icons.js zuerst. Ein unbekanntes Zeichen (Modul vom
  // Server ohne eigenes Zeichen) bleibt ein leerer Rahmen, damit die Zeile nicht springt.
  function icon(name, size, filled) {
    const set = window.stackIcon;
    if (!set) return "";
    const opts = filled ? { filled: true } : undefined;
    return set.has(name) ? set(name, size || 16, opts) : set.svg("", size || 16);
  }

  // el() baut ausschließlich aus festen Zeichenketten dieser Datei. Alles, was
  // von außen kommt (Kundenname, Suchtreffer, Modullabel vom Server), wird
  // danach über textContent gesetzt — nie über diesen Weg.
  function el(html) {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  // --- Zustand -------------------------------------------------------------
  const root = document.documentElement;
  const appSlug = root.hasAttribute("data-apex") ? "dashboard" : root.dataset.app || "";
  // Aktueller Ort in Leiste, Werkzeug-Menü, Kontoknopf und Handy-Menü. <html data-no-current>: die Seite gehört
  // zu keinem Bereich (Fehlerseite 404) – dann ist nichts als aktueller Ort markiert, auch nach jedem Neuaufbau.
  const currentSlug = root.hasAttribute("data-no-current") ? "" : appSlug;
  const customerOff = root.getAttribute("data-shell-customer") === "off";
  const stack = window.stack || null;
  const CUSTOMER_CACHE_KEY = "stack.shell.customer";
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  let nav = null; // Antwort von /api/console/nav, solange sie kam
  let prefs = { favorites: [], recentCustomers: [], recentModules: [], savedFilters: {}, startView: null };
  let customer = null; // { id, name, number } | null
  let customerSource = "none"; // none | cache | url | prefs
  let apiAvailable = false;
  let reloaded = false;

  // Fehlt ein Slug in nav.modules, ist das KEINE Rechteentscheidung: der Server
  // liefert jedes Modul mit `allowed: true|false` aus, ein nicht berechtigtes
  // ist also enthalten und ausdrücklich verneint. Nicht enthalten heißt nur
  // "kennt der Server nicht" — das trifft `dashboard` (der Apex hat keine
  // eigene Policy und steht deshalb nicht in der Modultabelle). Mit der alten
  // Voreinstellung `false` verschwand „Übersicht" aus der Navigation, sobald
  // die API antwortete: auf jeder Seite, nur eben nicht im statischen Modus,
  // in dem geprüft wurde.
  function moduleAllowed(slug) {
    if (!nav || !Array.isArray(nav.modules)) return true; // statischer Modus: alles anbieten
    const m = nav.modules.find((x) => x && x.slug === slug);
    return m ? m.allowed !== false : true;
  }

  // Module, die der Server kennt und die statischen Listen nicht. Sie landen im
  // Werkzeugmenü und im Sheet, damit eine neue App nicht erst in dieser Datei
  // nachgetragen werden muss, um überhaupt erreichbar zu sein.
  function extraServerModules() {
    if (!nav || !Array.isArray(nav.modules)) return [];
    const known = CORE.concat(TOOLBOX).map((m) => m.slug);
    return nav.modules
      .filter((m) => m && typeof m.slug === "string" && known.indexOf(m.slug) < 0 && m.allowed !== false)
      .map((m) => ({ slug: m.slug, label: m.label || m.slug, customerAware: m.customerAware === true }));
  }
  // Alle Module, die es aus Sicht dieser Seite gibt — für das Nachschlagen
  // eines Slugs (Zuletzt-Listen). Ohne die Server-Zugabe fiele ein zuletzt
  // geöffnetes, aber hier unbekanntes Modul lautlos aus der Liste.
  function allModules() {
    return CORE.concat(TOOLBOX).concat(extraServerModules());
  }
  function moduleUrl(slug) {
    if (nav && Array.isArray(nav.modules)) {
      const m = nav.modules.find((x) => x && x.slug === slug && typeof x.url === "string" && x.url);
      if (m) {
        const safe = safeUrl(m.url);
        if (safe) return safe;
      }
    }
    if (!stack) return "#";
    return slug === "dashboard" ? stack.url() : stack.url(slug);
  }
  function moduleLabel(slug, fallback) {
    if (window.stack && window.stack.appNames && Object.prototype.hasOwnProperty.call(window.stack.appNames, slug)) {
      return window.stack.appNames[slug];
    }
    if (nav && Array.isArray(nav.modules)) {
      const m = nav.modules.find((x) => x && x.slug === slug && typeof x.label === "string" && x.label);
      if (m) return m.label;
    }
    return fallback;
  }
  function moduleCustomerAware(slug, fallback) {
    if (nav && Array.isArray(nav.modules)) {
      const m = nav.modules.find((x) => x && x.slug === slug);
      if (m && typeof m.customerAware === "boolean") return m.customerAware;
    }
    return fallback;
  }

  // Der Kunde gehört VOR ein etwaiges #, nicht dahinter: einige Apps routen über
  // den Hash und würden ein ?customer= dahinter als Teil ihrer Route lesen. Der
  // Vertrag verlangt trotzdem, dass jede App beides parst (location.search UND
  // die Query im Hash), weil ältere Deep-Links noch in Umlauf sind.
  function withCustomer(href, aware) {
    if (!aware || !customer || !customer.id) return href;
    try {
      const u = new URL(href, location.href);
      u.searchParams.set("customer", customer.id);
      return u.toString();
    } catch (err) {
      return href;
    }
  }

  // --- Netz ----------------------------------------------------------------
  // Abgelaufene Sitzung — und NUR die.
  //
  // forward_auth beantwortet eine abgelaufene Sitzung mit einer Weiterleitung auf
  // Authentik. Würde fetch ihr folgen, käme eine HTML-Loginseite zurück, und ein
  // JSON.parse darauf wäre ein irreführender Fehler. Deshalb `redirect: "manual"`:
  // fetch folgt nicht, sondern liefert eine undurchsichtige Antwort
  // (type "opaqueredirect", status 0). Das ist das einzige verlässliche Zeichen.
  //
  // Warum nicht mehr `res.redirected`: mit automatischem Folgen ist dieses Flag
  // auch dann wahr, wenn ein Entwicklungs-Proxy die Anfrage irgendwohin umleitet
  // und dort ein 404 herauskommt — also bei einer ganz normalen "gibt es hier
  // nicht"-Antwort. Genau das hat im Dev-Proxy zweimal zu einem Neuladen geführt,
  // das niemand wollte. 4xx, 5xx und Netzfehler bedeuten nie "Sitzung abgelaufen";
  // sie führen in den statischen Modus, nicht zum Neuladen.
  function sessionExpired(res) {
    return res.type === "opaqueredirect" || (res.redirected === true && res.status === 0);
  }

  // Höchstens ein Neuladen je Seitenbesuch. Die Marke liegt im sessionStorage,
  // weil eine Variable im Modul das Neuladen selbst nicht überlebt — und eine
  // Shell, die sich in einer Schleife neu lädt, macht die Seite unbenutzbar.
  const RELOAD_MARK = "stack.shell.reloadedAt";
  function reloadOnce() {
    if (reloaded) return;
    reloaded = true;
    try {
      const last = Number(sessionStorage.getItem(RELOAD_MARK) || 0);
      if (last && Date.now() - last < 30000) return; // schon versucht, nicht noch einmal
      sessionStorage.setItem(RELOAD_MARK, String(Date.now()));
    } catch (err) {
      // Ohne Speicher lässt sich eine Schleife nicht ausschließen — dann lieber
      // gar nicht neu laden und im statischen Modus bleiben.
      return;
    }
    location.reload();
  }

  async function api(path, options) {
    const opts = Object.assign({ credentials: "same-origin", redirect: "manual" }, options || {});
    opts.headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
    const res = await fetch(path, opts);
    if (sessionExpired(res)) {
      reloadOnce();
      throw new Error("session");
    }
    if (!res.ok) throw new Error("http-" + res.status);
    return res.json();
  }

  // --- Fokusfalle ----------------------------------------------------------
  // Der Markup-Vertrag je App ist bewusst zwei Zeilen lang: app-shell.css und
  // app-shell.js, sonst nichts. Also darf die Shell kein drittes <script>-Tag
  // voraussetzen — sie holt sich shared/dialog.js selbst, same-origin und über
  // createElement (kein Inline-Script, CSP `script-src 'self'` bleibt scharf).
  // Geladen wird schon beim Start, nicht erst beim Öffnen: sonst hinge das erste
  // Strg+K an einem Netzweg.
  // Fehlt auch der Zeichensatz (shared/icons.js gehört VOR dialog.js), kommt er zuerst – sonst hätten
  // Dialoge kein Schließen-Zeichen.
  let dialogPromise = null;
  function loadShared(src, attr) {
    return new Promise((resolve) => {
      let s = document.querySelector("script[" + attr + "]");
      const isNew = !s;
      if (isNew) {
        s = document.createElement("script");
        s.src = src;
        s.setAttribute(attr, "");
      }
      s.addEventListener("load", () => resolve(true));
      s.addEventListener("error", () => resolve(false));
      if (isNew) document.head.appendChild(s);
    });
  }
  function ensureDialog() {
    if (window.stackDialog) return Promise.resolve(window.stackDialog);
    if (dialogPromise) return dialogPromise;
    dialogPromise = (window.stackIcon ? Promise.resolve() : loadShared("/shared/icons.js", "data-stack-icons"))
      .then(() => loadShared("/shared/dialog.js", "data-stack-dialog"))
      .then(() => window.stackDialog || null);
    return dialogPromise;
  }

  // Notbehelf, falls dialog.js nicht geladen werden kann: Escape und
  // Fokusrückgabe, ohne Tab-Kreis. Weniger als die echte Falle, aber deutlich
  // mehr als ein Dialog, aus dem die Escape-Taste nicht herausführt.
  let fallbackState = null;
  function fallbackKeydown(ev) {
    if (ev.key !== "Escape" || !fallbackState) return;
    ev.preventDefault();
    fallbackState.onClose();
  }
  // Den Öffner SYNCHRON merken. Direkt nach trapIn() setzt der Aufrufer den
  // Fokus ins Panel; bis das await zurückkommt, ist document.activeElement also
  // schon ein Element im Panel — und der Fokus fiele beim Schließen auf <body>
  // statt auf den Knopf, von dem man kam.
  async function trapIn(container, onClose) {
    const opener = document.activeElement;
    const d = await ensureDialog();
    if (d) {
      d.trap(container, { onClose: onClose, returnFocusTo: opener });
      return;
    }
    fallbackState = { previouslyFocused: opener, onClose: onClose };
    document.addEventListener("keydown", fallbackKeydown, true);
  }
  function releaseTrap() {
    if (window.stackDialog) {
      window.stackDialog.release();
      return;
    }
    if (!fallbackState) return;
    const target = fallbackState.previouslyFocused;
    document.removeEventListener("keydown", fallbackKeydown, true);
    fallbackState = null;
    if (target && document.contains(target) && typeof target.focus === "function") target.focus();
  }

  // --- Kundenkontext -------------------------------------------------------
  function readCachedCustomer() {
    try {
      const raw = sessionStorage.getItem(CUSTOMER_CACHE_KEY);
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (c && typeof c.id === "string" && typeof c.name === "string") return c;
    } catch (err) {
      /* privates Fenster, gesperrter Speicher — dann eben ohne Sofort-Render */
    }
    return null;
  }
  function writeCachedCustomer(c) {
    try {
      if (c) sessionStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(c));
      else sessionStorage.removeItem(CUSTOMER_CACHE_KEY);
    } catch (err) {
      /* egal: der Cache ist eine Beschleunigung, keine Quelle */
    }
  }
  function customerFromUrl() {
    const direct = new URLSearchParams(location.search).get("customer");
    if (direct && UUID_RE.test(direct)) return direct;
    const hash = location.hash || "";
    const q = hash.indexOf("?");
    if (q >= 0) {
      const v = new URLSearchParams(hash.slice(q + 1)).get("customer");
      if (v && UUID_RE.test(v)) return v;
    }
    return null;
  }
  function announceCustomer() {
    document.dispatchEvent(
      new CustomEvent("stack:customer", { detail: customer ? Object.assign({}, customer) : null })
    );
  }

  // --- Ziel-Adressen aus der API -------------------------------------------
  // Jede URL, die aus dem Fan-out kommt (Schnellaktionen, Suchtreffer,
  // Modul-Adressen), geht durch diese Klemme. Sie stammt aus einem von fünfzehn
  // Modulen, und ein `javascript:`-URL in einem href oder in location.assign()
  // führt im Kontext DIESER Seite aus — die CSP `script-src 'self'` hält das
  // nicht auf, weil kein Skript geladen wird.
  //
  // Der Server filtert bereits (`httpUrl()` im Fan-out). Die Klemme steht
  // trotzdem hier, weil an dieser Stelle fünfzehn Quellen zusammenlaufen und
  // eine davon morgen eine andere sein kann. Rückgabe ist die normalisierte
  // Adresse oder null — null heißt: nicht anzeigen, nicht anspringen.
  function safeUrl(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      const u = new URL(raw, location.origin);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return u.href;
    } catch (err) {
      return null;
    }
  }

  // ==========================================================================
  // Aufbau
  // ==========================================================================
  let toastRegion = null;
  let chipWrap = null;
  let chipSlotHeader = null;
  let chipSlotBar = null;
  let navLinksEl = null;
  let toolboxMenu = null;
  let toolboxBtn = null;

  function ensureSkipLinkAndLandmarks() {
    const main = document.querySelector("main");
    if (main && !main.id) main.id = "main";
    const target = main ? main.id : null;
    // Ein Sprungziel muss den Fokus auch wirklich annehmen können. <main> ist
    // ohne tabindex nicht fokussierbar; der Sprung bewegt dann nur den
    // Bildausschnitt, und die Tabulatortaste beginnt wieder ganz oben — der
    // Skip-Link wäre für genau die Nutzer wirkungslos, für die es ihn gibt.
    //
    // Steht AUSSERHALB des folgenden Zweigs, und das ist der ganze Punkt: alle
    // 17 Seiten bringen ihren Skip-Link inzwischen selbst mit, der Zweig wurde
    // also nie betreten und kein einziges <main> bekam den tabindex.
    if (main && !main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
    // Hash-Router-Apps (tickets, doku) würden aus „#main" / „#view" eine Route machen und die Ansicht
    // neu laden bzw. „Seite nicht gefunden" zeigen. Deshalb springt der Link per Skript: Fokus auf
    // das Ziel, Bildausschnitt dorthin, Adresse bleibt unverändert. Ohne Skript greift der Anker.
    if (!document.documentElement.hasAttribute("data-skip-link-bound")) {
      document.documentElement.setAttribute("data-skip-link-bound", "");
      document.addEventListener("click", (ev) => {
        const a = ev.target.closest && ev.target.closest("a.skip-link");
        if (!a) return;
        const href = a.getAttribute("href") || "";
        if (href.charAt(0) !== "#" || href.charAt(1) === "/") return;
        const dest = document.getElementById(decodeURIComponent(href.slice(1)));
        if (!dest) return;
        ev.preventDefault();
        if (!dest.hasAttribute("tabindex")) dest.setAttribute("tabindex", "-1");
        dest.focus({ preventScroll: true });
        dest.scrollIntoView({ block: "start" });
      });
    }
    if (target && !document.querySelector("a.skip-link")) {
      const a = el('<a class="skip-link">Zum Hauptinhalt</a>');
      a.setAttribute("href", "#" + target);
      document.body.insertBefore(a, document.body.firstChild);
    }
    // Zwei unbeschriftete <nav> auf derselben Seite sind für eine Vorlesehilfe
    // zwei gleich heißende Landmarken. Die bestehende ist die Konto-nav.
    const header = document.querySelector("header.app-header");
    if (header) {
      header.querySelectorAll("nav:not([aria-label]):not([aria-labelledby])").forEach((n) => {
        n.setAttribute("aria-label", "Kontoaktionen");
      });
    }
  }

  // Die Ablage der Meldungen. Sie ist selbst keine Live-Region: angesagt wird über die beiden
  // Regionen, die shared/dialog.js beim Laden darin anlegt (höflich und role="alert").
  function ensureToastRegion() {
    toastRegion = document.getElementById("toast-region");
    if (!toastRegion) {
      toastRegion = el('<div id="toast-region" class="toast-region"></div>');
      document.body.appendChild(toastRegion);
    }
  }

  // --- Kundenkreis-Sperre ----------------------------------------------------
  // Apps ohne Kundenfilter sind für Konten mit beschränktem Kundenkreis gesperrt: der Server
  // (stack-core, scopeLock) beantwortet jede /api-Abfrage mit 403 und kennzeichnet seine Antworten
  // mit dem Kopf „X-Scope-Locked". account-menu.js liest das Kennzeichen an seiner Abfrage von
  // /api/me, setzt data-scope-locked am <html> und meldet „stack:scope-locked". Hier wird daraus die
  // Sperrseite: statt einer Maske, deren Knöpfe nichts tun, steht ein Hinweis mit Weg zurück;
  // Kopfzeile, Navigation und Kontomenü bleiben. Das <main> der App wird nur versteckt, nicht
  // entfernt — ihre Skripte laufen weiter und fänden sonst ihre Knoten nicht mehr. Eine Seite, die
  // trotz Sperre lesbar bleibt (das Handbuch in know), schaltet das mit <html data-scope-lock="off"> ab.
  // unknown: der Server konnte die Rechte gerade nicht prüfen (settings nicht erreichbar). Die App bleibt
  // dann für alle außer Administratoren zu, auch für unbeschränkte Konten — der Text darf also nicht
  // behaupten, das Konto sei beschränkt.
  function scopeLockText(appName, unknown) {
    const name = appName || "Diese App";
    if (unknown) {
      return {
        title: appName || "Nicht verfügbar",
        intro: "Gerade nicht verfügbar.",
        heading: "Deine Rechte konnten gerade nicht geprüft werden",
        text: name + " öffnet wieder, sobald die Rechteverwaltung antwortet. Versuch es in ein paar Minuten erneut. Bleibt es dabei, melde dich bei der Verwaltung.",
        actions: [["reload", "Erneut versuchen", "btn btn-primary"], ["dashboard", "Zur Übersicht", "btn btn-secondary"]],
      };
    }
    return {
      title: appName || "Gesperrt",
      intro: "Für dein Konto nicht freigegeben.",
      heading: "Gesperrt, weil dein Konto auf einzelne Kunden beschränkt ist",
      text: name + " trennt die Inhalte noch nicht nach Kunden und bleibt deshalb für Konten mit beschränktem Kundenkreis geschlossen. Brauchst du die App, melde dich bei der Verwaltung.",
      actions: [["dashboard", "Zur Übersicht", "btn btn-primary"], ["help", "Handbuch öffnen", "btn btn-secondary"]],
    };
  }

  function showScopeLock() {
    const root = document.documentElement;
    if (root.getAttribute("data-scope-lock") === "off") return false;
    if (document.getElementById("scope-lock")) return true;
    const appMain = document.querySelector("main");
    if (!appMain || !appMain.parentNode) return false;
    const slug = root.getAttribute("data-app") || "";
    const t = scopeLockText(slug ? appLabel(slug) : "", root.getAttribute("data-scope-locked") === "unknown");
    // „reload" ist diese Seite selbst: ein Link statt eines Knopfs, damit er ohne Skript funktioniert.
    const links = Object.assign({}, (window.stack && window.stack.links) || {}, { reload: location.href });
    const lock = el(
      '<main id="scope-lock" class="page-narrow" tabindex="-1">' +
        '<div class="view-header"><div><h1></h1><p></p></div></div>' +
        '<div class="empty-state"><h2></h2><p></p><div class="cluster"></div></div>' +
        "</main>"
    );
    lock.querySelector("h1").textContent = t.title;
    lock.querySelector(".view-header p").textContent = t.intro;
    lock.querySelector("h2").textContent = t.heading;
    lock.querySelector(".empty-state p").textContent = t.text;
    const actions = lock.querySelector(".cluster");
    t.actions.forEach(function (entry) {
      const href = safeUrl(links[entry[0]]);
      if (!href) return;
      const a = document.createElement("a");
      a.className = entry[2];
      a.textContent = entry[1];
      a.setAttribute("href", href);
      actions.appendChild(a);
    });
    if (!actions.firstChild) actions.remove();
    // hidden und inert: weder sichtbar noch per Tastatur erreichbar. data-scope-lock="on" trägt die
    // Regel in app-shell.css, die das <main> der App auch dann zuhält, wenn ihr Skript `hidden` wegnimmt.
    appMain.hidden = true;
    appMain.setAttribute("inert", "");
    root.setAttribute("data-scope-lock", "on");
    appMain.parentNode.insertBefore(lock, appMain);
    document.querySelectorAll("a.skip-link").forEach(function (a) { a.setAttribute("href", "#scope-lock"); });
    return true;
  }

  function watchScopeLock() {
    if (document.documentElement.hasAttribute("data-scope-locked")) showScopeLock();
    document.addEventListener("stack:scope-locked", showScopeLock);
  }

  // Eine Toast-Funktion für den ganzen Stack (Design-Audit AX-08): stackShell.toast leitet an
  // shared/dialog.js weiter — dort stehen Zeichen, Schließen-Knopf, Ansage und Zeitverhalten
  // (Fehler bleiben bis zum Schließen). variant: "ok" (Vorgabe) | "info" | "warn" | "danger".
  function toast(message, variant) {
    if (!toastRegion) ensureToastRegion();
    if (window.stackDialog && typeof window.stackDialog.toast === "function") window.stackDialog.toast(message, variant);
  }

  function buildNavLink(mod) {
    const a = el('<a class="shell-link">' + icon(mod.icon, 18) + '<span class="shell-link-label"></span></a>');
    const label = moduleLabel(mod.slug, mod.label);
    a.querySelector(".shell-link-label").textContent = label;
    // aria-label und title stehen IMMER da, nicht nur unter 880px: zwischen 640
    // und 880 verschwindet die Beschriftung per CSS, und ein Zeichen ohne Namen
    // ist für eine Vorlesehilfe ein namenloser Link. Ein Attribut, das nur in
    // einem Breitenbereich gesetzt wird, müsste beim Ändern der Fenstergröße
    // nachgezogen werden — eine Fehlerquelle für nichts.
    a.setAttribute("aria-label", label);
    a.setAttribute("title", label);
    a.dataset.slug = mod.slug;
    return a;
  }

  function buildShell() {
    const header = document.querySelector("header.app-header");
    if (!header) return false;
    const brand = header.querySelector(".brand");

    const bar = el(
      '<div class="shell-bar">' +
      // Startet im Zeichenmodus: das ist der Zustand, der immer passt. fitNav
      // macht daraus Wörter, sobald nachgewiesen ist, dass sie hineinpassen —
      // andersherum gäbe es einen Moment mit übereinanderliegenden Wörtern.
      '<nav class="shell-nav" aria-label="Hauptnavigation"><div class="shell-links"></div>' +
      '<div class="shell-menu-wrap shell-toolbox">' +
      // Kein aria-haspopup: das Attribut verspricht einer Vorlesehilfe ein Menü
      // (Menürollen, Pfeiltastensteuerung). Das Aufgeklappte ist aber eine
      // Liste normaler Links. aria-expanded allein beschreibt genau das, was
      // hier passiert — ein Auf- und Zuklappen.
      '<button type="button" class="shell-link shell-toolbox-btn" aria-expanded="false" ' +
      'aria-label="Werkzeuge" title="Werkzeuge">' +
      icon("dots", 18) + '<span class="shell-link-label">Werkzeuge</span></button>' +
      '<div class="account-dropdown shell-toolbox-menu hidden"></div>' +
      "</div></nav>" +
      '<div class="shell-tools">' +
      '<div class="shell-customer-slot"></div>' +
      // Platz für die Glocke (shared/bell.js baut den Knopf hinein, sobald die API antwortet).
      '<div class="shell-bell-slot"></div>' +
      // title: unter 1600px steht die Suche nur als Zeichen (app-shell.css) — der Tooltip
      // verrät dann Namen und Kürzel, die sonst auf dem Knopf stehen.
      '<button type="button" class="shell-search" aria-label="Suchen (Strg + K)" title="Suchen (Strg + K)">' +
      icon("search", 18) + '<span class="shell-search-label">Suche</span><kbd>Ctrl K</kbd></button>' +
      '<button type="button" class="icon-btn shell-burger" aria-label="Menü" aria-expanded="false">' +
      icon("burger", 20) + "</button>" +
      "</div></div>"
    );

    if (brand && brand.parentNode === header) brand.after(bar);
    else header.insertBefore(bar, header.firstChild);

    navLinksEl = bar.querySelector(".shell-links");
    toolboxBtn = bar.querySelector(".shell-toolbox-btn");
    toolboxMenu = bar.querySelector(".shell-toolbox-menu");
    chipSlotHeader = bar.querySelector(".shell-customer-slot");

    // Die Kundenzeile für das Telefon steht als Geschwister direkt hinter der
    // Kopfleiste, nicht darin: im Sheet wäre sie beim Blättern verdeckt, und
    // genau während man das Menü benutzt, will man wissen, an wem man arbeitet.
    chipSlotBar = el('<div class="shell-customer-bar"></div>');
    header.after(chipSlotBar);

    bar.querySelector(".shell-search").addEventListener("click", () => openPalette());
    bar.querySelector(".shell-burger").addEventListener("click", openSheet);
    toolboxBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleToolbox();
    });
    document.addEventListener("click", closeToolbox);
    toolboxBtn.closest(".shell-menu-wrap").addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !toolboxMenu.classList.contains("hidden")) {
        ev.preventDefault();
        closeToolbox();
        toolboxBtn.focus();
      }
    });

    renderNavLinks();
    renderToolbox();
    markToolboxActive();
    buildChip();
    placeChip();
    return true;
  }

  function renderNavLinks() {
    if (!navLinksEl) return;
    navLinksEl.textContent = "";
    CORE.forEach((mod) => {
      if (!moduleAllowed(mod.slug)) return;
      const a = buildNavLink(mod);
      a.setAttribute("href", withCustomer(moduleUrl(mod.slug), moduleCustomerAware(mod.slug, mod.customerAware)));
      if (mod.slug === currentSlug) a.setAttribute("aria-current", "page");
      navLinksEl.appendChild(a);
    });
  }

  // Profil und Einstellungen gehören ins Kontomenü, nicht ins Werkzeugmenü und nicht in die App-Liste der
  // Palette (W1-S, Audit 2026-11-13). Das Telefon-Sheet zeigt weiter alles (all = true).
  const ACCOUNT_APPS = ["profile", "settings"];
  function toolboxEntries(all) {
    return TOOLBOX.filter((m) => moduleAllowed(m.slug) && (all || ACCOUNT_APPS.indexOf(m.slug) < 0)).concat(extraServerModules());
  }
  // Wer in einer Werkzeug-App ist (nicht in einem Hauptbereich), sieht „Werkzeuge“ als aktiv markiert.
  // Profil und Einstellungen sind keine Werkzeuge, sie liegen im Kontomenü (Playbook 6): dort steht
  // der aktuelle Ort am Konto-Knopf, nicht an „Werkzeuge“ (Design-Audit RA-02).
  function markToolboxActive() {
    if (!toolboxBtn) return;
    const inCore = CORE.some((m) => m.slug === currentSlug);
    const inAccount = ACCOUNT_APPS.indexOf(currentSlug) >= 0;
    const inTools = !inCore && !inAccount && !!currentSlug && currentSlug !== "dashboard";
    if (inTools) toolboxBtn.setAttribute("aria-current", "page");
    else toolboxBtn.removeAttribute("aria-current");
    const accountBtn = document.getElementById("account-btn");
    if (accountBtn) {
      if (inAccount) accountBtn.setAttribute("aria-current", "page");
      else accountBtn.removeAttribute("aria-current");
    }
  }

  function renderToolbox() {
    if (!toolboxMenu) return;
    toolboxMenu.textContent = "";
    const favs = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    const entries = toolboxEntries();
    const favEntries = entries.filter((m) => favs.indexOf(m.slug) >= 0);
    const rest = entries.filter((m) => favs.indexOf(m.slug) < 0);

    if (favEntries.length) {
      toolboxMenu.appendChild(el('<div class="shell-menu-label">Favoriten</div>'));
      favEntries.forEach((m) => toolboxMenu.appendChild(toolboxRow(m, true)));
      toolboxMenu.appendChild(el("<hr>"));
    }
    if (favEntries.length) toolboxMenu.appendChild(el('<div class="shell-menu-label">Alle Werkzeuge</div>'));
    rest.forEach((m) => toolboxMenu.appendChild(toolboxRow(m, false)));
  }

  function toolboxRow(mod, isFav) {
    const row = el('<div class="shell-menu-row"><a class="account-item shell-app-item">' + icon("app-" + mod.slug, 18) + "<span></span></a></div>");
    const a = row.querySelector(".account-item");
    a.querySelector("span").textContent = moduleLabel(mod.slug, mod.label);
    a.setAttribute("href", withCustomer(moduleUrl(mod.slug), moduleCustomerAware(mod.slug, mod.customerAware)));
    if (mod.slug === currentSlug) a.setAttribute("aria-current", "page");
    // Favoriten gibt es nur mit Prefs-Speicher. Ohne API wäre der Stern ein
    // Knopf, der nichts merkt — den zeigen wir lieber gar nicht.
    if (apiAvailable) {
      row.appendChild(favButton(mod, isFav));
    }
    return row;
  }

  // Ein Stern, zwei Orte: Werkzeugmenü (Maus) und Sheet (Finger). Vorher hing er
  // nur im Menü, und das Menü liegt in der .shell-nav, die unter 640px
  // ausgeblendet wird — auf dem Telefon ließ sich also kein Favorit setzen.
  function favButton(mod, isFav) {
    const label = moduleLabel(mod.slug, mod.label);
    const btn = el('<button type="button" class="shell-fav-btn" aria-pressed="false">' + icon("star", 16, isFav) + "</button>");
    btn.setAttribute("aria-pressed", isFav ? "true" : "false");
    btn.setAttribute("aria-label", (isFav ? "Favorit entfernen: " : "Als Favorit merken: ") + label);
    // Marke zum Wiederfinden nach dem Neuaufbau (siehe toggleFavorite).
    btn.dataset.fav = mod.slug;
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleFavorite(mod.slug);
    });
    return btn;
  }

  function toggleToolbox() {
    if (!toolboxMenu) return;
    const open = toolboxMenu.classList.contains("hidden");
    toolboxMenu.classList.toggle("hidden", !open);
    toolboxBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  function closeToolbox() {
    if (!toolboxMenu || toolboxMenu.classList.contains("hidden")) return;
    toolboxMenu.classList.add("hidden");
    toolboxBtn.setAttribute("aria-expanded", "false");
  }

  async function toggleFavorite(slug) {
    const favs = Array.isArray(prefs.favorites) ? prefs.favorites.slice() : [];
    const i = favs.indexOf(slug);
    if (i >= 0) favs.splice(i, 1);
    else favs.push(slug);
    prefs.favorites = favs;
    // Wo stand der Fokus? Menü und Sheet werden gleich neu gebaut, der gedrückte
    // Knopf fliegt dabei aus dem Dokument und der Fokus fiele auf <body>: der
    // Wechsel aria-pressed false→true würde nie angesagt, und der nächste
    // Tabulatorschritt begänne wieder oben auf der Seite. Auf dem Telefon ist
    // das Sheet der einzige Weg zu den Favoriten — dort wiegt es am schwersten.
    const hatteFokus = document.activeElement && document.activeElement.dataset
      ? document.activeElement.dataset.fav === slug
      : false;
    const imSheet = hatteFokus && !!document.activeElement.closest(".sheet");

    renderToolbox();
    // Das Sheet zeigt dieselben Sterne. Ist es offen, muss es mitziehen —
    // sonst bleibt der gerade gedrückte Stern dort im alten Zustand stehen.
    const sheetOffen = sheetEl && !sheetEl.classList.contains("hidden");
    if (sheetOffen) renderSheetBody();

    // Denselben Stern in seinem neuen Exemplar wieder fokussieren.
    if (hatteFokus) {
      const wo = imSheet && sheetOffen ? sheetEl : toolboxMenu;
      const neu = wo && wo.querySelector('[data-fav="' + slug + '"]');
      if (neu) neu.focus();
    }
    try {
      await api("/api/console/prefs", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorites: favs }),
      });
    } catch (err) {
      toast("Favorit konnte nicht gespeichert werden.", "warn");
    }
  }

  // --- Kundenchip ----------------------------------------------------------
  let chipBtn = null;
  let chipMenu = null;

  function buildChip() {
    chipWrap = el('<div class="shell-customer is-empty"></div>');
    // EINMALIG registriert, nicht in renderChip(): chipWrap wird bei jedem
    // Kundenwechsel nur geleert und neu befüllt, das Element selbst bleibt.
    // Ein Zuhörer pro Render hätte sich über eine lang offene Sitzung
    // angesammelt — jeder mit einer Closure auf ein chipMenu, das längst nicht
    // mehr im Dokument hängt. Der Zuhörer arbeitet deshalb über die
    // Modulvariablen, die renderChip() aktuell hält.
    chipWrap.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || !chipMenu || chipMenu.classList.contains("hidden")) return;
      ev.preventDefault();
      closeChipMenu();
      if (chipBtn) chipBtn.focus();
    });
    renderChip();
  }

  function renderChip() {
    if (!chipWrap) return;
    chipWrap.textContent = "";
    chipWrap.classList.remove("is-empty", "is-active", "is-off", "has-number");
    chipBtn = null;
    chipMenu = null;

    if (customerOff) {
      // Werkzeug ohne Kundenbezug: kein Kunde, kein Chip. Ein leerer "Kunde
      // wählen"-Chip, den man hier nicht benutzen kann, wäre eine tote Taste.
      if (!customer) {
        chipWrap.classList.add("is-empty");
        chipWrap.hidden = true;
        return;
      }
      chipWrap.hidden = false;
      chipWrap.classList.add("is-off");
      const span = el('<span class="shell-customer-btn">' + icon("user", 16) + '<span class="shell-customer-name"></span></span>');
      span.querySelector(".shell-customer-name").textContent = customer.name;
      span.setAttribute("title", "In diesem Werkzeug ohne Kundenbezug: " + customer.name);
      chipWrap.appendChild(span);
      return;
    }

    chipWrap.hidden = false;
    if (!customer) {
      chipWrap.classList.add("is-empty");
      const b = el('<button type="button" class="shell-customer-btn">' + icon("user", 16) + '<span class="shell-customer-name">Kunde wählen</span></button>');
      b.addEventListener("click", () => openPalette({ mode: "customer" }));
      chipWrap.appendChild(b);
      chipBtn = b;
      return;
    }

    chipWrap.classList.add("is-active");
    if (customer.number) chipWrap.classList.add("has-number");
    const b = el(
      // wie beim Werkzeugmenü: Aufklappliste, kein Menü — nur aria-expanded
      '<button type="button" class="shell-customer-btn" aria-expanded="false">' +
      icon("user", 16) +
      '<span class="shell-customer-name"></span><span class="shell-customer-number"></span></button>'
    );
    b.querySelector(".shell-customer-name").textContent = customer.name;
    // Nur die Nummer, ohne Trennzeichen: das "·" gehört zwischen zwei Dinge und
    // setzt deshalb die CSS-Regel, die auch weiß, ob der Name gerade sichtbar
    // ist. Sonst stünde auf dem Tablet "· K-1042" mit einem Punkt, der auf
    // nichts zeigt.
    b.querySelector(".shell-customer-number").textContent = customer.number || "";
    b.setAttribute("aria-label", "Aktiver Kunde: " + customer.name + (customer.number ? ", " + customer.number : "") + " — Menü öffnen");
    // Ein langer Name wird mit „…“ gekürzt (max-width): der Tooltip nennt ihn ganz.
    b.setAttribute("title", customer.name + (customer.number ? " · " + customer.number : ""));
    chipWrap.appendChild(b);
    chipBtn = b;

    chipMenu = el('<div class="account-dropdown shell-customer-menu hidden"></div>');
    chipWrap.appendChild(chipMenu);
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (chipMenu.classList.contains("hidden")) openChipMenu();
      else closeChipMenu();
    });
    // Escape hängt einmalig an chipWrap (siehe buildChip) — hier nichts mehr.
  }

  function closeChipMenu() {
    if (chipMenu && !chipMenu.classList.contains("hidden")) {
      chipMenu.classList.add("hidden");
      if (chipBtn) chipBtn.setAttribute("aria-expanded", "false");
    }
  }
  document.addEventListener("click", closeChipMenu);

  async function openChipMenu() {
    if (!chipMenu || !customer) return;
    chipMenu.classList.remove("hidden");
    chipBtn.setAttribute("aria-expanded", "true");
    chipMenu.textContent = "";

    const info = el('<div class="account-info"><div class="account-name"></div><div class="account-email"></div></div>');
    info.querySelector(".account-name").textContent = customer.name;
    info.querySelector(".account-email").textContent = customer.number || "";
    chipMenu.appendChild(info);
    chipMenu.appendChild(el("<hr>"));

    const actionsHost = el("<div></div>");
    chipMenu.appendChild(actionsHost);
    const tail = el("<div></div>");
    chipMenu.appendChild(tail);

    const sw = el('<button type="button" class="account-item">Kunde wechseln</button>');
    sw.addEventListener("click", () => {
      closeChipMenu();
      openPalette({ mode: "customer" });
    });
    // "Entfernen" nur, wenn der Kunde aus den Prefs stammt. Kommt er aus der
    // Adresse (?customer=), würde Entfernen nichts bewirken — die Adresse
    // gewinnt beim nächsten Laden wieder, und ein Knopf ohne Wirkung ist
    // schlimmer als kein Knopf.
    if (apiAvailable && customerSource === "prefs") {
      const rm = el('<button type="button" class="account-item is-danger">Kunde entfernen</button>');
      rm.addEventListener("click", () => {
        closeChipMenu();
        setCustomer(null);
      });
      tail.appendChild(el("<hr>"));
      tail.appendChild(sw);
      tail.appendChild(rm);
    } else {
      tail.appendChild(el("<hr>"));
      tail.appendChild(sw);
    }

    if (!apiAvailable) return;
    // Ladewort aus dialog.js (TX-14); el() bekommt nur die feste Hülle, das Wort kommt über textContent.
    const loadingLabel = el('<div class="shell-menu-label"></div>');
    loadingLabel.textContent = (window.stackText && window.stackText.LOADING) || "Lädt …";
    actionsHost.appendChild(loadingLabel);
    try {
      const data = await api("/api/console/customers/" + encodeURIComponent(customer.id) + "/quick");
      actionsHost.textContent = "";
      const actions = Array.isArray(data && data.actions) ? data.actions : [];
      if (!actions.length) {
        actionsHost.appendChild(el('<div class="shell-menu-label">Keine Schnellaktionen</div>'));
        return;
      }
      actions.forEach((act) => {
        if (!act || typeof act.label !== "string") return;
        const href = safeUrl(act.url);
        if (!href) return; // kein anzeigbares Ziel: lieber kein Eintrag als ein gefährlicher
        const a = el('<a class="account-item"></a>');
        a.textContent = act.label;
        a.setAttribute("href", href);
        actionsHost.appendChild(a);
      });
    } catch (err) {
      actionsHost.textContent = "";
      actionsHost.appendChild(el('<div class="shell-menu-label">Schnellaktionen nicht erreichbar</div>'));
    }
  }

  // --- Passt die Zeile? ----------------------------------------------------
  // Eine Medienabfrage kennt nur die Fensterbreite. Wie viel Platz in der
  // Kopfleiste übrig ist, hängt aber am Markennamen, an der Länge des
  // Kundennamens und an den Knöpfen, die eine App selbst dort hat (tickets hat
  // eine Glocke, mehrere Apps einen eigenen "← Dashboard"-Knopf). Auf 1366px —
  // der häufigsten Laptop-Breite — war die Zeile damit voll und "Runbooks" schob
  // sich über "Werkzeuge". Also wird gemessen statt geraten: passt es nicht,
  // weichen die Wörter den Zeichen. Der Name bleibt über aria-label und title.
  // Die echte Höhe der Kopfleiste an die Kundenzeile weiterreichen, die auf dem
  // Telefon darunter klebt. Ein fester Wert reicht nicht: unter 640px darf die
  // Leiste umbrechen, und mit den app-eigenen Knöpfen wird sie dann 113px hoch
  // statt 56 — die Zeile hinge wieder dahinter. Geschrieben wird eine EIGENE
  // Variable und nicht --header-h, weil jene die Höhe der Leiste selbst setzt;
  // sie hier zu überschreiben wäre eine Rückkopplung.
  const CHIP_MIN_REM = 9; // schmaler wird der Kundenchip in der Kopfleiste nie (Platzplan in app-shell.css)
  let lastHeaderH = -1;
  function measureHeader(header) {
    if (!header) return;
    const h = Math.round(header.getBoundingClientRect().height);
    if (!h || h === lastHeaderH) return;
    lastHeaderH = h;
    document.documentElement.style.setProperty("--shell-header-h", h + "px");
  }

  // navEl und nicht nav: `nav` ist in dieser Datei die Antwort von
  // /api/console/nav. Zwei Bedeutungen für einen Namen in einer Datei sind die
  // Stolperstelle beim nächsten Eingriff — moduleAllowed() innerhalb dieser
  // Funktion hätte auf ein <nav>-Element zugegriffen.
  function fitNav() {
    const header = document.querySelector("header.app-header");
    const navEl = header && header.querySelector(".shell-nav");
    if (!header || !navEl) return;
    if (getComputedStyle(navEl).display === "none") {
      header.classList.remove("nav-below");
      measureHeader(header);
      return; // Telefon: Nav liegt im Sheet, Messung wäre bedeutungslos
    }
    // Die Wörter bleiben immer stehen (Nutzerwunsch 2026-09-23). Passt die Reihe nicht neben
    // Kundenchip, Suche und Konto, wandert sie in eine zweite Zeile der Kopfleiste.
    // Seit 2026-09-28 nur noch das Netz: die Stufen (<1280 zwei Zeilen, ab 1280 eine) legt
    // app-shell.css fest, und der Platzplan dort geht ab 1280px in jeder App auf. Greift
    // diese Messung ab 1280px doch, ist der Platzplan verletzt (Zoom, neuer Knopf) — nachmessen.
    // Gemessen wird in der einzeiligen Lage, an der Reihe selbst und an der Nav: beide melden
    // den Überlauf, je nach App an der einen oder der anderen Stelle (der überstehende Teil
    // liegt UNTER dem, was rechts folgt, statt über den Rand der Leiste hinaus).
    header.classList.remove("nav-below");
    header.style.removeProperty("--shell-chip-fit");
    const row = navEl.querySelector(".shell-links");
    const brand = header.querySelector(".brand");
    const navOver = () =>
      Math.max(row ? row.scrollWidth - row.clientWidth : 0, navEl.scrollWidth - navEl.clientWidth) > 1;
    // Die Marke gibt als Erste nach (flex-shrink 10) und wird dann abgeschnitten („Dokumentatio“): auch das ist zu eng.
    const brandCut = () => !!brand && brand.scrollWidth - brand.clientWidth > 1;
    // Erst der Kundenchip, dann die Reihe (Durchklick 2026-12-08, F3): der Chip ist das einzige Stück, dessen Breite
    // von Daten abhängt. Ist es zu eng, bekommt er weniger Breite (app-shell.css liest --shell-chip-fit) und kürzt
    // den Namen mit „…“; der volle Name steht im title. Die Breite wird gemessen gesucht, nicht gerechnet: ein Pixel
    // weniger Chip bringt der Reihe kein ganzes Pixel, weil sich Marke und Reihe den frei werdenden Platz teilen
    // (Vorschau 2026-12-08: 10px weniger Chip, 3px mehr Reihe). Reicht auch die Untergrenze des Platzplans nicht,
    // wandert die Reihe in die zweite Zeile, und der Chip bekommt seine Breite zurück.
    if (navOver() || brandCut()) {
      const chip = header.querySelector(".shell-customer-btn");
      const min = Math.ceil(CHIP_MIN_REM * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
      const full = chip ? Math.floor(chip.getBoundingClientRect().width) : 0;
      const setFit = (px) => header.style.setProperty("--shell-chip-fit", px + "px");
      // Größte Chipbreite zwischen Untergrenze und heutiger Breite, mit der `tight` nicht mehr gilt. false = keine.
      const fitChip = (tight) => {
        setFit(min);
        if (tight()) return false;
        let lo = min; // passt
        let hi = full; // passt nicht
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          setFit(mid);
          if (tight()) hi = mid;
          else lo = mid;
        }
        setFit(lo);
        return true;
      };
      // Am liebsten passen Reihe und Marke, sonst wenigstens die Reihe.
      const fitted = full > min && (fitChip(() => navOver() || brandCut()) || fitChip(navOver));
      if (!fitted) header.style.removeProperty("--shell-chip-fit");
    }
    if (navOver()) header.classList.add("nav-below");
    measureHeader(header);
  }
  // Zweimal messen: einmal sofort, einmal nachdem die Schriften geladen sind —
  // mit der Ersatzschrift sind die Wörter anders breit, und eine Messung auf
  // der falschen Schrift ist keine Messung.
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
    document.fonts.ready.then(fitNav).catch(() => {});
  }
  let fitTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitNav, 100);
  });
  // Die Kopfleiste kann sich auch ohne Fensteränderung ändern: eine App hängt
  // nachträglich einen Knopf hinein, der Kundenname kommt aus der API und lässt
  // sie umbrechen. Dann stimmt der Versatz der Kundenzeile nur mit Beobachtung.
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => fitNav());
    const startObserving = () => {
      const header = document.querySelector("header.app-header");
      if (header) ro.observe(header);
      // Auch die Stücke der Leiste beobachten: kommen Kontoname, Glocke oder ein App-Knopf nach dem ersten Messen,
      // ändert die Leiste selbst ihre Größe nicht, die Reihe der Bereiche wird aber gequetscht (Vorschau 2026-12-08:
      // 2 bis 5px Überlauf nach dem Laden, den niemand mehr nachmaß). Neu gemessen wird im nächsten Bild und nicht
      // im Beobachter selbst, sonst meldet der Browser „ResizeObserver loop“. fitNav kommt bei gleicher Lage zum
      // selben Ergebnis, die Kette endet also nach einem Durchgang.
      if (header) {
        let raf = 0;
        const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; fitNav(); }); };
        const parts = new ResizeObserver(later);
        // Die Shell-Zeile (.shell-bar) entsteht erst in buildShell(), nach diesem Aufruf: jedes neue Kind der Leiste
        // und der Shell-Zeile kommt über den MutationObserver dazu (ein Stück zweimal anzumelden ist folgenlos).
        const added = typeof MutationObserver === "function" ? new MutationObserver(() => watch()) : null;
        let watchedBar = null;
        const watch = () => {
          const bar = header.querySelector(".shell-bar");
          Array.from(header.children).concat(bar ? Array.from(bar.children) : []).forEach((n) => parts.observe(n));
          if (added && bar && bar !== watchedBar) {
            watchedBar = bar;
            added.observe(bar, { childList: true });
          }
        };
        if (added) added.observe(header, { childList: true });
        watch();
      }
      // Die Marke ändert sich je Ansicht (doku schreibt den Pfad „… / Kunde / Geräte" hinein),
      // ohne dass die Kopfleiste ihre Größe ändert — dann meldet der ResizeObserver nichts.
      const brand = header && header.querySelector(".brand");
      if (brand && typeof MutationObserver === "function") {
        new MutationObserver(() => fitNav()).observe(brand, { childList: true, subtree: true, characterData: true });
      }
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startObserving);
    else startObserving();
  }

  // Der Chip wandert zwischen Kopfleiste und eigener Zeile. Das geht nur im
  // Skript: CSS kann ein Element nicht an eine andere Stelle im Dokument
  // hängen, und zwei Kopien wären zwei Menüs, zwei Zustände, zwei Fehlerquellen.
  const narrowMq = window.matchMedia ? window.matchMedia("(max-width: 640px)") : null;
  function placeChip() {
    if (!chipWrap) return;
    const target = narrowMq && narrowMq.matches ? chipSlotBar : chipSlotHeader;
    if (target && chipWrap.parentNode !== target) target.appendChild(chipWrap);
    // Der Chip ist das breiteste veränderliche Stück der Leiste: ein langer
    // Kundenname entscheidet darüber, ob die Bereiche noch als Wort passen.
    fitNav();
  }
  if (narrowMq) {
    const onChange = () => placeChip();
    if (narrowMq.addEventListener) narrowMq.addEventListener("change", onChange);
    else if (narrowMq.addListener) narrowMq.addListener(onChange);
  }

  // Zählt jedes setCustomer. refreshNav() merkt sich den Stand beim Start: hat eine App den Kunden
  // gesetzt, während /api/console/nav noch unterwegs war, trägt die Antwort die ALTEN Prefs und darf
  // den eben gesetzten Kunden nicht zurückdrehen (Befund: doku-Kundenseite per Direktaufruf zeigte
  // oben weiter den vorigen Kunden).
  let customerSeq = 0;

  async function setCustomer(next) {
    customerSeq++;
    customer = next && next.id ? { id: next.id, name: next.name || "", number: next.number || "" } : null;
    customerSource = customer ? "prefs" : "none";
    writeCachedCustomer(customer);
    renderChip();
    placeChip();
    renderNavLinks();
    renderToolbox();
    announceCustomer();
    if (!apiAvailable) return;
    try {
      await api("/api/console/prefs", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activeCustomer: customer }),
      });
      if (customer) {
        await api("/api/console/recent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ customer: customer }),
        }).catch(() => {});
      }
    } catch (err) {
      toast("Kundenkontext konnte nicht gespeichert werden.", "warn");
    }
  }

  // Eine App meldet den Kunden, dessen Seite gerade offen ist (doku-Kundenseite, Kundenakte,
  // Ticketliste mit Kundenfilter). Seit 2026-09-23 macht das daraus KEINEN Kundenkontext mehr —
  // der Chip bleibt leer, bis jemand selbst einen Kunden wählt (Nutzerwunsch: „standardmäßig
  // leer"). Ist schon einer gewählt, folgt der Chip dem geöffneten Kunden, damit er nie einen
  // anderen zeigt als die Seite. „Zuletzt geöffnet" wird in jedem Fall gepflegt.
  function followCustomer(next) {
    if (!next || !next.id) return;
    const ref = { id: next.id, name: next.name || "", number: next.number || "" };
    if (customer) {
      if (customer.id !== ref.id || customer.name !== ref.name || (customer.number || "") !== ref.number) {
        setCustomer(ref);
      }
      return;
    }
    if (!apiAvailable) return;
    api("/api/console/recent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customer: ref }),
    }).catch(() => {});
  }

  // ==========================================================================
  // Command Palette
  // ==========================================================================
  let palette = null;
  let paletteOverlay = null;
  let paletteInput = null;
  let paletteList = null;
  let paletteScope = null;
  let paletteStatus = null; // sr-only role=status: „N Treffer“ (Design-Audit AX-09)
  let paletteMode = "all"; // all | customer
  let options = []; // [{ id, label, sub, url, kind, customer }]
  let cursor = -1;
  let searchTimer = null;
  let searchSeq = 0;
  let ignoreCustomerFilter = false;

  function buildPalette() {
    paletteOverlay = el(
      '<div class="shell-palette-overlay hidden">' +
      '<div class="shell-palette" role="dialog" aria-modal="true" aria-label="Suche und Befehle">' +
      '<div class="shell-palette-head">' + icon("search", 18) +
      '<label class="sr-only" for="shell-palette-input">Suche</label>' +
      '<input class="shell-palette-input" id="shell-palette-input" type="text" role="combobox" autocomplete="off" ' +
      'aria-expanded="true" aria-controls="shell-palette-list" aria-autocomplete="list" spellcheck="false">' +
      '<button type="button" class="icon-btn shell-palette-close" aria-label="Schließen">' + icon("close", 18) + "</button>" +
      "</div>" +
      '<div class="shell-palette-scope hidden"></div>' +
      '<div class="shell-palette-list" id="shell-palette-list" role="listbox" aria-label="Ergebnisse"></div>' +
      '<div class="sr-only" id="shell-palette-status" role="status" aria-live="polite"></div>' +
      '<div class="shell-palette-foot"><span>Pfeiltasten: bewegen</span><span>Eingabetaste: öffnen</span><span>Esc: schließen</span></div>' +
      "</div></div>"
    );
    document.body.appendChild(paletteOverlay);
    palette = paletteOverlay.querySelector(".shell-palette");
    paletteInput = paletteOverlay.querySelector(".shell-palette-input");
    paletteList = paletteOverlay.querySelector(".shell-palette-list");
    paletteScope = paletteOverlay.querySelector(".shell-palette-scope");
    paletteStatus = paletteOverlay.querySelector("#shell-palette-status");

    paletteOverlay.querySelector(".shell-palette-close").addEventListener("click", closePalette);
    paletteOverlay.addEventListener("mousedown", (ev) => {
      if (ev.target === paletteOverlay) closePalette();
    });
    paletteInput.addEventListener("input", onPaletteInput);
    paletteInput.addEventListener("keydown", onPaletteKeydown);
  }

  function openPalette(opts) {
    if (!paletteOverlay) buildPalette();
    paletteMode = opts && opts.mode === "customer" ? "customer" : "all";
    ensureSettingsIndex();
    ignoreCustomerFilter = false;
    paletteInput.value = "";
    paletteInput.setAttribute(
      "placeholder",
      paletteMode === "customer" ? "Kunden suchen …" : "Kunde, Ticket, Gerät, Dokument, Runbook …"
    );
    paletteOverlay.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    renderScopeLine();
    renderEmptyState();
    trapIn(palette, closePalette);
    paletteInput.focus();
  }

  function closePalette() {
    if (!paletteOverlay || paletteOverlay.classList.contains("hidden")) return;
    paletteOverlay.classList.add("hidden");
    document.body.style.overflow = "";
    clearTimeout(searchTimer);
    releaseTrap();
  }

  function renderScopeLine() {
    if (!paletteScope) return;
    paletteScope.textContent = "";
    if (paletteMode === "customer" || !customer) {
      paletteScope.classList.add("hidden");
      return;
    }
    paletteScope.classList.remove("hidden");
    const label = document.createElement("span");
    label.textContent = ignoreCustomerFilter ? "Alle Kunden" : "Nur " + customer.name;
    const btn = el('<button type="button" class="btn btn-ghost btn-sm"></button>');
    btn.textContent = ignoreCustomerFilter ? "Auf " + customer.name + " einschränken" : "alle Kunden durchsuchen";
    btn.addEventListener("click", () => {
      ignoreCustomerFilter = !ignoreCustomerFilter;
      renderScopeLine();
      runSearch(paletteInput.value.trim(), true);
      paletteInput.focus();
    });
    paletteScope.appendChild(label);
    paletteScope.appendChild(btn);
  }

  // Einstellungs-Ansichten aller Apps (shared/settings-index.js, dieselbe Quelle wie settings › Alle Apps).
  // Wird beim ersten Öffnen der Palette nachgeladen; ohne Datei bleibt die Gruppe einfach leer.
  let settingsIndexReady = null;
  function ensureSettingsIndex() {
    if (window.stackSettingsIndex) return Promise.resolve(true);
    if (!settingsIndexReady) {
      settingsIndexReady = new Promise((resolve) => {
        const sc = document.createElement("script");
        sc.src = "/shared/settings-index.js";
        sc.onload = () => resolve(!!window.stackSettingsIndex);
        sc.onerror = () => resolve(false);
        document.head.appendChild(sc);
      });
    }
    return settingsIndexReady;
  }
  function staticSettingsOptions(query) {
    const ix = window.stackSettingsIndex;
    if (!ix || paletteMode === "customer") return [];
    const base = (slug) => {
      const u = moduleUrl(slug);
      return u === "#" ? "" : String(u).replace(/\/+$/, "");
    };
    return ix.search(query, { url: base, appName: (slug) => moduleLabel(slug, slug) })
      .filter((e) => moduleAllowed(e.slug))
      .map((e) => ({ kind: "settings", slug: e.slug, label: e.label, sub: e.sub, url: e.url }));
  }

  function staticModuleOptions(query) {
    const q = (query || "").toLowerCase();
    const mods = CORE.filter((m) => moduleAllowed(m.slug)).concat(toolboxEntries());
    return mods
      .filter((m) => !q || moduleLabel(m.slug, m.label).toLowerCase().indexOf(q) >= 0 || m.slug.indexOf(q) >= 0)
      .map((m) => ({
        kind: "modules",
        slug: m.slug,
        label: moduleLabel(m.slug, m.label),
        sub: moduleCategory(m.slug),
        url: withCustomer(moduleUrl(m.slug), moduleCustomerAware(m.slug, m.customerAware)),
      }));
  }

  function actionUrl(a) {
    const base = moduleUrl(a.slug);
    if (base === "#") return "";
    const href = base.replace(/\/+$/, "") + "/" + (a.hash || "");
    if (a.customerInHash) {
      if (!customer || !customer.id) return href;
      return href + (href.indexOf("?") >= 0 ? "&" : "?") + "customer=" + encodeURIComponent(customer.id);
    }
    return withCustomer(href, moduleCustomerAware(a.slug, false));
  }
  // Palettenaktion „Domain prüfen: <Eingabe>" (Design-Runde 4, Paket d4-rest): erscheint nur, wenn
  // der Palettentext selbst wie ein Hostname/eine Domain oder eine IPv4-Adresse aussieht — anders
  // als die Einträge in ACTIONS steht sie nicht in einer festen Liste, ihr Linkziel entsteht erst
  // aus der Eingabe. Bewusst konservativ (Buchstaben/Ziffern/Bindestrich in Labels, mindestens ein
  // Punkt, keine Leerzeichen), damit ein normaler Suchsatz die Aktion nicht vortäuscht. Dieselbe
  // Prüfung (eigenständig, ohne Palettenkontext) validiert lookup/public/app.js für den
  // Adressparameter ?host= — beide bewusst synchron halten. `&run=1` (Review-Nachbesserung):
  // NUR die Palette darf den Check automatisch starten — lookup prüft das selbst und startet ohne
  // run=1 nicht, damit ein weitergereichter/gebookmarkter Link nicht lautlos einen Netzwerk-Zugriff
  // auf einen fremden Host auslöst, sobald ihn jemand öffnet.
  const HOST_LIKE_RE = /^(?:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/i;
  function hostLikeQuery(q) {
    const v = String(q || "").trim();
    if (!v || v.length > 253 || /\s/.test(v)) return "";
    return HOST_LIKE_RE.test(v) ? v : "";
  }
  function dynamicHostAction(query) {
    const host = hostLikeQuery(query);
    if (!host || !moduleAllowed("lookup")) return [];
    const base = moduleUrl("lookup");
    if (base === "#") return [];
    return [{
      kind: "actions",
      label: "Domain prüfen: " + host,
      sub: moduleLabel("lookup", "lookup"),
      url: base.replace(/\/+$/, "") + "/?host=" + encodeURIComponent(host) + "&run=1",
    }];
  }
  function staticActionOptions(query) {
    const q = (query || "").toLowerCase();
    const fixed = ACTIONS
      .filter((a) => moduleAllowed(a.slug))
      .filter((a) => !q || (a.label + " " + a.words + " " + moduleLabel(a.slug, a.slug)).toLowerCase().indexOf(q) >= 0)
      .map((a) => ({
        kind: "actions",
        label: a.label,
        sub: moduleLabel(a.slug, a.slug) + (a.customerInHash && customer && customer.name ? " · für " + customer.name : ""),
        url: actionUrl(a),
      }))
      .filter((r) => r.url);
    return dynamicHostAction(query).concat(fixed);
  }

  // Derselbe Kunde kommt aus zwei Quellen: Kundenstamm (mit Kennung und Nummer) und
  // Dokumentation (nur Name, ohne Kennung). Zusammengelegt wird deshalb NUR ein Treffer ohne
  // Kennung mit einem namensgleichen Treffer mit Kennung; zwei Kunden mit gleichem Namen, aber
  // verschiedener Kennung bleiben beide stehen (Review Runde 3). Gleiche Kennung doppelt: einmal.
  function customerKey(r) {
    return r.customer && r.customer.id ? "id:" + r.customer.id : "";
  }
  function dedupeCustomers(results) {
    const name = (r) => String(r.label || "").trim().toLowerCase();
    const namesWithId = new Set(results.filter(customerKey).map(name));
    const seen = new Set();
    return results.filter((r) => {
      const key = customerKey(r) || (namesWithId.has(name(r)) ? null : "name:" + name(r) + "|" + String(r.sub || ""));
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function renderEmptyState() {
    const groups = [];
    if (paletteMode === "customer") {
      const recent = Array.isArray(prefs.recentCustomers) ? prefs.recentCustomers : [];
      if (recent.length) {
        groups.push({
          key: "customers",
          label: "Zuletzt geöffnet",
          results: recent.slice(0, 5).map((c) => ({
            kind: "customers",
            label: c.name || "",
            sub: c.number || "",
            customer: { id: c.id, name: c.name, number: c.number },
          })),
        });
      }
      renderGroups(groups, []);
      if (!groups.length) renderNote("Kundennamen oder -nummer eingeben.");
      if (paletteStatus) paletteStatus.textContent = "";
      return;
    }

    // Leerzustand (Design-Runde 3): zuerst die zuletzt geöffneten Kunden (Quelle: prefs der
    // Console-API, dieselbe Liste wie „Zuletzt geöffnet" auf dem Dashboard) — Auswahl setzt den
    // Kundenkontext wie ein Kundentreffer der Suche. Danach das Aktionsregister, dann die Module.
    // Zuletzt geöffnete Tickets gibt es serverseitig nicht; sie erscheinen erst über die Suche.
    const recent = Array.isArray(prefs.recentCustomers) ? prefs.recentCustomers : [];
    const recentEntries = dedupeCustomers(recent.filter((c) => c && c.id).slice(0, 5).map((c) => ({
      kind: "customers",
      label: c.name || "",
      sub: c.number || "Kunde",
      customer: { id: c.id, name: c.name, number: c.number },
    })));
    if (recentEntries.length) groups.push({ key: "customers", label: "Zuletzt geöffnet", results: recentEntries });
    groups.push({ key: "actions", label: GROUP_LABELS.actions, results: staticActionOptions("") });
    groups.push({ key: "modules", label: GROUP_LABELS.modules, results: staticModuleOptions("") });
    renderGroups(groups, []);
    if (paletteStatus) paletteStatus.textContent = "";
  }

  // Trefferzahl für Vorlesehilfen (AX-09): die Liste selbst wird nicht angesagt, „Keine Treffer“
  // stand nur als Listeneintrag da. note = Zusatz (Keine Treffer …, Suche nicht erreichbar …).
  function announceResults(note) {
    if (!paletteStatus) return;
    const count = options.length + " Treffer";
    if (!options.length) paletteStatus.textContent = note || "Keine Treffer.";
    else paletteStatus.textContent = note ? count + ". " + note : count;
  }
  function renderNote(text) {
    const n = document.createElement("div");
    n.className = "shell-palette-note";
    n.textContent = text;
    paletteList.appendChild(n);
  }

  function renderLoading() {
    paletteList.textContent = "";
    options = [];
    cursor = -1;
    const wrap = el('<div class="shell-palette-note"><span class="sr-only">Sucht …</span></div>');
    for (let i = 0; i < 3; i++) wrap.appendChild(el('<div class="skeleton-line"></div>'));
    paletteList.appendChild(wrap);
  }

  function renderGroups(groups, degraded) {
    paletteList.textContent = "";
    options = [];
    cursor = -1;
    let n = 0;

    groups.forEach((g) => {
      if (!g || !Array.isArray(g.results) || !g.results.length) return;
      const box = document.createElement("div");
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", g.label);
      const head = document.createElement("div");
      head.className = "shell-palette-group";
      head.setAttribute("aria-hidden", "true");
      head.textContent = g.label;
      box.appendChild(head);

      g.results.forEach((r) => {
        const id = "shell-opt-" + n++;
        const opt = document.createElement("div");
        opt.className = "shell-palette-opt";
        opt.id = id;
        opt.setAttribute("role", "option");
        opt.setAttribute("aria-selected", "false");
        const label = document.createElement("span");
        label.className = "label";
        label.textContent = r.label || "";
        opt.appendChild(label);
        // Der Kundenname steht in der Kundengruppe schon als Titel — ihn dort
        // noch einmal als Beiwerk zu wiederholen, macht die Zeile länger und
        // sagt nichts.
        // Dasselbe gilt für Treffer, deren Beiwerk den Kunden schon nennt (tickets liefert
        // „Offen · Musterbau GmbH").
        const showCustomer = r.kind !== "customers" && r.customer && r.customer.name &&
          String(r.sub || "").indexOf(r.customer.name) < 0 && String(r.label || "").indexOf(r.customer.name) < 0;
        const subText = [r.sub, showCustomer ? r.customer.name : null].filter(Boolean).join(" · ");
        if (subText) {
          const sub = document.createElement("span");
          sub.className = "sub";
          sub.textContent = subText;
          opt.appendChild(sub);
        }
        const entry = Object.assign({ id: id, node: opt }, r);
        options.push(entry);
        opt.addEventListener("mousedown", (ev) => ev.preventDefault());
        opt.addEventListener("click", () => activate(entry));
        box.appendChild(opt);
      });
      paletteList.appendChild(box);
    });

    (degraded || []).forEach((d) => {
      if (!d || !d.module) return;
      const line = document.createElement("div");
      line.className = "shell-palette-degraded";
      line.textContent = String(d.module) + " nicht erreichbar";
      paletteList.appendChild(line);
    });

    if (options.length) moveCursor(0);
    else paletteInput.removeAttribute("aria-activedescendant");
  }

  function moveCursor(next) {
    if (!options.length) return;
    const i = ((next % options.length) + options.length) % options.length;
    if (cursor >= 0 && options[cursor]) options[cursor].node.setAttribute("aria-selected", "false");
    cursor = i;
    const node = options[cursor].node;
    node.setAttribute("aria-selected", "true");
    paletteInput.setAttribute("aria-activedescendant", node.id);
    if (node.scrollIntoView) node.scrollIntoView({ block: "nearest" });
  }

  function activate(entry) {
    if (!entry) return;
    if (paletteMode === "customer" || (entry.kind === "customers" && entry.customer)) {
      const c = entry.customer || null;
      closePalette();
      if (c && c.id) setCustomer(c);
      return;
    }
    const href = safeUrl(entry.url);
    if (href) {
      const slug = entry.kind === "modules" ? entry.slug : null;
      if (slug && apiAvailable) {
        api("/api/console/recent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ module: slug }),
        }).catch(() => {});
      }
      closePalette();
      // Ausschließlich Navigation. Die Palette führt nichts aus — eine Aktion,
      // die die Eingabetaste in einer Trefferliste sofort ausführt, ist ein
      // Versehen, das man nicht zurücknehmen kann.
      location.assign(href);
    }
  }

  function onPaletteInput() {
    const q = paletteInput.value.trim();
    clearTimeout(searchTimer);
    if (q.length < 2) {
      renderEmptyState();
      return;
    }
    if (!apiAvailable) {
      paletteList.textContent = "";
      options = [];
      cursor = -1;
      // Im Kundenmodus sind Modultreffer die falsche Antwort: activate() nimmt
      // dort immer den Kundenzweig, findet kein entry.customer und schließt nur
      // die Palette. Die Eingabetaste täte also sichtbar nichts — lieber
      // ehrlich sagen, dass es ohne Kundenstamm keine Kundensuche gibt.
      if (paletteMode === "customer") {
        renderGroups([], []);
        renderNote("Kundensuche auf dieser Seite nicht verfügbar.");
        announceResults("Kundensuche auf dieser Seite nicht verfügbar.");
        return;
      }
      renderGroups([
        { key: "settings", label: GROUP_LABELS.settings, results: staticSettingsOptions(q) },
        { key: "actions", label: GROUP_LABELS.actions, results: staticActionOptions(q) },
        { key: "modules", label: GROUP_LABELS.modules, results: staticModuleOptions(q) },
      ], []);
      renderNote("Suche auf dieser Seite nicht verfügbar.");
      announceResults("Suche auf dieser Seite nicht verfügbar.");
      return;
    }
    searchTimer = setTimeout(() => runSearch(q, false), 250);
  }

  async function runSearch(q, immediate) {
    if (!q || q.length < 2) {
      renderEmptyState();
      return;
    }
    if (!apiAvailable) return;
    await ensureSettingsIndex();
    const seq = ++searchSeq;
    if (!immediate) renderLoading();
    const params = new URLSearchParams({ q: q, limit: "20" });
    if (paletteMode === "customer") params.set("kind", "customers");
    if (customer && !ignoreCustomerFilter && paletteMode !== "customer") params.set("customer", customer.id);
    try {
      const data = await api("/api/console/search?" + params.toString());
      if (seq !== searchSeq) return; // eine neuere Anfrage ist schon unterwegs
      const byKey = {};
      (Array.isArray(data.groups) ? data.groups : []).forEach((g) => {
        if (g && typeof g.key === "string") byKey[g.key] = g;
      });
      const ordered = [];
      GROUP_ORDER.forEach((key) => {
        if (paletteMode === "customer" && key !== "customers") return;
        // Aktionen und Module kommen aus dem Register dieser Datei (gleiche Rechte über
        // moduleAllowed, Kategorie statt Kurzname) — die Servergruppen gleichen Namens würden
        // dieselben Einträge ein zweites Mal zeigen.
        if (key === "settings") {
          const own = staticSettingsOptions(q);
          if (own.length) ordered.push({ key: key, label: GROUP_LABELS[key], results: own });
          return;
        }
        if (key === "actions" || key === "modules") {
          const own = key === "actions" ? staticActionOptions(q) : staticModuleOptions(q);
          if (own.length) ordered.push({ key: key, label: GROUP_LABELS[key], results: own });
          return;
        }
        const g = byKey[key];
        if (!g || !Array.isArray(g.results) || !g.results.length) return;
        let results = g.results.map((r) => ({
          kind: key,
          label: typeof r.label === "string" ? r.label : "",
          sub: typeof r.sub === "string" ? r.sub : "",
          url: typeof r.url === "string" ? r.url : "",
          customer: r.customer && r.customer.id ? r.customer : null,
        }));
        if (key === "customers") results = dedupeCustomers(results);
        ordered.push({ key: key, label: g.label || GROUP_LABELS[key] || key, results: results });
      });
      renderGroups(ordered, Array.isArray(data.degraded) ? data.degraded : []);
      if (!options.length) renderNote("Keine Treffer für „" + q + "“.");
      announceResults(options.length ? "" : "Keine Treffer für „" + q + "“.");
    } catch (err) {
      if (seq !== searchSeq) return;
      renderGroups([
        { key: "settings", label: GROUP_LABELS.settings, results: staticSettingsOptions(q) },
        { key: "actions", label: GROUP_LABELS.actions, results: staticActionOptions(q) },
        { key: "modules", label: GROUP_LABELS.modules, results: staticModuleOptions(q) },
      ], []);
      renderNote("Suche nicht erreichbar — nur Apps, Aktionen und Einstellungen werden angezeigt.");
      announceResults("Suche nicht erreichbar — nur Apps, Aktionen und Einstellungen werden angezeigt.");
    }
  }

  function onPaletteKeydown(ev) {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      moveCursor(cursor + 1);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      moveCursor(cursor - 1);
    } else if (ev.key === "Home" && options.length) {
      ev.preventDefault();
      moveCursor(0);
    } else if (ev.key === "End" && options.length) {
      ev.preventDefault();
      moveCursor(options.length - 1);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (cursor >= 0 && options[cursor]) activate(options[cursor]);
    }
    // Escape behandelt shared/dialog.js (capture) und ruft closePalette.
  }

  // Strg/Cmd+K von überall. Die Einzeltasten „/", „n" und „?" regelt shortcutKeydown weiter unten.
  function paletteIsOpen() {
    return !!(paletteOverlay && !paletteOverlay.classList.contains("hidden"));
  }
  document.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === "k" || ev.key === "K")) {
      if (paletteIsOpen()) {
        ev.preventDefault();
        closePalette();
        return;
      }
      // Liegt schon eine fremde modale Ebene darüber (ein App-Dialog, der
      // stackDialog benutzt), bleibt Strg+K wirkungslos. `trap()` löst sonst
      // die bestehende Falle stillschweigend ab; nach dem Schließen der Palette
      // stünde der App-Dialog weiter offen, aber ohne Tab-Kreis und ohne
      // Escape — der Tastaturnutzer säße darin fest. Eine Tastenkombination,
      // die nichts tut, ist ein kleiner Verlust; ein Dialog ohne Ausgang nicht.
      if (window.stackDialog && window.stackDialog.isOpen()) return;
      ev.preventDefault();
      openPalette();
    }
  });

  // ==========================================================================
  // Tastenkürzel (Design-Runde 3)
  // ==========================================================================
  // Drei Einzeltasten, überall gleich:
  //   /   fokussiert die Listensuche der Seite (erstes .list-toolbar-search input,
  //       sonst [data-page-search], sonst das erste Suchfeld im <main>)
  //   n   löst den Anlegen-Knopf im Seitenkopf aus (.view-header [data-shortcut="new"])
  //   ?   zeigt diese Übersicht
  // Nie in Eingabefeldern oder Editoren, nie mit Strg/Alt/Meta, nie wenn schon ein Dialog offen ist.
  // Der Zuhörer hängt am window (Blasenphase): Apps mit eigener Taste (Dashboard: „/" für die
  // App-Suche) hängen an document, laufen also vorher und setzen defaultPrevented — dann tut die
  // Shell nichts.
  function isVisible(node) {
    return !!(node && !node.disabled && !node.closest(".hidden, [hidden]") && node.getClientRects().length);
  }
  function pageSearchInput() {
    const main = document.querySelector("main") || document;
    const list = main.querySelectorAll(".list-toolbar-search input, [data-page-search], input[type='search']");
    for (const node of list) if (isVisible(node)) return node;
    return null;
  }
  // NUR ausdrücklich markierte Anlegen-Knöpfe (data-shortcut="new"), nicht irgendein .btn-primary:
  // im Seitenkopf stehen auch „Jetzt ausführen", „Rest freigeben" oder „Drucken" (Review Runde 3) —
  // eine Taste bzw. ein präparierter Link mit ?neu=1 darf so etwas nie auslösen.
  const SHORTCUT_NEW = '.view-header [data-shortcut="new"]';
  function primaryAction() {
    const main = document.querySelector("main") || document;
    const list = main.querySelectorAll(SHORTCUT_NEW);
    for (const node of list) if (isVisible(node)) return node;
    return null;
  }
  function typingTarget(target) {
    if (!target || target === document.body) return false;
    if (target.isContentEditable) return true;
    return !!(target.closest && target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], .ProseMirror, .cm-editor"));
  }
  function modalOpen() {
    if (paletteIsOpen() || (window.stackDialog && window.stackDialog.isOpen()) || document.querySelector("dialog[open]")) return true;
    // Eigene Dialoge der Apps: .overlay (tokens.css) bzw. das Handy-Menü, sichtbar = offen. Dazu
    // offene Aufklappmenüs (Mehr-Menü, Kontomenü, Zeilenmenü): dort gehören Tasten dem Menü.
    for (const o of document.querySelectorAll(".overlay, .sheet-overlay, .more-menu-list, .account-dropdown, .menu[role='menu']")) {
      if (!o.classList.contains("hidden") && !o.hidden && o.getClientRects().length) return true;
    }
    return false;
  }

  let keysOverlay = null;
  const SHORTCUTS = [
    ["Strg + K", "Suche und Befehle (Kunden, Tickets, Einstellungen, Aktionen, Apps)"],
    ["/", "Suchfeld der Liste auf dieser Seite"],
    ["n", "Primäraktion der Seite, z. B. „Ticket anlegen“"],
    ["?", "Diese Übersicht"],
    ["Esc", "Dialog oder Menü schließen"],
  ];
  function closeShortcutHelp() {
    if (!keysOverlay) return;
    keysOverlay.remove();
    keysOverlay = null;
    releaseTrap();
  }
  function openShortcutHelp() {
    if (keysOverlay) return;
    keysOverlay = el(
      '<div class="overlay shell-keys-overlay"><div class="dialog-card shell-keys" role="dialog" aria-modal="true" aria-labelledby="shell-keys-title">' +
      '<h2 id="shell-keys-title">Tastenkürzel</h2><dl class="shell-keys-list"></dl>' +
      '<p class="hint">Die Einzeltasten wirken nicht, solange ein Eingabefeld den Fokus hat.</p>' +
      '<div class="actions"><button type="button" class="btn btn-secondary">Schließen</button></div>' +
      "</div></div>"
    );
    const dl = keysOverlay.querySelector("dl");
    SHORTCUTS.forEach(([keys, text]) => {
      const dt = document.createElement("dt");
      keys.split(" + ").forEach((k, i) => {
        if (i) dt.appendChild(document.createTextNode(" + "));
        const kbd = document.createElement("kbd");
        kbd.textContent = k;
        dt.appendChild(kbd);
      });
      const dd = document.createElement("dd");
      dd.textContent = text;
      dl.appendChild(dt);
      dl.appendChild(dd);
    });
    keysOverlay.querySelector(".actions .btn").addEventListener("click", closeShortcutHelp);
    keysOverlay.addEventListener("mousedown", (ev) => {
      if (ev.target === keysOverlay) closeShortcutHelp();
    });
    document.body.appendChild(keysOverlay);
    const card = keysOverlay.querySelector(".dialog-card");
    trapIn(card, closeShortcutHelp);
    keysOverlay.querySelector(".actions .btn").focus();
  }

  function shortcutKeydown(ev) {
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
    if (ev.key !== "/" && ev.key !== "n" && ev.key !== "?") return;
    if (typingTarget(ev.target) || typingTarget(document.activeElement) || modalOpen()) return;
    if (ev.key === "?") {
      ev.preventDefault();
      openShortcutHelp();
    } else if (ev.key === "/") {
      const input = pageSearchInput();
      if (!input) return;
      ev.preventDefault();
      input.focus();
      if (typeof input.select === "function") input.select();
    } else {
      const btn = primaryAction();
      if (!btn) return;
      ev.preventDefault();
      btn.click();
    }
  }
  window.addEventListener("keydown", shortcutKeydown);

  // `?neu=1` (vor dem # oder in der Hash-Abfrage) aus dem Aktionsregister: sobald der Seitenkopf
  // seinen Anlegen-Knopf (data-shortcut="new") zeigt, ihn einmal auslösen — öffnet das Anlegen-Formular, führt nichts aus.
  // Danach verschwindet der Parameter aus der Adresse, damit Neuladen oder Zurück nicht erneut
  // öffnet. Kommt der Knopf nicht binnen 8 s (fehlendes Recht, andere Ansicht), passiert nichts.
  function stripNewParam() {
    const search = new URLSearchParams(location.search);
    search.delete("neu");
    let hash = location.hash;
    const qi = hash.indexOf("?");
    if (qi >= 0) {
      const hp = new URLSearchParams(hash.slice(qi + 1));
      hp.delete("neu");
      const rest = hp.toString();
      hash = hash.slice(0, qi) + (rest ? "?" + rest : "");
    }
    const s = search.toString();
    history.replaceState(history.state, "", location.pathname + (s ? "?" + s : "") + hash);
  }
  function openPrimaryFromUrl() {
    const qi = location.hash.indexOf("?");
    const inHash = qi >= 0 && new URLSearchParams(location.hash.slice(qi + 1)).get("neu") === "1";
    if (!inHash && new URLSearchParams(location.search).get("neu") !== "1") return;
    const started = Date.now();
    let observer = null;
    const attempt = () => {
      const btn = primaryAction();
      if (btn) {
        if (observer) observer.disconnect();
        stripNewParam();
        btn.click();
        return true;
      }
      if (Date.now() - started > 8000) {
        if (observer) observer.disconnect();
        return true;
      }
      return false;
    };
    if (attempt()) return;
    observer = new MutationObserver(() => attempt());
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    setTimeout(() => { if (observer) observer.disconnect(); }, 8500);
  }
  // Palette-Sprung innerhalb derselben App ändert nur den Hash (kein Neuladen) — dann ebenfalls
  // auswerten. Kurz warten, damit die App ihre Ansicht zuerst umschaltet und nicht der Knopf der
  // vorherigen Ansicht ausgelöst wird.
  window.addEventListener("hashchange", () => setTimeout(openPrimaryFromUrl, 250));

  // ==========================================================================
  // Mobiles Sheet
  // ==========================================================================
  let sheetOverlay = null;
  let sheetEl = null;
  let burgerBtn = null;

  function openSheet() {
    burgerBtn = document.querySelector(".shell-burger");
    if (!sheetOverlay) {
      sheetOverlay = el('<div class="sheet-overlay hidden"></div>');
      sheetEl = el(
        '<div class="sheet hidden" role="dialog" aria-modal="true" aria-label="Navigation">' +
        '<div class="sheet-head"><h2>Navigation</h2>' +
        '<button type="button" class="icon-btn sheet-close" aria-label="Schließen">' + icon("close", 18) + "</button></div>" +
        '<div class="sheet-body"></div></div>'
      );
      document.body.appendChild(sheetOverlay);
      document.body.appendChild(sheetEl);
      sheetOverlay.addEventListener("click", closeSheet);
      sheetEl.querySelector(".sheet-close").addEventListener("click", closeSheet);
    }
    renderSheetBody();
    sheetOverlay.classList.remove("hidden");
    sheetEl.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    if (burgerBtn) burgerBtn.setAttribute("aria-expanded", "true");
    trapIn(sheetEl, closeSheet);
    const first = sheetEl.querySelector(".sheet-item, .sheet-close");
    if (first) first.focus();
  }

  function closeSheet() {
    if (!sheetEl || sheetEl.classList.contains("hidden")) return;
    sheetOverlay.classList.add("hidden");
    sheetEl.classList.add("hidden");
    document.body.style.overflow = "";
    if (burgerBtn) burgerBtn.setAttribute("aria-expanded", "false");
    releaseTrap();
  }

  function sheetLink(label, href, current, slug) {
    const a = el('<a class="sheet-item">' + (slug ? icon(slug === "dashboard" ? "grid" : "app-" + slug, 18) : "") + "<span></span></a>");
    a.querySelector("span").textContent = label;
    a.setAttribute("href", href);
    if (current) a.setAttribute("aria-current", "page");
    return a;
  }

  function renderSheetBody() {
    const body = sheetEl.querySelector(".sheet-body");
    body.textContent = "";

    // Die Suche steht oben: Strg+K greift auf dem Telefon nicht, also muss sie
    // hier der erste Eintrag sein und nicht unter neun Werkzeugen liegen.
    const search = el('<button type="button" class="sheet-item">' + icon("search", 18) + "<span>Suchen …</span></button>");
    search.addEventListener("click", () => {
      closeSheet();
      openPalette();
    });
    body.appendChild(search);

    const coreSec = el('<div class="sheet-section"><div class="section-label">Bereiche</div></div>');
    CORE.forEach((m) => {
      if (!moduleAllowed(m.slug)) return;
      coreSec.appendChild(
        sheetLink(moduleLabel(m.slug, m.label), withCustomer(moduleUrl(m.slug), moduleCustomerAware(m.slug, m.customerAware)), m.slug === currentSlug, m.slug)
      );
    });
    body.appendChild(coreSec);

    const toolSec = el('<div class="sheet-section"><div class="section-label">Werkzeuge</div></div>');
    const favs = Array.isArray(prefs.favorites) ? prefs.favorites : [];
    toolboxEntries(true).forEach((m) => {
      const link = sheetLink(
        moduleLabel(m.slug, m.label),
        withCustomer(moduleUrl(m.slug), moduleCustomerAware(m.slug, m.customerAware)),
        m.slug === currentSlug,
        m.slug
      );
      if (!apiAvailable) {
        toolSec.appendChild(link);
        return;
      }
      // Stern neben dem Werkzeug statt nur im Menü der Kopfleiste: das Menü
      // liegt in der .shell-nav und ist auf dem Telefon gar nicht da.
      const row = el('<div class="shell-menu-row"></div>');
      row.appendChild(link);
      row.appendChild(favButton(m, favs.indexOf(m.slug) >= 0));
      toolSec.appendChild(row);
    });
    body.appendChild(toolSec);

    const recent = (Array.isArray(prefs.recentModules) ? prefs.recentModules : [])
      .map((slug) => allModules().find((m) => m.slug === slug))
      .filter((m) => m && moduleAllowed(m.slug))
      .slice(0, 5);
    if (recent.length) {
      const recSec = el('<div class="sheet-section"><div class="section-label">Zuletzt</div></div>');
      recent.forEach((m) => {
        recSec.appendChild(
          sheetLink(moduleLabel(m.slug, m.label), withCustomer(moduleUrl(m.slug), moduleCustomerAware(m.slug, m.customerAware)), false, m.slug)
        );
      });
      body.appendChild(recSec);
    }

    // Hell/Dunkel: auf dem Telefon steht der Knopf nicht in der Kopfleiste (kein Platz, siehe
    // app-shell.css), also hier. Er löst den vorhandenen #theme-toggle aus — theme.js bleibt die
    // einzige Stelle, die das Thema setzt und im Cookie ablegt.
    const themeBtn = document.getElementById("theme-toggle");
    if (themeBtn) {
      const dark = document.documentElement.getAttribute("data-theme") === "dark";
      const sec = el('<div class="sheet-section"><div class="section-label">Darstellung</div></div>');
      const item = el('<button type="button" class="sheet-item sheet-theme">' + icon(dark ? "sun" : "moon", 18) + "<span></span></button>");
      item.querySelector("span").textContent = dark ? "Helles Design" : "Dunkles Design";
      item.addEventListener("click", () => {
        themeBtn.click();
        renderSheetBody();
        const again = sheetEl.querySelector(".sheet-theme");
        if (again) again.focus();
      });
      sec.appendChild(item);
      body.appendChild(sec);
    }
  }

  // ==========================================================================
  // Anreicherung über die Console-API
  // ==========================================================================
  async function refreshNav() {
    const seqAtStart = customerSeq;
    try {
      const data = await api("/api/console/nav");
      if (!data || !Array.isArray(data.modules)) return false;
      nav = data;
      apiAvailable = true;
      prefs = Object.assign(
        { favorites: [], recentCustomers: [], recentModules: [], savedFilters: {}, startView: null },
        data.prefs || {}
      );

      // Die Adresse gewinnt über die Prefs: wer einem Deep-Link folgt, arbeitet
      // an DIESEM Kunden. Die Prefs werden dabei nicht überschrieben — sonst
      // würde ein einziger geteilter Link den Arbeitskontext eines Kollegen
      // dauerhaft umstellen.
      const urlId = customerFromUrl();
      const pref = prefs.activeCustomer && prefs.activeCustomer.id ? prefs.activeCustomer : null;
      if (customerSeq !== seqAtStart) {
        // Eine App hat den Kunden inzwischen selbst gesetzt — der gilt.
      } else if (urlId) {
        if (pref && pref.id === urlId) {
          customer = pref;
          customerSource = "prefs";
        } else if (!customer || customer.id !== urlId) {
          customer = { id: urlId, name: customer && customer.id === urlId ? customer.name : "Kunde aus Adresse", number: "" };
          customerSource = "url";
          resolveUrlCustomer(urlId);
        }
      } else if (pref) {
        customer = { id: pref.id, name: pref.name || "", number: pref.number || "" };
        customerSource = "prefs";
        writeCachedCustomer(customer);
      } else {
        customer = null;
        customerSource = "none";
        writeCachedCustomer(null);
      }

      renderNavLinks();
      renderToolbox();
      renderChip();
      placeChip();
      announceCustomer();
      announceApi();
      return true;
    } catch (err) {
      // 401/403/404/Netzfehler: statischer Modus bleibt, nichts wird gemeldet.
      apiAvailable = false;
      announceApi();
      return false;
    }
  }

  // Andere gemeinsame Bausteine (shared/bell.js) hängen an der Console-API und erscheinen nur, wenn
  // sie antwortet — derselbe Grundsatz wie oben: fehlende Anreicherung zeigt sich durch Fehlen.
  function announceApi() {
    document.dispatchEvent(new CustomEvent("stack:shell-api", { detail: { available: apiAvailable } }));
  }

  // Ein Kunde aus der Adresse hat erst mal nur eine Kennung. Den Namen holt die
  // Chip-Anzeige nach, damit dort nicht dauerhaft "Kunde aus Adresse" steht.
  async function resolveUrlCustomer(id) {
    try {
      const data = await api("/api/console/customers/" + encodeURIComponent(id) + "/quick");
      if (!data || !data.customer || !data.customer.id || data.customer.id !== id) return;
      if (!customer || customer.id !== id) return;
      customer = { id: id, name: data.customer.name || "", number: data.customer.number || "" };
      renderChip();
      placeChip();
      announceCustomer();
    } catch (err) {
      /* bleibt bei der Kennung — kein Grund, die Seite damit zu behelligen */
    }
  }

  // ==========================================================================
  // Start
  // ==========================================================================
  function init() {
    ensureSkipLinkAndLandmarks();
    ensureToastRegion();
    watchScopeLock();

    // Sofort-Render aus dem Sitzungsspeicher: die Kopfzeile soll nicht erst
    // leer sein und dann nachspringen. Der Cache liegt per Herkunft, ist keine
    // Quelle und wird von der API sofort korrigiert.
    // Auch auf Werkzeugen ohne Kundenbezug gelesen: der Chip zeigt dort den
    // aktiven Kunden gedämpft an, statt ihn wortlos verschwinden zu lassen.
    const cached = readCachedCustomer();
    if (cached) {
      customer = cached;
      customerSource = "cache";
    }
    const urlId = customerFromUrl();
    if (urlId && (!customer || customer.id !== urlId)) {
      customer = { id: urlId, name: "Kunde aus Adresse", number: "" };
      customerSource = "url";
    }

    if (!buildShell()) return;
    watchViews();
    announceCustomer();
    ensureDialog(); // im Hintergrund, damit das erste Strg+K sofort sitzt
    refreshNav();
    addShortcutMenuEntry();
    openPrimaryFromUrl();
  }

  // Hinweis auf die Kürzel im Kontomenü, vor „Handbuch"/„Abmelden" — wie account-menu.js seine
  // Einträge selbst einhängt, damit keine index.html ihr Markup ändern muss.
  function addShortcutMenuEntry() {
    const dropdown = document.getElementById("account-dropdown");
    if (!dropdown || dropdown.querySelector(".account-keys")) return;
    const item = el('<button type="button" class="account-item account-keys">Tastenkürzel <kbd>?</kbd></button>');
    item.addEventListener("click", () => {
      dropdown.classList.add("hidden");
      const btn = document.getElementById("account-btn");
      if (btn) {
        btn.setAttribute("aria-expanded", "false");
        // Fokus vorher auf den Kontoknopf: trapIn() merkt sich den Öffner und gibt ihn beim
        // Schließen zurück — sonst landete der Fokus auf <body> (der Menüeintrag ist dann versteckt).
        btn.focus();
      }
      openShortcutHelp();
    });
    const before = dropdown.querySelector('[data-link="help"]') || dropdown.querySelector('[data-link="logout"]');
    if (before) before.before(item);
    else dropdown.appendChild(item);
  }

  // Öffentliche Schnittstelle. window.stack ist von links.js eingefroren, also
  // ist window.stackShell die verbindliche Adresse; der Versuch, stack.shell zu
  // ergänzen, ist nur Bequemlichkeit und darf scheitern.
  // --- Seitentitel und Fokus je Ansicht (AX-07) -----------------------------
  // Jede Hash-Ansicht bekommt einen eigenen Titel „H1 · App · Marke“ (vorher hieß jeder doku-Reiter
  // „Dokumentation · emha“), und wer über die Seitenleiste oder Reiter navigiert, landet mit dem Fokus
  // auf der Überschrift der neuen Ansicht — Vorlesehilfen sagen sie an, der nächste Tab beginnt dort.
  // Regeln: nie beim ersten Laden fokussieren, nie beim bloßen Neuzeichnen (nur nach einem Klick auf
  // einen Navigationslink mit Adresswechsel), nie während jemand tippt, nie wenn die App den Fokus schon
  // selbst in die Ansicht gesetzt hat. Apps mit eigenem Titel (tickets, customers, go, portal,
  // know/handbuch; <html data-own-title>) bleiben unberührt — ebenso jede App, die den Titel nach dem
  // Laden selbst ändert (erkannt am Unterschied zum zuletzt gesetzten Wert).
  const OWN_TITLE_APPS = ["tickets", "customers", "go", "portal"];
  function viewTitle(h1, app, brand) {
    const h = String(h1 || "").replace(/\s+/g, " ").trim();
    const parts = [];
    if (h && h !== app && h !== brand) parts.push(h);
    if (app) parts.push(app);
    if (brand && brand !== app) parts.push(brand);
    return parts.join(" · ");
  }
  let titleOwned =
    OWN_TITLE_APPS.indexOf(appSlug) >= 0 || appSlug === "dashboard" ||
    root.hasAttribute("data-own-title") || root.hasAttribute("data-no-title") ||
    (appSlug === "know" && /\/handbuch/.test(location.pathname));
  let lastTitle = null;
  // Titel aus dem <title> der Seite, bevor links.js den Grundtitel „App · Marke“ setzt (DOMContentLoaded). Zieht eine
  // App den Titel früher nach (know: Reiterwahl beim Laden ruft updateViewTitle), steht noch dieser Wert da – er gehört
  // niemandem, die Shell darf ihn ersetzen (W3-Nachzug; vorher gab sie den Titel dann dauerhaft ab).
  const titleAtStart = document.title;
  function viewHeading() {
    const scope = document.querySelector("main:not(#scope-lock):not([hidden])") || document.body;
    const list = scope.querySelectorAll(".view-header h1, .page-head h1, h1");
    for (let i = 0; i < list.length; i++) {
      if (list[i].offsetParent !== null || list[i].getClientRects().length) return list[i];
    }
    return null;
  }
  function applyViewTitle() {
    if (titleOwned || !stack || !appSlug) return;
    const app = stack.appName(appSlug);
    const brand = stack.name;
    const base = viewTitle("", app, brand);
    // Die App hat den Titel selbst gesetzt (vor uns oder seit unserem letzten Mal): er gehört ihr.
    if ((lastTitle === null && document.title !== base && document.title !== titleAtStart) || (lastTitle !== null && document.title !== lastTitle)) {
      titleOwned = true;
      return;
    }
    const h1 = viewHeading();
    // data-view-title an der H1: Titel für den Tab, wenn die H1 allein die Ansicht nicht nennt (doku:
    // H1 ist der Kundenname auf jedem Kundenreiter → „Geräte · MoLe GmbH").
    const next = viewTitle(h1 ? h1.getAttribute("data-view-title") || h1.textContent : "", app, brand);
    lastTitle = next;
    if (document.title !== next) document.title = next;
  }

  // Navigationsabsicht: Klick (oder Enter) auf einen Link in Seitenleiste, Navigation oder Reiterleiste.
  let navIntent = null; // { at, startHash, from, zone, wasTab, h1, h1Text, hashChanged }
  const NAV_SCOPE = ".work-side, nav, [role='navigation'], [role='tablist'], .view-tabs, .page-tabs, .settings-nav";
  function noteNavIntent(ev) {
    const a = ev.target && ev.target.closest && ev.target.closest("a[href]");
    if (!a || ev.defaultPrevented || ev.button > 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const zone = a.closest(NAV_SCOPE);
    if (!zone || zone.closest("header.app-header") || zone.closest(".overlay, .shell-sheet")) return;
    let url;
    try { url = new URL(a.getAttribute("href"), location.href); } catch (err) { return; }
    if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash || url.hash === location.hash) return;
    const h1 = viewHeading();
    navIntent = { at: Date.now(), startHash: location.hash, from: a, zone: zone, wasTab: !!a.closest("[role='tablist'], .view-tabs, .page-tabs") || a.getAttribute("role") === "tab", h1: h1, h1Text: h1 ? h1.textContent.trim() : "" };
  }
  function focusViewHeading() {
    const intent = navIntent;
    // Adresswechsel per hashchange oder per pushState/replaceState der App (kein hashchange-Ereignis).
    if (!intent || !(intent.hashChanged || location.hash !== intent.startHash)) return;
    if (Date.now() - intent.at > 3000) { navIntent = null; return; }
    const h1 = viewHeading();
    if (!h1) return; // die Ansicht ist noch nicht gezeichnet — nächster Durchlauf
    const text = h1.textContent.trim();
    // Reiter derselben Sache (gleiche Überschrift): der Fokus bleibt in der Reiterleiste (APG-Muster).
    if (intent.wasTab && text === intent.h1Text) { navIntent = null; return; }
    if (h1 === intent.h1 && text === intent.h1Text) return; // die alte Ansicht steht noch — nächster Durchlauf
    navIntent = null;
    const activeEl = document.activeElement;
    if (typingTarget(activeEl)) return;
    const stillOnNav = !activeEl || activeEl === document.body || activeEl === intent.from || (intent.zone && intent.zone.contains(activeEl)) || !document.contains(intent.from);
    if (!stillOnNav) return; // die App hat den Fokus selbst gesetzt
    putFocus(h1);
    // Manche Ansichten zeichnen kurz danach noch einmal (Gerüst, dann Daten) und ersetzen die Überschrift —
    // der Fokus fiele auf <body>. Bis zu 2 s lang folgt er deshalb der neuen Überschrift gleichen Wortlauts.
    // Nur wenn die fokussierte Überschrift selbst aus dem DOM verschwindet; ein eigener Klick beendet das.
    focusFollow = { text: h1.textContent.trim(), until: Date.now() + 2000, h1: h1 };
  }
  let focusFollow = null;
  function putFocus(h1) {
    if (!h1.hasAttribute("tabindex")) h1.setAttribute("tabindex", "-1");
    h1.classList.add("is-view-focus");
    h1.focus({ preventScroll: true });
  }
  function followFocus() {
    const f = focusFollow;
    if (!f) return;
    if (Date.now() > f.until) { focusFollow = null; return; }
    const activeEl = document.activeElement;
    if (activeEl && activeEl !== document.body) {
      if (!activeEl.classList || !activeEl.classList.contains("is-view-focus")) focusFollow = null; // jemand anderes hat den Fokus
      return;
    }
    // Fokus auf <body>, aber die fokussierte Überschrift steht noch: das kam vom Nutzer (Klick daneben),
    // nicht vom Neuzeichnen — nicht zurückholen.
    if (f.h1 && f.h1.isConnected) { focusFollow = null; return; }
    const h1 = viewHeading();
    if (h1 && h1.textContent.trim() === f.text) {
      putFocus(h1);
      f.h1 = h1;
    }
  }
  function stopFollowOnPointer(ev) {
    const f = focusFollow;
    if (f && !(f.h1 && f.h1.contains && f.h1.contains(ev.target))) focusFollow = null;
  }
  let viewQueued = false;
  function scheduleView() {
    if (viewQueued) return;
    viewQueued = true;
    setTimeout(() => {
      viewQueued = false;
      applyViewTitle();
      focusViewHeading();
      followFocus();
    }, 60);
  }
  function watchViews() {
    document.addEventListener("click", noteNavIntent, true);
    document.addEventListener("pointerdown", stopFollowOnPointer, true);
    window.addEventListener("hashchange", () => {
      if (navIntent) navIntent.hashChanged = true;
      scheduleView();
    });
    const main = document.querySelector("main") || document.body;
    new MutationObserver(scheduleView).observe(main, { childList: true, subtree: true, characterData: true });
    scheduleView();
  }

  // --- Unbekannte Hash-Route (RA-01) ---------------------------------------
  // Eine Adresse, die es (nicht mehr) gibt — Tippfehler, altes Lesezeichen —, zeigte bisher eine leere
  // Fläche oder sprang stumm um. Der Router einer App ruft im Rückfall-Zweig:
  //   default: return stackShell.unknownRoute({ home: "#/" });
  // Hinweis „Diese Ansicht gibt es nicht“ und Rückfall auf die Startansicht (location.replace: kein
  // zusätzlicher Verlaufseintrag; der hashchange zeichnet die Startansicht). render: eigener Aufruf,
  // falls der Router nicht auf hashchange hört. message: anderer Wortlaut (Endkundenseiten siezen).
  function unknownRoute(opts) {
    const o = opts || {};
    const home = o.home || "#/";
    const message = o.message || "Diese Ansicht gibt es nicht. Du siehst jetzt die Startansicht.";
    if (window.stackDialog) window.stackDialog.notice(message);
    const current = location.hash || "#";
    if (current !== home && !(home === "#/" && (current === "#" || current === ""))) {
      location.replace(home);
    } else if (typeof o.render === "function") {
      o.render();
    }
    return true;
  }

  const shellApi = {
    openPalette: openPalette,
    openShortcutHelp: openShortcutHelp,
    setCustomer: setCustomer,
    followCustomer: followCustomer,
    toast: toast,
    refreshNav: refreshNav,
    unknownRoute: unknownRoute,
    // Titel nach einem Neuzeichnen ohne Adresswechsel sofort nachziehen (sonst nach ~60 ms von selbst).
    updateViewTitle: applyViewTitle,
    // Die Apps des Menüs „Werkzeuge“ (ohne Rechtefilter): das Dashboard gruppiert seinen Filter „Werkzeuge“
    // danach, damit Filterzähler und Menü dieselbe Menge zeigen.
    toolboxSlugs: function () {
      return TOOLBOX.filter(function (m) { return ACCOUNT_APPS.indexOf(m.slug) < 0; }).map(function (m) { return m.slug; })
        .concat(extraServerModules().map(function (m) { return m.slug; }));
    },
  };
  Object.defineProperty(shellApi, "apiAvailable", {
    enumerable: true,
    get: function () {
      return apiAvailable;
    },
  });
  Object.defineProperty(shellApi, "customer", {
    enumerable: true,
    get: function () {
      return customer ? Object.assign({}, customer) : null;
    },
  });
  window.stackShell = shellApi;
  try {
    if (window.stack && !window.stack.shell) window.stack.shell = shellApi;
  } catch (err) {
    /* eingefroren — erwartet, window.stackShell ist der Vertrag */
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
